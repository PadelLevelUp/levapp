/**
 * Stand-in for the `react-native` package under vitest.
 *
 * vitest.config.ts aliases `react-native` to this file, so a module under test
 * imports these objects instead of the real ones. That keeps the RN jest preset
 * (and react-native's untranspiled Flow sources) out of the unit-test path.
 *
 * Only the surface the tested modules actually touch is implemented. Add to it as
 * tests need more — and keep the additions honest: the value of this stub is that
 * it behaves like the real API, not that it merely type-checks.
 *
 * The `__` helpers are test-only controls and have no real-RN counterpart.
 */

export type PlatformOS = "ios" | "android";

/** Mirrors RN's Platform. Assign `Platform.OS` in a test to switch platform. */
export const Platform: { OS: PlatformOS } = { OS: "ios" };

type KeyboardListener = (...args: unknown[]) => void;

const listeners = new Map<string, Set<KeyboardListener>>();

/**
 * Mirrors RN's Keyboard module. `remove()` genuinely unsubscribes, so a test can
 * assert that a hook cleaned up after itself rather than just that it called
 * something named `remove`.
 */
export const Keyboard = {
  addListener(event: string, callback: KeyboardListener) {
    let bucket = listeners.get(event);
    if (!bucket) {
      bucket = new Set();
      listeners.set(event, bucket);
    }
    bucket.add(callback);
    return {
      remove() {
        listeners.get(event)?.delete(callback);
      },
    };
  },
  dismiss() {},
};

/** Test-only: fire a keyboard event at everything currently subscribed to it. */
export function __emitKeyboardEvent(event: string, ...args: unknown[]): void {
  for (const callback of [...(listeners.get(event) ?? [])]) callback(...args);
}

/** Test-only: how many listeners are currently subscribed to `event`. */
export function __keyboardListenerCount(event: string): number {
  return listeners.get(event)?.size ?? 0;
}

/** Test-only: every event name that currently has at least one listener. */
export function __subscribedKeyboardEvents(): string[] {
  return [...listeners.entries()]
    .filter(([, bucket]) => bucket.size > 0)
    .map(([event]) => event)
    .sort();
}

export type AppStateStatus = "active" | "background" | "inactive" | "unknown" | "extension";
type AppStateListener = (status: AppStateStatus) => void;
const appStateListeners = new Set<AppStateListener>();

/**
 * Mirrors RN's AppState: `currentState` plus "change" subscriptions whose `remove()`
 * genuinely unsubscribes (PAD-396's flush-on-background hook is tested against it).
 */
export const AppState = {
  currentState: "active" as AppStateStatus,
  addEventListener(event: string, callback: AppStateListener) {
    if (event === "change") appStateListeners.add(callback);
    return {
      remove() {
        appStateListeners.delete(callback);
      },
    };
  },
};

/** Test-only: move the app to `status` and tell every subscriber. */
export function __emitAppState(status: AppStateStatus): void {
  AppState.currentState = status;
  for (const callback of [...appStateListeners]) callback(status);
}

/** Test-only: how many "change" subscribers AppState has. */
export function __appStateListenerCount(): number {
  return appStateListeners.size;
}

const announcements: string[] = [];

/** Mirrors RN's AccessibilityInfo.announceForAccessibility; what was announced is kept for tests. */
const focused: unknown[] = [];

export const AccessibilityInfo = {
  announceForAccessibility(message: string) {
    announcements.push(message);
  },
  /** Mirrors RN's setAccessibilityFocus; the tags it was given are kept for tests. */
  setAccessibilityFocus(tag: unknown) {
    focused.push(tag);
  },
};

/** Mirrors RN's findNodeHandle: the test renderer has no native tags, so every mounted ref answers 1. */
export function findNodeHandle(_node: unknown): number {
  return 1;
}

/** Test-only: how many times a screen reader's focus was moved. */
export function __accessibilityFocusCount(): number {
  return focused.length;
}

/** Test-only: what screen readers were told, in order (settings.save-on-change rule 2). */
export function __announcements(): string[] {
  return [...announcements];
}

/** Test-only: drop every listener and restore the default platform. */
export function __resetReactNativeMock(): void {
  listeners.clear();
  appStateListeners.clear();
  announcements.length = 0;
  focused.length = 0;
  scrollCalls.length = 0;
  AppState.currentState = "active";
  Platform.OS = "ios";
}

type BackListener = () => boolean | null | undefined;
const backListeners: BackListener[] = [];

