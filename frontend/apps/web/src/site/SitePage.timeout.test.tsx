import { Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "pt", changeLanguage: () => undefined } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
vi.mock("@/lib/hubspot", () => ({
  demoFormId: () => null,
  hasMarketingSubscription: () => false,
  loadTrackingScript: () => undefined,
}));

// The coaches page's chunk stalls until the test lets it land.
const gate = vi.hoisted(() => {
  let open: () => void = () => undefined;
  const state = { landed: new Promise<void>((resolve) => (open = resolve)), open: () => open() };
  return state;
});
vi.mock("@/site/pages/CoachesPage", async (original) => {
  await gate.landed;
  return original();
});

/** Rule 22's cap on the wait for the audience page. */
const WAIT_MS = 2000;

const flush = () => act(async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
});

/** auth.landing-page rule 22 (PAD-955 review): a stalled audience chunk holds the site back at most 2 s. */
describe("SitePage when the audience chunk stalls", () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, "", "/");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("[AUTH-LANDING-PAGE-36] renders the frame and the consent banner after the wait cap when the audience chunk stalls, then the page when it lands", async () => {
    vi.resetModules();
    await import("@/site/SitePage"); // the site's own chunk is in; only the audience page is late
    const lazyPages = await import("@/routes/lazyPages");
    const { SitePage } = lazyPages;

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <Suspense fallback={<div data-testid="route-fallback" />}>
            <SitePage />
          </Suspense>
        </MemoryRouter>,
      );
    });
    await flush();
    // Before the cap: still waiting for the audience page, nothing of the site on screen.
    await act(() => vi.advanceTimersByTimeAsync(WAIT_MS - 1));
    await flush();
    expect(screen.queryByTestId("cookie-banner")).toBeNull();
    expect(screen.getByTestId("route-fallback")).toBeInTheDocument();

    // At the cap: the frame and its consent banner, with the placeholder where the page goes.
    await act(() => vi.advanceTimersByTimeAsync(1));
    vi.useRealTimers();
    expect(await screen.findByTestId("cookie-banner", {}, { timeout: 40_000 })).toBeInTheDocument();
    expect(screen.getByTestId("site-audience")).toBeInTheDocument();
    expect(screen.getByTestId("site-page-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("site-page-coaches")).toBeNull();

    // The chunk lands: the page replaces the placeholder.
    gate.open();
    expect(await screen.findByTestId("site-page-coaches", {}, { timeout: 40_000 })).toBeInTheDocument();
    expect(screen.queryByTestId("site-page-loading")).toBeNull();
    expect(screen.getByTestId("cookie-banner")).toBeInTheDocument();
    expect((lazyPages as { SITE_AUDIENCE_WAIT_MS?: number }).SITE_AUDIENCE_WAIT_MS).toBe(WAIT_MS);
  }, 60_000);
});
