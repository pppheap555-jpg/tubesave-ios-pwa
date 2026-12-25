"""TubeSave — FastAPI backend powered by yt-dlp and ffmpeg for the iOS PWA."""

from __future__ import annotations

import asyncio
import os
import re
import shutil
import threading
import time
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Literal

import yt_dlp
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DOWNLOAD_ROOT = BASE_DIR / "downloads"
DOWNLOAD_ROOT.mkdir(parents=True, exist_ok=True)

JOB_TTL_SECONDS = int(os.getenv("JOB_TTL_SECONDS", "1800"))  # 30 minutes
MAX_CONCURRENT_JOBS = int(os.getenv("MAX_CONCURRENT_JOBS", "4"))
COOKIES_FILE = os.getenv("YTDLP_COOKIES_FILE", "").strip()

ALLOWED_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "www.youtu.be",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
}

THUMBNAIL_HOSTS = {
    "i.ytimg.com",
    "i1.ytimg.com",
    "i2.ytimg.com",
    "i3.ytimg.com",
    "i4.ytimg.com",
    "i9.ytimg.com",
    "img.youtube.com",
    "yt3.ggpht.com",
    "yt3.googleusercontent.com",
}

VIDEO_QUALITIES = [360, 720, 1080]
AUDIO_QUALITIES = [128, 192, 320]

UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE
)
VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")

app = FastAPI(title="TubeSave API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)

jobs: dict[str, dict[str, Any]] = {}
jobs_lock = threading.Lock()
job_semaphore = threading.Semaphore(MAX_CONCURRENT_JOBS)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def has_ffmpeg() -> bool:
    return shutil.which("ffmpeg") is not None


def detect_js_runtimes() -> dict[str, dict[str, str]]:
    runtimes: dict[str, dict[str, str]] = {}
    for name in ("deno", "node", "bun"):
        path = shutil.which(name)
        if path:
            runtimes[name] = {"path": path}
    return runtimes


def build_common_ydl_opts() -> dict[str, Any]:
    opts: dict[str, Any] = {
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "retries": 3,
        "fragment_retries": 3,
    }
    runtimes = detect_js_runtimes()
    if runtimes:
        opts["js_runtimes"] = runtimes
        opts["remote_components"] = {"ejs:github"}
    if COOKIES_FILE and Path(COOKIES_FILE).is_file():
        opts["cookiefile"] = COOKIES_FILE
    return opts


def to_proxy_thumbnail_url(raw_url: str | None) -> str | None:
    if not raw_url:
        return None
    try:
        parsed = urllib.parse.urlparse(raw_url)
        if parsed.scheme == "https" and (parsed.hostname or "").lower() in THUMBNAIL_HOSTS:
            return f"/api/thumbnail?url={urllib.parse.quote(raw_url, safe='')}"
    except Exception:  # noqa: BLE001
        pass
    return raw_url


def validate_youtube_url(raw_url: str) -> str:
    url = (raw_url or "").strip()
    if not url:
        raise ValueError("Please paste a YouTube link.")

    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("Link must start with https:// or http://.")

    hostname = (parsed.hostname or "").lower()
    if hostname not in ALLOWED_HOSTS:
        raise ValueError("Only YouTube links (youtube.com, youtu.be, music.youtube.com) are supported.")

    video_id: str | None = None
    path = parsed.path or ""

    if hostname.endswith("youtu.be"):
        candidate = path.strip("/").split("/")[0]
        if VIDEO_ID_RE.match(candidate):
            video_id = candidate
    else:
        qs = urllib.parse.parse_qs(parsed.query)
        if "v" in qs and qs["v"]:
            candidate = qs["v"][0]
            if VIDEO_ID_RE.match(candidate):
                video_id = candidate
        else:
            for prefix in ("/shorts/", "/embed/", "/live/", "/v/"):
                if path.startswith(prefix):
                    candidate = path[len(prefix):].split("/")[0]
                    if VIDEO_ID_RE.match(candidate):
                        video_id = candidate
                        break

    if not video_id:
        raise ValueError("Could not find a valid YouTube video ID in that link.")

    return f"https://www.youtube.com/watch?v={video_id}"


def sanitize_filename(name: str, fallback: str = "youtube_media") -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\x00-\x1f\x7f]+', " ", name or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    if not cleaned:
        cleaned = fallback
    if len(cleaned) > 120:
        cleaned = cleaned[:120].rstrip(" .")
    return cleaned


