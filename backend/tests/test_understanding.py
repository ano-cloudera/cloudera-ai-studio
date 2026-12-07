"""The language-model understanding: what the model reads is checked against the catalog, corrected once, and compiled from
the governed formula. The model is a fake that returns the readings a model would; the catalog is the fuel sample's own spec."""
from __future__ import annotations

import asyncio
import json

import pytest

from app.ask_data import understanding as u
from tests.test_fuel_resolution import ctx as fuel_ctx  # noqa: F401 - the fixture builds the model from the sample spec

VALUES = {
    ("penyaluran", "regional"): ["Jatimbalinus", "Jawa Bagian Barat", "Kalimantan", "Papua Maluku", "Sulawesi"],
    ("penyaluran", "fuel_terminal"): ["Kertapati", "Panjang", "Plumpang"],
    ("penyaluran", "tipe_pelanggan"): ["SPBU_COCO", "SPBU_CODO", "SPBU_DODO"],
    ("penyaluran", "produk"): ["Biosolar", "Pertalite", "Pertamax"],
    ("kuota_subsidi", "kuota_regional"): ["Kalimantan", "Papua Maluku", "Sulawesi"],
    ("kuota_subsidi", "kuota_produk"): ["Biosolar", "Pertalite"],
}


@pytest.fixture()
def ctx(fuel_ctx):  # noqa: F811
    return fuel_ctx


class Model:
    """Returns the given readings in turn and keeps what it was sent."""

    def __init__(self, *readings: dict) -> None:
        self.readings = list(readings)
        self.sent: list[list[dict]] = []

    async def generate_structured(self, messages, schema, **_):
        self.sent.append(list(messages))
        return schema.model_validate(self.readings.pop(0))


def _understand(ctx, model, question="q", **kwargs):
    return asyncio.run(u.understand(model, question=question, ctx=ctx, values=VALUES, **kwargs))


def test_the_model_sees_the_catalog_with_real_values_and_no_time_column_as_a_breakdown(ctx) -> None:
    catalog = u.build_catalog(ctx, VALUES)
    late = next(m for m in catalog["metrics"] if m["name"] == "tingkat_keterlambatan")
    assert "tanggal_transaksi" not in late["breakdowns"] and late["can_split_by_month"]
    terminal = next(d for d in catalog["dimensions"]["penyaluran"] if d["key"] == "fuel_terminal")
    assert terminal["name"] == "Terminal (TBBM)" and "Kertapati" in terminal["values"] and "tbbm" in terminal["synonyms"]


def test_a_valid_reading_becomes_the_resolution_without_a_second_call(ctx) -> None:
    model = Model({
        "metric": "total_volume", "breakdown": [], "by_month": True,
        "filters": [{"dimension": "fuel_terminal", "values": ["kertapati"]}],
        "period_words": "Juli sampai September 2025", "period_start": "2025-07-01", "period_end": "2025-10-01", "language": "id",
    })
    resolution = _understand(ctx, model, "Volume Kertapati per bulan Juli sampai September 2025")
    assert len(model.sent) == 1
    assert resolution["status"] == "resolved" and resolution["metric"] == "total_volume"
    assert resolution["dimensions"] == ["tanggal_transaksi"]
    assert resolution["intent"]["filters"] == [{"dimension": "fuel_terminal", "values": ["Kertapati"]}]  # spelt as the data has it
    payload = json.loads(model.sent[0][1]["content"])
    assert payload["question"].startswith("Volume Kertapati") and payload["catalog"]["metrics"]


def test_an_invalid_reading_is_sent_back_once_with_what_was_wrong(ctx) -> None:
    wrong = {"metric": "pencapaian_kuota", "breakdown": ["fuel_terminal"], "language": "id"}
    fixed = {"metric": "pencapaian_kuota", "breakdown": ["kuota_regional"], "language": "id"}
    model = Model(wrong, fixed)
    resolution = _understand(ctx, model, "Pencapaian kuota per regional")
    assert len(model.sent) == 2
    assert "fuel_terminal" in model.sent[1][-1]["content"] and "kuota_regional" in model.sent[1][-1]["content"]
    assert resolution["dimensions"] == ["kuota_regional"]


