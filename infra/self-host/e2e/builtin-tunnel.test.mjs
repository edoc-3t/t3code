// Real host client + registry + two HTTP servers, all on ephemeral loopback ports.
// Run with Node 24+, workspace dependencies and openssl. No Docker, external DNS or T3 account.
// On Linux, set T3X_CADDY_BIN=/path/to/caddy to exercise both TLS routes through the deployment config.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { startBuiltinTunnel } from "../../../apps/server/src/fork/deviceKeys/BuiltinTunnel.ts";
import {
  startTestRegistry,
  createClock,
  testConfig,
  enroll,
  rawRequest,
} from "../registry/testkit.mjs";
import { createTunnelRelay } from "../registry/tunnel.mjs";

const assert = NodeAssert;
const { execFileSync, spawn } = NodeChildProcess;
const { once } = NodeEvents;
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = NodeFS;
const { createServer, request } = NodeHttp;
const { createServer: createSecureServer, request: httpsRequest } = NodeHttps;
const { tmpdir } = NodeOS;
const { join } = NodePath;
const { test } = NodeTest;

const caddyBinary = process.env.T3X_CADDY_BIN;

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

// Use loopback for all traffic. SNI and Host carry the simulated public hostname.
function tlsOptions(host, ca) {
  return { ca, servername: host.split(":")[0], agent: false };
}

function secureRequest({ port, method, headers, path, body, ca }) {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        host: "127.0.0.1",
        port,
        method,
        headers,
        path,
        ...tlsOptions(headers.host, ca),
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () =>
          resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString() }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