/**
 * Mirrors RN's BackHandler: listeners run newest first and the first one that
 * returns true consumes the press. `remove()` genuinely unsubscribes.
 */
export const BackHandler = {
  addEventListener(_event: "hardwareBackPress", handler: BackListener) {
    backListeners.push(handler);
    return {
      remove() {
        const i = backListeners.indexOf(handler);
        if (i >= 0) backListeners.splice(i, 1);
      },
    };
  },
};

/** Test-only: press back; true when a listener consumed it. */
export function __emitHardwareBack(): boolean {
  for (const handler of [...backListeners].reverse()) if (handler()) return true;
  return false;
}

// ── Host primitives (PAD-393, B-156) ─────────────────────────────────────────
// Enough of RN's rendering surface for react-test-renderer to mount a component:
// each primitive renders a host element of its own name and forwards its props, so
// `testID`, `onPress`, `onChangeText` and `accessibilityState` can be found and
// driven from a test. Layout, style and className are accepted and ignored.
import { createElement, forwardRef, useImperativeHandle, useRef, type ReactNode } from "react";

type AnyProps = Record<string, unknown> & { children?: ReactNode };

function host(name: string) {
  const C = forwardRef<unknown, AnyProps>(function Host(props, ref) {
    return createElement(name, { ...props, ref });
  });
  C.displayName = name;
  return C;
}

export const View = host("View");
export const Text = host("Text");
const scrollCalls: unknown[] = [];

/** Test-only: the `scrollTo` calls the ScrollViews received, in order. */
export function __scrollToCalls(): unknown[] {
  return [...scrollCalls];
}

/**
 * A ScrollView whose ref answers `scrollTo` and `scrollToEnd`, so a test sees a screen move its content. A test that
 * mounts with `createNodeMock` for "ScrollView" (the calendar's day list) keeps its own node: the host element gets the
 * ref first, and the fake only stands in when the renderer gave it no node.
 */
export const ScrollView = forwardRef<unknown, AnyProps>(function ScrollView(props, ref) {
  const node = useRef<{ scrollTo?: unknown } | null>(null);
  useImperativeHandle(ref, () => {
    if (node.current && typeof node.current.scrollTo === "function") return node.current;
    return { scrollTo: (o: unknown) => void scrollCalls.push(o), scrollToEnd: () => undefined };
  }, []);
  return createElement("ScrollView", { ...props, ref: node });
});
ScrollView.displayName = "ScrollView";
// PAD-487: screens under a native header are mounted to read their keyboard offset.
export const KeyboardAvoidingView = host("KeyboardAvoidingView");
export const FlatList = host("FlatList");
export const TextInput = host("TextInput");
export const Pressable = host("Pressable");
export const TouchableOpacity = host("TouchableOpacity");
export const ActivityIndicator = host("ActivityIndicator");
/** RN's Switch, with the same contract a `@rn-primitives/switch` Root has: a role="switch"
 * host whose press calls `onValueChange` / `onCheckedChange` with the flipped value. */
export const Switch = forwardRef<unknown, AnyProps>(function Switch(props, ref) {
  const checked = (props.value ?? props.checked) as boolean | undefined;
  const flip = () => {
    (props.onValueChange as ((v: boolean) => void) | undefined)?.(!checked);
    (props.onCheckedChange as ((v: boolean) => void) | undefined)?.(!checked);
  };
  return createElement("Switch", { ...props, ref, role: "switch", "aria-checked": checked, onPress: flip });
});
export const Modal = host("Modal");
export const Image = host("Image");
const absoluteFillObject = { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 } as const;
export const StyleSheet = {
  create: (s: unknown) => s,
  flatten: (s: unknown) => s,
  hairlineWidth: 1,
  // As in RN 0.7x+: `absoluteFill` IS the object (a frozen one there).
  absoluteFill: absoluteFillObject,
  absoluteFillObject,
};
export const Dimensions = { get: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }) };
export const useWindowDimensions = () => ({ width: 390, height: 844, scale: 3, fontScale: 1 });
export const useColorScheme = () => "light" as const;
export const Animated = { View: host("Animated.View"), Text: host("Animated.Text"), Value: class { constructor(public v: number) {} interpolate() { return 0; } }, timing: () => ({ start: (cb?: () => void) => cb?.() }) };

export const Easing = { in: (f: unknown) => f, out: (f: unknown) => f, ease: 0 };
