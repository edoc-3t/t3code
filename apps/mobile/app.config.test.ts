import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_RELAY_URL: process.env.T3CODE_RELAY_URL,
    T3CODE_HOSTED_APP_URL: process.env.T3CODE_HOSTED_APP_URL,
    T3CODE_MOBILE_UPDATES_ENABLED: process.env.T3CODE_MOBILE_UPDATES_ENABLED,
    EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY,
    EXPO_PUBLIC_OTLP_TRACES_URL: process.env.EXPO_PUBLIC_OTLP_TRACES_URL,
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined, hostedAppUrl?: string) {
  vi.stubEnv("T3CODE_HOSTED_APP_URL", hostedAppUrl);
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it("ignores hosted account, relay, telemetry and OTA defaults", async () => {
  vi.stubEnv("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", "example");
  vi.stubEnv("T3CODE_MOBILE_UPDATES_ENABLED", "1");
  vi.stubEnv("T3CODE_RELAY_URL", "https://hosted.invalid");
  vi.stubEnv("EXPO_PUBLIC_OTLP_TRACES_URL", "https://hosted.invalid");
  const config = await loadConfig("production");
  expect(config.updates?.enabled).toBe(false);
  expect(config.extra).toMatchObject({
    eas: { observe: { endpointUrl: "https://observe.invalid" } },
    relay: { url: null },
    clerk: { publishableKey: null, jwtTemplate: null },
    observability: { tracesUrl: null, tracesDataset: null, tracesToken: null },
  });
});

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  expect(config.scheme).toBe("t3code");
  expect(config.extra?.hostedAppUrl).toBeNull();
  expect(config.ios?.associatedDomains).toEqual([]);
  expect(config.android?.intentFilters).toEqual([]);
});

it("registers only the configured self-hosted origin, keeping the app scheme", async () => {
  const host = "app.example.com";
  const config = await loadConfig("production", "https://" + host + "/");
  const identifier = config.android?.package;
  expect(config.scheme).toBe("t3code");
  expect(config.extra?.hostedAppUrl).toBe("https://" + host);
  expect(config.android?.intentFilters?.[0]?.autoVerify).toBe(true);
  expect(config.ios?.associatedDomains).toEqual([`applinks:${host}`]);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it.each([
  "http://app.example.com",
  "not-a-url",
  "https://app.example.com/path",
  "https://user@app.example.com",
])("rejects invalid T3CODE_HOSTED_APP_URL=%j", async (url) => {
  await expect(loadConfig("production", url)).rejects.toThrow("T3CODE_HOSTED_APP_URL");
});
