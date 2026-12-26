// The computer dials out once. After the authenticated HTTP upgrade, the registry is the
// HTTP/2 client. One CONNECT stream per HTTP request / WebSocket, always to the app's dedicated
// loopback listener. No destination, port, or connect options come from the public request.
import * as NodeStream from "node:stream";
import * as NodeHttp from "node:http";
import * as NodeHttp2 from "node:http2";

const MAX_STREAMS = 128;
const PING_MS = 15_000;
const CONNECT_MS = 10_000;

function reject(socket, status) {
  socket.end(
    "HTTP/1.1 " +
      status +
      " " +
      NodeHttp.STATUS_CODES[status] +
      "\r\nContent-Length: 0\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n",
  );
}

function forwardedHeaders(headers, upgrade) {
  const result = { ...headers };
  const hop = (headers.connection ?? "")
    .toLowerCase()
    .split(",")
    .map((name) => name.trim());
  for (const name of [
    ...hop,
    "proxy-connection",
    "keep-alive",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "connection",
    "proxy-authorization",
    "proxy-authenticate",
  ]) {
    delete result[name];
  }
  if (upgrade) {
    result.connection = "Upgrade";
    result.upgrade = "websocket";
  }
  return result;
}

export function createTunnelRelay({
  server,
  api,
  store,
  config,
  now = () => Math.floor(Date.now() / 1000),
}) {
  const sessions = new Map();

  function current(peer) {
    const member = store.getDevice(peer.id);
    return (
      member !== null &&
      member.createdAt === peer.createdAt &&
      member.subdomain === peer.subdomain &&
      sessions.get(peer.host) === peer
    );
  }

  function remove(peer) {
    if (sessions.get(peer.host) === peer) sessions.delete(peer.host);
    peer.h2.destroy();
  }

  function maintain() {
    for (const peer of sessions.values()) {
      try {
        if (!current(peer) || peer.awaitingPing || peer.h2.closed || peer.h2.destroyed) {
          remove(peer);
          continue;
        }
        peer.awaitingPing = true;
        peer.h2.ping((error) => {
          if (error || sessions.get(peer.host) !== peer) return remove(peer);
          peer.awaitingPing = false;
          store.touch(peer.id, "tunnel", now());
        });
      } catch {
        remove(peer);
      }
    }
  }

  const timer = setInterval(maintain, PING_MS);
  timer.unref();

  function accept(req, socket, head) {
    socket.on("error", () => socket.destroy());
    if (
      req.method !== "GET" ||
      req.url !== "/v1/tunnel" ||
      req.headers.upgrade?.toLowerCase() !== "t3-device-v1" ||
      head.length !== 0 ||
      req.headers["transfer-encoding"] ||
      Number(req.headers["content-length"] ?? 0) !== 0
    ) {
      return reject(socket, 400);
    }
    const { status, device } = api.authorizeTunnel(req);
    if (status !== 101) return reject(socket, status);
    const host = device.subdomain + "." + config.domain;
    socket.setTimeout(0);
    socket.setNoDelay(true);
    // The net socket cannot be handed to HTTP/2 with the upgrade write still pending.
    socket.pause();
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: t3-device-v1\r\n\r\n",
      (error) => {
        if (error || socket.destroyed) return socket.destroy();
        register(socket, device, host);
      },
    );
  }

  function register(socket, device, host) {
    const h2 = NodeHttp2.connect("http://t3-host", {
      createConnection: () => socket,
      settings: { enablePush: false },
    });
    const peer = {
      id: device.id,
      createdAt: device.createdAt,
      subdomain: device.subdomain,
      host,
      h2,
      active: 0,
      awaitingPing: false,
    };
    const previous = sessions.get(host);
    sessions.set(host, peer);
    if (previous) remove(previous);
    h2.on("error", () => remove(peer));
    h2.on("goaway", () => remove(peer));
    h2.once("close", () => remove(peer));
    h2.once("remoteSettings", () => {
      if (sessions.get(host) === peer) store.touch(peer.id, "tunnel", now());
    });
  }
  server.on("upgrade", accept);

  function forward(req, res, head) {
    const socket = req.socket;
    const upgrade = res === null;
    const downstream = res ?? socket;
    let stream, upstream;
    let failed = false;
    const fail = (status = 502) => {
      if (failed) return;
      failed = true;
      upstream?.destroy();
      stream?.destroy();
      if (downstream.destroyed || downstream.writableEnded) return;
      if (res && !res.headersSent) {
        res.writeHead(status, { "cache-control": "no-store", connection: "close" });
        res.end();
      } else if (!res && !socket.bytesWritten) {
        reject(socket, status);
      } else {
        downstream.destroy();
      }
    };
    downstream.on("error", () => fail());
    if (
      !req.url?.startsWith("/") ||
      (upgrade && req.headers.upgrade?.toLowerCase() !== "websocket")
    )
      return fail(400);
    const host = (req.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");
    const peer = sessions.get(host);
    if (!peer) return fail(503);
    try {
      if (!current(peer) || peer.h2.closed || peer.h2.destroyed) {
        remove(peer);
        return fail(503);
      }
      if (peer.active >= MAX_STREAMS) return fail(503);
      stream = peer.h2.request(
        { ":method": "CONNECT", ":authority": "t3-host" },
        { endStream: false },
      );
    } catch {
      return fail(503);
    }
    peer.active++;
    const timeout = setTimeout(() => fail(504), CONNECT_MS);
    stream.on("error", () => fail());
    stream.once("close", () => {
      clearTimeout(timeout);
      peer.active--;
      if (!upstream) fail();
    });
    downstream.once("close", () => {
      upstream?.destroy();
      stream.destroy();
    });
    stream.once("response", (response) => {
      clearTimeout(timeout);
      if (downstream.destroyed || response[":status"] !== 200) return fail();
      const headers = forwardedHeaders(req.headers, upgrade);
      headers.host = req.headers.host;
      // Never pool a connection or resolve a public host. The only socket is the CONNECT stream.
      try {
        // HTTP/1 writes headers as strings and bodies as buffers. Normalize to bytes before
        // handing them to an HTTP/2 stream, including when both writes are corked together.
        const transport = NodeStream.Duplex.from({ readable: stream, writable: stream });
        transport.on("error", () => fail());
        upstream = NodeHttp.request({
          method: req.method,
          path: req.url,
          headers,
          createConnection: () => transport,
        });
      } catch {
        return fail(400);
      }
      upstream.on("error", () => fail());
      upstream.on("response", (reply) => {
        if (!res) return fail();
        reply.on("error", () => fail());
        res.writeHead(reply.statusCode, forwardedHeaders(reply.headers, false));
        res.flushHeaders();
        reply.pipe(res);
      });
      upstream.on("upgrade", (reply, remote, first) => {
        if (!upgrade || reply.headers.upgrade?.toLowerCase() !== "websocket") return fail();
        const lines = ["HTTP/1.1 101 Switching Protocols"];
        for (const [name, value] of Object.entries(forwardedHeaders(reply.headers, true))) {
          for (const v of [value].flat()) lines.push(name + ": " + v);
        }
        socket.write(lines.join("\r\n") + "\r\n\r\n");
        if (first.length) socket.write(first);
        if (head.length) remote.write(head);
        remote.once("close", () => socket.end());
        socket.pipe(remote).pipe(socket);
      });
      if (upgrade) upstream.end();
      else req.pipe(upstream);
    });
  }

  const ingress = NodeHttp.createServer((req, res) => forward(req, res));
  ingress.on("upgrade", (req, socket, head) => forward(req, null, head));
  ingress.headersTimeout = 10_000;
  function close() {
    clearInterval(timer);
    server.off("upgrade", accept);
    for (const peer of sessions.values()) remove(peer);
    ingress.closeAllConnections();
    ingress.close();
  }
  return { ingress, close, maintain };
}
