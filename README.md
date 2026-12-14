# Stream Adblocker

Block video, banner, and overlay ads on **Twitch**, **Kick**, and **Peacock** directly in your browser — no proxies, no accounts, and no tracking.

## Supported Platforms

- **Twitch** — Blocks live pre-rolls, mid-rolls, VOD ads, banners, and overlays while keeping streams in HD.
- **Kick** — Blocks live ads, VOD ads, end-of-stream ads, and page banners.
- **Peacock** — Blocks pre-rolls, mid-rolls, pause ads, and live channel ad breaks.

## Features

- Toggle each platform and individual filter options on or off from the popup.
- Whitelist favorite Twitch or Kick channels anytime.
- Per-tab blocked ad counter on the toolbar icon and separate totals per platform.
- Optional floating notice on the video player when ads are blocked (off by default).
- All settings and counts stay locally in your browser.

## Install

- **Chrome / Helium / Chromium (120+):** Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and choose `dist/chromium`.
- **Firefox (142+):** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and select `release/stream-adblocker-firefox-mv3.zip`.

Refresh any open Twitch, Kick, or Peacock tabs after installing.

## Build from Source

Requires Node.js 22+.

```sh
npm ci
npm run build
```

`npm run build` (or `npm run package`) outputs unpacked builds to `dist/chromium` and `dist/firefox`, along with store packages in `release/`:

- `release/stream-adblocker-chrome-mv3.zip` (Chrome Web Store)
- `release/stream-adblocker-firefox-mv3.zip` (Firefox Add-ons)
- `release/stream-adblocker-source.zip` (Firefox AMO source review)

Run `npm run check` to lint, typecheck, test, and build all packages.
