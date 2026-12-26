// Optional direct transport. The ordinary reverse tunnel keeps running even if
// the binary is absent or the relay is unavailable. Both enter TunnelListener.
import { isVisibleTo, sameVisibility } from "@t3tools/shared/forkDeviceKeys/visibility";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { forkParked } from "../../serverActivation.ts";
import * as DeviceDirectory from "./DeviceDirectory.ts";
import * as DeviceIdentity from "./DeviceIdentity.ts";
import { type IrohBinary, locateIroh, startIroh } from "./irohProcess.ts";
import * as RegistryClient from "./RegistryClient.ts";
import * as TunnelListener from "./TunnelListener.ts";

type DirectoryState = Effect.Success<DeviceDirectory.DeviceDirectory["Service"]["state"]>;

// Leave a margin before the sidecar's independent 180-second lease runs out.
// Failed registry requests, visibility changes and status updates cannot renew it.
const activePlan = (state: DirectoryState) => {
  const membership = Option.getOrUndefined(state.membership);
  const list = Option.getOrUndefined(state.list);
  if (!membership || !list || !state.iroh) return undefined;
  const age = state.nowSeconds - list.fetchedAt;
  if (age < 0 || age >= 150) return undefined;
  const self = list.devices.find((device) => device.id === membership.deviceId);
  if (self?.kind !== "computer") return undefined;
  return { membership, list, self, relay: state.iroh, visibility: state.visibility };
};
type Plan = NonNullable<ReturnType<typeof activePlan>>;

const sameSession = (left: Plan | undefined, right: Plan | undefined) =>
  left?.membership === right?.membership &&
  left?.self.createdAt === right?.self.createdAt &&
  left?.relay.relayUrl === right?.relay.relayUrl &&
  left?.relay.quicPort === right?.relay.quicPort;

const follow = Effect.fn("DeviceIroh.follow")(function* (override?: IrohBinary) {
  const binary = override ?? (yield* locateIroh);
  if (!binary) return;
  const registry = yield* RegistryClient.RegistryClient;
  const directory = yield* DeviceDirectory.DeviceDirectory;
  const identity = yield* DeviceIdentity.DeviceIdentity;
  const listener = yield* TunnelListener.TunnelListener;
  const current = directory.state.pipe(Effect.map(activePlan));

  const run = Effect.fn("DeviceIroh.run")(function* (plan: Plan) {
    const key = yield* identity.peek;
    if (Option.isNone(key) || key.value.id !== plan.membership.deviceId) {
      return yield* Effect.fail("missing device identity" as const);
    }
    const target = {
      deviceId: plan.membership.deviceId,
      registryId: plan.membership.registryId,
      origin: plan.membership.registryOrigin,
      privateKey: key.value.privateKey,
    };
    const targetPort = yield* listener.port;
    const sidecar = yield* startIroh(binary, yield* identity.irohSecret);
    const register = registry
      .registerIroh(target, sidecar.id)
      .pipe(
        Effect.tapError((error) =>
          error.code === "device_unknown" ? directory.refreshSoon : Effect.void,
        ),
      );
    yield* register;
    const updates = directory.changes.pipe(
      Stream.mapEffect(() => current),
      Stream.filter((next): next is Plan => next !== undefined && sameSession(plan, next)),
      // A new successful list always refreshes the lease, even if rev did not
      // change. Sending the local ports to the UI must not trigger another sync.
      Stream.changesWith((a, b) => a.list === b.list && sameVisibility(a.visibility, b.visibility)),
      Stream.runForEach((next) =>
        Effect.gen(function* () {
          if (next.list !== plan.list && next.self.irohEndpointId !== sidecar.id) yield* register;
          const allow: string[] = [];
          const peers: string[] = [];
          for (const device of next.list.devices) {
            const id = device.irohEndpointId;
            if (!id || id === sidecar.id || device.id === target.deviceId) continue;
            // A computer hidden from a peer is only an identity in that peer's
            // hiddenPeers. It cannot authorize an incoming iroh stream from us.
            // Skip that unusable dial and keep the signed HTTPS route instead.
            if (!isVisibleTo(next.visibility, device.id)) continue;
            allow.push(id);
            if (device.kind === "computer") peers.push(id);
          }
          const routes = yield* sidecar.sync({ ...next.relay, targetPort, allow, peers });
          yield* directory.setIrohRoutes(routes);
        }),
      ),
    );
    yield* Effect.raceFirst(updates, sidecar.exited);
  });

  const supervise = Effect.fn("DeviceIroh.supervise")(function* (plan: Plan) {
    let delay = 1;
    while (true) {
      const now = yield* current;
      if (!now || !sameSession(plan, now)) return;
      const started = yield* Clock.currentTimeMillis;
      yield* run(now).pipe(
        Effect.scoped,
        Effect.ensuring(directory.setIrohRoutes(new Map())),
        // Never log a raw sidecar response or a request containing the secret.
        Effect.ignore,
        Effect.catchDefect(() => Effect.void),
      );
      if ((yield* Clock.currentTimeMillis) - started >= 30_000) delay = 1;
      yield* Effect.logWarning(
        "The iroh transport stopped. Retrying with the HTTPS tunnel available.",
        { delaySeconds: delay },
      );
      yield* Effect.sleep(Duration.seconds(delay));
      delay = Math.min(delay * 2, 60);
    }
  });

  yield* directory.changes.pipe(
    Stream.merge(Stream.tick("10 seconds"), { haltStrategy: "left" }),
    Stream.mapEffect(() => current),
    Stream.changesWith(sameSession),
    Stream.switchMap((plan) => (plan ? Stream.fromEffect(supervise(plan)) : Stream.empty)),
    Stream.runDrain,
  );
});

export const layer = (binary?: IrohBinary) => Layer.effectDiscard(forkParked(follow(binary)));