def test_what_is_still_wrong_after_the_correction_is_left_out_and_said(ctx) -> None:
    reading = {
        "metric": "tingkat_keterlambatan", "breakdown": ["regional", "kuota_produk"],
        "filters": [{"dimension": "regional", "values": ["Papua Maluku", "Atlantis"]}], "language": "id",
    }
    resolution = _understand(ctx, Model(reading, reading))
    intent = resolution["intent"]
    assert resolution["dimensions"] == ["regional"]
    assert intent["filters"] == [{"dimension": "regional", "values": ["Papua Maluku"]}]
    assert any("kuota_produk" in n for n in intent["notes"]) and any("Atlantis" in n for n in intent["notes"])


def test_an_agent_step_keeps_the_metric_it_was_given(ctx) -> None:
    model = Model({"metric": "total_volume", "language": "id"}, {"metric": "total_volume", "language": "id"})
    resolution = _understand(ctx, model, pinned_metric="tingkat_keterlambatan")
    assert resolution["metric"] == "tingkat_keterlambatan"
    assert json.loads(model.sent[0][1]["content"])["metric_to_use"] == "tingkat_keterlambatan"


def test_no_fitting_metric_is_a_question_back_in_the_users_language(ctx) -> None:
    resolution = _understand(ctx, Model({"metric": "", "clarification": "Maksudnya volume atau nilai?", "language": "id"}))
    assert resolution["status"] == "needs_clarification" and resolution["question"] == "Maksudnya volume atau nilai?"


def test_a_bad_period_is_dropped_rather_than_guessed(ctx) -> None:
    reading = {"metric": "total_volume", "period_start": "2026-10-01", "period_end": None, "language": "en"}
    resolution = _understand(ctx, Model(reading, reading))
    assert resolution["intent"]["period_start"] is None and resolution["intent"]["period_end"] is None


def test_the_sql_is_compiled_from_the_governed_formula_and_the_intent(ctx) -> None:
    intent = {
        "breakdown": ["fuel_terminal"], "time_key": "tanggal_transaksi", "sort": "desc", "limit": None,
        "filters": [{"dimension": "regional", "values": ["Sumbagsel"]}], "period_start": "2025-07-01", "period_end": "2025-10-01",
    }
    sql = ctx.compile_intent("total_volume", intent, from_source='"iceberg"."default"."fuel_deliveries"')
    assert "SUM(volume_kl) AS metric_value" in sql
    assert "DATE_TRUNC('month'" in sql and "d.fuel_terminal AS fuel_terminal" in sql
    assert "d.regional = 'Sumbagsel'" in sql and "DATE '2025-07-01'" in sql and "DATE '2025-10-01'" in sql
    assert "ORDER BY DATE_TRUNC" in sql
    overall = ctx.compile_intent("total_volume", intent, from_source='"iceberg"."default"."fuel_deliveries"', overall=True)
    assert "GROUP BY" not in overall and "d.regional = 'Sumbagsel'" in overall and "DATE '2025-07-01'" in overall


def test_a_top_n_question_is_limited_and_a_lowest_one_sorted_up(ctx) -> None:
    sql = ctx.compile_intent("tingkat_keterlambatan", {"breakdown": ["regional"], "sort": "asc", "limit": 3})
    assert "metric_value ASC" in sql and sql.rstrip().endswith("LIMIT 3")


def test_the_compiled_sql_passes_the_governed_sql_check(ctx) -> None:
    from app.ask_data.validation import validate_ask_data_sql

    intent = {"breakdown": ["kuota_regional"], "time_key": None, "filters": [{"dimension": "kuota_produk", "values": ["Biosolar"]}], "period_start": "2026-10-01", "period_end": "2026-11-01"}
    source = '"iceberg"."default"."v_fuel_quota_attainment"'
    sql = ctx.compile_intent("pencapaian_kuota", intent, from_source=source)
    state = {
        "datasource_context": {
            "legacy_fallback": False, "connector_id": "00000000-0000-0000-0000-000000000001", "connector_type": "trino", "connector_name": "t",
            "dialect": "trino", "semantic_version_id": "00000000-0000-0000-0000-000000000002", "semantic_entity_keys": ["kuota_subsidi"],
            "qualified_sources": {"kuota_subsidi": source}, "allowed_physical_tables": ["iceberg.default.v_fuel_quota_attainment"],
        },
        "semantic_resolution": {"status": "resolved", "metric": "pencapaian_kuota", "dimensions": ["kuota_regional"]},
    }
    checked = validate_ask_data_sql(sql, ctx, state=state)
    assert checked.valid, checked.error


