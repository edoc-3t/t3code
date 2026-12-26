// A single signed reverse HTTP/2 session. DeviceTunnel owns the retry schedule and membership.
// oxlint-disable effecttsgo/global-timers -- The Node HTTP/2 session refreshes and unrefs its watchdog at the socket callback boundary.
// oxlint-disable effecttsgo/node-builtin-import -- An HTTP/1.1 upgrade hands the live TLS socket to node:http2.
import * as NodeFS from "node:fs";
import * as NodeHttp2 from "node:http2";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import * as NodeTimers from "node:timers";

import * as Clock from "effect/Clock";
import * as Schema from "effect/Schema";
import { canonicalOrigin, signRequestProof } from "@t3tools/shared/forkDeviceKeys/proof";

const UPGRADE = "t3-device-v1";
const HANDSHAKE_TIMEOUT_MS = 15_000;
const HEARTBEAT_TIMEOUT_MS = 90_000;

export interface BuiltinTunnelOptions {
  readonly registryOrigin: string;
  readonly deviceId: string;
  readonly privateKey: Uint8Array;
  readonly localPort: number;
  readonly trustedCaFile?: string | undefined;
}

export class TunnelRejected extends Schema.TaggedError<TunnelRejected>()("TunnelRejected", {
  status: Schema.Number,
}) {
  override get message() {
    return `The registry rejected the tunnel (HTTP ${this.status}).`;
  }
}

export function startBuiltinTunnel(options: BuiltinTunnelOptions) {
  const htu = `${canonicalOrigin(options.registryOrigin)}/v1/tunnel`;
  const proof = signRequestProof({
    kid: options.deviceId,
    privateKey: options.privateKey,
    method: "GET",
    htu,
    iat: Math.floor(Clock.Clock.defaultValue().currentTimeMillisUnsafe() / 1000),
  });
  const req = NodeHttps.request(htu, {
    method: "GET",
    agent: false,
    ...(options.trustedCaFile ? { ca: NodeFS.readFileSync(options.trustedCaFile) } : {}),
    headers: { Connection: "Upgrade", Upgrade: UPGRADE, "T3X-Proof": proof },
  });
  const ready = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<Error | undefined>();
  const locals = new Set<NodeNet.Socket>();
  let session: NodeHttp2.ServerHttp2Session | undefined;
  let stopped = false;
  let timeout = NodeTimers.setTimeout(
    () => stop(new Error("Tunnel handshake timed out.")),
    HANDSHAKE_TIMEOUT_MS,
  );
  timeout.unref();

  function stop(reason?: Error) {
    if (stopped) return;
    stopped = true;
    NodeTimers.clearTimeout(timeout);
    for (const local of locals) local.destroy();
    session?.destroy();
    req.destroy();
    ready.reject(reason ?? new Error("Tunnel closed before connecting."));
    closed.resolve(reason);
  }

  req.on("error", stop);
  req.once("response", (res) => {
    res.destroy();
    stop(new TunnelRejected({ status: res.statusCode ?? 0 }));
  });
  req.once("upgrade", (res, socket, head) => {
    if (stopped || res.statusCode !== 101 || res.headers.upgrade?.toLowerCase() !== UPGRADE) {
      socket.destroy();
      stop(new Error("The registry did not accept the device tunnel upgrade."));
      return;
    }
    socket.on("error", stop);
    socket.once("close", () => stop(new Error("The tunnel connection closed.")));
    try {
      if (head.length > 0) socket.unshift(head);
      session = NodeHttp2.performServerHandshake(socket, {
        settings: { maxConcurrentStreams: 128 },
      });
    } catch (cause) {
      socket.destroy();
      stop(cause instanceof Error ? cause : new Error("Tunnel handshake failed."));
      return;
    }
    session.on("error", stop);
    session.once("close", () => stop(new Error("The registry closed the tunnel.")));
    session.once("goaway", () => stop(new Error("The registry ended the tunnel.")));
    session.on("stream", (stream, headers) => {
      stream.on("error", () => stream.destroy());
      if (stopped || headers[":method"] !== "CONNECT" || headers[":authority"] !== "t3-host") {
        stream.respond({ ":status": 403 }, { endStream: true });
        return;
      }
      // The only destination is this process's private listener, never a peer-supplied address.
      const local = NodeNet.connect({
        host: "127.0.0.1",
        port: options.localPort,
        allowHalfOpen: true,
      });
      locals.add(local);
      stream.once("close", () => local.destroy());
      local.once("close", () => {
        locals.delete(local);
        if (!stream.writableEnded) stream.destroy();
      });
      local.on("error", () => {
        if (stream.destroyed || stream.closed) return;
        if (!stream.headersSent) stream.respond({ ":status": 502 }, { endStream: true });
        else stream.destroy();
      });
      local.once("connect", () => {
        if (stream.destroyed || stream.closed || stopped) return local.destroy();
        stream.respond({ ":status": 200 });
        stream.pipe(local);
        local.pipe(stream);
      });
    });
    session.once("remoteSettings", () => {
      if (stopped) return;
      NodeTimers.clearTimeout(timeout);
      timeout = NodeTimers.setTimeout(
        () => stop(new Error("The registry stopped sending heartbeats.")),
        HEARTBEAT_TIMEOUT_MS,
      );
      timeout.unref();
      ready.resolve();
    });
    // Node sends the PING acknowledgement. The watchdog detects a silent registry, including while idle.
    session.on("ping", () => {
      if (!stopped) timeout.refresh();
    });
  });
  req.end();
  return { ready: ready.promise, closed: closed.promise, close: () => stop() };
}
