/**
 * notifications.config rule 3a (PAD-672), NOTIFICATIONS-CONFIG-102: the "automatic acceptance was
 * switched off" notice is read together with "Settings saved". The web toaster shows one toast at a
 * time (TOAST_LIMIT = 1), so a notice raised as its own toast before the page's saved toast was
 * replaced before anyone read it. These tests drive the real page Save through the real engine card
 * and read the real toast store, not a mock that records calls (a call-recording mock is what hid it).
 *
 * The module mocks are SettingsPage.test.tsx's; the notification-engine API is answered here, and the
 * message templates panel is a stub that edits a template, so a Save can carry a second part.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("@/auth/AuthContext", () => ({
  useAuth: () => ({
    user: { roles: ["coach"], isSuperAdmin: false },
    refreshUser: vi.fn(),
  }),
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "system", setTheme: vi.fn() }),
}));

vi.mock("@/i18n", () => ({ default: { changeLanguage: vi.fn(), language: "en" } }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, opts?: { parts?: string }) => (opts?.parts ? `${key}(${opts.parts})` : key) }),
}));

vi.mock("@/api/auth", () => ({
  getMe: () =>
    Promise.resolve({
      name: "Coach",
      abbreviation: "CO",
      email: "coach@example.com",
      phone: "",
      language: "en",
      emailVerification: "verified",
      requestAlerts: true,
      birthDate: "1990-05-01",
      country: "PT",
    }),
  updateMe: vi.fn(),
}));

vi.mock("@/api/clubs", () => ({
  listMyClubJoinRequests: () => Promise.resolve([]),
}));

const engineApi = vi.hoisted(() => ({ getNotificationConfig: vi.fn(), updateNotificationConfig: vi.fn() }));
vi.mock("@/api/notificationEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/notificationEngine")>();
  return {
    ...actual,
    getNotificationConfig: (...a: unknown[]) => engineApi.getNotificationConfig(...a),
    updateNotificationConfig: (...a: unknown[]) => engineApi.updateNotificationConfig(...a),
  };
});

vi.mock("@/components/settings/MessageTemplatesSection", () => ({
  MessageTemplatesSection: (props: { templates: Record<string, string>; onChange: (v: unknown) => void }) => (
    <button
      data-testid="stub-templates-change"
      onClick={() => props.onChange({ ...props.templates, reminder: "Hello {name}" })}
    />
  ),
}));

import SettingsPage from "./SettingsPage";
import { toast as raiseToast, useToast } from "@/hooks/use-toast";

const CONFIG = {
  autoNotifyEnabled: true,
  invitationMode: "automatic",
  autoAcceptJoinRequests: true,
  openSpotsVisible: false,
  invitationGroups: [{ id: "g1" }],
  eligibilityRules: null,
  tiebreakers: [],
  restrictions: {},
  notificationGroups: [],
  reminderTiming: {},
  messageTemplates: {},
};

// What the coach is shown: the toasts still open in the real store.
function ToastProbe() {
  const { toasts } = useToast();
  const open = toasts.filter((t) => t.open !== false);
  return (
    <div data-testid="toasts">
      {JSON.stringify(open.map((t) => ({ title: t.title, description: t.description, variant: t.variant ?? null })))}
    </div>
  );
}
const shownToasts = () =>
  JSON.parse(screen.getByTestId("toasts").textContent ?? "[]") as { title: string; description: string; variant: string | null }[];

function renderNotificationsTab() {
  window.history.pushState({}, "", "/settings?tab=notifications");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/settings?tab=notifications"]}>
        <SettingsPage />
        <ToastProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const headerSave = () => screen.getByTestId("settings-header-save");
const NOTICE = "settings.engine.autoAcceptJoinRequests.turnedOff";

async function switchToSemiAutomatic() {
  fireEvent.click(await screen.findByLabelText("settings.engine.semiAutomatic"));
  await waitFor(() => expect(headerSave()).toBeEnabled());
}

beforeEach(async () => {
  // The toast store is module-global: close whatever an earlier test left open.
  await act(async () => {
    raiseToast({ title: "reset" }).dismiss();
    await new Promise((r) => setTimeout(r, 10));
  });
  engineApi.getNotificationConfig.mockReset().mockResolvedValue(CONFIG);
  engineApi.updateNotificationConfig.mockReset().mockImplementation(async (patch: Record<string, unknown>) => ({
    ...CONFIG,
    ...patch,
    ...(patch.invitationMode === "semi_automatic" ? { autoAcceptJoinRequests: false, notice: "auto_accept_off" } : {}),
  }));
});

describe("Settings → Notifications: the auto-accept-off notice and the tab's Save (NOTIFICATIONS-CONFIG-102)", () => {
  it("[NOTIFICATIONS-CONFIG-102] the notice is the description of the one Settings saved toast", async () => {
    renderNotificationsTab();
    await switchToSemiAutomatic();

    fireEvent.click(headerSave());

    await waitFor(() => expect(engineApi.updateNotificationConfig).toHaveBeenCalledWith({ invitationMode: "semi_automatic" }));
    await waitFor(() => expect(headerSave()).toBeDisabled());
    await waitFor(() =>
      expect(shownToasts()).toEqual([{ title: "settings.toast.settingsSavedTitle", description: NOTICE, variant: null }]),
    );
  });

  it("[NOTIFICATIONS-CONFIG-102] a save with no notice keeps the usual description", async () => {
    renderNotificationsTab();
    await screen.findByLabelText("settings.engine.semiAutomatic");
    // Engine off: a change that answers no notice.
    fireEvent.click(screen.getByTestId("notification-engine-auto-notify-toggle"));
    await waitFor(() => expect(headerSave()).toBeEnabled());

    fireEvent.click(headerSave());

    await waitFor(() => expect(engineApi.updateNotificationConfig).toHaveBeenCalledWith({ autoNotifyEnabled: false }));
    await waitFor(() => expect(headerSave()).toBeDisabled());
    await waitFor(() =>
      expect(shownToasts()).toEqual([
        { title: "settings.toast.settingsSavedTitle", description: "settings.toast.settingsSavedDescription", variant: null },
      ]),
    );
  });

  it("[NOTIFICATIONS-CONFIG-102] when another part fails, the could-not-save toast names it and carries the notice", async () => {
    engineApi.updateNotificationConfig.mockImplementation(async (patch: Record<string, unknown>) => {
      if ("messageTemplates" in patch) throw new Error("offline");
      return { ...CONFIG, ...patch, autoAcceptJoinRequests: false, notice: "auto_accept_off" };
    });
    renderNotificationsTab();
    await switchToSemiAutomatic();
    fireEvent.click(screen.getByText("settings.engine.messageTemplates"));
    fireEvent.click(await screen.findByTestId("stub-templates-change"));

    fireEvent.click(headerSave());

    await waitFor(() => expect(engineApi.updateNotificationConfig).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(shownToasts()).toEqual([
        {
          title: "settings.toast.couldNotSaveTitle",
          description: `settings.toast.couldNotSaveParts(settings.engine.messageTemplates) ${NOTICE}`,
          variant: "destructive",
        },
      ]),
    );
  });
});
