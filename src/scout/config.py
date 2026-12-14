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

# Adzuna reports pay in the country's own currency; we report it there too.
COUNTRY_CURRENCY: dict[str, str] = {
    "at": "EUR", "au": "AUD", "be": "EUR", "br": "BRL", "ca": "CAD", "ch": "CHF", "de": "EUR",
    "es": "EUR", "fr": "EUR", "gb": "GBP", "in": "INR", "it": "EUR", "mx": "MXN", "nl": "EUR",
    "nz": "NZD", "pl": "PLN", "sg": "SGD", "us": "USD", "za": "ZAR",
}

# Rough lowest plausible full-time ANNUAL salary, in local currency. Used to guess a salary's
# period from its size when the text doesn't say: below floor/100 -> hourly, below floor/12 ->
# daily, below floor -> monthly, otherwise annual. After annualising, values outside
# [floor/2, floor*100] are treated as implausible and excluded.
ANNUAL_PAY_FLOOR: dict[str, float] = {
    "at": 18_000, "au": 40_000, "be": 18_000, "br": 18_000, "ca": 30_000, "ch": 40_000, "de": 15_000,
    "es": 12_000, "fr": 15_000, "gb": 15_000, "in": 150_000, "it": 12_000, "mx": 80_000, "nl": 18_000,
    "nz": 40_000, "pl": 40_000, "sg": 18_000, "us": 20_000, "za": 40_000,
}

# Dated FX table, used ONLY when the user asks for pay in another currency.
# ECB euro reference rates (units of currency per 1 EUR), published 11 Dec 2026.
FX_RATES_DATE = "2026-12-11"
FX_RATES_SOURCE = "ECB euro foreign exchange reference rates"
FX_PER_EUR: dict[str, float] = {
    "EUR": 1.0, "USD": 1.0820, "GBP": 0.83505, "CHF": 0.9297, "PLN": 4.4675, "AUD": 1.6561,
    "BRL": 6.2078, "CAD": 1.5524, "INR": 100.0040, "MXN": 21.5423, "NZD": 2.0065, "SGD": 1.4024,
    "ZAR": 18.9058,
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
    fetch_agent_timeout_seconds: float = 10.0  # the fetch model's turn; on timeout code searches the planned titles
    # Thinking level for the high-volume calls (batch analysis, brief, sentence fixes). "low" cuts the
    # brief's thinking tokens; gemini-3.8-flash rejects "minimal". "none" = the model's default.
    llm_fast_thinking_level: str = "low"

    # Adzuna jobs API
    adzuna_app_id: str | None = None
    adzuna_app_key: SecretStr | None = None
    adzuna_default_country: str = "in"
    adzuna_countries: list[str] = ADZUNA_COUNTRIES  # countries Adzuna serves; others are rejected
    adzuna_cache_ttl_seconds: int = 3600            # reuse identical Adzuna responses for 1 hour
    # Optional on-disk copy of Adzuna pages (same query, same day), so eval reruns cost nothing.
    # Unset or "none" = off. Never holds the API key: keys are hashes of the query only.
    adzuna_cache_dir: str | None = None

    # Persistence and API
    database_url: SecretStr | None = None           # Neon Postgres; unset = in-memory (tests, local runs)
    web_origin: str = "http://localhost:3000"       # the only origin CORS allows
    rate_limit_runs: int = 10                       # new runs allowed per client ...
    rate_limit_window_seconds: int = 600            # ... per this window (10 minutes)
    trusted_proxy_hops: int = 1                     # proxies in front of the API that append X-Forwarded-For
    max_body_bytes: int = 16_384                    # larger request bodies get 413
    sse_ping_seconds: float = 15.0                  # SSE heartbeat comment interval

    # Agent behaviour
    min_postings: int = 20          # below this, the graph broadens the search
    max_fetch_retries: int = 2      # broaden at most twice (assessment rule)
    max_pages_per_fetch: int = 6    # Adzuna pages per fetch attempt (50 postings each)
    max_tool_rounds: int = 3        # tool-calling rounds the fetch agent gets per attempt
    batch_size: int = 25            # max postings per LLM analysis batch (balanced; batches run in parallel)

    log_level: str = "INFO"


@lru_cache
def get_settings() -> Settings:
    """Load settings once and reuse them for the rest of the process."""
    return Settings()
