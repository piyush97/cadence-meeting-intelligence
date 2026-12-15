"""Multi-format meeting transcript parser (.txt, .md, .vtt, .srt)."""

from __future__ import annotations

import re
from dataclasses import dataclass


@dataclass(slots=True)
class ParsedUtterance:
    seq: int
    speaker: str
    start_sec: int
    end_sec: int
    timestamp_label: str
    text: str


# [00:04:12] Maya Chen: ...  or  [04:12] Maya Chen: ...
_BRACKET_TS_SPEAKER = re.compile(
    r"^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s+([^:\[\]]{1,60}):\s*(.*)$"
)
# 00:04:12 Maya Chen: ...  or  04:12 - Maya Chen: ...
_BARE_TS_SPEAKER = re.compile(
    r"^(\d{1,2}:\d{2}(?::\d{2})?)\s*(?:-|\|)?\s*([^:\[\]]{1,60}):\s*(.*)$"
)
# Maya Chen (04:12): ...  or  Maya Chen [00:04:12]: ...
_SPEAKER_TS = re.compile(
    r"^([^:\[\]\(\)]{1,60})\s*[\(\[](\d{1,2}:\d{2}(?::\d{2})?)[\)\]]\s*:\s*(.*)$"
)
# Speaker: ... (without timestamp)
_SPEAKER_ONLY = re.compile(r"^([A-Za-z][A-Za-z0-9 ._-]{0,50}):\s+(.+)$")

# VTT / SRT cue timestamp line: 00:00:01.000 --> 00:00:05.000  (or comma for SRT)
_CUE_RANGE = re.compile(
    r"^(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)"
)
_VTT_VOICE_TAG = re.compile(r"^<v\s+([^>]+)>(.+)$", re.IGNORECASE)


def parse_timestamp_to_sec(ts: str) -> int:
    """Convert MM:SS or HH:MM:SS (with optional ms) to integer seconds."""
    clean = ts.strip().split(".")[0].split(",")[0]
    parts = [int(p) for p in clean.split(":")]
    if len(parts) == 2:
        return parts[0] * 60 + parts[1]
    if len(parts) == 3:
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    raise ValueError(f"Unsupported timestamp: {ts}")


def format_timestamp(seconds: int) -> str:
    """Format seconds as MM:SS or HH:MM:SS when >= 1 hour."""
    seconds = max(0, int(seconds))
    hours, rem = divmod(seconds, 3600)
    minutes, secs = divmod(rem, 60)
    if hours > 0:
        return f"{hours:02d}:{minutes:02d}:{secs:02d}"
    return f"{minutes:02d}:{secs:02d}"


def _parse_vtt_or_srt(lines: list[str]) -> list[ParsedUtterance]:
    utterances: list[ParsedUtterance] = []
    i = 0
    seq = 1
    while i < len(lines):
        line = lines[i].strip()
        if not line or line.upper().startswith("WEBVTT") or line.isdigit():
            i += 1
            continue
        cue = _CUE_RANGE.match(line)
        if not cue:
            i += 1
            continue

        start_sec = parse_timestamp_to_sec(cue.group(1))
        end_sec = max(start_sec + 1, parse_timestamp_to_sec(cue.group(2)))
        i += 1
        body_lines: list[str] = []
        while i < len(lines) and lines[i].strip():
            body_lines.append(lines[i].strip())
            i += 1

        raw_body = " ".join(body_lines).strip()
        if not raw_body:
            continue

        speaker = "Speaker"
        text = raw_body
        v_match = _VTT_VOICE_TAG.match(raw_body)
        if v_match:
            speaker = v_match.group(1).strip()
            text = re.sub(r"</v>", "", v_match.group(2)).strip()
        else:
            sp_match = _SPEAKER_ONLY.match(raw_body)
            if sp_match:
                speaker = sp_match.group(1).strip()
                text = sp_match.group(2).strip()

        utterances.append(
            ParsedUtterance(
                seq=seq,
                speaker=speaker,
                start_sec=start_sec,
                end_sec=end_sec,
                timestamp_label=format_timestamp(start_sec),
                text=text,
            )
        )
        seq += 1
    return utterances


def parse_transcript(raw_text: str, filename: str | None = None) -> list[ParsedUtterance]:
    """Parse meeting transcript text into normalized speaker utterances."""
    cleaned = raw_text.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")
    lines = cleaned.splitlines()

    lower_name = (filename or "").lower()
    is_cue_format = (
        lower_name.endswith(".vtt")
        or lower_name.endswith(".srt")
        or cleaned.lstrip().startswith("WEBVTT")
        or any(_CUE_RANGE.match(ln.strip()) for ln in lines[:15])
    )
    if is_cue_format:
        cue_utterances = _parse_vtt_or_srt(lines)
        if cue_utterances:
            return cue_utterances

    utterances: list[ParsedUtterance] = []
    synthetic_sec = 0

    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            continue
        # Skip markdown top-level headers / metadata lines like "# Title" or "Date: ..."
        if line.startswith("#") and not utterances:
            continue
        if (
            not utterances
            and re.match(r"^(date|title|attendees|meeting|participants)\s*:", line, re.I)
        ):
            continue

        matched = False
        speaker = ""
        start_sec = 0
        body = ""

        if m := _BRACKET_TS_SPEAKER.match(line):
            start_sec = parse_timestamp_to_sec(m.group(1))
            speaker = m.group(2).strip()
            body = m.group(3).strip()
            matched = True
        elif m := _BARE_TS_SPEAKER.match(line):
            start_sec = parse_timestamp_to_sec(m.group(1))
            speaker = m.group(2).strip()
            body = m.group(3).strip()
            matched = True
        elif m := _SPEAKER_TS.match(line):
            speaker = m.group(1).strip()
            start_sec = parse_timestamp_to_sec(m.group(2))
            body = m.group(3).strip()
            matched = True
        elif m := _SPEAKER_ONLY.match(line):
            speaker = m.group(1).strip()
            body = m.group(2).strip()
            start_sec = synthetic_sec
            synthetic_sec += 20
            matched = True

        if matched:
            if not body:
                continue
            if utterances and utterances[-1].end_sec <= start_sec:
                utterances[-1].end_sec = max(utterances[-1].start_sec + 1, start_sec)
            utterances.append(
                ParsedUtterance(
                    seq=len(utterances) + 1,
                    speaker=speaker,
                    start_sec=start_sec,
                    end_sec=start_sec + 20,
                    timestamp_label=format_timestamp(start_sec),
                    text=body,
                )
            )
        elif utterances:
            # Continuation line for the current speaker turn
            utterances[-1].text = f"{utterances[-1].text} {line}".strip()
        else:
            utterances.append(
                ParsedUtterance(
                    seq=1,
                    speaker="Speaker",
                    start_sec=0,
                    end_sec=20,
                    timestamp_label="00:00",
                    text=line,
                )
            )
            synthetic_sec = 20

    return utterances
