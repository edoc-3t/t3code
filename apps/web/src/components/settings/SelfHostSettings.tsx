// fork: self-hosted connection. Desktop-only rows in Settings → Sharing & access.
import { msg, useMessages } from "gt-react";
import {
  normalizePublicUrl,
  type ManagedTunnelExit,
  type ManagedTunnelStatus,
} from "@t3tools/shared/selfHost";
import { GlobeIcon, PlusIcon, XIcon } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { getSelfHostBridge, updateSelfHost, useSelfHostState } from "~/fork/selfHostStore";
import { refreshDesktopNetworkAccessState } from "~/state/desktopNetworkAccess";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import type { MessageResolver } from "~/i18n/messages";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";

const STATUS_BADGE: Record<ManagedTunnelStatus, "outline" | "info" | "success" | "warning"> = {
  stopped: "outline",
  starting: "info",
  running: "success",
  "backing-off": "warning",
};

const statusLabel = (t: MessageResolver, status: ManagedTunnelStatus): string => {
  switch (status) {
    case "stopped":
      return t(msg("Stopped"));
    case "starting":
      return t(msg("Starting"));
    case "running":
      return t(msg("Running"));
    case "backing-off":
      return t(msg("Restarting"));
  }
};

const exitLabel = (t: MessageResolver, exit: ManagedTunnelExit): string => {
  switch (exit._tag) {
    case "spawn-failed":
      return t(msg("Could not start the command."));
    case "exited":
      return t(msg`The command exited with code ${{ code: exit.code }}.`);
    case "signaled":
      return t(msg`The command was stopped by ${{ signal: exit.signal }}.`);
  }
};

/** Accepts `t3.example.com` as shorthand for `https://t3.example.com`. */
const parseAddressInput = (value: string): string | null => {
  const trimmed = value.trim();
  return normalizePublicUrl(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
};

const reportFailure = (title: string, error: unknown) =>
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : String(error),
    }),
  );

