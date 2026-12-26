import { useAtomValue } from "@effect/atom-react";
import { useSyncLayout } from "@legendapp/list/react";
import {
  describeOutput,
  outputSections,
  visibleOutputRows,
  type OutputSection,
} from "@t3tools/client-runtime/outputs/display";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { GlobeIcon, PackageIcon } from "lucide-react";
import { memo, use, useLayoutEffect, useState } from "react";
import { useOpenLink } from "~/browser/useOpenLink";
import { useTheme } from "~/hooks/useTheme";
import { environmentThreadDetails } from "~/state/threads";
import { FileLinkOpenerContext } from "../files/fileLinkOpener";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { resolvePanelFilePath } from "./ChatMarkdownMedia";
import { MessageCopyButton } from "./MessageCopyButton";
import { PierreEntryIcon } from "./PierreEntryIcon";

interface OutputScope {
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | undefined;
}

function OutputGroup(
  props: OutputScope & {
    section: OutputSection;
    onResize?: () => void;
    onOpen?: () => void;
  },
) {
  const gt = useGT();
  const { section, threadRef, workspaceRoot } = props;
  const { resolvedTheme } = useTheme();
  const openFile = use(FileLinkOpenerContext);
  const openLink = useOpenLink(threadRef);
  const [expanded, setExpanded] = useState(false);
  const { visible, hiddenCount, canCollapse } = visibleOutputRows(section.rows, expanded);
  const title =
    section.kind === "run" ? gt`Outputs` : section.kind === "files" ? gt`Files` : gt`Links`;
  return (
    <section className="flex min-w-0 flex-col gap-0.5">
      <div className="px-2 py-1 text-xs font-medium text-foreground">
        {title} <span className="tabular-nums text-muted-foreground">{section.total}</span>
      </div>
      {visible.map((row) => {
        const { title, detail, tail, value, panelPath } = describeOutput(row, workspaceRoot);
        return (
          <div
            key={value}
            className="flex min-w-0 items-center gap-1 rounded-md pr-1 hover:bg-accent/50"
          >
            <SharedTooltipTrigger
              label={value}
              render={
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={(event) => {
                    props.onOpen?.();
                    if ("url" in row) {
                      void openLink(row.url, { event }).catch(() => {
                        toastManager.add({ type: "error", title: gt`Could not open link` });
                      });
                    } else if (panelPath) {
                      openFile(
                        threadRef,
                        resolvePanelFilePath(threadRef, panelPath, workspaceRoot),
                        row.line,
                      );
                    }
                  }}
                />
              }
            >
              {"url" in row ? (
                <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <PierreEntryIcon pathValue={row.path} kind="file" theme={resolvedTheme} />
              )}
              <span className="max-w-full truncate font-medium">{title}</span>
              {detail ? (
                <span className="flex min-w-0 text-muted-foreground">
                  <MiddleTruncate
                    value={detail}
                    showTitle={false}
                    {...(tail === undefined ? {} : { tail })}
                  />
                </span>
              ) : null}
            </SharedTooltipTrigger>
            <MessageCopyButton
              text={value}
              label={"url" in row ? gt`Copy link` : gt`Copy path`}
              variant="ghost"
              size="icon-xs"
            />
          </div>
        );
      })}
      {hiddenCount || canCollapse ? (
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          data-scroll-anchor-ignore
          onClick={() => {
            setExpanded(!expanded);
            props.onResize?.();
          }}
        >
          {canCollapse ? gt`Show less` : gt`Show ${{ count: hiddenCount }} more`}
        </Button>
      ) : null}
      {section.total > section.rows.length && !hiddenCount ? (
        <div className="px-2 py-1 text-xs text-muted-foreground">
          {section.rows.length} / {section.total}
        </div>
      ) : null}
    </section>
  );
}

export const ReplyOutputs = memo(function ReplyOutputs(props: OutputScope & { runId: RunId }) {
  const outputs = useAtomValue(
    environmentThreadDetails.runOutputsAtom(props.threadRef, props.workspaceRoot, props.runId),
  );
  const syncLayout = useSyncLayout();
  const [section] = outputSections(outputs);
  const total = section?.total;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remeasure the virtualized row when a late checkpoint adds files
  useLayoutEffect(() => {
    if (total) syncLayout();
  }, [total, syncLayout]);
  return section ? (
    <div className="mt-3 rounded-lg bg-secondary p-1 dark:bg-input/20">
      <OutputGroup {...props} section={section} onResize={syncLayout} />
    </div>
  ) : null;
});

export const ThreadOutputsButton = memo(function ThreadOutputsButton(props: OutputScope) {
  const gt = useGT();
  const outputs = useAtomValue(
    environmentThreadDetails.outputsAtom(props.threadRef, props.workspaceRoot),
  );
  const [open, setOpen] = useState(false);
  const count = outputs.filesTotal + outputs.linksTotal;
  if (!count) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<Button type="button" size="xs" variant="ghost-muted" aria-label={gt`Outputs`} />}
      >
        <PackageIcon />
        <span className="hidden sm:inline">{gt`Outputs`}</span>
        <Badge size="sm" variant="secondary">
          {count}
        </Badge>
      </PopoverTrigger>
      <PopoverPopup align="end" width="lg" padding="compact" variant="panel" initialFocus={false}>
        <div className="flex max-h-[min(32rem,70vh)] flex-col gap-3 overflow-y-auto">
          {outputSections(outputs).map((section) => (
            <OutputGroup
              {...props}
              key={section.kind}
              section={section}
              onOpen={() => setOpen(false)}
            />
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
});
