"""The single place the app talks to the LLM.

Nodes call `structured_call` (fill a Pydantic schema) or `tool_call` (one tool-calling turn).
That gives us one seam for tests (replace them with fakes) and one place for the
retry/fallback-model logic. Neither raises: failures return None.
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


def get_llm(model: str | None = None, fast: bool = False) -> ChatGoogleGenerativeAI:
    """Build the chat model from settings. Few retries and a timeout keep runs fast.
    `fast` lowers the thinking level (LLM_FAST_THINKING_LEVEL) for calls that need little reasoning."""
    settings = get_settings()
    if settings.google_api_key is None:
        raise LLMUnavailable("GOOGLE_API_KEY is not set")
    level = settings.llm_fast_thinking_level.strip().lower()
    thinking = level if fast and level not in ("", "none") else None
    return ChatGoogleGenerativeAI(
        model=model or settings.llm_model,
        api_key=settings.google_api_key,
        temperature=0,
        max_retries=2,
        timeout=30,
        thinking_level=thinking,
    )


def attempt_models() -> list[str]:
    """Models to try, in order: the main model, the main model again (one retry on a malformed or
    failed answer), then the fallback model if one is configured (PLAN §7)."""
    settings = get_settings()
    models = [settings.llm_model, settings.llm_model]
    if settings.llm_fallback_model and settings.llm_fallback_model != settings.llm_model:
        models.append(settings.llm_fallback_model)
    return models


async def structured_once(model: str, schema: type[SchemaT], system: str, user: str, fast: bool = False) -> SchemaT:
    """One attempt to fill `schema` with `model`. Raises on any failure (the caller decides what next)."""
    runnable = get_llm(model, fast).with_structured_output(schema)
    result = await runnable.ainvoke([SystemMessage(content=system), HumanMessage(content=user)])
    if not isinstance(result, schema):
        raise TypeError(f"malformed output: got {type(result).__name__}")
    return result


async def structured_call(schema: type[SchemaT], system: str, user: str, fast: bool = False) -> SchemaT | None:
    """Ask the LLM to fill `schema`: retry once, then the fallback model. Returns None (and logs why)
    instead of raising. `fast=True` uses the low thinking level (see get_llm)."""
    for attempt, model in enumerate(attempt_models(), start=1):
        try:
            return await structured_once(model, schema, system, user, fast)
        except LLMUnavailable as exc:  # no API key: retrying cannot help
            logger.warning("llm_unavailable schema=%s reason=%s", schema.__name__, exc)
            return None
        except Exception as exc:  # noqa: BLE001 - provider/network/parse errors: try the next model, never crash
            logger.warning("llm_failed schema=%s attempt=%d model=%s error=%s",
                           schema.__name__, attempt, model, type(exc).__name__)
    return None


async def tool_call(system: str, messages: Sequence[BaseMessage], tools: Sequence[BaseTool]) -> AIMessage | None:
    """One tool-calling turn: the model (with `bind_tools`) answers the conversation, possibly with
    tool calls for ToolNode to run. Returns None (and logs why) instead of raising."""
    try:
        model = get_llm().bind_tools(list(tools))
        result = await model.ainvoke([SystemMessage(content=system), *messages])
    except LLMUnavailable as exc:
        logger.warning("llm_unavailable tool_call reason=%s", exc)
        return None
    except Exception as exc:  # noqa: BLE001 - provider/network errors: the caller falls back to code
        logger.warning("llm_failed tool_call error=%s", type(exc).__name__)
        return None
    if not isinstance(result, AIMessage):
        logger.warning("llm_bad_output tool_call got=%s", type(result).__name__)
        return None
    return result
