// Tabitis visit classification (docs/03 · Visits, docs/05 E01/E03/E05/E05a).
// Pure, so it can be tested without a browser.

export const RELOAD_WINDOW_MS = 30 * 60 * 1000;
// An SPA address change this soon after a counted load is the site tidying
// its own URL (Confluence swaps the page slug and adds/strips query params),
// not a new page the user chose to open.
export const SPA_SETTLE_MS = 5 * 1000;

// last: { url, norm, at } of the last counted load (open or restored) in this
// tab, or undefined. Returns "open" | "restored" | "none".
export function classifyLoad({ navType, url, norm, now, last, restored }) {
  if (restored) return "restored";
  if (navType === "reinject") return "none";
  const same = last && (norm && last.norm ? last.norm === norm : last.url === url);
  if (navType === "reload" && same && now - last.at < RELOAD_WINDOW_MS) return "none";
  if (navType === "spa" && last && (same || now - last.at < SPA_SETTLE_MS)) return "none";
  return "open";
}
