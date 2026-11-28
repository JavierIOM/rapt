# Changelog

## [3.7.1] - 2026-11-28

### Fixed
- The device card read "Firmware Unknown" permanently, since the RAPT Brew stream carries no firmware version. The line under the device name now shows only what is known, and disappears when there is nothing

## [3.7.0] - 2026-11-27

### Changed
- The dashboard, the desk display and the Telegram bot now run on the RAPT Brew Data Stream instead of the legacy `api.rapt.io`, which stopped receiving the Pill's readings on 25 Nov and is deprecated on 31/12/26. `hydrometers.js` builds the same response shape from the deliveries `rapt-stream.mjs` stores, so no client changed. Gravity arrives as SG and is converted to RAPT units as before
- Gravity velocity is computed from the readings (points per day against the reading nearest 24 hours earlier), since the stream does not carry it
- The stream sends every 15 minutes where the old API was hourly, so readings older than 12 hours are thinned to one an hour. A full week is about 200 readings and 32KB, under what the desk display handled before
- `bot-webhook.js` reads `hydrometers.js` instead of calling RAPT itself, so the bot and the dashboard always show the same numbers, and `/abv` has an OG again
- Firmware version is no longer shown, the stream does not include it

### Fixed
- The dashboard showed 72% and 23% ABV in November. When the Pill was lifted out of the liquid it read 1.178 to 1.615, that reading counted as the brew-start jump, and it became the OG. Readings outside 0.980 to 1.150 can no longer start a session or be the OG, and OG is taken once two readings agree within 2 points

### Removed
- All legacy RAPT API calls from `hydrometers.js` and `bot-webhook.js`, with the rate-limit handling that only existed for it

## [3.6.4] - 2026-11-27

### Changed
- The stream receiver is now `rapt-stream.mjs`, a Functions v2 handler, replacing `rapt-stream.js`. Same URL, same behaviour. Strong Blobs consistency (3.6.3) threw in the old Lambda compatibility mode, which lacks the uncached edge URL strong reads need, so every delivery failed; v2 functions get the full Blobs context

## [3.6.3] - 2026-11-27

### Fixed
- `rapt-stream.js` reads and writes Blobs with strong consistency. Each delivery is a read-then-append on the day's key, and with the default eventual consistency a read lagged a write by about 20 seconds in testing, long enough for two close deliveries to overwrite each other

## [3.6.2] - 2026-11-27

### Fixed
- Netlify Blobs was unreachable from every function, so `cold-crash.js` always answered 500 "Blobs unavailable" (cold crash state could not be read or saved, and the desk display logged the 500) and the new `rapt-stream.js` could not store anything. These functions use `exports.handler`, which is Netlify's Lambda compatibility mode, and `@netlify/blobs` 8 only works there after `connectLambda(event)` is called. Both now call it

## [3.6.1] - 2026-11-27

### Changed
- `rapt-stream.js` keeps each delivery's request headers (minus our own token and Netlify's edge headers), so RAPT's undocumented signature header can be worked out. The separate `contentType` and `userAgent` fields are folded into it

## [3.6.0] - 2026-11-27

### Added
- `rapt-stream.js`, a receiver for the RAPT Brew "Data Stream" (formerly webhooks). The Pill stopped reaching the legacy RAPT API on 25 Nov, and RAPT Brew has no public API yet, but it will POST readings to a Custom webhook URL every 15 minutes. Deliveries are stored raw in Netlify Blobs, one key per day, kept for 45 days, so nothing is lost while the payload format is worked out. Needs the header `X-Raptzilla-Token` matching the `RAPT_STREAM_SECRET` env var, and refuses everything if that is not set

## [3.5.5] - 2026-11-27

### Removed
- The twice-daily Telegram summary (07:30 and 19:30 UTC). Its schedule is gone from `netlify.toml`, so nothing sends Telegram messages unprompted any more. The function is kept, and the bot still answers commands when messaged. The block to restore it is commented in `netlify.toml`

