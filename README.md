# AktIOme website (aktiome.com)

Static site served by GitHub Pages. **Do not edit the pages here**: they are built in the AktIOme_kepek work folder
(`munka/site/site_tpl.html`, `web_tpl.html`, Hungarian texts in `munka/site/hu.py`, built by `mksite_r.py` / `mkweb.py`)
and copied here by `munka/mkdeploy.py`.

| File | Page |
|---|---|
| `index.html` / `hu.html` | product page, English / Hungarian |
| `web.html` / `web_hu.html` | the web interface of the module |
| `system.html` | animated system diagram (`?lang=hu`, `?embed`) |
| `oled/oled_sim.js` | front panel simulator of the product page (#panel-demo, source `munka/oled/oled_sim.js`) |
| `docs/hu/` | user manual of the web interface (Hungarian), built by `mkdocs.py` from `munka/site/docs/hu/*.md` |
| `ai.js` | chat widget of the website assistant (`munka/ai`, its proxy runs on ai.aktiome.com) |
| `r*/` | pictures |
| `fw/manifest.json` | firmware update feed (example data for now) |
| `CNAME`, `.nojekyll`, `404.html` | GitHub Pages files |

Test phase: every page has `<meta name="robots" content="noindex">` (`NOINDEX` in mkdeploy.py) – switch it off when the site is final.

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
