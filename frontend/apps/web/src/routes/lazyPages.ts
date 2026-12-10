import { lazyWithReload } from "@/lib/lazyWithReload";
import { audienceFromParams, type Audience } from "@/site/audience";

/**
 * client.route-loading rules 1 and 3 (PAD-585): the only place the app imports a page.
 *
 * Each page is its own chunk. `App.tsx` and `HomeRoute.tsx` render these components and import
 * no page module directly (pinned by `src/test/route-splitting.test.ts`). The loaders are shared
 * between `React.lazy` and `prefetchAppPages`, so a prefetched chunk is the same chunk the route
 * renders.
 */
const loaders = {
  AbsencesPage: () => import("@/pages/AbsencesPage"),
  AttendancePage: () => import("@/pages/AttendancePage"),
  AuthPage: () => import("@/pages/AuthPage"),
  AvailabilityPage: () => import("@/pages/AvailabilityPage"),
  CalendarPage: () => import("@/pages/CalendarPage"),
  ClassRequestsPage: () => import("@/pages/ClassRequestsPage"),
  ClubOnboardingPage: () => import("@/pages/ClubOnboardingPage"),
  // PAD-656: the new public site (/ for visitors) and its contact page.
  ContactPage: () => import("@/site/pages/ContactPage"),
  CoachInvitePage: () => import("@/pages/CoachInvitePage"),
  CoachPendingPage: () => import("@/pages/CoachPendingPage"),
  ConnectWithCoachPage: () => import("@/pages/ConnectWithCoachPage"),
  DashboardPage: () => import("@/pages/DashboardPage"),
  // PAD-839: the student setup guide's steps.
  SetupGuidePage: () => import("@/pages/SetupGuidePage"),
  DeleteAccountPage: () => import("@/pages/DeleteAccountPage"),
  ForgotPasswordPage: () => import("@/pages/ForgotPasswordPage"),
  JoinCoachPage: () => import("@/pages/JoinCoachPage"),
  LegalPage: () => import("@/pages/LegalPage"),
  MessagesPage: () => import("@/pages/MessagesPage"),
  NotFound: () => import("@/pages/NotFound"),
  PlayerInvitePage: () => import("@/pages/PlayerInvitePage"),
  PlayersPage: () => import("@/pages/PlayersPage"),
  PresencesPage: () => import("@/pages/PresencesPage"),
  RegisterPage: () => import("@/pages/RegisterPage"),
  SettingsPage: () => import("@/pages/SettingsPage"),
  SignUpPage: () => import("@/pages/SignUpPage"),
  // auth.landing-page rule 22 (PAD-955): also waits for the URL's audience page (loadSitePage).
  SitePage: () => loadSitePage(),
  // PAD-656: each audience page of the site is its own chunk (SitePage renders the URL's one).
  SiteCoachesPage: () => import("@/site/pages/CoachesPage").then((m) => ({ default: m.CoachesPage })),
  SitePlayersPage: () => import("@/site/pages/PlayersPage").then((m) => ({ default: m.PlayersPage })),
  SiteOthersPage: () => import("@/site/pages/OthersPage").then((m) => ({ default: m.OthersPage })),
  SocialSignUpCompletePage: () => import("@/pages/SocialSignUpCompletePage"),
  StudentEvaluations: () => import("@/pages/StudentEvaluations"),
  SupportPage: () => import("@/pages/SupportPage"),
  TrainingExercisesPage: () => import("@/pages/TrainingExercisesPage"),
  TrainingGroupsPage: () => import("@/pages/TrainingGroupsPage"),
  TrainingPage: () => import("@/pages/TrainingPage"),
  VerifyEmailPage: () => import("@/pages/VerifyEmailPage"),
  LegalCatchUpPage: () => import("@/pages/LegalCatchUpPage"),
  ViewAsPage: () => import("@/pages/ViewAsPage"),
} as const;

export type PageName = keyof typeof loaders;