def test_a_breakdown_by_the_dimension_filtered_to_one_value_is_sent_back(ctx) -> None:
    one_row = {"metric": "tingkat_keterlambatan", "breakdown": ["regional"], "filters": [{"dimension": "regional", "values": ["Papua Maluku"]}], "language": "id"}
    fixed = {"metric": "tingkat_keterlambatan", "breakdown": ["fuel_terminal"], "filters": [{"dimension": "regional", "values": ["Papua Maluku"]}], "language": "id"}
    model = Model(one_row, fixed)
    resolution = _understand(ctx, model, "Keterlambatan di Papua Maluku per terminal")
    assert len(model.sent) == 2 and "single row" in model.sent[1][-1]["content"]
    assert resolution["dimensions"] == ["fuel_terminal"]


def test_comparing_some_values_of_the_breakdown_dimension_is_allowed(ctx) -> None:
    two = {"metric": "tingkat_keterlambatan", "breakdown": ["regional"], "filters": [{"dimension": "regional", "values": ["Papua Maluku", "Kalimantan"]}], "language": "id"}
    model = Model(two)
    resolution = _understand(ctx, model, "Bandingkan keterlambatan Papua Maluku dan Kalimantan")
    assert len(model.sent) == 1 and resolution["dimensions"] == ["regional"]


def test_top_n_by_month_keeps_n_groups_and_every_month(ctx) -> None:
    intent = {"breakdown": ["provinsi"], "time_key": "tanggal_transaksi", "limit": 3, "sort": "desc"}
    sql = ctx.compile_intent("total_volume", intent, from_source='"iceberg"."default"."fuel_deliveries"')
    assert "SELECT" in sql and not sql.rstrip().endswith("LIMIT 3")  # the series itself is not cut; the workflow picks the 3 first
    alone = ctx.compile_intent("total_volume", {"time_key": "tanggal_transaksi", "limit": 3})
    assert not alone.rstrip().endswith("LIMIT 3")


def test_the_top_n_by_month_sql_passes_the_governed_sql_check(ctx) -> None:
    from app.ask_data.validation import validate_ask_data_sql

    source = '"iceberg"."default"."fuel_deliveries"'
    top = ctx.compile_intent("total_volume", {"breakdown": ["provinsi"], "time_key": None, "limit": 3}, from_source=source)
    series = ctx.compile_intent("total_volume", {"breakdown": ["provinsi"], "time_key": "tanggal_transaksi", "filters": [{"dimension": "provinsi", "values": ["Jawa Tengah", "Jawa Timur"]}]}, from_source=source)
    state = {
        "datasource_context": {
            "legacy_fallback": False, "connector_id": "00000000-0000-0000-0000-000000000001", "connector_type": "trino", "connector_name": "t",
            "dialect": "trino", "semantic_version_id": "00000000-0000-0000-0000-000000000002", "semantic_entity_keys": ["penyaluran"],
            "qualified_sources": {"penyaluran": source}, "allowed_physical_tables": ["iceberg.default.fuel_deliveries"],
        },
        "semantic_resolution": {"status": "resolved", "metric": "total_volume", "dimensions": ["tanggal_transaksi", "provinsi"]},
    }
    for sql in (top, series):  # the two queries the workflow runs for "top 3 by month"
        checked = validate_ask_data_sql(sql, ctx, state=state)
        assert checked.valid, checked.error


def test_a_filter_named_only_in_the_earlier_conversation_is_not_carried_into_a_question_about_everything(ctx) -> None:
    earlier = [{"question": "Tingkat keterlambatan per provinsi di Sulawesi", "answer": "Sulawesi Barat paling tinggi"}]
    carried = {"metric": "tingkat_keterlambatan", "breakdown": ["fuel_terminal"], "filters": [{"dimension": "regional", "values": ["Sulawesi"]}], "language": "id"}
    model = Model(carried)
    resolution = _understand(ctx, model, "Rute terminal ke provinsi mana yang paling sering terlambat?", conversation=earlier)
    assert resolution["intent"]["filters"] == []
    assert any("Sulawesi" in note for note in resolution["intent"]["notes"])


