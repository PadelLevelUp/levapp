/**
 * PAD-512: expo-router 58 carries its own fork of react-navigation (`expo-router/react-navigation`) and
 * its navigators provide only the fork's contexts (NavigationContext, HeaderHeightContext): nothing in
 * expo-router's build requires `@react-navigation/*`. A hook imported from the npm packages reads a
 * different context object, which no navigator provides — the discard guards (`usePreventRemove`)
 * and the header offset (`useHeaderHeight`) would throw at runtime while type-checking cleanly.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const APP = new URL("../..", import.meta.url).pathname;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("navigation hooks come from expo-router's own react-navigation (PAD-512)", () => {
  it("no app source imports @react-navigation/*", () => {
    const offenders = [...sources(join(APP, "app")), ...sources(join(APP, "src"))]
      .filter((file) => /from\s+["']@react-navigation\//.test(readFileSync(file, "utf8")))
      .map((file) => relative(APP, file));
    expect(offenders).toEqual([]);
  });

  it("no second NavigationContext is installed beside the router's", () => {
    const appRequire = createRequire(join(APP, "package.json"));
    const routerRequire = createRequire(appRequire.resolve("expo-router/package.json"));
    const routerContext = routerRequire("./build/react-navigation/core/NavigationContext.js").NavigationContext;
    let packageContext: unknown = routerContext;
    try {
      packageContext = appRequire("@react-navigation/core").NavigationContext;
    } catch {
      // Not installed: the router's fork is the only react-navigation, which is the point.
    }
    expect(packageContext).toBe(routerContext);
  });
});
