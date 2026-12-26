import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  describeOutput,
  outputSections,
  visibleOutputRows,
  type OutputSection,
} from "@t3tools/client-runtime/outputs/display";
import { EnvironmentId, type RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { memo, useState } from "react";
import { Pressable, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useEnvironmentPreviewTunnelOff } from "../../state/entities";
import { environmentThreadDetails } from "../../state/threads";
import { useSelectedThreadWorktree } from "../../state/use-selected-thread-worktree";
import { loopbackUrlForDevice } from "../browser/browserTabs";
import { useOpenLocalPreview } from "../browser/useOpenLocalPreview";
import { fileRoutePathSegments } from "../files/filePath";

interface OutputScope {
  threadRef: ScopedThreadRef;
  workspaceRoot: string | null | undefined;
}

function OutputGroup(
  props: OutputScope & { section: OutputSection; onLinkPress: (url: string) => void },
) {
  const gt = useGT();
  const navigation = useNavigation();
  const [expanded, setExpanded] = useState(false);
  const { section, threadRef, workspaceRoot } = props;
  const { visible, hiddenCount, canCollapse } = visibleOutputRows(section.rows, expanded);
  const label =
    section.kind === "run" ? gt`Outputs` : section.kind === "files" ? gt`Files` : gt`Links`;
  return (
    <View className="mt-3 overflow-hidden rounded-xl bg-subtle">
      <Text textRole="label" className="px-3 pt-2 font-t3-medium">
        {label}{" "}
        <Text textRole="label" className="text-foreground-muted">
          {section.total}
        </Text>
      </Text>
      {visible.map((row) => {
        const { title, value, detail, panelPath } = describeOutput(row, workspaceRoot ?? undefined);
        const isLink = "url" in row;
        return (
          <Menu
            key={value}
            shouldOpenOnLongPress
            actions={[{ id: "copy", title: isLink ? gt`Copy link` : gt`Copy path` }]}
            onPressAction={() => void tryCopyTextWithHaptic(value)}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={value}
              onPress={() => {
                if (isLink) return props.onLinkPress(row.url);
                if (panelPath)
                  navigation.navigate("ThreadFile", {
                    environmentId: String(threadRef.environmentId),
                    threadId: String(threadRef.threadId),
                    path: fileRoutePathSegments(panelPath),
                    ...(row.line === undefined ? {} : { line: String(row.line) }),
                  });
              }}
              className="min-h-11 flex-row items-center gap-2 px-3 py-2 active:bg-subtle"
            >
              <SymbolView
                name={isLink ? "globe" : "doc.text"}
                size={16}
                tintColorClassName="accent-foreground-muted"
              />
              <View className="min-w-0 flex-1">
                <Text
                  textRole="label"
                  className="font-t3-medium"
                  numberOfLines={1}
                  ellipsizeMode="middle"
                >
                  {title}
                </Text>
                {detail ? (
                  <Text
                    textRole="label"
                    numberOfLines={1}
                    ellipsizeMode="middle"
                    className="text-foreground-muted"
                  >
                    {detail}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          </Menu>
        );
      })}
      {hiddenCount || canCollapse ? (
        <Pressable
          accessibilityRole="button"
          className="min-h-11 justify-center px-3"
          onPress={() => setExpanded(!expanded)}
        >
          <Text textRole="label">
            {canCollapse ? gt`Show less` : gt`Show ${{ count: hiddenCount }} more`}
          </Text>
        </Pressable>
      ) : null}
      {section.total > section.rows.length && !hiddenCount ? (
        <Text textRole="label" className="px-3 pb-2 text-foreground-muted">
          {section.rows.length} / {section.total}
        </Text>
      ) : null}
    </View>
  );
}

export const ReplyOutputs = memo(function ReplyOutputs(
  props: OutputScope & { runId: RunId; onLinkPress: (url: string) => void },
) {
  const outputs = useAtomValue(
    environmentThreadDetails.runOutputsAtom(props.threadRef, props.workspaceRoot, props.runId),
  );
  const [section] = outputSections(outputs);
  return section ? <OutputGroup {...props} section={section} /> : null;
});

export function ThreadOutputsRouteScreen(
  props: StaticScreenProps<{ environmentId: string; threadId: string }>,
) {
  const gt = useGT();
  const navigation = useNavigation();
  const params = props.route.params;
  const threadRef = scopeThreadRef(
    EnvironmentId.make(params.environmentId),
    ThreadId.make(params.threadId),
  );
  const { selectedThreadCwd } = useSelectedThreadWorktree();
  const outputs = useAtomValue(environmentThreadDetails.outputsAtom(threadRef, selectedThreadCwd));
  const openLocalPreview = useOpenLocalPreview();
  const previewTunnelOff = useEnvironmentPreviewTunnelOff(threadRef.environmentId);
  const openPullRequest = useOpenPullRequest();
  const openLink = (url: string) => {
    const loopback = previewTunnelOff ? null : loopbackUrlForDevice(url);
    if (loopback) openLocalPreview(params, loopback);
    else void openPullRequest(url);
  };
  const sections = outputSections(outputs);
  return (
    <View className="flex-1">
      <AppBar title={gt`Outputs`} onBack={() => navigation.goBack()} hideBottomBorder />
      <ScreenContent>
        <ScreenScrollView contentContainerClassName="px-4 py-4">
          {sections.length ? (
            sections.map((section) => (
              <OutputGroup
                key={section.kind}
                section={section}
                threadRef={threadRef}
                workspaceRoot={selectedThreadCwd}
                onLinkPress={openLink}
              />
            ))
          ) : (
            <Text className="text-foreground-muted">{gt`No outputs yet`}</Text>
          )}
        </ScreenScrollView>
      </ScreenContent>
    </View>
  );
}
