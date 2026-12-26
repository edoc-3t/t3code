// fork: the "Invite a device" palette action. Desktop only: it opens the Devices section
// of Settings, where the invite dialog or, if this computer has not joined, the join dialog opens.
import { msg, useMessages } from "gt-react";
import { useNavigate } from "@tanstack/react-router";
import { UserPlusIcon } from "lucide-react";

import { setDeviceInviteOpen } from "./deviceKeysStore";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../components/CommandPalette.logic";

export function useYourServerPaletteItems(
  canManageLocalServer: boolean,
): CommandPaletteActionItem[] {
  const t = useMessages();
  const navigate = useNavigate();
  if (!canManageLocalServer || typeof window === "undefined" || window.desktopBridge === undefined)
    return [];
  return [
    {
      kind: "action",
      value: "action:devices:invite",
      title: t(msg("Invite a device")),
      searchTerms: ["invite", "device", "phone", "computer", "server", "pair", "join"],
      icon: <UserPlusIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/settings/access", hash: "your-server" });
        setDeviceInviteOpen(true);
      },
    },
  ];
}
