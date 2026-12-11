/**
 * PAD-467 (mobile.release-build-target rule 3b): the pure half of `with-pod-deployment-floor`.
 *
 * Xcode 27 rejects a pod whose deployment target is below the iOS 27 SDK's range (15.0+): on
 * 2026-09-29 `ReachabilitySwift` (12.0, via expo-updates) and `RNSVG` (12.4) failed the build.
 * Xcode 26 only warned. At the end of the Podfile's `post_install`, every pod build configuration below
 * the app's own minimum (16.4 since Expo SDK 58, its template's `platform :ios`; 15.1 under SDK 54)
 * is lifted to it. Nothing runs below the app's minimum anyway, so only those targets' build
 * settings move. Still needed on SDK 58: slider (9.0), datetimepicker (11.0) and
 * safe-area-context (12.4) declare targets below 15.
 *
 * Kept free of Expo imports so `src/lib/pod-deployment-floor.test.ts` can test it directly.
 */
const FLOOR = "16.4";
const BEGIN = "# @levapp/pod-deployment-floor (PAD-467) begin";
const END = "# @levapp/pod-deployment-floor (PAD-467) end";

function block(indent, floor) {
  const i = `${indent}  `;
  return [
    `${i}${BEGIN}`,
    `${i}installer.pods_project.targets.each do |target|`,
    `${i}  target.build_configurations.each do |build_config|`,
    `${i}    current = build_config.build_settings['IPHONEOS_DEPLOYMENT_TARGET']`,
    `${i}    if current && Gem::Version.new(current) < Gem::Version.new('${floor}')`,
    `${i}      build_config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '${floor}'`,
    `${i}    end`,
    `${i}  end`,
    `${i}end`,
    `${i}${END}`,
  ].join("\n");
}

/**
 * The Podfile with the floor block as the LAST step of `post_install`, after React Native's own
 * `react_native_post_install`, so nothing that runs before it can set a target back below the
 * floor. Unchanged if the block is already there.
 */
function applyPodDeploymentFloor(podfile, floor = FLOOR) {
  if (podfile.includes(BEGIN)) return podfile;
  const lines = podfile.split("\n");
  const start = lines.findIndex((l) => /^[ \t]*post_install do \|installer\|[ \t]*$/.test(l));
  if (start === -1) {
    throw new Error("with-pod-deployment-floor: the Podfile has no `post_install do |installer|` block to extend");
  }
  const indent = lines[start].match(/^[ \t]*/)[0];
  const close = lines.findIndex((l, i) => i > start && l === `${indent}end`);
  if (close === -1) {
    throw new Error("with-pod-deployment-floor: cannot find the `end` of the Podfile's post_install block");
  }
  lines.splice(close, 0, block(indent, floor));
  return lines.join("\n");
}

module.exports = { FLOOR, BEGIN, END, applyPodDeploymentFloor };
