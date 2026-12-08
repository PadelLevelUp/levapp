import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PresenceCharts } from "./PresenceCharts";

// jsdom has no layout, so Recharts draws nothing. The line chart is replaced by a list of the
// points it was handed, which is what the chart would plot, in the order it would plot them.
vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>();
  return {
    ...actual,
    LineChart: ({ data }: { data: { label: string; presences: number }[] }) => (
      <ul data-testid="trend-points">
        {data.map((point, i) => (
          <li key={i} data-value={point.presences}>
            {point.label}
          </li>
        ))}
      </ul>
    ),
  };
});
vi.mock("@/components/ui/chart", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/chart")>();
  return { ...actual, ChartContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div> };
});

describe("PresenceCharts trend", () => {
  it("[ATTENDANCE-VALIDATION-79] draws only the buckets it is given, labelled by date", () => {
    render(
      <PresenceCharts
        players={[]}
        trend={[
          { start: "2026-09-03", count: 2 },
          { start: "2026-09-04", count: 0 },
          { start: "2026-09-14", count: 3 },
          { start: "2026-09-15", count: 1 },
        ]}
        granularity="day"
      />
    );

    const points = screen.getByTestId("trend-points").querySelectorAll("li");
    expect(points).toHaveLength(4);
    expect([...points].map((p) => p.getAttribute("data-value"))).toEqual(["2", "0", "3", "1"]);
    const labels = [...points].map((p) => p.textContent ?? "");
    expect(labels[0]).toMatch(/3/);
    expect(labels[1]).toMatch(/4/);
    expect(labels[2]).toMatch(/14/);
    expect(labels[3]).toMatch(/15/);
    expect(new Set(labels).size).toBe(4);
  });
});
