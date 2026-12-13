"""The typed state that flows through the graph.

Phase 0 keeps only two fields. Phase 1 replaces this with the full state
from docs/PLAN.md §3 (request, clarification log, plan, postings, stats, brief).
"""

import operator
from typing import Annotated, TypedDict


class AgentState(TypedDict):
    # The hiring request exactly as the user typed it, e.g. "Data Analyst, Bangalore".
    request_text: str
    # Human-readable notes about what happened during the run. The `operator.add`
    # reducer means each node's returned list is appended, not overwritten.
    run_notes: Annotated[list[str], operator.add]
