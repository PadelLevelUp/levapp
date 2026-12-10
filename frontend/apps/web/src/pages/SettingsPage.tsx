import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "next-themes";
import { Link, useLocation, useNavigate } from "react-router-dom";
import i18n, { AppLanguage } from "@/i18n";
import { setNotificationSoundEnabled } from "@/lib/notificationSound";
import {
  getMe,
  updateMe,
  type EmailVerificationState,
  type MeResponse,
  type UpdateMePayload,
} from "@/api/auth";
import { useAuth } from "@/auth/AuthContext";
import { AppLayout } from "@/components/layout/AppLayout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { COUNTRIES, countryName, isUnderSignupAge } from "@levelup/config";
import {
  failedPartText,
  TabSaveError,
  SettingsSaveContext,
  SettingsUnsavedContext,
  type RegisterSaver,
  type TabSaver,
} from "@/context/SettingsUnsavedContext";
import { cn } from "@/lib/utils";
import { setLeaveGuard } from "@/lib/leave-guard";
import {
  Bell,
  BellOff,
  Building2,
  Calendar,
  Palette,
  ChevronLeft, Save,
  GraduationCap,
  Upload,
  User,
  UserX,
  Link2,
  QrCode,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";
import { CoachLevelsSection } from "@/components/settings/CoachLevelsSection";
import { SeasonsSection } from "@/components/settings/SeasonsSection";
import { WorkingHoursSection } from "@/components/settings/WorkingHoursSection";
import { EvaluationSettingsGroup } from "@/components/evaluations/EvaluationSettingsGroup";
import { DataImportSection } from "@/components/settings/DataImportSection";
import { ImportHistorySection } from "@/components/settings/ImportHistorySection";
import { NotificationsEngineSection } from "@/components/settings/NotificationsEngineSection";
import { ClubSection } from "@/components/settings/ClubSection";
import { AccountSection } from "@/components/settings/AccountSection";
import { BlockedUsersSection } from "@/components/settings/BlockedUsersSection";
import { StudentNotificationBlocksSection } from "@/components/settings/StudentNotificationBlocksSection";
import { TutorialsSection } from "@/components/settings/TutorialsSection";
import { ClaimRequestsList } from "@/components/players/ClaimRequestsList";

/**
 * PAD-112 adds `myNotifications` — the STUDENT's own notification block
 * preferences. Deliberately NOT called `notifications`: that id is the coach's
 * notification-engine configuration, which PAD-103 hides from students. Two
 * different audiences, so two different ids — reusing the name would make the
 * student section inherit the coach section's visibility rules.
 */
export type SettingsTab =
  | "profile"
  | "preferences"
  | "calendar"
  | "notifications"
  | "tutorials"
  | "myNotifications"
  | "import"
  | "club"
  | "connections"
  | "account";

/**
 * PAD-103: Settings is shared by both roles, but most of it is coach
 * configuration. Seasons, skill levels, evaluation categories, the notification
 * engine, data import and the club panel were all rendered unconditionally, so
 * a student who opened `/settings` (the avatar dropdown links there for
 * everyone, and the URL is directly navigable) got the coach's setup screens.
 *
 * The list lives here, once, and drives BOTH the desktop sidebar and the mobile
 * dropdown — previously two hand-maintained copies that could drift apart and
 * re-open the leak on one of them. Note this is presentation only: the real
 * boundary is `require_coach()` on the endpoints behind these panels
 * (backend `frontend_api.py`, pinned by `test_settings_role_authz.py`).
 */
/**
 * PAD-142 replaced the original `coachOnly: boolean` with an explicit audience.
 * A second `studentOnly` flag alongside `coachOnly` would have made
 * `{coachOnly: true, studentOnly: true}` representable — a tab nobody can see —
 * and left "both false" meaning "everyone" only by convention. One field with
 * three values makes every tab's audience a single, total statement.
 */
type SettingsAudience = "everyone" | "coach" | "student";

type SettingsTabDef = {
  id: SettingsTab;
  labelKey: string;
  icon: React.ReactNode;
  audience: SettingsAudience;
};

const SETTINGS_TABS: SettingsTabDef[] = [
  { id: "profile", labelKey: "settings.nav.profile", icon: <User className="w-4 h-4" />, audience: "everyone" },
  { id: "preferences", labelKey: "settings.nav.preferences", icon: <Palette className="w-4 h-4" />, audience: "everyone" },
  { id: "calendar", labelKey: "settings.nav.calendar", icon: <Calendar className="w-4 h-4" />, audience: "coach" },
  { id: "notifications", labelKey: "settings.nav.notifications", icon: <Bell className="w-4 h-4" />, audience: "coach" },
  // PAD-112 shipped this to everyone, because hiding the student's own opt-outs
  // from students would have defeated that ticket. PAD-142: "everyone" was one
  // step too wide. These are per-user preferences about receiving CLASS-VACANCY
  // INVITATIONS, and a coach never receives those — so the coach saw a tab of
  // controls that could not affect their account. Student-only, not deleted:
  // the panel is still the whole point of PAD-112 for the role that has it.
  { id: "myNotifications", labelKey: "settings.nav.myNotifications", icon: <BellOff className="w-4 h-4" />, audience: "student" },
  // PAD-196: interactive walkthroughs of the engine ("Understand invites").
  // Coach-only — settings.role-scope rule 3; settings.tutorials rule 1.
  { id: "tutorials", labelKey: "settings.nav.tutorials", icon: <GraduationCap className="w-4 h-4" />, audience: "coach" },
  { id: "import", labelKey: "settings.nav.import", icon: <Upload className="w-4 h-4" />, audience: "coach" },
  { id: "club", labelKey: "settings.nav.club", icon: <Building2 className="w-4 h-4" />, audience: "coach" },
  // PAD-287 (settings.role-scope rule 2): the connection actions, out of Account.
  { id: "connections", labelKey: "settings.nav.connections", icon: <Link2 className="w-4 h-4" />, audience: "everyone" },
  { id: "account", labelKey: "settings.nav.account", icon: <UserX className="w-4 h-4" />, audience: "everyone" },
];

const visibleSettingsTabs = (isCoach: boolean) =>
  SETTINGS_TABS.filter(
    (tab) =>
      tab.audience === "everyone" ||
      (isCoach ? tab.audience === "coach" : tab.audience === "student"),
  );

/**
 * PAD-81: the profile fields the coach can edit about themselves. Kept as a
 * single object so the form can be hydrated wholesale from `GET /auth/me` and
 * diffed against the loaded values when saving.
 */
type ProfileForm = {
  name: string;
  abbreviation: string;
  email: string;
  phone: string;
  /** PAD-640 (settings.profile rules 10–11): YYYY-MM-DD and a two-letter code, "" when unset. */
  birthDate: string;
  country: string;
};

const EMPTY_PROFILE: ProfileForm = { name: "", abbreviation: "", email: "", phone: "", birthDate: "", country: "" };

/** settings.profile rule 10: the server's birth-date refusals, in sign-up's words. */
const BIRTH_DATE_ERROR_KEYS: Record<string, string> = {
  BIRTH_DATE_REQUIRED: "birthDateRequired",
  INVALID_BIRTH_DATE: "birthDateInvalid",
  UNDERAGE: "birthDateUnderage",
};

function profileFromMe(me: MeResponse): ProfileForm {
  return {
    name: me.name ?? "",
    abbreviation: me.abbreviation ?? "",
    email: me.email ?? "",
    phone: me.phone ?? "",
    birthDate: me.birthDate ?? "",
    country: me.country ?? "",
  };
}

function SettingsNav({
  active,
  onChange,
  items,
  // This nav renders TWICE — the desktop sidebar and the mobile section list —
  // so the test hooks must be namespaced. Two elements sharing a testid is a
  // strict-mode violation even when one of them is display:none.
  testIdPrefix = "settings-nav",
  badges = {},
}: {
  active: SettingsTab;
  onChange: (tab: SettingsTab) => void;
  items: SettingsTabDef[];
  testIdPrefix?: string;
  /** Count badge per tab id; zero or missing renders nothing. */
  badges?: Partial<Record<SettingsTab, number>>;
}) {
  const { t } = useTranslation();

  return (
    <div className="space-y-1">
      {items.map((it) => (
        <button
          key={it.id}
          data-testid={`${testIdPrefix}-${it.id}`}
          onClick={() => onChange(it.id)}
          className={cn(
            "w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition-colors",
            active === it.id
              ? "bg-primary/10 text-primary"
              : "hover:bg-muted text-muted-foreground hover:text-foreground"
          )}
        >
          {it.icon}
          <span className="flex-1 text-left">{t(it.labelKey)}</span>
          {(badges[it.id] ?? 0) > 0 && (
            <span
              className="ml-auto rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground"
              data-testid={`${testIdPrefix}-${it.id}-badge`}
            >
              {badges[it.id]}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/**
 * PAD-459 (settings.role-scope rule 2): the one reader of `?tab=`. An unknown or missing id is
 * Preferences; a known id this role may not see still falls back later, through `activeTab`.
 */
export function parseTab(search: string): SettingsTab {
  const wanted = new URLSearchParams(search).get("tab");
  return wanted && SETTINGS_TABS.some((it) => it.id === wanted) ? (wanted as SettingsTab) : "preferences";
}

/** B-263: the loaded profile, keeping what the coach already typed into the fields they touched. A field
 *  touched but left empty before the read lands takes the loaded value (#509 review): otherwise typing
 *  then deleting there would save "" and, for the email, clear it and its verification. */
function hydrateUntouched(loaded: ProfileForm, current: ProfileForm, touched: Set<keyof ProfileForm>): ProfileForm {
  const next = { ...loaded };
  for (const field of touched) if (current[field].trim()) next[field] = current[field];
  return next;
}

export default function SettingsPage() {
  const { toast } = useToast();
  const { t } = useTranslation();
  // PAD-103: backend roles are mutually exclusive (`["coach"] if user.coach else
  // ["player"]`), so a single flag is enough to decide what this page offers.
  const { user, refreshUser } = useAuth();
  const isCoach = user?.roles?.includes("coach") ?? false;
  const tabs = visibleSettingsTabs(isCoach);
  // Badge on the Club entry: coaches asking to join (clubs.join-request rule 9).
  const [pendingJoinCount, setPendingJoinCount] = useState<number | null>(null);
  useEffect(() => {
    if (!isCoach) return;
    let active = true;
    import("@/api/clubs")
      .then((m) => m.listMyClubJoinRequests())
      .then((rows) => {
        if (active) setPendingJoinCount(rows.length);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isCoach]);
  // Default tab stays "preferences" (unchanged): Profile is reachable from the
  // nav, and several existing flows/tests land on Preferences first.
  // PAD-287: `/settings?tab=<id>` (the avatar menu's "My connections") lands on
  // that section; an unknown or disallowed id falls back through `activeTab`.
  // PAD-459: read through the router, like every later navigation below, not `window.location`.
  const location = useLocation();
  // PAD-482 (auth.email-verification rule 14): the coach home's "Adicionar email" lands here, on the field.
  const focusEmail = new URLSearchParams(location.search).get("focus") === "email";
  const [tab, setTab] = useState<SettingsTab>(() => parseTab(location.search));
  // Mobile is a DRILL-IN, not a dropdown: the phone shows the list of sections
  // first and opens one on tap. Landing straight inside Preferences with a
  // section picker above it hid what else existed and made the page read as a
  // pile of unrelated controls.
  const [mobileSectionOpen, setMobileSectionOpen] = useState(false);
  // B-184: start from the language the app is showing (AuthContext applied the user's stored one
  // before this page renders), not a hard "pt". With "pt", a coach whose language is English saw
  // "Português" before the profile read landed; choosing it changed nothing (no change event), so
  // nothing marked it chosen and the late read put English back.
  const [language, setLanguage] = useState<AppLanguage>(() => (i18n.language === "en" ? "en" : "pt"));
  // PAD-81: the profile form is hydrated from the API. `savedProfile` keeps the
  // last server-confirmed values so we only PATCH what actually changed.
  const [profile, setProfile] = useState<ProfileForm>(EMPTY_PROFILE);
  const [savedProfile, setSavedProfile] = useState<ProfileForm>(EMPTY_PROFILE);
  const [emailState, setEmailState] = useState<EmailVerificationState | undefined>(undefined);
  const navigate = useNavigate();
  const [isSaving, setIsSaving] = useState(false);
  // The fields the coach has edited, so a late `getMe()` response refreshes the "what's on the server"
  // baseline and fills every OTHER field without wiping what they typed. B-263: one flag for the whole
  // form left an untouched name empty, and the save then sent `name: ""` and was refused.
  const profileTouched = useRef(new Set<keyof ProfileForm>());
  // PAD-482 (#509 review): the "needed to recover" line waits for the read, or it flashes for a coach who
  // has an email.
  const [profileLoaded, setProfileLoaded] = useState(false);
  // PAD-640: the birth date's refusal, shown under the field until it is edited again.
  const [birthDateError, setBirthDateError] = useState<string | null>(null);
  // B-184: the same guard for the language. Once the user has chosen one, the mount-time
  // profile read (which can land later) must not put the stored language back.
  const languageDirty = useRef(false);
  // PAD-57: real dark theme owned by next-themes (persists + toggles `.dark`).
  const { theme, setTheme } = useTheme();
  // PAD-232: request alerts opt-out (notifications.request-alerts rule 6).
  // `undefined` until /me answers, so the switch never flashes the default
  // before the server value lands.
  const [requestAlerts, setRequestAlerts] = useState<boolean | undefined>(undefined);
  // PAD-680: the notification sound (notifications.notification-sound rule 1), held like the alerts.
  const [notificationSound, setNotificationSound] = useState<boolean | undefined>(undefined);
  // settings.explicit-save (PAD-506): language and request alerts are held until the tab's Save.
  // `storedPrefs` is what the server last confirmed (the profile read, then each Save's answer).
  const [storedPrefs, setStoredPrefs] = useState<{
    language: AppLanguage;
    requestAlerts: boolean;
    notificationSound: boolean;
  } | null>(null);

  // PAD-103: `tab` is plain state and `isCoach` only settles once the session is
  // restored, so the selected tab can briefly be one this role may not see.
  // Deriving the rendered tab (rather than resetting state in an effect) means
  // a coach-only panel is never rendered for a student, not even for one frame.
  const activeTab: SettingsTab = tabs.some((it) => it.id === tab) ? tab : tabs[0].id;

  // settings.unsaved-edits (PAD-394, ledger B-157): the page-level registry a
  // descendant section reports into via SettingsUnsavedContext. Rule 1: only
  // explicit-save sections ever call it — language/theme/request-alerts/the
  // notification engine save on change and report nothing.
  const [unsavedSections, setUnsavedSections] = useState<Set<string>>(new Set());
  const setUnsaved = useCallback((sectionId: string, unsaved: boolean) => {
    setUnsavedSections((prev) => {
      const has = prev.has(sectionId);
      if (has === unsaved) return prev; // stable identity: no re-render, no effect churn
      const next = new Set(prev);
      if (unsaved) next.add(sectionId);
      else next.delete(sectionId);
      return next;
    });
  }, []);

  // The inline Profile form lives in THIS component (not a separate section
  // component), so it registers directly rather than through the context it
  // provides to its own descendants — a component can't consume the context
  // value it is about to render a Provider for.
  const profileUnsaved = JSON.stringify(profile) !== JSON.stringify(savedProfile);
  useEffect(() => {
    setUnsaved("profile", profileUnsaved);
  }, [profileUnsaved, setUnsaved]);
  const preferencesUnsaved =
    storedPrefs !== null &&
    (language !== storedPrefs.language ||
      (requestAlerts !== undefined && requestAlerts !== storedPrefs.requestAlerts) ||
      (notificationSound !== undefined && notificationSound !== storedPrefs.notificationSound));
  useEffect(() => {
    setUnsaved("preferences", preferencesUnsaved);
  }, [preferencesUnsaved, setUnsaved]);

  // settings.explicit-save rule 3 (PAD-506): what each unsaved section's part of the tab's one Save
  // does. Sections below the page register through SettingsSaveContext; the page's own two (Perfil's
  // form, Preferências' language and alerts) are added here.
  const savers = useRef(new Map<string, TabSaver>());
  const registerSaver = useCallback<RegisterSaver>((sectionId, saver) => {
    if (saver) savers.current.set(sectionId, saver);
    else savers.current.delete(sectionId);
  }, []);

  const hasUnsaved = unsavedSections.size > 0;

  // Rule 3: leaving is asked at the single point a Settings tab changes — both
  // the desktop nav and the mobile-width section list call this. The
  // mobile-width "back to the list" button is a separate, CSS-only hide (the
  // section stays mounted, see :mobileSectionOpen below) and is NOT a tab
  // change, so it does not go through here and never asks.
  // `fromUrl`: the switch came from a navigation (the avatar menu), so the URL already names the
  // new section; "Keep editing" must put it back (PAD-459).
  const [pendingTab, setPendingTab] = useState<{ id: SettingsTab; openMobile: boolean; fromUrl: boolean } | null>(null);
  const requestTab = (id: SettingsTab, openMobile: boolean, fromUrl = false) => {
    // Choosing the tab that's already active changes nothing and unmounts
    // nothing — never ask, even with an unsaved edit sitting in it.
    if (id === activeTab || !hasUnsaved) {
      setTab(id);
      if (openMobile) setMobileSectionOpen(true);
      return;
    }
    setPendingTab({ id, openMobile, fromUrl });
  };
  const keepEditing = () => {
    setPendingHref(null);
    setPendingLeave(null);
    if (pendingTab?.fromUrl) {
      // Only `tab` changes: the URL's other params (the competency manager's `competencies=open`) stay.
      const params = new URLSearchParams(location.search);
      params.set("tab", activeTab);
      navigate(`/settings?${params.toString()}`, { replace: true });
    }
    setPendingTab(null);
  };

  // PAD-447 (B-199): the avatar menu navigates to `/settings` or `/settings?tab=<id>` while this page
  // may already be mounted. The initial state reads `?tab=` only once, so follow every later
  // navigation here too — through `requestTab`, so an unsaved edit still asks first (rule 3).
  const seenLocationKey = useRef(location.key);
  useEffect(() => {
    if (seenLocationKey.current === location.key) return;
    seenLocationKey.current = location.key;
    const next = parseTab(location.search);
    // A "Keep editing" revert lands here too, already on `activeTab`, so it changes nothing.
    if (next !== activeTab) requestTab(next, new URLSearchParams(location.search).has("tab"), true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  // Rule 5: the browser's own leave-page prompt while any section is unsaved.
  useEffect(() => {
    if (!hasUnsaved) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [hasUnsaved]);

  // Load the current user's profile + language preference on mount.
  useEffect(() => {
    let active = true;
    getMe()
      .then((me) => {
        if (!active) return;
        setStoredPrefs({
          language: (me.language ?? "pt") as AppLanguage,
          requestAlerts: me.requestAlerts !== false,
          notificationSound: me.notificationSound !== false,
        });
        if (!languageDirty.current) {
          const lang = (me.language ?? "pt") as AppLanguage;
          setLanguage(lang);
          i18n.changeLanguage(lang);
        }
        const loaded = profileFromMe(me);
        setSavedProfile(loaded);
        setEmailState(me.emailVerification);
        setRequestAlerts(me.requestAlerts !== false);
        setNotificationSound(me.notificationSound !== false);
        setProfile((current) => hydrateUntouched(loaded, current, profileTouched.current));
        setProfileLoaded(true);
      })
      .catch(() => {
        // ignore — keep default language
      });
    return () => {
      active = false;
    };
  }, []);

  // settings.explicit-save rule 2: held — the app keeps its language until the Save is confirmed.
  const handleRequestAlertsChange = (checked: boolean) => setRequestAlerts(checked);
  const handleNotificationSoundChange = (checked: boolean) => setNotificationSound(checked);
  const handleLanguageChange = (lang: AppLanguage) => {
    languageDirty.current = true;
    setLanguage(lang);
  };

  // Preferências' part of the tab's Save: one PATCH /auth/me with what changed.
  const savePreferences = async () => {
    if (!storedPrefs) return;
    const payload: UpdateMePayload = {};
    if (language !== storedPrefs.language) payload.language = language;
    if (requestAlerts !== undefined && requestAlerts !== storedPrefs.requestAlerts) payload.requestAlerts = requestAlerts;
    if (notificationSound !== undefined && notificationSound !== storedPrefs.notificationSound) {
      payload.notificationSound = notificationSound;
    }
    if (Object.keys(payload).length === 0) return;
    const me = await updateMe(payload);
    const confirmed = {
      language: (me.language ?? language) as AppLanguage,
      requestAlerts: me.requestAlerts !== false,
      notificationSound: me.notificationSound !== false,
    };
    setStoredPrefs(confirmed);
    setLanguage(confirmed.language);
    setRequestAlerts(confirmed.requestAlerts);
    setNotificationSound(confirmed.notificationSound);
    // notifications.notification-sound rule 3: the open tab's chime follows the saved switch.
    setNotificationSoundEnabled(confirmed.notificationSound);
    // Rule 2: the app re-renders in the language once the server has it.
    void i18n.changeLanguage(confirmed.language);
  };

  const setProfileField = (field: keyof ProfileForm, value: string) => {
    profileTouched.current.add(field);
    if (field === "birthDate") setBirthDateError(null);
    setProfile((p) => ({ ...p, [field]: value }));
  };

  /** settings.profile rule 10: a refused date is shown under the field and named in the Save's toast. */
  const refuseBirthDate = (key: string): never => {
    const text = t(`auth.signup.${key}`);
    setBirthDateError(text);
    throw new TabSaveError(text);
  };

  // Perfil's part of the tab's Save. PAD-81: send only the fields that actually changed.
  const saveProfile = async () => {
    const payload: UpdateMePayload = {};
    if (profile.name !== savedProfile.name) payload.name = profile.name;
    if (profile.abbreviation !== savedProfile.abbreviation)
      payload.abbreviation = profile.abbreviation;
    if (profile.email !== savedProfile.email) payload.email = profile.email;
    if (profile.phone !== savedProfile.phone) payload.phone = profile.phone;
    // PAD-640 (rules 10–11): the same 18+ check as sign-up, before anything is sent.
    if (profile.birthDate !== savedProfile.birthDate) {
      if (!profile.birthDate) refuseBirthDate("birthDateRequired");
      if (isUnderSignupAge(profile.birthDate)) refuseBirthDate("birthDateUnderage");
      payload.birthDate = profile.birthDate;
    }
    if (profile.country && profile.country !== savedProfile.country) payload.country = profile.country;
    if (Object.keys(payload).length === 0) return;
    // PAD-81: the success toast fires only once the API confirms the write.
    let updated: MeResponse;
    try {
      updated = await updateMe(payload);
    } catch (error) {
      const data = (error as { response?: { data?: { code?: string; field?: string } } }).response?.data;
      const key = data?.field === "birthDate" && data.code ? BIRTH_DATE_ERROR_KEYS[data.code] : undefined;
      if (key) refuseBirthDate(key);
      throw error;
    }

    // Re-hydrate from the server response so the form shows exactly what was
    // stored (trimmed name, uppercased abbreviation, derived abbreviation…).
    const confirmed = profileFromMe(updated);
    setProfile(confirmed);
    setSavedProfile(confirmed);
    setEmailState(updated.emailVerification);
    profileTouched.current.clear();

    // settings.profile rule 9: a new address is verified right away.
    if (payload.email !== undefined && updated.emailVerification === "pending") {
      // B-050: the verify screen reads the signed-in user; refresh it first, or a
      // coach who was already verified is sent straight back here.
      await refreshUser();
      navigate("/verify-email?next=/settings");
    }
  };
  savers.current.set("profile", { label: t("settings.profile.title"), save: saveProfile });
  savers.current.set("preferences", { label: t("settings.preferences.title"), save: savePreferences });

  // settings.explicit-save rule 3: the tab's one Save runs every unsaved section's part, in turn. A
  // part that fails stays unsaved (its section keeps its draft) and is named; the rest are clean.
  // A part may answer a notice about what its save did (notifications.config rule 3a); it is read in
  // this one toast, never as a toast of its own that this one would replace (NOTIFICATIONS-CONFIG-102).
  const handleSave = async () => {
    setIsSaving(true);
    const failed: string[] = [];
    const notices: string[] = [];
    try {
      for (const sectionId of [...unsavedSections]) {
        const saver = savers.current.get(sectionId);
        if (!saver) continue;
        try {
          const notice = await saver.save();
          if (notice) notices.push(notice);
        } catch (error) {
          failed.push(failedPartText(saver.label, error));
        }
      }
    } finally {
      setIsSaving(false);
    }
    if (failed.length > 0) {
      toast({
        title: t("settings.toast.couldNotSaveTitle"),
        description: [t("settings.toast.couldNotSaveParts", { parts: failed.join("; ") }), ...notices].join(" "),
        variant: "destructive",
      });
      return;
    }
    toast({
      title: t("settings.toast.settingsSavedTitle"),
      description: notices.length > 0 ? notices.join(" ") : t("settings.toast.settingsSavedDescription"),
    });
  };

  // Discarding a tab drops the page's own drafts too (Perfil's form, Preferências' language and alerts);
  // sections below the page drop theirs by unmounting.
  const discardPageDrafts = () => {
    setProfile(savedProfile);
    setBirthDateError(null);
    profileTouched.current.clear();
    if (storedPrefs) {
      setLanguage(storedPrefs.language);
      setRequestAlerts(storedPrefs.requestAlerts);
      setNotificationSound(storedPrefs.notificationSound);
    }
    languageDirty.current = false;
  };

  // settings.explicit-save rule 5: an in-app link out of Settings (sidebar, avatar menu) asks first while
  // anything is unsaved. Captured before React Router's own handler; Discard then follows the link.
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  // #550 review F3: leaving through code (the avatar menu's sign-out) asks the same question.
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);
  useEffect(() => {
    if (!hasUnsaved) return;
    setLeaveGuard((proceed) => {
      setPendingLeave(() => proceed);
      return true;
    });
    return () => setLeaveGuard(null);
  }, [hasUnsaved]);
  useEffect(() => {
    if (!hasUnsaved) return;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank") return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === "/settings") return;
      e.preventDefault();
      e.stopPropagation();
      setPendingHref(`${url.pathname}${url.search}${url.hash}`);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [hasUnsaved]);

  // settings.explicit-save rule 3: every tab with a setting has the one Save (PAD-506).
  const TABS_WITH_SAVE: SettingsTab[] = ["profile", "preferences", "calendar", "notifications", "myNotifications"];
  const tabHasSave = TABS_WITH_SAVE.includes(activeTab);

  return (
    <SettingsUnsavedContext.Provider value={setUnsaved}>
    <SettingsSaveContext.Provider value={registerSaver}>
    <AppLayout>
      <div className="p-6 space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold">{t("settings.title")}</h1>
            <p className="text-sm text-muted-foreground mt-1">
              {t("settings.subtitle")}
            </p>
          </div>

          {/* settings.explicit-save rule 3 (PAD-506): one Save for every edit on the tab, disabled while
              nothing on it is unsaved. Nothing to save while the phone shows the section list. */}
          {tabHasSave && (
            <Button
              data-testid="settings-header-save"
              onClick={() => void handleSave()}
              className={cn("gap-2", !mobileSectionOpen && "hidden lg:inline-flex")}
              disabled={isSaving || !hasUnsaved}
            >
              <Save className="w-4 h-4" />
              {t("settings.saveChanges")}
            </Button>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left nav (desktop) */}
          <Card className="lg:col-span-3 h-fit hidden lg:block">
            <CardHeader>
              <CardTitle className="text-base">{t("settings.sections")}</CardTitle>
              <CardDescription>{t("settings.quickNavigation")}</CardDescription>
            </CardHeader>
            <CardContent>
              <SettingsNav
                active={activeTab}
                onChange={(id) => requestTab(id, false)}
                items={tabs}
                badges={{ club: pendingJoinCount ?? 0 }}
              />
            </CardContent>
          </Card>

          {/* Main panel */}
          <div className="lg:col-span-9 space-y-4">
            {/* Mobile: the section list. Shown until one is opened. */}
            <div className={cn("lg:hidden", mobileSectionOpen && "hidden")}>
              <Card>
                <CardContent className="p-2">
                  <SettingsNav
                    active={activeTab}
                    items={tabs}
                    badges={{ club: pendingJoinCount ?? 0 }}
                    testIdPrefix="settings-mobile-nav"
                    onChange={(id) => requestTab(id, true)}
                  />
                </CardContent>
              </Card>
            </div>

            {/* Mobile: back out of a section. */}
            {mobileSectionOpen && (
              <button
                type="button"
                onClick={() => setMobileSectionOpen(false)}
                data-testid="settings-mobile-back"
                className="lg:hidden flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
              >
                <ChevronLeft className="w-4 h-4" />
                {t("settings.sections")}
              </button>
            )}

            {/* Sections. On mobile these stay closed until one is picked. */}
            <div
              className={cn(
                "space-y-4",
                !mobileSectionOpen && "hidden lg:block"
              )}
            >
            {/* PROFILE — PAD-81: real, server-backed profile editing. */}
            {activeTab === "profile" && (
              <Card>
                <CardHeader>
                  <CardTitle>{t("settings.profile.title")}</CardTitle>
                  <CardDescription>{t("settings.profile.description")}</CardDescription>
                </CardHeader>
                <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="profile-name">{t("settings.profile.name")}</Label>
                    <Input
                      id="profile-name"
                      value={profile.name}
                      onChange={(e) => setProfileField("name", e.target.value)}
                    />
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="profile-abbreviation">
                      {t("settings.profile.abbreviation")}
                    </Label>
                    <Input
                      id="profile-abbreviation"
                      maxLength={4}
                      placeholder={t("settings.profile.abbreviationPlaceholder")}
                      value={profile.abbreviation}
                      onChange={(e) => setProfileField("abbreviation", e.target.value)}
                    />
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor="profile-email">{t("settings.profile.email")}</Label>
                      {/* auth.email-verification rule 9: the state of the STORED address. */}
                      {savedProfile.email && emailState === "verified" && (
                        <span
                          className="inline-flex items-center gap-1 text-xs text-success-strong"
                          data-testid="profile-email-verified"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {t("settings.profile.emailVerified")}
                        </span>
                      )}
                      {savedProfile.email && emailState && emailState !== "verified" && (
                        <Link
                          to="/verify-email?next=/settings"
                          className="inline-flex items-center gap-1 text-xs text-primary underline"
                          data-testid="profile-email-verify"
                        >
                          <AlertCircle className="h-3.5 w-3.5" />
                          {t("settings.profile.emailUnverified")} · {t("settings.profile.verifyEmail")}
                        </Link>
                      )}
                    </div>
                    <Input
                      id="profile-email"
                      data-testid="settings-profile-email"
                      type="email"
                      autoFocus={focusEmail}
                      value={profile.email}
                      onChange={(e) => setProfileField("email", e.target.value)}
                    />
                    {/* PAD-482 (rule 14): a coach with no email cannot recover a password. */}
                    {isCoach && profileLoaded && !profile.email.trim() ? (
                      <p data-testid="settings-profile-email-needed" className="text-xs text-muted-foreground">
                        {t("settings.profile.emailNeeded")}
                      </p>
                    ) : null}
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="profile-phone">{t("settings.profile.phone")}</Label>
                    <Input
                      id="profile-phone"
                      type="tel"
                      value={profile.phone}
                      onChange={(e) => setProfileField("phone", e.target.value)}
                    />
                  </div>

                  {/* PAD-640 (settings.profile rules 10–11): correct one's own date of birth and country. */}
                  <div className="space-y-2">
                    <Label htmlFor="profile-birthDate">{t("settings.profile.birthDate")}</Label>
                    <Input
                      id="profile-birthDate"
                      data-testid="settings-profile-birthDate"
                      type="date"
                      value={profile.birthDate}
                      aria-invalid={birthDateError ? true : undefined}
                      aria-describedby={birthDateError ? "profile-birthDate-error" : undefined}
                      onChange={(e) => setProfileField("birthDate", e.target.value)}
                    />
                    {birthDateError && (
                      <p
                        id="profile-birthDate-error"
                        role="alert"
                        data-testid="settings-profile-birthDate-error"
                        className="text-sm text-destructive"
                      >
                        {birthDateError}
                      </p>
                    )}
                  </div>

                  <div className="max-w-xs space-y-2">
                    <Label htmlFor="profile-country">{t("settings.profile.country")}</Label>
                    <Select value={profile.country} onValueChange={(v) => setProfileField("country", v)}>
                      <SelectTrigger
                        id="profile-country"
                        data-testid="settings-profile-country"
                        aria-label={t("settings.profile.country")}
                      >
                        <SelectValue placeholder={t("settings.profile.countryPlaceholder")} />
                      </SelectTrigger>
                      <SelectContent>
                        {COUNTRIES.map((c) => (
                          <SelectItem key={c.code} value={c.code}>
                            {countryName(c.code, i18n.language)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* settings.role-scope rule 10 (PAD-839): "Configurar conta", a student-only row inside
                Profile that opens the setup guide; not a section of its own. */}
            {activeTab === "profile" && !isCoach && (
              <Card className="mt-4" data-testid="settings-setup-guide">
                <CardHeader>
                  <CardTitle>{t("setupGuide.settings.title")}</CardTitle>
                  <CardDescription>{t("setupGuide.settings.description")}</CardDescription>
                </CardHeader>
                <CardContent>
                  <Button variant="outline" onClick={() => navigate("/setup")} data-testid="settings-setup-guide-open">
                    {t("setupGuide.settings.open")}
                  </Button>
                </CardContent>
              </Card>
            )}

            {/* PREFERENCES */}
            {activeTab === "preferences" && (
              <Card>
                <CardHeader>
                  <CardTitle>{t("settings.preferences.title")}</CardTitle>
                  <CardDescription>{t("settings.preferences.description")}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                  <div className="max-w-xs space-y-2">
                    <Label htmlFor="language-select">{t("settings.language")}</Label>
                    <Select value={language} onValueChange={(v) => handleLanguageChange(v as AppLanguage)}>
                      <SelectTrigger id="language-select" aria-label={t("settings.language")}>
                        <SelectValue placeholder={t("settings.language")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="pt">{t("settings.portuguese")}</SelectItem>
                        <SelectItem value="en">{t("settings.english")}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="max-w-xs space-y-2">
                    <Label htmlFor="theme-select">{t("settings.preferences.theme")}</Label>
                    <Select value={theme} onValueChange={(v) => setTheme(v)}>
                      <SelectTrigger
                        id="theme-select"
                        aria-label={t("settings.preferences.theme")}
                        data-theme-value={theme}
                      >
                        <SelectValue placeholder={t("settings.preferences.theme")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="system">{t("settings.preferences.themeSystem")}</SelectItem>
                        <SelectItem value="light">{t("settings.preferences.themeLight")}</SelectItem>
                        <SelectItem value="dark">{t("settings.preferences.themeDark")}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  {/* PAD-232: request alerts, for every role — a student is
                      asked to link accounts, a coach hears about club join
                      requests, an admin about approvals. */}
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <Label htmlFor="request-alerts-switch">
                        {t("settings.preferences.requestAlerts")}
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        {t("settings.preferences.requestAlertsDescription")}
                      </p>
                    </div>
                    <Switch
                      id="request-alerts-switch"
                      data-testid="settings-request-alerts"
                      aria-label={t("settings.preferences.requestAlerts")}
                      checked={requestAlerts ?? true}
                      disabled={requestAlerts === undefined}
                      onCheckedChange={handleRequestAlertsChange}
                    />
                  </div>

                  {/* PAD-680: the notification sound (notifications.notification-sound rule 1). */}
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <Label htmlFor="notification-sound-switch">
                        {t("settings.preferences.notificationSound")}
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        {t("settings.preferences.notificationSoundDescription")}
                      </p>
                    </div>
                    <Switch
                      id="notification-sound-switch"
                      data-testid="settings-notification-sound"
                      aria-label={t("settings.preferences.notificationSound")}
                      checked={notificationSound ?? true}
                      disabled={notificationSound === undefined}
                      onCheckedChange={handleNotificationSoundChange}
                    />
                  </div>

                  {/* PAD-103: language + theme are per-user and stay for both
                      roles; skill levels and the evaluation competencies (PAD-373)
                      are the coach's own configuration. */}
                  {isCoach && (
                    <>
                      <Separator />

                      <CoachLevelsSection />

                      <Separator />

                      {/* PAD-431: the evaluation settings under one "Avaliações" heading. */}
                      <EvaluationSettingsGroup />
                    </>
                  )}
                </CardContent>
              </Card>
            )}

            {/* CALENDAR */}
            {activeTab === "calendar" && (
              <div className="space-y-6">
                <SeasonsSection />
                {/* PAD-357: settings.coach-working-hours rule 3. */}
                <WorkingHoursSection />
              </div>
            )}

            {/* NOTIFICATIONS — the coach's notification-engine configuration. */}
            {activeTab === "notifications" && <NotificationsEngineSection />}

            {/* TUTORIALS — PAD-196: coach-only walkthroughs (settings.tutorials). */}
            {activeTab === "tutorials" && <TutorialsSection />}

            {/* MY NOTIFICATIONS — PAD-112: the student's own block preferences.
                Visible to both roles; only a student has any use for it, but
                nothing here is coach-hostile and the endpoint behind it
                (`PATCH /auth/me`) is per-user, not coach-scoped.
                Gated on PAD-103's `activeTab`, not the raw `tab` state — the
                rest of this switch does, and `tab` can still hold a section id
                that isn't in the current role's visible list. */}
            {activeTab === "myNotifications" && <StudentNotificationBlocksSection />}

            {/* IMPORT DATA */}
            {activeTab === "import" && (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2" data-testid="import-data-title">
                    <Upload className="w-5 h-5" />
                    {t("settings.import.title")}
                  </CardTitle>
                  <CardDescription>
                    {t("settings.import.description")}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-8">
                  <DataImportSection />
                  <Separator />
                  <ImportHistorySection />
                </CardContent>
              </Card>
            )}

            {/* CLUB */}
            {activeTab === "club" && (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Building2 className="w-5 h-5" />
                    {t("settings.club.title")}
                  </CardTitle>
                  <CardDescription>
                    {t("settings.club.description")}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <ClubSection onJoinRequestCountChange={setPendingJoinCount} />
                </CardContent>
              </Card>
            )}

            {/* ACCOUNT */}
            {/* PAD-287 (settings.role-scope rule 2): My connections — the actions
                that used to sit under Account, regrouped. Nothing here is new. */}
            {activeTab === "connections" && (
              <Card data-testid="settings-connections">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Link2 className="w-5 h-5" />
                    {t("settings.connections.title")}
                  </CardTitle>
                  <CardDescription>{t("settings.connections.description")}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                  {!isCoach && (
                    /* players.claim rule 4: the second place a student can answer a
                       coach's link request (the first is the dashboard banner). */
                    <ClaimRequestsList variant="list" />
                  )}
                  {!isCoach && (
                    /* players.join-token rule 8: Settings → My connections is one of
                       the three ways a student reaches "Connect with a coach". */
                    <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
                      <span className="text-sm">{t("players.connect.settingsLink")}</span>
                      <Button asChild variant="outline" size="sm">
                        <Link to="/connect" data-testid="settings-connect-coach">
                          {t("players.connect.go")}
                        </Link>
                      </Button>
                    </div>
                  )}
                  {isCoach && (
                    /* players.join-token rule 7: the invite dialog lives on Players;
                       this is a way in, not a second copy of it. */
                    <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
                      <div className="min-w-0">
                        <p className="text-sm">{t("settings.connections.addByQr")}</p>
                        <p className="text-xs text-muted-foreground">{t("settings.connections.addByQrHint")}</p>
                      </div>
                      <Button asChild variant="outline" size="sm">
                        <Link to="/players?addByQr=1" data-testid="settings-add-by-qr">
                          <QrCode className="w-4 h-4 mr-1" />
                          {t("settings.connections.open")}
                        </Link>
                      </Button>
                    </div>
                  )}
                  <Separator />
                  <BlockedUsersSection />
                </CardContent>
              </Card>
            )}

            {activeTab === "account" && (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <UserX className="w-5 h-5" />
                    {t("settings.account.title")}
                  </CardTitle>
                  <CardDescription>
                    {t("settings.account.deleteAccountDescription")}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                  <AccountSection />
                  <Separator />
                  <p className="text-xs text-muted-foreground">
                    <Link to="/privacy" className="underline hover:text-foreground">
                      {t("auth.legal.privacyPolicy")}
                    </Link>{" "}
                    {t("auth.legal.separator")}{" "}
                    <Link to="/terms" className="underline hover:text-foreground">
                      {t("auth.legal.terms")}
                    </Link>
                  </p>
                </CardContent>
              </Card>
            )}
            </div>
          </div>
        </div>
      </div>

      {/* Rule 3/4: switching tab (either nav) while any section is unsaved
          asks first, instead of silently discarding it (B-157). */}
      {/* The URL revert lives on the two "keep" gestures, not on onOpenChange: Radix also closes
          through onOpenChange on Discard, which must leave the URL on the new section (PAD-459). */}
      <AlertDialog
        open={pendingTab !== null || pendingHref !== null || pendingLeave !== null}
        onOpenChange={(open) => {
          if (open) return;
          setPendingTab(null);
          setPendingHref(null);
          setPendingLeave(null);
        }}
      >
        <AlertDialogContent data-testid="settings-unsaved-dialog" onEscapeKeyDown={keepEditing}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.unsavedChanges.title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("settings.unsavedChanges.body")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="settings-unsaved-keep" onClick={keepEditing}>
              {t("settings.unsavedChanges.keepEditing")}
            </AlertDialogCancel>
            <AlertDialogAction
              data-testid="settings-unsaved-discard"
              onClick={() => {
                if (pendingLeave) {
                  // Discard, then leave the way the coach asked (e.g. sign out).
                  const leave = pendingLeave;
                  discardPageDrafts();
                  setPendingLeave(null);
                  setLeaveGuard(null);
                  leave();
                  return;
                }
                if (pendingHref) {
                  // settings.explicit-save rule 5: Discard follows the link the coach clicked.
                  const href = pendingHref;
                  discardPageDrafts();
                  setPendingHref(null);
                  navigate(href);
                  return;
                }
                if (!pendingTab) return;
                discardPageDrafts();
                setTab(pendingTab.id);
                if (pendingTab.openMobile) setMobileSectionOpen(true);
                setPendingTab(null);
              }}
            >
              {t("settings.unsavedChanges.discard")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppLayout>
    </SettingsSaveContext.Provider>
    </SettingsUnsavedContext.Provider>
  );
}