type SiteAudiencePages = {
  coaches: Awaited<ReturnType<typeof loaders.SiteCoachesPage>>["default"];
  players: Awaited<ReturnType<typeof loaders.SitePlayersPage>>["default"];
  others: Awaited<ReturnType<typeof loaders.SiteOthersPage>>["default"];
};

/** The audience page `loadSitePage` loaded before React got `SitePage` (at most one). */
const loadedSiteAudiencePages: Partial<SiteAudiencePages> = {};

/**
 * auth.landing-page rule 22 (PAD-955): how long `SitePage` waits for the URL's audience page before
 * it is handed to React anyway. With the chunk held back in the Linux probe the frame painted 0.48 to
 * 0.63 s before the hero, so 2 s is about three times the longest hold seen; on a stalled network the
 * frame and its consent banner wait at most 2 s more than before the rule.
 */
export const SITE_AUDIENCE_WAIT_MS = 2000;

/**
 * auth.landing-page rule 22 (PAD-955): `SitePage`'s chunk is handed to React only once the URL's
 * audience page has loaded too, and `SitePage` renders that page directly (`loadedSiteAudiencePage`)
 * instead of through its lazy wrapper, so the frame and the hero reach the screen in one commit.
 * When the frame painted first, the hero's heading became a second, later largest paint.
 *
 * The wait is capped at `SITE_AUDIENCE_WAIT_MS`: past it, `SitePage` goes to React and the page
 * follows through its lazy wrapper behind the placeholder, as before the rule. A page that lands
 * after the hand-over is not recorded, so a mounted site never swaps the lazy wrapper for the loaded
 * component (that would remount the page). A failed audience load is left to the lazy wrapper, which
 * reloads once like every page (rule 4 of client.route-loading).
 */
async function loadSitePage() {
  const audience = audienceFromParams(new URLSearchParams(window.location.search));
  let handedOver = false;
  const page = loadSiteAudiencePage(audience).then(
    (keep) => {
      if (!handedOver) keep();
    },
    () => undefined,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SITE_AUDIENCE_WAIT_MS);
  });
  try {
    const [site] = await Promise.all([import("@/site/SitePage"), Promise.race([page, cap])]);
    return site;
  } finally {
    handedOver = true;
    clearTimeout(timer);
  }
}

/** Loads the audience page; the returned function records it for `SitePage`'s first render. */
async function loadSiteAudiencePage(audience: Audience): Promise<() => void> {
  if (audience === "coaches") {
    const Page = (await loaders.SiteCoachesPage()).default;
    return () => void (loadedSiteAudiencePages.coaches = Page);
  }
  if (audience === "players") {
    const Page = (await loaders.SitePlayersPage()).default;
    return () => void (loadedSiteAudiencePages.players = Page);
  }
  const Page = (await loaders.SiteOthersPage()).default;
  return () => void (loadedSiteAudiencePages.others = Page);
}

/** The audience page already loaded with `SitePage`, to render without suspending; else undefined. */
export function loadedSiteAudiencePage<A extends Audience>(audience: A): SiteAudiencePages[A] | undefined {
  return loadedSiteAudiencePages[audience];
}

/** Pages reachable from `AppLayout`'s menu: prefetched once a signed-in screen is up (rule 3). */
export const MENU_PAGES: readonly PageName[] = [
  "DashboardPage",
  "CalendarPage",
  "PlayersPage",
  "TrainingPage",
  "PresencesPage",
  "AvailabilityPage",
  "ClassRequestsPage",
  "MessagesPage",
  "SettingsPage",
];

