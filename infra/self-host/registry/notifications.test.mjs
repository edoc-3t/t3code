import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { enroll, rawRequest, startTestRegistry } from "./testkit.mjs";

const assert = NodeAssert;
const { test } = NodeTest;

const path = "/v1/notifications";
const event = { id: "ab".repeat(32), kind: "approval", threadId: "thread" };
const subscribe = (device, enabled = true) =>
  device.send("POST", path + "/subscribe", { json: { enabled } });
const publish = (device, json = event) => device.send("POST", path, { json });
const poll = (reg, token, after = 0) =>
  rawRequest({
    method: "POST",
    port: reg.port,
    path: path + "/poll",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: Buffer.from(JSON.stringify({ after })),
  });

async function fixture(t) {
  const reg = await startTestRegistry();
  t.after(() => reg.close());
  const host = await enroll(reg, { name: "Laptop" });
  reg.store.setEnvironmentId(host.id, "env");
  const phone = await enroll(reg, { kind: "phone", name: "Phone" });
  const { json } = await subscribe(phone);
  assert.equal(json.registryId, reg.store.registryId);
  assert.match(json.token, /^[\w-]{43}$/);
  return { reg, host, phone, token: json.token };
}

test("notification roles, scoped grant, restricted payload and opt-out", async (t) => {
  const { reg, host, phone, token } = await fixture(t);
  assert.equal((await subscribe(host)).status, 403);
  assert.equal((await publish(phone)).status, 403);
  assert.equal((await publish(host, { ...event, body: "prompt" })).status, 400);
  assert.equal((await publish(host, { ...event, kind: "anything" })).status, 400);
  assert.equal((await poll(reg, "x".repeat(43))).status, 403);
  assert.equal((await poll(reg, token, -1)).status, 400);
  const view = async (viewer) =>
    (await viewer.send("GET", "/v1/devices")).json.devices.find((d) => d.id === phone.id);
  assert.equal((await view(host)).notificationSubscriber, true);
  assert.equal((await view(phone)).notificationSubscriber, undefined);
  const next = await subscribe(phone);
  assert.equal((await poll(reg, token)).status, 403);
  assert.equal((await subscribe(phone, false)).json.token, null);
  assert.equal((await poll(reg, next.json.token)).status, 403);
  assert.equal((await view(host)).notificationSubscriber, undefined);
  assert.ok(!JSON.stringify(reg.logs).includes(token));
});

test("wake a pending read, replay until acknowledged, deduplicate, and revoke in flight", async (t) => {
  const { reg, host, phone, token } = await fixture(t);
  const pending = poll(reg, token);
  await reg.requestsReceived(4);
  assert.equal((await publish(host)).status, 200);
  const reply = await pending;
  const seq = reply.json.events[0].seq;
  assert.deepEqual(reply.json.events, [
    { seq, kind: event.kind, threadId: event.threadId, environmentId: "env", computer: "Laptop" },
  ]);
  await publish(host);
  assert.deepEqual((await poll(reg, token)).json, reply.json);
  await publish(host, { ...event, id: "01".repeat(32), kind: "completed" });
  const next = await poll(reg, token, seq);
  assert.deepEqual(
    next.json.events.map((e) => e.kind),
    ["completed"],
  );
  const last = poll(reg, token, next.json.events[0].seq);
  await reg.requestsReceived(10);
  await host.send("DELETE", "/v1/devices/" + phone.id);
  assert.equal((await last).status, 403);
  assert.equal((await poll(reg, token)).status, 403);
});

test("discard events on visibility change, expiration and sender removal", async (t) => {
  const { reg, host, phone, token } = await fixture(t);
  await publish(host);
  reg.store.setVisibility(host.id, "hidden_from_selected", [phone.id]);
  await publish(host, { ...event, id: "cd".repeat(32) });
  reg.store.setVisibility(host.id, "visible_to_all", []);
  const second = await enroll(reg, { name: "Desktop" });
  await publish(second);
  reg.store.removeDevice(second.id, reg.clock.now());
  await publish(host, { ...event, id: "ef".repeat(32) });
  reg.clock.advance(3601);
  await publish(host, { ...event, id: "23".repeat(32), kind: "failed" });
  assert.deepEqual(
    (await poll(reg, token)).json.events.map((e) => e.kind),
    ["failed"],
  );
  reg.clock.advance(86401);
  assert.equal((await poll(reg, token)).status, 403);
});

test("cap backlog per phone and bound each poll", async (t) => {
  const { reg, host, token } = await fixture(t);
  for (let i = 0; i < 130; i++) {
    reg.store.queueNotifications(
      reg.store.getDevice(host.id),
      { ...event, id: i.toString(16).padStart(64, "0"), threadId: String(i) },
      reg.clock.now(),
    );
  }
  const result = await poll(reg, token);
  assert.equal(result.json.events.length, 16);
  assert.equal(result.json.events[0].threadId, "2");
});
