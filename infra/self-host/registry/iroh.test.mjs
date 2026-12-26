import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { Store } from "./db.mjs";
import { createIrohAccessServer, loadConfig } from "./server.mjs";
import { cliInvite, enroll, rawRequest, startTestRegistry, testConfig } from "./testkit.mjs";

const assert = NodeAssert;
const { test } = NodeTest;
const first = "ab".repeat(32);
const second = "01".repeat(32);
const bind = (device, endpointId) => device.send("POST", "/v1/iroh", { json: { endpointId } });
const list = async (device) => (await device.send("GET", "/v1/devices")).json;

async function fixture(t, options = {}) {
  const reg = await startTestRegistry({ config: testConfig({ irohEnabled: true, ...options }) });
  const access = createIrohAccessServer(reg);
  await new Promise((resolve) => access.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => access.close(resolve));
    await reg.close();
  });
  const check = (endpointId, overrides = {}) =>
    rawRequest({
      port: access.address().port,
      method: "POST",
      path: "/iroh-access",
      headers: { "x-iroh-endpoint-id": endpointId },
      ...overrides,
    });
  return { reg, check };
}

test("old and disabled deployments neither accept new bindings nor advertise routes", async (t) => {
  const config = loadConfig({ T3X_PUBLIC_ORIGIN: "https://registry.test" });
  assert.equal(config.irohEnabled, false);
  const { reg, check } = await fixture(t, config);
  const device = await enroll(reg);
  assert.equal((await bind(device, first)).status, 404);
  assert.equal(reg.store.hasIrohEndpoint(first), false);
  // A rollback may leave a previously valid binding on disk.
  reg.store.bindIrohEndpoint(reg.store.getDevice(device.id), first);
  const result = await list(device);
  assert.equal("iroh" in result, false);
  assert.equal("irohEndpointId" in result.devices[0], false);
  assert.equal((await check(first)).status, 403);
});

test("endpoint binding uses the member proof over exactly one lowercase hex ID", async (t) => {
  const { reg } = await fixture(t);
  const device = await enroll(reg);
  const path = "/v1/iroh";
  assert.equal((await rawRequest({ port: reg.port, method: "POST", path })).status, 401);
  const changed = await device.send("POST", path, {
    json: { endpointId: first },
    signBody: Buffer.from(JSON.stringify({ endpointId: second })),
  });
  assert.equal(changed.status, 401);
  for (const id of [
    first.toUpperCase(),
    first.slice(1),
    first + "0",
    "xx".repeat(32),
    [first],
    null,
  ]) {
    assert.equal((await bind(device, id)).status, 400);
  }
  const extra = await device.send("POST", path, { json: { endpointId: first, deviceId: "other" } });
  assert.equal(extra.status, 400);
  assert.equal(reg.store.hasIrohEndpoint(first), false);
});

test("unique, idempotent bindings rotate atomically and disappear on removal by another writer", async (t) => {
  const { reg, check } = await fixture(t);
  const computer = await enroll(reg, { name: "Desktop" });
  const phone = await enroll(reg, { name: "Phone", kind: "phone" });
  const before = reg.store.rev;
  assert.equal((await check(first)).status, 403);
  assert.deepEqual((await bind(computer, first)).json, { ok: true });
  assert.equal((await bind(computer, first)).status, 200);
  assert.equal(reg.store.rev, before + 1);
  assert.equal((await bind(phone, second)).status, 200);
  assert.equal((await bind(phone, first)).status, 409);
  assert.equal(reg.store.rev, before + 2);
  const devices = await list(phone);
  assert.deepEqual(devices.iroh, { relayUrl: reg.config.publicOrigin });
  assert.equal(devices.devices.find((d) => d.id === phone.id).irohEndpointId, second);
  assert.equal(devices.devices.find((d) => d.id === computer.id).irohEndpointId, first);
  assert.equal((await check(first)).text, "true");
  assert.equal((await check(first, { method: "GET" })).status, 403);
  assert.equal((await check(first, { port: reg.port })).status, 404);
  assert.equal((await check(first.toUpperCase())).status, 403);

  const stale = reg.store.getDevice(computer.id);
  const writer = Store.open(reg.dbPath);
  try {
    writer.removeDevice(computer.id, reg.clock.now());
  } finally {
    writer.close();
  }
  assert.equal((await check(first)).status, 403);
  assert.equal((await bind(computer, first)).status, 401);
  assert.equal((await computer.join(await cliInvite(reg))).status, 201);
  assert.throws(() => reg.store.bindIrohEndpoint(stale, first), { code: "device_unknown" });
  assert.equal((await bind(phone, first)).status, 200);
  assert.equal((await check(second)).status, 403);
  assert.equal((await check(first)).text, "true");
  assert.equal((await phone.send("DELETE", `/v1/devices/${phone.id}`)).status, 200);
  assert.equal((await check(first)).status, 403);
});

test("QAD is explicit; a hidden computer's endpoint never reaches other devices", async (t) => {
  const { reg } = await fixture(
    t,
    loadConfig({
      T3X_PUBLIC_ORIGIN: "https://registry.test:18443",
      T3X_IROH_ENABLED: "1",
      T3X_IROH_QAD_ENABLED: "1",
    }),
  );
  const owner = await enroll(reg, { name: "Owner" });
  const other = await enroll(reg, { name: "Other" });
  const phone = await enroll(reg, { name: "Phone", kind: "phone" });
  await bind(owner, first);
  await owner.send("PUT", "/v1/devices/self/visibility", {
    json: { mode: "hidden_from_all", deviceIds: [] },
  });
  const own = await list(owner);
  assert.deepEqual(own.iroh, { relayUrl: reg.config.publicOrigin, quicPort: 7842 });
  assert.equal(own.devices.find((d) => d.id === owner.id).irohEndpointId, first);
  const view = await list(other);
  assert.deepEqual(view.hiddenPeers, [{ id: owner.id, kind: "computer", jwk: owner.jwk }]);
  for (const result of [view, await list(phone)]) {
    assert.equal(JSON.stringify(result).includes(first), false);
  }
});
