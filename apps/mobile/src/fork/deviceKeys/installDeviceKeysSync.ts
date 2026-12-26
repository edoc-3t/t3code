import type { AppState, AppStateStatus } from "react-native";

import { REFRESH_INTERVAL_MS, type DeviceSync, type DeviceSyncState } from "./deviceSync";

interface Lifecycle {
  readonly currentState: typeof AppState.currentState;
  readonly addEventListener: (
    event: "change",
    handler: (status: AppStateStatus) => void,
  ) => { remove: () => void };
}

type Discovery = Pick<DeviceSync, "load" | "refresh"> & {
  readonly subscribe: (listener: () => void) => () => void;
  readonly state: () => Pick<DeviceSyncState, "_tag">;
};

/** Only a joined phone in the foreground needs to discover new computers. */
export function installDeviceKeysSync(appState: Lifecycle, deviceSync: Discovery): () => void {
  let active = appState.currentState === "active";
  let timer: ReturnType<typeof setInterval> | undefined;
  const updateTimer = () => {
    if (active && deviceSync.state()._tag === "joined") {
      timer ??= setInterval(() => void deviceSync.refresh(), REFRESH_INTERVAL_MS);
    } else if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
  const unsubscribe = deviceSync.subscribe(updateTimer);
  void deviceSync.load().then(() => {
    if (active) void deviceSync.refresh({ force: true });
  });
  const subscription = appState.addEventListener("change", (status) => {
    active = status === "active";
    updateTimer();
    if (!active) return;
    // Retry keychain access after the phone was unlocked.
    const retry =
      deviceSync.state()._tag === "storage-error" ? deviceSync.load() : Promise.resolve();
    void retry.then(() => {
      if (active) void deviceSync.refresh();
    });
  });
  return () => {
    active = false;
    unsubscribe();
    subscription.remove();
    updateTimer();
  };
}
