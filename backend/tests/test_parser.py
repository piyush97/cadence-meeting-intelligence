"""Tests for multi-format meeting transcript parsing."""

from app.ingestion.parser import parse_transcript


def test_parse_bracket_timestamps_and_continuations():
    raw = """# Weekly Engineering Sync
Date: 2026-10-14

[00:05] Maya Chen: Let's review database latency.
We saw p95 climb above 200ms yesterday.
[01:15] Devon Park: Agreed, I will check PgBouncer limits.
"""
    utts = parse_transcript(raw, "sync.txt")
    assert len(utts) == 2
    assert utts[0].speaker == "Maya Chen"
    assert utts[0].start_sec == 5
    assert utts[0].timestamp_label == "00:05"
    assert "p95 climb above 200ms" in utts[0].text
    assert utts[1].speaker == "Devon Park"
    assert utts[1].start_sec == 75
    assert utts[1].timestamp_label == "01:15"


def test_parse_speaker_paren_timestamp_and_hhmmss():
    raw = """Maya Chen (00:04:12): Let's lock the Redis cache cap at 4 GB.
Lucas Morales [05:30]: I'll add Prometheus alerts."""
    utts = parse_transcript(raw)
    assert len(utts) == 2
    assert utts[0].start_sec == 252
    assert utts[0].timestamp_label == "04:12"
    assert utts[1].speaker == "Lucas Morales"
    assert utts[1].start_sec == 330


def test_parse_webvtt():
    vtt = """WEBVTT

00:00:02.000 --> 00:00:06.500
<v Priya Nair>Welcome to the launch check.</v>

00:00:07.000 --> 00:00:12.000
Elena Rostova: iOS QA finished this morning.
"""
    utts = parse_transcript(vtt, "launch.vtt")
    assert len(utts) == 2
    assert utts[0].speaker == "Priya Nair"
    assert utts[0].start_sec == 2
    assert utts[0].text == "Welcome to the launch check."
    assert utts[1].speaker == "Elena Rostova"
    assert utts[1].start_sec == 7


def test_parse_srt():
    srt = """1
00:01:05,000 --> 00:01:10,500
Devon Park: Idempotency migration is ready.

2
00:01:11,000 --> 00:01:15,000
Maya Chen: Let's ship it today.
"""
    utts = parse_transcript(srt, "standup.srt")
    assert len(utts) == 2
    assert utts[0].timestamp_label == "01:05"
    assert utts[1].speaker == "Maya Chen"
