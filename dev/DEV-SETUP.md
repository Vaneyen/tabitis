# Tabitis developer setup

This package sets up a machine to develop, build, sign and package Tabitis.
It holds a private key (`.keys\`), so keep it to your own machines.

## Run it

1. Unzip anywhere.
2. Double-click **Setup.cmd**. It:
   * creates `%USERPROFILE%\.tabitis\` with an empty
     `amo-credentials.txt` for the Firefox signing key (if there isn't one)
     and, unless it's already filled in, shows a yellow **ACTION** reminder:
     copy your `amo-credentials.txt` in (e.g. from a thumbdrive, then delete
     it there), or paste the two values from your password manager. You can
     do that while the rest of setup runs. The reminder repeats at the end.
   * checks for **Git**, **Go 1.24+** and **Node 20+**, and installs any that
     are missing into `%LOCALAPPDATA%\Programs\tabitis-dev-tools` (no admin;
     downloads are checked against the published SHA256 where one exists),
     and adds them to your user PATH
   * restores the repo, with full history, to `%USERPROFILE%\Projects\tabitis`
     (`Setup.cmd -Target D:\somewhere` to change it)
   * sets the repo's commit author, and restores `.keys\` and the signed
     Firefox add-ons in `release\xpi\`
   * runs `package.ps1` (all tests, build, release zip) and
     `test-package.ps1` (sandbox install test)
3. It should end with **All checks passed** and **Done**. Open a new terminal
   afterwards so the PATH changes apply.

Add `-InstallHelper` to also install this build for your browsers.

## Afterwards

* Check the signing key file any time with `Setup.cmd -CheckCredentialsOnly`.
* Firefox signing: with the key in place, bump the version in
  `extension\src\desktop\manifest.platform.json`, then `.\sign-firefox.ps1` and
  `.\package.ps1`.
* Day-to-day commands are in the repo's README under **Development**.
