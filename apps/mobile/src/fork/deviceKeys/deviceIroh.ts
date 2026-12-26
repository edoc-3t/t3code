import type { RegistryDevicesResponse } from "@t3tools/contracts/forkDeviceKeys";
import { canonicalOrigin } from "@t3tools/shared/forkDeviceKeys/proof";

import type { SecretStore } from "./deviceKey";
import {
  registerIrohEndpoint,
  type RegistryEnvironment,
  type RegistryTarget,
} from "./registryClient";

export interface IrohNative {
  readonly request: (input: string) => Promise<string>;
}

export interface IrohPath {
  readonly kind: "direct" | "relay";
  readonly rttMs: number;
}

const KEY_ITEM = "t3x.irohKey.v1";
const HEX = /^[0-9a-f]{64}$/;
// The native listener also expires independently if JS is suspended.
const LEASE_SECONDS = 180;

async function loadSecret(store: SecretStore, registry: RegistryEnvironment): Promise<string> {
  const existing = await store.getItemAsync(KEY_ITEM);
  if (existing !== null && HEX.test(existing)) return existing;
  const secret = Array.from(registry.randomBytes(32), (n) => n.toString(16).padStart(2, "0")).join(
    "",
  );
  if (!HEX.test(secret)) throw new Error("Invalid endpoint key length.");
  await store.setItemAsync(KEY_ITEM, secret);
  return secret;
}

async function request(native: IrohNative, input: object) {
  const result: unknown = JSON.parse(await native.request(JSON.stringify(input)));
  if (!result || typeof result !== "object" || "error" in result) {
    throw new Error("Native route unavailable.");
  }
  return result;
}

/** Only the current verified directory may grant or renew a local route. Ports never go on disk. */
export function createMobileIroh(loadNative: () => Promise<IrohNative | null>) {
  let session: { native: IrohNative; secret: string; id: string; now: () => number } | undefined;
  let pendingKey: Promise<string> | undefined;
  let generation = 0;
  let validUntil = 0;
  const ports = new Map<string, number>();
  // A leave can race an in-flight native sync. Always stop after that sync, never before it.
  let nativeQueue = Promise.resolve();
  function send(native: IrohNative, input: object) {
    const result = nativeQueue.then(() => request(native, input));
    nativeQueue = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  function stop() {
    generation++;
    ports.clear();
    const previous = session;
    session = undefined;
    if (previous) void send(previous.native, { op: "stop" });
    return nativeQueue;
  }

  async function sync(
    deps: { readonly store: SecretStore; readonly registry: RegistryEnvironment },
    target: RegistryTarget,
    list: RegistryDevicesResponse,
  ) {
    const revision = ++generation;
    try {
      const config = list.iroh;
      if (!config || canonicalOrigin(config.relayUrl) !== target.origin) return stop();
      const peers = new Set<string>();
      for (const device of list.devices) {
        if (device.kind === "computer" && device.environmentId && device.irohEndpointId) {
          peers.add(device.irohEndpointId);
        }
      }
      if (!peers.size) return stop();
      for (const id of ports.keys()) if (!peers.has(id)) ports.delete(id);
      const self = list.devices.find((device) => device.id === target.key.id);
      if (session && self?.irohEndpointId !== session.id) {
        // The registry no longer has this binding. Re-authorize before renewing any listener.
        stop();
        return;
      }
      if (!session) {
        const native = await loadNative();
        if (!native || revision !== generation) return;
        pendingKey = loadSecret(deps.store, deps.registry);
        const secret = await pendingKey;
        if (revision !== generation) return;
        pendingKey = undefined;
        const answer = await send(native, { op: "id", secret });
        if (revision !== generation) return;
        if (!("id" in answer) || typeof answer.id !== "string" || !HEX.test(answer.id))
          return stop();
        await registerIrohEndpoint(deps.registry, target, answer.id);
        if (revision !== generation) return;
        session = { native, secret, id: answer.id, now: deps.registry.nowSeconds };
      }
      // Each fresh list renews the lease, including when the registry revision is unchanged.
      const deadline = deps.registry.nowSeconds() + LEASE_SECONDS;
      const answer = await send(session.native, {
        op: "sync",
        secret: session.secret,
        relayUrl: target.origin,
        quicPort: config.quicPort,
        peers: [...peers],
      });
      if (revision !== generation) return;
      if (!("ports" in answer) || !answer.ports || typeof answer.ports !== "object") return stop();
      ports.clear();
      for (const endpointId of peers) {
        const port: unknown = (answer.ports as Record<string, unknown>)[endpointId];
        if (typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535) {
          ports.set(endpointId, port);
        }
      }
      validUntil = deadline;
      // A local port only means that we can dial. Show a path only for an active stream.
      if (!("paths" in answer) || typeof answer.paths !== "object" || !answer.paths) return;
      const paths = new Map<string, IrohPath>();
      for (const [id, path] of Object.entries(answer.paths)) {
        if (!ports.has(id) || !path || (path.kind !== "direct" && path.kind !== "relay")) continue;
        if (!Number.isSafeInteger(path.rttMs) || path.rttMs < 0) continue;
        paths.set(id, { kind: path.kind, rttMs: path.rttMs });
      }
      if (paths.size) return paths;
    } catch {
      // A failed optional transport must not mark the registry unreachable or block normal routes.
      if (revision === generation) await stop();
    }
  }

  return {
    sync,
    port: (endpointId: string) =>
      session && session.now() < validUntil ? ports.get(endpointId) : undefined,
    networkChange: () => {
      if (session) void send(session.native, { op: "networkChange" });
    },
    forget: async (store: SecretStore) => {
      // Do not let an in-flight keychain write recreate a key after leaving the registry.
      await Promise.all([stop(), pendingKey?.catch(() => {})]);
      pendingKey = undefined;
      await store.deleteItemAsync(KEY_ITEM);
    },
  };
}

export const mobileIroh = createMobileIroh(async () => {
  const { requireOptionalNativeModule } = await import("expo");
  const native = requireOptionalNativeModule<IrohNative & { isAvailable(): Promise<boolean> }>(
    "T3Iroh",
  );
  return native && (await native.isAvailable()) ? native : null;
});
