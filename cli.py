"""Command-line entry point.

Usage:
    uv run python cli.py "Data Analyst, Bangalore"
"""

import argparse
import sys
import time
import uuid

from scout.config import get_settings
from scout.graph import build_graph
from scout.log_utils import setup_logging


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Talent Market Scout Agent")
    parser.add_argument("request", help='Hiring request, e.g. "Data Analyst, Bangalore"')
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    request_text = args.request.strip()
    if not request_text:
        print('Please give a hiring request, e.g.: python cli.py "Data Analyst, Bangalore"')
        return 2

    settings = get_settings()
    setup_logging(settings.log_level)

    graph = build_graph()
    thread_id = str(uuid.uuid4())
    config = {"configurable": {"thread_id": thread_id}}

    start = time.perf_counter()
    result = graph.invoke({"request_text": request_text, "run_notes": []}, config)
    total_s = time.perf_counter() - start

    print(f"\nthread_id: {thread_id}")
    for note in result["run_notes"]:
        print(f"- {note}")
    print(f"total: {total_s:.2f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
