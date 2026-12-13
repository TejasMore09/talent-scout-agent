"""Phase 0 placeholder node: proves the graph runs end to end. Replaced in Phase 1."""

from scout.log_utils import timed_node
from scout.state import AgentState


@timed_node("placeholder")
def placeholder(state: AgentState) -> dict[str, list[str]]:
    """Record that the request reached the graph."""
    return {"run_notes": [f"received: {state['request_text']}"]}
