import { isPublicFaviconHost } from "@t3tools/shared/hostClassification";
import { getPairingTokenFromUrl } from "@t3tools/shared/remote";

export interface HostedPairingRequest {
  readonly host: string;
  readonly token: string;
  readonly label: string;
}

export type HostedAppChannel = "latest" | "nightly";

function httpUrl(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}

export function configuredHostedAppUrl(): string | null {
  return httpUrl(import.meta.env.VITE_HOSTED_APP_URL?.trim())?.origin ?? null;
}

// Only an explicitly configured app can host another environment's pairing page. For
// thread links a public web page can also link to itself. Otherwise use the app scheme.
export function threadShareOrigin(
  page = typeof window === "undefined" ? undefined : window.location?.origin,
  desktop = typeof window !== "undefined" && window.desktopBridge !== undefined,
  configured = configuredHostedAppUrl(),
): string | undefined {
  if (configured) return configured;
  if (desktop) return undefined;
  const url = httpUrl(page);
  return url && isPublicFaviconHost(url.hostname) ? url.origin : undefined;
}

function configuredBackendUrl(): string {
  return import.meta.env.VITE_HTTP_URL?.trim() || import.meta.env.VITE_WS_URL?.trim() || "";
}

function configuredHostedAppChannel(): HostedAppChannel | null {
  const channel = import.meta.env.VITE_HOSTED_APP_CHANNEL?.trim().toLowerCase();
  return channel === "latest" || channel === "nightly" ? channel : null;
}

export function isHostedStaticApp(url?: URL): boolean {
  if (configuredBackendUrl()) {
    return false;
  }

  if (configuredHostedAppChannel()) {
    return true;
  }

  if (url === undefined && (typeof window === "undefined" || window.location === undefined)) {
    return false;
  }

  const hostedOrigin = configuredHostedAppUrl();
  return hostedOrigin !== null && (url ?? new URL(window.location.href)).origin === hostedOrigin;
}

export function readHostedPairingRequest(url: URL = new URL(window.location.href)) {
  const host = url.searchParams.get("host")?.trim() ?? "";
  const token = getPairingTokenFromUrl(url)?.trim() ?? "";
  const label = url.searchParams.get("label")?.trim() ?? "";

  if (!host || !token) {
    return null;
  }

  return {
    host,
    token,
    label,
  } satisfies HostedPairingRequest;
}

export function hasHostedPairingRequest(url: URL = new URL(window.location.href)): boolean {
  return readHostedPairingRequest(url) !== null;
}

export function buildHostedChannelSelectionUrl(input: {
  readonly channel: HostedAppChannel;
}): string {
  const url = new URL("/__t3code/channel", configuredHostedAppUrl() ?? window.location.origin);
  url.searchParams.set("channel", input.channel);
  return url.toString();
}
