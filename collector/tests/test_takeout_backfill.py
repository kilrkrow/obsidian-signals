from __future__ import annotations

import json
import re
import time
from pathlib import Path

import pytest

from youtube_inbox import ingest as ingest_mod
from youtube_inbox.__main__ import main
from youtube_inbox.ingest import ingest_video_id
from youtube_inbox.takeout import (
    TakeoutError,
    backfill_takeout,
    captured_video_ids,
    load_takeout_entries,
    resolve_export_path,
)

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "synthetic-watch-history.json"
ALREADY = "alreadycap1"
LONG1 = "longwatch01"
LONG2 = "longwatch02"
SHORT_ID = "shortsid001"
UNDER60 = "under60sec1"


def _meta(video_id: str, duration: int = 125) -> dict:
    return {
        "id": video_id,
        "title": f"Fixture {video_id}",
        "author": "Fixture Channel",
        "channel_url": "https://www.youtube.com/@fixturechannel",
        "url": f"https://www.youtube.com/watch?v={video_id}",
        "published": "2026-01-01",
        "views": 1234,
        "duration_seconds": duration,
        "description": "A description with links https://example.com/one and https://example.com/two.",
        "thumbnail": f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
        "tags": ["fixture"],
        "chapters": [{"start": 0, "title": "Intro"}, {"start": 90, "title": "Main part"}],
        "transcript": "first line\n\na <b> c",
        "transcript_error": None,
        "summary": "Fixture summary.",
    }


def _fetch(video_id: str) -> dict:
    if video_id == UNDER60:
        return _meta(video_id, duration=30)
    return _meta(video_id, duration=125)


def _seed_already_captured(vault: Path) -> Path:
    folder = vault / "Machine" / "Reference" / "YouTube"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{ALREADY}.md"
    path.write_text(
        f"---\ntype: youtube\nid: {ALREADY}\ntitle: already present\n---\n\n# already\n\n## My notes\n\nKeep me.\n",
        encoding="utf-8",
        newline="\n",
    )
    return path


def _vault_listing(vault: Path) -> set[str]:
    return {str(p.relative_to(vault)) for p in vault.rglob("*") if p.is_file()}


@pytest.fixture(autouse=True)
def _no_ollama(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ingest_mod, "summarize_video", lambda **_k: "Fixture summary.")



def test_load_fixture_shape() -> None:
    entries = load_takeout_entries(FIXTURE)
    assert len(entries) == 9
    assert all(isinstance(e, dict) for e in entries)
    assert entries[0]["titleUrl"].endswith("longwatch01")


