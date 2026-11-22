import { useRpc, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { useThreadActions } from "./bb-sdk";
import type { bbSidebarRpcContract } from "./contract";
import { Icon } from "./components/Icon";
import { Tooltip } from "./components/Tooltip";
import { threadDisplayTitle } from "./inbox";
import { toast } from "./lib/toast";
import { cn } from "./lib/utils";

interface PinToggleButtonProps {
  thread: PluginSidebarThread;
  allowPin: boolean;
  hoverOnly: boolean;
}

/** Unpin on pinned rows; with `allowPin`, Pin on unpinned root rows too. */
export function PinToggleButton({ thread, allowPin, hoverOnly }: PinToggleButtonProps) {
  const [unpin] = useThreadActions(thread, { keys: ["bb--core/pin"] });
  const rpc = useRpc<typeof bbSidebarRpcContract>();
  const pinned = thread.isPinned;
  if (!pinned && !(allowPin && thread.parentThreadId == null)) return null;
  const verb = pinned ? "Unpin" : "Pin";
  return (
    <Tooltip label={`${verb} thread`}>
      <button
        type="button"
        aria-label={`${verb} ${threadDisplayTitle(thread)}`}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (pinned) {
            void unpin?.action.run();
            return;
          }
          void rpc.call("pin", { threadId: thread.id }).catch((error: unknown) => {
            toast.error("Could not pin thread", {
              description: error instanceof Error ? error.message : undefined,
            });
          });
        }}
        className={cn(
          "shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground",
          "pointer-events-auto",
          hoverOnly &&
            "opacity-0 transition-opacity duration-150 ease-out focus-visible:opacity-100 group-hover/card:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100",
        )}
      >
        <Icon name={pinned ? "PinOff" : "Pin"} className="size-3.5" />
      </button>
    </Tooltip>
  );
}
