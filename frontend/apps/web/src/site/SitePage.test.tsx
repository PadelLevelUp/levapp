import { Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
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

// Each audience page's chunk arrives late, as on a slow network: without this a cached module
// can win the race and hide a placeholder that a real visitor would see.
const late = <T,>(load: () => Promise<T>) => new Promise<T>((resolve) => setTimeout(() => resolve(load()), 150));
vi.mock("@/site/pages/CoachesPage", async (original) => late(original));
vi.mock("@/site/pages/PlayersPage", async (original) => late(original));
vi.mock("@/site/pages/OthersPage", async (original) => late(original));

const PLACEHOLDER = "site-page-loading";

/**
 * Records whether the audience page's loading placeholder was ever in the DOM, even for one
 * commit: a `findBy…` on the hero alone would pass while the frame painted first.
 */
function watchPlaceholder(root: HTMLElement) {
  const seen = { placeholder: false };
  const check = () => {
    if (root.querySelector(`[data-testid="${PLACEHOLDER}"]`)) seen.placeholder = true;
  };
  const observer = new MutationObserver(check);
  observer.observe(root, { childList: true, subtree: true });
  return { seen, stop: () => observer.disconnect(), check };
}

/** A fresh `lazyPages` per test: React.lazy keeps what it loaded for the module's lifetime. */
async function renderSite(url: string) {
  window.history.replaceState(null, "", url);
  vi.resetModules();
  const { SitePage } = await import("@/routes/lazyPages");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const watch = watchPlaceholder(host);
  await act(async () => {
    render(
      <MemoryRouter initialEntries={[url]}>
        <Suspense fallback={<div data-testid="route-fallback" />}>
          <SitePage />
        </Suspense>
      </MemoryRouter>,
      { container: host },
    );
  });
  return watch;
}

/** auth.landing-page rule 22 (PAD-955): the frame and the URL's audience page paint together. */
describe("SitePage first paint", () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("[AUTH-LANDING-PAGE-35] renders the URL's audience page in the first commit, never the loading placeholder", async () => {
    const watch = await renderSite("/");
    expect(await screen.findByTestId("site-page-coaches", {}, { timeout: 40_000 })).toBeInTheDocument();
    watch.check();
    watch.stop();
    expect(watch.seen.placeholder).toBe(false);
  }, 60_000);

  it("[AUTH-LANDING-PAGE-35] waits for the audience the URL names (?para=jogadores), not the default one", async () => {
    const watch = await renderSite("/?para=jogadores");
    expect(await screen.findByTestId("site-page-players", {}, { timeout: 40_000 })).toBeInTheDocument();
    watch.check();
    watch.stop();
    expect(watch.seen.placeholder).toBe(false);
    expect(screen.queryByTestId("site-page-coaches")).toBeNull();
  }, 60_000);

  it("[AUTH-LANDING-PAGE-35] keeps the current page on screen while another audience loads (rule 3)", async () => {
    await renderSite("/");
    await screen.findByTestId("site-page-coaches", {}, { timeout: 40_000 });
    const watch = watchPlaceholder(document.body);
    await act(async () => {
      fireEvent.click(screen.getByTestId("site-cta-switch"));
    });
    expect(await screen.findByTestId("site-page-players", {}, { timeout: 40_000 })).toBeInTheDocument();
    watch.check();
    watch.stop();
    expect(watch.seen.placeholder).toBe(false);
  }, 60_000);
});
