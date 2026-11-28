# Installing Tabitis

Tabitis remembers every page you open, in every browser, so you can close
tabs and find them again by searching for any word on them. Everything stays
on your machine, in `%LOCALAPPDATA%\Tabitis`.

Windows 10/11, Chrome, Edge, Brave or Firefox. No admin rights needed.

## Install

1. Unzip this folder anywhere (Downloads is fine, because the installer copies
   what it needs).
2. Double-click **Install.cmd**. It should say `Helper selftest: selftest OK` and
   print two folder paths. Leave the window open; you need those paths next.
3. In each browser you want recorded, load the extension:

| Browser | Steps |
|---|---|
| Chrome | `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → pick `%LOCALAPPDATA%\Tabitis\extension\chromium` |
| Edge | `edge://extensions` → **Developer mode** → **Load unpacked** → same folder |
| Brave | `brave://extensions` → **Developer mode** → **Load unpacked** → same folder |
| Firefox 142+ | `about:addons` → gear icon → **Install Add-on From File** → pick `Tabitis-<version>-firefox.xpi` from this folder → **Add**. It stays installed. (No `.xpi` in the zip? Use `about:debugging` → **This Firefox** → **Load Temporary Add-on** → `%LOCALAPPDATA%\Tabitis\extension\firefox\manifest.json`, which lasts until Firefox restarts.) |

   Tip: in the folder picker, paste `%LOCALAPPDATA%\Tabitis\extension` into
   the address bar.

4. Open a new tab. If the browser asks whether to keep the new tab page,
   choose **Keep**. The Status panel should say **helper connected** and
   **Recording**. In Firefox, click **Grant access to websites** if shown.
5. Optional: give each browser a label in **Settings** (e.g. `Edge-Work`).

On first install, Tabitis imports that browser's bookmarks and history and
captures the tabs already open. Progress shows in the Status panel.

## Known limits

* **Firefox**: if you loaded it as a temporary add-on before, remove that in
  `about:debugging` before installing the `.xpi`. Your data is kept (it lives
  with the helper).
* Chrome may show a "developer mode extensions" warning at startup. That's
  expected for an unpacked extension.
* If a work machine blocks Developer mode or unsigned programs, Tabitis
  can't run there. Don't try to get around the policy.

## Update

Unzip the new version, run **Install.cmd** again (close your browsers first
if it says the helper is in use), then click **Reload** on the extension in
Chrome, Edge and Brave. Firefox updates the add-on by itself from 0.2.5 on;
coming from 0.2.4 or older, install the new `.xpi` once the same way as the
first time. Your data is kept.

## Uninstall

Run **Uninstall.cmd** (keeps your data) or `Uninstall.cmd -RemoveData`
from a command prompt (deletes it, asks first). Then remove the extension
from each browser's Extensions page.
