# BotC Virtual Cam

A lightweight, 100% local Chrome and Firefox extension that adds a virtual camera (**BotC Virtual Cam**) to [Blood on the Clocktower Online](https://botc.app). Display any image, animated GIF, or looping video (up to 60 seconds) in your video tile instead of a physical webcam.

![BotC Virtual Cam settings menu](docs/screenshot.png)

## How it works

- Registers a `480×480` virtual camera (`BotC Virtual Cam`) on `botc.app` using standard WebRTC / `MediaDevices` APIs, while keeping your real microphone for voice chat.
- Automatically adapts any image (PNG, JPEG, WebP, SVG), animated GIF/WebP, or browser-supported video (MP4, WebM, MOV, etc.) to the square camera format — cropping to center or fitting with bars, trimming clips longer than 60 s, and stripping video audio.
- Supports both **15 fps** (default) and **30 fps** (smooth) modes, keeps animating even when you switch browser tabs, and never uploads or sends your files anywhere (everything stays in local browser storage).

## Installation

Download the latest release file from the **[Releases](https://github.com/brunomircevski/botc-virtual-cam/releases)** page:

### Chrome / Edge / Brave / Chromium
1. Download `botc-virtual-cam-chrome-v*.zip` and unzip it into a folder you want to keep.
2. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`) and enable **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.

### Firefox
- **If the release `.xpi` is signed:** download `botc-virtual-cam-firefox-v*.xpi` and open or drag it into Firefox to install permanently.
- **If installing an unsigned `.xpi`:** open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and select the downloaded `.xpi` (note: temporary add-ons reset when Firefox restarts; Developer Edition / Nightly also allow permanent unsigned installs).

## Usage

1. Click the **BotC Virtual Cam** toolbar icon to open the settings tab.
2. Drop an image, GIF, or video onto the preview (or click **Choose file…**).
3. Reload any already-open `botc.app` tab.
4. In `botc.app`, open **Video Settings**, select **BotC Virtual Cam**, and turn your camera on.
5. Changes to your image, video, framing, or background apply live mid-game.

Ready-to-use sample files are included in [`examples/`](examples/) (`botc.jpeg`, `botc_christmas.mp4`, and `botc_snow.mp4`).

## Development

Build both browser packages (`dist/chrome/`, `dist/firefox/`, `.zip`, and `.xpi`):

```bash
node scripts/build.mjs
```

Run the local browser test pages:

```bash
python3 test/server.py . 8765
# Open http://127.0.0.1:8765/test/test.html and http://127.0.0.1:8765/test/video-test.html
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for technical and design details.

## License

[MIT](LICENSE)
