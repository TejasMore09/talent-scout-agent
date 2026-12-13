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
- title_variants: 2-4 BASE job titles employers actually post for this role, most common first.
  Never put seniority (junior, senior, fresher, graduate, entry level) or work mode (remote, hybrid,
  onsite) in a title: "fresher remote software engineer" searches "Software Engineer".
- seniority / work_mode: record them here instead, if the user asked for them.
- location: the place to search, as a user would type it into a job site (city or region).
- country_code: a two-letter lowercase code from this list only: {countries}.
- max_days_old: 30 unless the user asked otherwise.
- target_postings: 100 unless the user asked otherwise.
Use the clarifying answers when they narrow the role or the location."""

FETCH_AGENT_SYSTEM = """You collect job postings by calling the search_jobs tool.
Round 1: call search_jobs once for EVERY title you are given, with pages=1, all in the same reply.
Round 2: if the total fetched is below the target, call search_jobs again with more pages
(up to the page cap) for the titles with the most postings available. Skip titles with few available.
Stop calling tools once the target is reached, or nothing more is available, and reply "done"."""

BROADEN_TITLES_SYSTEM = """A job search returned too few postings. Suggest 1-3 other job titles
employers post for the same work, so a search finds more of the same kind of job.
Do not repeat titles already tried. No seniority or work-mode words. Stay in the same occupation."""

WIDER_LOCATION_SYSTEM = """A job search in one place returned too few postings.
Give the state, region or metro area that contains the location, as typed into a job site
(e.g. "Shimla" -> "Himachal Pradesh", "Austin" -> "Texas").
If the location is already a state, region or whole country, return an empty string."""


def fetch_brief(titles: list[str], target: int, page_cap: int) -> str:
    """The first user message of a fetch attempt."""
    listed = "\n".join(f"- {t}" for t in titles)
    return (
        f"Titles to search:\n{listed}\n\n"
        f"Target: about {target} postings in total. Page cap per call: {page_cap} (50 postings per page)."
    )


def describe_request(request_json: str, qa_lines: list[str]) -> str:
    """The user message shared by the clarity and plan prompts."""
    answers = "\n".join(qa_lines) if qa_lines else "(none)"
    return f"Hiring request:\n{request_json}\n\nClarifying questions and answers:\n{answers}"
