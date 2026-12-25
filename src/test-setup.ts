import { beforeAll, beforeEach } from "vitest";

class TestResizeObserver implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

globalThis.ResizeObserver = TestResizeObserver;

// Node tests do not need Testing Library's React/DOM dependency graph.
if (typeof window !== "undefined") {
  beforeAll(async () => {
    const { configure } = await import("@testing-library/react");
    // Loaded runners need headroom; successful queries still resolve immediately.
    configure({ asyncUtilTimeout: 5_000 });
  });

  // jsdom only guesses at :focus-visible. In a browser, focus moved by script
  // shows unless the last press was a pointer.
  let pointerPressed = false;
  window.addEventListener("pointerdown", () => (pointerPressed = true), true);
  window.addEventListener("keydown", () => (pointerPressed = false), true);
  beforeEach(() => {
    pointerPressed = false;
  });
  const matches = Element.prototype.matches;
  Element.prototype.matches = function (this: Element, selector: string) {
    if (selector === ":focus-visible") return this === document.activeElement && !pointerPressed;
    return matches.call(this, selector);
  } as typeof matches;
}
