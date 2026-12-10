// PAD-355 (mobile.android-play-bundle rules 12 and 13): what Google Play requires of a bundle,
// read from the bundle itself. Pure functions; `verify-play-bundle.mjs` is the command.

/** The memory page size Google Play requires 64-bit native libraries to support (16 KB). */
export const PLAY_PAGE_SIZE = 16384;
/** The ABIs whose libraries must support it (32-bit ABIs are exempt). */
export const PAGE_SIZE_ABIS = ["arm64-v8a", "x86_64"];
export const AD_ID_PERMISSION = "com.google.android.gms.permission.AD_ID";

const PT_LOAD = 1;

/**
 * The alignment of every LOAD segment of a 64-bit little-endian ELF file.
 * Throws when the bytes are not such a file, so a library that cannot be read is never "fine".
 */
export function elfLoadAlignments(bytes) {
  const b = Buffer.from(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, bytes.byteLength ?? bytes.length);
  if (b.length < 64 || b.readUInt32BE(0) !== 0x7f454c46) throw new Error("not an ELF file");
  if (b[4] !== 2 || b[5] !== 1) throw new Error("not a 64-bit little-endian ELF file");
  const phoff = Number(b.readBigUInt64LE(0x20));
  const phentsize = b.readUInt16LE(0x36);
  const phnum = b.readUInt16LE(0x38);
  if (phentsize < 56 || phoff + phentsize * phnum > b.length) throw new Error("ELF program headers out of range");
  const aligns = [];
  for (let i = 0; i < phnum; i++) {
    const at = phoff + i * phentsize;
    if (b.readUInt32LE(at) === PT_LOAD) aligns.push(Number(b.readBigUInt64LE(at + 48)));
  }
  if (aligns.length === 0) throw new Error("ELF file has no LOAD segment");
  return aligns;
}

/** True when every LOAD segment is aligned to a multiple of the 16 KB page. */
export function supports16KbPages(bytes) {
  return elfLoadAlignments(bytes).every((a) => a >= PLAY_PAGE_SIZE && a % PLAY_PAGE_SIZE === 0);
}

// --- the bundle's manifest (aapt2's protobuf XmlNode, base/manifest/AndroidManifest.xml) ---

function readVarint(b, pos) {
  let result = 0n;
  let shift = 0n;
  for (;;) {
    if (pos >= b.length) throw new Error("protobuf: varint runs past the end");
    const byte = b[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [result, pos];
    shift += 7n;
  }
}

/** One level of protobuf fields: [{ field, wire, value }], value a Buffer for length-delimited fields. */
function fields(b) {
  const out = [];
  let pos = 0;
  while (pos < b.length) {
    let key;
    [key, pos] = readVarint(b, pos);
    const field = Number(key >> 3n);
    const wire = Number(key & 7n);
    if (wire === 0) {
      let v;
      [v, pos] = readVarint(b, pos);
      out.push({ field, wire, value: v });
    } else if (wire === 2) {
      let len;
      [len, pos] = readVarint(b, pos);
      const end = pos + Number(len);
      if (end > b.length) throw new Error("protobuf: field runs past the end");
      out.push({ field, wire, value: b.subarray(pos, end) });
      pos = end;
    } else if (wire === 1) pos += 8;
    else if (wire === 5) pos += 4;
    else throw new Error(`protobuf: unsupported wire type ${wire}`);
  }
  return out;
}

// XmlNode { element = 1 }  XmlElement { name = 3, attribute = 4, child = 5 }  XmlAttribute { name = 2, value = 3 }
function element(nodeBytes) {
  const el = fields(nodeBytes).find((f) => f.field === 1 && f.wire === 2);
  if (!el) return null;
  const parts = fields(el.value);
  const attrs = {};
  for (const a of parts.filter((f) => f.field === 4 && f.wire === 2)) {
    const af = fields(a.value);
    const name = af.find((f) => f.field === 2 && f.wire === 2)?.value.toString("utf8");
    const value = af.find((f) => f.field === 3 && f.wire === 2)?.value.toString("utf8") ?? "";
    if (name) attrs[name] = value;
  }
  return {
    name: parts.find((f) => f.field === 3 && f.wire === 2)?.value.toString("utf8") ?? "",
    attrs,
    children: parts.filter((f) => f.field === 5 && f.wire === 2).map((c) => element(c.value)).filter(Boolean),
  };
}

/** What Play reads from the bundle's manifest: package, version, SDK levels and permissions. */
export function readBundleManifest(bytes) {
  const root = element(Buffer.from(bytes));
  if (!root || root.name !== "manifest") throw new Error("the bundle manifest has no <manifest> root");
  const sdk = root.children.find((c) => c.name === "uses-sdk");
  const num = (v) => (v !== undefined && /^[0-9]+$/.test(v) ? Number(v) : null);
  return {
    package: root.attrs.package ?? null,
    versionCode: num(root.attrs.versionCode),
    versionName: root.attrs.versionName ?? null,
    minSdk: num(sdk?.attrs.minSdkVersion),
    targetSdk: num(sdk?.attrs.targetSdkVersion),
    permissions: root.children.filter((c) => c.name === "uses-permission").map((c) => c.attrs.name).filter(Boolean),
  };
}

/**
 * The Play requirements a bundle must meet. `libs` is [{ path, bytes }] for the bundle's native
 * libraries (path like "base/lib/arm64-v8a/libfoo.so").
 */
export function checkPlayBundle({ manifest, libs, minTargetSdk }) {
  const problems = [];
  if (manifest.targetSdk === null) problems.push("the manifest names no targetSdkVersion");
  else if (manifest.targetSdk < minTargetSdk)
    problems.push(`targetSdkVersion is ${manifest.targetSdk}; Google Play requires at least ${minTargetSdk}`);
  if (manifest.permissions.includes(AD_ID_PERMISSION))
    problems.push(`the manifest asks for ${AD_ID_PERMISSION}; the Play declaration says the app uses no advertising ID`);
  const checked = libs.filter((l) => PAGE_SIZE_ABIS.some((abi) => l.path.includes(`/lib/${abi}/`)));
  for (const abi of PAGE_SIZE_ABIS)
    if (!checked.some((l) => l.path.includes(`/lib/${abi}/`))) problems.push(`the bundle has no ${abi} libraries`);
  for (const l of checked) {
    try {
      if (!supports16KbPages(l.bytes)) problems.push(`${l.path} is not aligned for 16 KB pages (LOAD align ${elfLoadAlignments(l.bytes).join(", ")})`);
    } catch (e) {
      problems.push(`${l.path}: ${e.message}`);
    }
  }
  return { ok: problems.length === 0, problems, checkedLibs: checked.length };
}
