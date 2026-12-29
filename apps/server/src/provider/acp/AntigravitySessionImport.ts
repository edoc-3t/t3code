// oxlint-disable effecttsgo/node-builtin-import -- SQLite backup and an exclusive hard link publish one consistent snapshot, including WAL changes.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import { AcpRegistryOperationError, type AcpRegistrySession } from "@t3tools/contracts/acpRegistry";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { normalizeProjectPathForComparison as key } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { antigravityManagedPath } from "./AntigravityProfilePaths.ts";
import { antigravityDatabaseWorkspacePaths } from "./AntigravitySessionFiles.ts";

const isSessionId = Schema.is(Schema.String.check(Schema.isUUID(4)));
const maxSessions = 20;
type Candidate = { root: string; session: AcpRegistrySession };

function matchesProject(uris: unknown, cwd: string) {
  if (typeof uris !== "string") return false;
  try {
    const values: unknown = JSON.parse(uris);
    return (
      Array.isArray(values) &&
      values.length > 0 &&
      values.every((uri) => typeof uri === "string" && key(NodeURL.fileURLToPath(uri)) === key(cwd))
    );
  } catch {
    return false;
  }
}

async function recentSessions(userHome: string, cwd: string) {
  const home = await NodeFSP.realpath(userHome);
  const candidates: Candidate[] = [];
  for (const store of ["antigravity", "antigravity-cli"]) {
    const index = await antigravityManagedPath(
      home,
      [".gemini", store, "conversation_summaries.db"],
      "file",
    );
    if (!index) continue;
    const db = new NodeSqlite.DatabaseSync(index.path, { readOnly: true });
    try {
      const rows = db.prepare(`
        SELECT conversation_id, substr(title, 1, 1024) AS title, workspace_uris,
               strftime('%Y-%m-%dT%H:%M:%fZ', last_modified_time) AS updated
        FROM conversation_summaries
        WHERE parent_conversation_id = '' AND nesting_depth = 0 AND step_count > 0
          AND julianday(last_modified_time) >= julianday('now', '-60 days')
          AND length(workspace_uris) <= 32768
        ORDER BY updated DESC LIMIT 2000`);
      let count = 0;
      for (const row of rows.iterate()) {
        const id = row.conversation_id;
        if (
          !isSessionId(id) ||
          !matchesProject(row.workspace_uris, cwd) ||
          typeof row.updated !== "string"
        )
          continue;
        candidates.push({
          root: NodePath.dirname(index.path),
          session: {
            sessionId: id,
            cwd,
            additionalDirectories: [],
            title: typeof row.title === "string" ? row.title.trim().slice(0, 1024) || null : null,
            updatedAt: row.updated,
            importedThreadId: null,
          },
        });
        if (++count >= 2 * maxSessions) break;
      }
    } finally {
      db.close();
    }
  }
  // agy keeps summaries after individual conversation databases disappear.
  const found = new Map<string, Candidate>();
  candidates.sort((a, b) => (b.session.updatedAt ?? "").localeCompare(a.session.updatedAt ?? ""));
  for (const candidate of candidates) {
    const id = candidate.session.sessionId;
    if (found.has(id)) continue;
    if (await antigravityManagedPath(candidate.root, ["conversations", id + ".db"], "file")) {
      found.set(id, candidate);
      if (found.size === maxSessions) break;
    }
  }
  return [...found.values()];
}

async function stageSession(candidate: Candidate, profileDirectory: string) {
  const { sessionId, cwd } = candidate.session;
  const name = sessionId + ".db";
  const source = await antigravityManagedPath(candidate.root, ["conversations", name], "file");
  if (!source) throw new Error("Antigravity session no longer exists.");
  await NodeFSP.mkdir(profileDirectory, { recursive: true, mode: 0o700 });
  const profile = await NodeFSP.realpath(profileDirectory);
  let target = profile;
  for (const segment of ["antigravity-acp", "conversations"]) {
    await NodeFSP.mkdir(NodePath.join(target, segment), { recursive: true });
    const dir = await antigravityManagedPath(target, [segment], "directory");
    if (!dir) throw new Error("Invalid Antigravity profile directory.");
    target = dir.path;
  }
  const matches = (file: string) => {
    const paths = antigravityDatabaseWorkspacePaths(file, sessionId);
    return paths !== undefined && paths.length > 0 && paths.every((p) => key(p) === key(cwd));
  };
  // A retry can already have a newer, independently edited copy.
  const existing = await antigravityManagedPath(target, [name], "file");
  if (existing && matches(existing.path)) return;
  const temp = await NodeFSP.mkdtemp(NodePath.join(target, ".import-"));
  try {
    const copy = NodePath.join(temp, name);
    const db = new NodeSqlite.DatabaseSync(source.path, { readOnly: true });
    try {
      await NodeSqlite.backup(db, copy);
    } finally {
      db.close();
    }
    if (!matches(copy)) throw new Error("Antigravity session belongs to a different project.");
    await NodeFSP.link(copy, NodePath.join(target, name));
  } finally {
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
}

export function makeAntigravitySessionImport(input: {
  userHome: string;
  profileDirectory: string;
}): NonNullable<ProviderInstance["nativeSessionImport"]> {
  const find = (cwd: string) =>
    Effect.tryPromise({
      try: () => recentSessions(input.userHome, cwd),
      catch: (cause) =>
        new AcpRegistryOperationError({
          reason: "runner_unavailable",
          message: "Could not read recent Antigravity sessions.",
          cause,
        }),
    });
  return {
    listSessions: ({ cwd }) =>
      find(cwd).pipe(
        Effect.map((candidates) => ({
          sessions: candidates.map(({ session }) => session),
          nextCursor: null,
          canLoad: true,
          canResume: true,
          canDelete: false,
        })),
      ),
    prepareImport: ({ cwd, sessionId }) =>
      find(cwd).pipe(
        Effect.flatMap((candidates) => {
          const candidate = candidates.find(({ session }) => session.sessionId === sessionId);
          if (!candidate)
            return Effect.fail(
              new AcpRegistryOperationError({
                reason: "session_import_failed",
                message: "This Antigravity session is unavailable for this project.",
              }),
            );
          return Effect.tryPromise({
            try: () => stageSession(candidate, input.profileDirectory),
            catch: (cause) =>
              new AcpRegistryOperationError({
                reason: "session_import_failed",
                message: "Could not copy the Antigravity session into this profile.",
                cause,
              }),
          });
        }),
      ),
  };
}
