"""Kiểm soát ngôn ngữ đầu ra AI để luôn trả về 100% tiếng Việt tự nhiên.

Ngăn hiện tượng mô hình đa ngôn ngữ tự chèn ký tự ngoại ngữ (Hàn, Trung, Nhật,
Nga, Thái...) hoặc cụm từ tiếng Anh không cần thiết (VD: "(well-child visit)")
vào gợi ý lâm sàng và nội dung trả cho người dùng.
"""

from __future__ import annotations

import json
import re
from typing import Any

VIETNAMESE_ONLY_DIRECTIVE = (
    "QUY TẮC NGÔN NGỮ BẮT BUỘC: Toàn bộ nội dung sinh ra PHẢI viết 100% bằng "
    "tiếng Việt tự nhiên, có dấu chuẩn. TUYỆT ĐỐI KHÔNG chèn bất kỳ ký tự hay từ "
    "ngoại ngữ nào (tiếng Hàn, Trung, Nhật, Nga, Thái...) và KHÔNG thêm cụm từ "
    "hay dịch ngoặc tiếng Anh (như 'well-child visit', 'follow-up', 'check-up'...). "
    "Chỉ được giữ nguyên tên thuốc/hoạt chất quốc tế, đơn vị đo (mg, ml, VND), "
    "mã răng FDI, tên thương hiệu phòng khám và tên khóa JSON đúng schema."
)

# Ký tự thuộc các hệ chữ ngoài Latin/tiếng Việt:
# Hangul (Hàn), CJK/Hanzi/Kanji (Trung/Nhật), Hiragana/Katakana (Nhật),
# Cyrillic (Nga...), Arabic/Hebrew, Devanagari, Thai, Lao, Khmer.
_FOREIGN_SCRIPT_RE = re.compile(
    r"["
    r"\u0400-\u04FF"  # Cyrillic
    r"\u0590-\u06FF"  # Hebrew & Arabic
    r"\u0900-\u097F"  # Devanagari
    r"\u0E00-\u0EFF"  # Thai & Lao
    r"\u1100-\u11FF"  # Hangul Jamo
    r"\u1780-\u17FF"  # Khmer
    r"\u3040-\u30FF"  # Hiragana & Katakana
    r"\u3130-\u318F"  # Hangul Compatibility Jamo
    r"\u3400-\u4DBF"  # CJK Unified Ideographs Extension A
    r"\u4E00-\u9FFF"  # CJK Unified Ideographs
    r"\uAC00-\uD7AF"  # Hangul Syllables
    r"\uF900-\uFAFF"  # CJK Compatibility Ideographs
    r"]+"
)

# Các từ tiếng Anh thông dụng không phải tên thuốc/thuật ngữ bắt buộc giữ nguyên
_ENGLISH_LEAK_WORDS = frozenset(
    {
        "the",
        "and",
        "for",
        "with",
        "from",
        "that",
        "this",
        "your",
        "please",
        "should",
        "avoid",
        "after",
        "before",
        "during",
        "when",
        "then",
        "visit",
        "child",
        "well",
        "routine",
        "check",
        "checkup",
        "follow",
        "followup",
        "exam",
        "examination",
        "patient",
        "doctor",
        "treatment",
        "plan",
        "note",
        "notes",
        "needed",
        "optional",
        "recommended",
        "required",
        "normal",
        "healthy",
        "acute",
        "chronic",
        "mild",
        "moderate",
        "severe",
        "pain",
        "tooth",
        "teeth",
        "oral",
        "mouth",
        "gum",
        "gums",
        "bleeding",
        "swelling",
        "infection",
        "cleaning",
        "filling",
        "extraction",
        "surgery",
        "post",
        "op",
        "care",
        "daily",
        "days",
        "weeks",
        "months",
        "hours",
        "take",
        "use",
        "brush",
        "rinse",
        "drink",
        "eat",
        "based",
        "history",
        "summary",
        "warning",
        "warnings",
        "risk",
        "appointment",
        "schedule",
        "review",
        "next",
        "step",
        "steps",
    }
)

# Các chuỗi kỹ thuật/enum được phép tồn tại nguyên vẹn trong JSON value
_ALLOWED_ENUM_VALUES = frozenset(
    {
        "medical_history",
        "chatbot",
        "diagnoses",
        "upcoming_service",
        "medical_record",
        "prescriptions",
        "treatment_plan",
        "follow_up",
        "shield",
        "sparkles",
        "checkup",
        "clock",
        "panoramic",
        "periapical",
        "bitewing",
        "other",
        "xray",
        "intraoral",
        "high",
        "medium",
        "low",
    }
)

