import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useLocale } from "gt-react";
import { environmentThreadDetails } from "../../state/threads";
import { Button } from "../ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../ui/popover";

export function ComposerContextMeter(props: {
  threadRef: ScopedThreadRef;
  compact: boolean;
  disabled: boolean;
  onCompact: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const usage = useAtomValue(environmentThreadDetails.composerUsageAtom(props.threadRef));
  if (!usage) return null;
  const { context, speed } = usage;
  const rate = speed ? gt`${{ rate: speed.rate.toLocaleString(locale) }} tok/s` : null;
  const label = context ? gt`Context window` : gt`Last turn`;
  return (
    <Popover>
      <PopoverTrigger
        aria-label={context ? `${label} · ${context.percent}%` : `${label} · ${rate}`}
        render={<Button type="button" size="compact" variant="ghost" />}
      >
        {context ? (
          <>
            <svg
              viewBox="0 0 16 16"
              className="size-3.5"
              fill="none"
              strokeWidth={2}
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="6" className="stroke-muted-foreground/40" />
              <circle
                cx="8"
                cy="8"
                r="6"
                pathLength="100"
                strokeDasharray={`${context.percent} 100`}
                transform="rotate(-90 8 8)"
                className={
                  context.percent >= 90
                    ? "stroke-error"
                    : context.percent >= 80
                      ? "stroke-warning"
                      : "stroke-current"
                }
              />
            </svg>
            <span className="tabular-nums">{context.percent}%</span>
          </>
        ) : null}
        {rate && (!props.compact || !context) ? (
          <span className="tabular-nums text-muted-foreground">{rate}</span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup side="top" width="sm" aria-label={label}>
        <div className="flex flex-col gap-3 p-1 text-xs tabular-nums">
          {context ? (
            <div>
              <div className="flex justify-between font-medium">
                <span>{label}</span>
                <span>{context.percent}%</span>
              </div>
              <div className="mt-1 text-muted-foreground">
                {gt`${{ used: context.used.toLocaleString(locale) }} / ${{ max: context.max.toLocaleString(locale) }} tokens`}
              </div>
            </div>
          ) : null}
          {speed ? (
            <div>
              <div className="flex justify-between font-medium">
                <span>{gt`Last turn`}</span>
                <span>{rate}</span>
              </div>
              <div className="mt-1 text-muted-foreground">{gt`${{ count: speed.outputTokens.toLocaleString(locale) }} output tokens`}</div>
            </div>
          ) : null}
          {context ? (
            <PopoverClose
              render={<Button type="button" variant="outline" size="sm" />}
              disabled={props.disabled}
              onClick={props.onCompact}
            >
              {gt`Compact now`}
            </PopoverClose>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
