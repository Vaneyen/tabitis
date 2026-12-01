# SQLite WebAssembly (vendored, unmodified)

The Android add-on keeps its database in the browser with SQLite's own
WebAssembly build (docs/12 · Android add-on).

* Package: `@sqlite.org/sqlite-wasm` 3.54.1-build1 (npm, published 2026-10-19)
* Licence: Apache-2.0 (the package); SQLite itself is public domain
* Upstream: https://github.com/sqlite/sqlite-wasm
* Files are copied from the package's `dist/` without changes:

| File | Used by | sha256 |
|---|---|---|
| `index.mjs` | the add-on (copied into `dist/firefox-android/sqlite/`) | `0dcdd860e6ec672623b13b8b8e41bb6c78be7a5df80ec553fc4f69160161c8af` |
| `sqlite3.wasm` | the add-on and the tests | `b8a92a19f441a90ff2339fe988fbe317c4adf3ed844096f12aee04aa72d58257` |
| `node.mjs` | the tests only (Node build of the same library) | `da54eaac83545d548ed4d85a044a75854870a4c00b6565f0e342d2603e4d00e9` |

To update: download the new package (`npm pack @sqlite.org/sqlite-wasm`),
copy the three files from `dist/`, update this table, run `node --test test/`
and test on the phone.
