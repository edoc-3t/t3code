import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, expect, it } from "@effect/vitest";
import { ProjectId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import type { AgentAwarenessThread } from "../../orchestration-v2/ProjectionStore.ts";
import * as DeviceDirectory from "./DeviceDirectory.ts";
import { makeReporter } from "./DeviceNotifications.ts";
import { joinThisComputer, layerMemoryWith } from "./deviceHarness.testkit.ts";
import { FakeRegistry, layerFakeRegistry } from "./registryFake.testkit.ts";

const layer = Layer.merge(layerMemoryWith(layerFakeRegistry), NodeCrypto.layer);
const id = ThreadId.make("main");
const setup = Effect.gen(function* () {
  const fake = yield* FakeRegistry;
  const directory = yield* DeviceDirectory.DeviceDirectory;
  yield* joinThisComputer();
  const phone = fake.addDevice({ kind: "phone", name: "Phone" });
  const subscription = (enabled: boolean) =>
    Effect.suspend(() => {
      fake.state.devices = fake.state.devices.map((peer) =>
        peer.id === phone.id ? { ...peer, notificationSubscriber: enabled } : peer,
      );
      return directory.sync;
    });
  const now = yield* DateTime.now;
  const thread: AgentAwarenessThread = {
    id,
    projectId: ProjectId.make("private-project"),
    title: "Sensitive contents",
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
    status: "running",
    activityRunStatus: null,
    creationSource: "web",
    activeRunId: null,
    latestRunId: RunId.make("first"),
    latestRunCompletedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("request1"),
      kind: "command",
      createdAt: now,
    },
    pendingBackgroundTasks: [],
    updatedAt: now,
    archivedAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pendingGuestMessageCount: 0,
    runningSubagentCount: 0,
    hasActionableProposedPlan: false,
  };
  let current = thread;
  const membership = Option.getOrThrow((yield* directory.state).membership);
  const report = yield* makeReporter(membership, () => Effect.succeed({ threads: [current] }));
  const send = (change: Partial<AgentAwarenessThread> = {}) => {
    current = { ...thread, ...change };
    return report(id);
  };
  const notices = () =>
    fake.state.calls.filter((call) => call.op === "notify").map((call) => call.detail);
  return { send, subscription, notices, now };
});

it.effect("only sends the opaque alert for new waits or results of visible main threads", () =>
  Effect.gen(function* () {
    const { send, subscription, notices, now } = yield* setup;
    yield* send();
    yield* subscription(true);
    yield* send({
      lineage: { rootThreadId: id, parentThreadId: id, relationshipToParent: "subagent" },
    });
    yield* send({
      status: "failed",
      pendingRuntimeRequest: null,
      latestRunCompletedAt: DateTime.makeUnsafe(-1),
    });
    assert.deepEqual(notices(), []);
    yield* send();
    yield* send({ title: "Renamed", updatedAt: DateTime.makeUnsafe(123) });
    yield* send({
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("request2"),
        kind: "user_input",
        createdAt: now,
      },
    });
    yield* send({ status: "failed", pendingRuntimeRequest: null, latestRunCompletedAt: now });
    expect(notices()).toEqual(
      ["approval", "input", "failed"].map((kind) => ({
        id: expect.stringMatching(/^[0-9a-f]{64}$/),
        kind,
        threadId: id,
      })),
    );
    yield* TestClock.adjust("151 seconds");
    yield* send({
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("request3"),
        kind: "user_input",
        createdAt: yield* DateTime.now,
      },
    });
    assert.equal(notices().length, 3);
  }).pipe(Effect.provide(layer)),
);

it.effect("holds completion through a quick continuation and rechecks opt-in before delivery", () =>
  Effect.gen(function* () {
    const { send, subscription, notices, now } = yield* setup;
    yield* subscription(true);
    const done = {
      status: "completed",
      pendingRuntimeRequest: null,
      latestRunCompletedAt: now,
    } as const;
    const first = yield* send(done).pipe(Effect.forkChild);
    yield* TestClock.adjust("1 second");
    yield* send({ pendingRuntimeRequest: null });
    yield* TestClock.adjust("4 seconds");
    yield* Fiber.join(first);
    assert.deepEqual(notices(), []);
    const second = yield* send({ ...done, latestRunId: RunId.make("second") }).pipe(
      Effect.forkChild,
    );
    yield* TestClock.adjust("5 seconds");
    yield* Fiber.join(second);
    assert.equal(notices().length, 1);
    const third = yield* send({ ...done, latestRunId: RunId.make("third") }).pipe(Effect.forkChild);
    yield* TestClock.adjust("1 second");
    yield* subscription(false);
    yield* TestClock.adjust("4 seconds");
    yield* Fiber.join(third);
    assert.equal(notices().length, 1);
  }).pipe(Effect.provide(layer)),
);
