import { useDashboard } from "@levelup/hooks";
import { COACH_DASHBOARD_ID } from "@levelup/types";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl, ScrollView, View } from "react-native";
import { ErrorState } from "@/components/error-state";
import { Screen } from "@/components/screen";
import { launchMark } from "@/lib/launch-timeline";
import { Skeleton } from "@/components/ui/skeleton";
import { Text } from "@/components/ui/text";
import { useAuth } from "@/auth/AuthContext";
import { CoachDashboard } from "@/features/dashboard/CoachDashboard";
import { EmailPromptBanner } from "@/features/dashboard/email-prompt-banner";
import { StudentDashboard } from "@/features/dashboard/StudentDashboard";
import { useDashboardWindow } from "@/features/dashboard/use-dashboard-window";

export default function DashboardScreen() {
  // PAD-587: the measurement's last milestone.
  React.useEffect(() => launchMark("dashboard-mounted"), []);
  const { t } = useTranslation();
  const { user } = useAuth();
  // Same window the web dashboard uses: today's local midnight → +30 days. Day-stable, so the
  // setup guide (PAD-839: card, steps, avatar ring) reads this same cache entry.
  const range = useDashboardWindow();

  const { data, isPending, isError, refetch, isRefetching } =
    useDashboard(range);

  return (
    <Screen testID="screen-dashboard">
      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-4 p-4 pb-8"
        refreshControl={
          <RefreshControl
            refreshing={!isPending && isRefetching}
            onRefresh={async () => {
              await refetch();
            }}
          />
        }
      >
        {/* No in-screen title. "Dashboard" belongs to the navigation alone, and
            the navy app bar carries the greeting + date as the orientation
            instead — see app/(tabs)/_layout.tsx. */}
        {isError ? (
          <ErrorState
            message={t("dashboard.failedToLoad")}
            onRetry={() => refetch()}
            className="py-16"
          />
        ) : isPending ? (
          <View className="gap-4">
            <View className="flex-row gap-3">
              <Skeleton className="h-24 flex-1" />
              <Skeleton className="h-24 flex-1" />
            </View>
            <View className="flex-row gap-3">
              <Skeleton className="h-24 flex-1" />
              <Skeleton className="h-24 flex-1" />
            </View>
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-40 w-full" />
          </View>
        ) : data?.id === COACH_DASHBOARD_ID ? (
          // The payload id is the switch (dashboard.blocks rule 3b): both
          // homes share block types, so sniffing them would be a guess.
          <>
            {/* PAD-482 (auth.email-verification rule 14): above the coach home, never a hold. */}
            <EmailPromptBanner user={user} />
            <CoachDashboard blocks={data.blocks} />
          </>
        ) : (
          <StudentDashboard blocks={data?.blocks ?? []} />
        )}
      </ScrollView>
    </Screen>
  );
}
