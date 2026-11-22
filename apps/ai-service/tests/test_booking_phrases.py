"""Cách nói ngày giờ, xác nhận, dừng đặt lịch hay gặp nhất."""
from datetime import datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest

from app.schemas.chatbot import ChatMessage, ChatRequest
from app.services.booking_agent import (
    BookingAgent,
    extract_requested_date,
    extract_time_from_text,
    small_talk_reply,
    wants_abort_booking,
    wants_confirmation,
)


def _in(days):
    return (datetime.now() + timedelta(days=days)).strftime("%Y-%m-%d")


def _next_weekday(weekday, next_week=False):
    today = datetime.now()
    days = (weekday - today.weekday()) % 7
    if next_week:
        days = (7 - today.weekday()) + weekday
    return _in(days)


def test_relative_dates():
    assert extract_requested_date("đặt lịch hôm nay") == _in(0)
    assert extract_requested_date("sáng mai 9h") == _in(1)
    assert extract_requested_date("mai chiều được không") == _in(1)
    assert extract_requested_date("ngày kia") == _in(2)
    assert extract_requested_date("một lịch khám") is None  # "một" không phải "mốt"


def test_weekdays():
    assert extract_requested_date("khám vào thứ 7") == _next_weekday(5)
    assert extract_requested_date("thứ bảy này") == _next_weekday(5)
    assert extract_requested_date("chiều chủ nhật") == _next_weekday(6)
    assert extract_requested_date("t2 nhé") == _next_weekday(0)
    assert extract_requested_date("thứ 3 tuần sau") == _next_weekday(1, next_week=True)
    assert extract_requested_date("cuối tuần") == _next_weekday(5)


def test_day_and_month_phrases():
    today = datetime.now()
    assert extract_requested_date("ngày 30/12/2026") == "2026-12-30"
    result = extract_requested_date("ngày 25 tháng 12")
    assert result.endswith("-12-25")
    day_only = extract_requested_date("đặt ngày 28")
    assert day_only.endswith("-28") and day_only >= today.strftime("%Y-%m-%d")
    assert extract_requested_date("bé 6 tuổi") is None


@pytest.mark.parametrize(
    "text, expected",
    [
        ("8h", "08:00"), ("8h30", "08:30"), ("8:30", "08:30"), ("8g30", "08:30"),
        ("9 giờ sáng", "09:00"), ("8 giờ 15", "08:15"), ("8h rưỡi", "08:30"), ("8 rưỡi", "08:30"),
        ("chiều 3h", "15:00"), ("tối nay 7 giờ", "19:00"), ("14h30", "14:30"),
        ("tôi muốn 9h", "09:00"), ("2 gói", None), ("6 tuổi", None), ("3h sáng", None),
    ],
)
def test_times(text, expected):
    assert extract_time_from_text(text) == expected


@pytest.mark.parametrize(
    "text, expected",
    [
        ("Tôi xác nhận đặt lịch", True), ("ok", True), ("đồng ý", True), ("chốt", True),
        ("đúng rồi đặt đi", True), ("xac nhan", True),
        ("không đồng ý", False), ("chưa xác nhận", False), ("thôi đừng đặt", False),
        ("book lịch", False), ("khong dong y", False),
    ],
)
def test_confirmation(text, expected):
    assert wants_confirmation(text) is expected


def test_abort_vs_cancel_existing_appointment():
    assert wants_abort_booking("thôi không đặt nữa") is True
    assert wants_abort_booking("để sau nhé") is True
    assert wants_abort_booking("hủy lịch hẹn ngày mai") is False


def test_small_talk_is_short_and_not_greedy():
    assert small_talk_reply("cảm ơn bạn nhiều", True) is not None
    assert small_talk_reply("cảm ơn, cho hỏi giá niềng răng bao nhiêu", True) is None
    assert small_talk_reply("Giá niềng răng?", True) is None


@pytest.mark.asyncio
async def test_abort_in_middle_of_booking_clears_state():
    state = {"patientId": "p-self", "serviceId": "s-1", "date": "2026-12-01"}
    req = ChatRequest(
        message="thôi không đặt nữa",
        created_by_user_id="u-1",
        history=[ChatMessage(role="assistant", content="Chọn giờ", metadata={"bookingState": state})],
    )
    with patch("app.services.booking_agent.fetch_available_services", new_callable=AsyncMock, return_value=[]), \
         patch("app.services.booking_agent.fetch_available_doctors", new_callable=AsyncMock, return_value=[]), \
         patch("app.services.booking_agent.fetch_patient_profiles", new_callable=AsyncMock, return_value=[]), \
         patch("app.services.booking_agent.execute_book_appointment", new_callable=AsyncMock) as mock_book:
        res = await BookingAgent().process_chat(req)
    mock_book.assert_not_called()
    assert res.should_book is False
    assert "dừng thao tác đặt lịch" in res.reply
    assert all(value is None for value in res.metadata["bookingState"].values())
