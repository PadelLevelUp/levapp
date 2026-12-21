/**
 * calendar.student-blockers rule 28: the coach's Yes/No question about a student's block marks, in the web chat
 * bubble. Asserted by test id; `t` returns the key.
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Message } from "@/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const answerBlockReturnQuestion = vi.hoisted(() => vi.fn());
vi.mock("@/api/notificationEngine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  answerBlockReturnQuestion,
}));

import { MessageBubble } from "./MessageBubble";

const noop = () => undefined;

function question(): Message {
  return {
    id: "9",
    senderId: 99,
    content: "Ana removeu uma indisponibilidade…",
    timestamp: "2026-12-01T10:00:00Z",
    isRead: true,
    messageType: "block_return_question",
    metadata: {
      blockReturn: {
        state: "open",
        answer: null,
        classes: [
          { lessonInstanceId: 1, start: "2099-12-02T19:00:00", title: "Treino A", outcome: null },
          { lessonInstanceId: 2, start: "2099-12-03T19:00:00", title: "Treino B", outcome: null },
        ],
      },
    },
  } as Message;
}

describe("the block-return question (rule 28)", () => {
  it("[CALENDAR-STUDENT-BLOCKERS-51] Sim answers and the outcome replaces the buttons", async () => {
    answerBlockReturnQuestion.mockResolvedValue({
      messageId: 9, state: "answered", answer: "yes", duplicate: false,
      classes: [
        { lessonInstanceId: 1, start: "2099-12-02T19:00:00", outcome: "restored" },
        { lessonInstanceId: 2, start: "2099-12-03T19:00:00", outcome: "kept_full" },
      ],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <MessageBubble message={question()} isMine={false} userId={1} participantName="Assistente"
            onReply={noop} onEdit={noop} onDelete={noop} onReaction={noop} />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("block-return-yes")).toBeTruthy();
    expect(screen.getByTestId("block-return-no")).toBeTruthy();
    fireEvent.click(screen.getByTestId("block-return-yes"));

    await waitFor(() => expect(screen.getByTestId("block-return-outcome")).toBeTruthy());
    expect(answerBlockReturnQuestion).toHaveBeenCalledWith(9, "yes");
    expect(screen.queryByTestId("block-return-actions")).toBeNull();
    expect(screen.getByTestId("block-return-outcome-1").textContent).toContain("messages.blockReturn.restored");
    expect(screen.getByTestId("block-return-outcome-2").textContent).toContain("messages.blockReturn.keptFull");
    expect(screen.getByTestId("block-return-outcome-1").textContent).toContain("Treino A");
  });
});
