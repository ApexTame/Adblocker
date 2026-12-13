# Twitch Adblocker

Twitch Adblocker blocks Twitch pre-rolls, mid-rolls, VOD ads, banners, and overlays directly in the browser without external proxies. It uses TypeScript, React, SCSS, and Vite and ships Manifest V3 addons for Chromium/Helium and Firefox.

## Product priorities

- **Keep viewing unobstructed and HD.** Never cover the video or alter viewer mute/volume state during ad breaks. Always prioritize HD backup streams and HD live archives before stepping down to low-resolution fallbacks, and automatically upgrade back to HD once clean.
- **Stay zero-proxy and lightweight.** Keep all requests directly between the browser and Twitch. Avoid repeated DOM scans, background polling leaks, and heavy runtime bundles in page/worker hooks.
- **Support both browsers.** Account for Chromium and Firefox differences in MV3 background runtimes (`service_worker` vs. `scripts`), `scripting`, `declarativeNetRequest`, and `action` badge APIs.
- **Respect saved state and privacy.** Persist only user preferences and local blocked counts in `chrome.storage.local`. Never log or copy channel names, whitelists, tokens, or auth headers into debug info or commits.

Find the root cause, make the smallest correct change, and remove obsolete code. Follow the maintainer's scope and explain real platform constraints clearly.

## Common traps

- **Wrong checkout or loaded build.** Before editing, confirm the checkout path, branch, and working changes. Before browser testing, rebuild and verify the loaded unpacked addon comes from `dist/chromium` or `dist/firefox` in this checkout.
- **Session correlation and low-res lock-in.** Twitch ties ad state to `Authorization`, `X-Device-Id`, and `Client-Session-Id`, and reuses session IDs on cached masters. Anonymous backup requests must strip all three headers, and any temporary 480p fallback must periodically probe fresh HD sessions instead of staying locked on 480p for the full break.
- **Stale playlists and worker races.** Twitch creates its player worker from a Blob URL and may revoke it immediately, and a switched backup stream can restart `EXT-X-MEDIA-SEQUENCE` at zero. Preserve bounded Blob capture, monotonic live sequence alignment, and generation checks so late responses never revive an ended break.
- **Incomplete cleanup.** Release timers, listeners, Shadow DOM overlays, and worker references on navigation, channel switches, disable/re-enable, or `pagehide`.

## Cover the affected paths

- **Browsers:** Chromium/Helium 120+ and Firefox 142+.
- **Surfaces:** Live channels, VODs, embedded players (`player.twitch.tv`), popout/moderator views, and non-Twitch pages (must remain untouched).
- **Lifecycle:** Initial channel load (pre-roll rewrite), consecutive mid-rolls with short clean gaps, SPA channel navigation, reload, disable/re-enable, and whitelisting.
- **State:** Default and saved settings, per-tab toolbar badge counts, persistent `totalBlocked`, and optional in-player tooltip (`Player overlay` off by default).

Exercise the applicable cases and state clearly what was tested with controlled fixtures vs. live streams.

## Development and verification

| Task                       | Command or location                                                                                |
| -------------------------- | -------------------------------------------------------------------------------------------------- |
| Install dependencies       | `npm ci`                                                                                           |
| Full source check + build  | `npm run check` (ESLint, Prettier, TypeScript, Node unit tests, Vite build for Chromium & Firefox) |
| Build both browsers + ZIPs | `npm run build` (`vite build` -> `dist/chromium`, `dist/firefox`, and ZIP archives)                |
| Unit tests only            | `npm test` (`node --test tests/*.test.ts`)                                                         |
| Chromium integration test  | `npm run test:extension` (Playwright against `dist/chromium`)                                      |
| Format all files           | `npm run format`                                                                                   |

- Fix lint, format, typecheck, and test failures before handoff. Run `npm run check` and `npm run test:extension` after changes affecting playback, background, content scripts, or popup/overlay UI.
- Run `git diff --check` before committing or handing off. Distinguish controlled Playwright/unit checks from live Twitch observations and note any unverified browser or live ad-break paths.

## Runtime ownership

| Runtime              | Responsibility                                                                                                                                                                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Twitch page (`MAIN`) | `src/content/page.ts` intercepts `fetch`, `XMLHttpRequest`, `URL.createObjectURL`, and `Worker`; rewrites live `PlaybackAccessToken` requests; blocks CSAI/VOD ad hosts; mounts `src/player/continuity.ts` and `src/player/shield.ts`.        |
| Player worker        | `src/content/worker.ts` prepends to Twitch's player worker Blob, intercepts `.m3u8` fetches through `src/common/playback`, and relays GQL/catalog lookups to the page.                                                                        |
| Isolated bridge      | `src/content/bridge.ts` syncs `chrome.storage.local` settings into the page, tracks per-channel stats, and reports blocked ad counts to background for the toolbar badge.                                                                     |
| Background           | `src/background/background.ts`, `src/background/badge.ts`, and `src/background/rules.json` manage content script registration, DNR display rules, toolbar badges, and `totalBlocked`. Avoid assuming memory survives service worker restarts. |
| Playback engine      | `src/common/playback/` owns GQL helpers (`gql.ts`), modular HLS parsing/cleaning/rewriting (`hls/`), HD-first backup pool (`backups.ts`), blank segment fallback (`blank.ts`), and recovery state machine (`recovery.ts`, `playback.ts`).     |
| Popup & overlay UI   | `src/ui/popup/` and `src/ui/components/` own the React popup and build-time static `BlockingBadge` markup; `src/player/overlay.ts` updates the Shadow DOM tooltip in place.                                                                   |

Validate all cross-world `postMessage` and `runtime.onMessage` payloads at runtime boundaries. Keep host permissions and manifest capabilities minimal.

## Code conventions

- **Types and clarity.** Keep strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`). Validate `unknown` inputs, avoid `any`, keep modules focused and well-spaced, and extract shared helpers instead of duplicating request or parsing logic.
- **UI and styling.** Keep all styles in SCSS under `src/assets/style/` with shared dark-black tokens in `src/assets/style/_theme.scss` (`#050506` canvas, `#0b0b0e` surfaces, `#1e1e26` borders, `#9146ff` accent). Keep reusable React controls in `src/ui/components/` and popup orchestration in `src/ui/popup/`.
- **Build pipeline.** `manifest.ts` defines both browser manifests; `vite.config.ts` compiles SCSS, builds the popup, bundles standalone IIFE scripts (`background.js`, `bridge.js`, `page.js`, `worker.js`), rasterizes `src/assets/icons/mark.svg`, and packages both ZIPs.

## Delivery

- Document durable decisions and browser quirks in place and remove obsolete code. Keep scratch files, logs, and credentials out of tracked source and commits.
- Use [commit](.agents/skills/commit/SKILL.md) for commit messages.
- Commit, merge, or push only within the user's request, preserving unrelated work. In the handoff, summarize what changed, what was verified, and any remaining limitations.
