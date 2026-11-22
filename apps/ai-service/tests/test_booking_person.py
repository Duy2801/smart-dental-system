"""Đặt lịch cho người thân: nhận đúng người được nhắc tới và đối chiếu với hồ sơ thật."""
from unittest.mock import AsyncMock, patch

import pytest

from app.schemas.chatbot import ChatRequest
from app.services.booking_agent import (
    BookingAgent,
    extract_time_from_text,
    multi_person_intent,
    parse_new_patient_info,
)
from app.services.booking_person import extract_booking_person

PATIENTS = [
    {"id": "p-self", "fullName": "Trần Minh Duy", "relationship": "SELF", "isPrimary": True, "canBook": True},
    {"id": "p-dad", "fullName": "Nguyen", "relationship": "FATHER", "canBook": True},
    {"id": "p-kid", "fullName": "Trần Bảo An", "relationship": "CHILD", "canBook": True},
    {"id": "p-oth", "fullName": "Lê Thị Hoa", "relationship": "OTHER", "canBook": True},
]
SERVICES = [
    {"id": "s-cao", "name": "Cạo vôi răng", "treatmentMethods": [{"id": "m-cao", "name": "Cạo vôi siêu âm"}]},
    {"id": "s-nho", "name": "Nhổ răng", "treatmentMethods": [
        {"id": "m-sua", "name": "Nhổ răng sữa"},
        {"id": "m-khon", "name": "Nhổ răng khôn"},
    ]},
]


async def _chat(message, patients=PATIENTS, metadata=None):
    agent = BookingAgent()
    req = ChatRequest(message=message, created_by_user_id="u-1", history=[], metadata=metadata or {})
    with patch("app.services.booking_agent.fetch_available_services", new_callable=AsyncMock, return_value=SERVICES), \
         patch("app.services.booking_agent.fetch_available_doctors", new_callable=AsyncMock, return_value=[]), \
         patch("app.services.booking_agent.fetch_patient_profiles", new_callable=AsyncMock, return_value=patients), \
         patch("app.services.booking_agent.fetch_user_appointments", new_callable=AsyncMock, return_value=[]), \
         patch("app.services.booking_agent.fetch_clinic_info", new_callable=AsyncMock, return_value={}), \
         patch("app.services.booking_agent.fetch_patient_busy_ranges", new_callable=AsyncMock, return_value=[]), \
         patch("app.services.booking_agent.fetch_booking_options", new_callable=AsyncMock,
               return_value={"dates": [{"date": "2026-12-01", "available": True}], "timeSlots": ["08:00"]}), \
         patch("app.services.booking_agent.create_patient_profile", new_callable=AsyncMock,
               return_value={"id": "p-new", "fullName": "Phạm Thị Mai"}) as mock_create, \
         patch("app.services.booking_agent.llm.complete", new_callable=AsyncMock, return_value="<LLM>") as mock_llm:
        res = await agent.process_chat(req)
    return res, mock_create, mock_llm


# --- Nhận diện người được nhắc tới -------------------------------------------------

@pytest.mark.parametrize(
    "message, relation, label, name",
    [
        ("đặt lịch cho mẹ của tôi", "MOTHER", "mẹ", None),
        ("dat lich cho me toi", "MOTHER", "mẹ", None),
        ("đặt lịch cho ba tôi", "FATHER", "ba", None),
        ("bố mình có hồ sơ chưa", "FATHER", "bố", None),
        ("đặt lịch cho bé An", "CHILD", "bé", "An"),
        ("mẹ tôi tên là Lan nhé", "MOTHER", "mẹ", "Lan"),
        ("cho con gái tôi tên Hoa", "CHILD", "con gái", "Hoa"),
        ("đặt cho mẹ chồng tôi", "OTHER", "mẹ chồng", None),
        ("đặt cho ông nội tôi", "OTHER", "ông nội", None),
        ("vợ tôi muốn cạo vôi", "OTHER", "vợ", None),
    ],
)
def test_extracts_person_with_context(message, relation, label, name):
    person = extract_booking_person(message)
    assert person is not None
    assert (person["relation"], person["label"], person["name"]) == (relation, label, name)


@pytest.mark.parametrize(
    "message",
    [
        "đặt lịch cạo vôi răng",        # "vôi" không phải "vợ"
        "bao giờ còn lịch trống",       # "bao" / "còn" không phải "bà" / "con"
        "bác sĩ nào giỏi nhất",         # "bác sĩ"
        "đặt lịch cho ba người",        # số đếm
        "anh ơi cho tôi hỏi giá",       # đại từ xưng hô
        "tôi muốn đặt lịch cho em",     # "em" có thể là chính khách
    ],
)
def test_no_false_person_detection(message):
    assert extract_booking_person(message) is None


def test_parse_new_patient_info_no_substring_mistakes():
    assert parse_new_patient_info("mẹ tôi muốn cạo vôi răng")["relationship"] == "MOTHER"
    assert parse_new_patient_info("đặt lịch cho ba tôi")["relationship"] == "FATHER"
    info = parse_new_patient_info("đặt lịch cho mẹ tên Lan")
    assert info["fullName"] == "Lan" and info["gender"] == "FEMALE"
    # "năm 1960" không phải giới tính nam
    assert parse_new_patient_info("mẹ tôi sinh năm 1960")["gender"] == "FEMALE"


def test_time_and_group_parsing():
    assert extract_time_from_text("chiều mai 3h") == "15:00"
    assert extract_time_from_text("8h tối") == "20:00"
    assert extract_time_from_text("tôi muốn 9h") == "09:00"
    assert multi_person_intent("vợ chồng tôi muốn khám") is True
    assert multi_person_intent("đặt cho mẹ chồng tôi") is False


