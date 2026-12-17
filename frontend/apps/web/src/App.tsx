import { Suspense } from "react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { I18nextProvider } from "react-i18next";
import type { ReactNode } from "react";
import { ThemeProvider } from "next-themes";
import { useForcedTheme } from "@/lib/forcedTheme";
import i18n from "@/i18n";

import {
  AbsencesPage,
  AttendancePage,
  AuthPage,
  AvailabilityPage,
  SetupGuidePage,
  CalendarPage,
  ClassRequestsPage,
  ClubOnboardingPage,
  CoachInvitePage,
  CoachPendingPage,
  ConnectWithCoachPage,
  ContactPage,
  DashboardPage,
  ForgotPasswordPage,
  JoinCoachPage,
  LegalPage,
  MessagesPage,
  NotFound,
  PlayerInvitePage,
  PlayersPage,
  PresencesPage,
  RegisterPage,
  SettingsPage,
  SignUpPage,
  SocialSignUpCompletePage,
  StudentEvaluations,
  SupportPage,
  DeleteAccountPage,
  TrainingExercisesPage,
  TrainingGroupsPage,
  TrainingPage,
  VerifyEmailPage,
  LegalCatchUpPage,
  ViewAsPage,
} from "@/routes/lazyPages";
import { RouteFallback } from "@/routes/RouteFallback";
import { RouteErrorBoundary } from "@/routes/RouteErrorBoundary";
import { ViewAsBanner } from "@/components/view-as/ViewAsBanner";

import { AuthProvider } from "@/auth/AuthContext";
import { PushActionBridge } from "@/components/messages/PushActionBridge";
import { ProtectedRoute } from "@/auth/ProtectedRoute";
import { RoleRoute } from "@/auth/RoleRoute";
import { LayoutProvider } from "@/components/layout/LayoutContext";
import { LaunchOverlayProvider } from "@/components/brand/launch-overlay";
import { HomeRoute } from "@/auth/HomeRoute";
import { queryClientDefaultOptions } from "@levelup/hooks";

const queryClient = new QueryClient({ defaultOptions: queryClientDefaultOptions });

// PAD-656: the public site forces the light theme while it is mounted (src/lib/forcedTheme.ts).
const ThemedApp = ({ children }: { children: ReactNode }) => (
  <ThemeProvider
    attribute="class"
    defaultTheme="system"
    enableSystem
    disableTransitionOnChange
    forcedTheme={useForcedTheme()}
  >
    {children}
  </ThemeProvider>
);

