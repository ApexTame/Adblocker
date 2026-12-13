# Twitch Adblocker

A Manifest V3 extension for desktop Chromium 120+ (including Helium) and Firefox 142+ that blocks Twitch pre-rolls, mid-rolls, VOD ads, banners and overlays directly in the browser — with no proxies or external servers.

## Install

- **Chromium / Helium** — Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select `dist/chromium`. Extract the Chromium ZIP first if using the archive.
- **Firefox** — Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select `dist/twitch-adblocker-firefox.zip`. Firefox removes temporary add-ons on restart.

Refresh Twitch tabs after installing or rebuilding. Avoid running multiple Twitch player adblockers at the same time.

## How it works

All requests stay directly between your browser and Twitch:

- **Pre-roll prevention:** Rewrites live `PlaybackAccessToken` requests on non-whitelisted channels to use the `embed` player type without device-ID headers, preventing most pre-rolls before playback starts.
- **Seamless HD mid-roll recovery:** Prewarms clean backup streams (`site@android`, `site@ios`, `embed`, `popout`, `channel_home_live`, `picture-by-picture`, `autoplay`) matching your selected video quality, frame rate and codec, and switches back cleanly when the break ends.
- **Live archive fallback:** When every live backup carries ads, falls back to the channel's live recording archive (`RECORDING` VOD) at matching HD quality and codec with monotonic sequence numbering.
- **Blank segment fallback:** Any remaining unreplaced ad segments are answered in memory with a minimal blank fMP4 segment so commercials never render, while a lightweight buffer gap-jumper prevents playback stalls.
- **CSAI, VOD & display blocking:** Answers `edge.ads.twitch.tv` (and VOD ad hosts) with empty responses, blocks ad networks via `declarativeNetRequest`, and hides banners, channel skins, shoppable cards and lingering ad overlays via CSS.

## Controls & UI

- **Toolbar ad counter badge** — Displays the live number of ads blocked on the current Twitch tab directly on the extension icon.
- **Video ads** — Enables or disables live stream and VOD ad blocking.
- **Display ads** — Independently controls banners, shoppable cards and overlay filtering.
- **Adblocker notification** — Optional dark-black floating notice shown on the player during active ad breaks (off by default so viewing stays unobstructed), with a live preview in the popup.
- **Channel whitelist** — Allows video ads on a specific channel while keeping display filtering independent.

Preferences and total blocked counts live in local extension storage with no analytics or viewing history.

## Project layout

```text
manifest.ts             # Manifest V3 generator for Chromium and Firefox
vite.config.ts          # Vite + Sass bundler, icon rasterizer and ZIP packager
src/
  assets/
    icons/              # Vector brand mark (rasterized to 16..128px PNGs)
    style/              # Dark-black theme, popup, overlay and content SCSS
  background/           # Service worker, toolbar badge manager and DNR rules
  common/               # Shared settings, activity types, formatters and playback engine
    playback/           # GQL, backup pool, blank fallback, recovery and modular HLS parser
  content/              # Isolated bridge, MAIN world hooks and player worker wrapper
  player/               # MSE gap-jumper and Shadow DOM blocking overlay controller
  ui/
    components/         # Reusable React UI components (Header, Channel, Stats, Overlay, etc.)
    popup/              # Popup entrypoint, state hook and layout
tests/                  # Node unit tests and Playwright Chromium integration suite
```

## Development

Use Node.js 22.18+ and npm.

```sh
npm ci
npm run check
npm run test:extension
```

`npm run check` runs ESLint, Prettier checks, TypeScript, unit tests and both browser builds (`dist/chromium`, `dist/firefox` and ZIP archives).

Design informed by [Purple-adblock](https://github.com/arthurbolsoni/Purple-adblock) and [TTV-AB](https://github.com/GosuDRM/TTV-AB). Toolbar icons are generated from `src/assets/icons/mark.svg`. Popup icons use Lucide.
