import { afterEach, expect, it, vi } from "vite-plus/test";
import mobilePackage from "./package.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    EDOC_ANDROID_VERSION_CODE: process.env.EDOC_ANDROID_VERSION_CODE,
    EDOC_VERSION: process.env.EDOC_VERSION,
    T3CODE_ANDROID_GOOGLE_SERVICES_FILE: process.env.T3CODE_ANDROID_GOOGLE_SERVICES_FILE,
    T3CODE_MOBILE_VERSION: process.env.T3CODE_MOBILE_VERSION,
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

async function loadConfig(
  variant: string | undefined,
  hostedAppUrl?: string,
  version?: string,
  code?: string,
) {
  vi.stubEnv("EDOC_VERSION", version);
  vi.stubEnv("EDOC_ANDROID_VERSION_CODE", code);
  vi.stubEnv("T3CODE_HOSTED_APP_URL", hostedAppUrl);
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it("ignores hosted account, relay, telemetry and OTA defaults", async () => {
  vi.stubEnv("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", "example");
  vi.stubEnv("T3CODE_MOBILE_UPDATES_ENABLED", "1");
  vi.stubEnv("T3CODE_ANDROID_GOOGLE_SERVICES_FILE", "unrelated-google-services.json");
  vi.stubEnv("T3CODE_MOBILE_VERSION", "9.9.9");
  vi.stubEnv("T3CODE_RELAY_URL", "https://hosted.invalid");
  vi.stubEnv("EXPO_PUBLIC_OTLP_TRACES_URL", "https://hosted.invalid");
  const config = await loadConfig("production");
  expect(config.updates?.enabled).toBe(false);
  expect(config.updates?.url).toBeUndefined();
  expect(config.extra?.eas).toBeUndefined();
  // Observe checks for an EAS project ID when the module loads, before JS can opt out.
  const plugins = config.plugins?.map((entry) => (Array.isArray(entry) ? entry[0] : entry));
  for (const name of ["expo-observe", "expo-app-metrics"]) {
    expect(mobilePackage.dependencies).not.toHaveProperty(name);
    expect(plugins).not.toContain(name);
  }
  expect(config.owner).toBeUndefined();
  expect(config.android?.googleServicesFile).toBeUndefined();
  expect(config.version).not.toBe("9.9.9");
  expect(config.extra).toMatchObject({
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
  [undefined, "io.github.edoc3t.mobile", "edoc3t", "EDoc 3T"],
  ["production", "io.github.edoc3t.mobile", "edoc3t", "EDoc 3T"],
  ["development", "io.github.edoc3t.mobile.dev", "edoc3t-dev", "EDoc 3T Dev"],
  ["preview", "io.github.edoc3t.mobile.preview", "edoc3t-preview", "EDoc 3T Preview"],
])(
  "isolates the bundle ID and URL scheme for APP_VARIANT=%j",
  async (value, identifier, scheme, name) => {
    const config = await loadConfig(value);
    expect(config.ios?.bundleIdentifier).toBe(identifier);
    expect(config.android?.package).toBe(identifier);
    expect(config.scheme).toBe(scheme);
    expect(config.name).toBe(name);
    expect(config.slug).toBe("edoc3t");
    expect(config.extra?.hostedAppUrl).toBeNull();
    expect(config.ios?.associatedDomains).toEqual([]);
    expect(config.android?.intentFilters).toEqual([]);
  },
);

it("registers only the configured self-hosted origin, keeping the app scheme", async () => {
  const host = "app.example.com";
  const config = await loadConfig("production", "https://" + host + "/");
  expect(config.scheme).toBe("edoc3t");
  expect(config.extra?.hostedAppUrl).toBe("https://" + host);
  expect(config.android?.intentFilters?.[0]?.autoVerify).toBe(true);
  expect(config.ios?.associatedDomains).toEqual([`applinks:${host}`]);
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
});

it.each([
  "https://app.t3.codes",
  "https://clerk.t3.codes",
  "http://app.example.com",
  "not-a-url",
  "https://app.example.com/path",
  "https://user@app.example.com",
])("rejects invalid T3CODE_HOSTED_APP_URL=%j", async (url) => {
  await expect(loadConfig("production", url)).rejects.toThrow("T3CODE_HOSTED_APP_URL");
});

it("uses the independent release version and monotonically assigned Android build number", async () => {
  const config = await loadConfig("production", undefined, "0.3.7-beta.1", "703");
  expect(config.version).toBe("0.3.7-beta.1");
  expect(config.android?.versionCode).toBe(703);
});

it.each(["v1.0.0", "01.0.0", "1", "unknown"])("rejects EDOC_VERSION=%j", async (value) => {
  await expect(loadConfig("production", undefined, value)).rejects.toThrow("EDOC_VERSION");
});

it.each(["0", "-1", "1.2", "2100000001"])("rejects EDOC_ANDROID_VERSION_CODE=%j", async (code) => {
  await expect(loadConfig("production", undefined, "0.1.0", code)).rejects.toThrow(
    "EDOC_ANDROID_VERSION_CODE",
  );
});