def ascii_fallback_filename(name: str) -> str:
    stem, ext = os.path.splitext(name)
    ascii_stem = stem.encode("ascii", "ignore").decode("ascii")
    ascii_stem = re.sub(r"[^A-Za-z0-9._ -]+", "_", ascii_stem).strip(" ._")
    ascii_ext = re.sub(r"[^A-Za-z0-9.]+", "", ext.encode("ascii", "ignore").decode("ascii"))
    return f"{ascii_stem or 'download'}{ascii_ext}"


def format_duration(seconds: int | float | None) -> str:
    if not seconds or seconds <= 0:
        return "Live"
    total = int(seconds)
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    if h > 0:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"


def format_upload_date(raw: str | None) -> str | None:
    if not raw or len(raw) != 8 or not raw.isdigit():
        return None
    months = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun",
        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ]
    year = raw[:4]
    month_idx = int(raw[4:6]) - 1
    day = int(raw[6:8])
    if 0 <= month_idx < 12:
        return f"{months[month_idx]} {day}, {year}"
    return None


def pick_thumbnail(info: dict[str, Any]) -> str | None:
    thumbs = info.get("thumbnails") or []
    best_url = info.get("thumbnail")
    best_score = -1
    for t in thumbs:
        url = t.get("url")
        if not url or not url.startswith("https://"):
            continue
        if ".webp" in url.lower():
            # Prefer jpg thumbnails when equally sized for maximum iOS compatibility
            score = (t.get("width") or 0) * (t.get("height") or 0) - 1
        else:
            score = (t.get("width") or 0) * (t.get("height") or 0)
        if score > best_score:
            best_score = score
            best_url = url
    return best_url


