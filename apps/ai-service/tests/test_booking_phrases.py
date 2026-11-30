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


# --- Chi phí khi xác nhận / đặt thành công ---------------------------------------

from app.services.booking_agent import booking_price_text  # noqa: E402

PRICED_SERVICE = {
    "id": "s-nho",
    "name": "Nhổ răng",
    "treatmentMethods": [
        {"id": "m-khon", "name": "Nhổ răng khôn", "basePrice": 2500000, "finalPrice": 2250000,
         "discountInfo": "Giảm 10% (Mã: KHON10)", "durationMinutes": 60},
    ],
}
DOCTOR = {"id": "d-1", "fullName": "ThS.BS. Lê Hoàng Nam"}
READY_STATE = {
    "patientId": "p-dad", "patientName": "Nguyen", "serviceId": "s-nho", "serviceName": "Nhổ răng",
    "treatmentMethodId": "m-khon", "treatmentMethodName": "Nhổ răng khôn",
    "date": (datetime.now() + timedelta(days=7)).strftime("%Y-%m-%d"), "time": "09:00",
    "doctorId": "d-1", "doctorName": "ThS.BS. Lê Hoàng Nam",
}


def test_price_text_variants():
    assert booking_price_text({"basePrice": 300000}) == "300.000 VND"
    assert booking_price_text(PRICED_SERVICE["treatmentMethods"][0]) == (
        "2.250.000 VND (giá gốc 2.500.000 VND, Giảm 10% (Mã: KHON10))"
    )
    from_backend = booking_price_text(None, {"basePrice": 2500000, "discountAmount": 250000,
                                             "estimatedPrice": 2250000, "appliedPromotionCode": "KHON10"})
    assert from_backend == "2.250.000 VND (giá gốc 2.500.000 VND, đã giảm 250.000 VND với mã KHON10)"
    assert booking_price_text({"basePrice": None}) is None


async def _final_step(message, confirm, booking_res=None):
    state = {**READY_STATE, "confirmBooking": True} if confirm else READY_STATE
    req = ChatRequest(message=message, created_by_user_id="u-1", history=[], metadata={"bookingState": state})
    with patch("app.services.booking_agent.fetch_available_services", new_callable=AsyncMock, return_value=[PRICED_SERVICE]), \
         patch("app.services.booking_agent.fetch_available_doctors", new_callable=AsyncMock, return_value=[DOCTOR]), \
         patch("app.services.booking_agent.fetch_patient_profiles", new_callable=AsyncMock, return_value=[]), \
         patch("app.services.booking_agent.fetch_patient_busy_ranges", new_callable=AsyncMock, return_value=[]), \
         patch("app.services.booking_agent.fetch_booking_options", new_callable=AsyncMock,
               return_value={"timeSlots": ["09:00"], "doctors": [DOCTOR]}), \
         patch("app.services.booking_agent.execute_book_appointment", new_callable=AsyncMock,
               return_value=booking_res or {}) as mock_book:
        res = await BookingAgent().process_chat(req)
    return res, mock_book


@pytest.mark.asyncio
async def test_confirmation_summary_shows_expected_cost():
    res, mock_book = await _final_step("Chọn bác sĩ Nam", confirm=False)
    mock_book.assert_not_called()
    assert "Chi phí dự kiến: 2.250.000 VND (giá gốc 2.500.000 VND, Giảm 10% (Mã: KHON10))" in res.reply
    assert "Giá tham khảo" in res.reply
    assert any(s.type == "confirm_booking" for s in res.suggestions)


@pytest.mark.asyncio
async def test_success_message_shows_cost_from_backend():
    res, mock_book = await _final_step(
        "Tôi xác nhận đặt lịch",
        confirm=True,
        booking_res={"success": True, "appointmentCode": "APT-20261122-0001", "patientName": "Nguyen",
                     "doctorName": "ThS.BS. Lê Hoàng Nam", "serviceName": "Nhổ răng khôn",
                     "basePrice": 2500000, "discountAmount": 250000, "estimatedPrice": 2250000,
                     "appliedPromotionCode": "KHON10"},
    )
    mock_book.assert_awaited_once()
    assert "ĐẶT LỊCH THÀNH CÔNG" in res.reply
    assert "• Chi phí dự kiến: 2.250.000 VND (giá gốc 2.500.000 VND, đã giảm 250.000 VND với mã KHON10)" in res.reply


@pytest.mark.asyncio
async def test_success_message_falls_back_to_method_price_when_backend_has_none():
    res, _ = await _final_step(
        "Tôi xác nhận đặt lịch",
        confirm=True,
        booking_res={"success": True, "appointmentCode": "APT-1", "patientName": "Nguyen"},
    )
    assert "• Chi phí dự kiến: 2.250.000 VND" in res.reply


