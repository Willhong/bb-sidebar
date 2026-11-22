// @vitest-environment jsdom
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SideChatRow } from "./contract";
import { renderSlot } from "./test-slot";
import { app, defaultSidebarSettings, loadInboxApp, thread } from "./test-inbox";

await loadInboxApp();

const parent = thread({ id: "alpha", title: "Parent plan" });
const child = thread({ id: "beta", title: "Follow-up", parentThreadId: parent.id, hasPendingInteraction: true });
const archived = thread({ id: "archived", title: "Archived child", parentThreadId: parent.id, isArchived: true });
const sideChat: SideChatRow = {
  id: "side",
  projectId: parent.projectId,
  sourceThreadId: parent.id,
  title: "Explain options",
  titleFallback: null,
  providerId: "codex",
  status: "idle",
  runtimeStatus: "idle",
  createdAt: 300,
  updatedAt: 300,
  latestAttentionAt: 300,
  lastReadAt: 300,
};

function header(threadId: string, isCompactViewport = false) {
  const slot = app.threadHeaderActions.find(({ id }) => id === "thread-family")!;
  return renderSlot(
    slot,
    { threadId, projectId: parent.projectId, isCompactViewport },
    {
      sidebarThreads: { status: "ready", threads: [parent, child, archived], projects: [] },
      rpc: {
        getSidebarSettings: () => defaultSidebarSettings,
        listSideChats: () => ({ sideChats: [sideChat] }),
      },
    },
  );
}

describe("thread header family controls", () => {
  it("lists children and Side Chats in the narrow-safe popup and closes it on navigation", async () => {
    const rendered = header(parent.id, true);
    const trigger = await screen.findByRole("button", { name: "2 child threads" });
    expect(trigger.textContent).not.toContain("Needs you");
    fireEvent.click(trigger);
    const popup = await screen.findByRole("region", { name: "Child threads" });
    expect(popup.classList).toContain("max-w-[calc(100vw-1rem)]");
    expect(within(popup).getByRole("link", { name: "Open child thread: Follow-up, Needs you" })).toBeDefined();
    expect(within(popup).queryByText("Archived child")).toBeNull();
    fireEvent.click(within(popup).getByRole("link", { name: "Open child thread: Side chat - Explain options" }), {
      button: 0,
    });
    expect(rendered.linkCalls).toEqual([{ href: "/projects/proj_1/threads/side", split: false }]);
    expect(screen.queryByRole("region", { name: "Child threads" })).toBeNull();
  });

  it("opens a child's parent through bb's link routing", () => {
    const rendered = header(child.id);
    const link = screen.getByRole("link", { name: "Back to parent: Parent plan" });
    expect(link.textContent).toContain("Parent plan");
    fireEvent.click(link, { button: 0, metaKey: true });
    expect(rendered.linkCalls).toEqual([{ href: parent.href, split: true }]);
  });
});
