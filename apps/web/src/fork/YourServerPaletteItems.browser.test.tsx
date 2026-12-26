import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../test/render";

import { setDeviceInviteOpen, useDeviceInviteOpen } from "./deviceKeysStore";
import { useYourServerPaletteItems } from "./YourServerPaletteItems";

function Probe({ canManage = true }: { canManage?: boolean }) {
  const items = useYourServerPaletteItems(canManage);
  const pending = useDeviceInviteOpen();
  return (
    <div>
      <p>{pending ? "pending" : "idle"}</p>
      {items.map((item) => (
        <button key={item.value} type="button" onClick={() => void item.run()}>
          {item.title}
        </button>
      ))}
    </div>
  );
}

describe("the Invite a device palette action", () => {
  it("is offered in the desktop app, opens the Devices section and asks for an invite", async () => {
    using _bridge = stubGlobal("desktopBridge", {});
    await using screen = await render(<Probe />);
    await expect.element(page.getByText("idle")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Invite a device" }));
    await vi.waitFor(() =>
      expect(screen.router?.state.location.href).toBe("/settings/access#your-server"),
    );
    try {
      await expect.element(page.getByText("pending")).toBeVisible();
    } finally {
      setDeviceInviteOpen(false);
    }
  });

  it("is hidden when the desktop cannot manage its local server", async () => {
    using _bridge = stubGlobal("desktopBridge", {});
    await using screen = await render(<Probe canManage={false} />);
    expect(screen.container.querySelectorAll("button")).toHaveLength(0);
  });

  it("is not offered in a browser", async () => {
    await using screen = await render(<Probe />);
    expect(screen.container.querySelectorAll("button")).toHaveLength(0);
  });
});
