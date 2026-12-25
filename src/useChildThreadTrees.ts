import { useMemo, useRef } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { childThreadsByParent } from "./ChildThreadList";
import { reuseLists } from "./reuse";
import type { ChildThreadSort } from "./sidebar-settings";
import { useReused } from "./useReused";

export type ChildrenByParent = ReadonlyMap<string, readonly PluginSidebarThread[]>;

export interface ChildThreadTrees {
  /** Every listed thread's children. New whenever any child changes. */
  childrenByParentId: ChildrenByParent;
  /**
   * The part of `childrenByParentId` under one thread, at every depth. It
   * keeps its identity until something in that tree changes, so a row that
   * takes it redraws for its own descendants and for no one else's.
   */
  childTreeFor: (threadId: string) => ChildrenByParent;
}

export function useChildThreadTrees(threads: readonly PluginSidebarThread[], sort: ChildThreadSort): ChildThreadTrees {
  const latest = useMemo(() => childThreadsByParent(threads, sort), [threads, sort]);
  const childrenByParentId = useReused(latest, reuseLists);
  const latestTrees = useRef<ReadonlyMap<string, ChildrenByParent>>(new Map());
  return useMemo(() => {
    const previousTrees = latestTrees.current;
    // Only trees a row asks for are kept, so a removed thread leaves nothing behind.
    const trees = new Map<string, ChildrenByParent>();
    latestTrees.current = trees;
    const childTreeFor = (threadId: string) => {
      const known = trees.get(threadId);
      if (known) return known;
      const tree = reuseLists(previousTrees.get(threadId) ?? NO_CHILDREN, childTree(threadId, childrenByParentId));
      trees.set(threadId, tree);
      return tree;
    };
    return { childrenByParentId, childTreeFor };
  }, [childrenByParentId]);
}

const NO_CHILDREN: ChildrenByParent = new Map();

function childTree(rootId: string, childrenByParent: ChildrenByParent): ChildrenByParent {
  const tree = new Map<string, readonly PluginSidebarThread[]>();
  const visit = (threadId: string) => {
    const children = childrenByParent.get(threadId);
    // A parent cycle comes back to a thread already in the tree.
    if (!children || tree.has(threadId)) return;
    tree.set(threadId, children);
    for (const child of children) visit(child.id);
  };
  visit(rootId);
  return tree;
}
