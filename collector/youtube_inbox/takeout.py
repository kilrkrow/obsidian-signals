from __future__ import annotations

import json
import sys
import time
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

from . import ingest as ingest_mod
from .filters import REASON_TOO_SHORT, classify_takeout_entry, is_too_short
from .notes import VIDEO_REL_DIR
from .parse import is_video_id
from .paths import vault_root

TAKEOUT_PATH_ENV = "SIGNALS_TAKEOUT_PATH"
DEFAULT_SLEEP_SECONDS = 1.0


class TakeoutError(ValueError):
    pass


@dataclass
class BackfillSummary:
    export_path: str = ""
    entries: int = 0
    already_captured: int = 0
    duplicate: int = 0
    filtered: Counter = field(default_factory=Counter)
    would_import: int = 0
    imported: int = 0
    too_short: int = 0
    failed: int = 0
    dry_run: bool = False
    imported_ids: list[str] = field(default_factory=list)
    failed_ids: list[str] = field(default_factory=list)
    limited_to: int | None = None

    def line_counts(self) -> list[str]:
        lines = [
            "Takeout backfill",
            f"  export: {self.export_path}",
            f"  entries: {self.entries}",
            f"  already captured: {self.already_captured}",
            f"  duplicate in export: {self.duplicate}",
            "  filtered:",
        ]
        if self.filtered:
            for reason in sorted(self.filtered):
                lines.append(f"    {reason}: {self.filtered[reason]}")
        else:
            lines.append("    (none)")
        if self.dry_run:
            extra = ""
            if self.limited_to is not None:
                extra = f" (limited to {self.limited_to})"
            lines.append(f"  would import: {self.would_import}{extra}")
            lines.append("  too_short: not evaluated (dry-run does not fetch)")
            lines.append("  dry-run: no files written")
        else:
            lines.append(f"  imported: {self.imported}")
            lines.append(f"  too_short: {self.too_short}")
            lines.append(f"  failed: {self.failed}")
        return lines

    def format(self) -> str:
        return "\n".join(self.line_counts()) + "\n"


def captured_video_ids(vault: Path) -> set[str]:
    folder = vault / VIDEO_REL_DIR
    if not folder.is_dir():
        return set()
    return {path.stem for path in folder.glob("*.md") if is_video_id(path.stem)}


def resolve_export_path(raw: str | Path) -> Path:
    path = Path(raw).expanduser()
    if not path.exists():
        raise TakeoutError(f"export path not found: {path}")
    path = path.resolve()
    if path.is_file():
        return path
    known = [
        path / "watch-history.json",
        path / "history" / "watch-history.json",
        path / "YouTube and YouTube Music" / "history" / "watch-history.json",
    ]
    for candidate in known:
        if candidate.is_file():
            return candidate
    found = sorted(p for p in path.rglob("watch-history.json") if p.is_file())
    if len(found) == 1:
        return found[0]
    if len(found) > 1:
        raise TakeoutError("multiple watch-history.json files found; pass the file path")
    raise TakeoutError("no watch-history.json found in that folder")


def load_takeout_entries(path: Path) -> list[object]:
    text = path.read_text(encoding="utf-8", errors="replace")
    stripped = text.lstrip()
    head = stripped[:15].lower()
    suffix = path.suffix.lower()
    if suffix in {".html", ".htm"} or head.startswith("<!doctype") or head.startswith("<html") or head.startswith("<div"):
        raise TakeoutError(
            "HTML Takeout exports are not supported; request JSON from Google Takeout "
            "(YouTube and YouTube Music history as watch-history.json)"
        )
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise TakeoutError(f"not valid JSON: {exc}") from exc
    if not isinstance(data, list):
        raise TakeoutError("watch-history.json must be a JSON array of activity records")
    return data


def plan_candidates(
    entries: list[object],
    already: set[str],
    summary: BackfillSummary,
) -> list[str]:
    seen: set[str] = set()
    candidates: list[str] = []
    for entry in entries:
        reason, video_id = classify_takeout_entry(entry)
        if reason is not None:
            summary.filtered[reason] += 1
            continue
        if not video_id:
            summary.filtered["not_watch"] += 1
            continue
        if video_id in seen:
            summary.duplicate += 1
            continue
        seen.add(video_id)
        if video_id in already:
            summary.already_captured += 1
            continue
        candidates.append(video_id)
    return candidates


def backfill_takeout(
    export: str | Path,
    *,
    vault: Path | None = None,
    dry_run: bool = False,
    limit: int | None = None,
    import_all: bool = False,
    sleep_seconds: float = 0.0,
    fetch_video=None,
    ingest_video_id=None,
) -> BackfillSummary:
    """Import one Takeout watch-history.json into the vault.

    dry_run classifies and counts only; it does not fetch or write.
    A real run requires limit or import_all.
    """
    if not dry_run and not import_all and limit is None:
        raise TakeoutError("a real run requires --limit N or --all (or pass --dry-run)")
    if import_all and limit is not None:
        raise TakeoutError("use either --limit N or --all, not both")
    if limit is not None and limit < 1:
        raise TakeoutError("--limit must be a positive integer")

    root = vault or vault_root()
    export_path = resolve_export_path(export)
    entries = load_takeout_entries(export_path)
    summary = BackfillSummary(
        export_path=str(export_path),
        entries=len(entries),
        dry_run=dry_run,
    )
    already = captured_video_ids(root)
    candidates = plan_candidates(entries, already, summary)

    if dry_run:
        chosen = candidates if import_all or limit is None else candidates[:limit]
        summary.would_import = len(chosen)
        if limit is not None:
            summary.limited_to = limit
        return summary

    chosen = candidates if import_all else candidates[: int(limit)]
    fetch = fetch_video or (lambda video_id: ingest_mod.fetch_video(video_id))
    commit = ingest_video_id or (
        lambda video_id, meta: ingest_mod.ingest_video_id(video_id, vault=root, meta=meta)
    )
    first = True
    for video_id in chosen:
        if not first and sleep_seconds > 0:
            time.sleep(sleep_seconds)
        first = False
        try:
            meta = fetch(video_id)
        except Exception as exc:
            summary.failed += 1
            summary.failed_ids.append(video_id)
            print(f"failed fetch {video_id}: {exc}", file=sys.stderr)
            continue
        if is_too_short(meta.get("duration_seconds") if isinstance(meta, dict) else None):
            summary.too_short += 1
            summary.filtered[REASON_TOO_SHORT] += 1
            continue
        try:
            result = commit(video_id, meta)
        except Exception as exc:
            summary.failed += 1
            summary.failed_ids.append(video_id)
            print(f"failed import {video_id}: {exc}", file=sys.stderr)
            continue
        status = getattr(result, "status", None)
        if status == "failed":
            summary.failed += 1
            summary.failed_ids.append(video_id)
            print(f"failed import {video_id}: {getattr(result, 'error', None)}", file=sys.stderr)
            continue
        summary.imported += 1
        summary.imported_ids.append(video_id)
    return summary


def format_summary(summary: BackfillSummary) -> str:
    return summary.format()