def test_backfill_dedupes_and_skips_already_captured_before_fetch(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _seed_already_captured(tmp_path)
    fetched: list[str] = []

    def fetch(video_id: str) -> dict:
        fetched.append(video_id)
        return _fetch(video_id)

    monkeypatch.setattr(ingest_mod, "fetch_video", fetch)
    summary = backfill_takeout(FIXTURE, vault=tmp_path, import_all=True, sleep_seconds=0, fetch_video=fetch)
    assert summary.already_captured == 1
    assert summary.duplicate == 1
    assert summary.filtered["shorts"] == 1
    assert summary.filtered["not_watch"] == 2  # removed + community post
    assert summary.filtered["ad"] == 1
    assert summary.too_short == 1
    assert summary.imported == 2
    assert summary.imported_ids == [LONG1, LONG2]
    assert UNDER60 not in summary.imported_ids
    assert ALREADY not in fetched
    assert fetched == [LONG1, UNDER60, LONG2]
    notes = tmp_path / "Machine" / "Reference" / "YouTube"
    assert (notes / f"{LONG1}.md").is_file()
    assert (notes / f"{LONG2}.md").is_file()
    assert not (notes / f"{UNDER60}.md").exists()
    assert not (notes / f"{SHORT_ID}.md").exists()
    # already-captured note is untouched
    assert "Keep me." in (notes / f"{ALREADY}.md").read_text(encoding="utf-8")


def test_note_shape_matches_live_ingest(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    live_vault = tmp_path / "live"
    backfill_vault = tmp_path / "backfill"
    live_vault.mkdir()
    backfill_vault.mkdir()
    monkeypatch.setattr(ingest_mod, "fetch_video", _fetch)
    monkeypatch.setattr(ingest_mod, "summarize_video", lambda **_k: "Fixture summary.")

    live = ingest_video_id(LONG1, vault=live_vault, meta=_fetch(LONG1))
    summary = backfill_takeout(
        FIXTURE,
        vault=backfill_vault,
        import_all=True,
        sleep_seconds=0,
        fetch_video=_fetch,
    )
    assert LONG1 in summary.imported_ids
    live_note = Path(live.note_path).read_text(encoding="utf-8")
    backfill_note = (backfill_vault / "Machine" / "Reference" / "YouTube" / f"{LONG1}.md").read_text(encoding="utf-8")

    def normalize(text: str) -> str:
        text = re.sub(r"collected_at: \"[^\"]+\"", 'collected_at: "NORMALIZED"', text)
        return text

    assert normalize(backfill_note) == normalize(live_note)
    # thumbnail pin present in a daily note, same shape as live capture
    live_dailies = list((live_vault / "Human" / "Daily").glob("*.md"))
    backfill_dailies = list((backfill_vault / "Human" / "Daily").glob("*.md"))
    assert live_dailies and backfill_dailies
    live_pin = live_dailies[0].read_text(encoding="utf-8")
    backfill_pin = backfill_dailies[0].read_text(encoding="utf-8")
    assert f"i.ytimg.com/vi/{LONG1}/mqdefault.jpg" in live_pin
    assert f"i.ytimg.com/vi/{LONG1}/mqdefault.jpg" in backfill_pin
    assert f"/watch?v={LONG1}" in backfill_pin


def test_dry_run_touches_nothing_and_does_not_fetch(tmp_path: Path) -> None:
    _seed_already_captured(tmp_path)
    before = _vault_listing(tmp_path)
    fetched: list[str] = []

    def fetch(video_id: str) -> dict:
        fetched.append(video_id)
        raise AssertionError("dry-run must not fetch")

    summary = backfill_takeout(FIXTURE, vault=tmp_path, dry_run=True, fetch_video=fetch)
    assert fetched == []
    assert summary.dry_run
    assert summary.would_import == 3  # longwatch01, under60sec1, longwatch02
    assert summary.already_captured == 1
    assert summary.duplicate == 1
    assert summary.filtered["shorts"] == 1
    assert summary.imported == 0
    assert _vault_listing(tmp_path) == before


def test_second_run_imports_nothing(tmp_path: Path) -> None:
    _seed_already_captured(tmp_path)
    first = backfill_takeout(FIXTURE, vault=tmp_path, import_all=True, sleep_seconds=0, fetch_video=_fetch)
    assert first.imported == 2
    fetched: list[str] = []

    def fetch(video_id: str) -> dict:
        fetched.append(video_id)
        return _fetch(video_id)

    second = backfill_takeout(FIXTURE, vault=tmp_path, import_all=True, sleep_seconds=0, fetch_video=fetch)
    assert second.imported == 0
    # Seeded note plus the two imported longs; the export duplicate stays a
    # duplicate. The under-60s video was never written, so it is fetched
    # again and skipped as too_short (short videos are not recorded as captured).
    assert second.already_captured == 3
    assert second.duplicate == 1
    assert second.too_short == 1
    assert fetched == [UNDER60]


def test_real_run_requires_limit_or_all(tmp_path: Path) -> None:
    before = _vault_listing(tmp_path)
    with pytest.raises(TakeoutError, match="--limit N or --all"):
        backfill_takeout(FIXTURE, vault=tmp_path, sleep_seconds=0, fetch_video=_fetch)
    assert _vault_listing(tmp_path) == before


def test_limit_fetches_only_n(tmp_path: Path) -> None:
    _seed_already_captured(tmp_path)
    fetched: list[str] = []

    def fetch(video_id: str) -> dict:
        fetched.append(video_id)
        return _fetch(video_id)

    summary = backfill_takeout(FIXTURE, vault=tmp_path, limit=1, sleep_seconds=0, fetch_video=fetch)
    assert fetched == [LONG1]
    assert summary.imported == 1
    assert summary.imported_ids == [LONG1]
    assert not (tmp_path / "Machine" / "Reference" / "YouTube" / f"{LONG2}.md").exists()


def test_broken_entry_is_counted_not_fatal(tmp_path: Path) -> None:
    export = tmp_path / "broken.json"
    export.write_text(
        json.dumps(
            [
                "not-an-object",
                None,
                {
                    "header": "YouTube",
                    "title": "Watched Synthetic long watch one",
                    "titleUrl": "https://www.youtube.com/watch?v=longwatch01",
                    "time": "2026-01-15T12:00:00.000Z",
                    "products": ["YouTube"],
                },
            ]
        ),
        encoding="utf-8",
        newline="\n",
    )
    vault = tmp_path / "vault"
    vault.mkdir()
    summary = backfill_takeout(export, vault=vault, import_all=True, sleep_seconds=0, fetch_video=_fetch)
    assert summary.filtered["broken"] == 2
    assert summary.imported == 1
    assert summary.imported_ids == [LONG1]


def test_empty_export(tmp_path: Path) -> None:
    export = tmp_path / "empty.json"
    export.write_text("[]\n", encoding="utf-8", newline="\n")
    vault = tmp_path / "vault"
    vault.mkdir()
    before = _vault_listing(vault)
    summary = backfill_takeout(export, vault=vault, dry_run=True)
    assert summary.entries == 0
    assert summary.would_import == 0
    assert summary.imported == 0
    assert _vault_listing(vault) == before


def test_5000_entry_dry_run_is_fast(tmp_path: Path) -> None:
    export = tmp_path / "bulk.json"
    entries = []
    for i in range(5000):
        vid = f"bulk{i:07d}"  # 11 chars
        entries.append(
            {
                "header": "YouTube",
                "title": f"Watched Synthetic bulk {i}",
                "titleUrl": f"https://www.youtube.com/watch?v={vid}",
                "time": "2026-01-01T00:00:00.000Z",
                "products": ["YouTube"],
            }
        )
    export.write_text(json.dumps(entries), encoding="utf-8", newline="\n")
    vault = tmp_path / "vault"
    vault.mkdir()
    started = time.perf_counter()
    summary = backfill_takeout(export, vault=vault, dry_run=True)
    elapsed = time.perf_counter() - started
    assert elapsed < 5.0, elapsed
    assert summary.entries == 5000
    assert summary.would_import == 5000


def test_html_export_is_rejected(tmp_path: Path) -> None:
    export = tmp_path / "watch-history.html"
    export.write_text("<!DOCTYPE html><html><body>Watched something</body></html>\n", encoding="utf-8")
    with pytest.raises(TakeoutError, match="HTML Takeout exports are not supported"):
        backfill_takeout(export, vault=tmp_path, dry_run=True)


def test_resolve_export_from_folder(tmp_path: Path) -> None:
    folder = tmp_path / "YouTube and YouTube Music" / "history"
    folder.mkdir(parents=True)
    target = folder / "watch-history.json"
    target.write_text("[]\n", encoding="utf-8")
    assert resolve_export_path(tmp_path) == target.resolve()


def test_cli_help_lists_backfill(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exc:
        main(["backfill-takeout", "--help"])
    assert exc.value.code == 0
    out = capsys.readouterr().out
    assert "watch-history.json" in out
    assert "--dry-run" in out
    assert "--limit" in out
    assert "--all" in out


def test_cli_dry_run_and_missing_flags(tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SIGNALS_VAULT", str(tmp_path))
    _seed_already_captured(tmp_path)
    code = main(["backfill-takeout", str(FIXTURE), "--dry-run"])
    captured = capsys.readouterr()
    assert code == 0
    assert "would import: 3" in captured.out
    assert "dry-run: no files written" in captured.out
    assert "already captured: 1" in captured.out

    code = main(["backfill-takeout", str(FIXTURE)])
    captured = capsys.readouterr()
    assert code == 2
    assert "--limit N or --all" in captured.err


def test_cli_all_with_mocked_fetch(tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SIGNALS_VAULT", str(tmp_path))
    _seed_already_captured(tmp_path)
    monkeypatch.setattr(ingest_mod, "fetch_video", _fetch)
    monkeypatch.setattr(ingest_mod, "summarize_video", lambda **_k: "Fixture summary.")
    code = main(["backfill-takeout", str(FIXTURE), "--all", "--sleep", "0"])
    captured = capsys.readouterr()
    assert code == 0, captured.err
    assert "imported: 2" in captured.out
    assert "too_short: 1" in captured.out
    assert (tmp_path / "Machine" / "Reference" / "YouTube" / f"{LONG1}.md").is_file()


def test_captured_video_ids(tmp_path: Path) -> None:
    assert captured_video_ids(tmp_path) == set()
    _seed_already_captured(tmp_path)
    assert captured_video_ids(tmp_path) == {ALREADY}
