/**
 * PAD-394 (B-157), settings.unsaved-edits rule 2 on ProfileSection.
 *
 * `isProfileUnsaved` (pure function, exported from profile-section.tsx) is the exact
 * "differs by value from the last loaded or saved value" comparison the rule asks for
 * — tested directly. The mount-based tests below prove the WIRING: the section really
 * calls `useUnsavedReporter("profile", isProfileUnsaved(form, saved))` at the right
 * moments (edit, hand-revert, save success, save failure), through the real registry.
 *
 * `expo-router`, `@tanstack/react-query` and `@/auth/AuthContext` are mocked: importing
 * profile-section.tsx unmocked pulls in `expo-router`'s `Stack.tsx` (untranspiled JSX,
 * `SyntaxError: Unexpected token '<'` under vitest — confirmed empirically), and
 * `@tanstack/react-query`'s real hooks hit the two-React-copies crash
 * `competency-manager.test.tsx` (PAD-399) documents, so `useQuery`/`useQueryClient` are
 * replaced with a small homemade shim built on this file's own `react` import (the
 * app's copy, matching `react-test-renderer`'s).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { renderNative } from "@/test/render-native";
import { SectionSaveProbe } from "@/test/section-save-probe";
import {
  UnsavedRegistryProvider,
  useUnsavedRegistry,
} from "@/features/settings/unsaved-registry";

const routerPush = vi.hoisted(() => vi.fn());
vi.mock("expo-router", () => ({ router: { push: routerPush } }));
vi.mock("@/auth/AuthContext", () => ({
  useAuth: () => ({ user: null, refreshUser: vi.fn() }),
}));

const getMe = vi.fn();
const updateMe = vi.fn();
vi.mock("@levelup/api", () => ({
  authApi: {
    getMe: (...a: unknown[]) => getMe(...a),
    updateMe: (...a: unknown[]) => updateMe(...a),
  },
}));

// A later /auth/me read (react-query refetches on focus and after a save): the test pushes it here.
const reread = vi.hoisted(() => ({ push: (_me: unknown) => {} }));

vi.mock("@tanstack/react-query", async () => {
  const React = await import("react");
  return {
    useQuery: ({ queryFn }: { queryFn: () => Promise<unknown> }) => {
      const [data, setData] = React.useState<unknown>(undefined);
      reread.push = setData;
      React.useEffect(() => {
        let alive = true;
        queryFn().then((d) => {
          if (alive) setData(d);
        });
        return () => {
          alive = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return { data };
    },
    useQueryClient: () => ({ setQueryData: vi.fn(), cancelQueries: vi.fn(async () => undefined) }),
  };
});

let currentT = (key: string) => key;
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: currentT, i18n: { language: "pt" } }),
}));

vi.mock("@/components/ui/input", async () => {
  const { TextInput } = await import("react-native");
  return { Input: (p: Record<string, unknown>) => createElement(TextInput, p) };
});

// PAD-640: the country picker's options render as pressables `country-opt-<code>` wired to the Select's
// onValueChange, as country-on-completion.test.tsx does.
const selectHandler = vi.hoisted(() => ({ current: undefined as undefined | ((o: { value: string; label: string }) => void) }));
vi.mock("@/components/ui/select", async () => {
  const { View, Pressable } = await import("react-native");
  const Select = (p: { children?: unknown; onValueChange?: (o: { value: string; label: string }) => void; value?: { value: string } }) => {
    selectHandler.current = p.onValueChange;
    return createElement(View, { testID: "country-select-value", accessibilityValue: { text: p.value?.value } }, p.children as never);
  };
  const Pass = (p: { children?: unknown }) => createElement(View, null, p.children as never);
  const Trigger = (p: { testID?: string; children?: unknown }) => createElement(View, { testID: p.testID }, p.children as never);
  const Item = (p: { value: string; label: string }) =>
    createElement(Pressable, { testID: `country-opt-${p.value}`, onPress: () => selectHandler.current?.({ value: p.value, label: p.label }) });
  return { Select, SelectContent: Pass, SelectItem: Item, SelectTrigger: Trigger, SelectValue: () => null };
});

import { isProfileUnsaved, ProfileSection } from "./profile-section";

const ME = {
  name: "Ana",
  abbreviation: "ANA",
  email: "ana@example.com",
  phone: "+351911111111",
  username: "ana",
  roles: ["coach"],
  emailVerification: "verified" as const,
};

beforeEach(() => {
  getMe.mockReset().mockResolvedValue(ME);
  updateMe.mockReset();
});

function Capture({ onReady }: { onReady: (r: ReturnType<typeof useUnsavedRegistry>) => void }) {
  onReady(useUnsavedRegistry());
  return null;
}

async function mountProfile(props: { focusEmail?: boolean } = {}) {
  let registry!: ReturnType<typeof useUnsavedRegistry>;
  const n = await renderNative(
    createElement(
      UnsavedRegistryProvider,
      null,
      createElement(Capture, { onReady: (r) => (registry = r) }),
      createElement(ProfileSection, props),
      // settings.explicit-save (PAD-506): the screen's one Save, which keeps this test id for Perfil.
      createElement(SectionSaveProbe, { testID: "settings-profile-save" })
    )
  );
  await n.flush();
  return { n, registry: () => registry };
}

describe("isProfileUnsaved (settings.unsaved-edits rule 2)", () => {
  it("[SETTINGS-UNSAVED-EDITS-3] is false when form equals the last loaded/saved value, true the moment a field differs", () => {
    expect(isProfileUnsaved(ME, ME)).toBe(false);
    expect(isProfileUnsaved({ ...ME, phone: "+351999999999" }, ME)).toBe(true);
  });

  it("[SETTINGS-UNSAVED-EDITS-3] a hand-revert back to the saved value reads clean — not 'was touched'", () => {
    const edited = { ...ME, phone: "+351999999999" };
    expect(isProfileUnsaved(edited, ME)).toBe(true);
    expect(isProfileUnsaved({ ...edited, phone: ME.phone }, ME)).toBe(false);
  });
});

describe("ProfileSection registers its unsaved state (PAD-394)", () => {
  it("[SETTINGS-LANGUAGE-14] the birth-date field's placeholder reads DD/MM/YYYY in English", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const en = JSON.parse(readFileSync(resolve(__dirname, "../../../../../src/locales/en/auth.json"), "utf8"));
    const before = currentT;
    currentT = (key: string) => (key === "auth.signup.birthDatePlaceholder" ? en.auth.signup.birthDatePlaceholder : key);
    try {
      const { n } = await mountProfile();
      expect(n.byTestId("settings-profile-birthDate").props.placeholder).toBe("DD/MM/YYYY");
    } finally {
      currentT = before;
    }
  });

  it("[SETTINGS-UNSAVED-EDITS-3] edit -> unsaved; hand-revert -> clean", async () => {
    const { n, registry } = await mountProfile();
    expect(registry().hasUnsaved()).toBe(false);

    await n.changeText("settings-profile-phone", "+351999999999");
    expect(registry().hasUnsaved()).toBe(true);

    await n.changeText("settings-profile-phone", ME.phone);
    expect(registry().hasUnsaved()).toBe(false);
  });

  it("[SETTINGS-UNSAVED-EDITS-4] a successful save clears the unsaved flag (the baseline becomes the saved value)", async () => {
    updateMe.mockResolvedValue({ ...ME, phone: "+351999999999" });
    const { n, registry } = await mountProfile();

    await n.changeText("settings-profile-phone", "+351999999999");
    expect(registry().hasUnsaved()).toBe(true);

    await n.press("settings-profile-save");
    await n.flush();
    expect(registry().hasUnsaved()).toBe(false);
  });

  it("a failed save leaves the section unsaved", async () => {
    updateMe.mockRejectedValue(new Error("network"));
    const { n, registry } = await mountProfile();

    await n.changeText("settings-profile-phone", "+351999999999");
    await n.press("settings-profile-save");
    await n.flush();
    expect(registry().hasUnsaved()).toBe(true);
  });
});

// PAD-482 (auth.email-verification rule 14): the coach home's "Adicionar email" opens this section on the
// email field (`focus=email`), and an empty field says why it matters. Same test ids as web.
describe("a coach with no email (PAD-482)", () => {
  it("[AUTH-EMAIL-VERIFICATION-27] the field is focused when asked, and the reason shows while it is empty", async () => {
    getMe.mockResolvedValue({ ...ME, email: null, emailVerification: "unverified" });
    const { n } = await mountProfile({ focusEmail: true });

    expect(n.byTestId("settings-profile-email").props.autoFocus).toBe(true);
    expect(n.queryByTestId("settings-profile-email-needed")).not.toBeNull();
  });

  it("[AUTH-EMAIL-VERIFICATION-27] a coach with an email sees no reason line, and the field is not focused by default", async () => {
    const { n } = await mountProfile();

    expect(n.byTestId("settings-profile-email").props.autoFocus).toBe(false);
    expect(n.queryByTestId("settings-profile-email-needed")).toBeNull();
  });
});

// B-263 (PAD-482): typing before /auth/me lands used to skip hydration for EVERY field, so a save sent
// `name: ""` and was refused. Only the fields the coach touched keep what they typed.
describe("typing before the profile has loaded (B-263)", () => {
  it("[SETTINGS-PROFILE-8] the untouched fields still fill in, and the save sends only the typed one", async () => {
    let land!: (me: object) => void;
    getMe.mockReturnValue(new Promise((resolve) => { land = resolve; }));
    updateMe.mockResolvedValue({ ...ME, email: "rui@example.com", emailVerification: "pending" });
    const { n } = await mountProfile({ focusEmail: true });

    await n.changeText("settings-profile-email", "rui@example.com");
    land({ ...ME, email: null, emailVerification: "unverified" });
    await n.flush();

    expect(n.byTestId("settings-profile-name").props.value).toBe(ME.name);
    expect(n.byTestId("settings-profile-email").props.value).toBe("rui@example.com");
    await n.press("settings-profile-save");
    await n.flush();
    expect(updateMe).toHaveBeenCalledWith({ email: "rui@example.com" });
  });
});

describe("#509 review", () => {
  it("[AUTH-EMAIL-VERIFICATION-27] the reason line waits for /auth/me: a coach who has an email never sees it flash", async () => {
    getMe.mockReturnValue(new Promise(() => undefined));
    const { n } = await mountProfile();
    expect(n.queryByTestId("settings-profile-email-needed")).toBeNull();
  });

  it("[SETTINGS-PROFILE-8] a field typed in and emptied again before the read lands takes the loaded value", async () => {
    let land!: (me: object) => void;
    getMe.mockReturnValue(new Promise((resolve) => { land = resolve; }));
    const { n } = await mountProfile();

    await n.changeText("settings-profile-email", "x");
    await n.changeText("settings-profile-email", "");
    land(ME);
    await n.flush();

    expect(n.byTestId("settings-profile-email").props.value).toBe(ME.email);
  });

  it("after a save, a later read fills the fields the coach had edited (the touched set is cleared)", async () => {
    updateMe.mockResolvedValue({ ...ME, phone: "+351922222222" });
    const { n } = await mountProfile();
    await n.changeText("settings-profile-phone", "+351922222222");
    await n.press("settings-profile-save");
    await n.flush();

    // Changed elsewhere since (another device): the next read shows it.
    await act(async () => { reread.push({ ...ME, phone: "+351933333333" }); });
    await n.flush();

    expect(n.byTestId("settings-profile-phone").props.value).toBe("+351933333333");
  });
});



// PAD-640 (settings.profile rules 10–11): the date of birth (DD/MM/AAAA, as sign-up) and the country.
describe("date of birth and country (PAD-640)", () => {
  const STORED = { ...ME, birthDate: "1990-05-01", country: "PT" };
  const seventeen = () => {
    const t = new Date();
    return `01${String(t.getMonth() + 1).padStart(2, "0")}${t.getFullYear() - 17}`;
  };

  it("[SETTINGS-PROFILE-10] shows the stored date as DD/MM/AAAA and saves the changed date and country", async () => {
    getMe.mockResolvedValue(STORED);
    updateMe.mockResolvedValue({ ...STORED, birthDate: "1991-06-02", country: "ES" });
    const { n } = await mountProfile();
    expect(n.byTestId("settings-profile-birthDate").props.value).toBe("01/05/1990");

    await n.changeText("settings-profile-birthDate", "02061991");
    await n.press("country-opt-ES");
    await n.press("settings-profile-save");
    await n.flush();

    expect(updateMe).toHaveBeenCalledWith({ birthDate: "1991-06-02", country: "ES" });
  });

  it("[SETTINGS-PROFILE-11] an under-18 date is refused on the field and nothing is sent", async () => {
    const { AccessibilityInfo } = await import("react-native");
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
    getMe.mockResolvedValue(STORED);
    const { n } = await mountProfile();

    await n.changeText("settings-profile-birthDate", seventeen());
    await n.press("settings-profile-save");
    await n.flush();

    expect(n.byTestId("settings-profile-birthDate-error").props.children).toBe("auth.signup.birthDateUnderage");
    expect(updateMe).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith("auth.signup.birthDateUnderage");
    announce.mockRestore();
  });

  it("[SETTINGS-PROFILE-11] the server's UNDERAGE lands on the field too", async () => {
    getMe.mockResolvedValue(STORED);
    updateMe.mockRejectedValue({ response: { status: 400, data: { code: "UNDERAGE", field: "birthDate" } } });
    const { n } = await mountProfile();

    await n.changeText("settings-profile-birthDate", "01012000");
    await n.press("settings-profile-save");
    await n.flush();

    expect(n.byTestId("settings-profile-birthDate-error").props.children).toBe("auth.signup.birthDateUnderage");
  });

  it("an incomplete or cleared date is refused on the field, never sent", async () => {
    getMe.mockResolvedValue(STORED);
    const { n } = await mountProfile();

    await n.changeText("settings-profile-birthDate", "0206");
    await n.press("settings-profile-save");
    await n.flush();
    expect(n.byTestId("settings-profile-birthDate-error").props.children).toBe("auth.signup.birthDateInvalid");

    await n.changeText("settings-profile-birthDate", "");
    await n.press("settings-profile-save");
    await n.flush();
    expect(n.byTestId("settings-profile-birthDate-error").props.children).toBe("auth.signup.birthDateRequired");
    expect(updateMe).not.toHaveBeenCalled();
  });
});

// PAD-839 (settings.role-scope rule 10): "Configurar conta" is a row inside Profile, for a student only.
describe("Configurar conta (PAD-839)", () => {
  it("[SETTINGS-ROLE-SCOPE-14] only a student sees Configurar conta inside Profile", async () => {
    getMe.mockResolvedValue({ ...ME, roles: ["player"] });
    const { n: student } = await mountProfile();
    expect(student.queryByTestId("settings-setup-guide")).not.toBeNull();
    routerPush.mockClear();
    await student.press("settings-setup-guide-open");
    expect(routerPush).toHaveBeenCalledWith("/setup-guide");

    getMe.mockResolvedValue(ME);
    const { n: coach } = await mountProfile();
    await coach.flush();
    expect(coach.queryByTestId("settings-setup-guide")).toBeNull();
    expect(coach.queryByTestId("settings-setup-guide-open")).toBeNull();
  });
});
