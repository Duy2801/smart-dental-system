import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from app.core import llm
from app.core.vietnamese_guard import (
    VIETNAMESE_ONLY_DIRECTIVE,
    enforce_vietnamese_system,
    has_english_leak,
    has_foreign_script,
    needs_vietnamese_rewrite,
    sanitize_foreign_scripts,
)


def _settings(**overrides):
    values = {
        "llm_provider": "nvidia",
        "nvidia_api_key": "nvidia-secret",
        "nvidia_base_url": "https://nvidia.example/chat",
        "nvidia_model": "nvidia/nemotron-3-ultra-550b-a55b",
        "groq_api_key": "",
        "groq_model": "groq-model",
        "gemini_api_key": "",
        "gemini_model": "gemini-model",
        "openrouter_api_key": "",
        "openrouter_model": "",
        "openai_api_key": "",
        "openai_model": "gpt-4o-mini",
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def test_detects_korean_and_parenthetical_english_from_clinical_draft():
    leaked = json.dumps(
        {
            "notes": (
                "Đây là buổi khám định kỳ/tầm soát (well-child visit). "
                "Nếu nhổ răng sữa lung lay ở buổi sau, sẽ kê đơn thuốc hậu phẫu 그때. "
                "Tái khám 6 tháng."
            ),
            "items": [],
            "allergy_warnings": [],
        },
        ensure_ascii=False,
    )
    assert has_foreign_script(leaked) is True
    assert has_english_leak(leaked) is True
    assert needs_vietnamese_rewrite(leaked) is True


def test_allows_clean_vietnamese_json_with_drugs_and_english_schema_keys():
    clean = json.dumps(
        {
            "notes": (
                "Bôi Vecni Fluoride 5% tại phòng khám Smart Dental System, "
                "dùng Paracetamol 500mg hoặc Amoxicillin nếu bác sĩ chỉ định. "
                "Theo dõi răng 46 sau 6 tháng."
            ),
            "items": [
                {
                    "medicine_name": "Paracetamol 500mg",
                    "dosage": "1 viên",
                    "frequency": "3 lần/ngày",
                    "duration": "3 ngày",
                    "instruction": "Uống sau ăn khi đau",
                }
            ],
            "source_keys_by_bullet": {
                "Đau răng 46": ["medical_history", "treatment_plan"]
            },
            "allergy_warnings": [],
        },
        ensure_ascii=False,
    )
    assert has_foreign_script(clean) is False
    assert has_english_leak(clean) is False
    assert needs_vietnamese_rewrite(clean) is False


def test_sanitize_foreign_scripts_preserves_valid_json():
    leaked = json.dumps(
        {
            "notes": "Nếu nhổ răng ở buổi sau, sẽ kê đơn thuốc hậu phẫu 그때. Tái khám 6 tháng.",
            "items": [],
        },
        ensure_ascii=False,
    )
    sanitized = sanitize_foreign_scripts(leaked)
    parsed = json.loads(sanitized)
    assert "그때" not in parsed["notes"]
    assert parsed["notes"] == "Nếu nhổ răng ở buổi sau, sẽ kê đơn thuốc hậu phẫu. Tái khám 6 tháng."


def test_enforce_vietnamese_system_is_idempotent():
    once = enforce_vietnamese_system("Bạn là trợ lý nha khoa.")
    twice = enforce_vietnamese_system(once)
    assert VIETNAMESE_ONLY_DIRECTIVE in once
    assert once == twice


@pytest.mark.asyncio
async def test_llm_rewrites_foreign_output_into_pure_vietnamese():
    leaked_json = json.dumps(
        {
            "notes": "Khám định kỳ (well-child visit). Kê đơn hậu phẫu 그때.",
            "items": [],
            "allergy_warnings": [],
        },
        ensure_ascii=False,
    )
    fixed_json = json.dumps(
        {
            "notes": "Khám định kỳ cho trẻ em. Sẽ kê đơn thuốc hậu phẫu khi thực hiện nhổ răng.",
            "items": [],
            "allergy_warnings": [],
        },
        ensure_ascii=False,
    )
    call_provider = AsyncMock(side_effect=[leaked_json, fixed_json])

    with (
        patch("app.core.llm.get_settings", return_value=_settings()),
        patch("app.core.llm._openai_compatible", call_provider),
    ):
        result = await llm.complete_with_metadata("System prompt", "User prompt")

    assert result.content == fixed_json
    assert call_provider.await_count == 2
    first_system = call_provider.await_args_list[0].args[3]
    assert VIETNAMESE_ONLY_DIRECTIVE in first_system


@pytest.mark.asyncio
async def test_llm_strips_foreign_scripts_if_rewrite_fails():
    leaked_json = json.dumps(
        {"notes": "Sẽ kê đơn thuốc hậu phẫu 그때. Tái khám 6 tháng.", "items": []},
        ensure_ascii=False,
    )
    call_provider = AsyncMock(side_effect=[leaked_json, httpx.ReadTimeout("timeout")])

    with (
        patch("app.core.llm.get_settings", return_value=_settings()),
        patch("app.core.llm._openai_compatible", call_provider),
    ):
        result = await llm.complete_with_metadata("System prompt", "User prompt")

    parsed = json.loads(result.content)
    assert "그때" not in parsed["notes"]
    assert "Tái khám 6 tháng." in parsed["notes"]
