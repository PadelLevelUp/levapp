/**
 * The toast item has a test id, so a Maestro flow can wait for it to be gone: it is a Pressable over the bottom of the
 * screen and swallows a tap on whatever is under it (flow 66: "Leave the waiting list" under "You joined the waiting list").
 */
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderNative } from "@/test/render-native";

vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("@rn-primitives/portal", () => ({ Portal: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

import { toast, ToastHost } from "./toast";

afterEach(() => vi.useRealTimers());

describe("toast item id", () => {
  it("a shown toast carries testID toast-item, and no id is left once it is gone", async () => {
    const ui = await renderNative(<ToastHost />);
    expect(ui.queryByTestId("toast-item")).toBeNull();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    toast.success("You joined the waiting list");
    await vi.advanceTimersByTimeAsync(50);
    expect(ui.queryByTestId("toast-item")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(4500);
    expect(ui.queryByTestId("toast-item")).toBeNull();
    ui.root.unmount();
  });
});

/** The messages of the toasts on screen, top to bottom. */
function shown(ui: Awaited<ReturnType<typeof renderNative>>): string[] {
  const textOf = (n: unknown): string =>
    typeof n === "string" ? n : ((n as { children?: unknown[] }).children ?? []).map(textOf).join("");
  return ui.root.root
    .findAll((n) => n.props?.testID === "toast-item" && typeof n.type === "string")
    .map((n) => textOf(n));
}

describe("the toast host queues past three and drops nothing (client.pull-to-refresh rule 7)", () => {
  it("[CLIENT-PULL-TO-REFRESH-11] [NOTIFICATIONS-CLASS-REMINDERS-MANUAL-8] four at once: three show, the fourth when the first leaves, for its full time", async () => {
    const ui = await renderNative(<ToastHost />);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    ["one", "two", "three", "four"].forEach((m) => toast.warning(m));
    await vi.advanceTimersByTimeAsync(50);
    expect(shown(ui)).toEqual(["one", "two", "three"]);
    await vi.advanceTimersByTimeAsync(3500);
    expect(shown(ui)).toEqual(["four"]);
    // Its 3.5 s count from when it appeared, not from when it was raised.
    await vi.advanceTimersByTimeAsync(3400);
    expect(shown(ui)).toEqual(["four"]);
    await vi.advanceTimersByTimeAsync(200);
    expect(shown(ui)).toEqual([]);
    ui.root.unmount();
  });

  it("[CLIENT-PULL-TO-REFRESH-11] seven at once all show in order, none lost", async () => {
    const ui = await renderNative(<ToastHost />);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const raised = ["a", "b", "c", "d", "e", "f", "g"];
    raised.forEach((m) => toast.success(m));
    const seen: string[] = [];
    for (let step = 0; step < 5; step++) {
      await vi.advanceTimersByTimeAsync(50);
      for (const m of shown(ui)) if (!seen.includes(m)) seen.push(m);
      await vi.advanceTimersByTimeAsync(3500);
    }
    expect(seen).toEqual(raised);
    expect(shown(ui)).toEqual([]);
    ui.root.unmount();
  });

  it("[CLIENT-PULL-TO-REFRESH-11] tapping a toast away shows the next at once", async () => {
    const ui = await renderNative(<ToastHost />);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    ["p", "q", "r", "s"].forEach((m) => toast.error(m));
    await vi.advanceTimersByTimeAsync(50);
    expect(shown(ui)).toEqual(["p", "q", "r"]);
    await ui.press("toast-item");
    await vi.advanceTimersByTimeAsync(10);
    expect(shown(ui)).toEqual(["q", "r", "s"]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(shown(ui)).toEqual([]);
    ui.root.unmount();
  });
});
