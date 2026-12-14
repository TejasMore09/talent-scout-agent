"""fetch_agent + tools: the model decides which searches to run; ToolNode runs them.

    fetch_agent --[route_tools]--> tools --> fetch_agent ... --> collect_postings

The model chooses titles and page counts only (location, country and dates are injected
from the plan). Code then guarantees coverage in collect_postings, so a lazy or failed
model can never shrink the search.
"""

import asyncio
from typing import Any

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from langchain_core.runnables import RunnableConfig
from langgraph.prebuilt import ToolNode

from scout import llm, tools
from scout.config import get_settings
from scout.log_utils import timed_node
from scout.prompts import FETCH_AGENT_SYSTEM, fetch_brief
from scout.state import AgentState

# Executes every tool call in the model's last message, concurrently, and appends ToolMessages.
TOOL_NODE = ToolNode([tools.search_jobs])


def tool_rounds(messages: list[BaseMessage]) -> int:
    """How many times the model has asked for tools in this attempt (messages are cleared per attempt)."""
    return sum(1 for m in messages if isinstance(m, AIMessage) and m.tool_calls)


def fetched_this_attempt(messages: list[BaseMessage]) -> int:
    """Raw postings returned by this attempt's tool calls so far (before dedupe)."""
    return sum(len(m.artifact.get("postings", [])) for m in messages
               if isinstance(m, ToolMessage) and isinstance(m.artifact, dict))


@timed_node("fetch_agent")
async def fetch_agent(state: AgentState) -> dict[str, Any]:
    settings = get_settings()
    plan = state["plan"]
    messages = state["messages"]
    if plan is None:
        return {"errors": ["fetch_agent: no search plan"]}
    if tool_rounds(messages) >= settings.max_tool_rounds:
        return {}  # round cap reached; route_tools moves on to collect_postings

    opening: list[BaseMessage] = []
    if not messages:  # first round of this attempt: tell the model what to search
        opening.append(HumanMessage(fetch_brief(state["search_titles"], plan.target_postings,
                                                settings.max_pages_per_fetch)))

    timeout = settings.fetch_agent_timeout_seconds
    try:
        reply = await asyncio.wait_for(
            llm.tool_call(FETCH_AGENT_SYSTEM, [*messages, *opening], [tools.search_jobs]), timeout)
    except TimeoutError:  # a slow model turn must not hold the run: code searches the planned titles instead
        return {
            "messages": opening,
            "errors": [f"fetch_agent: the model took over {timeout:g} s; code searched the planned titles"],
        }
    if reply is None:
        return {
            "messages": opening,
            "errors": ["fetch_agent: LLM unavailable, code searched the remaining titles"],
        }
    return {"messages": [*opening, reply]}


@timed_node("tools")
async def run_tools(state: AgentState, config: RunnableConfig) -> dict[str, Any]:
    """ToolNode, timed like every other node. It injects `plan` from state into search_jobs."""
    result: dict[str, Any] = await TOOL_NODE.ainvoke(state, config)
    return result
