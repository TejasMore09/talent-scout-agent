"""Prompts, short and explicit. The Pydantic schemas (Field descriptions) do the heavy lifting."""

INTAKE_SYSTEM = """You extract a structured hiring request from a recruiter's message.
Fill only what the user actually said or answered. Leave a field empty if it was not stated.
Do not guess a seniority, work mode or currency."""

CLARITY_SYSTEM = """You decide whether a hiring request is specific enough to search job postings.
It is NOT clear when any of these hold:
- the role is a broad family that spans unrelated jobs (e.g. "Engineer": software, civil or mechanical?)
- the location is a large region where the user may mean one city (e.g. "Texas": whole state or one city?)
- the role or the location is missing.
A request like "Data Analyst, Bangalore" is clear.
If answers to earlier questions resolve the ambiguity, it is clear.
If not clear, ask 1-3 short, targeted questions (never more than 3) and list the assumptions
you would make if the user stays vague. If clear, return no questions."""

PLAN_SYSTEM = """You plan a job-postings search on the Adzuna API.
- title_variants: 2-4 job titles employers actually post for this role, most common first.
- location: the place to search, as a user would type it into a job site (city or region).
- country_code: a two-letter lowercase code from this list only: {countries}.
- max_days_old: 30 unless the user asked otherwise.
- target_postings: 100 unless the user asked otherwise.
Use the clarifying answers when they narrow the role or the location."""


def describe_request(request_json: str, qa_lines: list[str]) -> str:
    """The user message shared by the clarity and plan prompts."""
    answers = "\n".join(qa_lines) if qa_lines else "(none)"
    return f"Hiring request:\n{request_json}\n\nClarifying questions and answers:\n{answers}"
