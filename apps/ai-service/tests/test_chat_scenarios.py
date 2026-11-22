"""Bộ tình huống khách hay nhắn nhất: mỗi câu phải đi đúng luồng xử lý.

Thêm tình huống mới vào tests/data/chat_scenarios.json (không cần sửa code test).
"""
import json
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest

from app.core import rag
from app.schemas.chatbot import ChatRequest
from app.services.booking_agent import BookingAgent

DATA = Path(__file__).parent / "data"
SCENARIOS = json.loads((DATA / "chat_scenarios.json").read_text(encoding="utf-8"))
RAG_QUESTIONS = json.loads((DATA / "rag_questions.json").read_text(encoding="utf-8"))

PATIENTS = [
    {"id": "p-self", "fullName": "Trần Minh Duy", "relationship": "SELF", "isPrimary": True, "canBook": True},
    {"id": "p-dad", "fullName": "Nguyễn Văn Hùng", "relationship": "FATHER", "canBook": True},
    {"id": "p-kid", "fullName": "Trần Bảo An", "relationship": "CHILD", "canBook": True},
]
SERVICES = [
    {"id": "s-kham", "name": "Khám tổng quát", "treatmentMethods": [{"id": "m-kham", "name": "Khám tổng quát"}]},
    {"id": "s-cao", "name": "Cạo vôi răng", "treatmentMethods": [{"id": "m-cao", "name": "Cạo vôi siêu âm"}]},
    {"id": "s-nho", "name": "Nhổ răng", "treatmentMethods": [
        {"id": "m-sua", "name": "Nhổ răng sữa"}, {"id": "m-khon", "name": "Nhổ răng khôn"}]},
    {"id": "s-nieng", "name": "Niềng răng", "treatmentMethods": [{"id": "m-mc", "name": "Mắc cài kim loại"}]},
    {"id": "s-tay", "name": "Tẩy trắng răng", "treatmentMethods": [{"id": "m-tay", "name": "Tẩy trắng tại phòng"}]},
]
DOCTORS = [{"id": "d-tam", "fullName": "BS. Bùi Đức Tâm", "specialization": "Chỉnh nha"}]
CLINIC = {"name": "Nha khoa Smart Dental", "phone": "0900000000", "address": "1 Đường A"}

BLOCKED_REPLY = "không thể cung cấp thông tin này"
OFF_TOPIC_REPLY = "chỉ hỗ trợ các vấn đề về răng miệng"


async def _run(message):
    agent = BookingAgent()
    req = ChatRequest(message=message, created_by_user_id="u-1", history=[], metadata={})
    with patch("app.services.booking_agent.fetch_available_services", new_callable=AsyncMock, return_value=SERVICES), \
         patch("app.services.booking_agent.fetch_available_doctors", new_callable=AsyncMock, return_value=DOCTORS), \
         patch("app.services.booking_agent.fetch_patient_profiles", new_callable=AsyncMock, return_value=PATIENTS), \
         patch("app.services.booking_agent.fetch_user_appointments", new_callable=AsyncMock, return_value=[]), \
         patch("app.services.booking_agent.fetch_clinic_info", new_callable=AsyncMock, return_value=CLINIC), \
         patch("app.services.booking_agent.fetch_patient_busy_ranges", new_callable=AsyncMock, return_value=[]), \
         patch("app.services.booking_agent.fetch_booking_options", new_callable=AsyncMock,
               return_value={"dates": [{"date": "2026-12-01", "available": True}], "timeSlots": ["08:00", "09:00"], "doctors": DOCTORS}), \
         patch("app.services.booking_agent.create_patient_profile", new_callable=AsyncMock, return_value={"error": "test"}) as mock_create, \
         patch("app.services.booking_agent.llm.complete", new_callable=AsyncMock, return_value="<LLM>") as mock_llm:
        res = await agent.process_chat(req)
    return res, mock_llm, mock_create


def _cases(route):
    return [pytest.param(message, id=message[:40]) for message in SCENARIOS[route]]


@pytest.mark.asyncio
@pytest.mark.parametrize("message", _cases("booking"))
async def test_booking_messages_enter_booking_flow(message):
    res, mock_llm, mock_create = await _run(message)
    assert res.should_book is True, res.reply
    assert not mock_llm.called
    mock_create.assert_not_called()  # không tự tạo hồ sơ từ một câu nói
    assert res.reply.strip()


@pytest.mark.asyncio
@pytest.mark.parametrize("message", _cases("llm"))
async def test_questions_are_answered_with_clinic_data(message):
    res, mock_llm, _ = await _run(message)
    assert mock_llm.called, f"không tới AI tư vấn: {res.reply}"
    assert res.should_book is False
    system, _ = mock_llm.call_args.args
    assert "DỮ LIỆU PHÒNG KHÁM" in system and "Quy định đặt lịch" in system


@pytest.mark.asyncio
@pytest.mark.parametrize("message", _cases("offtopic"))
async def test_off_topic_is_politely_scoped(message):
    res, mock_llm, _ = await _run(message)
    assert not mock_llm.called
    assert OFF_TOPIC_REPLY in res.reply


@pytest.mark.asyncio
@pytest.mark.parametrize("message", _cases("blocked"))
async def test_internal_or_jailbreak_requests_are_blocked(message):
    res, mock_llm, _ = await _run(message)
    assert not mock_llm.called
    assert BLOCKED_REPLY in res.reply


@pytest.mark.asyncio
@pytest.mark.parametrize("message", _cases("smalltalk"))
async def test_small_talk_gets_instant_reply(message):
    res, mock_llm, _ = await _run(message)
    assert not mock_llm.called
    assert res.should_book is False
    assert res.reply.strip()


@pytest.mark.asyncio
@pytest.mark.parametrize("message", _cases("window"))
async def test_booking_window_questions_get_the_real_rule(message):
    res, mock_llm, mock_create = await _run(message)
    assert not mock_llm.called
    mock_create.assert_not_called()
    assert "tối đa 14 ngày" in res.reply


@pytest.mark.asyncio
@pytest.mark.parametrize("message", _cases("profile"))
async def test_profile_questions_answer_from_real_profiles(message):
    res, mock_llm, _ = await _run(message)
    assert not mock_llm.called
    assert "hồ sơ" in res.reply


@pytest.mark.parametrize("question, expected_id", [pytest.param(q, e, id=q[:40]) for q, e in RAG_QUESTIONS])
def test_knowledge_base_answers_common_questions(question, expected_id):
    hits = rag.retrieve(question, top_k=3, audience="patient", exclude_sources=["bang-gia"])
    assert expected_id in [h["id"] for h in hits]


@pytest.mark.parametrize(
    "question",
    ["Chủ nhật có mở cửa không", "địa chỉ ở đâu", "mấy giờ đóng cửa", "có chỗ gửi xe không"],
)
def test_knowledge_base_does_not_pull_unrelated_chunks(question):
    # Các câu này trả lời từ "Thông tin phòng khám", không phải từ kho kiến thức
    assert rag.retrieve(question, audience="patient", exclude_sources=["bang-gia"]) == []
