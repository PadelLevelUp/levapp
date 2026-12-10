/**
 * The public site at `/` (PAD-656): the site chrome around the page of the chosen audience.
 * Each audience page is its own lazy chunk, loaded from `routes/lazyPages` like every page (a
 * visitor on "Outros" never downloads the coaches page's calendar, demo and board); the build
 * preloads the URL's audience with the site chunks (vite.config.ts `sitePreload`), so the split
 * costs no extra round trip. The URL's audience is loaded with this chunk (rule 22, PAD-955).
 */
import { startTransition, Suspense } from "react";

import {
  loadedSiteAudiencePage,
  SiteCoachesPage as LazyCoachesPage,
  SiteOthersPage as LazyOthersPage,
  SitePlayersPage as LazyPlayersPage,
} from "@/routes/lazyPages";

import { type Audience, useAudience } from "./audience";
import { SiteFrame } from "./SiteFrame";

export default function SitePage() {
  const [audience, writeAudience] = useAudience();
  // auth.landing-page rule 22 (PAD-955): the audience the visit opened on was loaded with this
  // chunk, so it renders in the frame's first commit; the others stay lazy. Each audience keeps
  // one component for the whole visit (the loaded one is set before the first render).
  const CoachesPage = loadedSiteAudiencePage("coaches") ?? LazyCoachesPage;
  const PlayersPage = loadedSiteAudiencePage("players") ?? LazyPlayersPage;
  const OthersPage = loadedSiteAudiencePage("others") ?? LazyOthersPage;
  // A transition keeps the current page on screen until the next audience's chunk is in: the
  // placeholder never replaces it, so the page never shrinks under the scroll position (rule 3).
  const setAudience = (next: Audience) => startTransition(() => writeAudience(next));
  return (
    <SiteFrame audience={audience} onAudienceChange={setAudience}>
      {(openDemo) => (
        // An empty, page-tall placeholder while an audience page loads (no spinner, no shift).
        <Suspense fallback={<div className="min-h-screen" data-testid="site-page-loading" />}>
          {audience === "coaches" && <CoachesPage onDemo={openDemo} onSwitch={setAudience} />}
          {audience === "players" && <PlayersPage onDemo={openDemo} onSwitch={setAudience} />}
          {audience === "others" && <OthersPage onSwitch={setAudience} />}
        </Suspense>
      )}
    </SiteFrame>
  );
}
