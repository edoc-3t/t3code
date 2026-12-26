import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { PreparedConnection } from "../connection/model.ts";
import { DeviceKeyAuthorization } from "../fork/deviceKeys/DeviceKeyAuthorization.ts";
import {
  COMPUTER_URL,
  DEVICE_ID,
  ENVIRONMENT_ID,
  THUMBPRINT,
  computer,
  deviceEntry,
  makeRig,
  route,
  view,
} from "../fork/deviceKeys/deviceAuthorization.testkit.ts";
import { ManagedRelayDpopSigner } from "../relay/managedRelay.ts";
import { layerRemoteHttpClient } from "../rpc/http.ts";
import { resolveDeviceHubAccess } from "./deviceHubAccess.ts";
import { createPreviewTunnelUrlReader } from "./previewTunnel.ts";

it.effect.each([
  { failLoopback: false, base: "http://127.0.0.1:41234" },
  { failLoopback: true, base: COMPUTER_URL },
])(
  "issues media tickets and streams via $base while signing the computer URL",
  ({ failLoopback, base }) =>
    Effect.gen(function* () {
      const rig = yield* makeRig({ view: view([computer({ irohPort: 41234 })]), failLoopback });
      const prepared: PreparedConnection = {
        ...(yield* rig.authorization.prepare(route())),
        target: deviceEntry(DEVICE_ID, ENVIRONMENT_ID).target,
        authorizer: "t3x-device",
      };
      const requests: string[] = [];
      const proofs: string[] = [];
      const layer = Layer.mergeAll(
        Layer.succeed(DeviceKeyAuthorization, rig.authorization),
        Layer.succeed(
          ManagedRelayDpopSigner,
          ManagedRelayDpopSigner.of({
            thumbprint: Effect.succeed(THUMBPRINT),
            createProof: ({ url }) =>
              Effect.sync(() => {
                proofs.push(url);
                return "proof";
              }),
          }),
        ),
        layerRemoteHttpClient(async (url) => {
          requests.push(String(url));
          return Response.json({ ticket: "media", expiresAt: "2099-01-01T00:00:00.000Z" });
        }),
      );
      const hub = yield* resolveDeviceHubAccess({ prepared, hubBasePath: "/api/device-hub" }).pipe(
        Effect.provide(layer),
      );
      const socketBase = base.replace(/^http/, "ws");
      expect(hub).toEqual({
        httpBase: base + "/api/device-hub",
        wsBase: socketBase + "/api/device-hub",
        query: { wsTicket: "media" },
        credentials: false,
      });
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      const readTunnel = createPreviewTunnelUrlReader({
        runtime: Atom.runtime(layer),
        registry,
        preparedConnectionAtom: () => Atom.make(Option.some(prepared)),
      });
      const url = yield* Effect.promise(() => readTunnel(ENVIRONMENT_ID));
      expect(url).toBe(socketBase + "/api/preview/tunnel?wsTicket=media");
      const path = "/api/auth/websocket-ticket/media";
      expect(requests).toEqual([base + path, base + path]);
      expect(proofs).toEqual([COMPUTER_URL + path, COMPUTER_URL + path]);
    }),
);