## [3.5.4] - 2026-10-11

### Added
- A 60 second in-memory cache in front of RAPT. RAPT now allows only 5 calls a minute per endpoint, so refresh-hammering and the desk display no longer spend that between them
- If RAPT refuses or falls over, the last good data (up to 30 minutes old) is served instead of an error, and the page says "RAPT is busy, showing data from..." rather than going blank
- `sessionStartDate` is now filled from the gravity jump that marks pitching, so "Day N" shows on the dashboard and the desk display without a RAPT profile session. RAPT stopped sending `activeProfileSession` with its October update

### Fixed
- OG would have started sliding a week after pitching. Telemetry was fetched for 7 days, so the gravity jump that marks the brew start fell out of the window and the oldest reading became the OG: on 17 Oct this brew would have shown 1.023 and 1.29% ABV instead of 1.042 and 3.7%. The search window is now 30 days. Only the last 7 days of the session are sent to the browser, so the payload stays the size the desk display expects
- A rate-limited RAPT request came back as a 500 with RAPT's raw error. It is now a 429 with `Retry-After` and a readable message
- A failed load wiped the device cards and showed "No devices found". The cards from the last good load now stay put
- Status messages never reappeared after the first successful load, so later errors were invisible

### Removed
- The no-date telemetry fallback. RAPT now rejects telemetry requests without a date range, so it could only spend a second call against the rate limit and then return nothing
- `fetchProfileSession()`, which was never called

## [3.5.3] - 2026-10-11

### Removed
- The "update available" badge next to the firmware version. It came straight from RAPT's `isLatestFirmware` flag, which reports `false` for a Pill on 1.5.0 while the RAPT app says it is current, and does the same for the BrewZilla. The firmware version still shows

## [3.5.2] - 2026-08-12

### Removed
- Monochrome mode. It never had a button, so it was only reachable by hand-setting the `monochromeMode` localStorage key, and nothing in the UI exposed it. Gone from `main.js`, the Chart.js palette and the two CSS token blocks
- A stale `monochromeMode` key is cleared on load, so anyone who had set it by hand is not left on a theme that no longer exists

## [3.5.1] - 2026-08-12

### Fixed
- Temperature settings did not stick. `fetchHydrometers()` overwrote `tempConfig` with the server's env-var config on every load, and `saveSettings()` triggers a load straight after saving, so your values were wiped a beat after you saved them. The 15 minute auto-refresh did the same. Server thresholds are now the default and a saved override wins
- A threshold of `0` could not be saved. `parseFloat(x) || 18` treated it as missing. Now only an unparseable value falls back, which matters when cold crashing near freezing
- "Reset to defaults" did nothing on its own. It filled the inputs with hardcoded numbers without clearing the saved override, so closing the modal kept the old values. It now drops the override and falls back to the server thresholds

### Changed
- Settings precedence is explicit and documented: saved override, then server env vars, then a hardcoded fallback used only before the first fetch lands

## [3.5.0] - 2026-08-12

Full visual rewrite. Quieter, warmer, one coherent design language across both
themes. No functional changes: every control, calculation and endpoint behaves
exactly as before.

### Added
- `prefers-reduced-motion` support. Bubbles are not created at all when it is set, and every transition and animation collapses
- Tabular figures on all readouts, so digits stop shifting on the 15 minute auto-refresh
- Documented design rules at the top of `style.css`: one accent, one radius scale, no gradients, status colour is semantic only

### Changed
- Light mode is now the default on a first visit. A stored preference still wins
- Single warm copper accent shared by both themes, replacing the old orange-in-light, purple-in-dark split
- Warm neutral surfaces instead of blue-grey slate
- Removed every gradient: fills, buttons, progress bar, and the gradient text on the site title and device names
- Temperature tiles now use a quiet tint with a coloured value, instead of a saturated gradient block with white text
- Alerts are calm tinted bands. The infinite pulse animation is gone
- Cold crash active is a solid accent fill rather than a flashing red glow, and is now clearly distinct from the dark mode toggle
- Background bubbles cut from 60 to 14, slower, no glow, no colour of their own
- Chart restyled: muted per-series colours, thinner lines, points only where they carry meaning. The three right-hand axes dropped their rotated titles and colour their ticks to match their series instead
- Stat tiles merged into one grid so the session stats line up with the main row instead of floating centred
- One radius scale throughout, replacing four competing ones
- Settings modal copy rewritten in plainer language
- OG image redrawn in the new palette. Its gravity curve now falls, which is the direction gravity actually goes
- Page header, footer and refresh button toned down

