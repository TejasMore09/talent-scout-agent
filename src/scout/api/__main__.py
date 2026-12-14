"""Local entry point: `uv run python -m scout.api` (PORT and HOST from the environment).

psycopg's async driver cannot use Windows' default Proactor event loop, so on Windows uvicorn is told
to build a SelectorEventLoop. Linux (Render) uses uvicorn's default."""

import os
import sys

import uvicorn


def main() -> None:
    loop = "asyncio:SelectorEventLoop" if sys.platform == "win32" else "auto"
    uvicorn.run("scout.api.main:app", host=os.environ.get("HOST", "127.0.0.1"),
                port=int(os.environ.get("PORT", "8000")), loop=loop, access_log=False)


if __name__ == "__main__":
    main()
