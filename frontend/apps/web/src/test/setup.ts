import "@testing-library/jest-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
  }),
});

/**
 * B-252: jsdom has no top layer (no `dialog.showModal()`, no popover API), so `:modal`
 * and `:popover-open` can never match here. floating-ui (behind every Radix popper:
 * dropdown menus, popovers, selects, tooltips) asks each ancestor exactly those two on
 * every position update (`isTopLayer`), and jsdom's selector engine (nwsapi 2.2.27)
 * answers `:modal` by re-entering its own `matches` — about 300 ms of CPU per call,
 * which put the PAD-462 dropdown tests at 15–45 s under machine load. Answer the two
 * directly; every other selector goes to jsdom unchanged.
 */
const TOP_LAYER_PSEUDO_CLASSES = new Set([":modal", ":popover-open"]);
const jsdomMatches = Element.prototype.matches;
// defineProperty, not assignment: since TypeScript 6 the DOM lib types `matches` as type-predicate
// overloads, which a plain function cannot be assigned to without a cast.
Object.defineProperty(Element.prototype, "matches", {
  configurable: true,
  writable: true,
  value: function matches(this: Element, selector: string): boolean {
    return TOP_LAYER_PSEUDO_CLASSES.has(selector) ? false : jsdomMatches.call(this, selector);
  },
});

/**
 * PAD-637: Radix's checkbox measures itself, and jsdom has no ResizeObserver. Sign-up's test stubbed it
 * locally; the Terms box is now on four more forms, so every test gets an inert one (a test that needs
 * its own may still replace it).
 */
if (typeof window.ResizeObserver === "undefined") {
  class InertResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (window as unknown as { ResizeObserver: typeof InertResizeObserver }).ResizeObserver = InertResizeObserver;
}
