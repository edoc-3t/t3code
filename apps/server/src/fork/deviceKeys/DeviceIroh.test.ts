import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type DeviceKeysError,
  type DevicesSnapshot,
  FORK_DEVICE_KEYS_WS_METHODS,
  T3X_LOCAL_OWNER_SUBJECT,
} from "@t3tools/contracts/forkDeviceKeys";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as DeviceDirectory from "./DeviceDirectory.ts";
import * as DeviceIroh from "./DeviceIroh.ts";
import * as DeviceKeysService from "./DeviceKeysService.ts";
import { joinThisComputer, layerMemoryWith } from "./deviceHarness.testkit.ts";
import { makeDeviceRpcHandlers } from "./deviceRpcHandlers.ts";
import { FAKE_ORIGIN, FakeRegistry, layerFakeRegistry } from "./registryFake.testkit.ts";
import * as TunnelListener from "./TunnelListener.ts";

// A real child with the line protocol. Encode the incoming allow list in the
// returned port so every assertion waits on an observed response, not a sleep.
const worker = `
const send = value => console.log(JSON.stringify(value));
let secret;
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const m = JSON.parse(line);
  if (m.op === "id" && /^[0-9a-f]{64}$/.test(m.secret)) {
    secret = m.secret;
    send({id: "a".repeat(64)});
    return;
  }
  if (m.op !== "sync" || secret !== m.secret || m.targetPort !== 40123 ||
      m.relayUrl !== "${FAKE_ORIGIN}" || m.quicPort !== 7842 ||
      m.peers.some(id => id !== "b".repeat(64) || !m.allow.includes(id)) ||
      m.allow.some(id => !["b".repeat(64), "c".repeat(64)].includes(id))) {
    send({error:"unexpected command"});
    return;
  }
  const port = 30000 + (m.allow.includes("b".repeat(64)) ? 1 : 0) + (m.allow.includes("c".repeat(64)) ? 2 : 0);
  const ports = Object.fromEntries([...m.peers.map(id => [id,port]), ["c".repeat(64),49999]]);
  if (port === 30001) return send({ports}); // Older worker, no active path samples.
  send({ports,paths:{
    ["b".repeat(64)]:{kind:"direct",rttMs:14.6},
    ["c".repeat(64)]:{kind:"relay",rttMs:39}
  }});
});
`;

const layer = DeviceIroh.layer({
  executable: HostProcess.ExecutablePath.defaultValue(),
  args: ["-e", worker],
}).pipe(
  Layer.provideMerge(layerMemoryWith(layerFakeRegistry)),
  Layer.provideMerge(Layer.succeed(TunnelListener.TunnelListener, { port: Effect.succeed(40123) })),
  Layer.provideMerge(NodeServices.layer),
);

