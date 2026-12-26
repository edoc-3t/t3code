import { fileBasename, workspaceRelativeFilePath } from "@t3tools/shared/path";
import { projectPanelPath } from "../projectEntryPath.ts";
import type { OutputFile, OutputLink, RunOutputs } from "./runOutputs.ts";
import type { ThreadOutputs } from "./threadOutputs.ts";

export type OutputRow = OutputFile | OutputLink;

export interface OutputSection {
  readonly kind: "run" | "files" | "links";
  readonly rows: ReadonlyArray<OutputRow>;
  readonly total: number;
}

/** The reply has a single, short list. The header has two independently expandable lists. */
export function outputSections(outputs: RunOutputs | ThreadOutputs): OutputSection[] {
  if ("byRunId" in outputs) {
    const sections: OutputSection[] = [];
    if (outputs.filesTotal) {
      sections.push({ kind: "files", rows: outputs.files, total: outputs.filesTotal });
    }
    if (outputs.linksTotal) {
      sections.push({ kind: "links", rows: outputs.links, total: outputs.linksTotal });
    }
    return sections;
  }
  const total = outputs.files.length + outputs.links.length;
  if (!total) return [];
  const files = limitOutputRows(outputs.files, RUN_OUTPUT_FILE_LIMIT);
  const links = limitOutputRows(outputs.links, RUN_OUTPUT_LINK_LIMIT);
  return [{ kind: "run", rows: [...files.rows, ...links.rows], total }];
}

export function describeOutput(row: OutputRow, root: string | undefined) {
  if ("url" in row) {
    const { host, path, pathTail } = outputLinkDisplay(row.url);
    return { title: host, detail: path, tail: pathTail, value: row.url, panelPath: null };
  }
  const { name, directory } = outputFileDisplay(row.path, root);
  return {
    title: name,
    detail: directory,
    tail: outputDirectoryTail(directory),
    value: row.path,
    panelPath: projectPanelPath(workspacePreviewPath(row.path, root) ?? row.path),
  };
}

/** Every outputs list shows this many rows before "Show N more". */
export const OUTPUT_ROW_LIMIT = 6;

export function visibleOutputRows<T>(
  rows: ReadonlyArray<T>,
  expanded: boolean,
): {
  readonly visible: ReadonlyArray<T>;
  readonly hiddenCount: number;
  /** Expanded past the limit, so "Show less" has something to fold back. */
  readonly canCollapse: boolean;
} {
  if (rows.length <= OUTPUT_ROW_LIMIT) return { visible: rows, hiddenCount: 0, canCollapse: false };
  if (expanded) return { visible: rows, hiddenCount: 0, canCollapse: true };
  return {
    visible: rows.slice(0, OUTPUT_ROW_LIMIT),
    hiddenCount: rows.length - OUTPUT_ROW_LIMIT,
    canCollapse: false,
  };
}

/**
 * How many trailing characters of a folder path stay whole when it is cut to fit: the last
 * segment with its separator, so a cut path ends in `/visual`. Undefined leaves it to the
 * component's default (a single segment has no separator to keep).
 */
export function outputDirectoryTail(directory: string): number | undefined {
  const separator = Math.max(directory.lastIndexOf("/"), directory.lastIndexOf("\\"));
  return separator > 0 ? directory.length - separator : undefined;
}

/**
 * A run that rewrites a whole tree must not turn its strip into the tree. The cut is shown as a
 * "not listed" row, and the counts people see stay the real totals.
 */
const RUN_OUTPUT_FILE_LIMIT = 100;
const RUN_OUTPUT_LINK_LIMIT = 50;

export function limitOutputRows<T>(
  rows: ReadonlyArray<T>,
  limit: number,
): { readonly rows: ReadonlyArray<T>; readonly omitted: number } {
  return rows.length <= limit
    ? { rows, omitted: 0 }
    : { rows: rows.slice(0, limit), omitted: rows.length - limit };
}

/** The path the file panel opens: relative to the thread's workspace, null anywhere else. */
export function workspacePreviewPath(
  path: string,
  workspaceRoot: string | undefined,
): string | null {
  const relative = workspaceRelativeFilePath(path, workspaceRoot);
  return relative === null || relative === "." ? null : relative;
}

export function outputFileDisplay(
  path: string,
  workspaceRoot: string | undefined,
): { readonly name: string; readonly directory: string } {
  const name = fileBasename(path);
  const shown = workspacePreviewPath(path, workspaceRoot) ?? path;
  const separator = Math.max(shown.lastIndexOf("/"), shown.lastIndexOf("\\"));
  return { name, directory: separator > 0 ? shown.slice(0, separator) : "" };
}

/**
 * `path` is what follows the host. `pathTail` is how many trailing characters stay whole when it
 * is cut to fit: the last path segment with its separator and any query, as for a folder.
 */
export function outputLinkDisplay(url: string): {
  readonly host: string;
  readonly path: string;
  readonly pathTail: number | undefined;
} {
  try {
    const parsed = new URL(url);
    const pathname = parsed.pathname === "/" ? "" : parsed.pathname;
    const path = `${pathname}${parsed.search}${parsed.hash}`;
    const lastSeparator = pathname.replace(/\/+$/, "").lastIndexOf("/");
    return {
      host: parsed.host,
      path,
      pathTail: lastSeparator > 0 ? path.length - lastSeparator : undefined,
    };
  } catch {
    return { host: url, path: "", pathTail: undefined };
  }
}
