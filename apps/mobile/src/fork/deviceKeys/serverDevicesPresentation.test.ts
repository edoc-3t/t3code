import type { RegistryDevice } from "@t3tools/contracts/forkDeviceKeys";
import { encodeInvite } from "@t3tools/shared/forkDeviceKeys/invite";
import { mSource as t } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";

import {
  inviteConfirmation,
  describeDevice,
  describeRenameFailure,
  serverNotice,
} from "./serverDevicesPresentation";
import type { DeviceSyncState } from "./deviceSync";

const NOW = Date.parse("2026-11-03T12:00:00.000Z");
const seconds = (ms: number) => Math.floor(ms / 1000);

const inviteText = (origin: string, kind: "computer" | "phone" = "phone") =>
  encodeInvite({
    origin,
    registryId: "abcdefgh",
    id: "AAAAAAAAAAA",
    secret: "B".repeat(22),
    kind,
    expiresAt: seconds(NOW) + 900,
  });

describe("phone invite confirmation", () => {
  it("asks which server to join without displaying the invite secret", () => {
    const confirmation = inviteConfirmation(t, inviteText("https://t3.example.com"), NOW);
    expect(confirmation).toMatchObject({
      title: "Join t3.example.com?",
      confirmText: "Join t3.example.com",
      cancelText: "Cancel",
    });
    expect(JSON.stringify(confirmation)).not.toContain("B".repeat(22));
  });
  it("includes the ASCII address for a server written with other letters", () => {
    expect(inviteConfirmation(t, inviteText("https://tе.example.com"), NOW)).toMatchObject({
      message: expect.stringMatching(/xn--t-/),
    });
  });
  it.each([
    ["hello", "That is not an invite from your server."],
    [
      inviteText("https://t3.example.com", "computer"),
      "This invite is for a computer. Create one for a phone to join here.",
    ],
  ])("returns only an error for rejected input %#", (text, error) => {
    expect(inviteConfirmation(t, text, NOW)).toEqual({ error });
  });
});

const joined = (overrides: Partial<Extract<DeviceSyncState, { _tag: "joined" }>>) =>
  ({
    _tag: "joined",
    membership: {
      v: 1,
      origin: "https://t3.example.com",
      registryId: "abcdefgh",
      deviceId: "me",
      name: "Pixel",
      joinedAt: 1,
    },
    devices: [],
    rev: 1,
    fetchedAt: seconds(NOW) - 600,
    unreachable: false,
    ...overrides,
  }) satisfies DeviceSyncState;

const device = (overrides: Partial<RegistryDevice>): RegistryDevice => ({
  id: "d",
  name: "Device",
  kind: "computer",
  jwk: { kty: "EC", crv: "P-256", x: "x", y: "y" },
  createdAt: 1,
  lastSeenAt: seconds(NOW) - 2 * 3600,
  ...overrides,
});

describe("what the phone says about the link to the server", () => {
  it("is quiet while the last refresh worked, however old it is", () => {
    expect(serverNotice(t, joined({}), NOW)).toBeNull();
  });

  it("says how long ago it last synced once a refresh failed", () => {
    expect(serverNotice(t, joined({ unreachable: true }), NOW)).toBe(
      "Can't reach your server right now. Last synced 10 minutes ago.",
    );
    expect(serverNotice(t, joined({ unreachable: true, fetchedAt: null }), NOW)).toBe(
      "Can't reach your server right now.",
    );
  });
});

describe("a device's second line", () => {
  const options = { waiting: false, nowMs: NOW };

  it.each([
    [device({ online: true }), options, "Computer · online"],
    [
      device({ online: false }),
      { ...options, path: { kind: "direct", rttMs: 7 } as const },
      "Computer · online · P2P 7 ms",
    ],
    [
      device({ online: true }),
      { ...options, path: { kind: "relay", rttMs: 84 } as const },
      "Computer · online · Relay 84 ms",
    ],
    [device({}), options, "Computer · seen 2h"],
    [device({ kind: "phone" }), options, "Phone · seen 2h"],
    // Waiting for the other computer is not a failure and is not shown as one.
    [
      device({ online: true }),
      { ...options, waiting: true },
      "Waiting for that computer to confirm…",
    ],
  ])("reads %# correctly", (entry, opts, expected) => {
    expect(describeDevice(t, entry, opts)).toBe(expected);
  });
});

describe("why a rename was refused", () => {
  it("names the taken name apart from the other refusals", () => {
    expect(describeRenameFailure(t, "name-taken")).toBe(
      "That name is already used by another device.",
    );
    expect(describeRenameFailure(t, "name-invalid")).toBe(
      "That name is not allowed. Use 1 to 40 characters.",
    );
    expect(describeRenameFailure(t, "unreachable")).toBe("Can't reach your server.");
    expect(describeRenameFailure(t, "rejected")).toBe("Your server did not accept the request.");
  });
});
