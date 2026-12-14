"""Latency benchmark: the same 4 requests used since Phase 4, with per-node wall times.

    uv run python -m evals.latency            # prints a Markdown table
    uv run python -m evals.latency --runs 2   # several runs each, reports the median

Adzuna's disk cache stays off unless ADZUNA_CACHE_DIR is set, so fetch time is real.
"""

import argparse
import asyncio
import statistics
import sys

from evals.harness import CaseRun, node_ms, run_case
from scout.config import get_settings
from scout.log_utils import setup_logging

BENCHMARK: list[tuple[str, str, list[list[str]]]] = [
    ("Bangalore", "Data Analyst, Bangalore", []),
    ("Houston", "Engineer, Texas", [["Software engineer", "Houston"]]),
    ("Fresher/remote Houston", "Engineer, Texas", [["Software engineer", "fresher, remote, Houston"]]),
    ("Welder", "Underwater Welder, Shimla", []),
]
COLUMNS = ["intake", "assess_clarity", "understand_request", "plan_search", "fetch_agent", "tools",
           "collect_postings", "broaden", "analyse_batch", "merge_analysis", "compute_stats", "write_brief", "render"]


async def bench(runs: int) -> list[tuple[str, list[CaseRun]]]:
    results = []
    for name, request, answers in BENCHMARK:
        results.append((name, [await run_case(request, answers) for _ in range(runs)]))
    return results


def table(results: list[tuple[str, list[CaseRun]]]) -> str:
    used = [c for c in COLUMNS if any(c in node_ms(r.state) for _, rs in results for r in rs)]
    lines = ["| Run | Total (s) | " + " | ".join(used) + " |", "|---|---|" + "---|" * len(used)]
    for name, rs in results:
        best = sorted(rs, key=lambda r: r.seconds)[len(rs) // 2]
        total = statistics.median(r.seconds for r in rs)
        cells = [f"{node_ms(best.state).get(c, 0) / 1000:.1f}" for c in used]
        lines.append(f"| {name} | {total:.1f} | " + " | ".join(cells) + " |")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=int, default=1)
    args = parser.parse_args()
    setup_logging("WARNING")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    settings = get_settings()
    print(f"model={settings.llm_model} batch_size={settings.batch_size} "
          f"max_llm_concurrency={settings.max_llm_concurrency}")
    results = asyncio.run(bench(args.runs))
    for name, rs in results:
        for r in rs:
            error = f", {r.error}" if r.error else ""
            print(f"{name}: {r.status} in {r.seconds:.1f}s, {len(r.rounds)} pause(s){error}")
    print()
    print(table(results))
    return 0


if __name__ == "__main__":
    sys.exit(main())
