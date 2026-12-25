import { describe, expect, it } from "vitest";
import { reuseList, reuseLists, reuseRecords } from "./reuse";

const a = { id: "a", name: "A" };
const b = { id: "b", name: "B" };

describe("reusing the previous value", () => {
  it("keeps a list only while its items and their order are the same", () => {
    const previous = [a, b];
    expect(reuseList(previous, [a, b])).toBe(previous);
    for (const next of [[b, a], [a], [a, b, a], [a, { ...b }]]) expect(reuseList(previous, next)).toBe(next);
  });

  it("keeps records only while every field is the same, new and dropped fields included", () => {
    const previous: object[] = [a, b];
    expect(reuseRecords(previous, [{ ...a }, { ...b }])).toBe(previous);
    for (const changed of [
      { ...b, name: "C" },
      { ...b, extra: undefined },
      { id: "b" },
      { id: "b", other: undefined },
    ]) {
      const next = [a, changed];
      expect(reuseRecords(previous, next)).toBe(next);
    }
  });

  it("keeps each unchanged list of a map, and the map when none changed", () => {
    const previous = new Map([
      ["x", [a]],
      ["y", [b]],
    ]);
    const same = () =>
      new Map([
        ["x", [a]],
        ["y", [b]],
      ]);
    expect(reuseLists(previous, same())).toBe(previous);
    const next = reuseLists(previous, same().set("y", [b, a]));
    expect(next.get("x")).toBe(previous.get("x"));
    expect(next.get("y")).toEqual([b, a]);
    expect([...reuseLists(previous, new Map([["x", [a]]])).keys()]).toEqual(["x"]);
    // As many keys as before, but another one.
    expect([
      ...reuseLists(
        previous,
        new Map([
          ["x", [a]],
          ["z", [b]],
        ]),
      ).keys(),
    ]).toEqual(["x", "z"]);
  });
});
