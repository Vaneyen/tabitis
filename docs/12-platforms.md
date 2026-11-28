# 12 · Platforms: shared code, desktop add-on, Android add-on

Decided by Vaneyen on 2026-11-28 (D51). Implemented for desktop in 0.2.4.

## Why two add-ons

Firefox for Android can't run Tabitis as it is:

* **No native messaging.** The phone can't start `tabitis-helper.exe`, and the
  helper owns the database (D03, C04). On Android, the add-on would have to
  keep its own captures inside the browser.
* **No new-tab override** (`chrome_url_overrides`). The search page has to be
  opened from the Extensions menu instead.
* Several desktop features use APIs Android doesn't have (table below).

AMO serves **one file per version to every platform** an add-on supports. One
add-on for both would mean the desktop code carries Android branches, and every
Android fix would force a desktop release (and the other way round), against
the "release a part only when it changes" rule (D50). So:

| Add-on | ID | AMO entry | Version | Platforms |
|---|---|---|---|---|
| Tabitis (desktop) | `tabitis@tabitis` | existing (`5f1ff495d6ca4644960c`) | own, in `src/desktop/manifest.platform.json` | Firefox desktop, Chrome, Edge, Brave |
| Tabitis for Android | to choose when that project starts | new | own, in `src/android/manifest.platform.json` | Firefox for Android only |

Both are built from **one codebase**. The desktop add-on's AMO entry lists
Firefox desktop only (the manual Android compatibility on 0.2.2 was removed on
2026-11-28).

## Source layout

```
extension/src/
  shared/      used by every add-on
  desktop/     the desktop add-on only
  android/     the Android add-on only (not created yet)
```

`build.mjs` builds each target from `shared/` + one platform folder, merged
into one flat folder in `dist/`, so paths inside the add-on (`lib/pii.js`,
`newtab.html`) don't depend on where a file lives in `src/`. A path may exist
in only one of the two folders; the build stops otherwise. The manifest is
`shared/manifest.base.json` + `<platform>/manifest.platform.json` (permission
lists joined). The **version lives only in the platform manifest**.

## What is shared

| File | What it does | Why it can be shared |
|---|---|---|
| `content.js` | Asks for the capture policy, extracts text, runs the PII check, sends capture or flag | Only uses `runtime.sendMessage` |
| `lib/pii.js` | PII/PHI detector (04) | Pure |
| `lib/extract.js` | Readable text and summary | Pure (DOM only) |
| `lib/visits.js` | Visit classification: open / restored / none (03, E01–E05a) | Pure |
| `lib/pipeline.js` | Settings, label, pause, per-session visit state, page-loaded / capture / flag / viewed handling, tab and SPA listeners | Talks to a **store** (below), never to the helper directly; uses only `tabs`, `storage`, `webNavigation` |
| `newtab.html`, `newtab.js` | Search page: search, recent, frequent, status, review queue, rules | Talks to the background through messages. The one desktop-only call (focusing a window) is guarded |
| `ui.css`, `icons/` | Look | |
| `manifest.base.json` | Name, description, icons, content script, host access, `tabs scripting storage unlimitedStorage webNavigation alarms` | Permissions both platforms need |

### The store seam

`createPipeline({ api, store, hooks })` takes any `store` with:

* `request(type, data)` returns the answer, or throws if it can't
* `deliver(type, data)` hands over a record and never loses it (queues)

using the message types and shapes of 09. On desktop the store is the helper
client (`desktop/lib/native.js`). On Android it will be an in-browser store
(IndexedDB) answering the same types, so the pipeline and the search page work
unchanged. `hooks` (`ready`, `isQuietTab`, `onCaptured`, `onFlagged`,
`onPauseChange`) let a platform add behaviour such as the crawler or the badge
without the pipeline knowing about it.

## What is desktop-only

| File / manifest key | What it does | Why it's desktop-only |
|---|---|---|
| `background.js` | Wires the pipeline to the helper; badge; window focus; bookmarks; install import; daily reconcile; Close & keep; guides; helper calls from pages | Uses `windows`, `bookmarks`, `history`, `commands`, `webRequest`, `action` badge |
| `lib/native.js` | Native-messaging client, offline queue, minimum helper version (D50) | Native messaging |
| `lib/crawler.js`, `lib/linkcheck.js`, `lib/guide-parse.js`, `guides.html/js` | Guides: import, capture run, link checks (10) | Capture runs open minimised windows; guides live in the helper's database |
| `lib/bookmarks.js` | Bookmark folders as guides (11) | `bookmarks` API |
| `popup.html/js` | Toolbar popup: Close & keep, pause, import page | Popup + `windows`; the action opens a popup on desktop |
| `permissions`: `nativeMessaging bookmarks history webRequest` | | |
| `action` (with popup), `chrome_url_overrides.newtab`, `commands` | | |
| Firefox `browser_specific_settings.gecko` (in `build.mjs`) | ID `tabitis@tabitis`, desktop only, no `gecko_android` | |

The Go helper, installer and release zip are desktop-only too.

## Android add-on: what it will need (next project)

To be checked against current Firefox for Android support when the project
starts; these are the known gaps, not a verified support table.

| Need | Plan |
|---|---|
| Storage | `android/lib/local-store.js`: IndexedDB store speaking the 09 types the pipeline and search page use (`policy`, `capture`, `flag`, `viewed`, `search`, `recent`, `frequent`, `status`, rules, forget). Breaks C04 ("the extension stores nothing searchable") for Android only, by design: the phone has no helper. Needs its own entry in 06 when built |
| Search | The helper uses SQLite FTS5. Android needs a small in-extension index; quality and size limits to decide |
| Opening the page | `action` **without** `default_popup`; `action.onClicked` opens `newtab.html`, or focuses it if already open |
| `windows` | Not available: no window focus tracking, no minimised capture windows (no guides crawler) |
| `bookmarks`, `history` | Expected unavailable: no bookmark import, no history import, no daily reconcile |
| `commands` | No keyboard shortcut |
| `webRequest` | Only used by the guides crawler, which isn't planned for Android |
| PII check, extraction, visit rules, pause, private tabs | Shared as is |
| Data | One database per device (D05): the phone's captures stay on the phone. No sync with the computers |
| Testing | Wireless ADB to the Galaxy A54: `web-ext run -t firefox-android`, screenshots through adb |

A guard test (`test/platform.test.mjs`) fails if code in `shared/` uses a
desktop-only API (`windows`, `bookmarks`, `history`, `commands`, `webRequest`,
`action`, native messaging, ...) without an `if (api.x)` guard on the same
line, so the shared code stays usable on Android.

## Testing the desktop build

* `node --test test/` (in `extension/`): unit tests, including the build merge
  rules, the pipeline with a fake store, and the guard test.
* `node dev\e2e-firefox.mjs`: starts a separate Firefox with `dist\firefox`
  as a temporary add-on and a **throwaway database** (`LOCALAPPDATA` points at
  a temp folder for that Firefox only), opens New Tab, visits sites, and checks
  capture, search, pause and the popup. Never touches the real database (08
  rule 1) or your running Firefox.
