/**
 * bb hands the sidebar new arrays on every thread update, even when only one
 * thread changed. These keep the previous object when the next one says the
 * same, so memoized rows see that nothing changed for them. A difference in
 * any item always wins: the next value is returned as it came.
 */

/** The previous list when both hold the same items in the same order. */
export function reuseList<T>(previous: readonly T[], next: readonly T[]): readonly T[] {
  return previous.length === next.length && next.every((item, index) => Object.is(item, previous[index]))
    ? previous
    : next;
}

/** The previous list when its records have equal fields, compared one level deep. */
export function reuseRecords<T extends object>(previous: readonly T[], next: readonly T[]): readonly T[] {
  return previous.length === next.length && next.every((record, index) => sameFields(previous[index]!, record))
    ? previous
    : next;
}

function sameFields<T extends object>(left: T, right: T): boolean {
  const keys = Object.keys(right) as (keyof T)[];
  return (
    keys.length === Object.keys(left).length && keys.every((key) => key in left && Object.is(left[key], right[key]))
  );
}

type ListsByKey<T> = ReadonlyMap<string, readonly T[]>;

/** Every list that did not change keeps its identity, and so does the map when none did. */
export function reuseLists<T>(previous: ListsByKey<T>, next: ListsByKey<T>): ListsByKey<T> {
  const result = new Map<string, readonly T[]>();
  let changed = previous.size !== next.size;
  for (const [key, list] of next) {
    const before = previous.get(key);
    const kept = before ? reuseList(before, list) : list;
    if (kept !== before) changed = true;
    result.set(key, kept);
  }
  return changed ? result : previous;
}
