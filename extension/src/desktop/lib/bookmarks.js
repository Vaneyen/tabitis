// Bookmark Import (docs/11): browser bookmark tree → guides, and a
// Netscape-format backup. Pure functions; the background does the API calls.

const isFolder = (n) => !n.url && Array.isArray(n.children);
const isSkippable = (u) => /^place:/i.test(u || ""); // Firefox smart folders

function itemFor(n) {
  return { kind: "link", url: n.url, text: n.title || n.url, extRef: String(n.id) };
}

// Returns [{guide, dates: {url: dateAdded}}], one guide per top-level folder,
// plus one per root for loose bookmarks. Subfolders become "A › B" sections.
export function bookmarksToGuides(tree, label) {
  const out = [];
  const top = (tree && tree[0] && tree[0].children) || [];
  for (const rootNode of top) {
    const rootTitle = rootNode.title || "Bookmarks";
    const loose = (rootNode.children || []).filter((c) => c.url && !isSkippable(c.url));
    if (loose.length) out.push(makeGuide(rootTitle, `${rootTitle}`, [{ heading: "", level: 0, nodes: loose }], label));
    for (const folder of (rootNode.children || []).filter(isFolder)) {
      const sections = [];
      const walk = (f, path) => {
        const links = (f.children || []).filter((c) => c.url && !isSkippable(c.url));
        if (links.length) sections.push({ heading: path.join(" › "), level: path.length ? 2 : 0, nodes: links });
        for (const sub of (f.children || []).filter(isFolder)) walk(sub, [...path, sub.title || "Untitled"]);
      };
      walk(folder, []);
      if (sections.length) out.push(makeGuide(folder.title || "Untitled", `${rootTitle}/${folder.title || "Untitled"}`, sections, label));
    }
  }
  return out;
}

function makeGuide(topic, path, sections, label) {
  const dates = {};
  const secs = sections.map((s) => ({
    heading: s.heading, level: s.level,
    items: s.nodes.map((n) => { dates[n.url] = n.dateAdded || 0; return itemFor(n); }),
  }));
  return {
    guide: { kind: "bookmarks", topic, aliases: [], title: `${topic} (bookmarks)`, intro: "", sourceUrl: `bookmarks://${label}/${path}`, sections: secs },
    dates,
  };
}

// Capture order (docs/11 step 3): visited in the last 90 days first, then newest bookmark first.
export function prioritise(items, recentUrls, dates) {
  const key = (u) => String(u || "").replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();
  const recent = new Set([...recentUrls].map(key));
  return items
    .map((it, i) => ({ it, i, r: recent.has(key(it.url)) ? 0 : 1, d: (dates && dates[it.url]) || 0 }))
    .sort((a, b) => a.r - b.r || b.d - a.d || a.i - b.i)
    .map((x) => x.it);
}

const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Standard Netscape bookmark file, importable by every browser.
export function bookmarksHtml(tree) {
  const lines = ["<!DOCTYPE NETSCAPE-Bookmark-file-1>", "<!-- Tabitis backup: import this file in any browser to restore. -->",
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">', "<TITLE>Bookmarks</TITLE>", "<H1>Bookmarks</H1>", "<DL><p>"];
  const secs = (ms) => Math.floor((ms || 0) / 1000);
  const walk = (n, ind) => {
    const pad = "    ".repeat(ind);
    if (n.url) {
      lines.push(`${pad}<DT><A HREF="${esc(n.url)}" ADD_DATE="${secs(n.dateAdded)}">${esc(n.title)}</A>`);
    } else if (n.children) {
      lines.push(`${pad}<DT><H3 ADD_DATE="${secs(n.dateAdded)}">${esc(n.title)}</H3>`);
      lines.push(`${pad}<DL><p>`);
      n.children.forEach((c) => walk(c, ind + 1));
      lines.push(`${pad}</DL><p>`);
    }
  };
  ((tree && tree[0] && tree[0].children) || []).forEach((c) => walk(c, 1));
  lines.push("</DL><p>");
  return lines.join("\n") + "\n";
}