### Fixed
- Progress bar track was invisible: it referenced `var(--border)`, which was never defined
- Status bar lost its padding and radius on error, because `showStatus()` overwrites `className` and the spacing lived in utility classes. Now styled in CSS
- Device meta no longer collides with the device name on narrow screens
- Em-dashes removed from the on-page alert and tooltip strings

## [3.4.3] - 2026-04-19

### Added
- `/pause` and `/resume` Telegram bot commands — silence all alerts instantly, re-enable with a message

## [3.4.2] - 2026-04-19

### Fixed
- Temperature alerts now fire once per condition and stay silent until temp recovers — removes dependence on Blobs-persisted cooldown timestamps which weren't persisting reliably
- Cold crash blob now read as raw string (`ccRaw === 'true'`) instead of `type:'json'` boolean — fixes cold crash mode silently failing to suppress low-temp alerts
- Gravity stall alert now fires once and stays silent until gravity moves again — same fix as above

## [3.4.0] - 2026-04-17

### Added
- Telegram bot now accepts incoming commands — `/temp`, `/gravity`, `/abv`, `/battery`, `/status`, `/help`
- `netlify/functions/bot-webhook.js` — receives Telegram webhook POSTs, queries live RAPT data, replies inline
- Bot ignores messages from any chat other than the configured `TELEGRAM_CHAT_ID`

## [3.3.2] - 2026-04-15

### Fixed
- `daily-summary.js`: OG was being fetched via a redundant `/api/Profiles/GetProfiles` call and treated as RAPT units when it's actually in SG format (e.g. 1.047) — causing ABV to report as ~0.35% instead of the correct value. Now reads `device.activeProfileSession.originalGravity` directly and normalises to RAPT units, matching the fix applied to `hydrometers.js`

## [3.3.1] - 2026-04-14

### Changed
- Removed Gravity Velocity stat card — value is still used internally for ETA calculation but no longer displayed

## [3.3.0] - 2026-04-14

### Added
- **Brew Day counter** — shows which day of fermentation you're on (e.g. "Day 3"), derived from profile session start date
- **Target FG stat card** — displays the target final gravity set in the RAPT profile
- **Estimated Final ABV** — calculated from OG and target FG, shown alongside current ABV
- **ETA to FG** — days remaining to hit target gravity based on current gravity velocity; only shown when gravity is actively dropping
- **Fermentation progress bar** — full-width bar from OG to target FG showing how far through fermentation you are, with % label
- `device.og`, `device.targetFG`, `device.sessionStartDate` now exposed in API response for frontend use

### Fixed
- Gravity stat card now displays in SG format (e.g. 1.045) instead of raw RAPT units (e.g. 1045.120)

## [3.2.0] - 2026-04-14

### Added
- Cold crash endpoint now requires `Authorization: Bearer <COLD_CRASH_SECRET>` on POST requests — set `COLD_CRASH_SECRET` in Netlify env vars to enable; GET (read state) remains open
- Frontend prompts for the password on first cold crash toggle and stores it in localStorage; wrong password reverts the toggle, clears the stored secret, and prompts again next time

## [3.1.0] - 2026-04-14

### Added
- Cold crash mode now suppresses low-temperature Telegram alerts server-side — toggling the Cold Crash button syncs state to Netlify Blobs via a new `cold-crash` function so `temp-monitor.js` can read it; high-temp alerts still fire as normal
- On page load, cold crash state is fetched from the server and treated as authoritative (overrides stale localStorage)
- New `netlify/functions/cold-crash.js` — GET returns current state, POST sets it