def test_a_filter_the_question_names_is_kept_even_when_the_conversation_names_it_too(ctx) -> None:
    earlier = [{"question": "Tingkat keterlambatan per regional", "answer": "Papua Maluku 34,54%, Kalimantan 29,66%, Jatimbalinus 11,4%"}]
    for question, value in (("Kenapa keterlambatan di Papua tinggi?", "Papua Maluku"), ("Berapa keterlambatan di Jatim?", "Jatimbalinus")):
        model = Model({"metric": "tingkat_keterlambatan", "breakdown": [], "filters": [{"dimension": "regional", "values": [value]}], "language": "id"})
        resolution = _understand(ctx, model, question, conversation=earlier)
        assert resolution["intent"]["filters"] == [{"dimension": "regional", "values": [value]}], question


def test_without_a_conversation_the_filters_are_untouched(ctx) -> None:
    model = Model({"metric": "tingkat_keterlambatan", "breakdown": [], "filters": [{"dimension": "regional", "values": ["Sulawesi"]}], "language": "id"})
    assert _understand(ctx, model, "Keterlambatan di wilayah timur")["intent"]["filters"] == [{"dimension": "regional", "values": ["Sulawesi"]}]


def test_two_values_filtered_but_not_split_are_asked_about_once_and_the_corrected_reading_is_used(ctx) -> None:
    summed = {"metric": "total_volume", "breakdown": ["regional"], "filters": [{"dimension": "produk", "values": ["Biosolar", "Pertalite"]}], "language": "id"}
    split = {**summed, "breakdown": ["regional", "produk"]}
    model = Model(summed, split)
    resolution = _understand(ctx, model, "Bagaimana perbandingan volume penyaluran Biosolar dan Pertalite per regional?")
    assert len(model.sent) == 2  # the first reading was questioned once
    assert "added into one" in model.sent[1][-1]["content"]
    assert resolution["intent"]["breakdown"] == ["regional", "produk"]
    assert resolution["intent"]["filters"] == [{"dimension": "produk", "values": ["Biosolar", "Pertalite"]}]


def test_the_model_may_keep_two_values_added_together_when_the_question_asks_for_them_together(ctx) -> None:
    together = {"metric": "total_volume", "breakdown": ["regional"], "filters": [{"dimension": "produk", "values": ["Biosolar", "Pertalite"]}], "language": "id"}
    model = Model(together, together)
    resolution = _understand(ctx, model, "Berapa total volume Biosolar dan Pertalite per regional?")
    assert resolution["intent"]["breakdown"] == ["regional"]  # the second reading stands; the code does not force a split


def test_one_value_or_a_value_that_is_already_a_breakdown_needs_no_second_look(ctx) -> None:
    one = Model({"metric": "total_volume", "breakdown": ["regional"], "filters": [{"dimension": "produk", "values": ["Biosolar"]}], "language": "id"})
    _understand(ctx, one, "Volume Biosolar per regional")
    assert len(one.sent) == 1
    both = Model({"metric": "total_volume", "breakdown": ["regional", "produk"], "filters": [{"dimension": "produk", "values": ["Biosolar", "Pertalite"]}], "language": "id"})
    _understand(ctx, both, "Perbandingan volume Biosolar dan Pertalite per regional")
    assert len(both.sent) == 1


def test_values_the_question_names_but_the_reading_does_not_filter_are_put_to_the_model_once(ctx) -> None:
    split_only = {"metric": "total_volume", "breakdown": ["regional", "produk"], "filters": [], "language": "id"}
    both = {**split_only, "filters": [{"dimension": "produk", "values": ["Biosolar", "Pertalite"]}]}
    model = Model(split_only, both)
    resolution = _understand(ctx, model, "Bagaimana perbandingan volume penyaluran Biosolar dan Pertalite per regional?")
    assert len(model.sent) == 2
    assert "'Biosolar', 'Pertalite'" in model.sent[1][-1]["content"]
    assert resolution["intent"]["filters"] == [{"dimension": "produk", "values": ["Biosolar", "Pertalite"]}]
    assert resolution["intent"]["breakdown"] == ["regional", "produk"]


