/**
 * PAD-582 (auth.landing-page rule 4): the audience in the URL — `?para=<slug>` first, the older
 * `?audience=` (ids and old Portuguese slugs) still read, anything else is coaches.
 */
import { describe, expect, it } from "vitest";
import { AUDIENCE_SLUG, audienceFromParams } from "./audience";
import { sitePreloadScript } from "./audienceUrl";

const read = (qs: string) => audienceFromParams(new URLSearchParams(qs));

describe("the landing audience in the URL", () => {
  it("[AUTH-LANDING-PAGE-3] writes the Portuguese slugs", () => {
    expect(AUDIENCE_SLUG).toEqual({ coaches: "treinadores", players: "jogadores", others: "outros" });
  });

  it.each([
    ["?para=jogadores", "players"],
    ["?para=treinadores", "coaches"],
    ["?para=outros", "others"],
    ["?audience=alunos", "players"],
    ["?audience=players", "players"],
    ["?audience=jogadores", "players"],
    ["?para=jogadores&audience=treinadores", "players"],
    ["?audience=nope", "coaches"],
    ["", "coaches"],
  ])("%s → %s", (qs, expected) => {
    expect(read(qs)).toBe(expected);
  });
});

/**
 * auth.landing-page rule 4 (PAD-955 review): `index.html`'s preload script and the page read the URL
 * the same way, or the script fetches one audience's chunk while the page waits on another.
 */
describe("the preload script and the page agree on the audience", () => {
  const pages = { coaches: ["/c.js"], players: ["/p.js"], others: ["/o.js"] };
  const preloaded = (qs: string): string[] => {
    window.history.replaceState(null, "", `/${qs}`);
    document.head.querySelectorAll('link[rel="modulepreload"]').forEach((l) => l.remove());
    const html = sitePreloadScript(["/site.js"], pages);
    const body = html.replace(/^<script>/, "").replace(/<\/script>$/, "");
    new Function(body)();
    return [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')].map((l) => l.getAttribute("href") ?? "");
  };
  const fileOf = { coaches: "/c.js", players: "/p.js", others: "/o.js" } as const;

  it.each([
    "?para=&audience=jogadores",
    "?para=",
    "?para=JOGADORES",
    "?para=xyz&audience=jogadores",
    "?audience=alunos",
    "?para=outros&audience=jogadores",
    "",
  ])("[AUTH-LANDING-PAGE-37] reads an empty ?para= as absent, the same way as the preload script (%s)", (qs) => {
    localStorage.clear();
    const audience = read(qs);
    expect(preloaded(qs)).toEqual(["/site.js", fileOf[audience]]);
    window.history.replaceState(null, "", "/");
  });

  it("[AUTH-LANDING-PAGE-37] reads an empty ?para= as absent, the same way as the preload script", () => {
    expect(read("?para=&audience=jogadores")).toBe("players");
  });
});
