import { beforeEach, describe, expect, it, vi } from "vitest";

const order: string[] = [];
let finishWrite: () => void = () => {};

vi.mock("expo-file-system", () => ({
  Paths: { cache: "/cache" },
  File: class {
    uri = "file:///cache/presences.csv";
    create() {
      order.push("create");
    }
    write(content: string) {
      order.push(`write:${content}`);
      // expo-file-system 58: `write` resolves later (it is async since 58.0.0).
      return new Promise<void>((resolve) => {
        finishWrite = () => {
          order.push("written");
          resolve();
        };
      });
    }
  },
}));

vi.mock("react-native", () => ({
  Share: {
    share: vi.fn(async (content: { url: string }) => {
      order.push(`share:${content.url}`);
    }),
  },
}));

import { sharePresencesCsv } from "./csv-share";

describe("sharePresencesCsv (PAD-166) on expo-file-system 58", () => {
  beforeEach(() => {
    order.length = 0;
  });

  it("[ATTENDANCE-VALIDATION-18] opens the share sheet only once the file is written", async () => {
    const done = sharePresencesCsv({ csv: "a;b", fileName: "presences.csv", title: "Presences" });
    await Promise.resolve();
    expect(order).toEqual(["create", "write:a;b"]);
    finishWrite();
    await done;
    expect(order).toEqual(["create", "write:a;b", "written", "share:file:///cache/presences.csv"]);
  });
});
