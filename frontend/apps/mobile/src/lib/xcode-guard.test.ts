import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * mobile.release-build-target rule 3a: a release linked against the iOS 27 SDK (Xcode 27 and
 * later) must come from a project that adopts the UIScene lifecycle, or it crashes at launch on
 * iOS 27. `scripts/check-xcode.sh` passes Xcode 26.x, refuses an unreadable version, and under 27
 * or later reads the app's resolved config (before anything changes) or the prebuilt Info.plist
 * (`--plist`, after the prebuild). It is run for real here, against a stub `xcodebuild` on PATH.
 */
const MOBILE = path.resolve(__dirname, "..", "..");
const CHECK = path.join(MOBILE, "scripts", "check-xcode.sh");
const RELEASE = path.join(MOBILE, "scripts", "ios-release.sh");
const NODE_BIN = path.dirname(process.execPath);

const stubDirs: string[] = [];
afterAll(() => stubDirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function stubDir(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xcode-stub-"));
  stubDirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), body);
    fs.chmodSync(path.join(dir, name), 0o755);
  }
  return dir;
}

/**
 * Run the check with an `xcodebuild` that prints `versionOutput`. `npx`, when given, is a stub
 * that prints that JSON as the resolved config; otherwise the real npx (and the app's real
 * config) answers.
 */
function runCheck(versionOutput: string, opts: { args?: string[]; config?: unknown } = {}) {
  const files: Record<string, string> = {
    xcodebuild: `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(versionOutput)}\n`,
  };
  if (opts.config !== undefined) {
    files.npx = `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(opts.config)}\nJSON\n`;
  }
  const dir = stubDir(files);
  expect(fs.existsSync(CHECK), `cannot find ${CHECK}`).toBe(true);
  return spawnSync("bash", [CHECK, ...(opts.args ?? [])], {
    encoding: "utf8",
    // The stub dir first, then node (for npx and the config reader) and the system basics: the
    // real xcodebuild must not answer. NODE_ENV because the app types ProcessEnv with it as required.
    env: { NODE_ENV: "test", PATH: `${dir}:${NODE_BIN}:/usr/bin:/bin` },
  });
}

const SCENE = {
  UIApplicationSupportsMultipleScenes: false,
  UISceneConfigurations: {
    UIWindowSceneSessionRoleApplication: [
      { UISceneConfigurationName: "Default Configuration", UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).SceneDelegate" },
    ],
  },
};

function plist(withScene: boolean): string {
  const scene = withScene
    ? `<key>UIApplicationSceneManifest</key><dict><key>UISceneConfigurations</key><dict>` +
      `<key>UIWindowSceneSessionRoleApplication</key><array><dict>` +
      `<key>UISceneDelegateClassName</key><string>$(PRODUCT_MODULE_NAME).SceneDelegate</string>` +
      `</dict></array></dict></dict>`
    : "";
  const dir = stubDir({});
  const file = path.join(dir, "Info.plist");
  fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleName</key><string>LevApp</string>${scene}</dict></plist>\n`);
  return file;
}

describe("scripts/check-xcode.sh (rule 3a)", () => {
  it("[MOBILE-RELEASE-BUILD-TARGET-6] passes Xcode 26.6 without reading the config", () => {
    const r = runCheck("Xcode 26.6\nBuild version 17F113", { config: { ios: {} } });
    expect(r.status, r.stderr).toBe(0);
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] refuses Xcode 27.0 when the resolved Info.plist has no scene delegate, naming UIScene and DEVELOPER_DIR", () => {
    const r = runCheck("Xcode 27.0\nBuild version 27A266a", { config: { ios: { infoPlist: { CFBundleName: "LevApp" } } } });
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/UIScene/);
    expect(r.stderr).toMatch(/DEVELOPER_DIR/);
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] passes Xcode 27.0 when the resolved Info.plist declares a scene delegate", () => {
    const r = runCheck("Xcode 27.0\nBuild version 27A266a", { config: { ios: { infoPlist: { UIApplicationSceneManifest: SCENE } } } });
    expect(r.status, r.stderr).toBe(0);
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] refuses a later major without a scene delegate too", () => {
    expect(runCheck("Xcode 28.1\nBuild version 28B1", { config: { ios: {} } }).status).toBe(3);
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] refuses when the version cannot be read (fails closed)", () => {
    expect(runCheck("something unexpected", { config: { ios: { infoPlist: { UIApplicationSceneManifest: SCENE } } } }).status).toBe(3);
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] refuses when the config cannot be resolved (fails closed)", () => {
    const dir = stubDir({ npx: "#!/bin/sh\nexit 1\n" });
    const r = spawnSync("bash", [CHECK], {
      encoding: "utf8",
      env: { NODE_ENV: "test", PATH: `${stubDir({ xcodebuild: "#!/bin/sh\necho 'Xcode 27.2'\n" })}:${dir}:${NODE_BIN}:/usr/bin:/bin` },
    });
    expect(r.status).toBe(3);
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] the app itself (Expo SDK 58) passes under Xcode 27: its real resolved config adopts UIScene", () => {
    const r = runCheck("Xcode 27.2\nBuild version 27C1");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/adopts UIScene/);
  }, 60_000);

  it("[MOBILE-RELEASE-BUILD-TARGET-6] --plist: refuses a prebuilt Info.plist with no scene manifest under Xcode 27, passes one with it", () => {
    expect(runCheck("Xcode 27.0\nBuild version 27A266a", { args: ["--plist", plist(false)] }).status).toBe(3);
    const ok = runCheck("Xcode 27.0\nBuild version 27A266a", { args: ["--plist", plist(true)] });
    expect(ok.status, ok.stderr).toBe(0);
    expect(runCheck("Xcode 27.0\nBuild version 27A266a", { args: ["--plist", "/nonexistent/Info.plist"] }).status).toBe(3);
  });

  it("[MOBILE-RELEASE-BUILD-TARGET-6] --plist under Xcode 26.6 passes whatever the plist says", () => {
    expect(runCheck("Xcode 26.6\nBuild version 17F113", { args: ["--plist", plist(false)] }).status).toBe(0);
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
