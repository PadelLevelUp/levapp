import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * mobile.release-build-target rule 3c: a release's pods come from the React Native prebuilt
 * tarballs. React Native 0.88 (Expo SDK 58) lists fmt, glog and RCT-Folly as facade pods in
 * prebuilt mode, so the old guard ("an fmt pod means from source", true on RN 0.81) refused every
 * SDK 58 release even when the cache was used (PAD-512, archive run of 2026-12-10).
 * scripts/check-prebuilt-pods.sh is the guard now; ios-release.sh runs it after pod install.
 */
const MOBILE = path.resolve(__dirname, "..", "..");
const CHECK = path.join(MOBILE, "scripts", "check-prebuilt-pods.sh");
const FIXTURES = path.join(__dirname, "__fixtures__");
const run = (lock: string) => spawnSync("bash", [CHECK, lock], { encoding: "utf8" });

describe("scripts/check-prebuilt-pods.sh", () => {
  it("passes the Podfile.lock an SDK 58 pod install from the 0.88.2 tarballs wrote (fmt is a facade there)", () => {
    const lock = path.join(FIXTURES, "sdk58-prebuilt.Podfile.lock");
    expect(fs.readFileSync(lock, "utf8")).toContain("- fmt (from `build/rndeps-facades/fmt`)");
    const r = run(lock);
    expect(r.status, r.stderr).toBe(0);
  });

  it("refuses a lock whose React Native pods come from source", () => {
    const r = run(path.join(FIXTURES, "sdk58-from-source.Podfile.lock"));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/GUARD FAILED/);
  });

  it("refuses a missing lock and one without React-Core-prebuilt", () => {
    expect(run("/nonexistent/Podfile.lock").status).toBe(1);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pods-"));
    const lock = path.join(dir, "Podfile.lock");
    fs.writeFileSync(
      lock,
      fs.readFileSync(path.join(FIXTURES, "sdk58-prebuilt.Podfile.lock"), "utf8").replace(/^ {2}- React-Core-prebuilt .*$/gm, ""),
    );
    expect(run(lock).status).toBe(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("ios-release.sh runs it after pod install, and no longer refuses on an fmt pod", () => {
    const text = fs.readFileSync(path.join(MOBILE, "scripts", "ios-release.sh"), "utf8");
    const guard = text.search(/^bash "\$MOBILE\/scripts\/check-prebuilt-pods\.sh" ios\/Podfile\.lock$/m);
    expect(guard).toBeGreaterThan(text.indexOf("pod install)"));
    expect(guard).toBeLessThan(text.indexOf("xcodebuild -workspace"));
    expect(text).not.toMatch(/grep -q "\^ {2}- fmt \("/);
  });
});
