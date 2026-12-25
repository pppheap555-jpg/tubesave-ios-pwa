# TubeSave — iOS Web App / PWA (YouTube Video & MP3 Downloader)

An iOS-inspired Progressive Web App (PWA) with a FastAPI + `yt-dlp` + `ffmpeg` backend. Open it in **Safari on iPhone** and tap **Add to Home Screen** to use it like a native app — no Xcode or Mac required.

## Features

- **Video Info & Thumbnail Preview** — Fetches title, channel, duration, view count, upload date, and high-res thumbnail before downloading.
- **MP4 Video Downloads** — `360p (SD)`, `720p (HD)`, and `1080p (Full HD)` with H.264/AAC preference for smooth playback in iOS Photos and Files.
- **MP3 Audio Extraction** — `128 kbps`, `192 kbps`, and `320 kbps` via `ffmpeg` with embedded metadata.
- **Live Download Progress** — Real-time percentage, speed, ETA, and status updates (`downloading` → `converting` → `ready`).
- **iOS-Native PWA Experience** — Light & Dark mode, frosted navigation and tab bars, iPhone safe-area insets, custom Home Screen icon, offline app shell caching, and recent download history (`localStorage`).

## Quick Start (Local Computer)

### Requirements
- Python 3.10+
- `ffmpeg` (`brew install ffmpeg` on macOS, `sudo apt install ffmpeg` on Ubuntu/Debian, or `winget install Gyan.FFmpeg` on Windows)
- A JavaScript runtime such as **Node.js**, **Deno**, or **Bun** (recommended for modern `yt-dlp` YouTube extraction; automatically detected by `server.py`)

### Install & Run

```bash
cd yt-downloader-pwa
pip install -r requirements.txt
chmod +x start.sh
./start.sh
```

> **Note on HTTP 403 / Bot Checks:** YouTube frequently blocks direct media downloads from cloud/datacenter IP addresses with `HTTP Error 403: Forbidden`. Running TubeSave on your own computer/home Wi-Fi works best. If running on a server that needs authentication, set `export YTDLP_COOKIES_FILE=/path/to/cookies.txt` before starting.

Or run with Docker:

```bash
docker build -t tubesave .
docker run -p 8000:8000 tubesave
```

## Using on iPhone

1. Make sure your iPhone is on the same Wi-Fi network as the computer running TubeSave (or deploy the Docker container to a cloud host with HTTPS).
2. Find your computer's local IP address (e.g., `192.168.1.25`).
3. Open **Safari** on your iPhone and navigate to `http://192.168.1.25:8000` (or your HTTPS deployment URL).
4. Tap the **Share** button → **Add to Home Screen** → **Add**.
5. Launch **TubeSave** from your Home Screen.

> **Tip:** If you host the static frontend separately from the Python backend, open the **Install** tab inside TubeSave and enter your custom **Backend Server URL**.

## Legal Notice

Only download content you own or have permission to save, and follow YouTube's Terms of Service and applicable copyright laws.
