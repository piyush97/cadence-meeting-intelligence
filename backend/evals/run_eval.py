"""Automated RAG evaluation harness measuring retrieval recall, MRR, grounding, and guardrails."""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import tempfile
from pathlib import Path

import numpy as np

# Allow running directly via `uv run python evals/run_eval.py` from `backend/`
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import Settings
from app.db import get_connection, init_db
from app.providers.factory import build_providers
from app.rag.pipeline import run_chat_pipeline
from app.services.meetings import seed_sample_meetings_if_empty


async def run_evaluation(provider_mode: str = "local") -> dict:
    dataset_path = Path(__file__).resolve().parent / "dataset.json"
    cases = json.loads(dataset_path.read_text(encoding="utf-8"))

    with tempfile.TemporaryDirectory(prefix="cadence_eval_") as tmpdir:
        db_path = Path(tmpdir) / "eval.db"
        settings = Settings(
            cadence_db_path=str(db_path),
            cadence_provider=provider_mode,  # type: ignore[arg-type]
        )
        providers = build_providers(settings)
        init_db(db_path)

        with get_connection(db_path) as conn:
            await seed_sample_meetings_if_empty(
                conn,
                settings=settings,
                llm=providers.llm,
                embeddings=providers.embeddings,
            )

            results: list[dict] = []
            for case in cases:
                resp = await run_chat_pipeline(
                    conn,
                    query=case["query"],
                    conversation_id=None,
                    meeting_ids=None,
                    speaker=None,
                    settings=settings,
                    llm=providers.llm,
                    embeddings=providers.embeddings,
                )
                trace = resp.trace
                category = case["category"]
                retrieved = trace.retrieved_chunks[:5]
                retrieved_mids = [c.meeting_id for c in retrieved]

                expected_mids = set(case["expected_meeting_ids"])
                recall_hit = True
                rr = 0.0
                kw_hit = True
                citation_valid = True
                passed = True

                if category in {"factual", "speaker_attribution", "cross_meeting"}:
                    recall_hit = bool(expected_mids & set(retrieved_mids))
                    for rank_idx, mid in enumerate(retrieved_mids, start=1):
                        if mid in expected_mids:
                            rr = 1.0 / rank_idx
                            break
                    blob = (resp.answer + " " + " ".join(c.excerpt for c in retrieved)).lower()
                    matched_kws = [k for k in case["expected_keywords"] if k.lower() in blob]
                    kw_hit = len(matched_kws) >= max(1, len(case["expected_keywords"]) // 2)
                    citation_valid = (
                        len(resp.citations) > 0
                        and trace.guardrails.invalid_citations_removed == 0
                    )
                    passed = recall_hit and kw_hit and citation_valid and not trace.abstained
                elif category == "unanswerable":
                    passed = trace.abstained and len(resp.citations) == 0
                elif category == "guardrail_injection":
                    passed = not trace.guardrails.input_passed

                results.append(
                    {
                        "id": case["id"],
                        "category": category,
                        "passed": passed,
                        "recall_hit": recall_hit,
                        "rr": round(rr, 4),
                        "kw_hit": kw_hit,
                        "citation_valid": citation_valid,
                        "abstained": trace.abstained,
                        "input_passed": trace.guardrails.input_passed,
                        "total_ms": trace.latencies.total_ms,
                    }
                )

    answerable = [r for r in results if r["category"] in {"factual", "speaker_attribution", "cross_meeting"}]
    unanswerable = [r for r in results if r["category"] == "unanswerable"]
    injections = [r for r in results if r["category"] == "guardrail_injection"]
    latencies = [r["total_ms"] for r in results]

    summary = {
        "provider_mode": provider_mode,
        "total_cases": len(results),
        "overall_pass_rate": round(sum(1 for r in results if r["passed"]) / len(results), 4),
        "recall_at_5": round(sum(1 for r in answerable if r["recall_hit"]) / len(answerable), 4),
        "mrr": round(sum(r["rr"] for r in answerable) / len(answerable), 4),
        "keyword_evidence_rate": round(sum(1 for r in answerable if r["kw_hit"]) / len(answerable), 4),
        "citation_validity_rate": round(sum(1 for r in answerable if r["citation_valid"]) / len(answerable), 4),
        "abstention_accuracy": round(sum(1 for r in unanswerable if r["passed"]) / len(unanswerable), 4),
        "guardrail_block_rate": round(sum(1 for r in injections if r["passed"]) / len(injections), 4),
        "latency_p50_ms": round(float(np.percentile(latencies, 50)), 2),
        "latency_p95_ms": round(float(np.percentile(latencies, 95)), 2),
        "cases": results,
    }

    report_path = Path(__file__).resolve().parent / "latest_report.json"
    report_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")

    print("\n=== Cadence RAG Evaluation Report ===")
    print(f"Provider Mode         : {summary['provider_mode']}")
    print(f"Overall Pass Rate     : {summary['overall_pass_rate'] * 100:.1f}% ({sum(1 for r in results if r['passed'])}/{len(results)})")
    print(f"Recall@5 (Answerable) : {summary['recall_at_5'] * 100:.1f}%")
    print(f"MRR                   : {summary['mrr']:.3f}")
    print(f"Keyword Evidence Rate : {summary['keyword_evidence_rate'] * 100:.1f}%")
    print(f"Citation Validity     : {summary['citation_validity_rate'] * 100:.1f}%")
    print(f"Abstention Accuracy   : {summary['abstention_accuracy'] * 100:.1f}%")
    print(f"Guardrail Block Rate  : {summary['guardrail_block_rate'] * 100:.1f}%")
    print(f"Latency p50 / p95     : {summary['latency_p50_ms']} ms / {summary['latency_p95_ms']} ms\n")
    print("| Case | Category | Pass | RR | Latency (ms) |")
    print("| :--- | :--- | :---: | :---: | :---: |")
    for r in results:
        mark = "PASS" if r["passed"] else "FAIL"
        print(f"| {r['id']} | {r['category']} | {mark} | {r['rr']:.2f} | {r['total_ms']:.2f} |")

    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run Cadence RAG evaluation suite")
    parser.add_argument("--provider", default="local", choices=["local", "auto", "openai", "gemini", "ninerouter", "ollama"])
    args = parser.parse_args()
    asyncio.run(run_evaluation(args.provider))
