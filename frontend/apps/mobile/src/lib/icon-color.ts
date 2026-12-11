import type { ColorValue, OpaqueColorValue } from "react-native";

/**
 * A navigator's tint (`tabBarIcon`'s `color`) as an `@expo/vector-icons` colour.
 *
 * React Native 0.88 widened `ColorValue` to `null | string | number | NativeColorValue`, while
 * `@expo/vector-icons` (15.x, the version Expo SDK 58 ships) still takes `string |
 * OpaqueColorValue`. Strings and platform colours pass through unchanged. `null` and a processed
 * number (never produced by our themes) give `undefined`: the icon's own default colour.
 */
export function iconColor(color: ColorValue): string | OpaqueColorValue | undefined {
  return color === null || typeof color === "number" ? undefined : color;
}
