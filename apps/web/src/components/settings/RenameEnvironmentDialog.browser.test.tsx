import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  connectionRegistrationCatalogEntry,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { DeviceKeysError, type DevicesStatus } from "@t3tools/contracts/forkDeviceKeys";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { RegistryContext } from "@effect/atom-react";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { answerDeviceCommand } from "../../../test/deviceCommand";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentSession } from "~/state/session";
import { environmentCatalog } from "~/connection/catalog";
import { serverEnvironment } from "~/state/server";
import { devicesCommands, devicesStatus } from "~/fork/deviceKeysStore";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";

const mocks = {
  updateSettings: vi.fn(),
  renameEverywhere: vi.fn(),
  resetName: vi.fn(),
};
import { RenameEnvironmentDialog } from "./RenameEnvironmentDialog";

const env = (id: string) => EnvironmentId.make(id);

const deviceEntry = (environmentId: string, deviceId: string) =>
  connectionRegistrationCatalogEntry(
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({
        environmentId: env(environmentId),
        label: "Mac mini",
        connectionId: `t3x-device:${deviceId}`,
      }),
      profile: new BearerConnectionProfile({
        connectionId: `t3x-device:${deviceId}`,
        environmentId: env(environmentId),
        label: "Mac mini",
        httpBaseUrl: "https://mini.example.test/",
        wsBaseUrl: "wss://mini.example.test/",
        authorization: "t3x-device",
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );

const primaryEntry = () => ({
  target: new PrimaryConnectionTarget({
    environmentId: env("environment-primary"),
    label: "Studio",
    httpBaseUrl: "http://127.0.0.1:3773/",
    wsBaseUrl: "ws://127.0.0.1:3773/",
  }),
  profile: Option.none(),
  enabled: true,
});

const status = (overrides: Partial<DevicesStatus> = {}): DevicesStatus => ({
  state: "joined",
  registryOrigin: "https://t3.example.test",
  registryHost: "t3.example.test",
  deviceId: "device-primary",
  name: "Studio",
  url: "https://studio.t3.example.test",
  tunnel: { status: "disabled", lastError: null },
  fetchedAt: 1,
  staleness: "fresh",
  ...overrides,
});

const serverConfig = {
  environment: { capabilities: { environmentName: true } },
} as never;

function setup(input: { status?: DevicesStatus | null; hosted?: boolean } = {}) {
  const primaryId = env("environment-primary");
  const entry =
    input.hosted === true ? deviceEntry("environment-mini", "device-mini") : primaryEntry();
  const id = entry.target.environmentId;
  const seed = { skipInitialRun: true };
  const registry = AtomRegistry.make({
    initialValues: [
      [primaryEnvironmentIdAtom, primaryId, seed],
      [
        environmentCatalog.catalogAtom,
        AsyncResult.success({
          isReady: true,
          entries: new Map([
            [primaryId, primaryEntry()],
            [id, entry],
          ]),
        }),
        seed,
      ],
      [
        environmentSession.sessionStateAtom(id),
        AsyncResult.success({ authenticated: true, permissions: [AuthSettingsWriteScope] }),
        seed,
      ],
      [
        devicesStatus({ environmentId: primaryId, input: {} }),
        AsyncResult.success(input.status === undefined ? status() : input.status),
        seed,
      ],
    ],
  });
  const handlers = [
    answerDeviceCommand(devicesCommands.renameEverywhere, mocks.renameEverywhere),
    answerDeviceCommand(devicesCommands.resetName, mocks.resetName),
    answerDeviceCommand(serverEnvironment.updateSettings, mocks.updateSettings),
    // The scope check when persisting settings reads outside React.
    vi.spyOn(appAtomRegistry, "get").mockImplementation(registry.get.bind(registry)),
    vi.spyOn(appAtomRegistry, "refresh").mockImplementation(() => {}),
  ];
  mocks.updateSettings.mockReset();
  mocks.updateSettings.mockResolvedValue(AsyncResult.success({}));
  mocks.renameEverywhere.mockReset();
  mocks.renameEverywhere.mockResolvedValue(
    AsyncResult.success({ id: "device", name: "n", environment: "synced" }),
  );
  mocks.resetName.mockReset();
  mocks.resetName.mockResolvedValue(
    AsyncResult.success({ id: "device", name: "n", environment: "synced" }),
  );
  const bridge = stubGlobal("desktopBridge", {});
  return {
    registry,
    [Symbol.dispose]: () => {
      for (const handler of handlers) handler.mockRestore();
      bridge[Symbol.dispose]();
      registry.dispose();
    },
  };
}

const target = (environmentId: string, label = "Mac mini") =>
  ({ environmentId: env(environmentId), label, serverConfig }) as const;

async function openDialog(
  registry: AtomRegistry.AtomRegistry,
  environmentId: string,
  label?: string,
) {
  return render(
    <RegistryContext.Provider value={registry}>
      <RenameEnvironmentDialog open onOpenChange={() => {}} target={target(environmentId, label)} />
    </RegistryContext.Provider>,
    { router: false },
  );
}

const nameInput = () => page.getByRole("textbox", { name: "Name" });
const saveButton = () => page.getByRole("button", { name: "Save" });

describe("renaming an environment that is a computer on your server", () => {
  it("counts characters rather than UTF-16 units, including the primary device", async () => {
    using fixture = setup();
    await using _screen = await openDialog(fixture.registry, "environment-primary", "Studio");
    await nameInput().fill("🖥".repeat(43));
    await expect.element(nameInput()).toHaveValue("🖥".repeat(40));
  });

  it("caps the name at the registry's 40 characters", async () => {
    using fixture = setup({ hosted: true });
    await using _screen = await openDialog(fixture.registry, "environment-mini");
    await nameInput().fill("A".repeat(45));
    await expect.element(nameInput()).toHaveValue("A".repeat(40));
  });

  it("renames it through your server instead of its own settings", async () => {
    using fixture = setup({ hosted: true });
    await using _screen = await openDialog(fixture.registry, "environment-mini");
    mocks.renameEverywhere.mockResolvedValue(
      AsyncResult.success({ id: "device-mini", name: "Mini", environment: "pending" }),
    );
    await nameInput().fill("Mini");
    await userEvent.click(saveButton());
    await vi.waitFor(() => expect(mocks.renameEverywhere).toHaveBeenCalledTimes(1));
    expect(mocks.renameEverywhere.mock.calls[0]![0]).toEqual({
      environmentId: "environment-primary",
      input: { deviceId: "device-mini", name: "Mini" },
    });
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("shows the server's refusal instead of reporting success", async () => {
    using fixture = setup({ hosted: true });
    await using _screen = await openDialog(fixture.registry, "environment-mini");
    mocks.renameEverywhere.mockResolvedValue(
      AsyncResult.fail(
        new DeviceKeysError({
          reason: "registry_rejected",
          message: "The server did not accept the request.",
          registryCode: "name_taken",
        }),
      ) as never,
    );
    await nameInput().fill("Mini");
    await userEvent.click(saveButton());
    await expect
      .element(page.getByText("That name is already used by another device."))
      .toBeVisible();
    await expect.element(nameInput()).toBeVisible();
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("renames this server's own computer through the server once it has joined", async () => {
    using fixture = setup({ hosted: false });
    await using _screen = await openDialog(fixture.registry, "environment-primary", "Studio");
    await nameInput().fill("Studio Mac");
    await userEvent.click(saveButton());
    await vi.waitFor(() => expect(mocks.renameEverywhere).toHaveBeenCalledTimes(1));
    expect(mocks.renameEverywhere.mock.calls[0]![0]).toEqual({
      environmentId: "environment-primary",
      input: { deviceId: "device-primary", name: "Studio Mac" },
    });
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("changes its own settings when it has not joined a server", async () => {
    using fixture = setup({
      hosted: false,
      status: status({ state: "not_joined", deviceId: null, name: null }),
    });
    await using _screen = await openDialog(fixture.registry, "environment-primary", "Studio");
    await nameInput().fill("Studio Mac");
    await userEvent.click(saveButton());
    await vi.waitFor(() => expect(mocks.updateSettings).toHaveBeenCalledTimes(1));
    expect(mocks.updateSettings.mock.calls[0]![0].input.patch).toEqual({
      environmentName: "Studio Mac",
    });
    expect(mocks.renameEverywhere).not.toHaveBeenCalled();
  });
});
