/**
 * calendar.student-blockers rule 28 (the owner's words of 20 Dec 2026): the coach's Yes/No on a student whose
 * removed block had marked them "Não vai" (CALENDAR-STUDENT-BLOCKERS-52), mirroring web's
 * `BlockReturnQuestion.tsx`. What to show is the shared `blockReturnBubble` (CSB-50).
 */
import { notificationEngineApi } from "@levelup/api";
import { blockReturnBubble, type BlockReturnMeta } from "@levelup/config";
import type { Message } from "@levelup/types";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { Pressable, View } from "react-native";

import { Text } from "@/components/ui/text";
import { toast } from "@/components/ui/toast";

export function BlockReturnQuestion({ message }: { message: Message }) {
  const { t } = useTranslation();
  const stored = (message.metadata as { blockReturn?: BlockReturnMeta } | null | undefined)?.blockReturn;
  const [answered, setAnswered] = React.useState<BlockReturnMeta | null>(null);
  const busy = React.useRef(false);
  const [pending, setPending] = React.useState(false);
  const meta = answered ?? stored;
  const bubble = blockReturnBubble(message.messageType, meta ? { blockReturn: meta } : null);
  if (bubble.kind === "none") return null;

  const answer = async (value: "yes" | "no") => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      const res = await notificationEngineApi.answerBlockReturnQuestion(Number(message.id), value);
      const titles = new Map((stored?.classes ?? []).map((c) => [c.lessonInstanceId, c.title]));
      setAnswered({
        state: res.state,
        answer: res.answer,
        classes: res.classes.map((c) => ({ ...c, title: titles.get(c.lessonInstanceId) ?? null })),
      });
    } catch {
      toast.error(t("messages.blockReturn.failed"));
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  if (bubble.kind === "ask") {
    return (
      <View className="mt-1.5 flex-row gap-2 self-start" testID="block-return-actions">
        <Pressable testID="block-return-yes" disabled={pending} onPress={() => answer("yes")}
          className="rounded-full bg-primary px-4 py-1.5" accessibilityRole="button">
          <Text className="text-sm font-medium text-primary-foreground">{t("messages.blockReturn.yes")}</Text>
        </Pressable>
        <Pressable testID="block-return-no" disabled={pending} onPress={() => answer("no")}
          className="rounded-full border border-border px-4 py-1.5" accessibilityRole="button">
          <Text className="text-sm font-medium">{t("messages.blockReturn.no")}</Text>
        </Pressable>
      </View>
    );
  }
  if (bubble.kind === "expired") {
    return (
      <View className="mt-1.5" testID="block-return-expired">
        <Text className="text-xs text-muted-foreground">{t("messages.blockReturn.expired")}</Text>
      </View>
    );
  }
  return (
    <View className="mt-1.5 gap-0.5" testID="block-return-outcome">
      {bubble.lines.map((line) => (
        <Text key={line.lessonInstanceId} testID={`block-return-outcome-${line.lessonInstanceId}`}
          className="text-xs text-muted-foreground">
          {`${line.label} — ${t(line.key)}`}
        </Text>
      ))}
    </View>
  );
}
