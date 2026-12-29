import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DesktopCliCommand from "./DesktopCliCommand.ts";
import { launcherPath } from "./DesktopCliShim.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopConfig from "./DesktopConfig.ts";

const defaultInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "0.0.22",
  appPath: "/Applications/T3 Code.app/Contents/Resources/app.asar",
  isPackaged: false,
  resourcesPath: "/Applications/T3 Code.app/Contents/Resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

const layerEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) =>
  DesktopEnvironment.layer({
    ...defaultInput,
    ...overrides,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, NodePath.layerPosix, DesktopConfig.layerTest(env)),
    ),
  );

const makeEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) => DesktopEnvironment.DesktopEnvironment.pipe(Effect.provide(layerEnvironment(overrides, env)));

describe("DesktopEnvironment", () => {
  it.effect("does not inherit the upstream Windows install's home, identity or port", () =>
    Effect.gen(function* () {
      const desktop = yield* makeEnvironment(
        { platform: "win32", isPackaged: true },
        {
          T3CODE_HOME: "/tmp/upstream",
          T3CODE_PORT: "3773",
          T3CODE_DESKTOP_USER_DATA_DIR: "/tmp/upstream-profile",
          T3CODE_DESKTOP_APP_USER_MODEL_ID: "com.t3tools.t3code",
        },
      );
      assert.equal(desktop.displayName, "EDoc 3T");
      assert.equal(desktop.appUserModelId, "io.github.edoc3t.desktop");
      assert.equal(desktop.baseDir, "/Users/alice/.edoc3t");
      assert.equal(desktop.stateDir, "/Users/alice/.edoc3t/userdata");
      assert.equal(launcherPath(desktop), "/Users/alice/.edoc3t/bin/edoc3t.cmd");
      assert.isTrue(Option.isNone(desktop.configuredBackendPort));
      assert.isUndefined(desktop.userDataDirectoryOverride);
      const overridden = yield* makeEnvironment(
        { platform: "win32", isPackaged: true },
        { EDOC3T_PORT: "4785", EDOC3T_HOME: "/tmp/custom", T3CODE_HOME: "/tmp/upstream" },
      );
      assert.equal(Option.getOrThrow(overridden.configuredBackendPort), 4785);
      assert.equal(overridden.stateDir, "/tmp/custom/userdata");
    }),
  );

  it.effect("exposes no PATH or shell modification commands to the renderer", () =>
    Effect.gen(function* () {
      const cli = yield* DesktopCliCommand.DesktopCliCommand;
      yield* cli.installOnFirstLaunch;
      for (const operation of [cli.state, cli.install, cli.uninstall, cli.addToPath]) {
        assert.deepEqual(yield* operation, {
          supported: false,
          installedPath: null,
          onPath: false,
          launcherPath: null,
        });
      }
    }).pipe(Effect.provide(DesktopCliCommand.layer)),
  );

  it.effect("uses the packaged Windows server sidecar as the backend root", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment({
        platform: "win32",
        isPackaged: true,
        appPath: "/install/resources/app.asar",
        resourcesPath: "/install/resources",
      });

      assert.equal(environment.appRoot, "/install/resources/app.asar");
      assert.equal(environment.serverRoot, "/install/resources/server.asar");
      assert.equal(
        environment.backendEntryPath,
        "/install/resources/server.asar/apps/server/dist/bin.mjs",
      );
      assert.equal(
        environment.clientAssetsDir,
        "/install/resources/server.asar/apps/server/dist/client",
      );
    }),
  );

  it.effect("keeps implicit development state separate from production state", () =>
    Effect.gen(function* () {
      const development = yield* makeEnvironment(
        {},
        { VITE_DEV_SERVER_URL: "http://localhost:5173" },
      );
      const production = yield* makeEnvironment();

      assert.equal(development.stateDir, "/Users/alice/.edoc3t/dev");
      assert.equal(production.stateDir, "/Users/alice/.edoc3t/userdata");
    }),
  );

  // regression: #67749
  it.effect("expands a home-relative EDOC3T_HOME the way the server does", () =>
    Effect.gen(function* () {
      const nested = yield* makeEnvironment({}, { EDOC3T_HOME: "~/t3-data" });
      const bare = yield* makeEnvironment({}, { EDOC3T_HOME: "~" });

      assert.equal(nested.stateDir, "/Users/alice/t3-data/userdata");
      assert.equal(bare.stateDir, "/Users/alice/userdata");
      // The AppImage link handler starts the app with this one.
      assert.deepEqual(nested.configuredT3Home, Option.some("/Users/alice/t3-data"));
    }),
  );

  it.effect("ignores a relative XDG_CONFIG_HOME", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment(
        { platform: "linux", homeDirectory: "/home/alice" },
        { XDG_CONFIG_HOME: "config" },
      );

      assert.equal(environment.appDataDirectory, "/home/alice/.config");
    }),
  );
});
