import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { useRef } from "react";
import { View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { withUniwind } from "uniwind";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { environmentThreadDetails } from "../../state/threads";

const ThemedSvg = withUniwind(Svg);

export function ComposerContextMeter(props: {
  threadRef: ScopedThreadRef;
  expanded: boolean;
  disabled: boolean;
  onCompact: () => Promise<unknown>;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const inFlight = useRef(false);
  const usage = useAtomValue(environmentThreadDetails.composerUsageAtom(props.threadRef));
  if (!usage) return null;
  const { context, speed } = usage;
  const percent = context?.percent ?? 0;
  const rate = speed ? gt`${{ rate: speed.rate.toLocaleString(locale) }} tok/s` : null;
  const title = context ? gt`Context window` : gt`Last turn`;
  const tokens = context
    ? gt`${{ used: context.used.toLocaleString(locale) }} / ${{ max: context.max.toLocaleString(locale) }} tokens`
    : null;
  const compact = async () => {
    if (inFlight.current || props.disabled) return;
    inFlight.current = true;
    try {
      await props.onCompact();
    } catch (error) {
      Dialog.alert(
        gt`Failed to compact context.`,
        error instanceof Error ? error.message : gt`Try again.`,
      );
    }
    inFlight.current = false;
  };
  return (
    <Menu
      title={title}
      accessibilityLabel={context ? `${title} · ${percent}%` : `${title} · ${rate}`}
      actions={[
        ...(context
          ? [
              {
                id: "context",
                title: `${percent}% · ${tokens}`,
                attributes: { disabled: true },
              },
            ]
          : []),
        ...(speed
          ? [
              {
                id: "speed",
                title: `${gt`Last turn`} · ${rate}`,
                subtitle: gt`${{ count: speed.outputTokens.toLocaleString(locale) }} output tokens`,
                attributes: { disabled: true },
              },
            ]
          : []),
        ...(context
          ? [
              {
                id: "compact",
                title: gt`Compact now`,
                attributes: { disabled: props.disabled },
              },
            ]
          : []),
      ]}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "compact") void compact();
      }}
    >
      <View className="h-[44px] min-w-[44px] flex-row items-center justify-center gap-1 px-1">
        {context ? (
          <ThemedSvg
            width={16}
            height={16}
            viewBox="0 0 16 16"
            strokeWidth={2}
            stroke="currentColor"
            fill="none"
            colorClassName={
              percent >= 90
                ? "accent-danger-foreground"
                : percent >= 80
                  ? "accent-warning-foreground"
                  : "accent-icon-muted"
            }
          >
            <Circle cx={8} cy={8} r={6} strokeOpacity={0.4} />
            <Circle
              cx={8}
              cy={8}
              r={6}
              strokeDasharray={[(12 * Math.PI * percent) / 100, 12 * Math.PI]}
              rotation={-90}
              origin="8,8"
            />
          </ThemedSvg>
        ) : null}
        {props.expanded || !context ? (
          <View>
            {context ? (
              <Text className="text-xs tabular-nums text-foreground-muted">{percent}%</Text>
            ) : null}
            {rate ? (
              <Text className="text-xs tabular-nums text-foreground-muted">{rate}</Text>
            ) : null}
          </View>
        ) : null}
      </View>
    </Menu>
  );
}