def estimate_format_options(info: dict[str, Any]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    formats = info.get("formats") or []
    duration = float(info.get("duration") or 0)
    ffmpeg_ok = has_ffmpeg()

    # Best audio stream size (prefer m4a)
    best_audio_bytes = 0
    for f in formats:
        if f.get("acodec") != "none" and f.get("vcodec") == "none":
            size = f.get("filesize") or f.get("filesize_approx") or 0
            if not size and duration and f.get("abr"):
                size = int(duration * (float(f["abr"]) * 1000 / 8))
            if size > best_audio_bytes:
                best_audio_bytes = int(size)

    mp4_options: list[dict[str, Any]] = []
    labels = {360: "SD", 720: "HD", 1080: "Full HD"}

    for height in VIDEO_QUALITIES:
        # Look for best video-only stream at or near this height, or progressive mp4
        best_size = 0
        exact_or_available = False

        # Prefer progressive if ffmpeg missing
        if ffmpeg_ok:
            candidates = [
                f for f in formats
                if f.get("vcodec") not in (None, "none")
                and (f.get("height") or 0) > 0
                and (f.get("height") or 0) <= height
            ]
            # Find highest height <= target
            if candidates:
                max_h = max((f.get("height") or 0) for f in candidates)
                exact_or_available = max_h >= height - 60 or height == 360
                tier = [f for f in candidates if (f.get("height") or 0) == max_h]
                # Prefer H.264/mp4 streams
                preferred = [
                    f for f in tier
                    if (f.get("ext") == "mp4" or str(f.get("vcodec") or "").startswith("avc1"))
                ] or tier
                pick = max(preferred, key=lambda x: x.get("tbr") or x.get("filesize") or x.get("filesize_approx") or 0)
                v_size = pick.get("filesize") or pick.get("filesize_approx") or 0
                if not v_size and duration and (pick.get("vbr") or pick.get("tbr")):
                    br = float(pick.get("vbr") or pick.get("tbr") or 0)
                    v_size = int(duration * (br * 1000 / 8))
                is_muxed = pick.get("acodec") not in (None, "none")
                best_size = int(v_size) if is_muxed else int(v_size) + best_audio_bytes
        else:
            candidates = [
                f for f in formats
                if f.get("ext") == "mp4"
                and f.get("vcodec") not in (None, "none")
                and f.get("acodec") not in (None, "none")
                and (f.get("height") or 0) <= height
            ]
            if candidates:
                pick = max(candidates, key=lambda x: x.get("height") or 0)
                exact_or_available = (pick.get("height") or 0) >= height - 60 or height == 360
                best_size = int(pick.get("filesize") or pick.get("filesize_approx") or 0)

        mp4_options.append({
            "quality": str(height),
            "label": f"{height}p",
            "detail": labels[height],
            "estimated_bytes": best_size if best_size > 0 else None,
            "available": exact_or_available if candidates else False,
        })

    mp3_labels = {128: "Standard", 192: "High", 320: "Studio"}
    mp3_options: list[dict[str, Any]] = []
    for bitrate in AUDIO_QUALITIES:
        est = int(duration * (bitrate * 1000 / 8)) if duration > 0 else None
        mp3_options.append({
            "quality": str(bitrate),
            "label": f"{bitrate} kbps",
            "detail": mp3_labels[bitrate],
            "estimated_bytes": est,
            "available": ffmpeg_ok,
        })

    return mp4_options, mp3_options


def human_error_message(exc: Exception) -> str:
    msg = str(exc)
    lower = msg.lower()
    if "403" in lower or "forbidden" in lower:
        return (
            "YouTube blocked this download (HTTP 403 Forbidden). "
            "Cloud/remote servers are often restricted by YouTube — run TubeSave on your own computer/home server "
            "(or configure an authorized cookies file via YTDLP_COOKIES_FILE) to download."
        )
    if "private video" in lower:
        return "This video is private and cannot be downloaded."
    if "sign in to confirm" in lower or ("age" in lower and "confirm" in lower):
        return (
            "YouTube asked for sign-in or bot verification on this server. "
            "Run TubeSave on your own home network or configure YTDLP_COOKIES_FILE."
        )
    if "video unavailable" in lower or "not available" in lower:
        return "This video is unavailable or restricted in this region."
    if "live event" in lower or "is live" in lower:
        return "Live streams cannot be downloaded while broadcasting."
    if "ffmpeg" in lower:
        return "ffmpeg is required on the server for this format or quality."
    cleaned = re.sub(r"ERROR:\s*(\[[^\]]+\]\s*)?[^:]+:\s*", "", msg).strip()
    return cleaned[:220] if cleaned else "Failed to process this YouTube video."


def cleanup_job_dir(job_id: str) -> None:
    job_dir = (DOWNLOAD_ROOT / job_id).resolve()
    if job_dir.parent == DOWNLOAD_ROOT.resolve() and job_dir.exists():
        shutil.rmtree(job_dir, ignore_errors=True)


def cleanup_expired_jobs() -> None:
    now = time.time()
    to_remove: list[str] = []
    with jobs_lock:
        for job_id, job in jobs.items():
            if job.get("status") in {"ready", "error"} and now - job.get("updated_at", now) > JOB_TTL_SECONDS:
                to_remove.append(job_id)
        for job_id in to_remove:
            jobs.pop(job_id, None)
    for job_id in to_remove:
        cleanup_job_dir(job_id)


def start_cleanup_loop() -> None:
    def _loop() -> None:
        while True:
            time.sleep(120)
            cleanup_expired_jobs()

    t = threading.Thread(target=_loop, daemon=True)
    t.start()


start_cleanup_loop()


# ---------------------------------------------------------------------------
# Request Models
# ---------------------------------------------------------------------------

class InfoRequest(BaseModel):
    url: str = Field(..., max_length=500)


class DownloadRequest(BaseModel):
    url: str = Field(..., max_length=500)
    format: Literal["mp4", "mp3"]
    quality: str = Field(..., max_length=16)


# ---------------------------------------------------------------------------
# Download Worker
# ---------------------------------------------------------------------------

def update_job(job_id: str, **fields: Any) -> None:
    with jobs_lock:
        if job_id in jobs:
            jobs[job_id].update(fields)
            jobs[job_id]["updated_at"] = time.time()


def run_download_job(job_id: str, url: str, fmt: str, quality: str) -> None:
    job_dir = DOWNLOAD_ROOT / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg_ok = has_ffmpeg()

    with job_semaphore:
        try:
            update_job(job_id, status="fetching", percent=0, message="Preparing stream...")

            def progress_hook(d: dict[str, Any]) -> None:
                status = d.get("status")
                if status == "downloading":
                    total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                    downloaded = d.get("downloaded_bytes") or 0
                    percent = (downloaded / total * 100.0) if total > 0 else 0.0
                    # Cap downloading visual at 94% until post-processing completes
                    scaled = min(percent * 0.94, 94.0)
                    update_job(
                        job_id,
                        status="downloading",
                        percent=round(scaled, 1),
                        downloaded_bytes=int(downloaded),
                        total_bytes=int(total) if total else None,
                        speed=d.get("speed"),
                        eta=d.get("eta"),
                        message="Downloading media...",
                    )
                elif status == "finished":
                    update_job(
                        job_id,
                        status="converting",
                        percent=96.0,
                        speed=None,
                        eta=None,
                        message="Converting to MP3..." if fmt == "mp3" else "Finalizing MP4...",
                    )

            outtmpl = str(job_dir / "%(id)s.%(ext)s")

            ydl_opts: dict[str, Any] = {
                **build_common_ydl_opts(),
                "outtmpl": outtmpl,
                "progress_hooks": [progress_hook],
            }

            if fmt == "mp3":
                if not ffmpeg_ok:
                    raise RuntimeError("ffmpeg is not installed on the server.")
                ydl_opts.update({
                    "format": "bestaudio/best",
                    "postprocessors": [
                        {
                            "key": "FFmpegExtractAudio",
                            "preferredcodec": "mp3",
                            "preferredquality": quality,
                        },
                        {"key": "FFmpegMetadata", "add_metadata": True},
                    ],
                })
            else:
                height = int(quality)
                if ffmpeg_ok:
                    ydl_opts.update({
                        "format": (
                            f"bestvideo[height<={height}][vcodec^=avc1]+bestaudio[acodec^=mp4a]/"
                            f"bestvideo[ext=mp4][height<={height}]+bestaudio[ext=m4a]/"
                            f"bestvideo[height<={height}]+bestaudio/"
                            f"best[ext=mp4][height<={height}]/best[height<={height}]/best"
                        ),
                        "merge_output_format": "mp4",
                    })
                else:
                    ydl_opts.update({
                        "format": f"best[ext=mp4][height<={height}]/best[ext=mp4]/best"
                    })

            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(url, download=True)

            title = sanitize_filename(info.get("title") or info.get("id") or "youtube_media")
            expected_ext = "mp3" if fmt == "mp3" else "mp4"

            # Find produced file inside job_dir
            produced_files = sorted(
                [p for p in job_dir.iterdir() if p.is_file() and not p.name.endswith(".part")],
                key=lambda p: (0 if p.suffix.lower() == f".{expected_ext}" else 1, -p.stat().st_size),
            )
            if not produced_files:
                raise RuntimeError("Download finished but no output file was found.")

            final_file = produced_files[0]
            actual_ext = final_file.suffix.lstrip(".").lower() or expected_ext
            display_filename = f"{title}.{actual_ext}"
            mime_type = "audio/mpeg" if actual_ext == "mp3" else "video/mp4"
            filesize = final_file.stat().st_size

            update_job(
                job_id,
                status="ready",
                percent=100.0,
                speed=None,
                eta=None,
                message="Ready to save",
                file_path=str(final_file.resolve()),
                filename=display_filename,
                filesize=filesize,
                mime_type=mime_type,
                title=info.get("title") or title,
                channel=info.get("channel") or info.get("uploader"),
                thumbnail=to_proxy_thumbnail_url(pick_thumbnail(info)),
                duration=info.get("duration"),
            )
        except Exception as exc:  # noqa: BLE001
            cleanup_job_dir(job_id)
            update_job(
                job_id,
                status="error",
                speed=None,
                eta=None,
                error=human_error_message(exc),
                message="Download failed",
            )


# ---------------------------------------------------------------------------
# API Endpoints
# ---------------------------------------------------------------------------

@app.get("/api/health")
def health_check() -> dict[str, Any]:
    with jobs_lock:
        active = sum(1 for j in jobs.values() if j.get("status") in {"queued", "fetching", "downloading", "converting"})
    return {
        "status": "ok",
        "service": "TubeSave",
        "ytdlp_version": yt_dlp.version.__version__,
        "ffmpeg_available": has_ffmpeg(),
        "js_runtimes": list(detect_js_runtimes().keys()),
        "cookies_configured": bool(COOKIES_FILE and Path(COOKIES_FILE).is_file()),
        "active_jobs": active,
    }


def _fetch_thumbnail_bytes(raw_url: str) -> tuple[bytes, str]:
    parsed = urllib.parse.urlparse(raw_url)
    if parsed.scheme != "https" or (parsed.hostname or "").lower() not in THUMBNAIL_HOSTS:
        raise ValueError("Unsupported thumbnail host.")

    req = urllib.request.Request(
        raw_url,
        headers={
            "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
            "Accept": "image/avif,image/webp,image/jpeg,image/*,*/*;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=8) as resp:
        ctype = resp.headers.get("Content-Type", "image/jpeg").split(";")[0].strip().lower()
        if not ctype.startswith("image/"):
            raise ValueError("Upstream did not return an image.")
        data = resp.read(5 * 1024 * 1024)  # 5 MB safety cap
        return data, ctype


@app.get("/api/thumbnail")
async def proxy_thumbnail(url: str = Query(..., max_length=600)) -> Response:
    try:
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme != "https" or (parsed.hostname or "").lower() not in THUMBNAIL_HOSTS:
            raise HTTPException(status_code=400, detail="Unsupported thumbnail URL.")
        data, ctype = await asyncio.to_thread(_fetch_thumbnail_bytes, url)
        return Response(
            content=data,
            media_type=ctype,
            headers={"Cache-Control": "public, max-age=3600"},
        )
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail="Could not load thumbnail.") from exc


def _extract_video_info(url: str) -> dict[str, Any]:
    opts = {
        **build_common_ydl_opts(),
        "skip_download": True,
        "extract_flat": False,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)

    if not info:
        raise RuntimeError("Could not extract video details.")
    if info.get("is_live"):
        raise RuntimeError("Live streams cannot be downloaded while broadcasting.")

    mp4_options, mp3_options = estimate_format_options(info)
    video_id = info.get("id")
    raw_thumb = pick_thumbnail(info)
    if not raw_thumb and video_id and VIDEO_ID_RE.match(str(video_id)):
        raw_thumb = f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"
    fallback_thumb = (
        f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"
        if video_id and VIDEO_ID_RE.match(str(video_id))
        else None
    )

    return {
        "id": video_id,
        "url": url,
        "title": info.get("title") or "Untitled Video",
        "channel": info.get("channel") or info.get("uploader") or "Unknown Channel",
        "duration": info.get("duration"),
        "duration_string": format_duration(info.get("duration")),
        "view_count": info.get("view_count"),
        "upload_date": format_upload_date(info.get("upload_date")),
        "thumbnail": to_proxy_thumbnail_url(raw_thumb),
        "thumbnail_fallback": to_proxy_thumbnail_url(fallback_thumb),
        "ffmpeg_available": has_ffmpeg(),
        "formats": {
            "mp4": mp4_options,
            "mp3": mp3_options,
        },
    }


@app.post("/api/info")
async def get_video_info(payload: InfoRequest) -> dict[str, Any]:
    try:
        clean_url = validate_youtube_url(payload.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    try:
        return await asyncio.to_thread(_extract_video_info, clean_url)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=422, detail=human_error_message(exc)) from exc


@app.post("/api/download")
def start_download(payload: DownloadRequest) -> dict[str, Any]:
    try:
        clean_url = validate_youtube_url(payload.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if payload.format == "mp4":
        if payload.quality not in {str(q) for q in VIDEO_QUALITIES}:
            raise HTTPException(status_code=400, detail="Unsupported MP4 quality. Choose 360, 720, or 1080.")
    else:
        if payload.quality not in {str(q) for q in AUDIO_QUALITIES}:
            raise HTTPException(status_code=400, detail="Unsupported MP3 bitrate. Choose 128, 192, or 320.")
        if not has_ffmpeg():
            raise HTTPException(status_code=503, detail="ffmpeg is required on the server to convert to MP3.")

    job_id = str(uuid.uuid4())
    now = time.time()
    with jobs_lock:
        jobs[job_id] = {
            "job_id": job_id,
            "status": "queued",
            "percent": 0.0,
            "speed": None,
            "eta": None,
            "downloaded_bytes": 0,
            "total_bytes": None,
            "message": "Queued...",
            "format": payload.format,
            "quality": payload.quality,
            "url": clean_url,
            "filename": None,
            "filesize": None,
            "mime_type": None,
            "file_path": None,
            "error": None,
            "created_at": now,
            "updated_at": now,
        }

    worker = threading.Thread(
        target=run_download_job,
        args=(job_id, clean_url, payload.format, payload.quality),
        daemon=True,
    )
    worker.start()

    return {"job_id": job_id, "status": "queued"}


@app.get("/api/status/{job_id}")
def get_job_status(job_id: str) -> dict[str, Any]:
    if not UUID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="Invalid job ID.")

    with jobs_lock:
        job = jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Download job not found or expired.")
        return {
            "job_id": job["job_id"],
            "status": job["status"],
            "percent": job["percent"],
            "speed": job["speed"],
            "eta": job["eta"],
            "downloaded_bytes": job["downloaded_bytes"],
            "total_bytes": job["total_bytes"],
            "message": job["message"],
            "format": job["format"],
            "quality": job["quality"],
            "filename": job["filename"],
            "filesize": job["filesize"],
            "error": job["error"],
            "download_url": f"/api/file/{job['job_id']}" if job["status"] == "ready" else None,
        }


@app.get("/api/file/{job_id}")
def download_file(job_id: str) -> FileResponse:
    if not UUID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="Invalid job ID.")

    with jobs_lock:
        job = jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="File not found or expired.")
        if job.get("status") != "ready" or not job.get("file_path"):
            raise HTTPException(status_code=409, detail="File is not ready yet.")
        file_path = Path(job["file_path"]).resolve()
        filename = job.get("filename") or file_path.name
        mime_type = job.get("mime_type") or "application/octet-stream"

    root = DOWNLOAD_ROOT.resolve()
    if root not in file_path.parents or not file_path.exists():
        raise HTTPException(status_code=404, detail="File no longer exists on server.")

    ascii_name = ascii_fallback_filename(filename)
    utf8_name = urllib.parse.quote(filename)
    headers = {
        "Content-Disposition": f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{utf8_name}",
        "Cache-Control": "no-store",
    }
    return FileResponse(path=str(file_path), media_type=mime_type, headers=headers)


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str) -> JSONResponse:
    if not UUID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="Invalid job ID.")
    with jobs_lock:
        jobs.pop(job_id, None)
    cleanup_job_dir(job_id)
    return JSONResponse({"deleted": True})


@app.get("/sw.js")
def service_worker() -> FileResponse:
    return FileResponse(
        str(STATIC_DIR / "sw.js"),
        media_type="application/javascript",
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )


@app.get("/manifest.json")
def manifest() -> FileResponse:
    return FileResponse(
        str(STATIC_DIR / "manifest.json"),
        media_type="application/manifest+json",
        headers={"Cache-Control": "no-cache"},
    )


# Mount static frontend last so API routes take precedence
if STATIC_DIR.exists():
    app.mount("/", StaticFiles(directory=str(STATIC_DIR), html=True), name="static")
