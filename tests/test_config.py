import pytest

from scout.config import Settings


def test_settings_load_defaults_without_env_file(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("GOOGLE_API_KEY", "ADZUNA_APP_ID", "ADZUNA_APP_KEY", "MIN_POSTINGS"):
        monkeypatch.delenv(name, raising=False)

    settings = Settings(_env_file=None)

    assert settings.google_api_key is None
    assert settings.max_fetch_retries == 2
    assert settings.min_postings == 20


def test_empty_values_fall_back_to_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "")
    monkeypatch.setenv("LLM_FALLBACK_MODEL", "")
    monkeypatch.setenv("MAX_LLM_CONCURRENCY", "")

    settings = Settings(_env_file=None)

    assert settings.database_url is None
    assert settings.llm_fallback_model is None
    assert settings.max_llm_concurrency == 4
    assert settings.web_origin == "http://localhost:3000"
    assert "in" in settings.adzuna_countries


def test_settings_read_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MIN_POSTINGS", "5")
    monkeypatch.setenv("GOOGLE_API_KEY", "dummy-key")

    settings = Settings(_env_file=None)

    assert settings.min_postings == 5
    # Secrets are wrapped so they never appear in logs or reprs.
    assert "dummy-key" not in repr(settings)
