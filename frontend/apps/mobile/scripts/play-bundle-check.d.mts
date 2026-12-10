export declare const PLAY_PAGE_SIZE: number;
export declare const PAGE_SIZE_ABIS: string[];
export declare const AD_ID_PERMISSION: string;
export declare function elfLoadAlignments(bytes: Uint8Array): number[];
export declare function supports16KbPages(bytes: Uint8Array): boolean;
export interface BundleManifest {
  package: string | null;
  versionCode: number | null;
  versionName: string | null;
  minSdk: number | null;
  targetSdk: number | null;
  permissions: string[];
}
export declare function readBundleManifest(bytes: Uint8Array): BundleManifest;
export declare function checkPlayBundle(input: {
  manifest: BundleManifest;
  libs: { path: string; bytes: Uint8Array }[];
  minTargetSdk: number;
}): { ok: boolean; problems: string[]; checkedLibs: number };
