// Adapted from T3 Extend's turn-speed calculation (9ec1578d, MIT).
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "./contextWindow.ts";
import type { ThreadStructure, ThreadStructureTurnItem } from "./models.ts";

type Turn = Pick<
  OrchestrationV2ProviderTurn,
  "status" | "startedAt" | "completedAt" | "turnTokenUsage"
> & {
  readonly id: string;
};
type Row = {
  readonly item: Pick<ThreadStructureTurnItem, "type" | "startedAt" | "completedAt"> & {
    readonly providerTurnId: string | null;
    readonly updatedAt?: DateTime.Utc;
  };
};

const pauses = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "subagent",
  "approval_request",
  "user_input_request",
]);

/** Keep the last answer while a new one streams. Never combine a thread total with one turn's time. */
export function lastTurnSpeed(turns: ReadonlyArray<Turn>, rows: ReadonlyArray<Row>) {
  let last: Turn | undefined;
  let end = -Infinity;
  for (const turn of turns) {
    if (turn.status !== "completed" || !turn.completedAt || turn.turnTokenUsage?.localCommand)
      continue;
    const timestamp = DateTime.toEpochMillis(turn.completedAt);
    if (timestamp >= end) {
      last = turn;
      end = timestamp;
    }
  }
  if (!last?.startedAt || last.turnTokenUsage?.usageStatus !== "complete") return null;
  const { outputTokens } = last.turnTokenUsage;
  if (outputTokens <= 0) return null;
  const start = DateTime.toEpochMillis(last.startedAt);
  const waits: [number, number][] = [];
  let first = end;
  for (const { item } of rows) {
    if (item.providerTurnId !== last.id || !item.startedAt) continue;
    const from = Math.max(start, DateTime.toEpochMillis(item.startedAt));
    const until = item.completedAt ?? item.updatedAt;
    const to = until ? Math.min(end, DateTime.toEpochMillis(until)) : end;
    if (to <= from) continue;
    if (item.type === "assistant_message" || item.type === "reasoning")
      first = Math.min(first, from);
    else if (pauses.has(item.type)) waits.push([from, to]);
  }
  // Parallel tools can overlap. Charge each waiting interval only once.
  let elapsed = end - first;
  let cursor = first;
  for (const [from, to] of waits.sort((a, b) => a[0] - b[0])) {
    elapsed -= Math.max(0, to - Math.max(cursor, from));
    cursor = Math.max(cursor, to);
  }
  // A non-streaming response can arrive as one item in a few milliseconds.
  if (elapsed < 500) return null;
  const rate = (outputTokens * 1000) / elapsed;
  return { outputTokens, rate: rate >= 10 ? Math.round(rate) : Math.round(rate * 10) / 10 };
}

export function composerUsage(
  projection: ThreadStructure,
  rows: ReadonlyArray<{ readonly item: ThreadStructureTurnItem }>,
) {
  const activeId = projection.thread.activeProviderThreadId;
  const provider = projection.providerThreads.find((thread) => thread.id === activeId);
  const turns = keptProviderTurns(projection).filter(
    (turn) => !activeId || turn.providerThreadId === activeId,
  );
  const snapshot = deriveLatestContextWindowSnapshot(
    rows,
    latestProviderTurnTokenUsage(turns, projection, provider),
    provider,
  );
  const context =
    snapshot?.maxTokens && snapshot.usedPercentage !== null
      ? {
          used: snapshot.usedTokens,
          max: snapshot.maxTokens,
          percent: Math.round(snapshot.usedPercentage),
        }
      : null;
  const speed = lastTurnSpeed(turns, rows);
  return context || speed ? { context, speed } : null;
}