# --- Luồng đặt lịch -------------------------------------------------------------

@pytest.mark.asyncio
async def test_screenshot_case_mother_without_profile_is_told_and_gets_form():
    res, mock_create, _ = await _chat("tôi muốn đặt lịch cho mẹ của tôi thì đã có hồ sơ mẹ tôi chưa")
    mock_create.assert_not_called()
    assert "chưa có hồ sơ của mẹ" in res.reply
    assert "Nguyen (Bố)" in res.reply  # liệt kê hồ sơ thật đang có
    form = res.metadata["form"]
    assert form["type"] == "new_patient"
    assert form["defaults"]["relationship"] == "MOTHER"
    assert form["defaults"]["gender"] == "FEMALE"
    assert res.metadata["bookingState"]["creatingNewPatient"] is True
    # Không còn gợi ý chọn nhầm hồ sơ của bố
    assert not any(s.type == "patient" for s in res.suggestions)


@pytest.mark.asyncio
async def test_existing_father_profile_is_selected_automatically():
    res, mock_create, _ = await _chat("đặt lịch cho bố tôi")
    mock_create.assert_not_called()
    state = res.metadata["bookingState"]
    assert state["patientId"] == "p-dad"
    assert res.reply.startswith("Dạ, tài khoản của quý khách đã có hồ sơ của bố: Nguyen")
    assert any(s.type == "service" for s in res.suggestions)


@pytest.mark.asyncio
async def test_short_child_name_reuses_existing_profile_instead_of_creating_duplicate():
    res, mock_create, _ = await _chat("đặt lịch cho bé An")
    mock_create.assert_not_called()
    assert res.metadata["bookingState"]["patientId"] == "p-kid"


@pytest.mark.asyncio
async def test_name_match_with_conflicting_relation_asks_instead_of_guessing():
    res, mock_create, _ = await _chat("đặt lịch khám cho con gái tôi tên Hoa")
    mock_create.assert_not_called()
    state = res.metadata["bookingState"]
    assert state.get("patientId") is None
    assert state.get("newPatientName") is None
    assert "quan hệ khác" in res.reply
    assert any(s.type == "patient" and "Lê Thị Hoa" in s.label for s in res.suggestions)
    assert any(s.type == "create_patient" for s in res.suggestions)


@pytest.mark.asyncio
async def test_named_relative_without_profile_prefills_form_but_does_not_create():
    res, mock_create, _ = await _chat("đặt lịch cho mẹ tên Lan")
    mock_create.assert_not_called()
    assert res.metadata["form"]["defaults"]["fullName"] == "Lan"
    assert res.metadata["bookingState"].get("newPatientName") is None


@pytest.mark.asyncio
async def test_cho_toi_hoi_does_not_mean_booking_for_self():
    res, _, mock_llm = await _chat("cho tôi hỏi bao giờ còn lịch trống, đặt cho bố tôi")
    assert not mock_llm.called
    assert res.metadata["bookingState"]["patientId"] == "p-dad"


@pytest.mark.asyncio
async def test_service_method_date_time_are_kept_while_resolving_relative():
    res, _, _ = await _chat("đặt lịch nhổ răng khôn cho mẹ tôi chiều mai 3h")
    state = res.metadata["bookingState"]
    assert state["serviceId"] == "s-nho"
    assert state["treatmentMethodId"] == "m-khon"
    assert state["time"] == "15:00"
    assert state["creatingNewPatient"] is True
    assert res.metadata["form"]["defaults"]["relationship"] == "MOTHER"


@pytest.mark.asyncio
async def test_form_submission_after_relative_lookup_creates_mother_and_keeps_service():
    first, _, _ = await _chat("mẹ tôi muốn đi cạo vôi răng")
    form_state = {
        **first.metadata["bookingState"],
        "newPatientName": "Phạm Thị Mai",
        "newPatientDob": "1965-03-02",
        "newPatientGender": "FEMALE",
        "newPatientRelationship": "MOTHER",
    }
    res, mock_create, _ = await _chat(
        "Người khám: Phạm Thị Mai · Mẹ · 02/03/1965",
        metadata={"bookingState": form_state, "patientFormSubmitted": True, **form_state},
    )
    kwargs = mock_create.await_args.kwargs
    assert kwargs["full_name"] == "Phạm Thị Mai" and kwargs["relationship"] == "MOTHER"
    state = res.metadata["bookingState"]
    assert state["patientId"] == "p-new"
    assert state["serviceId"] == "s-cao"


@pytest.mark.asyncio
async def test_spouse_with_generic_other_profiles_asks_which_one():
    res, mock_create, _ = await _chat("đặt lịch cho vợ tôi")
    mock_create.assert_not_called()
    assert res.metadata["bookingState"].get("patientId") is None
    assert any(s.type == "patient" and "Lê Thị Hoa" in s.label for s in res.suggestions)
    assert any(s.type == "create_patient" for s in res.suggestions)


# --- Hỏi "đã có hồ sơ chưa" ------------------------------------------------------

@pytest.mark.asyncio
async def test_profile_existence_question_found_is_answered_from_data():
    res, _, mock_llm = await _chat("bố tôi có hồ sơ chưa")
    assert not mock_llm.called
    assert res.reply.startswith("Dạ có ạ")
    assert "Nguyen (Bố)" in res.reply
    chip = res.suggestions[0]
    assert chip.metadata["bookingState"]["patientId"] == "p-dad"


@pytest.mark.asyncio
async def test_profile_existence_question_not_found_offers_creation():
    res, _, mock_llm = await _chat("mẹ tôi đã có hồ sơ chưa")
    assert not mock_llm.called
    assert "chưa có hồ sơ của mẹ" in res.reply
    assert res.suggestions[0].value == "Đặt lịch cho mẹ của tôi"
