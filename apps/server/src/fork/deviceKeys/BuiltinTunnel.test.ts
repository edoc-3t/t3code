// oxlint-disable effecttsgo/node-builtin-import -- Exercise real TLS upgrade, HTTP/2 streams, and TCP half-close.
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeHttp2 from "node:http2";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import * as Clock from "effect/Clock";
import { assert, it } from "@effect/vitest";
import { generateDeviceKey } from "@t3tools/shared/forkDeviceKeys/jws";
import { verifyRequestProof } from "@t3tools/shared/forkDeviceKeys/proof";

import { startBuiltinTunnel, TunnelRejected } from "./BuiltinTunnel.ts";

const trustedCaFile = NodePath.resolve(
  import.meta.dirname,
  "../../peer/fixtures/localhost-cert.pem",
);
const tls = {
  key: NodeFS.readFileSync(
    NodePath.resolve(import.meta.dirname, "../../peer/fixtures/localhost-key.pem"),
  ),
  cert: NodeFS.readFileSync(trustedCaFile),
};

async function listen(server: NodeNet.Server) {
  server.listen(0, "127.0.0.1");
  await NodeEvents.EventEmitter.once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No loopback port");
  return address.port;
}

it("upgrades with a signed proof, multiplexes through one listener, and closes cleanly", async () => {
  const key = generateDeviceKey();
  const registry = NodeHttps.createServer(tls);
  const echo = NodeNet.createServer({ allowHalfOpen: true }, (socket) => socket.pipe(socket));
  const registryOrigin = `https://127.0.0.1:${await listen(registry)}`;
  const localPort = await listen(echo);
  const incoming = Promise.withResolvers<NodeHttp2.ClientHttp2Session>();
  registry.once("upgrade", (req, socket, head) => {
    try {
      assert.equal(req.url, "/v1/tunnel");
      assert.equal(req.headers.upgrade, "t3-device-v1");
      verifyRequestProof(String(req.headers["t3x-proof"]), {
        jwk: key.jwk,
        method: "GET",
        htu: `${registryOrigin}/v1/tunnel`,
        now: Math.floor(Clock.Clock.defaultValue().currentTimeMillisUnsafe() / 1000),
        body: new Uint8Array(),
      });
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: t3-device-v1\r\n\r\n",
        (error) => {
          if (error) {
            incoming.reject(error);
            return;
          }
          if (head.length > 0) socket.unshift(head);
          incoming.resolve(NodeHttp2.connect(registryOrigin, { createConnection: () => socket }));
        },
      );
    } catch (error) {
      socket.destroy();
      incoming.reject(error);
    }
  });
  const tunnel = startBuiltinTunnel({
    registryOrigin,
    deviceId: key.id,
    privateKey: key.privateKey,
    localPort,
    trustedCaFile,
  });
  try {
    const [peer] = await Promise.all([incoming.promise, tunnel.ready]);
    await new Promise<void>((resolve, reject) =>
      peer.ping((error) => (error ? reject(error) : resolve())),
    );
    assert.equal(peer.remoteSettings.maxConcurrentStreams, 128);
    const bytes = Buffer.from([0, 255, 4, 8, 0, 127]);
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        const stream = peer.request({ ":method": "CONNECT", ":authority": "t3-host" });
        const [headers] = await NodeEvents.EventEmitter.once(stream, "response");
        assert.equal(headers[":status"], 200);
        stream.end(bytes);
        const chunks: Buffer[] = [];
        for await (const chunk of stream) chunks.push(chunk);
        assert.deepEqual(Buffer.concat(chunks), bytes);
      }),
    );
    const invalid = peer.request({ ":method": "CONNECT", ":authority": "other" });
    const [headers] = await NodeEvents.EventEmitter.once(invalid, "response");
    assert.equal(headers[":status"], 403);
    invalid.close();
    const closed = NodeEvents.EventEmitter.once(peer, "close");
    peer.close();
    await closed;
    assert.instanceOf(await tunnel.closed, Error);
  } finally {
    tunnel.close();
    registry.close();
    echo.close();
  }
});

it("reports a rejected upgrade without connecting to the listener", async () => {
  const key = generateDeviceKey();
  const registry = NodeHttps.createServer(tls);
  const registryOrigin = `https://127.0.0.1:${await listen(registry)}`;
  registry.once("upgrade", (_req, socket) =>
    socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"),
  );
  const tunnel = startBuiltinTunnel({
    registryOrigin,
    deviceId: key.id,
    privateKey: key.privateKey,
    localPort: 1,
    trustedCaFile,
  });
  try {
    const error = await tunnel.ready.catch((error: unknown) => error);
    assert.instanceOf(error, TunnelRejected);
    assert.equal(error.status, 403);
    assert.equal(await tunnel.closed, error);
  } finally {
    tunnel.close();
    registry.close();
  }
});
