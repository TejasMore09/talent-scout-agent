"""All runtime settings, read from environment variables or the .env file.

Nothing else in the project reads os.environ directly: import `get_settings()`.
API keys are optional at load time so the graph and tests run without a .env;
the nodes that need a key check for it and record a clear error in run notes.
"""

from functools import lru_cache

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # LLM (Gemini via langchain-google-genai). Model names come from .env, never hardcoded in nodes.
    google_api_key: SecretStr | None = None
    llm_model: str = "gemini-flash-latest"
    llm_fallback_model: str | None = None

    # Adzuna jobs API
    adzuna_app_id: str | None = None
    adzuna_app_key: SecretStr | None = None
    adzuna_default_country: str = "in"

    # Agent behaviour
    min_postings: int = 20          # below this, the graph broadens the search
    max_fetch_retries: int = 2      # broaden at most twice (assessment rule)
    max_pages_per_fetch: int = 6    # Adzuna pages per fetch attempt (50 postings each)
    batch_size: int = 50            # postings per LLM skill-analysis batch

    log_level: str = "INFO"


@lru_cache
def get_settings() -> Settings:
    """Load settings once and reuse them for the rest of the process."""
    return Settings()
