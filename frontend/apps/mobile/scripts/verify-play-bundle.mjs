#!/usr/bin/env node
// Usage: node scripts/verify-play-bundle.mjs <dir with the unzipped .aab> <min target SDK>
// Exits 1 unless the bundle meets Google Play's requirements (PAD-355, mobile.android-play-bundle).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { checkPlayBundle, readBundleManifest } from "./play-bundle-check.mjs";

const [dir, minTarget] = process.argv.slice(2);
if (!dir || !/^[0-9]+$/.test(minTarget ?? "")) {
  console.error("usage: verify-play-bundle.mjs <unzipped aab dir> <min target SDK>");
  process.exit(2);
}
const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
const manifest = readBundleManifest(readFileSync(join(dir, "base", "manifest", "AndroidManifest.xml")));
const libs = walk(join(dir, "base", "lib"))
  .filter((p) => p.endsWith(".so"))
  .map((p) => ({ path: relative(dir, p).split("\\").join("/"), bytes: readFileSync(p) }));
const { ok, problems, checkedLibs } = checkPlayBundle({ manifest, libs, minTargetSdk: Number(minTarget) });
console.log(`package ${manifest.package}, version ${manifest.versionName} (${manifest.versionCode}), minSdk ${manifest.minSdk}, targetSdk ${manifest.targetSdk}`);
console.log(`permissions: ${manifest.permissions.join(", ") || "none"}`);
if (!ok) {
  console.error("PLAY BUNDLE CHECK FAILED:");
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`PLAY BUNDLE CHECK PASSED: targetSdk >= ${minTarget}, no advertising ID permission, ${checkedLibs} 64-bit libraries aligned for 16 KB pages`);
