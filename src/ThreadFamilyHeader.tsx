import { useMemo, useState } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { useProviders, useSidebarThreads, type ThreadFamilyHeaderProps } from "./bb-sdk";
import { ChildThreadDisplayContext, useChildThreadDisplay, useChildThreadDisplayValue } from "./ChildThreadDisplay";
import { ChildThreadDots, ChildThreadList, childThreadsByParent } from "./ChildThreadList";
import { Disc } from "./Disc";
import { ProviderGlyph } from "./ProviderGlyph";
import { Icon } from "./components/Icon";
import { Popover, PopoverContent, PopoverTrigger } from "./components/Popover";
import { Tooltip } from "./components/Tooltip";
import { threadDisplayTitle } from "./inbox";
import { cn } from "./lib/utils";
import { useQuantizedNow } from "./useQuantizedNow";
import { useSidebarSettings } from "./useSidebarSettings";
import { useThreadsWithSideChats } from "./useSideChats";

const chipClass =
  "flex h-7 min-w-0 items-center gap-1.5 rounded-full border border-border px-2 text-2xs text-muted-foreground hover:bg-accent hover:text-foreground";

export function ThreadFamilyHeader({ threadId, isCompactViewport }: ThreadFamilyHeaderProps) {
  const snapshot = useSidebarThreads();
  const settings = useSidebarSettings();
  const threads = useThreadsWithSideChats(snapshot.threads, settings);
  const { providers } = useProviders();
  const providerById = useMemo(() => new Map(providers.map((provider) => [provider.id, provider])), [providers]);
  const display = useChildThreadDisplayValue(settings, providerById);
  const childrenByParent = useMemo(() => childThreadsByParent(threads, display.sort), [threads, display.sort]);
  const projectNameById = useMemo(
    () => new Map(snapshot.projects.map((project) => [project.id, project.name])),
    [snapshot.projects],
  );
  const thread = threads.find((candidate) => candidate.id === threadId);
  const parent = thread?.parentThreadId
    ? threads.find((candidate) => candidate.id === thread.parentThreadId && !candidate.isArchived)
    : undefined;
  const children = childrenByParent.get(threadId);
  if (!parent && !children?.length) return null;

  // The legacy action slot supplies the compact flag. The newer row slot
  // uses the viewport breakpoints when the host does not supply it.
  const labelClass = cn("truncate", isCompactViewport === undefined && "hidden sm:inline");
  return (
    <ChildThreadDisplayContext.Provider value={display}>
      <div className="flex min-w-0 items-center gap-1.5">
        {parent ? <ParentChip parent={parent} showLabel={!isCompactViewport} labelClass={labelClass} /> : null}
        {children?.length ? (
          <ChildrenChip
            key={threadId}
            children={children}
            childrenByParent={childrenByParent}
            projectNameById={projectNameById}
            projectId={thread?.projectId}
            showLabel={!isCompactViewport}
            labelClass={labelClass}
          />
        ) : null}
      </div>
    </ChildThreadDisplayContext.Provider>
  );
}

function ParentChip({
  parent,
  showLabel,
  labelClass,
}: {
  parent: PluginSidebarThread;
  showLabel: boolean;
  labelClass: string;
}) {
  const title = threadDisplayTitle(parent);
  const { iconStyle, providerById } = useChildThreadDisplay();
  const provider = providerById.get(parent.providerId);
  return (
    <Tooltip label={`Back to parent: ${title}`} side="bottom">
      <a href={parent.href} aria-label={`Back to parent: ${title}`} className={cn(chipClass, "max-w-48")}>
        <Icon name="ChevronLeft" className="size-3 shrink-0" aria-hidden />
        {iconStyle === "provider" && provider ? (
          <ProviderGlyph providerId={parent.providerId} provider={provider} />
        ) : (
          <Disc thread={parent} />
        )}
        {showLabel ? <span className={labelClass}>{title}</span> : null}
      </a>
    </Tooltip>
  );
}

function ChildrenChip({
  children,
  childrenByParent,
  projectNameById,
  projectId,
  showLabel,
  labelClass,
}: {
  children: readonly PluginSidebarThread[];
  childrenByParent: ReadonlyMap<string, readonly PluginSidebarThread[]>;
  projectNameById: ReadonlyMap<string, string>;
  projectId?: string;
  showLabel: boolean;
  labelClass: string;
}) {
  const [open, setOpen] = useState(false);
  const now = useQuantizedNow();
  const needsYou = children.some((thread) => thread.hasPendingInteraction || thread.indicator === "waiting-for-input");
  const count = `${children.length} ${children.length === 1 ? "child" : "children"}`;
  const label = `${children.length} child thread${children.length === 1 ? "" : "s"}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip label={label} side="bottom">
        <PopoverTrigger asChild>
          <button type="button" aria-label={label} className={cn(chipClass, open && "bg-accent text-foreground")}>
            <ChildThreadDots threads={children} />
            {showLabel ? <span className={labelClass}>{needsYou ? "Needs you" : count}</span> : null}
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent
        role="region"
        aria-label="Child threads"
        align="end"
        sideOffset={6}
        collisionPadding={8}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          // Escape cancels an inline rename without closing its child list.
          if (event.target instanceof HTMLInputElement) event.preventDefault();
        }}
        className="flex max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-xl border-border p-0 shadow-lg"
      >
        <div className="flex shrink-0 items-center gap-2 px-3 pb-1 pt-2.5">
          <span className="text-xs font-semibold">Children</span>
          <span className="ml-auto text-2xs text-muted-foreground">{children.length}</span>
        </div>
        <div className="min-h-0 overflow-y-auto">
          <ChildThreadList
            threads={children}
            childrenByParent={childrenByParent}
            projectNameById={projectNameById}
            parentProjectId={projectId}
            now={now}
            surface="header"
            onThreadOpen={() => setOpen(false)}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
