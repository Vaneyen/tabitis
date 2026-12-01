// Builds dist/chromium (Chrome, Edge, Brave), dist/firefox and
// dist/firefox-android from src/.
// No dependencies: copies files and writes a manifest per target.
//
// src/shared/   code every Tabitis add-on uses (docs/12)
// src/desktop/  the desktop add-on: helper link, guides, bookmarks, popup
// src/android/  the Android add-on: database in the add-on, no helper
// A target = shared + one platform folder, merged into one flat folder, so
// paths inside the add-on (lib/pii.js, newtab.html, ...) don't depend on
// where a file lives in src/. A file may exist in only one of the two.
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "src");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const MANIFEST_PARTS = new Set(["manifest.base.json", "manifest.platform.json"]);

function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (!MANIFEST_PARTS.has(name)) out.push(relative(dir, p).replace(/\\/g, "/"));
    }
  };
  walk(dir);
  return out;
}

// Shared manifest + platform manifest. Permission lists are joined; the
// platform must set the version (each add-on versions independently, D51).
export function mergeManifest(base, platform) {
  const m = { ...base, ...platform };
  for (const k of ["permissions", "host_permissions"]) {
    if (base[k] || platform[k]) m[k] = [...new Set([...(base[k] || []), ...(platform[k] || [])])];
  }
  if (base.version) throw new Error("shared manifest.base.json must not set version; it belongs in the platform manifest");
  if (!m.version) throw new Error("platform manifest.platform.json must set version");
  return m;
}

// Files of shared + platform; throws if one path exists in both.
export function layerFiles(sharedDir, platformDir) {
  const seen = new Map();
  for (const d of [sharedDir, platformDir]) {
    for (const f of listFiles(d)) {
      if (seen.has(f)) throw new Error(`${f} exists in both ${relative(src, seen.get(f))} and ${relative(src, d)}; it must live in one place`);
      seen.set(f, d);
    }
  }
  return [...seen.keys()].sort();
}

// targetFn(merged manifest) returns the target-specific manifest keys.
// extra: { "path/in/addon": "source path relative to extension/" } for
// vendored files (copied unchanged, never edited in src/).
function buildTarget(name, platform, targetFn, extra = {}) {
  const sharedDir = join(src, "shared"), platformDir = join(src, platform);
  layerFiles(sharedDir, platformDir);
  const merged = mergeManifest(readJson(join(sharedDir, "manifest.base.json")), readJson(join(platformDir, "manifest.platform.json")));
  const manifest = { ...merged, ...targetFn(merged) };
  const out = join(here, "dist", name);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const d of [sharedDir, platformDir]) {
    cpSync(d, out, { recursive: true, filter: (p) => !MANIFEST_PARTS.has(p.split(/[\\/]/).pop()) });
  }
  for (const [to, from] of Object.entries(extra)) {
    if (existsSync(join(out, to))) throw new Error(`${to} is both a vendored file and in src/`);
    mkdirSync(dirname(join(out, to)), { recursive: true });
    cpSync(join(here, from), join(out, to));
  }
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(`built dist/${name} (shared + ${platform}, version ${manifest.version})`);
}

// Run as a script (not imported by the tests). Windows paths compare case-insensitively.
const norm = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
const isMain = !!process.argv[1] && norm(join(process.argv[1])) === norm(fileURLToPath(import.meta.url));
if (isMain) {
  const keyFile = join(here, "chromium-key.json");
  const chromiumKey = existsSync(keyFile) ? readJson(keyFile) : null;

  buildTarget("chromium", "desktop", (m) => ({
    minimum_chrome_version: "116",
    permissions: [...m.permissions, "favicon"],
    background: { service_worker: "background.js", type: "module" },
    ...(chromiumKey ? { key: chromiumKey.key } : {}),
  }));
  buildTarget("firefox", "desktop", () => ({
    background: { scripts: ["background.js"], type: "module" },
    // Desktop Firefox only. Firefox for Android gets its own add-on (docs/12, D51).
    browser_specific_settings: { gecko: { id: "tabitis@tabitis", strict_min_version: "142.0",
      // Self-hosted updates for the unlisted add-on (GitHub Pages, D52).
      update_url: "https://vaneyen.github.io/tabitis/firefox/updates.json",
      // Nothing leaves the machine: all data goes to the local helper (docs/08).
      data_collection_permissions: { required: ["none"] } } },
  }));
  buildTarget("firefox-android", "android", () => ({
    background: { scripts: ["background.js"], type: "module" },
    // Firefox for Android only: its own add-on, ID and version (docs/12, D51).
    // No update_url until Fenix's handling of it is checked.
    browser_specific_settings: {
      gecko: { id: "tabitis-android@tabitis", strict_min_version: "142.0",
        // Nothing leaves the phone: the database lives inside the add-on (docs/12).
        data_collection_permissions: { required: ["none"] } },
      gecko_android: { strict_min_version: "142.0" },
    },
  }), {
    // SQLite compiled to WebAssembly (vendor/sqlite-wasm/VENDOR.md).
    "sqlite/index.mjs": "vendor/sqlite-wasm/index.mjs",
    "sqlite/sqlite3.wasm": "vendor/sqlite-wasm/sqlite3.wasm",
  });
  // IDs the helper's native-messaging manifest allows. The Android add-on
  // has no helper, so it isn't listed.
  writeFileSync(join(here, "dist", "extension-ids.json"), JSON.stringify({
    chromium: chromiumKey ? [chromiumKey.id] : [],
    firefox: ["tabitis@tabitis"],
  }, null, 2));
  console.log("chromium id:", chromiumKey ? chromiumKey.id : "(none: unpacked id will depend on folder path)");
}
