"""Structured meeting intelligence extraction (summary, topics, decisions, action items)."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass

from app.ingestion.parser import ParsedUtterance
from app.logging_utils import get_logger
from app.providers.base import LLMProvider

logger = get_logger("extractor")

_DECISION_CUES = re.compile(
    r"\b(decid(?:e|ed)|agreed|we(?:'ll| will) go with|approved|final call|let's lock|"
    r"consensus|moving forward with|settled on|decision is)\b",
    re.IGNORECASE,
)
_ACTION_CUES = re.compile(
    r"\b(action item|i(?:'ll| will)|will (?:take|own|update|draft|open|run|set up|configure|"
    r"ship|audit|verify|add|fix|migrate|send|schedule)|can you|assigned to|"
    r"follow up|by (?:monday|tuesday|wednesday|thursday|friday|eod|end of|next week|"
    r"november|october|december|\d{1,2}))\b",
    re.IGNORECASE,
)
_DUE_DATE_RE = re.compile(
    r"\b(by\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|EOD|end of (?:week|sprint|month)|"
    r"next\s+\w+|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}|"
    r"\d{4}-\d{2}-\d{2}))\b",
    re.IGNORECASE,
)
_OWNER_MENTION_RE = re.compile(
    r"\b(?:assigned to|@)?([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s+(?:will|to take|to own|can you)\b"
)


@dataclass(slots=True)
class ExtractedDecision:
    summary: str
    owner: str
    timestamp_label: str
    utterance_id: str


@dataclass(slots=True)
class ExtractedActionItem:
    task: str
    owner: str
    due_date: str
    priority: str
    timestamp_label: str
    utterance_id: str


@dataclass(slots=True)
class MeetingIntelligence:
    summary: str
    topics: list[str]
    decisions: list[ExtractedDecision]
    action_items: list[ExtractedActionItem]


def _clean_sentence(text: str, max_len: int = 220) -> str:
    clean = " ".join(text.split())
    if len(clean) <= max_len:
        return clean
    return clean[: max_len - 1].rstrip() + "…"


def _extract_topics_heuristic(utterances: list[ParsedUtterance], title: str) -> list[str]:
    text_blob = f"{title} " + " ".join(u.text for u in utterances)
    domain_keywords = [
        ("PostgreSQL", r"\bpostgres(?:ql)?\b"),
        ("Redis", r"\bredis\b"),
        ("Stripe Webhooks", r"\bstripe|webhook\b"),
        ("Idempotency", r"\bidempoten(?:t|cy)\b"),
        ("Mobile v3.2", r"\bmobile|ios|android|offline sync\b"),
        ("Push Notifications", r"\bpush notification|apns|fcm\b"),
        ("SOC 2 & Security", r"\bsoc\s*2|audit|saml|sso|secret rotation\b"),
        ("Feature Flags", r"\bfeature flag|rollout|canary\b"),
        ("Event Bus", r"\bevent bus|kafka|outbox\b"),
        ("Observability", r"\btrace|telemetry|alert|latency|slo\b"),
    ]
    topics: list[str] = []
    for label, pattern in domain_keywords:
        if re.search(pattern, text_blob, re.IGNORECASE):
            topics.append(label)
        if len(topics) >= 5:
            break
    if not topics:
        topics.append("Team Sync")
    return topics


def extract_heuristic(
    title: str,
    utterances: list[ParsedUtterance],
    utterance_ids: list[str],
) -> MeetingIntelligence:
    """Deterministic fallback extractor using speech-act & owner patterns."""
    decisions: list[ExtractedDecision] = []
    action_items: list[ExtractedActionItem] = []

    for utt, uid in zip(utterances, utterance_ids, strict=True):
        if _DECISION_CUES.search(utt.text):
            decisions.append(
                ExtractedDecision(
                    summary=_clean_sentence(utt.text, 200),
                    owner=utt.speaker,
                    timestamp_label=utt.timestamp_label,
                    utterance_id=uid,
                )
            )
        if _ACTION_CUES.search(utt.text):
            due_match = _DUE_DATE_RE.search(utt.text)
            due_date = due_match.group(1).strip() if due_match else "Next sprint"
            owner = utt.speaker
            if owner_match := _OWNER_MENTION_RE.search(utt.text):
                candidate = owner_match.group(1).strip()
                if candidate.lower() not in {"we", "i", "team", "they"}:
                    owner = candidate
            priority = (
                "high"
                if any(
                    w in utt.text.lower()
                    for w in ("sev-1", "urgent", "blocker", "critical", "immediately", "today", "tomorrow")
                )
                else "medium"
            )
            action_items.append(
                ExtractedActionItem(
                    task=_clean_sentence(utt.text, 200),
                    owner=owner,
                    due_date=due_date,
                    priority=priority,
                    timestamp_label=utt.timestamp_label,
                    utterance_id=uid,
                )
            )

    speakers = list(dict.fromkeys(u.speaker for u in utterances))
    topics = _extract_topics_heuristic(utterances, title)
    summary_bits = [
        f"{title} covered {', '.join(topics[:3])} across {len(utterances)} speaker turns "
        f"with {', '.join(speakers[:4])}{' et al.' if len(speakers) > 4 else ''}."
    ]
    if decisions:
        summary_bits.append(f"Key decision: {decisions[0].summary}")
    if action_items:
        summary_bits.append(
            f"Captured {len(decisions)} decision(s) and {len(action_items)} follow-up action item(s)."
        )

    return MeetingIntelligence(
        summary=" ".join(summary_bits),
        topics=topics,
        decisions=decisions[:8],
        action_items=action_items[:12],
    )


async def extract_intelligence(
    title: str,
    utterances: list[ParsedUtterance],
    utterance_ids: list[str],
    llm: LLMProvider,
) -> MeetingIntelligence:
    """Extract summary, topics, decisions, and action items (LLM when live, heuristic fallback)."""
    heuristic = extract_heuristic(title, utterances, utterance_ids)
    if llm.provider_name == "local":
        return heuristic

    ts_to_uid = {u.timestamp_label: uid for u, uid in zip(utterances, utterance_ids, strict=True)}
    transcript_excerpt = "\n".join(
        f"[{u.timestamp_label}] {u.speaker}: {u.text}" for u in utterances[:60]
    )

    prompt = (
        "Analyze the meeting transcript below and return ONLY valid JSON with keys:\n"
        '- "summary": concise 2-3 sentence summary\n'
        '- "topics": array of 3-5 short topic strings\n'
        '- "decisions": array of {"summary", "owner", "timestamp"}\n'
        '- "action_items": array of {"task", "owner", "due_date", "priority" ("high"|"medium"|"low"), "timestamp"}\n'
        "Use exact [MM:SS] or MM:SS timestamps from the transcript.\n\n"
        f"Meeting: {title}\n\n{transcript_excerpt}"
    )

    try:
        resp = await llm.chat(
            [
                {"role": "system", "content": "You output strict JSON only without markdown fences."},
                {"role": "user", "content": prompt},
            ],
            temperature=0.1,
            max_tokens=900,
        )
        raw = resp.text.strip()
        if raw.startswith("```"):
            raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.DOTALL).strip()
        data = json.loads(raw)

        default_uid = utterance_ids[0] if utterance_ids else ""
        default_ts = utterances[0].timestamp_label if utterances else "00:00"

        decisions: list[ExtractedDecision] = []
        for item in data.get("decisions", [])[:8]:
            ts = str(item.get("timestamp", default_ts)).strip("[] ")
            uid = ts_to_uid.get(ts, default_uid)
            decisions.append(
                ExtractedDecision(
                    summary=str(item.get("summary", "")).strip(),
                    owner=str(item.get("owner", "Team")).strip() or "Team",
                    timestamp_label=ts or default_ts,
                    utterance_id=uid,
                )
            )

        action_items: list[ExtractedActionItem] = []
        for item in data.get("action_items", [])[:12]:
            ts = str(item.get("timestamp", default_ts)).strip("[] ")
            uid = ts_to_uid.get(ts, default_uid)
            prio = str(item.get("priority", "medium")).lower()
            if prio not in {"high", "medium", "low"}:
                prio = "medium"
            action_items.append(
                ExtractedActionItem(
                    task=str(item.get("task", "")).strip(),
                    owner=str(item.get("owner", "Unassigned")).strip() or "Unassigned",
                    due_date=str(item.get("due_date", "")).strip(),
                    priority=prio,
                    timestamp_label=ts or default_ts,
                    utterance_id=uid,
                )
            )

        if not decisions:
            decisions = heuristic.decisions
        if not action_items:
            action_items = heuristic.action_items

        return MeetingIntelligence(
            summary=str(data.get("summary") or heuristic.summary).strip(),
            topics=[str(t).strip() for t in data.get("topics", [])[:5]] or heuristic.topics,
            decisions=decisions,
            action_items=action_items,
        )
    except Exception as exc:
        logger.warning(
            "LLM structured extraction failed; using deterministic heuristic extractor",
            extra={"extra_data": {"error": str(exc)}},
        )
        return heuristic
