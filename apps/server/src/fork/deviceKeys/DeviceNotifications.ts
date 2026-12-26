import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { projectThreadAwarenessV2 } from "@t3tools/shared/agentAwareness";
import { isVisibleTo } from "@t3tools/shared/forkDeviceKeys/visibility";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { makeForegroundWorkTracker } from "../../orchestration-v2/foregroundWork.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import {
  shouldPublishAgentAwarenessEvent,
  snoozedCompletion,
} from "../../relay/AgentAwarenessRelay.ts";
import * as DeviceDirectory from "./DeviceDirectory.ts";
import * as DeviceIdentity from "./DeviceIdentity.ts";
import * as RegistryClient from "./RegistryClient.ts";

const subscribed = (state: Effect.Success<DeviceDirectory.DeviceDirectory["Service"]["state"]>) => {
  const membership = Option.getOrUndefined(state.membership);
  const list = Option.getOrUndefined(state.list);
  if (!membership || !list || state.staleness !== "fresh") return undefined;
  if (state.nowSeconds - list.fetchedAt > 150) return undefined;
  if (!list.devices.some((peer) => peer.id === membership.deviceId && peer.kind === "computer"))
    return undefined;
  return list.devices.some(
    (peer) =>
      peer.kind === "phone" &&
      peer.notificationSubscriber === true &&
      isVisibleTo(state.visibility, peer.id),
  )
    ? membership
    : undefined;
};

type ReadThread = ThreadManagement.ThreadManagementService["Service"]["getAgentAwarenessSnapshot"];
const encodeId = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

export const makeReporter = Effect.fn("DeviceNotifications.makeReporter")(function* (
  membership: DeviceDirectory.Membership,
  read: ReadThread,
) {
  const directory = yield* DeviceDirectory.DeviceDirectory;
  const identity = yield* DeviceIdentity.DeviceIdentity;
  const registry = yield* RegistryClient.RegistryClient;
  const digest = yield* Digest.Digest;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
    .getEnvironmentId;
  const startedAt = yield* Clock.currentTimeMillis;
  const seen = new Set<string>();

  const currentAlert = Effect.fnUntraced(function* (threadId: ThreadId) {
    const [thread] = (yield* read(threadId)).threads;
    if (!thread || thread.archivedAt || !isListedThreadLineage(thread.lineage)) return;
    const state = projectThreadAwarenessV2({ environmentId, project: { title: "" }, thread });
    if (!state || snoozedCompletion(thread, state)) return;
    const phase = state.phase;
    const kind =
      phase === "waiting_for_approval"
        ? "approval"
        : phase === "waiting_for_input"
          ? "input"
          : phase;
    if (kind !== "approval" && kind !== "input" && kind !== "completed" && kind !== "failed")
      return;

    // A rename moves updatedAt. Key an alert to the actual wait or run, and never
    // treat results from before this subscription as new work.
    const terminal = kind === "completed" || kind === "failed";
    const request = thread.pendingRuntimeRequest;
    const at = terminal ? thread.latestRunCompletedAt : (request?.createdAt ?? thread.updatedAt);
    const eventId = terminal ? thread.latestRunId : (request?.id ?? thread.latestRunId);
    if (at == null || eventId == null) return;
    const timestamp = DateTime.toEpochMillis(at);
    if (timestamp < startedAt || (yield* Clock.currentTimeMillis) - timestamp > 120_000) return;
    const data = encodeId([membership.deviceId, threadId, kind, eventId]);
    const id = Hex.encode(yield* digest.digest(Digest.sha256, new TextEncoder().encode(data)));
    return { id, kind, threadId } satisfies RegistryClient.ThreadNotification;
  });

  return Effect.fnUntraced(
    function* (threadId: ThreadId) {
      if (
        !threadId.trim() ||
        threadId.length > 256 ||
        subscribed(yield* directory.state) !== membership
      )
        return;
      const notification = yield* currentAlert(threadId);
      if (!notification || seen.has(notification.id)) return;
      seen.add(notification.id);
      if (seen.size > 1024) seen.delete(seen.values().next().value!);
      // A continuation can follow a completed run. Confirm the same result is still visible.
      if (notification.kind === "completed") {
        yield* Effect.sleep("5 seconds");
        if ((yield* currentAlert(threadId))?.id !== notification.id) return;
      }
      const key = yield* identity.peek;
      if (
        Option.isNone(key) ||
        key.value.id !== membership.deviceId ||
        subscribed(yield* directory.state) !== membership
      )
        return;
      yield* registry
        .notify(
          {
            origin: membership.registryOrigin,
            registryId: membership.registryId,
            deviceId: membership.deviceId,
            privateKey: key.value.privateKey,
          },
          notification,
        )
        .pipe(Effect.timeout("5 seconds"));
    },
    (effect) => Effect.ignore(effect),
  );
});

// No history scan or event subscription unless a visible phone opted in.
// Switching memberships interrupts outstanding confirmations and deliveries.
export const watch = Effect.gen(function* () {
  const directory = yield* DeviceDirectory.DeviceDirectory;
  const threads = yield* ThreadManagement.ThreadManagementService;
  yield* directory.changes.pipe(
    Stream.mapEffect(() => directory.state.pipe(Effect.map(subscribed))),
    Stream.changesWith((left, right) => left === right),
    Stream.switchMap((membership) => {
      if (!membership) return Stream.empty;
      const foreground = makeForegroundWorkTracker();
      return Stream.unwrap(
        makeReporter(membership, threads.getAgentAwarenessSnapshot).pipe(
          Effect.map((report) =>
            threads.streamReactorEvents("withTurnItems").pipe(
              Stream.filter(
                (event) =>
                  !event.cleanup && shouldPublishAgentAwarenessEvent(event, foreground(event)),
              ),
              Stream.mapEffect((event) => report(event.threadId), {
                concurrency: 8,
                unordered: true,
              }),
            ),
          ),
        ),
      );
    }),
    Stream.runDrain,
    Effect.ignore,
  );
});