const App = () => (
  <ThemedApp>
  <I18nextProvider i18n={i18n}>
  <QueryClientProvider client={queryClient}>
    <AuthProvider>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        <LayoutProvider>
          <BrowserRouter>
            <LaunchOverlayProvider>
            <ViewAsBanner />
            {/* notifications.push-actions rule 12 (PAD-936): a web push's Yes/No reaches its bubble. */}
            <PushActionBridge />
            {/* client.route-loading rule 2 (PAD-585): every page is a lazy chunk; rule 9 (PAD-866): a chunk
                that fails twice shows an error screen, not a blank page. */}
            <RouteErrorBoundary>
            <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/auth" element={<AuthPage />} />
              {/* auth.register — self-service signup (PAD-210). */}
              <Route path="/signup" element={<SignUpPage />} />
              {/* auth.social-sign-in rule 7 (PAD-618): the completion step after a Google account with no LevApp account. */}
              <Route path="/signup/complete" element={<SocialSignUpCompletePage />} />
              {/* auth.password-recovery — public, reached from "Forgot your password?" (PAD-139). */}
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/register/:userId" element={<RegisterPage />} />
              {/* PAD-532 (admin.approvals-and-users rule 9): the staff console's read-only view. */}
              <Route path="/view-as" element={<ViewAsPage />} />
              <Route path="/invite/coach/:token" element={<CoachInvitePage />} />
              <Route path="/invite/player/:token" element={<PlayerInvitePage />} />
              {/* players.join-token rule 9 — public: the preview needs no session. */}
              <Route path="/join/coach/:token" element={<JoinCoachPage />} />
              <Route path="/privacy" element={<LegalPage document="privacy" />} />
              <Route path="/terms" element={<LegalPage document="terms" />} />
              <Route path="/support" element={<SupportPage />} />
              {/* PAD-656: the site's contact page (the dialog's form on a page of its own). */}
              <Route path="/contacto" element={<ContactPage />} />
              {/* auth.delete-account-page (PAD-603): Google Play's web deletion URL. */}
              <Route path="/delete-account" element={<DeleteAccountPage />} />

              {/* `/` is the public page when there is no session and the
                  dashboard when there is — see HomeRoute. */}
              <Route path="/" element={<HomeRoute />} />

              {/* Post-signup holding screens (auth.register rule 11). They are
                  protected (a session is needed) but exempt from the
                  approved-coach redirect ProtectedRoute applies elsewhere. */}
              <Route
                path="/verify-email"
                element={
                  <ProtectedRoute>
                    <VerifyEmailPage />
                  </ProtectedRoute>
                }
              />
              {/* PAD-637 (auth.legal-catch-up): the once-per-session Terms / birth-date screen. */}
              <Route
                path="/legal-catch-up"
                element={
                  <ProtectedRoute>
                    <LegalCatchUpPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/coach-pending"
                element={
                  <ProtectedRoute>
                    <CoachPendingPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/club-onboarding"
                element={
                  <ProtectedRoute>
                    <ClubOnboardingPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/connect"
                element={
                  <ProtectedRoute>
                    <ConnectWithCoachPage />
                  </ProtectedRoute>
                }
              />

              <Route
                path="/dashboard"
                element={
                  <ProtectedRoute>
                    <DashboardPage />
                  </ProtectedRoute>
                }
              />

              <Route
                path="/calendar"
                element={
                  <ProtectedRoute>
                    <CalendarPage />
                  </ProtectedRoute>
                }
              />

              <Route
                path="/players"
                element={
                  <RoleRoute allowedRoles={["coach"]}>
                    <PlayersPage />
                  </RoleRoute>
                }
              />

              {/* PAD-104: the coach's class-request inbox (classes.class-requests). */}
              <Route
                path="/class-requests"
                element={
                  <RoleRoute allowedRoles={["coach"]}>
                    <ClassRequestsPage />
                  </RoleRoute>
                }
              />

              {/* PAD-410: master-detail — the same page renders both routes so
                  the roster's search/sort/page/filter state survives a
                  selection change (only the route param changes), the same
                  pattern MessagesPage uses for /messages and /messages/:id. */}
              <Route
                path="/players/:playerId"
                element={
                  <RoleRoute allowedRoles={["coach"]}>
                    <PlayersPage />
                  </RoleRoute>
                }
              />

              {/* PAD-114 — "Presenças". One page, two entry points. The role
                  guards here are UX only: `GET /attendance_history`
                  re-authorizes the subject server-side (spec
                  `attendance.history` rule 3), so a coach cannot read a player
                  off their roster by typing the URL. */}
              <Route
                path="/players/:playerId/attendance"
                element={
                  <RoleRoute allowedRoles={["coach"]}>
                    <AttendancePage />
                  </RoleRoute>
                }
              />

              <Route
                path="/attendance"
                element={
                  <RoleRoute allowedRoles={["player"]}>
                    <AttendancePage />
                  </RoleRoute>
                }
              />

              {/* evaluations.student-view rules 2, 8 (PAD-402): the dashboard block's
                  "Ver todas" — a player's own shared cards, nothing else. */}
              <Route
                path="/evaluations"
                element={
                  <RoleRoute allowedRoles={["player"]}>
                    <StudentEvaluations />
                  </RoleRoute>
                }
              />

              {/* PAD-141 — "Faltas", the counterpart of the two routes above.
                  Same guard rationale: `GET /absence_history` re-authorizes the
                  subject server-side (spec `attendance.absences` rule 4), so
                  these guards are UX only. */}
              <Route
                path="/players/:playerId/absences"
                element={
                  <RoleRoute allowedRoles={["coach"]}>
                    <AbsencesPage />
                  </RoleRoute>
                }
              />

              <Route
                path="/absences"
                element={
                  <RoleRoute allowedRoles={["player"]}>
                    <AbsencesPage />
                  </RoleRoute>
                }
              />

              {/* PAD-140 — the coach's attendance overview. Coach-only: the
                  three endpoints behind it expose every roster player's
                  presence data, which `classes.detail-visibility` keeps away
                  from students. The guard here is UX; each endpoint re-checks
                  with `require_coach()` server-side. */}
              <Route
                path="/presences"
                element={
                  <RoleRoute allowedRoles={["coach"]}>
                    <PresencesPage />
                  </RoleRoute>
                }
              />

              <Route
                path="/messages"
                element={
                  <ProtectedRoute>
                    <MessagesPage />
                  </ProtectedRoute>
                }
              />

              <Route
                path="/messages/:id"
                element={
                  <ProtectedRoute>
                    <MessagesPage />
                  </ProtectedRoute>
                  }
              />
              <Route
                path="/training"
                element={
                  <RoleRoute allowedRoles={["coach"]}>
                    <TrainingPage />
                  </RoleRoute>
                }
              />

              <Route
                path="/training/exercises"
                element={
                  <RoleRoute allowedRoles={["coach"]}>
                    <TrainingExercisesPage />
                  </RoleRoute>
                }
              />

              <Route
                path="/training/groups"
                element={
                  <RoleRoute allowedRoles={["coach"]}>
                    <TrainingGroupsPage />
                  </RoleRoute>
                }
              />

              <Route
                path="/settings"
                element={
                  <ProtectedRoute>
                    <SettingsPage />
                  </ProtectedRoute>
                }
              />

              <Route
                path="/availability"
                element={
                  <RoleRoute allowedRoles={["player"]}>
                    <AvailabilityPage />
                  </RoleRoute>
                }
              />

              {/* PAD-839 (dashboard.student-setup-guide rule 5): the setup guide's steps. */}
              <Route
                path="/setup"
                element={
                  <RoleRoute allowedRoles={["player"]}>
                    <SetupGuidePage />
                  </RoleRoute>
                }
              />

              <Route path="*" element={<NotFound />} />
            </Routes>
            </Suspense>
            </RouteErrorBoundary>
            </LaunchOverlayProvider>
          </BrowserRouter>
        </LayoutProvider>
      </TooltipProvider>
    </AuthProvider>
  </QueryClientProvider>
  </I18nextProvider>
  </ThemedApp>
);

export default App;
