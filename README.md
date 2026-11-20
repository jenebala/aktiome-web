# AktIOme website – preview

Static site for aktiome.com: plain HTML + `site.css`, no build step (ready for GitHub Pages).
Styles copied from `APP_CSS` in `aktiome_server_esp32/src/web_layout.cpp` (generic part) + site additions.

| File | Page |
|---|---|
| `index.html` | Home |
| `panels.html` | Panels (photo placeholders) |
| `web-ui.html` | Tour of the device web interface (screenshot placeholders) |
| `downloads.html` | Firmware downloads, rendered from `fw/manifest.json` |
| `hu/*.html` | Hungarian version of the same 4 pages (uses `../site.css`, `../fw/manifest.json`) |

Language switch = last menu item (`.nav a.lang`: "Magyar" on English pages, "English" on Hungarian ones),
always pointing to the same page in the other language. Changelog `notes` in the manifest stay English only.

GitHub Pages files: `CNAME` (custom domain aktiome.com), `.nojekyll` (serve files as they are),
`404.html` (absolute links → correct only on the custom domain root).
Test phase: every page has `<meta name="robots" content="noindex">` – remove it when the site is final.

Local preview (fetch() needs a web server, not file://):
```
& "$env:USERPROFILE\.platformio\penv\Scripts\python.exe" -m http.server 8090
```

## fw/manifest.json (update feed)
The current file is **example data** (`"example": true`, fake sizes / SHA-256).
The ESP can later download the same file to show "update available".

| Field | Meaning |
|---|---|
| `schema` | format version of this file (1) |
| `example` | true = sample data; the page shows a banner and blocks downloads. Remove for real releases |
| `product` | `aktiome` – the ESP ignores a manifest for another product |
| `channel` | `stable` (a beta feed could be `fw/manifest-beta.json` with `"channel": "beta"`) |
| `updated` | date of the last change of this file |
| `esp` / `stm` | latest release for each chip: `version` (x.y.z, compare with the running one), `date`, `url` (absolute https), `size` (bytes), `sha256` (hex, verify after download), `notes` (changelog lines) |

Firmware files would live next to it: `fw/esp/aktiome-esp32-<ver>.bin`, `fw/stm/aktiome-stm32-<ver>.bin`.