export function SelfHostSettings() {
  const t = useMessages();
  const { state, error } = useSelfHostState();
  const [addressDraft, setAddressDraft] = useState("");
  const [addressError, setAddressError] = useState<string | null>(null);
  // null: the field shows the saved command until the user edits it.
  const [commandDraft, setCommandDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (getSelfHostBridge() === undefined) return null;

  const run = async (failureTitle: string, change: Parameters<typeof updateSelfHost>[0]) => {
    setPending(true);
    try {
      await updateSelfHost(change);
      return true;
    } catch (cause) {
      reportFailure(failureTitle, cause);
      return false;
    } finally {
      setPending(false);
    }
  };

  const savePublicUrls = (urls: ReadonlyArray<string>) =>
    run(t(msg("Could not save public addresses")), (bridge) => bridge.setPublicUrls(urls)).then(
      (saved) => {
        if (saved) refreshDesktopNetworkAccessState();
        return saved;
      },
    );

  const addAddress = (event: FormEvent) => {
    event.preventDefault();
    if (state === null) return;
    const url = parseAddressInput(addressDraft);
    if (url === null) {
      setAddressError(
        t(msg("Enter an HTTPS address with no path, such as https://t3.example.com.")),
      );
      return;
    }
    setAddressError(null);
    if (state.publicUrls.includes(url) || state.environmentPublicUrls.includes(url)) {
      setAddressDraft("");
      return;
    }
    void savePublicUrls([...state.publicUrls, url]).then((saved) => {
      if (saved) setAddressDraft("");
    });
  };

  const tunnel = state?.tunnel ?? null;
  // An error line the command printed says more than how it ended.
  const tunnelProblem =
    tunnel?.lastError ?? (tunnel?.lastExit ? exitLabel(t, tunnel.lastExit) : null);
  const command = commandDraft ?? tunnel?.command ?? "";
  const commandChanged = tunnel !== null && command.trim() !== tunnel.command;
  const saveTunnel = (enabled: boolean) =>
    run(t(msg("Could not update the tunnel")), (bridge) =>
      bridge.setTunnel({ command, enabled }),
    ).then((saved) => {
      if (saved) setCommandDraft(null);
    });

  return (
    <>
      <SettingsRow
        id="self-host-public-addresses"
        title={t(msg("Public addresses"))}
        description={t(
          msg(
            "HTTPS addresses on your own server. Paired devices use them when they are away from your network.",
          ),
        )}
        status={error ? <span className="block text-destructive">{error}</span> : null}
      >
        <div className="space-y-2.5 pt-3 pb-2">
          {state !== null && state.environmentPublicUrls.length + state.publicUrls.length > 0 ? (
            <ul className="divide-y divide-border/50 overflow-hidden rounded-lg border border-border/60 bg-background/50">
              {state.environmentPublicUrls.map((url) => (
                <AddressItem key={`env:${url}`} url={url}>
                  <Badge variant="outline" size="sm">
                    {t(msg("Set by environment"))}
                  </Badge>
                </AddressItem>
              ))}
              {state.publicUrls.map((url) => (
                <AddressItem key={url} url={url}>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={t(msg`Remove ${{ address: url }}`)}
                    disabled={pending}
                    onClick={() =>
                      void savePublicUrls(state.publicUrls.filter((saved) => saved !== url))
                    }
                  >
                    <XIcon aria-hidden />
                  </Button>
                </AddressItem>
              ))}
            </ul>
          ) : null}
          <form className="flex items-center gap-2" onSubmit={addAddress}>
            <Input
              size="sm"
              value={addressDraft}
              disabled={pending}
              placeholder="https://t3.example.com"
              aria-label={t(msg("New public address"))}
              aria-invalid={addressError !== null}
              onChange={(event) => {
                setAddressDraft(event.target.value);
                setAddressError(null);
              }}
            />
            <Button
              size="sm"
              variant="outline"
              type="submit"
              disabled={pending || state === null || addressDraft.trim() === ""}
            >
              <PlusIcon aria-hidden />
              {t(msg("Add"))}
            </Button>
          </form>
          {addressError ? <p className="text-xs text-destructive">{addressError}</p> : null}
        </div>
      </SettingsRow>
      <SettingsRow
        id="self-host-tunnel"
        title={t(msg("Tunnel command"))}
        description={t(
          msg(
            "The built-in tunnel needs no command. Set one here only to run an additional tunnel while T3 Code is open.",
          ),
        )}
        status={
          tunnel && (tunnel.enabled || tunnelProblem) ? (
            <span className="flex flex-wrap items-center gap-1.5">
              <Badge variant={STATUS_BADGE[tunnel.status]} size="sm">
                {statusLabel(t, tunnel.status)}
              </Badge>
              {tunnel.restarts > 0 ? (
                <span>{t(msg`Restarted ${{ count: tunnel.restarts }} times`)}</span>
              ) : null}
              {tunnelProblem ? (
                <span className="block w-full break-all text-destructive">{tunnelProblem}</span>
              ) : null}
            </span>
          ) : null
        }
        control={
          <Switch
            checked={tunnel?.enabled ?? false}
            disabled={pending || tunnel === null || (!tunnel.enabled && command.trim() === "")}
            onCheckedChange={(checked) => void saveTunnel(checked)}
            aria-label={t(msg("Run tunnel command"))}
          />
        }
      >
        <div className="space-y-2.5 pt-3 pb-2">
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (commandChanged) void saveTunnel(tunnel?.enabled ?? false);
            }}
          >
            <Input
              size="sm"
              font="mono"
              value={command}
              disabled={pending}
              aria-label={t(msg("Tunnel command"))}
              spellCheck={false}
              onChange={(event) => setCommandDraft(event.target.value)}
            />
            <Button size="sm" variant="outline" type="submit" disabled={pending || !commandChanged}>
              {t(msg("Save"))}
            </Button>
            {tunnel?.enabled ? (
              <Button
                size="sm"
                variant="outline"
                type="button"
                disabled={pending}
                onClick={() =>
                  void run(t(msg("Could not restart the tunnel")), (bridge) =>
                    bridge.restartTunnel(),
                  )
                }
              >
                {t(msg("Restart"))}
              </Button>
            ) : null}
          </form>
          <p className="text-xs leading-normal text-muted-foreground">
            {t(msg("Runs on this computer as you, and stops when you quit."))}
          </p>
          {tunnel && tunnel.recentOutput.length > 0 ? (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">
                {t(msg("Recent output"))}
              </summary>
              <pre className="mt-1 max-h-40 overflow-auto rounded-md bg-muted/40 p-2 font-mono text-2xs whitespace-pre-wrap break-all">
                {tunnel.recentOutput.join("\n")}
              </pre>
            </details>
          ) : null}
        </div>
      </SettingsRow>
    </>
  );
}

function AddressItem({ url, children }: { readonly url: string; readonly children: ReactNode }) {
  return (
    <li className="flex min-h-9 items-center gap-2 py-1 pr-1.5 pl-3">
      <GlobeIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate text-sm text-foreground">{url}</span>
      {children}
    </li>
  );
}
