"""The single place the app talks to the LLM for structured output.

Every node calls `structured_call`. That gives us one seam for tests (replace it
with a fake) and one place to add retry/fallback-model logic (Phase 4).
"""

import logging
from typing import TypeVar

from langchain_core.messages import HumanMessage, SystemMessage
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
