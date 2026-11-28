from __future__ import annotations

from youtube_inbox.filters import (
    MIN_DURATION_SECONDS,
    classify_takeout_entry,
    is_ad_entry,
    is_community_url,
    is_shorts_url,
    is_too_short,
    is_watch_url,
)


def test_min_duration_is_60() -> None:
    assert MIN_DURATION_SECONDS == 60


def test_is_shorts_url() -> None:
    assert is_shorts_url("https://www.youtube.com/shorts/shortsid001")
    assert is_shorts_url("https://m.youtube.com/shorts/shortsid001?feature=share")
    assert not is_shorts_url("https://www.youtube.com/watch?v=longwatch01")


def test_is_watch_url() -> None:
    assert is_watch_url("https://www.youtube.com/watch?v=longwatch01")
    assert is_watch_url("https://youtu.be/longwatch01")
    assert is_watch_url("https://music.youtube.com/watch?v=longwatch01")
    assert not is_watch_url("https://www.youtube.com/shorts/shortsid001")
    assert not is_watch_url("https://www.youtube.com/post/UgkxSyntheticPostId")
    assert not is_watch_url("")
    assert not is_watch_url(None)


def test_is_community_url() -> None:
    assert is_community_url("https://www.youtube.com/post/UgkxSyntheticPostId")
    assert is_community_url("https://www.youtube.com/channel/UCfixture001/community?lb=UgkxX")
    assert not is_community_url("https://www.youtube.com/watch?v=longwatch01")


def test_is_too_short() -> None:
    assert is_too_short(0)
    assert is_too_short(59)
    assert not is_too_short(60)
    assert not is_too_short(125)
    assert not is_too_short(None)
    assert not is_too_short("nope")


def test_classify_ad_and_removed_and_shorts() -> None:
    reason, video_id = classify_takeout_entry(
        {
            "title": "Watched Synthetic advertisement",
            "titleUrl": "https://www.youtube.com/watch?v=adfixture01",
            "details": [{"name": "From Google Ads"}],
        }
    )
    assert reason == "ad"
    assert video_id == "adfixture01"

    reason, video_id = classify_takeout_entry(
        {"title": "Watched a video that has been removed", "time": "2026-01-10T12:00:00.000Z"}
    )
    assert reason == "not_watch"
    assert video_id is None

    reason, video_id = classify_takeout_entry(
        {"title": "Watched Synthetic short", "titleUrl": "https://www.youtube.com/shorts/shortsid001"}
    )
    assert reason == "shorts"
    assert video_id == "shortsid001"

    reason, video_id = classify_takeout_entry("not-an-object")
    assert reason == "broken"
    assert video_id is None

    reason, video_id = classify_takeout_entry(
        {"title": "Watched Synthetic long", "titleUrl": "https://www.youtube.com/watch?v=longwatch01"}
    )
    assert reason is None
    assert video_id == "longwatch01"


def test_is_ad_entry_accepts_string_or_list() -> None:
    assert is_ad_entry({"details": "From Google Ads"})
    assert is_ad_entry({"details": [{"name": "From Google Ads"}]})
    assert not is_ad_entry({"details": None})
    assert not is_ad_entry({})