def test_a_value_inside_a_longer_named_value_is_not_counted_and_a_single_name_outside_the_breakdown_is_left_alone(ctx) -> None:
    assert u._named_values("Volume Pertamax Turbo per regional", ["Pertamax", "Pertamax Turbo", "Pertalite"]) == ["Pertamax Turbo"]
    assert u._named_values("Volume Biosolar dan Pertalite", ["Biosolar", "Pertalite"]) == ["Biosolar", "Pertalite"]
    model = Model({"metric": "total_volume", "breakdown": ["regional"], "filters": [], "language": "id"})
    _understand(ctx, model, "Volume per regional, misalnya Biosolar")  # one name, not in the breakdown: no second look
    assert len(model.sent) == 1


def test_a_comparison_of_two_named_values_is_filtered_to_them_even_when_the_model_keeps_leaving_the_filter_out(ctx) -> None:
    split_only = {"metric": "total_volume", "breakdown": ["regional", "produk"], "filters": [], "language": "id"}
    model = Model(split_only, split_only)  # asked once, and it answers the same
    resolution = _understand(ctx, model, "Bagaimana perbandingan volume penyaluran Biosolar dan Pertalite per regional?")
    assert resolution["intent"]["filters"] == [{"dimension": "produk", "values": ["Biosolar", "Pertalite"]}]
    assert resolution["intent"]["breakdown"] == ["regional", "produk"]
    assert any("Biosolar, Pertalite" in note for note in resolution["intent"]["notes"])


def test_one_named_value_or_no_split_adds_no_filter_by_itself(ctx) -> None:
    one = Model({"metric": "total_volume", "breakdown": ["regional", "produk"], "filters": [], "language": "id"}, {"metric": "total_volume", "breakdown": ["regional", "produk"], "filters": [], "language": "id"})
    assert _understand(ctx, one, "Volume Biosolar per regional dan produk")["intent"]["filters"] == []
    unsplit = Model({"metric": "total_volume", "breakdown": ["regional"], "filters": [], "language": "id"}, {"metric": "total_volume", "breakdown": ["regional"], "filters": [], "language": "id"})
    assert _understand(ctx, unsplit, "Volume Biosolar dan Pertalite per regional")["intent"]["filters"] == []


@pytest.mark.parametrize(
    ("start", "end", "until"),
    [
        ("2026-10-01", "2026-10-31", "2026-11-01"),  # a month as its last day: the 31st is part of it
        ("2026-10-01", "2026-11-01", "2026-11-01"),  # a model that still writes the day after a whole month
        ("2026-01-01", "2026-12-31", "2027-01-01"),
        ("2026-10-01", "2026-10-30", "2026-10-31"),  # "1 to 30 October" leaves the 31st out
        ("2026-11-01", "2026-11-01", "2026-11-02"),  # one day
    ],
)
def test_the_models_period_includes_its_last_day(ctx, start, end, until) -> None:
    reading = {"metric": "total_volume", "period_words": "periode itu", "period_start": start, "period_end": end, "language": "id"}
    resolution = _understand(ctx, Model(reading, reading), "Volume pada periode itu")
    assert (resolution["intent"]["period_start"], resolution["intent"]["period_end"]) == (start, until)


def test_a_ranking_puts_the_group_without_a_name_last_so_a_top_n_never_returns_it(ctx) -> None:
    sql = ctx.compile_intent("tingkat_keterlambatan", {"breakdown": ["regional"], "limit": 1})
    assert sql.splitlines()[-2].startswith("ORDER BY CASE WHEN ") and sql.splitlines()[-2].endswith(" IS NULL THEN 1 ELSE 0 END, metric_value DESC")


def test_rows_without_a_name_are_noted_instead_of_ranked() -> None:
    from app.ask_data.answer_context import set_aside_unnamed

    result = {"columns": ["rekening", "metric_value"], "rows": [{"rekening": "A", "metric_value": 12}, {"rekening": None, "metric_value": 90193}], "row_count": 2}
    kept, note = set_aside_unnamed(result, {"breakdown": ["rekening"], "language": "id"}, {"rekening": "Rekening Penggantian"})
    assert kept["rows"] == [{"rekening": "A", "metric_value": 12}] and kept["row_count"] == 1
    assert "90.193" in note and "Rekening Penggantian" in note
    # A trend keeps every row, and so does a result whose only row has no name.
    assert set_aside_unnamed(result, {"breakdown": ["rekening"], "time_key": "bulan"}, {}) == (result, None)
    only = {**result, "rows": [{"rekening": None, "metric_value": 3}], "row_count": 1}
    assert set_aside_unnamed(only, {"breakdown": ["rekening"]}, {}) == (only, None)