export const AbsencesPage = lazyWithReload(loaders.AbsencesPage);
export const AttendancePage = lazyWithReload(loaders.AttendancePage);
export const AuthPage = lazyWithReload(loaders.AuthPage);
export const AvailabilityPage = lazyWithReload(loaders.AvailabilityPage);
export const SetupGuidePage = lazyWithReload(loaders.SetupGuidePage);
export const CalendarPage = lazyWithReload(loaders.CalendarPage);
export const ClassRequestsPage = lazyWithReload(loaders.ClassRequestsPage);
export const ClubOnboardingPage = lazyWithReload(loaders.ClubOnboardingPage);
export const CoachInvitePage = lazyWithReload(loaders.CoachInvitePage);
export const CoachPendingPage = lazyWithReload(loaders.CoachPendingPage);
export const ConnectWithCoachPage = lazyWithReload(loaders.ConnectWithCoachPage);
export const DashboardPage = lazyWithReload(loaders.DashboardPage);
export const ForgotPasswordPage = lazyWithReload(loaders.ForgotPasswordPage);
export const JoinCoachPage = lazyWithReload(loaders.JoinCoachPage);
export const ContactPage = lazyWithReload(loaders.ContactPage);
export const SitePage = lazyWithReload(loaders.SitePage);
export const SiteCoachesPage = lazyWithReload(loaders.SiteCoachesPage);
export const SitePlayersPage = lazyWithReload(loaders.SitePlayersPage);
export const SiteOthersPage = lazyWithReload(loaders.SiteOthersPage);
export const LegalPage = lazyWithReload(loaders.LegalPage);
export const MessagesPage = lazyWithReload(loaders.MessagesPage);
export const NotFound = lazyWithReload(loaders.NotFound);
export const PlayerInvitePage = lazyWithReload(loaders.PlayerInvitePage);
export const PlayersPage = lazyWithReload(loaders.PlayersPage);
export const PresencesPage = lazyWithReload(loaders.PresencesPage);
export const RegisterPage = lazyWithReload(loaders.RegisterPage);
export const SettingsPage = lazyWithReload(loaders.SettingsPage);
export const SignUpPage = lazyWithReload(loaders.SignUpPage);
export const SocialSignUpCompletePage = lazyWithReload(loaders.SocialSignUpCompletePage);
export const StudentEvaluations = lazyWithReload(loaders.StudentEvaluations);
export const SupportPage = lazyWithReload(loaders.SupportPage);
export const DeleteAccountPage = lazyWithReload(loaders.DeleteAccountPage);
export const TrainingExercisesPage = lazyWithReload(loaders.TrainingExercisesPage);
export const TrainingGroupsPage = lazyWithReload(loaders.TrainingGroupsPage);
export const TrainingPage = lazyWithReload(loaders.TrainingPage);
export const VerifyEmailPage = lazyWithReload(loaders.VerifyEmailPage);
export const LegalCatchUpPage = lazyWithReload(loaders.LegalCatchUpPage);
export const ViewAsPage = lazyWithReload(loaders.ViewAsPage);

const prefetched = new Set<PageName>();

/**
 * Rule 3: fetch the menu pages' chunks in the background, each at most once per page load.
 * A failed prefetch is ignored; the route's own load retries (and reloads once, rule 4).
 * `load` is injectable for tests.
 */
export function prefetchAppPages(load: (name: PageName) => Promise<unknown> = (name) => loaders[name]()): void {
  for (const name of MENU_PAGES) {
    if (prefetched.has(name)) continue;
    prefetched.add(name);
    load(name).catch(() => prefetched.delete(name));
  }
}

/** Test seam: forget which pages were prefetched. */
export function resetPrefetchedPagesForTest(): void {
  prefetched.clear();
}

/** Schedules `prefetchAppPages` when the browser is idle (1 s timeout where idle callbacks are missing). */
export function schedulePagePrefetch(): () => void {
  // Unit tests mount AppLayout for seconds at a time; importing every page there would load
  // modules the test never mocked. prefetchAppPages itself is tested directly.
  if (import.meta.env.MODE === "test") return () => {};
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (w.requestIdleCallback) {
    const id = w.requestIdleCallback(() => prefetchAppPages(), { timeout: 5_000 });
    return () => w.cancelIdleCallback?.(id);
  }
  const id = window.setTimeout(() => prefetchAppPages(), 1_000);
  return () => window.clearTimeout(id);
}
