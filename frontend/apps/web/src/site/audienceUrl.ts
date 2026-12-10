/**
 * auth.landing-page rules 4 and 22: how the URL names the audience, in one place for both readers,
 * the page (`audience.ts`) and the preload script `vite.config.ts` inlines in `index.html`. No
 * imports: the Vite config loads this file too.
 */
export type AudienceId = "coaches" | "players" | "others";

/** `?para=` and `?audience=` accept the i18n ids and the Portuguese slugs (Lovable's included). */
export const AUDIENCE_ALIASES: Record<string, AudienceId> = {
  coaches: "coaches",
  treinadores: "coaches",
  players: "players",
  alunos: "players",
  jogadores: "players",
  others: "others",
  outros: "others",
};

/**
 * The inline script for `index.html` (PAD-656): on `/`, for a visitor with no stored token, it adds
 * `<link rel="modulepreload">` for the site's chunks and the URL's audience page. It reads the URL
 * as `audienceFromParams` does: an empty `?para=` counts as absent (rule 4).
 */
export function sitePreloadScript(shared: string[], pages: Record<string, string[]>): string {
  return `<script>(function(){try{if(location.pathname!=="/"||localStorage.getItem("accessToken"))return;var q=new URLSearchParams(location.search);var v=(q.get("para")||q.get("audience")||"").toLowerCase();var a=${JSON.stringify(
    AUDIENCE_ALIASES,
  )}[v]||"coaches";var p=${JSON.stringify(pages)};${JSON.stringify(shared)}.concat(p[a]||[]).forEach(function(h){var l=document.createElement("link");l.rel="modulepreload";l.crossOrigin="";l.href=h;document.head.appendChild(l);});}catch(e){}})();</script>`;
}