def test_a_period_the_question_does_not_name_is_sent_back_and_then_left_out(ctx) -> None:
    invented = {"metric": "total_volume", "period_words": "", "period_start": "2026-11-01", "period_end": "2026-11-30", "language": "id"}
    model = Model(invented, invented, invented)
    resolution = _understand(ctx, model, "Terminal mana yang volumenya paling besar?")
    assert len(model.sent) == 3 and "period_words" in model.sent[1][-1]["content"]  # sent back twice, then left out
    assert resolution["intent"]["period_start"] is None and resolution["intent"]["period_end"] is None
    assert any("periode" in note.lower() for note in resolution["intent"]["notes"])
    # Words copied from somewhere else do not count either.
    copied = {**invented, "period_words": "November 2026"}
    assert _understand(ctx, Model(copied, copied, copied), "Terminal mana yang volumenya paling besar?")["intent"]["period_start"] is None


def test_a_period_quoted_from_the_question_is_kept(ctx) -> None:
    named = {"metric": "total_volume", "period_words": "bulan  Oktober 2026", "period_start": "2026-10-01", "period_end": "2026-10-31", "language": "id"}
    model = Model(named)
    resolution = _understand(ctx, model, "Berapa volume Bulan Oktober 2026?")
    assert len(model.sent) == 1 and resolution["intent"]["period_end"] == "2026-11-01"


def test_one_named_value_left_unfiltered_is_sent_back_and_noted_when_it_stays_out(ctx) -> None:
    ignored = {"metric": "tingkat_keterlambatan", "breakdown": ["fuel_terminal"], "language": "id"}
    model = Model(ignored, ignored, ignored)
    resolution = _understand(ctx, model, "Keterlambatan di Papua Maluku per terminal")
    assert len(model.sent) == 3 and "'Papua Maluku'" in model.sent[1][-1]["content"]
    assert any("Papua Maluku" in note for note in resolution["intent"]["notes"])
    fixed = {**ignored, "filters": [{"dimension": "regional", "values": ["Papua Maluku"]}]}
    resolution = _understand(ctx, Model(ignored, fixed), "Keterlambatan di Papua Maluku per terminal")
    assert resolution["intent"]["filters"] and not any("Papua Maluku" in note for note in resolution["intent"]["notes"])
    # A one-word value is not asked about: it is too often an ordinary word of the question.
    model = Model(ignored)
    _understand(ctx, model, "Keterlambatan di Kalimantan per terminal")
    assert len(model.sent) == 1


def test_a_correction_that_leaves_one_row_is_checked_again(ctx) -> None:
    # "Bandingkan ... antar terminal Papua Maluku": the model first breaks down by the group itself; told so, it adds the filter but
    # keeps the group as the breakdown (one row). That correction is checked too and sent back, so the terminals are compared.
    question = "Bandingkan keterlambatan antar terminal Papua Maluku"
    by_group = {"metric": "tingkat_keterlambatan", "breakdown": ["regional"], "language": "id"}
    one_row = {**by_group, "filters": [{"dimension": "regional", "values": ["Papua Maluku"]}]}
    right = {**one_row, "breakdown": ["fuel_terminal"]}
    model = Model(by_group, one_row, right)
    resolution = _understand(ctx, model, question)
    assert len(model.sent) == 3
    assert "do not break down by 'regional'" in model.sent[1][-1]["content"]
    assert "'fuel_terminal' (as" in model.sent[1][-1]["content"]  # the dimension the question names, from the model's own names
    assert "single row" in model.sent[2][-1]["content"]
    assert resolution["intent"]["breakdown"] == ["fuel_terminal"]
    assert resolution["intent"]["filters"] == [{"dimension": "regional", "values": ["Papua Maluku"]}]
    assert [len(r["problems"]) > 0 for r in resolution["reading"]["rounds"]] == [True, True]