## [3.0.0] - 2026-04-14

### Fixed
- Profile name (e.g. "Helles") now correctly displayed on device card — was never appearing because `fetchProfileSession()` wasn't finding it; name is now read directly from `device.activeProfileSession.name` which is already present on the GetHydrometers response
- Critical OG unit bug: `activeProfileSession.originalGravity` is in SG format (e.g. 1.047) but was being divided by 1000 as if it were RAPT units, giving an absurd `ogSG` of 0.001047 and zeroing out all ABV/attenuation calculations — now normalised correctly (`< 2.0 → × 1000`)
- Session start date now read directly from `activeProfileSession.startDate` instead of via a redundant second API call to `/api/Profiles/GetProfiles`
- Removed unnecessary `fetchProfileSession()` call in the active-session branch — all needed data (name, OG, startDate) is already on `device.activeProfileSession`
- Removed diagnostic logging for `activeProfileSession` keys/raw dump added in the previous session

## [2.9.0] - 2026-04-14

### Fixed
- Gravity velocity outlier values from the RAPT API (e.g. -209,000 ppd) no longer blow up the chart scale — values beyond ±100 ppd are treated as null/gap points
- Gravity velocity stat card now shows N/A instead of displaying absurd outlier values

## [2.8.0] - 2026-04-14

### Fixed
- `temp-monitor.js`: null temperature no longer crashes the device loop — `device.temperature == null` is now guarded, logs a skip and continues cleanly
- `daily-summary.js`: attenuation no longer outputs `NaN%` when OG equals current gravity (division by zero) — guarded with `ogSG > 1.0` check, omits line if invalid
- `daily-summary.js`: null temperature readings no longer corrupt 24h avg/min/max stats or trigger false "Below safe min" status — nulls filtered before stats calculation
- `Content-Length` header now uses `Buffer.byteLength()` instead of `.length` across all three functions — correct for non-ASCII characters in credentials
- `.gitignore` updated to exclude entire `.claude/` folder rather than just `settings.local.json`
- Stale "08:00 UTC" schedule comment in `daily-summary.js` corrected to "07:30 and 19:30 UTC"

## [2.7.0] - 2026-04-14

### Added
- Daily brew summary via Telegram at 08:00 UTC — current gravity (SG), OG, ABV, attenuation, gravity velocity, 24h avg/min/max temperature, battery, reading count
- `netlify/functions/daily-summary.js` — scheduled Netlify Function (`0 8 * * *`)

## [2.6.0] - 2026-04-14

### Added
- Gravity stall detection — alerts via Telegram if gravity hasn't changed by more than 2 points over 48 hours
- Stall alert message includes current gravity in SG format and a prompt to check if fermentation is complete or stuck
- Stall alerts have independent cooldown (default 6 hours) via `STALL_COOLDOWN_MINUTES` env var
- `GRAVITY_STALL_THRESHOLD` env var (optional, default 2 RAPT gravity units) to tune sensitivity
- Telemetry fetch window extended from 2h to 49h to support stall detection

### Changed
- `getDeviceReadings` now returns full 49h telemetry array per device for stall analysis
- Temperature and stall alert state tracked under separate keys for independent cooldown behaviour

## [2.5.0] - 2026-04-14

### Added
- Telegram temperature alerts via `@raptzilla_bot` — scheduled check every 15 minutes
- `netlify/functions/temp-monitor.js` — scheduled Netlify Function that fetches latest device readings and sends Telegram alerts for danger/warning temperature conditions
- Alert cooldown via Netlify Blobs (`@netlify/blobs`) — prevents repeat alerts within a configurable window (default 60 min)
- Four alert levels: danger-high, danger-low, warning-high, warning-low — each with independent cooldown tracking
- Monitor self-alerts via Telegram if it fails to fetch data
- `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` env vars
- `ALERT_COOLDOWN_MINUTES` env var (optional, default 60)

