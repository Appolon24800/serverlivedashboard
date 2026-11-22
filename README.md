<img src="assets/icon.svg" width="64" height="64" alt="">

# Widget Studio

A small web UI for building a live dashboard out of widgets — add them, change
them, resize and rearrange them, wire them to data sources, and share the whole
board as JSON. Nothing on the board is hardcoded: every widget, source and
layout value lives in a config you can edit from the UI itself.

Built in the same style as [ServerLiveDashboard](../serverlivedashboard): the
same Material 3 dark theme (red seed `#c62828`), Roboto, rounded panels and
Material Symbols Rounded icons. No build step, no dependencies — just static
files and ES modules.

## Run it

Any static file server works:

```sh
python3 -m http.server 8093
# then open http://localhost:8093
```

## What you can do

- **Add widgets** — Stat, Chart, Gauge, Meter, Clock, Note, Quick links and
  List, each created from a registry entry; new types plug into the same
  schema-driven editor.
- **Fully customize** — title, icon, size (1–N columns × 1–4 rows), colors,
  units, warn/critical thresholds, and type-specific options. Double-click any
  widget (or use edit mode) to open its editor; changes apply live.
- **Rearrange** — enter edit mode and drag widgets around the grid, duplicate
  or remove them.
- **Own the data** — every number comes from a *source* (a live random walk or
  a fixed value) that you create, tune and delete in the Sources panel.
- **Save & share** — the board persists in `localStorage`; export it as JSON
  and import it anywhere else.

## Files

| File | Role |
| --- | --- |
| `index.html` | App shell, icon sprite, editor sheets and dialogs |
| `styles.css` | Material 3 dark theme, grid, widgets, editor chrome |
| `app.js` | State, persistence, grid rendering, edit mode, forms |
| `widgets.js` | Widget type registry (defaults + schema + render/update) |
| `sources.js` | Live value engine (random walks, history for charts) |
| `charts.js` | Canvas chart drawing |
| `defaults.js` | The starter board, as plain data |

## Adding a widget type

Register an entry in `widgets.js` with a `name`, `icon`, `description`,
`defaults`, a `schema` (the editor form is generated from it) and
`render`/`update` functions. It shows up in the "Add widget" picker
automatically — no other code to touch.

## Licenses

- Material Symbols Rounded — Apache License 2.0, Google
- Roboto — Apache License 2.0, Google (see `assets/fonts/ROBOTO-LICENSE.txt`)

Created in [T3 Code](https://t3.codes).
