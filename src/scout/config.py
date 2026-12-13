"""All runtime settings, read from environment variables or the .env file.

Nothing else in the project reads os.environ directly: import `get_settings()`.
API keys are optional at load time so the graph and tests run without a .env;
the nodes that need a key check for it and record a clear error in run notes.
"""

from functools import lru_cache

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


ADZUNA_COUNTRIES = [
    "at", "au", "be", "br", "ca", "ch", "de", "es", "fr", "gb",
    "in", "it", "mx", "nl", "nz", "pl", "sg", "us", "za",
]

# Display names for run notes ("India-wide postings"); one per Adzuna country.
COUNTRY_NAMES: dict[str, str] = {
    "at": "Austria", "au": "Australia", "be": "Belgium", "br": "Brazil", "ca": "Canada",
    "ch": "Switzerland", "de": "Germany", "es": "Spain", "fr": "France", "gb": "UK",
    "in": "India", "it": "Italy", "mx": "Mexico", "nl": "Netherlands", "nz": "New Zealand",
    "pl": "Poland", "sg": "Singapore", "us": "US", "za": "South Africa",
}


class Settings(BaseSettings):
    # env_ignore_empty: a key written as `KEY=` in .env falls back to its default (e.g. None).
    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore", env_ignore_empty=True
    )

    # LLM (Gemini via langchain-google-genai). Model names come from .env, never hardcoded in nodes.
    google_api_key: SecretStr | None = None
    llm_model: str = "gemini-flash-latest"
    llm_fallback_model: str | None = None
    max_llm_concurrency: int = 4    # cap on parallel LLM calls (Send batches)

    # Adzuna jobs API
    adzuna_app_id: str | None = None
    adzuna_app_key: SecretStr | None = None
    adzuna_default_country: str = "in"
    adzuna_countries: list[str] = ADZUNA_COUNTRIES  # countries Adzuna serves; others are rejected
    adzuna_cache_ttl_seconds: int = 3600            # reuse identical Adzuna responses for 1 hour

    # Persistence and API
    database_url: SecretStr | None = None           # Neon Postgres; needed from Phase 6 (API)
    web_origin: str = "http://localhost:3000"       # the only origin CORS allows

    # Agent behaviour
    min_postings: int = 20          # below this, the graph broadens the search
    max_fetch_retries: int = 2      # broaden at most twice (assessment rule)
    max_pages_per_fetch: int = 6    # Adzuna pages per fetch attempt (50 postings each)
    max_tool_rounds: int = 3        # tool-calling rounds the fetch agent gets per attempt
    batch_size: int = 50            # postings per LLM skill-analysis batch

    log_level: str = "INFO"


@lru_cache
def get_settings() -> Settings:
    """Load settings once and reuse them for the rest of the process."""
    return Settings()
