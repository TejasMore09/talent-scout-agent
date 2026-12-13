"""Builds and compiles the LangGraph StateGraph.

Shape (Phases 1-3):

    START -> intake -> assess_clarity --[route_clarity]--> clarify (interrupt) -> assess_clarity
                                                     \\--> plan_search -> fetch_agent
    fetch_agent --[route_tools]--> tools (ToolNode) -> fetch_agent
                             \\--> collect_postings --[route_enough]--> broaden -> fetch_agent
                                                                  \\--> compute_stats -> END
"""

from typing import Literal

from langchain_core.messages import AIMessage
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.memory import InMemorySaver  # the PDF's MemorySaver (same class)
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer
from langgraph.graph import END, START, StateGraph
from langgraph.graph.state import CompiledStateGraph

from scout.analysis import needs_broaden
from scout.config import get_settings
from scout.nodes.broaden import broaden
from scout.nodes.clarify import clarify
from scout.nodes.clarity import assess_clarity
from scout.nodes.collect import collect_postings
from scout.nodes.fetch_agent import fetch_agent, run_tools, tool_rounds
from scout.nodes.intake import intake
from scout.nodes.plan import plan_search
from scout.nodes.stats import compute_stats
from scout.state import CHECKPOINT_TYPES, AgentState

MAX_CLARIFY_ROUNDS = 2


def route_clarity(state: AgentState) -> Literal["clarify", "plan_search"]:
    """Pause to ask only if the request is unclear, there is something to ask, and rounds remain."""
    clarity = state["clarity"]
    needs_answers = clarity is not None and not clarity.is_clear and bool(clarity.questions)
    if needs_answers and state["clarify_rounds"] < MAX_CLARIFY_ROUNDS:
        return "clarify"
    return "plan_search"


def route_tools(state: AgentState) -> Literal["tools", "collect_postings"]:
    """Run tools while the model's last reply asks for them and the round cap allows."""
    messages = state["messages"]
    last = messages[-1] if messages else None
    wants_tools = isinstance(last, AIMessage) and bool(last.tool_calls)
    if wants_tools and tool_rounds(messages) <= get_settings().max_tool_rounds:
        return "tools"
    return "collect_postings"


def route_enough(state: AgentState) -> Literal["broaden", "compute_stats"]:
    """Enough postings, or broaden (max MAX_FETCH_RETRIES times)?"""
    settings = get_settings()
    # state["postings"] holds only KEPT postings (deduped + passed the title filter), never raw fetched.
    kept = len(state["postings"])
    if needs_broaden(kept, state["fetch_attempt"], settings.min_postings, settings.max_fetch_retries):
        return "broaden"
    return "compute_stats"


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
    builder.add_node("fetch_agent", fetch_agent)
    builder.add_node("tools", run_tools)
    builder.add_node("collect_postings", collect_postings)
    builder.add_node("broaden", broaden)
    builder.add_node("compute_stats", compute_stats)

    builder.add_edge(START, "intake")
    builder.add_edge("intake", "assess_clarity")
    builder.add_conditional_edges("assess_clarity", route_clarity, ["clarify", "plan_search"])
    builder.add_edge("clarify", "assess_clarity")
    builder.add_edge("plan_search", "fetch_agent")
    builder.add_conditional_edges("fetch_agent", route_tools, ["tools", "collect_postings"])
    builder.add_edge("tools", "fetch_agent")
    builder.add_conditional_edges("collect_postings", route_enough, ["broaden", "compute_stats"])
    builder.add_edge("broaden", "fetch_agent")
    builder.add_edge("compute_stats", END)
    return builder.compile(checkpointer=checkpointer)
