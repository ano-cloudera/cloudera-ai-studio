"""The application's own log lines in the server log. Uvicorn sets up only its own loggers, so without this everything the app
logs at INFO (how a question was read, rewritten and routed) is dropped, and a wrong answer cannot be traced afterwards."""
from __future__ import annotations

import logging
import os
import sys

_HANDLER_NAME = "app-console"


def show_application_logs(level: str | None = None) -> None:
    """Print the `app` loggers from APP_LOG_LEVEL (INFO when unset or unknown). Safe to call more than once."""
    wanted = (level or os.getenv("APP_LOG_LEVEL") or "INFO").strip().upper()
    logger = logging.getLogger("app")
    logger.setLevel(wanted if wanted in ("DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL") else "INFO")
    if not logging.getLogger().handlers and not any(h.get_name() == _HANDLER_NAME for h in logger.handlers):
        handler = logging.StreamHandler(sys.stderr)
        handler.set_name(_HANDLER_NAME)
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
        logger.addHandler(handler)
