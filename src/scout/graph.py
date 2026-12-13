"""Builds and compiles the LangGraph StateGraph.

Phase 0 shape:  START -> placeholder -> END
"""

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.memory import InMemorySaver  # current name for MemorySaver (same class)
from langgraph.graph import END, START, StateGraph
from langgraph.graph.state import CompiledStateGraph

from scout.nodes.placeholder import placeholder
from scout.state import AgentState


def build_graph(checkpointer: BaseCheckpointSaver | None = None) -> CompiledStateGraph:
    """Wire the nodes and edges, then compile with a checkpointer.

    The checkpointer saves state after every step, keyed by `thread_id`. That is
    what will let a run paused by `interrupt()` resume on the same thread (Phase 1).
    """
    builder = StateGraph(AgentState)
    builder.add_node("placeholder", placeholder)
    builder.add_edge(START, "placeholder")
    builder.add_edge("placeholder", END)
    return builder.compile(checkpointer=checkpointer or InMemorySaver())
