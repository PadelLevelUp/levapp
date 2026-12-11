/**
 * client.usage-events (PAD-957): the catalogue's helpers, shared by web and iOS.
 *
 * - `screenNameFor` maps a route TEMPLATE to its catalogue name (rule 2). A concrete path, an id or a
 *   query string is never a name: it returns null for anything that is not a catalogued template.
 * - `sanitiseUsageEvent` keeps only an event's declared properties with values of their declared type
 *   (rules 1, 4); an unknown event returns null.
 *
 * Nothing in the apps calls these yet (spec, Waves: the client wave follows the owner's legal check).
 */
import { USAGE_EVENTS_CATALOGUE, type UsagePropertySpec } from "./usage-events-catalogue";

export { USAGE_EVENTS_CATALOGUE } from "./usage-events-catalogue";
export type { UsageEventsCatalogue, UsagePropertySpec } from "./usage-events-catalogue";

export type UsagePlatformRoutes = "web" | "ios";

export function screenNameFor(platform: UsagePlatformRoutes, template: string): string | null {
  return USAGE_EVENTS_CATALOGUE.screens[platform][template] ?? null;
}

function valid(spec: UsagePropertySpec, value: unknown): boolean {
  switch (spec.type) {
    case "enum":
      return typeof value === "string" && spec.values.includes(value);
    case "boolean":
      return typeof value === "boolean";
    case "count":
    case "duration":
      return typeof value === "number" && Number.isInteger(value) && value >= 0;
  }
}

export function sanitiseUsageEvent(
  name: string,
  props: Record<string, unknown>
): Record<string, string | number | boolean> | null {
  const declared = Object.prototype.hasOwnProperty.call(USAGE_EVENTS_CATALOGUE.events, name)
    ? USAGE_EVENTS_CATALOGUE.events[name]
    : undefined;
  if (!declared) return null;
  const out: Record<string, string | number | boolean> = {};
  for (const [key, spec] of Object.entries(declared)) {
    const value = props[key];
    if (valid(spec, value)) out[key] = value as string | number | boolean;
  }
  return out;
}
