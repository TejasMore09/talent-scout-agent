"""Builds and compiles the LangGraph StateGraph.

Shape:

    START -> understand_request --[route_clarity]--> clarify (interrupt) -> understand_request
                                \\--> plan_search --[route_plan_review]--> review_plan (interrupt) -> fetch_agent
                                                              \\--> fetch_agent   (default: no review)
    fetch_agent --[route_tools]--> tools (ToolNode) --[route_after_tools]--> fetch_agent
                             \\--> collect_postings <-----(target reached)----/
    collect_postings --[route_enough]--> broaden -> fetch_agent
                                                                  \\--> Send(analyse_batch) x N
    analyse_batch -> merge_analysis -> compute_stats -> write_brief -> render -> END

The service passes `max_concurrency` (MAX_LLM_CONCURRENCY) in the run config, which caps how
many analyse_batch branches run at once.
"""

from typing import Literal

from langchain_core.messages import AIMessage
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.memory import (
    InMemorySaver,  # the PDF's MemorySaver (same class)
)
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer
from langgraph.graph import END, START, StateGraph
from langgraph.graph.state import CompiledStateGraph
from langgraph.types import Send

from scout.analysis import needs_broaden
from scout.config import get_settings
from scout.nodes.analyse import (
    BatchInput,
    analyse_batch,
    fan_out_batches,
    merge_analysis,
)
from scout.nodes.brief import write_brief
from scout.nodes.broaden import broaden
from scout.nodes.clarify import clarify
from scout.nodes.collect import collect_postings
from scout.nodes.fetch_agent import fetch_agent, fetched_this_attempt, run_tools, tool_rounds
from scout.nodes.plan import plan_search
from scout.nodes.render import render
from scout.nodes.review import review_plan
from scout.nodes.stats import compute_stats
from scout.nodes.understand import understand_request
from scout.state import CHECKPOINT_TYPES, AgentState

MAX_CLARIFY_ROUNDS = 2


def route_clarity(state: AgentState) -> Literal["clarify", "plan_search"]:
    """Pause to ask only if the request is unclear, there is something to ask, and rounds remain."""
    clarity = state["clarity"]
    needs_answers = clarity is not None and not clarity.is_clear and bool(clarity.questions)
    if needs_answers and state["clarify_rounds"] < MAX_CLARIFY_ROUNDS:
        return "clarify"
    return "plan_search"


def route_plan_review(state: AgentState) -> Literal["review_plan", "fetch_agent"]:
    """Pause for the user to approve or edit the plan only if they asked to (opt-in, default off), and
    only if there is a country to search: a plan for an unsupported country has nothing to approve."""
    plan = state["plan"]
    searchable = plan is not None and plan.country_code in get_settings().adzuna_countries
    if state.get("review_plan", False) and searchable:
        return "review_plan"
    return "fetch_agent"


def route_tools(state: AgentState) -> Literal["tools", "collect_postings"]:
    """Run tools while the model's last reply asks for them and the round cap allows."""
    messages = state["messages"]
    last = messages[-1] if messages else None
    wants_tools = isinstance(last, AIMessage) and bool(last.tool_calls)
    if wants_tools and tool_rounds(messages) <= get_settings().max_tool_rounds:
        return "tools"
    return "collect_postings"


def route_after_tools(state: AgentState) -> Literal["fetch_agent", "collect_postings"]:
    """Back to the model for another round, unless this attempt already fetched the target: then code
    stops the loop and saves an LLM call that would only say "done"."""
    plan = state["plan"]
    if plan is not None and fetched_this_attempt(state["messages"]) >= plan.target_postings:
        return "collect_postings"
    return "fetch_agent"


def route_enough(state: AgentState) -> Literal["broaden", "merge_analysis"] | list[Send]:
    """Enough postings, or broaden (max MAX_FETCH_RETRIES times)? If enough: one Send per batch."""
    settings = get_settings()
    # state["postings"] holds only KEPT postings (deduped + passed the title filter), never raw fetched.
    kept = len(state["postings"])
    plan = state.get("plan")
    if plan is not None and plan.country_code not in settings.adzuna_countries:
        return fan_out_batches(state)  # no country to search: broadening cannot help (plan_search logged it)
    if needs_broaden(kept, state["fetch_attempt"], settings.min_postings, settings.max_fetch_retries):
        return "broaden"
    return fan_out_batches(state)


def default_checkpointer() -> InMemorySaver:
    """In-memory checkpointer for the CLI and tests. Our Pydantic models are allowlisted for loading."""
    return InMemorySaver(serde=JsonPlusSerializer(allowed_msgpack_modules=CHECKPOINT_TYPES))


def build_graph(checkpointer: BaseCheckpointSaver) -> CompiledStateGraph:
    """Wire nodes and edges. The checkpointer is passed in: in-memory for CLI/tests, Postgres in the API."""
    builder = StateGraph(AgentState)
    builder.add_node("understand_request", understand_request)
    builder.add_node("clarify", clarify)
    builder.add_node("plan_search", plan_search)
    builder.add_node("review_plan", review_plan)
    builder.add_node("fetch_agent", fetch_agent)
    builder.add_node("tools", run_tools)
    builder.add_node("collect_postings", collect_postings)
    builder.add_node("broaden", broaden)
    builder.add_node("analyse_batch", analyse_batch, input_schema=BatchInput)  # receives a Send payload
    builder.add_node("merge_analysis", merge_analysis)
    builder.add_node("compute_stats", compute_stats)
    builder.add_node("write_brief", write_brief)
    builder.add_node("render", render)

    builder.add_edge(START, "understand_request")
    builder.add_conditional_edges("understand_request", route_clarity, ["clarify", "plan_search"])
    builder.add_edge("clarify", "understand_request")
    builder.add_conditional_edges("plan_search", route_plan_review, ["review_plan", "fetch_agent"])
    builder.add_edge("review_plan", "fetch_agent")
    builder.add_conditional_edges("fetch_agent", route_tools, ["tools", "collect_postings"])
    builder.add_conditional_edges("tools", route_after_tools, ["fetch_agent", "collect_postings"])
    builder.add_conditional_edges("collect_postings", route_enough, ["broaden", "analyse_batch", "merge_analysis"])
    builder.add_edge("broaden", "fetch_agent")
    builder.add_edge("analyse_batch", "merge_analysis")
    builder.add_edge("merge_analysis", "compute_stats")
    builder.add_edge("compute_stats", "write_brief")
    builder.add_edge("write_brief", "render")
    builder.add_edge("render", END)
    return builder.compile(checkpointer=checkpointer)
