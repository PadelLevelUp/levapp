import * as React from "react";
// Must be the first import (react-native-gesture-handler setup requirement).
import "react-native-gesture-handler";
// PAD-587: the launch clock starts with the first app module. It may sit this early only because
// launch-timeline imports nothing from React Native; the gesture-handler rule above still holds
// for every module that does.
import { launchMark } from "@/lib/launch-timeline";
import "../global.css";

import { PortalHost } from "@rn-primitives/portal";
import {
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
} from "@expo-google-fonts/plus-jakarta-sans";
import { Poppins_600SemiBold, Poppins_700Bold } from "@expo-google-fonts/poppins";
import { queryClientDefaultOptions } from "@levelup/hooks";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { LogBox, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { KEYBOARD_SCREENS, rootContentBottomPadding } from "@/lib/bottom-inset";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { AuthProvider, startSessionRestore } from "@/auth/AuthContext";
import { LaunchAnimation } from "@/components/brand/LaunchAnimation";
import { PushTapRouter } from "@/components/PushTapRouter";
import { ToastHost } from "@/components/ui/toast";
import { useAppStateFocus } from "@/hooks/useAppStateFocus";
import { useFirstScreenReady } from "@/lib/first-screen-ready";
import { LAUNCH_RELEASE_GRACE_MS, overlayMayRelease } from "@/lib/launch-overlay";
import { usePushNotificationRouting } from "@/hooks/usePushNotificationRouting";

// Known-noisy RN Animated warning; its LogBox toast covers the tab bar and
// breaks taps (both for users of dev builds and for UI automation).
LogBox.ignoreLogs([
  "Sending `onAnimatedValueUpdate` with no listeners registered",
  // PAD-512: React Native 0.88 deprecates ImageBackground, and NativeWind's runtime
  // (react-native-css-interop) touches it at startup. Our own code does not use ImageBackground.
  "ImageBackground is deprecated",
  // PAD-512: on RN 0.88 a warning that is not ignored when it fires raises this separate toast
  // (LogBoxData's Fusebox "warnings moved to the debugger" notice) over the tab bar, and it
  // swallows taps. NativeWind's JSX runtime is the first import of this file, so its warning fires
  // before the line above is registered; ignoring the notice clears it on the recheck that
  // ignoreLogs runs. Warnings still print in Metro and the debugger.
  "Open debugger to view warnings",
]);

// Registers the API singleton (initApi) before anything uses getApi().
import "@/lib/api";
// i18next init (side effect) — must run before any screen calls useTranslation().
import "@/lib/i18n";
import { bindSessionCache } from "@/auth/session-cache";

// PAD-587: the session restore (keychain, /auth/me) starts now, in parallel with the fonts,
// instead of after the root has rendered. The provider awaits the same promise and handles its
// error; the catch here only keeps a rejection from surfacing as an unhandled warning.
void startSessionRestore().catch(() => undefined);

// Keep the native splash up until the JS launch animation is on screen —
// otherwise there is a white frame between the two.
void SplashScreen.preventAutoHideAsync().catch(() => {});

const queryClient = new QueryClient({ defaultOptions: queryClientDefaultOptions });
// auth.logout rule 6 (PAD-716): sign-out, a 401 and sign-in empty this cache.
bindSessionCache(queryClient);

export default function RootLayout() {
  usePushNotificationRouting();
  // Lets React Query treat a foreground return as a focus event, so data that
  // went stale while iOS had the app suspended refetches on resume.
  useAppStateFocus();
  const [showLaunch, setShowLaunch] = React.useState(true);

  // Poppins carries display (titles, hero numbers); Plus Jakarta Sans carries
  // everything else. Only the weights the system uses are bundled.
  const [fontsLoaded, fontError] = useFonts({
    Poppins_600SemiBold,
    Poppins_700Bold,
    PlusJakartaSans_400Regular,
    PlusJakartaSans_500Medium,
    PlusJakartaSans_600SemiBold,
    PlusJakartaSans_700Bold,
  });

  // Render nothing until the faces resolve, so text does not paint in the
  // system font and reflow. A font ERROR must not block the app, though —
  // falling back to system type beats a permanently blank screen.
  React.useEffect(() => {
    if (fontsLoaded || fontError) {
      launchMark("fonts-ready");
      void SplashScreen.hideAsync().catch(() => {});
    }
  }, [fontsLoaded, fontError]);

  // PAD-587: the overlay ends at the earlier of its own animation and "first screen ready" plus
  // a short grace — never before the fonts (launch-overlay.ts). `release` tells the animation to
  // run its final fade now and to stop catching touches.
  const fontsReady = !!(fontsLoaded || fontError);
  // PAD-730: on Android (edge-to-edge) every screen's content ends above the navigation bar; the
  // tab navigator (its bar takes the inset) and the screens that manage the keyboard are excluded.
  const contentBottom = rootContentBottomPadding(Platform.OS, useSafeAreaInsets().bottom);
  const firstScreenReady = useFirstScreenReady();
  React.useEffect(() => {
    if (firstScreenReady) launchMark("first-screen-ready");
  }, [firstScreenReady]);
  const [release, setRelease] = React.useState(false);
  React.useEffect(() => {
    if (release || !showLaunch || !overlayMayRelease({ fontsReady, firstScreenReady })) return;
    const timer = setTimeout(() => setRelease(true), LAUNCH_RELEASE_GRACE_MS);
    return () => clearTimeout(timer);
  }, [fontsReady, firstScreenReady, release, showLaunch]);

  if (!fontsLoaded && !fontError) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <Stack screenOptions={{ headerShown: false, contentStyle: { paddingBottom: contentBottom } }}>
            <Stack.Screen name="index" />
            <Stack.Screen name="(tabs)" options={{ contentStyle: { paddingBottom: 0 } }} />
            {KEYBOARD_SCREENS.map((name) => (
              <Stack.Screen key={name} name={name} options={{ contentStyle: { paddingBottom: 0 } }} />
            ))}
          </Stack>
          <PushTapRouter />
          <PortalHost />
          <ToastHost />
          <StatusBar style="light" />
          {showLaunch ? (
            <LaunchAnimation
              release={release}
              onDone={() => {
                launchMark("overlay-gone");
                setShowLaunch(false);
              }}
            />
          ) : null}
        </AuthProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
