# Tabitis

**A cure for open-browser-tabitis.**

Do you keep dozens of tabs open "in case I need it later"? Tabitis lets you
close them. It quietly keeps the readable text of every page you open, and your
browser's new tab page becomes a search box over everything you've seen. Type a
few words you remember, press Enter, and the page is back.

**Download:** [Tabitis downloads page](https://vaneyen.github.io/tabitis/)
(Windows 10/11, no administrator rights needed).

| Browser | Status |
|---|---|
| Firefox (desktop, 142+) | Tested |
| Chrome | Tested |
| Edge, Brave | Should work (same build as Chrome), **not tested yet** |
| Firefox for Android | Not supported yet (planned as a separate add-on) |
| macOS, Linux | Not supported yet (the helper is built for Windows only) |

Tabitis is a personal project at an early stage (version 0.2). Feedback is
welcome: open an issue.

## What you get

* **Close tabs without worry.** Every page is kept the moment it loads. Close a
  tab, a window, or the whole browser: the page is one search away.
* **Search by what you remember.** Search the full text of pages, not just
  titles. Filters such as `site:`, `after:`, `before:`, `has:note` and
  `"exact phrase"` narrow it down. If the page is still open, Tabitis switches
  to that tab instead of opening it again.
* **Confluence and Jira.** Results for a Confluence page or Jira ticket also
  say who created it and when.
* **Close & keep.** The toolbar button (or `Alt+Shift+K`) closes the current
  tab or the whole window, with an optional note you can search later.
* **Recent and frequent pages** on the new tab page, so the things you use
  most are one click away.
* **Guides.** Turn a page of links (a documentation index, a reading list,
  your bookmarks) into a guide: every link is kept and searchable, you can add
  notes and stars, dead links are flagged, and the guide exports to Markdown.
* **Bookmark cleanup.** Import your bookmark folders as guides and see which
  bookmarks are dead, moved or still alive. Nothing is removed until you press
  a button, and a backup of your bookmarks is downloaded first.
* **Works across your browsers.** Firefox, Chrome, Edge and Brave on the same
  computer share one database, so you can search a page you opened in another
  browser.

## Private by design

* Everything stays on your computer, in a database in your own Windows profile
  (`%LOCALAPPDATA%\Tabitis`). Nothing is sent anywhere: no account, no cloud,
  no sync, no analytics.
* Private windows are never recorded.
* A built-in check looks for personal details (Canadian health card numbers and
  SINs, dates of birth, medical record numbers, clinical notes) *inside the
  page, before anything is saved*. If a page looks like it has them, Tabitis
  keeps only the page's address (without the parts that could hold personal
  details) and asks you to review it.
* Pause recording for an hour, tell Tabitis never to record a site, or forget a
  page completely, whenever you like.

## How it works

Browser extensions can't keep a searchable database that your other browsers
share, so Tabitis has two parts:

* **the browser extension**, which reads the text of the pages you open and
  shows the search page, and
* **the Tabitis helper** (`tabitis-helper.exe`), a small program on your
  computer that stores the pages and searches them. It runs only while a
  browser is talking to it, never connects to the internet, and installs for
  your Windows user only.

```
page ─► extension (text, summary, PII check) ─► Tabitis helper ─► database on your computer
                                                       ▲
new tab page (search · status · review queue) ─────────┘
```

Without the helper the extension can't save or search anything. Pages it sees
are queued for up to 7 days and saved once the helper is installed.

## Install

1. Download the latest `Tabitis-<version>-win-x64.zip` from the
   [downloads page](https://vaneyen.github.io/tabitis/) and unzip it anywhere
   (Downloads is fine: the installer copies what it needs).
2. Double-click **Install.cmd**. This installs the helper. It should say
   `Helper selftest: selftest OK` and print two folder paths. Leave the window
   open; you need those paths next.
3. Add the extension to each browser you want recorded:

   | Browser | Steps |
   |---|---|
   | **Firefox** | `about:addons` → gear icon → **Install Add-on From File** → pick `Tabitis-<version>-firefox.xpi` from the unzipped folder → **Add**. It's signed by Mozilla and stays installed. |
   | **Chrome** | `chrome://extensions` → turn on **Developer mode** (top right) → **Load unpacked** → pick `%LOCALAPPDATA%\Tabitis\extension\chromium` |
   | Edge *(not tested yet)* | `edge://extensions` → turn on **Developer mode** → **Load unpacked** → pick `%LOCALAPPDATA%\Tabitis\extension\chromium` |
   | Brave *(not tested yet)* | `brave://extensions` → turn on **Developer mode** → **Load unpacked** → pick `%LOCALAPPDATA%\Tabitis\extension\chromium` |

   Tip: in the folder picker, paste `%LOCALAPPDATA%\Tabitis\extension` into
   the address bar.
4. Open a new tab. If the browser asks whether to keep the new tab page,
   choose **Keep**. The Status panel should say **helper connected** and
   **Recording**. In Firefox, click **Grant access to websites** if it's shown.
5. Optional: give each browser a label in **Settings** (for example
   `Chrome-Home`), so search results show where you saw a page.

On first install, Tabitis imports that browser's bookmarks and history and
keeps the tabs you already have open. Progress shows in the Status panel.

**Good to know**

* Chrome, Edge and Brave show a "developer mode extensions" warning at
  startup. That's expected for an extension loaded this way (Tabitis isn't in
  the Chrome Web Store).
* If a work computer blocks Developer mode or unsigned programs, Tabitis can't
  run there. Don't try to get around your employer's policy.
* Each computer has its own database. Pages from one computer can't be
  searched from another.