it.effect(
  "routes only fresh, visible peers through a registered endpoint and the local tunnel listener",
  () =>
    Effect.gen(function* () {
      const directory = yield* DeviceDirectory.DeviceDirectory;
      const service = yield* DeviceKeysService.DeviceKeysService;
      const registry = yield* FakeRegistry;
      const joined = yield* joinThisComputer();
      const pc = registry.addDevice({ kind: "computer", name: "Laptop" });
      const phone = registry.addDevice({ kind: "phone", name: "Pixel" });
      registry.state.devices = registry.state.devices.map((device) =>
        device.id === pc.id
          ? { ...device, irohEndpointId: "b".repeat(64) }
          : device.id === phone.id
            ? { ...device, irohEndpointId: "c".repeat(64) }
            : device,
      );
      registry.state.iroh = { relayUrl: "https://another.example.test" };
      yield* directory.sync;
      assert.isUndefined((yield* directory.state).iroh);
      assert.equal(registry.callsTo("registerIroh"), 0);

      const app = yield* makeDeviceRpcHandlers({ subject: T3X_LOCAL_OWNER_SUBJECT });
      const remote = yield* makeDeviceRpcHandlers({ subject: `t3x-device:computer:${pc.id}` });
      const subscribe = FORK_DEVICE_KEYS_WS_METHODS.subscribe;
      const snapshots: Stream.Stream<DevicesSnapshot, DeviceKeysError> = app[subscribe]();
      const until = (port: number | undefined) =>
        snapshots.pipe(
          Stream.filter(
            (snapshot) => snapshot.devices.find((d) => d.id === pc.id)?.irohPort === port,
          ),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );

      registry.state.iroh = { relayUrl: FAKE_ORIGIN, quicPort: 7842 };
      yield* directory.sync;
      const active = yield* until(30003);
      assert.equal(registry.callsTo("registerIroh"), 1);
      assert.equal(
        registry.state.devices.find((d) => d.id === joined.deviceId)?.irohEndpointId,
        "a".repeat(64),
      );
      assert.isUndefined(active.devices.find((d) => d.id === phone.id)?.irohPort);
      assert.isUndefined(active.devices.find((d) => d.id === phone.id)?.irohPath);
      assert.deepEqual(active.devices.find((d) => d.id === pc.id)?.irohPath, {
        kind: "direct",
        rttMs: 15,
      });
      assert.equal(
        (yield* remote[subscribe]().pipe(Stream.runHead, Effect.flip)).reason,
        "not_local_owner",
      );
      yield* directory.setVisibility({ mode: "hidden_from_selected", deviceIds: [phone.id] });
      assert.isUndefined((yield* until(30001)).devices.find((d) => d.id === pc.id)?.irohPath);
      // Laptop is still visible here, but it only receives our identity and
      // cannot authorize our endpoint. Do not probe a route it will reject.
      yield* directory.setVisibility({ mode: "hidden_from_selected", deviceIds: [pc.id] });
      const asymmetric = yield* until(undefined);
      assert.equal(asymmetric.devices.find((d) => d.id === pc.id)?.url, pc.entry.url);
      assert.isUndefined(asymmetric.devices.find((d) => d.id === pc.id)?.irohPath);
      yield* directory.setVisibility({ mode: "visible_to_all", deviceIds: [] });
      yield* until(30003);
      assert.equal(registry.callsTo("registerIroh"), 1);

      // Registry outage: the old list still authenticates HTTPS for a while,
      // but must not keep the short-lived local routes alive.
      registry.state.reachable = false;
      yield* TestClock.adjust("160 seconds");
      assert.isUndefined((yield* until(undefined)).devices.find((d) => d.id === pc.id)?.irohPath);
      registry.state.reachable = true;
      yield* directory.sync;
      yield* until(30003);
      assert.equal(registry.callsTo("registerIroh"), 2);
      yield* service.remove(pc.id);
      assert.isFalse(
        Option.getOrThrow((yield* directory.state).list).devices.some((d) => d.id === pc.id),
      );
      yield* service.leave;
      assert.isUndefined((yield* directory.state).iroh);
    }).pipe(Effect.provide(layer)),
);

it.effect("publishes active path changes without extra subscription events for RTT jitter", () =>
  Effect.gen(function* () {
    const registry = yield* FakeRegistry;
    const directory = yield* DeviceDirectory.DeviceDirectory;
    registry.state.iroh = { relayUrl: FAKE_ORIGIN };
    yield* joinThisComputer();
    const pc = registry.addDevice({ kind: "computer", name: "Laptop" });
    const endpoint = "b".repeat(64);
    registry.state.devices = registry.state.devices.map((device) =>
      device.id === pc.id ? { ...device, irohEndpointId: endpoint } : device,
    );
    yield* directory.sync;
    const seen = yield* directory.changes.pipe(
      Stream.take(6),
      Stream.map((snapshot) => {
        const target = snapshot.devices.find((d) => d.id === pc.id);
        return [target?.irohPort, target?.irohPath?.kind, target?.irohPath?.rttMs];
      }),
      Stream.runCollect,
      Effect.forkChild({ startImmediately: true }),
    );
    const listener = { irohPort: 30001 };
    const sample = (kind: "direct" | "relay", rttMs: number) =>
      directory.setIrohRoutes(new Map([[endpoint, { ...listener, irohPath: { kind, rttMs } }]]));
    yield* directory.setIrohRoutes(new Map([[endpoint, listener]]));
    yield* sample("direct", 10);
    yield* sample("direct", 19);
    yield* directory.sync;
    yield* sample("relay", 56);
    yield* directory.setIrohRoutes(new Map([[endpoint, listener]]));
    assert.deepEqual(Array.from(yield* Fiber.join(seen)), [
      [undefined, undefined, undefined],
      [30001, undefined, undefined],
      [30001, "direct", 10],
      [30001, "direct", 19],
      [30001, "relay", 56],
      [30001, undefined, undefined],
    ]);
  }).pipe(Effect.provide(layerMemoryWith(layerFakeRegistry))),
);
