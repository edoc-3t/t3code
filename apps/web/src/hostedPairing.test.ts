import { describe, expect, it } from "vite-plus/test";

import {
  hasHostedPairingRequest,
  readHostedPairingRequest,
  threadShareOrigin,
} from "./hostedPairing";

describe("threadShareOrigin", () => {
  it("uses the configured app even for a desktop window", () => {
    expect(threadShareOrigin("edoc3t://app", true, "https://team.example.test")).toBe(
      "https://team.example.test",
    );
  });

  it("uses only the public web origin, including its port", () => {
    expect(threadShareOrigin("https://code.example.org:8443/thread?view=1#here", false, null)).toBe(
      "https://code.example.org:8443",
    );
    expect(threadShareOrigin("http://code.example.org/", false, null)).toBe(
      "http://code.example.org",
    );
  });

  it("leaves the choice of app scheme to the shared link builder on desktop", () => {
    expect(threadShareOrigin("https://code.example.org", true, null)).toBeUndefined();
  });

  it.each([
    "http://127.0.0.1:3773",
    "http://192.168.1.10",
    "http://[::1]",
    "https://machine.local",
    "file:///app/index.html",
    "edoc3t://app",
    "bad URL",
  ])("does not put %s in a shared link", (page) => {
    expect(threadShareOrigin(page, false, null)).toBeUndefined();
  });
});

describe("hostedPairing", () => {
  it("reads hosted pairing host and query token parameters", () => {
    const url = new URL("https://app.t3.codes/pair?host=100.64.1.2:3773&token=ABCD1234");

    expect(readHostedPairingRequest(url)).toEqual({
      host: "100.64.1.2:3773",
      token: "ABCD1234",
      label: "",
    });
    expect(hasHostedPairingRequest(url)).toBe(true);
  });
});
