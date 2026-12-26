import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { environmentThreadDetails } from "~/state/threads";
import { FileLinkOpenerContext } from "../files/fileLinkOpener";
import { ReplyOutputs, ThreadOutputsButton } from "./ThreadOutputs";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const runId = RunId.make("run");
const files = Array.from({ length: 7 }, (_, index) => ({
  path: `/work/src/file-${index}.ts`,
  source: "changed" as const,
  line: 3,
  runId,
}));
const links = [{ url: "https://example.test/page", runId }];

it("folds long replies and opens an output at its workspace path and line", async () => {
  using _reply = vi
    .spyOn(environmentThreadDetails, "runOutputsAtom")
    .mockReturnValue(Atom.make({ files, links }));
  const open = vi.fn();
  await using screen = await render(
    <FileLinkOpenerContext value={open}>
      <ReplyOutputs threadRef={threadRef} workspaceRoot="/work" runId={runId} />
    </FileLinkOpenerContext>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Show 2 more" }));
  await expect.element(screen.getByText("example.test")).toBeVisible();
  await userEvent.click(screen.getByText("file-6.ts"));
  expect(open).toHaveBeenCalledWith(threadRef, "src/file-6.ts", 3);
  await userEvent.click(screen.getByRole("button", { name: "Show less" }));
  expect(screen.container.textContent).not.toContain("file-6.ts");
});

it("shows conversation files and links in separate sections", async () => {
  using _thread = vi.spyOn(environmentThreadDetails, "outputsAtom").mockReturnValue(
    Atom.make({
      files,
      links,
      filesTotal: files.length,
      linksTotal: links.length,
      byRunId: new Map([[runId, { files, links }]]),
    }),
  );
  await using screen = await render(
    <ThreadOutputsButton threadRef={threadRef} workspaceRoot="/work" />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Outputs" }));
  await expect.element(page.getByText("file-0.ts")).toBeVisible();
  await expect.element(page.getByText("example.test")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Show 1 more" })).toBeVisible();
});
