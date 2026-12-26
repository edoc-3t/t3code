import type { AppStateStatus } from "react-native";
import { expect, it, vi } from "vite-plus/test";

import type { DeviceSyncState } from "./deviceSync";
import { installDeviceKeysSync } from "./installDeviceKeysSync";

it("refreshes only joined foreground phones, resumes after unlock and stops on leave or disposal", async () => {
  vi.useFakeTimers();
  let status: DeviceSyncState["_tag"] = "not-joined";
  let onAppChange!: (status: AppStateStatus) => void;
  let onSyncChange!: () => void;
  let refresh = 0;
  let load = 0;
  let removed = false;
  let unsubscribed = false;
  const dispose = installDeviceKeysSync(
    {
      currentState: "active",
      addEventListener: (_event, listener) => {
        onAppChange = listener;
        return {
          remove: () => {
            removed = true;
          },
        };
      },
    },
    {
      subscribe: (listener) => {
        onSyncChange = listener;
        return () => {
          unsubscribed = true;
        };
      },
      refresh: async () => {
        refresh++;
      },
      load: async () => {
        load++;
      },
      state: () => ({ _tag: status }),
    },
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toBe(1);
    refresh = 0;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refresh).toBe(0);
    status = "joined";
    onSyncChange();
    onSyncChange();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refresh).toBe(1);
    onAppChange("background");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refresh).toBe(1);
    status = "storage-error";
    onAppChange("active");
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toBe(2);
    status = "joined";
    onSyncChange();
    refresh = 0;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refresh).toBe(1);
    status = "not-joined";
    onSyncChange();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refresh).toBe(1);
    status = "joined";
    onSyncChange();
    dispose();
    expect(removed).toBe(true);
    expect(unsubscribed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
