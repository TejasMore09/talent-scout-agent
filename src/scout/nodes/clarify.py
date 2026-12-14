"""clarify: pause the graph, show the user 1-3 questions, and record their answers.

How the pause works: `interrupt(payload)` saves the state through the checkpointer and
stops the run. The caller resumes with `Command(resume=answers)` on the same thread_id.
LangGraph then re-runs this node FROM THE TOP, and this time `interrupt()` returns the
answers. So nothing with side effects may happen before the `interrupt()` call.
"""

from typing import Any

from langgraph.types import interrupt

from scout.log_utils import timed_node
from scout.state import AgentState


def normalise_answers(raw: Any, count: int) -> list[str]:
    """Accept a list of answers (one per question) or a single string; always return `count` strings."""
    if isinstance(raw, str):
        answers = [raw]
    elif isinstance(raw, list):
        answers = [str(a) if a is not None else "" for a in raw]
    else:
        answers = []
    # strip("﻿"): Windows pipes can prefix the first line with an invisible byte-order mark.
    answers = [a.strip().strip("﻿") for a in answers][:count]
    return answers + [""] * (count - len(answers))


@timed_node("clarify")
async def clarify(state: AgentState) -> dict[str, Any]:
    clarity = state["clarity"]
    questions = clarity.questions if clarity else []
    round_number = state["clarify_rounds"] + 1

    raw_answers = interrupt({"kind": "questions", "questions": questions, "round": round_number})  # pauses here

    answers = normalise_answers(raw_answers, len(questions))
    return {
        "qa_log": [{"question": q, "answer": a} for q, a in zip(questions, answers, strict=True)],
        "clarify_rounds": round_number,
    }
