<img src="assets/icon.svg" width="64" height="64" alt="">

# ServerLiveDashboard

Created in [T3 Code](https://t3.codes).

An always-on server dashboard PWA for a landscape Android tablet, designed for the Lenovo Tab K11 at 1280×800 CSS pixels. It reads live data from the `server-live` TrueNAS app, and falls back to demo data only in a plain browser preview.

The dashboard runs hands-free, with no touch controls. Home shows for 60 seconds and each other page for 20. The order is shuffled, and a page cannot come back until five other turns have passed. A problem takes over the screen: if a pool or app has one, the Storage page stays on screen until it clears, and the status chip only appears when something is wrong.

- **Home:** live CPU, now playing, AI usage from T3 Code, rotating every 30 seconds when several providers report it, and key totals
- **System:** CPU threads, memory split by owner (apps, VMs, ZFS cache, system, free), network and temperature
- **Internet:** Freebox uptime, live link speed and totals since its last restart
- **Storage:** TrueNAS pools, apps (each as its icon with a status dot) and T3 Code
- **Media:** Navidrome and Jellyfin
- **Recently added:** new episodes, shows, movies, albums and artists from Sonarr, Radarr and Lidarr; a bulk music import collapses into one card
- **Activity:** contribution calendar and pull requests
- **Markets:** Bitcoin, Litecoin and Polygon, plus Google, Microsoft, TSMC, Nvidia, Anthropic and Meta — three at a time with colored brand icons (stocks) or monochrome marks (crypto), cycling every 15 seconds, next to the CS2 update card
- **Today:** weather at 114 Traverse Le Méée, Marseille 8e — current conditions and a five-day forecast with rain chances
- **AI Hub:** remaining limits and daily token usage from T3 Code.
- **3D printer:** Bambu Lab print model, layers left, speed and ETA, when a print is running
- **Pronote** shows the eight latest numeric grades with a nonzero or unspecified coefficient. The timetable shows today until its last class ends, then the next day with classes, and highlights the current or next class. Work due today counts as overdue from then. Every ten seconds the page rotates through four grades and four assignments, including overdue work from the past week. Subject colors match across all three sections.
- **Now playing** uses the cover as a still backdrop. Tracks without lyrics keep the cover and progress bar centered, with a small note while their lyrics are still being fetched. Timed lyrics highlight whole lines for right-to-left text and long unbroken words.

Set `DUOLINGO_USERNAME` in the backend environment to show a public Duolingo profile's streak on the Today page. Set `DUOLINGO_FRIENDS` to a comma-separated list of public Duolingo usernames to show their streaks under Friends. Each flame turns orange once that streak includes today. The widget checks every minute and uses `DUOLINGO_TIMEZONE` for all profiles. The time zone defaults to `Europe/Paris`.

Set `PRONOTE_URL` in the backend environment to the Pronote tool of an MCPO server, such as `http://192.168.1.39:38001/pronote`, to show the Pronote page. The adapter calls its `get_grades`, `get_homework` and `get_timetable` tools every 30 minutes and never writes. It sends the day after the one shown as well, so the page leaves today when the last class ends instead of at the next update. `PRONOTE_API_KEY` is optional. Set `PRONOTE_TIMEZONE` to the school's time zone. It defaults to `Europe/Paris`. When one request fails, its panel shows the age of the last successful update while the other panels continue to refresh.

The AI usage cards show how much of each window is left, not how much is used.

## AI Hub

AI Hub reads provider limits and 90 days of session usage through T3 Code's read-only connection. Configure `T3USAGE_URL` and `T3USAGE_TOKEN`. The token needs `orchestration:read` for limits and `diagnostics:read` for token history. `T3USAGE_TIMEZONE` defaults to `Europe/Paris`.

Each T3 Code server counts only the sessions that ran on its own machine. To add up several machines, list their URLs in `T3USAGE_URL` and their tokens in `T3USAGE_TOKEN`, comma-separated and in the same order. The daily chart adds up every machine's tokens. Provider limits come from the first server that answered on its last poll, and a provider that only another server reports gets its own card.

The dashboard subscribes to the connected environment's configured usage-limit sources, including proxy hubs and HTTP quota feeds. For a window shared by several accounts, AI Hub shows the average remaining percentage and the earliest reset.

AI Hub groups a provider's limit windows on one card above the daily token chart. It shows up to four cards at a time and cycles through extras during the same visit. The usage range advances through 7, 14, 30 and 90 days on successive visits. The backend retains each server's last reading while its machine is offline. History permission failures leave provider limits visible and identify the missing scope.

Charts play through a small buffer behind live data at a steady speed, so uneven delivery never makes the lines stutter.

The tablet screen follows the desktop computer at `192.168.1.47`: on while it is on, off about 30 seconds after it stops answering. The tablet itself stays powered. The screen also turns off if the battery reaches 25%, until it recovers to 60%. On a computer, the left and right arrow keys change pages for review.

The app also listens for OpenRGB on UDP port 5568. An E1.31 device in OpenRGB with one LED, universe 1, slot 1 and the tablet's address sends its colour to the tablet: black turns the screen off, and white turns it on at full brightness, with the other levels in between. The level is stored as the global setting `serverlive_screen`, and `settings delete global serverlive_screen` returns to following the computer until the next colour arrives. No script runs on the desktop.

## Run it

```sh
python3 -m http.server 4173
```

Open <http://localhost:4173>. Service workers do not run from `file://` URLs.

## Install on the tablet

The tablet has no Chrome, so the dashboard ships as a small fullscreen Android app using the system WebView.

```sh
bash android/build.sh
adb install -r android/build/server-live.apk
adb shell am start -n local.serverlive.dashboard/.MainActivity
```

Build with `SERVER_LIVE_API` unset: the shell serves `/api` same-origin through its own proxy, and pointing the meta tag at a plain `http://` origin gets every fetch blocked as mixed content.

## Wake alarm

With `WAKE_TOKEN` set in the server environment, the tablet rings a full-volume siren with a flashing screen until its charger is unplugged (or 30 minutes pass). From any machine on the LAN:

```sh
server/tools/wake-me.sh        # ring the tablet
server/tools/wake-me.sh stop   # silence it remotely
```

The token file defaults to `~/.config/server-live/wake-token`. The tablet long-polls the server, so the alarm starts within a second of the request.

## Structure

- `data.js` is the synthetic source. A real backend can replace it by emitting the same topics.
- `app.js` holds the rendering, the 30fps chart loop, the carousel and the night schedule. Timings are in `CONFIG` at the top.
- `styles.css` holds the Material 3 dark color tokens, generated from the red seed `#c62828`, and scales the whole layout from the root font size.

Roboto and the Material Symbols icons are bundled, so the dashboard needs no external requests.

## Widget Studio

`studio/` is the widget customization page of this project — open `studio/`
from the tune icon in the top bar (or go to `/studio/`). In the same Material 3
dark style, it is a small board builder where nothing is hardcoded:

- add, duplicate, remove and drag-reorder widgets: Stat, Chart, Gauge, Meter,
  Clock, Note, Quick links and List
- customize everything per widget: title, icon, width and height, colors,
  units, warn/critical thresholds, and type-specific options
- every number comes from a *source* (a live random walk or a fixed value)
  created and tuned in the Sources panel
- the board persists in `localStorage` and exports/imports as JSON; the
  starter board lives in `studio/defaults.js` as plain data

Widget types are registered in `studio/widgets.js` with a schema, so the
editor forms are generated and a new type needs no other change.
