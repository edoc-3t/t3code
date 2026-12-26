// The sidecar speaks one JSON reply per stdin line. Its stdin is also the parent
// lifetime signal. No secret is passed through argv, the environment or logs.
import type { DeviceListEntry } from "@t3tools/contracts/forkDeviceKeys";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export interface IrohBinary {
  readonly executable: string;
  readonly args?: ReadonlyArray<string>;
}

export const locateIroh = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const name = (yield* HostProcess.Platform) === "win32" ? "edoc-iroh.exe" : "edoc-iroh";
  // Present when the packaged app uses Electron as the Node runtime.
  const resources =
    "resourcesPath" in process && typeof process.resourcesPath === "string"
      ? process.resourcesPath
      : undefined;
  const candidates = [
    env.EDOC3T_IROH_PATH?.trim(),
    resources && path.join(resources, "iroh", name),
    env.EDOC3T_RESOURCES_PATH && path.join(env.EDOC3T_RESOURCES_PATH, "iroh", name),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const executable = path.resolve(candidate);
    const stat = yield* fs.stat(executable).pipe(Effect.option);
    if (Option.isSome(stat) && stat.value.type === "File") return { executable };
  }
  return undefined;
});

const readId = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
    }),
  ),
);
const readRoutes = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      ports: Schema.Record(
        Schema.String,
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
      ),
      paths: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
);
// A missing or unrecognized sample does not invalidate an otherwise usable listener.
const isPath = Schema.is(
  Schema.Struct({
    kind: Schema.Literals(["direct", "relay"]),
    rttMs: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
);
export interface IrohRoute {
  readonly irohPort: number;
  readonly irohPath?: NonNullable<DeviceListEntry["irohPath"]>;
}
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface Routes {
  readonly relayUrl: string;
  readonly quicPort?: number;
  readonly targetPort: number;
  readonly allow: ReadonlyArray<string>;
  readonly peers: ReadonlyArray<string>;
}

export const startIroh = Effect.fn("irohProcess.start")(function* (
  binary: IrohBinary,
  secret: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const env = yield* HostProcess.Environment;
  const requests = yield* Queue.bounded<string, Cause.Done>(1);
  const replies = yield* Queue.bounded<string>(1);
  const child = yield* spawner.spawn(
    ChildProcess.make(binary.executable, binary.args ?? [], {
      shell: false,
      detached: false,
      windowsHide: true,
      extendEnv: false,
      env: {
        SystemRoot: env.SystemRoot,
        SSL_CERT_FILE: env.SSL_CERT_FILE,
        SSL_CERT_DIR: env.SSL_CERT_DIR,
      },
      stdin: Stream.fromQueue(requests).pipe(Stream.encodeText),
      stdout: "pipe",
      stderr: "ignore",
      forceKillAfter: "2 seconds",
    }),
  );
  yield* child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) => Queue.offer(replies, line)),
    Effect.ignore,
    Effect.forkScoped,
  );
  yield* Effect.addFinalizer(() => Queue.end(requests));
  // A timeout invalidates the process, not just this request. A delayed reply
  // can never be mistaken for a response to the next command.
  const request = (command: object) =>
    Queue.offer(requests, encode(command) + "\n").pipe(
      Effect.andThen(Queue.take(replies)),
      Effect.timeout("8 seconds"),
    );
  const id = yield* request({ op: "id", secret }).pipe(Effect.map(readId));
  if (Option.isNone(id)) return yield* Effect.fail("invalid iroh identity" as const);
  return {
    id: id.value.id,
    exited: child.exitCode,
    sync: Effect.fn("irohProcess.sync")(function* (routes: Routes) {
      const result = yield* request({ op: "sync", secret, ...routes }).pipe(Effect.map(readRoutes));
      if (Option.isNone(result)) return yield* Effect.fail("invalid iroh routes" as const);
      const active = new Map<string, IrohRoute>();
      for (const peer of routes.peers) {
        const port = result.value.ports[peer];
        if (port === undefined) continue;
        const sample = result.value.paths?.[peer];
        active.set(peer, {
          irohPort: port,
          ...(isPath(sample)
            ? { irohPath: { kind: sample.kind, rttMs: Math.round(sample.rttMs) } }
            : {}),
        });
      }
      return active;
    }),
  };
});
