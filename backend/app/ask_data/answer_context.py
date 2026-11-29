"""Context an analyst would put next to a number before explaining it, the way Genie answers.

* The data coverage: the first and last date the dataset holds. A question about a period outside it ("December
  2025" when the data starts in January 2026) is told so instead of answered with an empty result or a zero.
* The overall value: a breakdown ("late rate per region") is answered next to the same metric over the same filters
  and period without the breakdown, so the answer can say "about twice the overall 11.26%" instead of only listing rows.

Both come from governed queries built here (never from SQL the model writes) and both are optional: any failure
leaves the answer as it was.
"""
from __future__ import annotations

import inspect
import logging
import re
import time
from datetime import date
from typing import Any

logger = logging.getLogger(__name__)

CACHE_TTL_SECONDS = 600
RECENT_TTL_SECONDS = 30
_COVERAGE: dict[str, tuple[float, dict[str, str] | None]] = {}

_MONTHS_EN = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")
_MONTHS_ID = ("Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember")


def _time_expression(dataset: str, registry: Any) -> str | None:
    from app.ask_data.intent_satisfaction import _time_dimension_keys

    keys = _time_dimension_keys(dataset, registry)
    if not keys:
        return None
    field = (registry.dataset_fields.get(dataset) or {}).get(keys[0])
    if not field:
        return None
    expr = registry.ansi_expression(field).replace(f"{dataset}.", "d.")
    if not re.match(r"^d\.", expr.strip(), flags=re.I):
        expr = f"d.{expr}"
    return expr


def _as_date(value: Any) -> date | None:
    if value is None:
        return None
    text = str(value).strip()[:10]
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


async def data_coverage(
    *, executor: Any, state: dict[str, Any], dataset: str, source: str, registry: Any, question: str = ""
) -> dict[str, str] | None:
    """{"first": "2026-01-01", "last": "2026-08-31"} for the dataset's date column, cached per source; None without one.

    A question about time ("today", "latest", a month) is the one the range is told for, and data that keeps arriving (a stream) moves
    its end: for such a question a range older than RECENT_TTL_SECONDS, or one that puts the named period after its end, is read again."""
    cached = _COVERAGE.get(source)
    if cached:
        age = time.monotonic() - cached[0]
        stale = bool(question) and (age >= RECENT_TTL_SECONDS and asks_about_time(question) or period_outside_coverage(question, cached[1]) is not None)
        if age < CACHE_TTL_SECONDS and not stale:
            return cached[1]
    expr = _time_expression(dataset, registry)
    if not expr:
        return None
    sql = f"SELECT MIN({expr}) AS first_date, MAX({expr}) AS last_date FROM {source} d"
    coverage: dict[str, str] | None = None
    try:
        result = executor.execute(sql, {**state, "context_query": True})
        if inspect.isawaitable(result):
            result = await result
        rows = result.get("rows") or []
        first, last = (_as_date(rows[0].get("first_date")), _as_date(rows[0].get("last_date"))) if rows else (None, None)
        if first and last:
            coverage = {"first": first.isoformat(), "last": last.isoformat()}
    except Exception:  # noqa: BLE001 - coverage is a nicety; the answer never depends on it
        logger.warning("data_coverage_failed source=%s", source)
        return None
    _COVERAGE[source] = (time.monotonic(), coverage)
    return coverage


def known_coverage() -> dict[str, str] | None:
    """The widest coverage seen so far in this process (for the agent planner, which has no data source of its own)."""
    spans = [value for stamp, value in _COVERAGE.values() if value and time.monotonic() - stamp < CACHE_TTL_SECONDS]
    if not spans:
        return None
    return {"first": min(s["first"] for s in spans), "last": max(s["last"] for s in spans)}


def coverage_label(coverage: dict[str, str] | None, language: str = "en") -> str | None:
    if not coverage:
        return None
    first, last = _as_date(coverage.get("first")), _as_date(coverage.get("last"))
    if not first or not last:
        return None
    months = _MONTHS_ID if language == "id" else _MONTHS_EN
    joiner = "sampai" if language == "id" else "to"
    return f"{first.day} {months[first.month - 1]} {first.year} {joiner} {last.day} {months[last.month - 1]} {last.year}"