# --- Giới hạn đặt trước 14 ngày và các tình huống ngày giờ khác ---------------------

from app.services.booking_agent import (  # noqa: E402
    booking_window_last_date,
    date_beyond_booking_window,
    mentioned_unbookable_hour,
    requested_period,
)

FLOW_SERVICE = {"id": "s-nho", "name": "Nhổ răng", "treatmentMethods": [{"id": "m-khon", "name": "Nhổ răng khôn", "basePrice": 2500000}]}
FLOW_DOCTOR = {"id": "d-1", "fullName": "ThS.BS. Lê Hoàng Nam"}
AT_DATE_STEP = {
    "patientId": "p-dad", "patientName": "Nguyen", "serviceId": "s-nho", "serviceName": "Nhổ răng",
    "treatmentMethodId": "m-khon", "treatmentMethodName": "Nhổ răng khôn",
    "doctorId": "d-1", "doctorName": "ThS.BS. Lê Hoàng Nam",
}


def _open_dates(closed=()):
    days = []
    for i in range(15):
        day = datetime.now() + timedelta(days=i)
        date_id = day.strftime("%Y-%m-%d")
        days.append({"id": date_id, "weekday": "T", "day": day.strftime("%d"), "month": day.strftime("%m"),
                     "isOpen": date_id not in closed})
    return days


async def _flow(message, state, dates=None, slots=("08:00", "09:00", "14:00", "15:30")):
    req = ChatRequest(message=message, created_by_user_id="u-1", history=[], metadata={"bookingState": state})
    with patch("app.services.booking_agent.fetch_available_services", new_callable=AsyncMock, return_value=[FLOW_SERVICE, {
                   "id": "s-cao", "name": "Cạo vôi răng", "treatmentMethods": [{"id": "m-cao", "name": "Cạo vôi siêu âm"}]}]), \
         patch("app.services.booking_agent.fetch_available_doctors", new_callable=AsyncMock, return_value=[FLOW_DOCTOR]), \
         patch("app.services.booking_agent.fetch_patient_profiles", new_callable=AsyncMock, return_value=[]), \
         patch("app.services.booking_agent.fetch_patient_busy_ranges", new_callable=AsyncMock, return_value=[]), \
         patch("app.services.booking_agent.fetch_booking_options", new_callable=AsyncMock,
               return_value={"dates": dates or _open_dates(), "timeSlots": list(slots), "doctors": [FLOW_DOCTOR]}), \
         patch("app.services.booking_agent.execute_book_appointment", new_callable=AsyncMock) as mock_book, \
         patch("app.services.booking_agent.llm.complete", new_callable=AsyncMock, return_value="<LLM>") as mock_llm:
        res = await BookingAgent().process_chat(req)
    return res, mock_book, mock_llm


def test_relative_and_far_dates():
    assert extract_requested_date("3 ngày nữa") == _in(3)
    assert extract_requested_date("sau 3 ngày") == _in(3)
    assert extract_requested_date("2 tuần sau") == _in(14)
    assert date_beyond_booking_window(extract_requested_date("3 hay 4 tháng sau"))
    assert date_beyond_booking_window(extract_requested_date("tháng sau"))
    assert date_beyond_booking_window(extract_requested_date("3 tuần nữa"))
    assert not date_beyond_booking_window(extract_requested_date("2 tuần nữa"))
    assert booking_window_last_date() == _in(14)


def test_hours_and_periods():
    assert mentioned_unbookable_hour("6h sáng được không") == "6h"
    assert mentioned_unbookable_hour("9h tối") == "21h" or mentioned_unbookable_hour("9h tối") == "9h"
    assert mentioned_unbookable_hour("8h30") is None
    assert requested_period("sáng mai") == "morning"
    assert requested_period("chiều thứ 7") == "afternoon"
    assert requested_period("chuyển sang ngày khác") is None


@pytest.mark.asyncio
async def test_screenshot_case_asking_for_3_or_4_months_mid_booking():
    res, mock_book, mock_llm = await _flow(
        "bảo là bên nha khoa có cho phép đặt lịch cho 3 hay 4 tháng sau không", AT_DATE_STEP
    )
    mock_book.assert_not_called()
    assert not mock_llm.called
    assert res.reply.startswith("Dạ, phòng khám nhận đặt lịch online trước tối đa 14 ngày")
    assert res.metadata["bookingState"].get("date") is None
    assert res.metadata["bookingState"]["serviceId"] == "s-nho"  # không mất tiến trình đặt lịch
    assert any(s.type == "date" for s in res.suggestions)


@pytest.mark.asyncio
async def test_far_specific_date_is_rejected_with_rule():
    res, _, _ = await _flow("cho tôi ngày 15/3", AT_DATE_STEP)
    assert "tối đa 14 ngày" in res.reply
    assert res.metadata["bookingState"].get("date") is None


