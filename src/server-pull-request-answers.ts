import { autoSettleActivityAt, isPastInactivityLimit, type AutoSettleThread } from "./auto-settle";

// GitHub PR Status rereads a workspace for every server request, so asking
// about all of them on each five-minute pass costs git and gh processes for
// answers that cannot move a thread. Both limits end a minute before a
// scheduled pass, so timer jitter does not add another one.
const REUSE_MS = {
  // A PR can be opened outside bb, and these reads also refresh its row badge.
  absent: 14 * 60_000,
  // No Git remote, machine offline or `gh` failing.
  unknown: 29 * 60_000,
};

interface Answer {
  activityAt: number;
  checkedAt: number;
  outcome: keyof typeof REUSE_MS;
}

type LookupThread = AutoSettleThread & { environmentId: string | null; id: string };

/** Remembers which workspaces have a recent answer that keeps their threads in place. */
export function createPullRequestAnswers() {
  let answers = new Map<string, Answer>();
  let asked = new Map<string, Pick<Answer, "activityAt" | "checkedAt">>();

  return {
    clear: () => answers.clear(),

    /** The workspaces to look up for these threads; the rest can only be kept. */
    environmentsToAsk(
      threads: readonly LookupThread[],
      { afterDays, now, rechecks }: { afterDays: number | null; now: number; rechecks: (threadId: string) => boolean },
    ): string[] {
      const byEnvironment = new Map<string, LookupThread[]>();
      for (const thread of threads) {
        if (thread.environmentId === null) continue;
        const group = byEnvironment.get(thread.environmentId);
        if (group) group.push(thread);
        else byEnvironment.set(thread.environmentId, [thread]);
      }
      const reused = new Map<string, Answer>();
      asked = new Map();
      for (const [environmentId, group] of byEnvironment) {
        const activityAt = Math.max(...group.map(autoSettleActivityAt));
        const answer = answers.get(environmentId);
        if (
          answer !== undefined &&
          answer.activityAt === activityAt &&
          now - answer.checkedAt < REUSE_MS[answer.outcome] &&
          !group.some(
            (thread) =>
              rechecks(thread.id) ||
              // "No PR" lets the inactivity rule settle this one, so it needs a fresh answer.
              (answer.outcome === "absent" && isPastInactivityLimit(thread, afterDays, now)),
          )
        ) {
          reused.set(environmentId, answer);
        } else {
          asked.set(environmentId, { activityAt, checkedAt: now });
        }
      }
      // Workspaces no thread needs any more are dropped here.
      answers = reused;
      return [...asked.keys()];
    },

    /** Only for an answer PR Status gave; a failed call must be retried on the next pass. */
    remember(environmentId: string, outcome: Answer["outcome"]) {
      const lookup = asked.get(environmentId);
      if (lookup) answers.set(environmentId, { ...lookup, outcome });
    },
  };
}
