import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

const INITIAL_CARD_LIMIT = 60;
const MORE_CARD_COUNT = 40;

export function ThreadCardWindow({
  threads,
  activeListThreadId,
  draggingId,
  children,
}: {
  threads: readonly PluginSidebarThread[];
  activeListThreadId: string | null;
  draggingId: string | null;
  children: (includes: (thread: PluginSidebarThread) => boolean) => ReactNode;
}) {
  const [limit, setLimit] = useState(INITIAL_CARD_LIMIT);
  const showMore = useCallback(() => setLimit(limit + MORE_CARD_COUNT), [limit]);
  if (threads.length <= limit) return children(() => true);

  const prefix = new Set(threads.slice(0, limit).map((thread) => thread.id));
  const includes = (thread: PluginSidebarThread) =>
    prefix.has(thread.id) || thread.id === activeListThreadId || thread.id === draggingId;
  return (
    <>
      {children(includes)}
      {threads.some((thread) => !includes(thread)) ? <ShowMoreThreadCards showMore={showMore} /> : null}
    </>
  );
}

/** The button also serves as the scroll sentinel. */
function ShowMoreThreadCards({ showMore }: { showMore: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const button = ref.current;
    const root = button?.closest("[data-list-motion-scroller]");
    if (!button || !root || typeof IntersectionObserver === "undefined") return;
    let observing = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (observing && entries.some((entry) => entry.isIntersecting)) {
          observing = false;
          observer.disconnect();
          showMore();
        }
      },
      { root },
    );
    observer.observe(button);
    return () => {
      observing = false;
      observer.disconnect();
    };
  }, [showMore]);

  return (
    <button
      ref={ref}
      type="button"
      onClick={showMore}
      className="ml-2.5 mt-1 rounded px-1.5 py-1 text-2xs font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
    >
      Show more
    </button>
  );
}
