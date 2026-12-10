import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * client.route-loading rule 8: scripts/check-entry-budget.mjs fails a first download above the
 * budget. Runs the real script against a built-looking dist whose entry is random bytes (gzip
 * cannot shrink them, so the gzip total is the raw size plus a few bytes per file).
 */
const script = path.resolve(__dirname, "..", "..", "scripts", "check-entry-budget.mjs");
const dirs: string[] = [];

function dist(entryKb: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), "entry-budget-"));
  dirs.push(dir);
  mkdirSync(path.join(dir, ".vite"), { recursive: true });
  mkdirSync(path.join(dir, "assets"));
  // Two chunks, each under the 500 kB raw limit, the second a static import of the entry.
  const half = Math.round((entryKb * 1000) / 2);
  writeFileSync(path.join(dir, "assets", "index.js"), randomBytes(half));
  writeFileSync(path.join(dir, "assets", "vendor.js"), randomBytes(half));
  writeFileSync(path.join(dir, "assets", "lazy.js"), randomBytes(100_000));
  const manifest = {
    "index.html": { file: "assets/index.js", isEntry: true, imports: ["_vendor"], dynamicImports: ["lazy"] },
    _vendor: { file: "assets/vendor.js" },
    lazy: { file: "assets/lazy.js" },
  };
  writeFileSync(path.join(dir, ".vite", "manifest.json"), JSON.stringify(manifest));
  return dir;
}

function run(dir: string): { code: number; out: string } {
  try {
    return { code: 0, out: execFileSync(process.execPath, [script, dir], { encoding: "utf8", stdio: "pipe" }) };
  } catch (error) {
    const e = error as { status: number; stdout: string; stderr: string };
    return { code: e.status, out: e.stdout + e.stderr };
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("check-entry-budget", () => {
  // 330 kB is the owner's decision (2026-12-10, PAD-512), not a provisional limit.
  it("[CLIENT-ROUTE-LOADING-6] passes a 326 kB gzip first download (React 19.3's entry) under the 330 kB budget", () => {
    const { code, out } = run(dist(326));
    expect(out).toContain("(budget 330 kB)");
    expect(out).toContain("check-entry-budget: ok");
    expect(code).toBe(0);
  });

  it("[CLIENT-ROUTE-LOADING-6] fails a first download above 330 kB, lazy chunks not counted", () => {
    const { code, out } = run(dist(331));
    expect(out).toMatch(/entry total: 331\.\d\d kB gzip/);
    expect(out).toContain("check-entry-budget: FAILED");
    expect(code).toBe(1);
  });
});