_URL_RE = re.compile(r"https?://\S+", re.IGNORECASE)
_BRAND_RE = re.compile(
    r"\bSmart\s+Dental(?:\s+(?:System|Clinic))?\b", re.IGNORECASE
)
_PAREN_EN_RE = re.compile(r"\(([A-Za-z][A-Za-z0-9\s,\-/']{2,60})\)")
_ASCII_WORDS_RE = re.compile(r"\b[A-Za-z]+(?:-[A-Za-z]+)*\b")
_CONSECUTIVE_ASCII_RUN_RE = re.compile(
    r"(?<![A-Za-zÀ-ỹ])([A-Za-z]+(?:-[A-Za-z]+)*(?:\s+[A-Za-z]+(?:-[A-Za-z]+)*){2,})(?![A-Za-zÀ-ỹ])"
)
_ENGLISH_CLAUSE_STOPWORDS = frozenset(
    {
        "the",
        "is",
        "are",
        "was",
        "were",
        "be",
        "been",
        "for",
        "with",
        "and",
        "or",
        "that",
        "this",
        "your",
        "our",
        "please",
        "should",
        "must",
        "will",
        "can",
        "not",
        "if",
        "when",
        "after",
        "before",
        "during",
        "because",
        "based",
        "visit",
        "patient",
        "treatment",
    }
)


def enforce_vietnamese_system(system: str) -> str:
    """Bổ sung quy tắc bắt buộc tiếng Việt vào system prompt nếu chưa có."""
    if "QUY TẮC NGÔN NGỮ BẮT BUỘC" in system:
        return system
    base = system.rstrip()
    return f"{base}\n\n{VIETNAMESE_ONLY_DIRECTIVE}" if base else VIETNAMESE_ONLY_DIRECTIVE


def _extract_json_object(text: str) -> dict[str, Any] | None:
    decoder = json.JSONDecoder()
    for index, char in enumerate(text):
        if char != "{":
            continue
        try:
            value, _ = decoder.raw_decode(text[index:])
        except json.JSONDecodeError:
            continue
        if isinstance(value, dict):
            return value
    return None


def _collect_string_values(node: Any, out: list[str]) -> None:
    if isinstance(node, str):
        stripped = node.strip()
        if stripped and stripped.lower() not in _ALLOWED_ENUM_VALUES:
            out.append(stripped)
        return
    if isinstance(node, list):
        for item in node:
            _collect_string_values(item, out)
        return
    if isinstance(node, dict):
        for key, value in node.items():
            # source_keys_by_bullet / source_keys_by_risk dùng nguyên văn bullet làm key
            if key in {"source_keys_by_bullet", "source_keys_by_risk"} and isinstance(
                value, dict
            ):
                for inner_key in value.keys():
                    if isinstance(inner_key, str) and inner_key.strip():
                        out.append(inner_key.strip())
                continue
            _collect_string_values(value, out)


def _extract_natural_text_segments(text: str) -> list[str]:
    parsed = _extract_json_object(text)
    if parsed is not None:
        values: list[str] = []
        _collect_string_values(parsed, values)
        return values
    return [text] if text.strip() else []


def has_foreign_script(text: str) -> bool:
    """Trả về True nếu văn bản chứa ký tự ngoại ngữ (Hàn, Trung, Nhật, Nga, Thái...)."""
    return bool(text and _FOREIGN_SCRIPT_RE.search(text))


def _segment_has_english_leak(segment: str) -> bool:
    cleaned = _BRAND_RE.sub(" ", _URL_RE.sub(" ", segment))

    # 1. Phát hiện cụm giải thích tiếng Anh trong ngoặc đơn: VD "(well-child visit)", "(follow-up)"
    for match in _PAREN_EN_RE.finditer(cleaned):
        inner = match.group(1)
        words = [
            part.lower()
            for token in _ASCII_WORDS_RE.findall(inner)
            for part in token.split("-")
            if part
        ]
        if len(words) >= 2 and any(word in _ENGLISH_LEAK_WORDS for word in words):
            return True

    # 2. Phát hiện mệnh đề / cụm từ tiếng Anh liền mạch (>= 3 từ ASCII có từ khóa tiếng Anh)
    for match in _CONSECUTIVE_ASCII_RUN_RE.finditer(cleaned):
        run = match.group(1)
        words = [
            part.lower()
            for token in _ASCII_WORDS_RE.findall(run)
            for part in token.split("-")
            if part
        ]
        if len(words) >= 3 and sum(
            1 for word in words if word in _ENGLISH_CLAUSE_STOPWORDS
        ) >= 1 and sum(1 for word in words if word in _ENGLISH_LEAK_WORDS) >= 2:
            return True

    return False


