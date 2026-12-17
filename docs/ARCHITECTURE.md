# Architecture & Design Notes

This document summarizes the non-proprietary behavioral requirements and design decisions behind **BotC Virtual Cam** for future maintenance and development.

## Web App Integration Requirements

These conclusions describe the standard browser WebRTC / MediaDevices behavior required for a virtual camera to work reliably with [botc.app](https://botc.app):

1. **Device discovery (`enumerateDevices`)**:
   - The app enumerates `videoinput` devices to populate its camera picker and probes `getUserMedia({ video: true })` when no labels are available.
   - Machines without a physical webcam have zero `videoinput` devices, so the virtual camera must inject a synthetic `MediaDeviceInfo` entry (`kind: "videoinput"`). Placing it first makes it the default when no camera has been saved yet.
   - Dispatching a `devicechange` event on `navigator.mediaDevices` prompts the page to refresh its device list when the virtual camera is toggled on/off.
2. **Stable device ID**:
   - The app persists the user's selected camera `deviceId` in browser storage across reloads.
   - `DEVICE_ID` (`botc-virtual-cam-0001`) must remain constant so users do not need to re-select the camera every session.
3. **Camera permission check**:
   - Setup flows may query `navigator.permissions.query({ name: "camera" })`. Returning `{ state: "granted" }` while the virtual camera is enabled prevents "camera blocked" errors on machines with no physical camera.
4. **Square 480×480 video output**:
   - Avatar tiles expect a 1:1 square stream at `480×480` (minimum `320×320`).
   - Non-square images, GIFs, and videos are automatically center-cropped (`cover`) or letterboxed (`contain`) onto a `480×480` canvas.
   - `track.getSettings()` reports `{ width: 480, height: 480, aspectRatio: 1, frameRate: 15 | 30, deviceId, groupId }`, and `track.applyConstraints()` resolves cleanly as a no-op.
5. **Continuous frames & background-tab safety**:
   - WebRTC video producers close if the `MediaStreamTrack` ends or stalls.
   - The virtual track is backed by `canvas.captureStream(30)` driven by a **Web Worker `setInterval`** (browser tabs throttle `requestAnimationFrame` and main-thread timers when backgrounded, whereas Worker timers keep ticking). The ticker dynamically runs at `15 fps` for static images / 15 fps clips and `30 fps` for 30 fps clips without restarting tracks.
   - A 1-pixel alpha toggle on every tick keeps the canvas dirty so WebRTC encoders continue emitting frames even for static images.
6. **Audio passthrough**:
   - When `getUserMedia` requests both audio and video, audio is requested from the original `getUserMedia({ audio, video: false })` and combined with the virtual video track. Video files have their audio stripped during import.
7. **Self-view mirroring**:
   - The app mirrors the local preview by default (like a physical webcam); remote players always receive the unmirrored image.

## Extension Structure

```text
src/
├── manifests/
│   ├── base.json       # Shared MV3 fields (permissions, icons, content scripts)
│   ├── chrome.json     # Chrome MV3 service_worker background
│   └── firefox.json    # Firefox MV3 background scripts + gecko settings
├── background.js       # Opens options page in a tab when toolbar icon is clicked
├── bridge.js           # ISOLATED-world content script bridging extension storage -> page
├── inject.js           # MAIN-world content script patching MediaDevices & Permissions
├── extract.js          # Media normalizer (static images, animated GIF/WebP/APNG, videos <= 60s)
├── options.html        # Settings & preview UI
├── options.js          # UI controller and storage persistence
└── icons/              # SVG source and 16/32/48/128 px PNG icons
```

### World Boundary & Chunked Messaging

- `inject.js` runs at `document_start` in `world: "MAIN"` so it patches `navigator.mediaDevices` before the web app initializes. Because MAIN-world scripts cannot call extension APIs, `bridge.js` runs in the `ISOLATED` world and forwards settings/media via `window.postMessage` using JSON strings (avoiding cross-world object wrapper issues in Firefox).
- Settings and `videoMeta` are stored separately from `videoFrames` in `storage.local`, so toggling framing, background color, or enable state does not re-read or re-transfer frame arrays.
- Animation frames are transferred in 30-frame chunks tagged with a media `id` so long clips (up to 60 s) do not stall the page thread.

### Media Pipeline (`extract.js`)

- **Why extracted frames instead of a live `<video>` element**: Chromium pauses offscreen/hidden `<video>` decoding in background tabs, which freezes a `canvas.captureStream()` webcam feed whenever the user switches tabs. Pre-extracted frames keep animating reliably in background tabs.
- **Sliding-window frame cache**: Both `inject.js` and `options.js` store compact data-URL strings and decode only a small circular lookahead window (~8–10 `<img>` elements at a time), keeping decoded bitmap RAM under ~10 MB even for 600-frame clips at 30 fps.
- **Parallel video extraction**: For standard videos (MP4, WebM, MOV, OGG, MKV, etc.), `extract.js` runs up to 4 parallel `<video>` decoders across timeline chunks, cutting import time by ~2× while trimming to 60 s max, stripping audio, scaling short side ≤ `480 px` and long side ≤ `864 px`, and encoding to WebP (with JPEG fallback).
- **Frame rate & memory cap (600 frames max)**: Users can choose **15 fps** (default) or **30 fps** (smooth). Short clips (≤ 20 s) get the full 30 fps; longer clips step down automatically so total frames stay ≤ 600 (`Math.floor(600 / duration)`), with adaptive WebP quality (`0.72` / `0.66` / `0.58`).
- **Animated images** (GIF, animated WebP, APNG): decoded via `ImageDecoder` with per-frame timing resampled to uniform FPS (capped at 60 s), reusing encoded frame strings across repeated sample ticks.
- **Static images**: decoded via `createImageBitmap` (respecting EXIF orientation), downscaled to at most `1024 px` on the longest side, preserving transparency for alpha-capable formats.

## Browser Packaging & Signing

- `scripts/build.mjs` merges `base.json` with `chrome.json` or `firefox.json` into `dist/chrome/` and `dist/firefox/`, then packs `dist/botc-virtual-cam-chrome-v<ver>.zip` and `dist/botc-virtual-cam-firefox-v<ver>.xpi`.
- **Firefox MV3**: targets Firefox 140+ (supports static `"world": "MAIN"` content scripts, automatic host permission grants on install, and `data_collection_permissions: { required: ["none"] }`).
- **Automated releases**: `.github/workflows/release.yml` builds both packages on `v*` tags. If `AMO_JWT_ISSUER` and `AMO_JWT_SECRET` repository secrets are configured, the workflow signs the `.xpi` via Mozilla's free *unlisted* (self-distributed) channel so standard Firefox users can install it permanently in one click.
