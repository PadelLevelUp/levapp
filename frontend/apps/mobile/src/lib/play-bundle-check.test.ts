import { describe, expect, it } from "vitest";
import {
  AD_ID_PERMISSION,
  checkPlayBundle,
  elfLoadAlignments,
  readBundleManifest,
  supports16KbPages,
} from "../../scripts/play-bundle-check.mjs";

/** A minimal 64-bit little-endian ELF file with one program header per entry of `segments`. */
function elf(segments: { type: number; align: number }[]): Uint8Array {
  const b = Buffer.alloc(64 + 56 * segments.length);
  b.writeUInt32BE(0x7f454c46, 0);
  b[4] = 2; // 64-bit
  b[5] = 1; // little-endian
  b.writeBigUInt64LE(64n, 0x20); // e_phoff
  b.writeUInt16LE(56, 0x36); // e_phentsize
  b.writeUInt16LE(segments.length, 0x38); // e_phnum
  segments.forEach((s, i) => {
    b.writeUInt32LE(s.type, 64 + i * 56);
    b.writeBigUInt64LE(BigInt(s.align), 64 + i * 56 + 48);
  });
  return b;
}

// aapt2's protobuf XML, written by hand: enough of Resources.proto's XmlNode to make a manifest.
function varint(n: number): Buffer {
  const out: number[] = [];
  let v = n;
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return Buffer.from(out);
}
const bytesField = (field: number, body: Buffer | string) => {
  const b = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  return Buffer.concat([varint((field << 3) | 2), varint(b.length), b]);
};
const attr = (name: string, value: string) =>
  bytesField(4, Buffer.concat([bytesField(1, "http://schemas.android.com/apk/res/android"), bytesField(2, name), bytesField(3, value)]));
const node = (name: string, attrs: Buffer[], children: Buffer[] = []) =>
  bytesField(1, Buffer.concat([bytesField(3, name), ...attrs, ...children.map((c) => bytesField(5, c))]));

function manifest(targetSdk: string | null, permissions: string[]): Uint8Array {
  return node(
    "manifest",
    [attr("versionCode", "7"), attr("versionName", "1.3.7"), attr("package", "com.example.app")],
    [
      node("uses-sdk", [attr("minSdkVersion", "24"), ...(targetSdk === null ? [] : [attr("targetSdkVersion", targetSdk)])]),
      ...permissions.map((p) => node("uses-permission", [attr("name", p)])),
      node("application", [attr("label", "x")], [node("activity", [attr("name", ".Main")])]),
    ],
  );
}

const LOAD = 1;
const good = { path: "base/lib/arm64-v8a/liba.so", bytes: elf([{ type: LOAD, align: 16384 }]) };
const goodX86 = { path: "base/lib/x86_64/liba.so", bytes: elf([{ type: LOAD, align: 16384 }]) };

describe("the Play bundle check (mobile.android-play-bundle)", () => {
  it("[MOBILE-ANDROID-PLAY-BUNDLE-9] reads the alignment of LOAD segments only, and refuses what is not a 64-bit ELF file", () => {
    expect(elfLoadAlignments(elf([{ type: 6, align: 8 }, { type: LOAD, align: 16384 }, { type: LOAD, align: 65536 }]))).toEqual([16384, 65536]);
    expect(supports16KbPages(elf([{ type: LOAD, align: 16384 }, { type: LOAD, align: 65536 }]))).toBe(true);
    expect(supports16KbPages(elf([{ type: LOAD, align: 16384 }, { type: LOAD, align: 4096 }]))).toBe(false);
    expect(() => elfLoadAlignments(Buffer.from("not a library at all, just some text that is long enough to pass the size test"))).toThrow(/not an ELF/);
    const thirtyTwoBit = Buffer.from(elf([{ type: LOAD, align: 16384 }]));
    thirtyTwoBit[4] = 1;
    expect(() => elfLoadAlignments(thirtyTwoBit)).toThrow(/64-bit/);
    expect(() => elfLoadAlignments(elf([{ type: 6, align: 8 }]))).toThrow(/no LOAD/);
  });

  it("[MOBILE-ANDROID-PLAY-BUNDLE-8] reads package, version, SDK levels and permissions from the bundle's manifest", () => {
    expect(readBundleManifest(manifest("36", ["android.permission.INTERNET", "android.permission.VIBRATE"]))).toEqual({
      package: "com.example.app",
      versionCode: 7,
      versionName: "1.3.7",
      minSdk: 24,
      targetSdk: 36,
      permissions: ["android.permission.INTERNET", "android.permission.VIBRATE"],
    });
    expect(() => readBundleManifest(node("application", []))).toThrow(/<manifest>/);
  });

  it("[MOBILE-ANDROID-PLAY-BUNDLE-8] passes a bundle at the required target with no advertising ID and aligned libraries", () => {
    const r = checkPlayBundle({ manifest: readBundleManifest(manifest("36", ["android.permission.INTERNET"])), libs: [good, goodX86], minTargetSdk: 36 });
    expect(r).toEqual({ ok: true, problems: [], checkedLibs: 2 });
  });

  it("[MOBILE-ANDROID-PLAY-BUNDLE-8] fails a target below the requirement, a missing target, and the advertising ID permission", () => {
    const libs = [good, goodX86];
    expect(checkPlayBundle({ manifest: readBundleManifest(manifest("35", [])), libs, minTargetSdk: 36 }).problems).toEqual([
      "targetSdkVersion is 35; Google Play requires at least 36",
    ]);
    expect(checkPlayBundle({ manifest: readBundleManifest(manifest(null, [])), libs, minTargetSdk: 36 }).ok).toBe(false);
    const adId = checkPlayBundle({ manifest: readBundleManifest(manifest("36", [AD_ID_PERMISSION])), libs, minTargetSdk: 36 });
    expect(adId.ok).toBe(false);
    expect(adId.problems[0]).toContain(AD_ID_PERMISSION);
  });

  it("[MOBILE-ANDROID-PLAY-BUNDLE-9] fails a 64-bit library aligned to 4 KB, ignores 32-bit ABIs, and fails when a 64-bit ABI is missing or unreadable", () => {
    const m = readBundleManifest(manifest("36", []));
    const small = { path: "base/lib/arm64-v8a/libold.so", bytes: elf([{ type: LOAD, align: 4096 }]) };
    const thirtyTwo = { path: "base/lib/armeabi-v7a/libold.so", bytes: elf([{ type: LOAD, align: 4096 }]) };
    const bad = checkPlayBundle({ manifest: m, libs: [good, goodX86, small, thirtyTwo], minTargetSdk: 36 });
    expect(bad.ok).toBe(false);
    expect(bad.problems).toHaveLength(1);
    expect(bad.problems[0]).toContain("base/lib/arm64-v8a/libold.so");
    expect(checkPlayBundle({ manifest: m, libs: [good, goodX86, thirtyTwo], minTargetSdk: 36 }).ok).toBe(true);
    expect(checkPlayBundle({ manifest: m, libs: [good], minTargetSdk: 36 }).problems).toEqual(["the bundle has no x86_64 libraries"]);
    const junk = { path: "base/lib/x86_64/libjunk.so", bytes: Buffer.from("x".repeat(80)) };
    expect(checkPlayBundle({ manifest: m, libs: [good, junk], minTargetSdk: 36 }).problems[0]).toContain("libjunk.so: not an ELF file");
  });
});
