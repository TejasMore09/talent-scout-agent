"""Builds and compiles the LangGraph StateGraph.

Phase 1 shape:

    START -> intake -> assess_clarity --[route_clarity]--> clarify (interrupt) -> assess_clarity
                                                     \\--> plan_search -> fetch -> END
"""

from typing import Literal

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.memory import InMemorySaver  # the PDF's MemorySaver (same class)
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer
from langgraph.graph import END, START, StateGraph
from langgraph.graph.state import CompiledStateGraph

from scout.nodes.clarify import clarify
from scout.nodes.clarity import assess_clarity
from scout.nodes.fetch import fetch
from scout.nodes.intake import intake
from scout.nodes.plan import plan_search
from scout.state import CHECKPOINT_TYPES, AgentState

MAX_CLARIFY_ROUNDS = 2


def route_clarity(state: AgentState) -> Literal["clarify", "plan_search"]:
    """Pause to ask only if the request is unclear, there is something to ask, and rounds remain."""
    clarity = state["clarity"]
    needs_answers = clarity is not None and not clarity.is_clear and bool(clarity.questions)
    if needs_answers and state["clarify_rounds"] < MAX_CLARIFY_ROUNDS:
        return "clarify"
    return "plan_search"


def default_checkpointer() -> InMemorySaver:
    """In-memory checkpointer for the CLI and tests. Our Pydantic models are allowlisted for loading."""
    return InMemorySaver(serde=JsonPlusSerializer(allowed_msgpack_modules=CHECKPOINT_TYPES))


def build_graph(checkpointer: BaseCheckpointSaver) -> CompiledStateGraph:
    """Wire nodes and edges. The checkpointer is passed in: in-memory for CLI/tests, Postgres in the API."""
    builder = StateGraph(AgentState)
    builder.add_node("intake", intake)
    builder.add_node("assess_clarity", assess_clarity)
    builder.add_node("clarify", clarify)
    builder.add_node("plan_search", plan_search)
    builder.add_node("fetch", fetch)

    builder.add_edge(START, "intake")
    builder.add_edge("intake", "assess_clarity")
    builder.add_conditional_edges("assess_clarity", route_clarity, ["clarify", "plan_search"])
    builder.add_edge("clarify", "assess_clarity")
    builder.add_edge("plan_search", "fetch")
    builder.add_edge("fetch", END)
    return builder.compile(checkpointer=checkpointer)