### Why the browser asks for these permissions

| Permission (as Firefox words it) | Why |
|---|---|
| Access your data for all websites | To read the text of the pages you open. That text goes only to the helper on your computer. On a Confluence page or Jira ticket, Tabitis also asks that same site who created it and when |
| Exchange messages with programs other than Firefox | To talk to the Tabitis helper |
| Read and modify bookmarks | To import bookmarks, and to remove or update one only when you press a button in Bookmark cleanup |
| Access browsing history | To import your history on first run, and for a daily check that no page was missed |
| Access browser tabs | To switch to a page that's already open, and for Close & keep |
| Override the new tab page | The new tab page is where you search |

## Update

Your pages are kept through every update.

1. Download and unzip the new release zip.
2. Close your browsers, then run **Install.cmd** from the new folder. It
   updates the helper (if the release has a newer one) and the Chrome / Edge /
   Brave extension files.
3. Update the extension in each browser:
   * **Firefox:** nothing to do from 0.2.5 on: Firefox updates Tabitis by
     itself (`about:addons` → gear icon → **Check for Updates** to do it now).
     Coming from 0.2.4 or older, install the new `Tabitis-<version>-firefox.xpi`
     once the same way as the first time (`about:addons` → gear icon →
     **Install Add-on From File**).
   * **Chrome, Edge, Brave:** open the Extensions page and click **Reload** on
     Tabitis.

If the extension needs a newer helper than the one installed, its Status panel
says so and tells you to run Install.cmd. Until then, pages are queued, not
lost.

## Uninstall

1. Remove the extension from each browser's Extensions or Add-ons page.
2. Run **Uninstall.cmd** from the release folder. It removes the helper and
   keeps your saved pages, in case you come back.
3. To delete your saved pages as well, open a command prompt in the release
   folder and run `Uninstall.cmd -RemoveData`. It asks before deleting
   anything.

## Using it

* **Search**: type anything you remember about a page. Filters:
  `site:example.com` `browser:chrome` `after:2026-11-01` `before:2026-12-01`
  `guide:widgets` `is:starred` `is:bookmarked` `has:note` `"exact phrase"`.
  The chips under the search box add these for you. **Enter** opens the top
  result.
* **Toolbar button**: **Close & keep** (tab or whole window, with an optional
  searchable note), **Pause 1 hour**, **Forget this page**, **Never record
  this site**.
* **Note** on a search result adds, changes or removes your note (empty =
  remove). **Forget** is different: it deletes everything Tabitis stored about
  the page.
* **Needs review**: pages that looked like they held personal details are
  stored as address only. Allow the page or the whole site, or block the site
  for good.
* **Guides** (link at the top of the new tab page, or the toolbar button):
  **Import as guide** or **Import links from page** on any open page; **Add to
  guide** for the current page or a search result; **New guide** for a topic
  with no page yet. See [docs/10](docs/10-guides.md).
* **Bookmarks**: **Import bookmarks** turns each folder into a guide and checks
  every bookmark, recently visited first. **Bookmark cleanup** groups them into
  alive, dead for everyone, moved and dead for me. See
  [docs/11](docs/11-bookmarks.md).
* **Status** (always on the new tab page): helper connection, today's captures
  per browser, missed captures from the daily check against browser history,
  last backup, database size, offline queue.

Your data lives in `%LOCALAPPDATA%\Tabitis\` (`tabitis.db`, plus daily
`backups\`). It's deliberately not in OneDrive or any synced folder.

## For developers

The full design is in [`docs/`](docs):
[architecture](docs/01-architecture.md) ·
[data model](docs/02-data-model.md) ·
[capture rules](docs/03-capture-rules.md) ·
[PII filter](docs/04-pii-filter.md) ·
[edge cases](docs/05-edge-cases.md) ·
[decisions](docs/06-decisions.md) ·
[acceptance tests](docs/07-acceptance-tests.md) ·
[dev rules](docs/08-development-rules.md) ·
[protocol](docs/09-protocol.md) ·
[Documentation Guides](docs/10-guides.md) ·
[Bookmark Import](docs/11-bookmarks.md) ·
[Platforms](docs/12-platforms.md)

Read [docs/08](docs/08-development-rules.md) first: never debug against a real
database, and keep test data synthetic.

Building needs [Go](https://go.dev/dl/) 1.24+ and [Node](https://nodejs.org) 20+.

```powershell
# Test and build the helper and the extension, and register the helper with all 4 browsers
powershell -ExecutionPolicy Bypass -File .\build.ps1 -Install

# Or step by step
cd helper;    go test ./...;   go build -ldflags "-s -w" -o tabitis-helper.exe .
cd extension; node --test test/; node build.mjs
.\helper\tabitis-helper.exe --selftest

# End-to-end check of the Firefox build in a throwaway Firefox and database
node dev\e2e-firefox.mjs
```

Then load `extension\dist\chromium` unpacked (Chrome, Edge, Brave), or in
Firefox use `about:debugging` → **This Firefox** → **Load Temporary Add-on** →
`extension\dist\firefox\manifest.json` (gone after a restart).

The extension source is split into `extension/src/shared/` and one folder per
add-on (`desktop/` now; Firefox for Android later). See
[docs/12](docs/12-platforms.md).

Release zip: `.\package.ps1` builds `release\Tabitis-<version>-win-x64.zip`.
`.\test-package.ps1` installs and uninstalls it in a sandbox and fails if the
live install changes. Firefox builds are signed as unlisted on
addons.mozilla.org with `.\sign-firefox.ps1`.

## Licence

MIT. See [LICENSE](LICENSE).