def has_english_leak(text: str) -> bool:
    """Phát hiện cụm dịch ngoặc hoặc mệnh đề tiếng Anh lọt vào nội dung tiếng Việt."""
    if not text:
        return False
    for segment in _extract_natural_text_segments(text):
        if _segment_has_english_leak(segment):
            return True
    return False


def needs_vietnamese_rewrite(text: str) -> bool:
    """Kiểm tra đầu ra LLM có lẫn ngoại ngữ và cần viết lại sang thuần tiếng Việt không."""
    if not text or not text.strip():
        return False
    return has_foreign_script(text) or has_english_leak(text)


def build_vietnamese_rewrite_prompts(content: str) -> tuple[str, str]:
    """Tạo prompt yêu cầu LLM chuẩn hóa toàn bộ ngoại ngữ sang tiếng Việt, giữ nguyên JSON."""
    is_json = _extract_json_object(content) is not None
    format_rule = (
        "- Đầu vào là JSON: PHẢI trả về đúng MỘT đối tượng JSON hợp lệ, giữ nguyên y hệt "
        "tất cả tên khóa (keys), cấu trúc, số liệu, ngày tháng và source keys; chỉ dịch/sửa "
        "phần văn bản tự nhiên sang tiếng Việt chuẩn.\n"
        "- Nếu có source_keys_by_bullet hoặc source_keys_by_risk, cập nhật khóa văn bản khớp "
        "đúng nguyên văn bullet/cờ rủi ro đã sửa."
        if is_json
        else "- Giữ nguyên ý nghĩa, bố cục và độ dài ngắn gọn; chỉ sửa phần lẫn ngoại ngữ sang tiếng Việt."
    )
    system = (
        "Bạn là biên tập viên y khoa Việt Nam.\n"
        "Nhiệm vụ: Sửa văn bản sau thành 100% tiếng Việt tự nhiên, có dấu chuẩn.\n"
        "- Loại bỏ hoàn toàn mọi ký tự/từ ngoại ngữ (Hàn, Trung, Nhật, Nga, Thái...) và dịch "
        "hoặc lược bỏ các cụm dịch ngoặc/mệnh đề tiếng Anh (như 'well-child visit', 'follow-up').\n"
        "- Giữ nguyên tên thuốc/hoạt chất quốc tế (Paracetamol, Amoxicillin, Fluoride...), "
        "đơn vị (mg, ml, VND), số răng FDI, ngày tháng và giá tiền.\n"
        f"{format_rule}\n"
        "- Không thêm lời giải thích ngoài kết quả."
    )
    user = f"Hãy chuẩn hóa nội dung sau sang 100% tiếng Việt:\n\n{content}"
    return system, user


def _clean_foreign_script_string(value: str) -> str:
    cleaned = _FOREIGN_SCRIPT_RE.sub("", value)
    # Dọn khoảng trắng dư trước dấu câu sau khi bỏ ký tự ngoại ngữ
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    cleaned = re.sub(r"\s+([.,;:!?)\]])", r"\1", cleaned)
    cleaned = re.sub(r"\(\s*\)", "", cleaned)
    return cleaned.strip()


def _sanitize_json_node(node: Any) -> Any:
    if isinstance(node, str):
        return _clean_foreign_script_string(node)
    if isinstance(node, list):
        return [_sanitize_json_node(item) for item in node]
    if isinstance(node, dict):
        return {
            (_clean_foreign_script_string(k) if isinstance(k, str) else k): _sanitize_json_node(v)
            for k, v in node.items()
        }
    return node


def sanitize_foreign_scripts(text: str) -> str:
    """Lớp chốt chặn cuối: loại bỏ mọi ký tự ngoại ngữ còn sót mà vẫn giữ JSON hợp lệ."""
    if not has_foreign_script(text):
        return text
    parsed = _extract_json_object(text)
    if parsed is not None:
        return json.dumps(_sanitize_json_node(parsed), ensure_ascii=False)
    return _clean_foreign_script_string(text)
