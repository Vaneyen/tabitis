# 01 · Architecture

## Goal

Never leave a browser tab open "in case I need it later". Every page you open in
Edge, Firefox, Chrome or Brave is recorded, its text is captured and indexed,
and any browser's new-tab page can find it again in seconds.

## Constraints

| Constraint | Consequence |
|---|---|
| Extensions in different browsers can't share storage | A local helper program owns one database that every browser talks to |
| Must be lightweight | No always-on server. The helper runs only while a browser is talking to it and exits when it goes idle |
| Must be portable and shareable | The helper is one static Go binary (no runtime, no cgo). The extension is plain JavaScript with no framework or bundler |
| Must run on a managed work laptop | Installs per user under HKCU and `%LOCALAPPDATA%`, with no admin rights. No localhost port (Chrome's `LocalNetworkAccessRestrictionsEnabled` is on) |
| May see PHI at work | A PII/PHI detector runs **inside the page** before text leaves it (see 04) |
| One database per machine, forever | No sync and no cloud. Backups stay local |

## Components

```
 ┌───────────── Browser (x4: Edge, Chrome, Brave, Firefox) ─────────────┐
 │                                                                     │
 │  content.js (every http/https page)                                 │
 │    · asks background for the capture policy for this URL            │
 │    · extracts readable text and a summary                           │
 │    · runs the PII/PHI detector (pii.js) on the text and the URL     │
 │    · sends either a capture (text) or a flag (stripped URL only)    │
 │                     │ runtime.sendMessage                           │
 │  background.js (service worker / event page)                        │
 │    · decides visit kind (open / restored / none)                    │
 │    · tracks last-viewed (tab activation, window focus)              │
 │    · bookmarks, history import, daily reconcile, pause, private     │
 │    · offline queue in storage.local while the helper is unreachable │
 │                     │ runtime.connectNative("tabitis.helper")       │
 │  newtab.html  (search + status + review queue)    popup.html        │
 └─────────────────────┼───────────────────────────────────────────────┘
                       │ native messaging (stdin/stdout, 4-byte length + JSON)
             ┌─────────▼──────────┐
             │ tabitis-helper.exe │  one process per connected browser,
             │  (Go, ~8 MB)       │  exits ~60 s after its last message
             └─────────┬──────────┘
                       │ SQLite (WAL, busy_timeout) — safe for several processes
          %LOCALAPPDATA%\Tabitis\tabitis.db   + backups\
```

## Process lifetime

* The background script opens the native port **on demand** and closes it
  after 60 s with no messages, which lets the browser stop the helper and
  unload the service worker.
* When several browsers are open, each has its own helper process. SQLite WAL
  mode lets them read at the same time while writes are serialised. Every
  write is a short transaction.
* The helper never opens a network socket.

## Where data lives

| What | Where |
|---|---|
| Helper binary | `%LOCALAPPDATA%\Tabitis\tabitis-helper.exe` |
| Database | `%LOCALAPPDATA%\Tabitis\tabitis.db` (+ `-wal`, `-shm`) |
| Backups | `%LOCALAPPDATA%\Tabitis\backups\tabitis-YYYY-MM-DD.db` |
| Helper log | `%LOCALAPPDATA%\Tabitis\helper.log`: errors only, **never URLs or page text** |
| Native-messaging manifests | `%LOCALAPPDATA%\Tabitis\tabitis.helper.chromium.json`, `…firefox.json` |
| Registry | `HKCU\Software\{Google\Chrome, Microsoft\Edge, BraveSoftware\Brave-Browser, Mozilla}\NativeMessagingHosts\tabitis.helper` |
| Extension settings | `storage.local` in each browser (label, pause, offline queue) |

`%LOCALAPPDATA%` is deliberately **not** OneDrive-synced.

## Extension permissions (and why, for store reviewers)

| Permission | Why |
|---|---|
| `nativeMessaging` | Talk to the local helper that owns the database |
| `tabs` | Read tab URL and title for last-viewed, reopening, Close & keep |
| `scripting` | Capture tabs that were already open when Tabitis was installed |
| `storage`, `unlimitedStorage` | Settings and the offline queue |
| `bookmarks` | Record when pages are bookmarked or unbookmarked |
| `history` | One-time import, and the daily missed-capture check |
| `webNavigation` | Spot in-page (SPA) navigations as new pages |
| `alarms` | Daily check, queue flush, idle disconnect |
| host `http://*/*`, `https://*/*` | Read page text to index it. Nothing is sent off the machine |

## Cross-browser strategy

* One source tree, `extension/src`, built into `dist/chromium` (Chrome, Edge,
  Brave) and `dist/firefox`. The only difference is the manifest: a service
  worker vs. background scripts, and `key` vs. `browser_specific_settings`.
* `extension/src` is split into `shared/` and one folder per add-on
  (`desktop/`; `android/` later). Firefox for Android is a separate add-on
  because it has no native messaging (D51, 12 · Platforms).
* `const api = globalThis.browser ?? globalThis.chrome`. Both expose promises
  in MV3.
* Chromium extension ID is pinned by a public `key` in the manifest, so the
  native-messaging `allowed_origins` stays stable for unpacked installs.
  Store builds get store IDs, and the installer accepts extra IDs.
* Firefox ID `tabitis@tabitis`. Builds are signed as **unlisted** on AMO so
  normal Firefox keeps them after a restart.
