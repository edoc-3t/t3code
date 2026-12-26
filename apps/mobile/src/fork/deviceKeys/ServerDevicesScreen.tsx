import { CameraView, useCameraPermissions } from "expo-camera";
import * as Device from "expo-device";
import { useRef, useState, useSyncExternalStore } from "react";
import { Linking, Modal, View } from "react-native";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsScreen } from "../../features/settings/components/SettingsScreen";
import { SettingsSection } from "../../features/settings/components/SettingsSection";
import { SettingsSwitchRow } from "../../features/settings/components/SettingsSwitchRow";
import { useNowMinuteMs } from "../../lib/clock";
import { msg, useMessages } from "gt-react-native";
import { deviceEnvironmentIndex, peerWait } from "./deviceKeysRuntime";
import { deviceSync, useDeviceSyncState } from "./deviceKeysStore";
import {
  describeDevice,
  inviteConfirmation,
  describeJoinFailure,
  describeRenameFailure,
  serverNotice,
} from "./serverDevicesPresentation";

const hostOf = (origin: string) => new URL(origin).host;

/** What the phone calls itself in its own system settings; also the name offered when it joins. */
const systemDeviceName = () => Device.deviceName ?? Device.modelName ?? "Phone";

function useWaitingDeviceIds(): ReadonlySet<string> {
  const environments = useSyncExternalStore(
    peerWait.subscribe,
    peerWait.snapshot,
    peerWait.snapshot,
  );
  return new Set(
    [...environments].flatMap((environmentId) => {
      const deviceId = deviceEnvironmentIndex.get(environmentId);
      return deviceId === undefined ? [] : [deviceId];
    }),
  );
}

export function ServerDevicesScreen() {
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const state = useDeviceSyncState();
  const [refreshing, setRefreshing] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [joining, setJoining] = useState(false);

  const join = (text: string) => {
    if (joining) return;
    setJoining(true);
    void deviceSync
      .join(text, systemDeviceName())
      .then((result) => {
        if (!result.ok) Dialog.alert(m(msg("Can't join")), describeJoinFailure(m, result.failure));
      })
      .finally(() => {
        setJoining(false);
      });
  };

  // Nothing leaves the phone until the user has seen which server the invite names and agreed.
  const confirmJoin = (text: string) => {
    const confirmation = inviteConfirmation(m, text, Date.now());
    if ("error" in confirmation) {
      Dialog.alert(m(msg("Can't join")), confirmation.error);
      return;
    }
    Dialog.confirm({
      ...confirmation,
      onConfirm: () => join(text),
    });
  };

  const pasteInvite = () =>
    Dialog.prompt({
      title: m(msg("Join your server")),
      message: m(
        msg("Paste the invite from a computer that has already joined. Nothing is sent yet."),
      ),
      initialValue: "",
      confirmText: m(msg("Continue")),
      cancelText: m(msg("Cancel")),
      onConfirm: confirmJoin,
    });

  const leave = () =>
    Dialog.confirm({
      title: m(msg("Leave your server?")),
      message: m(
        msg(
          "This phone forgets its key and the computers saved from your server. You can join again with a new invite.",
        ),
      ),
      confirmText: m(msg("Leave")),
      cancelText: m(msg("Cancel")),
      destructive: true,
      onConfirm: () => void deviceSync.leave(),
    });

  const renameTo = (name: string) =>
    void deviceSync.rename(name).then((result) => {
      if (!result.ok)
        Dialog.alert(m(msg("Can't rename")), describeRenameFailure(m, result.failure));
    });

  const rename = (current: string) =>
    Dialog.prompt({
      title: m(msg("Rename this phone")),
      message: m(msg("Every device on your server sees the new name.")),
      initialValue: current,
      confirmText: m(msg("Save")),
      cancelText: m(msg("Cancel")),
      onConfirm: (name) => {
        if (name.trim() !== current) renameTo(name);
      },
    });

  const resetName = () => {
    const name = systemDeviceName();
    Dialog.confirm({
      title: m(msg("Reset to system name")),
      message: m(msg`This phone's name goes back to ${{ name }}.`),
      confirmText: m(msg("Reset")),
      cancelText: m(msg("Cancel")),
      onConfirm: () => renameTo(name),
    });
  };

  const refresh = () => {
    setRefreshing(true);
    void deviceSync.refresh({ force: true }).finally(() => setRefreshing(false));
  };

  return (
    <SettingsScreen title={m(msg("Self-hosted server"))}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        refreshControl={
          state._tag === "joined" ? (
            <RefreshControl refreshing={refreshing} onRefresh={refresh} />
          ) : undefined
        }
      >
        {state._tag === "joined" ? (
          <JoinedServer state={state} onRename={rename} onResetName={resetName} onLeave={leave} />
        ) : joining ? (
          <Notice message={m(msg("Joining your server…"))} />
        ) : state._tag === "not-joined" ? (
          <>
            {state.removed ? (
              <Notice message={m(msg("This phone was removed from your server."))} tone="danger" />
            ) : null}
            <SettingsSection
              title={m(msg("Self-hosted server"))}
              footer={m(
                msg(
                  "Connect your computers and phones through a server you run yourself. You need an invite from a computer that has already joined.",
                ),
              )}
            >
              <ListActionRow
                icon="qrcode.viewfinder"
                label={m(msg("Scan QR code"))}
                onPress={() => setScanning(true)}
              />
              <ListActionRow icon="keyboard" label={m(msg("Paste invite"))} onPress={pasteInvite} />
            </SettingsSection>
          </>
        ) : state._tag === "damaged" ? (
          <SettingsSection
            title={m(msg("Self-hosted server"))}
            footer={m(
              msg(
                "The device key on this phone cannot be read. Leave this server and join again with a new invite.",
              ),
            )}
          >
            <ListActionRow
              icon="person.fill.xmark"
              label={m(msg("Leave this server"))}
              tone="danger"
              onPress={leave}
            />
          </SettingsSection>
        ) : state._tag === "storage-error" ? (
          <Notice
            message={m(msg("This phone's secure storage did not answer. Try again in a moment."))}
            tone="danger"
          />
        ) : null}
      </ScrollView>
      <InviteScanner
        visible={scanning}
        onClose={() => setScanning(false)}
        onScan={(text) => {
          setScanning(false);
          confirmJoin(text);
        }}
      />
    </SettingsScreen>
  );
}

