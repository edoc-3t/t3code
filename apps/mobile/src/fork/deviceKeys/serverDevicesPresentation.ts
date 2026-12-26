import type { RegistryDevice } from "@t3tools/contracts/forkDeviceKeys";
import { msg } from "gt-react-native";
import type { MessageResolver } from "../../i18n/messages";
import { readInvite } from "@t3tools/client-runtime/fork/deviceKeys/inviteReading";

import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import type { IrohPath } from "./deviceIroh";
import type { DeviceSyncState, JoinFailure, RenameFailure } from "./deviceSync";

export function describeJoinFailure(m: MessageResolver, failure: JoinFailure): string {
  switch (failure) {
    case "invalid":
      return m(msg("That is not an invite from your server."));
    case "expired":
    case "invite-expired":
      return m(
        msg("This invite has expired. Create a new one on a computer that is already joined."),
      );
    case "wrong-kind":
      return m(msg("This invite is for a computer. Create one for a phone to join here."));
    case "already-joined":
      return m(msg("This phone has already joined a server."));
    case "name-invalid":
      return m(msg("That name is not allowed. Use 1 to 40 characters."));
    case "invite-used":
      return m(msg("This invite has already been used."));
    case "invite-invalid":
      return m(msg("Your server did not accept this invite."));
    case "rate-limited":
      return m(msg("Your server asked to slow down. Try again in a moment."));
    case "unreachable":
      return m(msg("Can't reach your server."));
    case "wrong-server":
      return m(msg("The server at that address is not the one this invite was made for."));
    case "storage":
      return m(msg("This phone could not save its device key."));
  }
}

export function describeRenameFailure(m: MessageResolver, failure: RenameFailure): string {
  switch (failure) {
    case "name-invalid":
      return m(msg("That name is not allowed. Use 1 to 40 characters."));
    case "name-taken":
      return m(msg("That name is already used by another device."));
    case "rate-limited":
      return m(msg("Your server asked to slow down. Try again in a moment."));
    case "rejected":
      return m(msg("Your server did not accept the request."));
    case "unreachable":
      return m(msg("Can't reach your server."));
    case "not-joined":
      return m(msg("This phone has not joined a server."));
  }
}

export function inviteConfirmation(
  m: MessageResolver,
  text: string,
  nowMs: number,
):
  | { readonly error: string }
  | {
      readonly title: string;
      readonly message: string;
      readonly confirmText: string;
      readonly cancelText: string;
    } {
  const reading = readInvite(text, nowMs, "phone");
  if (reading._tag !== "ready") {
    return { error: describeJoinFailure(m, reading._tag === "empty" ? "invalid" : reading._tag) };
  }
  const warning = m(msg("Is this your own server? Only join a server you set up yourself."));
  return {
    title: m(msg`Join ${{ host: reading.host }}?`),
    message:
      reading.punycode === null
        ? warning
        : `${warning}\n${m(msg`Written with other letters. As an address: ${{ address: reading.punycode }}`)}`,
    confirmText: m(msg`Join ${{ host: reading.host }}`),
    cancelText: m(msg("Cancel")),
  };
}

/** What the top of the joined page says about the link to the server, or null while it is fine. */
export function serverNotice(
  m: MessageResolver,
  state: Extract<DeviceSyncState, { _tag: "joined" }>,
  nowMs: number,
): string | null {
  if (!state.unreachable) return null;
  if (state.fetchedAt === null) return m(msg("Can't reach your server right now."));
  const minutes = Math.max(0, Math.floor((nowMs - state.fetchedAt * 1000) / 60_000));
  return m(msg`Can't reach your server right now. Last synced ${{ minutes }} minutes ago.`);
}

/** A device's second line: waiting for its peer, or what kind it is and when it was last seen. */
export function describeDevice(
  m: MessageResolver,
  device: RegistryDevice,
  options: {
    readonly waiting: boolean;
    readonly nowMs: number;
    readonly path?: IrohPath | undefined;
  },
): string {
  if (options.waiting) return m(msg("Waiting for that computer to confirm…"));
  const { path } = options;
  if (device.kind === "computer" && (path || device.online === true)) {
    const label = m(msg("Computer · online"));
    return path
      ? `${label} · ${path.kind === "direct" ? m(msg("P2P")) : m(msg("Relay"))} ${path.rttMs} ms`
      : label;
  }
  const time = formatCompactRelativeTime(
    new Date(device.lastSeenAt * 1000).toISOString(),
    m,
    options.nowMs,
  );
  return device.kind === "phone"
    ? m(msg`Phone · seen ${{ time }}`)
    : m(msg`Computer · seen ${{ time }}`);
}