def period_outside_coverage(question: str, coverage: dict[str, str] | None, today: date | None = None) -> str | None:
    """The label of a period the question names that lies wholly outside the data, else None."""
    if not coverage:
        return None
    first, last = _as_date(coverage.get("first")), _as_date(coverage.get("last"))
    if not first or not last:
        return None
    from app.ask_data.comparisons import find_periods
    from app.ask_data.intent_satisfaction import parse_yearless_period

    periods = [period for _, _, period in find_periods(question or "", today)]
    assumed = parse_yearless_period(question or "")
    if assumed is not None:
        periods.append(assumed)
    for period in periods:
        # PeriodRange.end is exclusive.
        if period.end <= first or period.start > last:
            return period.label
    return None


_RECENT = re.compile(
    r"\b(today|this (?:week|month|year|quarter)|latest|recent(?:ly)?|last (?:week|month)|so far|hari ini|minggu ini|bulan ini|tahun ini|kuartal ini"
    r"|terakhir|terbaru|terkini|sekarang|saat ini|minggu lalu|bulan lalu|kemarin)\b",
    re.I,
)


def asks_about_time(question: str) -> bool:
    """A question that names a period or "this week", "latest": only then is the data range worth telling."""
    from app.ask_data.comparisons import find_periods
    from app.ask_data.intent_satisfaction import parse_yearless_period

    text = question or ""
    return bool(_RECENT.search(text) or find_periods(text) or parse_yearless_period(text))


def no_data_message(question: str, coverage: dict[str, str] | None, language: str) -> str | None:
    label = coverage_label(coverage, language)
    if not label:
        return None
    outside = period_outside_coverage(question, coverage)
    if language == "id":
        head = f"Periode {outside} berada di luar data yang tersedia." if outside else "Tidak ada data yang cocok untuk pertanyaan dan filter tersebut."
        return f"{head} Data yang tersedia mencakup {label}."
    head = f"{outside} is outside the data that is available." if outside else "No data matches this question and these filters."
    return f"{head} The data covers {label}."


def outside_caveat(question: str, coverage: dict[str, str] | None, language: str) -> str | None:
    outside = period_outside_coverage(question, coverage)
    label = coverage_label(coverage, language)
    if not outside or not label:
        return None
    if language == "id":
        return f"Periode {outside} berada di luar data yang tersedia ({label}), jadi angka ini belum tentu mencerminkan periode itu."
    return f"{outside} is outside the available data ({label}), so this figure may not describe that period."


async def overall_value(*, executor: Any, state: dict[str, Any], sql: str) -> float | None:
    """The single value of an already validated governed query without a breakdown."""
    try:
        result = executor.execute(sql, {**state, "context_query": True})
        if inspect.isawaitable(result):
            result = await result
        rows = result.get("rows") or []
        if len(rows) != 1:
            return None
        value = rows[0].get("metric_value")
        return None if value is None or isinstance(value, bool) else float(value)
    except Exception:  # noqa: BLE001 - the overall value is context, never the answer
        logger.warning("overall_value_failed")
        return None


def set_aside_unnamed(result: dict[str, Any], intent: dict[str, Any], names: dict[str, str]) -> tuple[dict[str, Any], str | None]:
    """A ranking without the rows that have no value in the dimension it ranks (a claim with no bank account is not an
    account), and a note that still states their figure. A trend, and a result with nothing else to show, are left alone."""
    keys = [str(k) for k in intent.get("breakdown") or []]
    rows = list(result.get("rows") or [])
    if not keys or intent.get("time_key"):
        return result, None
    unnamed = [row for row in rows if any(key in row and row[key] is None for key in keys)]
    if not unnamed or len(unnamed) == len(rows):
        return result, None
    kept = [row for row in rows if row not in unnamed]
    indonesian = intent.get("language") == "id"
    label = " / ".join(names.get(key) or key.replace("_", " ") for key in keys)
    figures = [row.get("metric_value") for row in unnamed if isinstance(row.get("metric_value"), (int, float))]
    shown = ""
    if len(unnamed) == 1 and figures:
        value = float(figures[0])
        text = f"{value:,.0f}" if value.is_integer() else f"{value:,.2f}"
        if indonesian:
            text = text.translate(str.maketrans(",.", ".,"))
        shown = f" (nilainya {text})" if indonesian else f" (its figure is {text})"
    note = (
        f"Baris tanpa {label}{shown} tidak ikut diperingkat."
        if indonesian
        else f"Rows without {label}{shown} are left out of the ranking."
    )
    return {**result, "rows": kept, "row_count": len(kept)}, note
