import {
  createContext,
  useContext,
  useMemo,
  type Context,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { useSidebarThreads } from "./bb-sdk";
import type { SidebarProvider } from "./ProviderGlyph";
import { DEFAULT_SIDEBAR_SETTINGS, type SidebarSettingsValues } from "./sidebar-settings";
import type { ConfiguredSnoozePreset } from "./lifecycle";
import type { LifecycleApi } from "./useLifecycle";
import type { ShelfExpansionState } from "./ThreadInboxView";
import { ListAnimationContext, type ListAnimationController } from "./useListMotion";
import { ProjectColorsProvider } from "./ProjectColors";
import { WorkingSinceContext } from "./useWorkingSince";
import type { WorkingSince } from "./working-since";
import { ChildThreadDisplayContext, type ChildThreadDisplay } from "./ChildThreadDisplay";
import { OpenPortsProvider, type PortScanScope } from "./OpenPorts";
import type { ActiveSortMode } from "./inbox-layout";
import type { useRenamingShelfLocks } from "./useRenamingShelfLocks";
import type { ChildThreadTrees } from "./useChildThreadTrees";

interface InboxContextInputs {
  providerById: ReadonlyMap<string, SidebarProvider>;
  projectNameById: ReadonlyMap<string, string>;
  projectIconRevision: number;
  projects: ReturnType<typeof useSidebarThreads>["projects"];
  sidebarSettings: SidebarSettingsValues | null;
  snoozePresets: readonly ConfiguredSnoozePreset[];
  lifecycle: LifecycleApi;
  activeThreadId: string | null;
  now: number;
  onNavigate: () => void;
  parkThread: (thread: PluginSidebarThread) => void;
  settleThread: (thread: PluginSidebarThread) => Promise<void>;
  startSettleSweep: (thread: PluginSidebarThread) => void;
  settlingThreadIds: ReadonlySet<string>;
  snoozeThread: (thread: PluginSidebarThread, until: number) => void;
  toggleChildExpansion: (threadId: string) => void;
  setRenamingShelfLocks: ReturnType<typeof useRenamingShelfLocks>[1];
  setScope: Dispatch<SetStateAction<string[]>>;
  setExpandedShelves: Dispatch<SetStateAction<ShelfExpansionState>>;
  setActiveSortMode: Dispatch<SetStateAction<ActiveSortMode>>;
  setSettledLimit: Dispatch<SetStateAction<number>>;
  toggleProjectCollapse: (projectId: string) => void;
}

/** Shared inbox values have separate identities for data, handlers, and activity. */
export function useInboxContextValues({
  providerById,
  projectNameById,
  projectIconRevision,
  projects,
  sidebarSettings,
  snoozePresets,
  lifecycle,
  activeThreadId,
  now,
  onNavigate,
  parkThread,
  settleThread,
  startSettleSweep,
  settlingThreadIds,
  snoozeThread,
  toggleChildExpansion,
  setRenamingShelfLocks,
  setScope,
  setExpandedShelves,
  setActiveSortMode,
  setSettledLimit,
  toggleProjectCollapse,
}: InboxContextInputs) {
  const environment = useMemo(
    () => ({
      providerById,
      projectNameById,
      projectIconRevision,
      projects,
      sidebarSettings,
      snoozePresets,
      lifecycle,
    }),
    [providerById, projectNameById, projectIconRevision, projects, sidebarSettings, snoozePresets, lifecycle],
  );
  const actions = useMemo(
    () => ({
      onNavigate,
      parkThread,
      settleThread,
      startSettleSweep,
      snoozeThread,
      toggleChildExpansion,
      setRenamingShelfLocks,
      setScope,
      setExpandedShelves,
      setActiveSortMode,
      setSettledLimit,
      toggleProjectCollapse,
      acknowledgeWake: (threadId: string) => void lifecycle.acknowledgeWake(threadId),
    }),
    [
      onNavigate,
      parkThread,
      settleThread,
      startSettleSweep,
      snoozeThread,
      toggleChildExpansion,
      setRenamingShelfLocks,
      setScope,
      setExpandedShelves,
      setActiveSortMode,
      setSettledLimit,
      toggleProjectCollapse,
      lifecycle,
    ],
  );
  const activity = useMemo(
    () => ({ activeThreadId, now, settlingThreadIds }),
    [activeThreadId, now, settlingThreadIds],
  );
  return { environment, actions, activity };
}

type InboxValues = ReturnType<typeof useInboxContextValues>;
const InboxEnvironmentContext = createContext<InboxValues["environment"] | null>(null);
// Apart from the environment, which every row reads: this changes with any child thread.
const InboxChildTreesContext = createContext<ChildThreadTrees | null>(null);
const InboxActionsContext = createContext<InboxValues["actions"] | null>(null);
const InboxActivityContext = createContext<InboxValues["activity"] | null>(null);

export function InboxProvider({
  value,
  childTrees,
  listAnimationController,
  workingSince,
  childDisplay,
  portScope,
  children,
}: {
  value: InboxValues;
  childTrees: ChildThreadTrees;
  listAnimationController: ListAnimationController;
  workingSince: WorkingSince;
  childDisplay: ChildThreadDisplay;
  portScope: PortScanScope;
  children: ReactNode;
}) {
  const { sidebarSettings, projects } = value.environment;
  const projectIds = useMemo(() => projects.map((project) => project.id), [projects]);
  return (
    <ListAnimationContext.Provider value={listAnimationController}>
      <ProjectColorsProvider
        enabled={sidebarSettings?.projectColorsEnabled ?? DEFAULT_SIDEBAR_SETTINGS.projectColorsEnabled}
        display={sidebarSettings?.projectColorDisplay ?? DEFAULT_SIDEBAR_SETTINGS.projectColorDisplay}
        projectIds={projectIds}
      >
        <WorkingSinceContext.Provider value={workingSince}>
          <ChildThreadDisplayContext.Provider value={childDisplay}>
            <OpenPortsProvider scope={portScope}>
              <InboxEnvironmentContext.Provider value={value.environment}>
                <InboxChildTreesContext.Provider value={childTrees}>
                  <InboxActionsContext.Provider value={value.actions}>
                    <InboxActivityContext.Provider value={value.activity}>{children}</InboxActivityContext.Provider>
                  </InboxActionsContext.Provider>
                </InboxChildTreesContext.Provider>
              </InboxEnvironmentContext.Provider>
            </OpenPortsProvider>
          </ChildThreadDisplayContext.Provider>
        </WorkingSinceContext.Provider>
      </ProjectColorsProvider>
    </ListAnimationContext.Provider>
  );
}

function requireInboxContext<T>(value: T | null): T {
  if (value === null) throw new Error("Inbox consumers must be inside InboxProvider");
  return value;
}

function useRequiredContext<T>(context: Context<T | null>): T {
  return requireInboxContext(useContext(context));
}

export function useInboxEnvironment() {
  return useRequiredContext(InboxEnvironmentContext);
}

/** It changes with any child thread, so a row takes its own tree as a prop instead. */
export function useInboxChildTrees() {
  return useRequiredContext(InboxChildTreesContext);
}

/** The inbox's children by parent, side chats included; null outside the inbox. */
export function useInboxChildrenByParent() {
  return useContext(InboxChildTreesContext)?.childrenByParentId ?? null;
}

/** The projects of bb's thread list; null outside the inbox. */
export function useInboxProjects() {
  return useContext(InboxEnvironmentContext)?.projects ?? null;
}

export function useInboxActions() {
  return useRequiredContext(InboxActionsContext);
}

export function useInboxActivity() {
  return useRequiredContext(InboxActivityContext);
}

type ExplicitChildListInputs = {
  projectNameById: ReadonlyMap<string, string>;
  /** Runs on a click that bb's link routing opens; it does not navigate. */
  onThreadOpen: () => void;
};

export type InboxChildListInputs = {
  now?: number;
  activeThreadId?: string | null;
} & Partial<ExplicitChildListInputs>;

/** Inputs a list leaves out come from the inbox; a standalone list passes them all. */
export function useInboxChildList<T extends InboxChildListInputs>(props: T) {
  const environment = useContext(InboxEnvironmentContext);
  const actions = useContext(InboxActionsContext);
  const activity = useContext(InboxActivityContext);
  const projectNameById = props.projectNameById ?? requireInboxContext(environment).projectNameById;
  const onThreadOpen = props.onThreadOpen ?? requireInboxContext(actions).onNavigate;
  return {
    ...props,
    projectNameById,
    onThreadOpen,
    now: props.now ?? activity?.now,
    activeThreadId: props.activeThreadId !== undefined ? props.activeThreadId : activity?.activeThreadId,
  };
}
