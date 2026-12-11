import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  USAGE_EVENTS_CATALOGUE,
  sanitiseUsageEvent,
  screenNameFor,
} from "./usage-events";

// client.usage-events (PAD-957). The catalogue is declared once here (rule 1); the server checks events
// against its own copy, which must match (criterion 9).
const SERVER_COPY = path.resolve(__dirname, "../../../../backend/padel_app/data/usage_events_catalogue.json");

const ALLOWED_TYPES = new Set(["enum", "boolean", "count", "duration"]);
// Rule 4: no property may carry free text, a name, contact details, a token, a URL or another person's id.
const FORBIDDEN_NAME = /(name|text|label|email|mail|phone|birth|token|url|path|query|link|user_?id|player_?id|participant|content|body)/i;

describe("client.usage-events catalogue", () => {
  it("[CLIENT-USAGE-EVENTS-2] screen names come from route templates", () => {
    expect(screenNameFor("web", "/players/:playerId")).toBe("player_detail");
    expect(screenNameFor("ios", "player/[playerId]")).toBe("player_detail");
    expect(screenNameFor("web", "/register/:userId")).toBe("register");
    expect(screenNameFor("ios", "register/[userId]")).toBe("register");
    expect(screenNameFor("web", "/messages/:id")).toBe(screenNameFor("ios", "conversation/[id]"));
    // A concrete path, an id or a query string is never a screen name.
    expect(screenNameFor("web", "/players/42")).toBeNull();
    expect(screenNameFor("web", "/register/7?t=abc")).toBeNull();
    const screens = (USAGE_EVENTS_CATALOGUE.events.screen_viewed.screen as { values: string[] }).values;
    for (const platform of ["web", "ios"] as const) {
      for (const [template, name] of Object.entries(USAGE_EVENTS_CATALOGUE.screens[platform])) {
        expect(screens, `${platform} ${template}`).toContain(name);
        expect(name).toMatch(/^[a-z][a-z0-9_]*$/);
      }
    }
  });

  it("[CLIENT-USAGE-EVENTS-3] the catalogue declares no personal or free-text property", () => {
    for (const [event, props] of Object.entries(USAGE_EVENTS_CATALOGUE.events)) {
      expect(event).toMatch(/^[a-z]+(_[a-z]+)*$/);
      for (const [prop, spec] of Object.entries(props)) {
        expect(ALLOWED_TYPES.has(spec.type), `${event}.${prop}: ${spec.type}`).toBe(true);
        expect(prop, `${event}.${prop}`).not.toMatch(FORBIDDEN_NAME);
        if (spec.type === "enum") {
          expect((spec as { values: string[] }).values.length, `${event}.${prop}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it("[CLIENT-USAGE-EVENTS-3] an unknown event is refused and an undeclared property is dropped", () => {
    expect(sanitiseUsageEvent("not_an_event", {})).toBeNull();
    expect(sanitiseUsageEvent("screen_viewed", { screen: "player_detail", playerId: 42 })).toEqual({
      screen: "player_detail",
    });
    expect(sanitiseUsageEvent("screen_viewed", { screen: "/players/42" })).toEqual({});
    expect(sanitiseUsageEvent("availability_block_created", { recurring: "yes" })).toEqual({});
    expect(sanitiseUsageEvent("class_request_started", { step_reached: -1 })).toEqual({});
  });

  it("[CLIENT-USAGE-EVENTS-9] the server's catalogue is the apps' catalogue", () => {
    const server = JSON.parse(fs.readFileSync(SERVER_COPY, "utf8"));
    expect(server).toEqual(JSON.parse(JSON.stringify(USAGE_EVENTS_CATALOGUE)));
  });
});