function JoinedServer({
  state,
  onRename,
  onResetName,
  onLeave,
}: {
  readonly state: Extract<ReturnType<typeof useDeviceSyncState>, { _tag: "joined" }>;
  readonly onRename: (current: string) => void;
  readonly onResetName: () => void;
  readonly onLeave: () => void;
}) {
  const m = useMessages();
  const waiting = useWaitingDeviceIds();
  // Upstream's minute clock: the labels below change at most once a minute.
  const nowMs = useNowMinuteMs();
  const notice = serverNotice(m, state, nowMs);
  const [updating, setUpdating] = useState(false);
  const toggleNotifications = async (enabled: boolean) => {
    setUpdating(true);
    const ok = await deviceSync.setNotifications(enabled);
    setUpdating(false);
    if (!ok) {
      Dialog.alert(
        m(msg("Server notifications")),
        m(msg("Check notification permissions and make sure your server is up to date.")),
      );
    }
  };
  // The list carries the current name; the saved membership only has the one given at joining.
  const ownName =
    state.devices.find((device) => device.id === state.membership.deviceId)?.name ??
    state.membership.name;
  return (
    <>
      {notice === null ? null : <Notice message={notice} icon="exclamationmark.triangle" />}
      <SettingsSection
        title={m(msg("Self-hosted server"))}
        footer={
          state.unreachable || state.fetchedAt === null
            ? hostOf(state.membership.origin)
            : m(msg`Connected to ${{ host: hostOf(state.membership.origin) }}.`)
        }
      >
        {state.devices.map((device) => (
          <ListRowLayout
            key={device.id}
            icon={device.kind === "phone" ? "iphone" : "desktopcomputer"}
            label={
              device.id === state.membership.deviceId
                ? m(msg`${{ name: device.name }} (this phone)`)
                : device.name
            }
            description={describeDevice(m, device, {
              waiting: waiting.has(device.id),
              nowMs,
              path: device.irohEndpointId ? state.irohPaths?.get(device.irohEndpointId) : undefined,
            })}
          />
        ))}
      </SettingsSection>
      {deviceSync.canNotify ? (
        <SettingsSection
          footer={m(
            msg(
              "Keeps a connection open for approvals, questions, and task results. Android shows a persistent notification.",
            ),
          )}
        >
          <SettingsSwitchRow
            icon="bell.badge"
            label={m(msg("Server notifications"))}
            value={state.membership.notifications === true}
            disabled={updating}
            onValueChange={(enabled) => void toggleNotifications(enabled)}
          />
        </SettingsSection>
      ) : null}
      <SettingsSection footer={m(msg("A phone can only rename itself."))}>
        <ListActionRow
          icon="pencil"
          label={m(msg("Rename this phone"))}
          onPress={() => onRename(ownName)}
        />
        <ListActionRow
          icon="arrow.uturn.backward"
          label={m(msg("Reset to system name"))}
          onPress={onResetName}
        />
      </SettingsSection>
      <SettingsSection>
        <ListActionRow
          icon="person.fill.xmark"
          label={m(msg("Leave this server"))}
          tone="danger"
          onPress={onLeave}
        />
      </SettingsSection>
    </>
  );
}

function InviteScanner(props: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly onScan: (text: string) => void;
}) {
  const m = useMessages();
  const [permission, requestPermission] = useCameraPermissions();
  const scanned = useRef(false);
  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      onRequestClose={props.onClose}
      onShow={() => {
        scanned.current = false;
      }}
    >
      <View className="flex-1 bg-black">
        {permission?.granted ? (
          <CameraView
            active={props.visible}
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={(result) => {
              if (scanned.current) return;
              scanned.current = true;
              props.onScan(result.data);
            }}
            style={{ flex: 1 }}
          />
        ) : (
          <View className="flex-1 items-center justify-center gap-4 px-8">
            <Text className="text-center text-white">
              {m(msg("Camera access is needed to scan the code."))}
            </Text>
            {permission?.canAskAgain === false ? (
              <ListActionRow
                label={m(msg("Open settings"))}
                onPress={() => void Linking.openSettings()}
              />
            ) : (
              <ListActionRow
                label={m(msg("Allow camera"))}
                onPress={() => void requestPermission()}
              />
            )}
          </View>
        )}
        <View className="absolute inset-x-0 bottom-0 gap-3 p-6">
          <Text className="text-center text-white">
            {m(msg("Scan the code shown by a computer that has already joined."))}
          </Text>
          <ListActionRow label={m(msg("Close"))} onPress={props.onClose} />
        </View>
      </View>
    </Modal>
  );
}