@pytest.mark.asyncio
async def test_closed_day_is_reported_as_closed():
    closed = _in(3)
    res, _, _ = await _flow("3 ngày nữa", AT_DATE_STEP, dates=_open_dates(closed={closed}))
    assert "phòng khám nghỉ" in res.reply
    assert res.metadata["bookingState"].get("date") is None


@pytest.mark.asyncio
async def test_out_of_hours_time_is_explained_and_slots_offered():
    res, _, _ = await _flow("ngày mai 6h sáng", AT_DATE_STEP)
    assert "ngoài giờ nhận khám" in res.reply
    assert any(s.type == "time_slot" for s in res.suggestions)


@pytest.mark.asyncio
async def test_earliest_date_is_picked_and_slots_shown():
    res, _, _ = await _flow("lịch sớm nhất", AT_DATE_STEP)
    assert "ngày gần nhất" in res.reply
    assert res.metadata["bookingState"]["date"] == _in(0)
    assert any(s.type == "time_slot" for s in res.suggestions)


@pytest.mark.asyncio
async def test_afternoon_request_shows_only_afternoon_slots():
    res, _, _ = await _flow("chiều mai", AT_DATE_STEP)
    labels = [s.label for s in res.suggestions if s.type == "time_slot"]
    assert labels == ["14:00", "15:30"]


@pytest.mark.asyncio
async def test_switch_service_mid_flow():
    res, _, _ = await _flow("thôi đổi sang cạo vôi răng", {**AT_DATE_STEP, "date": _in(2)})
    state = res.metadata["bookingState"]
    assert state["serviceId"] == "s-cao"
    assert state.get("doctorId") is None


# --- Câu hỏi VỀ đặt lịch không bị hiểu thành yêu cầu đặt lịch; giờ bị người khác đặt mất ---

from app.services.booking_agent import is_booking_question  # noqa: E402


@pytest.mark.parametrize(
    "text, expected",
    [
        ("trong lúc tôi đặt lịch trùng giờ với người khác thì tôi có bị gì không", True),
        ("nếu tôi không đến thì sao", True),
        ("đặt lịch có mất phí không", True),
        ("đặt lịch ngày mai được không", False),
        ("nếu được thì đặt lịch cho tôi ngày mai", False),
        ("đặt lịch cạo vôi", False),
    ],
)
def test_booking_question_detection(text, expected):
    assert is_booking_question(text) is expected


@pytest.mark.asyncio
async def test_question_mid_booking_is_answered_and_progress_kept():
    res, mock_book, mock_llm = await _flow(
        "trong lúc tôi đặt lịch dịch vụ trùng với ng khác cùng dịch vụ cùng bác sĩ cùng giờ thì tôi có bị gì không",
        AT_DATE_STEP,
    )
    mock_book.assert_not_called()
    assert mock_llm.called
    system, _ = mock_llm.call_args.args
    assert "Hai người cùng đặt một bác sĩ cùng khung giờ" in system
    assert res.metadata["bookingState"]["serviceId"] == "s-nho"


@pytest.mark.asyncio
async def test_slot_taken_by_someone_else_offers_fresh_slots():
    state = {**AT_DATE_STEP, "date": _in(2), "time": "09:00", "confirmBooking": True}
    req = ChatRequest(message="Tôi xác nhận đặt lịch", created_by_user_id="u-1", history=[], metadata={"bookingState": state})
    options = [
        {"timeSlots": ["08:00", "09:00"], "doctors": [FLOW_DOCTOR]},  # lúc kiểm tra trước khi đặt
        {"timeSlots": ["08:00", "10:00"], "doctors": [FLOW_DOCTOR]},  # sau khi người khác vừa đặt 09:00
    ]
    with patch("app.services.booking_agent.fetch_available_services", new_callable=AsyncMock, return_value=[FLOW_SERVICE]), \
         patch("app.services.booking_agent.fetch_available_doctors", new_callable=AsyncMock, return_value=[FLOW_DOCTOR]), \
         patch("app.services.booking_agent.fetch_patient_profiles", new_callable=AsyncMock, return_value=[]), \
         patch("app.services.booking_agent.fetch_patient_busy_ranges", new_callable=AsyncMock, return_value=[]), \
         patch("app.services.booking_agent.fetch_booking_options", new_callable=AsyncMock, side_effect=options), \
         patch("app.services.booking_agent.execute_book_appointment", new_callable=AsyncMock,
               return_value={"success": False, "error": "appointment.doctor_time_conflict"}):
        res = await BookingAgent().process_chat(req)
    assert "vừa có người khác đặt trước" in res.reply
    assert [s.label for s in res.suggestions] == ["08:00", "10:00"]
    assert res.metadata["bookingState"]["time"] is None
    assert res.metadata["bookingState"]["confirmBooking"] is None
