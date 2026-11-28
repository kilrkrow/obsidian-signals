from __future__ import annotations

from urllib.parse import unquote, urlparse

from .parse import is_video_id, video_id_from_url

# Shared by the Takeout backfill and, later, issue #2 (ongoing capture filters).
MIN_DURATION_SECONDS = 60

REASON_SHORTS = "shorts"
REASON_NOT_WATCH = "not_watch"
REASON_AD = "ad"
REASON_TOO_SHORT = "too_short"
REASON_ALREADY_CAPTURED = "already_captured"
REASON_DUPLICATE = "duplicate"
REASON_BROKEN = "broken"

# Non-watch skip reasons counted under the brief's "non-watch entries" bucket.
NON_WATCH_REASONS = (REASON_NOT_WATCH, REASON_AD, REASON_BROKEN)


def _parsed_url(url: str):
    raw = unquote((url or "").strip().strip("<>").strip("'\""))
    if not raw:
        return None, ""
    if raw.startswith("//"):
        raw = "https:" + raw
    parsed = urlparse(raw)
    path = (parsed.path or "").lower()
    return parsed, path


def is_shorts_url(url: str | None) -> bool:
    if not url:
        return False
    _parsed, path = _parsed_url(url)
    if _parsed is None:
        return False
    return "/shorts/" in path or path.endswith("/shorts")


def is_community_url(url: str | None) -> bool:
    if not url:
        return False
    _parsed, path = _parsed_url(url)
    if _parsed is None:
        return False
    return "/post/" in path or "/community" in path


def is_watch_url(url: str | None) -> bool:
    """True for a normal watch URL (watch?v= or youtu.be), not Shorts or posts."""
    if not url or is_shorts_url(url) or is_community_url(url):
        return False
    return is_video_id(video_id_from_url(url) or "")


def is_too_short(duration_seconds: object) -> bool:
    if duration_seconds is None or duration_seconds is False:
        return False
    try:
        return int(duration_seconds) < MIN_DURATION_SECONDS
    except (TypeError, ValueError):
        return False


def details_text(entry: dict) -> str:
    details = entry.get("details")
    if details is None:
        return ""
    if isinstance(details, str):
        return details
    if isinstance(details, list):
        parts: list[str] = []
        for item in details:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                parts.append(str(item.get("name") or item.get("text") or ""))
        return " ".join(parts)
    return str(details)


def is_ad_entry(entry: dict) -> bool:
    return "from google ads" in details_text(entry).lower()


def classify_takeout_entry(entry: object) -> tuple[str | None, str | None]:
    """Return (skip_reason, video_id). A None reason means a watch candidate."""
    if not isinstance(entry, dict):
        return REASON_BROKEN, None
    if is_ad_entry(entry):
        return REASON_AD, video_id_from_url(str(entry.get("titleUrl") or ""))
    url = entry.get("titleUrl")
    url_text = str(url) if url else ""
    if not url_text:
        return REASON_NOT_WATCH, None
    if is_shorts_url(url_text):
        return REASON_SHORTS, video_id_from_url(url_text)
    if is_community_url(url_text) or not is_watch_url(url_text):
        return REASON_NOT_WATCH, video_id_from_url(url_text)
    return None, video_id_from_url(url_text)
