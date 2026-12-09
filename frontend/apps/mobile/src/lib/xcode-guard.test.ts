import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * mobile.release-build-target rule 3a: a release linked against the iOS 27 SDK (Xcode 27 and
 * later) must come from a project that adopts the UIScene lifecycle, or it crashes at launch on
 * iOS 27. `scripts/check-xcode.sh` refuses an unreadable Xcode version before anything changes;
 * after the prebuild, `--plist` refuses an Info.plist with no scene delegate under 27 or later.
 * The manifest comes from SDK 58's prebuild template (no config plugin), so it cannot be read
 * before the prebuild. Run for real here, against a stub `xcodebuild` on PATH.
 */
const MOBILE = path.resolve(__dirname, "..", "..");
const CHECK = path.join(MOBILE, "scripts", "check-xcode.sh");
const RELEASE = path.join(MOBILE, "scripts", "ios-release.sh");
// The Info.plist `expo prebuild` wrote for this app on Expo SDK 58 (2026-12-09), copied verbatim: its
// template adopts UIScene. No template source is in node_modules to check it against for staleness:
// prebuild fetches expo-template-bare-minimum (58.0.38 here) from npm at prebuild time. Re-copy this
// file from ios/LevApp/Info.plist after an SDK upgrade.
const SDK58_PLIST = path.join(__dirname, "__fixtures__", "sdk58-prebuild.Info.plist");

const stubDirs: string[] = [];
afterAll(() => stubDirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xcode-stub-"));
  stubDirs.push(dir);
  return dir;
}

/** Run the check with an `xcodebuild` that prints `versionOutput`. */
function runCheck(versionOutput: string, args: string[] = []) {
  const dir = tmpDir();
  const stub = path.join(dir, "xcodebuild");
  fs.writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(versionOutput)}\n`);
  fs.chmodSync(stub, 0o755);
  expect(fs.existsSync(CHECK), `cannot find ${CHECK}`).toBe(true);
  return spawnSync("bash", [CHECK, ...args], {
    encoding: "utf8",
    // Only the stub dir and the system basics: the real xcodebuild must not answer.
    // NODE_ENV because the app types ProcessEnv with it as required.
    env: { NODE_ENV: "test", PATH: `${dir}:/usr/bin:/bin` },
  });
}

/** SDK 58's prebuilt Info.plist with the scene manifest cut out: what an SDK 54 prebuild wrote. */
function plistWithoutScene(): string {
  const text = fs.readFileSync(SDK58_PLIST, "utf8");
  const cut = text.replace(/\s*<key>UIApplicationSceneManifest<\/key>\s*<dict>[\s\S]*?<\/array>\s*<\/dict>\s*<\/dict>/, "");
  expect(cut).not.toContain("UIApplicationSceneManifest");
  expect(cut).toContain("<key>CFBundleURLTypes</key>");
  const file = path.join(tmpDir(), "Info.plist");
  fs.writeFileSync(file, cut);
  return file;
}

const XCODE_27 = "Xcode 27.0\nBuild version 27A266a";

describe("scripts/check-xcode.sh (rule 3a)", () => {
  it("[MOBILE-RELEASE-BUILD-TARGET-6] passes Xcode 26.6 before the prebuild", () => {
    const r = runCheck("Xcode 26.6\nBuild version 17F113");
    expect(r.status, r.stderr).toBe(0);
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] lets Xcode 27 past the first call, saying the scene check comes after the prebuild", () => {
    const r = runCheck(XCODE_27);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/prebuilt Info\.plist/);
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] refuses when the version cannot be read (fails closed)", () => {
    expect(runCheck("something unexpected").status).toBe(3);
    expect(runCheck("something unexpected", ["--plist", SDK58_PLIST]).status).toBe(3);
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] --plist under Xcode 27: passes SDK 58's prebuilt Info.plist (it declares a scene delegate)", () => {
    expect(fs.readFileSync(SDK58_PLIST, "utf8")).toContain("<key>UISceneDelegateClassName</key>");
    const r = runCheck(XCODE_27, ["--plist", SDK58_PLIST]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/adopts UIScene/);
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] --plist under Xcode 27: refuses a plist with no scene manifest, naming UIScene and DEVELOPER_DIR", () => {
    const r = runCheck(XCODE_27, ["--plist", plistWithoutScene()]);
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/UIScene/);
    expect(r.stderr).toMatch(/DEVELOPER_DIR/);
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] --plist refuses a later major too, and a missing plist", () => {
    expect(runCheck("Xcode 28.1\nBuild version 28B1", ["--plist", plistWithoutScene()]).status).toBe(3);
    expect(runCheck(XCODE_27, ["--plist", "/nonexistent/Info.plist"]).status).toBe(3);
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] --plist under Xcode 27 fails closed on an unreadable plist", () => {
    const file = path.join(tmpDir(), "Info.plist");
    fs.copyFileSync(SDK58_PLIST, file);
    fs.chmodSync(file, 0o000);
    try {
      // Root reads a 000 file anyway; the case only means something for an ordinary user.
      if (process.getuid?.() !== 0) expect(runCheck(XCODE_27, ["--plist", file]).status).toBe(3);
    } finally {
      fs.chmodSync(file, 0o644);
    }
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] --plist under Xcode 27 fails closed on a plist it cannot parse as XML (binary or empty)", () => {
    const binary = path.join(tmpDir(), "Info.plist");
    // A binary plist names its keys without <key> tags, so even one holding a manifest is refused.
    fs.writeFileSync(binary, Buffer.concat([Buffer.from("bplist00"), Buffer.from("UIApplicationSceneManifest UISceneDelegateClassName")]));
    expect(runCheck(XCODE_27, ["--plist", binary]).status).toBe(3);
    const empty = path.join(tmpDir(), "Info.plist");
    fs.writeFileSync(empty, "");
    expect(runCheck(XCODE_27, ["--plist", empty]).status).toBe(3);
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] --plist under Xcode 26.6 passes whatever the plist says", () => {
    expect(runCheck("Xcode 26.6\nBuild version 17F113", ["--plist", plistWithoutScene()]).status).toBe(0);
  });
});

describe("scripts/ios-release.sh runs the check (rule 3a)", () => {
  it("[MOBILE-RELEASE-BUILD-TARGET-6] calls check-xcode.sh before it edits app.json or prebuilds", () => {
    const text = fs.readFileSync(RELEASE, "utf8");
    // The invocation itself, anchored to its own line: the header comment also names the
    // script, and matching that would let a deleted or moved call pass.
    const check = text.search(/^bash "\$MOBILE\/scripts\/check-xcode\.sh"$/m);
    expect(check, "ios-release.sh never runs check-xcode.sh").toBeGreaterThan(-1);
    expect(check).toBeLessThan(text.indexOf("cp app.json"));
    expect(check).toBeLessThan(text.indexOf("npm run prebuild:ios"));
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] checks the prebuilt Info.plist after the prebuild and before pod install", () => {
    const text = fs.readFileSync(RELEASE, "utf8");
    const again = text.search(/^bash "\$MOBILE\/scripts\/check-xcode\.sh" --plist ios\/LevApp\/Info\.plist$/m);
    expect(again, "ios-release.sh never checks the prebuilt Info.plist").toBeGreaterThan(-1);
    expect(again).toBeGreaterThan(text.indexOf("npm run prebuild:ios"));
    expect(again).toBeLessThan(text.indexOf("pod install)"));
  });
});
