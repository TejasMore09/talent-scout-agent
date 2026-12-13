"""The single place the app talks to the LLM.

Nodes call `structured_call` (fill a Pydantic schema) or `tool_call` (one tool-calling turn).
That gives us one seam for tests (replace them with fakes) and one place to add
retry/fallback-model logic (Phase 4). Neither raises: failures return None.
"""

import logging
from collections.abc import Sequence
from typing import TypeVar

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langchain_core.tools import BaseTool
from langchain_google_genai import ChatGoogleGenerativeAI
from pydantic import BaseModel

from scout.config import get_settings

logger = logging.getLogger("scout.llm")

SchemaT = TypeVar("SchemaT", bound=BaseModel)


class LLMUnavailable(Exception):
    """Raised when the LLM cannot be used at all (e.g. no API key configured)."""


def get_llm(model: str | None = None) -> ChatGoogleGenerativeAI:
    """Build the chat model from settings. Few retries and a timeout keep runs fast."""
    settings = get_settings()
    if settings.google_api_key is None:
        raise LLMUnavailable("GOOGLE_API_KEY is not set")
    return ChatGoogleGenerativeAI(
        model=model or settings.llm_model,
        api_key=settings.google_api_key,
        temperature=0,
        max_retries=2,
        timeout=30,
    )


async def structured_call(schema: type[SchemaT], system: str, user: str) -> SchemaT | None:
    """Ask the LLM to fill `schema`. Returns None (and logs why) instead of raising."""
    try:
        runnable = get_llm().with_structured_output(schema)
        result = await runnable.ainvoke([SystemMessage(content=system), HumanMessage(content=user)])
    except LLMUnavailable as exc:
        logger.warning("llm_unavailable schema=%s reason=%s", schema.__name__, exc)
        return None
    except Exception as exc:  # provider/network/parse errors: the caller records a fallback
        logger.warning("llm_failed schema=%s error=%s", schema.__name__, type(exc).__name__)
        return None
    if not isinstance(result, schema):
        logger.warning("llm_bad_output schema=%s got=%s", schema.__name__, type(result).__name__)
        return None
    return result


async def tool_call(system: str, messages: Sequence[BaseMessage], tools: Sequence[BaseTool]) -> AIMessage | None:
    """One tool-calling turn: the model (with `bind_tools`) answers the conversation, possibly with
    tool calls for ToolNode to run. Returns None (and logs why) instead of raising."""
    try:
        model = get_llm().bind_tools(list(tools))
        result = await model.ainvoke([SystemMessage(content=system), *messages])
    except LLMUnavailable as exc:
        logger.warning("llm_unavailable tool_call reason=%s", exc)
        return None
    except Exception as exc:  # provider/network errors: the caller falls back to code
        logger.warning("llm_failed tool_call error=%s", type(exc).__name__)
        return None
    if not isinstance(result, AIMessage):
        logger.warning("llm_bad_output tool_call got=%s", type(result).__name__)
        return None
    return result