### Changed
- `netlify.toml` — added `[functions."temp-monitor"]` with `schedule = "*/15 * * * *"`

## [2.4.0] - 2026-04-14

### Added
- OG image generated at `public/og-image.png` (1200x630, fermentation-themed dark design)
- `scripts/generate-og.mjs` — sharp-based OG image generator, auto-runs before build
- `fb:app_id` meta tag added to index.html
- `og:image`, `og:image:width`, `og:image:height` and `twitter:image` meta tags
- CSS `--accent` variable (`#F56400`) for consistent orange accent across all themes
- `.time-range-select` CSS class — theme-aware select element replacing hardcoded `bg-white`
- Focus-visible rings on all interactive elements (buttons, inputs, select, links)
- `.device-card-header`, `.device-name`, `.device-meta`, `.device-id`, `.device-stats`, `.firmware-update` CSS classes for theme-aware device card content
- `.site-title`, `.site-subtitle`, `.site-footer`, `.footer-link`, `.footer-sep`, `.footer-muted`, `.refresh-btn`, `.status` CSS classes replacing hardcoded Tailwind dark-only colours

### Changed
- Dark mode is now the default — first-visit users see dark theme; light mode preference is persisted in localStorage
- `og:url` and `twitter:url` corrected from `rapt-dashboard.netlify.app` to `rapt.rockyroo.fish`
- Light theme palette updated to owner spec: page `#FAF7F4`, cards `#FFFFFF`, text `#222222`, secondary `#595959`, borders `#D9D9D9`
- Theme toggle buttons are now fully visible in light mode (were white-on-transparent, invisible)
- Modal, settings inputs, and all form elements now use CSS custom properties — work correctly in all four themes
- Chart.js legend, axis labels, tick colours, and grid lines now adapt correctly to dark/light mode
- Device card name, metadata, IDs, and firmware badge now use CSS variables (were hardcoded Tailwind classes)
- Header title, subtitle, status bar, footer, and refresh button now theme-aware

### Fixed
- Emoji removed from all alert banners: `⚠️ Low Battery Warning`, `🌡️ High Temperature Warning`, `🌡️ Low Temperature Warning`, `⚠️ Update Available`
- Time range select was hardcoded `bg-white` — broke in dark mode; now uses `.time-range-select`
- Modal content, header/footer borders, setting labels/descriptions/inputs all converted to CSS variable-driven styles
- Body element no longer carries a hardcoded Tailwind purple gradient class — light/dark backgrounds are fully CSS-controlled

## [2.3.0] - 2026-04-14

### Fixed
- Old brew data no longer shown when a new brew session starts — telemetry is now filtered to the current session only
- Session detection uses profile session start date (from RAPT.io API) when available, falling back to gravity-jump detection (threshold: 8 gravity points) for sessions without profile data
- OG fallback now correctly uses the first reading of the current session, not historical data

## [2.2.0] - 2026-04-13

### Added
- Favicon and comprehensive SEO meta tags

### Changed
- Updated documentation and version display to v2.2.0

### Fixed
- CORS restriction hardened to specific allowed origins
- Conditional verbose logging behind `DEBUG` env var (disabled by default)

## [2.1.0]

### Added
- Cold crash mode — suppresses low-temperature warnings when intentionally crashing
- Monochrome theme option
- Configurable temperature warning/danger thresholds (persisted in localStorage)
- Settings modal with reset-to-defaults

## [2.0.0]

### Added
- Multi-axis Chart.js charts (temperature, ABV, attenuation, gravity velocity)
- Time range selector per device (6h, 12h, 18h, 24h, 36h, all time)
- Dark/light mode toggle
- Animated floating bubbles background
- Low battery and temperature alert banners
- Firmware update available indicator

## [1.0.0]

### Added
- Initial release — RAPT.io API integration via Netlify Function
- Real-time temperature, gravity, ABV, and attenuation display
- ABV and attenuation calculated from telemetry with OG from profile session or manual override
