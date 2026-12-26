// Watch this desktop's server even before joining so a CLI join appears without restarting.
import { useEffect } from "react";

import { usePrimaryEnvironmentId } from "../state/environments";
import { startDeviceKeysSync } from "./deviceKeysStore";

export function DeviceKeysSync() {
  const environmentId = usePrimaryEnvironmentId();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows an external subscription for as long as the app runs
  useEffect(
    () =>
      environmentId === null || window.desktopBridge === undefined
        ? undefined
        : startDeviceKeysSync(environmentId),
    [environmentId],
  );
  return null;
}