async function startCaddy({ dir, key, cert, port, registryPort, ingressPort, ca }) {
  const conf = join(dir, "conf");
  mkdirSync(join(dir, "sites"));
  execFileSync("bash", [join(import.meta.dirname, "../caddy/conf.sh"), conf, "--test"]);
  // Keep the production handlers. Substitute only local paths, listeners, the
  // apex (localhost resolves without DNS), and a temporary certificate.
  const file = join(conf, "Caddyfile");
  const localTls = "tls " + cert + " " + key;
  const config = readFileSync(file, "utf8")
    .replaceAll("/etc/caddy/", dir + "/")
    .replace(
      "local_certs",
      [
        "admin off",
        "skip_install_trust",
        "auto_https disable_redirects",
        "default_bind 127.0.0.1",
        "https_port " + port,
      ].join("\n"),
    )
    .replace("{$T3X_DOMAIN} {", "localhost {")
    .replace("tls internal", localTls)
    .replace(/tls\s*\{\s*on_demand\s*\}/, localTls);
  writeFileSync(file, config);
  const child = spawn(caddyBinary, ["run", "--config", file, "--adapter", "caddyfile"], {
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      XDG_CONFIG_HOME: dir,
      XDG_DATA_HOME: dir,
      T3X_DOMAIN: "registry.test",
      T3X_REGISTRY_API: "127.0.0.1:" + registryPort,
      T3X_REGISTRY_VHOST: "127.0.0.1:" + ingressPort,
    },
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  await once(child, "spawn");
  let log = "";
  const ready = Promise.withResolvers();
  child.stderr.on("data", (data) => {
    log = (log + data).slice(-3000);
    if (log.includes("serving initial configuration")) ready.resolve();
  });
  const stopped = once(child, "exit").then(() => {
    ready.reject(new Error("Caddy exited before it was ready: " + log));
  });
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await stopped;
  };
  try {
    await ready.promise;
    const result = await secureRequest({
      port,
      ca,
      method: "GET",
      path: "/v1/info",
      headers: { host: "localhost:" + port },
    });
    assert.equal(result.status, 200);
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}

function openSocket(port, host, ca) {
  return new Promise((resolve, reject) => {
    const req = (ca ? httpsRequest : request)({
      host: "127.0.0.1",
      port,
      path: "/ws",
      ...(ca ? tlsOptions(host, ca) : {}),
      headers: { host, connection: "Upgrade", upgrade: "websocket" },
    });
    req.on("upgrade", (_res, socket) => resolve(socket));
    req.on("response", (res) => {
      res.resume();
      reject(new Error("Upgrade failed " + res.statusCode));
    });
    req.on("error", reject);
    req.end();
  });
}

test(
  "built-in reverse tunnel routes two hosts, streams, reconnects, and drops removed members" +
    (caddyBinary ? " via Caddy" : ""),
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "edoc-test-"));
    const key = join(dir, "test-key.pem");
    const cert = join(dir, "test-cert.pem");
    let stopCaddy;
    t.after(async () => {
      await stopCaddy?.();
      rmSync(dir, { recursive: true, force: true });
    });
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-nodes",
        "-newkey",
        "rsa:2048",
        "-days",
        "1",
        "-keyout",
        key,
        "-out",
        cert,
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=IP:127.0.0.1,DNS:localhost,DNS:*.registry.test",
      ],
      { stdio: "pipe", windowsHide: true },
    );
    const edge = createSecureServer({ key: readFileSync(key), cert: readFileSync(cert) });
    const port = await listen(edge);
    const registryOrigin = (caddyBinary ? "https://localhost:" : "https://127.0.0.1:") + port;
    const config = testConfig({
      publicOrigin: registryOrigin,
      domain: "registry.test",
      publicPort: port,
    });
    const registry = await startTestRegistry({
      config,
      // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- The production client signs a real-time proof. The registry checks its timestamp.
      clock: createClock(Math.floor(Date.now() / 1000)),
    });
    const relay = createTunnelRelay({
      server: caddyBinary ? registry.server : edge,
      api: registry.api,
      store: registry.store,
      config,
    });
    const ingressPort = await listen(relay.ingress);
    const ingress = caddyBinary ? port : ingressPort;
    const ca = caddyBinary ? readFileSync(cert) : undefined;
    const open = new Set();
    const targets = [];
    t.after(async () => {
      for (const tunnel of open) tunnel.close();
      relay.close();
      for (const server of [...targets, edge]) {
        if (!server.listening) continue;
        server.closeAllConnections();
        server.close();
      }
      await registry.close();
    });
    if (caddyBinary) {
      // Release the reserved listener so Caddy can serve TLS on the pinned port.
      edge.close();
      await once(edge, "close");
      stopCaddy = await startCaddy({
        dir,
        key,
        cert,
        port,
        registryPort: registry.port,
        ingressPort,
        ca,
      });
    }
    const alpha = await enroll(registry, { name: "Alpha" });
    const beta = await enroll(registry, { name: "Beta" });
    const phone = await enroll(registry, { name: "Phone", kind: "phone" });
    async function connect(device, name) {
      const target = createServer(async (req, res) => {
        if (caddyBinary) {
          assert.equal(
            req.headers.host,
            (name.startsWith("A") ? "alpha" : "beta") + ".registry.test:" + port,
          );
          assert.equal(req.headers["x-t3x-client-ip"], "127.0.0.1");
        }
        const input = [];
        for await (const data of req) input.push(data);
        res.writeHead(200, { "content-type": "text/plain", "x-host": name });
        res.write(name + ":" + req.url + ":");
        res.end(Buffer.concat(input));
      });
      target.on("upgrade", (_req, socket) => {
        socket.on("error", () => socket.destroy());
        socket.write(
          "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
        );
        socket.on("data", (bytes) => socket.write(bytes));
      });
      targets.push(target);
      const tunnel = startBuiltinTunnel({
        registryOrigin,
        localPort: await listen(target),
        trustedCaFile: cert,
        deviceId: device.id,
        privateKey: Buffer.from(device.privateKey.export({ format: "jwk" }).d, "base64url"),
      });
      open.add(tunnel);
      await tunnel.ready;
      return tunnel;
    }
    const [first, second] = await Promise.all([connect(alpha, "A"), connect(beta, "B")]);
    const host = (name) => name + ".registry.test:" + port;
    const send = (name, body = "hello") =>
      (ca ? secureRequest : rawRequest)({
        ca,
        port: ingress,
        method: "POST",
        path: "/data?q=1",
        headers: { host: host(name), "content-length": String(body.length) },
        body: Buffer.from(body),
      });
    assert.equal((await send("unknown")).status, 503);
    const initial = await send("alpha");
    assert.equal(initial.status, 200);
    assert.equal(initial.text, "A:/data?q=1:hello");
    await assert.rejects(connect(phone, "phone"), { status: 403 });
    for (let i = 0; i < 32; i++) {
      assert.equal((await send("alpha", String(i))).text, "A:/data?q=1:" + i);
    }
    const socket = await openSocket(ingress, host("alpha"), ca);
    t.after(() => socket.destroy());
    const data = once(socket, "data");
    socket.write("echo");
    assert.equal((await data)[0].toString(), "echo");
    const payload = "x".repeat(256 * 1024);
    await Promise.all(
      Array.from({ length: 12 }, async (_, i) => {
        const reply = await send(i % 2 ? "alpha" : "beta", payload);
        assert.equal(reply.status, 200);
        assert.equal(reply.text, (i % 2 ? "A" : "B") + ":/data?q=1:" + payload);
      }),
    );
    const disconnected = once(socket, "close");
    await connect(alpha, "A2");
    await Promise.all([first.closed, disconnected]);
    assert.equal((await send("alpha")).text, "A2:/data?q=1:hello");
    assert.equal((await alpha.send("DELETE", "/v1/devices/" + beta.id)).status, 200);
    relay.maintain();
    await second.closed;
    assert.equal((await send("beta")).status, 503);
    assert.equal((await send("alpha")).status, 200);
  },
);
