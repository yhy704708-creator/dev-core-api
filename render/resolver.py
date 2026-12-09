"""Core Stream - resolver service.

YouTube answers Cloudflare Workers with "sign in to confirm you're not a bot".
A small box with its own address does not get that answer, so the Worker asks
this service for the media urls and keeps serving everything else itself.

One job per request, five at a time. Everything else waits in line.
"""

import os
import time
import asyncio
from typing import Optional

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel
import yt_dlp

TOKEN = os.environ.get("RESOLVER_TOKEN", "")
CONCURRENCY = int(os.environ.get("RESOLVER_CONCURRENCY", "5"))
QUEUE_TIMEOUT = float(os.environ.get("RESOLVER_QUEUE_TIMEOUT", "90"))
CACHE_TTL = int(os.environ.get("RESOLVER_CACHE_TTL", "600"))

app = FastAPI(title="core-stream-resolver", version="1.0.0")

_slots = asyncio.Semaphore(CONCURRENCY)
_cache = {}

YDL_OPTS = {
    "quiet": True,
    "no_warnings": True,
    "skip_download": True,
    "noplaylist": True,
    "extractor_args": {"youtube": {"player_client": ["android_vr", "ios", "android", "mweb", "web"]}},
    "http_headers": {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ),
        "Accept-Language": "en-US,en;q=0.9",
    },
}


class ResolveIn(BaseModel):
    videoId: str
    maxHeight: Optional[int] = None


def _expiry(url: str) -> int:
    """Signed googlevideo urls carry their own deadline in `expire`."""
    try:
        from urllib.parse import urlparse, parse_qs

        q = parse_qs(urlparse(url).query)
        if "expire" in q:
            return int(q["expire"][0])
    except Exception:
        pass
    return int(time.time()) + 6 * 3600


def _pick(formats):
    out = []
    for f in formats:
        url = f.get("url")
        if not url:
            continue
        # Storyboards and manifests are not playable media.
        if (f.get("ext") or "") in ("mhtml", "jpg", "png"):
            continue
        if (f.get("protocol") or "").startswith("mhtml"):
            continue
        if not (f.get("vcodec") or f.get("acodec")):
            continue
        out.append(
            {
                "itag": f.get("itag"),
                "url": url,
                "mime": f.get("mimeType") or f.get("ext") or "",
                "ext": f.get("ext"),
                "height": f.get("height"),
                "width": f.get("width"),
                "quality": f.get("format_note") or f.get("quality"),
                "bitrate": f.get("tbr"),
                "size": f.get("filesize") or f.get("filesize_approx"),
                "audio": bool(f.get("acodec") and f.get("acodec") != "none"),
                "video": bool(f.get("vcodec") and f.get("vcodec") != "none"),
                "expiresAt": _expiry(url),
            }
        )
    return out


def _extract(video_id: str):
    url = "https://www.youtube.com/watch?v=" + video_id
    with yt_dlp.YoutubeDL(YDL_OPTS) as ydl:
        info = ydl.extract_info(url, download=False)
    if not info:
        raise RuntimeError("no info")
    if info.get("_type") == "playlist":
        entries = info.get("entries") or []
        info = entries[0] if entries else {}
    formats = _pick(info.get("formats") or [])
    if not formats:
        raise RuntimeError("no formats")
    return {
        "videoId": video_id,
        "title": info.get("title"),
        "duration": info.get("duration"),
        "thumbnail": info.get("thumbnail"),
        "expiresAt": max(f["expiresAt"] for f in formats),
        "formats": formats,
    }


def _cached(video_id: str):
    hit = _cache.get(video_id)
    if not hit:
        return None
    at, data = hit
    if time.time() - at > CACHE_TTL:
        _cache.pop(video_id, None)
        return None
    if data.get("expiresAt", 0) - 600 < time.time():
        _cache.pop(video_id, None)
        return None
    return data


@app.get("/health")
async def health():
    return {
        "ok": True,
        "service": "core-stream-resolver",
        "concurrency": CONCURRENCY,
        "busy": CONCURRENCY - _slots._value,
        "cached": len(_cache),
    }


@app.post("/resolve")
async def resolve(body: ResolveIn, x_resolver_token: str = Header(default="")):
    if TOKEN and x_resolver_token != TOKEN:
        raise HTTPException(status_code=401, detail="bad token")

    video_id = (body.videoId or "").strip()
    if not video_id or len(video_id) > 20:
        raise HTTPException(status_code=400, detail="bad videoId")

    hit = _cached(video_id)
    if hit:
        return {"ok": True, "cached": True, **hit}

    try:
        await asyncio.wait_for(_slots.acquire(), timeout=QUEUE_TIMEOUT)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=429, detail="queue full")

    try:
        data = await asyncio.to_thread(_extract, video_id)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)[:300]) from exc
    finally:
        _slots.release()

    _cache[video_id] = (time.time(), data)
    return {"ok": True, "cached": False, **data}
