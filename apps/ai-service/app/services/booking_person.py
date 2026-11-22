"""Xác định người khám được nhắc tới trong tin nhắn và đối chiếu với hồ sơ thật.

Xử lý theo từng từ (không dò chuỗi con) để "vôi" không thành "vợ", "còn" không
thành "con", "bao" không thành "bà". Khi tin nhắn có dấu thì so khớp theo từ có
dấu; tin nhắn gõ không dấu mới dùng bảng không dấu và chỉ nhận khi có ngữ cảnh rõ.
"""

import re
import unicodedata
from typing import Any, Dict, List, Optional


def normalize_text(text: str) -> str:
    normalized = unicodedata.normalize("NFD", text.lower())
    without_marks = "".join(ch for ch in normalized if unicodedata.category(ch) != "Mn")
    return without_marks.replace("đ", "d").replace("Đ", "d")


def _has_vietnamese_marks(text: str) -> bool:
    return normalize_text(text) != text.lower()


# Từ chỉ quan hệ (có dấu) -> (mã quan hệ trong hồ sơ, giới tính suy ra)
_RELATIONS_ACCENTED = {
    "bố": ("FATHER", "MALE"),
    "cha": ("FATHER", "MALE"),
    "ba": ("FATHER", "MALE"),
    "tía": ("FATHER", "MALE"),
    "mẹ": ("MOTHER", "FEMALE"),
    "má": ("MOTHER", "FEMALE"),
    "con": ("CHILD", None),
    "bé": ("CHILD", None),
    "cháu": ("CHILD", None),
    "vợ": ("OTHER", "FEMALE"),
    "chồng": ("OTHER", "MALE"),
    "anh": ("OTHER", "MALE"),
    "chị": ("OTHER", "FEMALE"),
    "em": ("OTHER", None),
    "ông": ("OTHER", "MALE"),
    "bà": ("OTHER", "FEMALE"),
    "cô": ("OTHER", "FEMALE"),
    "dì": ("OTHER", "FEMALE"),
    "chú": ("OTHER", "MALE"),
    "bác": ("OTHER", None),
    "cậu": ("OTHER", "MALE"),
    "mợ": ("OTHER", "FEMALE"),
    "thím": ("OTHER", "FEMALE"),
}

# Gõ không dấu: bỏ các từ quá dễ nhầm ("co" = có, "ma" = mà, "di" = đi, "chu" = chữ...)
_RELATIONS_PLAIN = {
    "bo": ("FATHER", "MALE"),
    "cha": ("FATHER", "MALE"),
    "ba": ("FATHER", "MALE"),
    "tia": ("FATHER", "MALE"),
    "me": ("MOTHER", "FEMALE"),
    "con": ("CHILD", None),
    "be": ("CHILD", None),
    "chau": ("CHILD", None),
    "vo": ("OTHER", "FEMALE"),
    "chong": ("OTHER", "MALE"),
    "anh": ("OTHER", "MALE"),
    "chi": ("OTHER", "FEMALE"),
    "em": ("OTHER", None),
    "ong": ("OTHER", "MALE"),
}

# Các từ hay dùng làm đại từ xưng hô ("cho em" có thể là "cho tôi"): chỉ nhận khi có
# từ sở hữu, hậu tố (trai/gái/họ...), "tên" hoặc tên riêng đi kèm.
_PRONOUN_LIKE = {"anh", "chị", "chi", "em", "cô", "chú", "bác", "cậu", "mợ", "thím", "dì"}

# Từ đứng sau quan hệ để ghép nghĩa: "ông nội", "mẹ chồng", "con gái"...
_MODIFIERS = {
    "nội": "nội", "noi": "nội",
    "ngoại": "ngoại", "ngoai": "ngoại",
    "chồng": "chồng", "chong": "chồng",
    "vợ": "vợ",
    "trai": "trai",
    "gái": "gái", "gai": "gái",
    "ruột": "ruột", "ruot": "ruột",
    "họ": "họ",
    "cả": "cả",
    "út": "út", "ut": "út",
    "rể": "rể", "re": "rể",
    "dâu": "dâu", "dau": "dâu",
}

_GENERIC_PHRASES = {
    ("người", "thân"): "người thân",
    ("người", "nhà"): "người nhà",
    ("người", "khác"): "người khác",
    ("nguoi", "than"): "người thân",
    ("nguoi", "nha"): "người nhà",
    ("nguoi", "khac"): "người khác",
}

_COUNTED_NOUNS = {
    "nguoi", "ngay", "thang", "tuan", "gio", "lan", "cai", "rang", "chiec", "nam", "buoi", "phut", "dua", "be",
}

_TRIGGERS_BEFORE = {"cho", "của", "cua", "giúp", "giup", "hộ", "dùm", "dum", "giùm", "gium"}
_POSSESSIVES = {"tôi", "toi", "mình", "minh", "tui", "tao", "em", "nhà", "nha"}
_NAME_INTRO = {"tên", "ten"}

# Không thể là một phần của tên riêng (gặp thì dừng lấy tên, trừ khi viết hoa)
_NAME_STOP_WORDS = {
    "ma", "kiem", "tra", "xem", "cho", "toi", "minh", "tui", "em", "co", "khong", "da", "dat",
    "lich", "hen", "kham", "nhe", "nha", "a", "oi", "va", "voi", "thi", "o", "duoc", "chua",
    "bi", "nam", "nay", "sinh", "tuoi", "la", "cua", "giup", "di", "roi", "ay", "do",
    "dang", "se", "can", "muon", "hoi", "ho", "luon", "ban", "nhu", "the", "nao", "gi",
    "dau", "rang", "phai", "vay", "sao", "ngay", "gio", "mai", "sang", "chieu", "toi",
}
# Từ viết hoa nhưng vẫn không phải tên (đầu câu sau dấu chấm...)
_NOT_NAME_EVEN_CAPITALIZED = {
    "toi", "minh", "tui", "em", "anh", "chi", "nhe", "nha", "a", "oi", "va", "voi", "thi",
    "la", "cua", "cho", "khong", "co", "da", "dat", "lich", "muon", "can", "ban",
}

MALE_HINTS = {"trai"}
FEMALE_HINTS = {"gái"}

RELATION_LABELS = {
    "SELF": "Bản thân",
    "FATHER": "Bố",
    "MOTHER": "Mẹ",
    "CHILD": "Con",
    "OTHER": "Người thân",
}


def _tokens(text: str) -> List[str]:
    return re.findall(r"\w+", text, flags=re.UNICODE)


def _relation_at(word_lower: str, accented: bool):
    if accented:
        return _RELATIONS_ACCENTED.get(word_lower)
    return _RELATIONS_PLAIN.get(normalize_text(word_lower))


def _collect_name(tokens: List[str], start: int, after_intro: bool) -> Optional[str]:
    """Lấy tên riêng bắt đầu ở vị trí start.

    Sau "tên"/"tên là": nhận cả từ thường cho tới khi gặp từ dừng. Không có "tên"
    (vd. "bé An", "mẹ Lan"): chỉ nhận các từ viết hoa liên tiếp.
    """
    j = start
    if after_intro and j < len(tokens) and normalize_text(tokens[j]) == "la":
        j += 1
    parts: List[str] = []
    while j < len(tokens) and len(parts) < 4:
        tok = tokens[j]
        norm = normalize_text(tok)
        if not tok.isalpha():
            break
        capitalized = tok[:1].isupper()
        if after_intro:
            if norm in _NAME_STOP_WORDS and not capitalized:
                break
        elif not capitalized:
            break
        if capitalized and norm in _NOT_NAME_EVEN_CAPITALIZED and not parts:
            break
        parts.append(tok)
        j += 1
    if not parts:
        return None
    return " ".join(p[:1].upper() + p[1:].lower() for p in parts)


def extract_booking_person(text: str) -> Optional[Dict[str, Any]]:
    """Tìm người khám được nhắc tới trong câu.

    Trả về {"relation", "label", "name", "gender", "generic"} hoặc None.
    - relation: FATHER / MOTHER / CHILD / OTHER (theo enum hồ sơ bệnh nhân)
    - label: cách gọi để trả lời lại khách ("mẹ", "ông nội", "con gái"...)
    - generic: True khi khách chỉ nói chung chung "người thân", "người nhà"
    """
    if not text:
        return None
    tokens = _tokens(text)
    lowers = [t.lower() for t in tokens]
    accented = _has_vietnamese_marks(text)

    for i, word in enumerate(lowers):
        # "người thân" / "người nhà" / "người khác"
        if i + 1 < len(lowers):
            phrase = _GENERIC_PHRASES.get((word if accented else normalize_text(word), lowers[i + 1] if accented else normalize_text(lowers[i + 1])))
            if phrase:
                return {"relation": "OTHER", "label": phrase, "name": None, "gender": None, "generic": True}

        relation = _relation_at(word, accented)
        if not relation:
            continue
        code, gender = relation
        base_label = word if accented else {
            "bo": "bố", "me": "mẹ", "be": "bé", "chau": "cháu", "vo": "vợ", "chong": "chồng",
            "chi": "chị", "ong": "ông", "tia": "tía",
        }.get(normalize_text(word), word)

        next_plain = normalize_text(lowers[i + 1]) if i + 1 < len(lowers) else ""
        # "bác sĩ" không phải người thân; "ba người/ba ngày" là số đếm; "con răng" là loại từ
        if next_plain == "si":
            continue
        if normalize_text(word) == "ba" and next_plain in _COUNTED_NOUNS:
            continue
        if normalize_text(word) == "con" and next_plain in {"rang", "sau"}:
            continue

        j = i + 1
        modifier = None
        if j < len(lowers) and lowers[j] in _MODIFIERS and not (
            # "vợ chồng", "bố mẹ" là hai người, không phải một quan hệ ghép
            code in ("OTHER",) and word in ("vợ", "chồng", "vo", "chong") and lowers[j] in ("vợ", "chồng", "chong")
        ):
            modifier = _MODIFIERS[lowers[j]]
            j += 1

        has_trigger = i > 0 and lowers[i - 1] in _TRIGGERS_BEFORE
        k = j
        if k < len(lowers) and lowers[k] in ("của", "cua"):
            k += 1
        has_possessive = False
        while k < len(lowers) and lowers[k] in _POSSESSIVES:
            has_possessive = True
            k += 1

        name = None
        if k < len(lowers) and lowers[k] in _NAME_INTRO:
            name = _collect_name(tokens, k + 1, after_intro=True)
        elif not has_possessive:
            name = _collect_name(tokens, j, after_intro=False)

        age_follows = j < len(tokens) and tokens[j].isdigit()
        strong_context = has_possessive or bool(name) or (modifier is not None)
        if word in _PRONOUN_LIKE or normalize_text(word) in {"anh", "chi", "em"}:
            if not strong_context:
                continue
        elif not (has_trigger or strong_context or (code == "CHILD" and age_follows)):
            continue

        label = base_label if not modifier else f"{base_label} {modifier}"
        # Quan hệ bên nội/ngoại, bên vợ/chồng hoặc dâu rể -> người thân khác
        if modifier in ("nội", "ngoại", "chồng", "vợ", "rể", "dâu", "họ"):
            code = "OTHER"
        if modifier == "trai":
            gender = "MALE"
        elif modifier == "gái":
            gender = "FEMALE"
        if modifier == "rể":
            gender = "MALE"
        elif modifier == "dâu":
            gender = "FEMALE"

        return {"relation": code, "label": label, "name": name, "gender": gender, "generic": False}
    return None


def _name_words(value: Any) -> str:
    return " ".join(normalize_text(str(value or "")).split())


def match_profiles_for_person(
    person: Dict[str, Any], patients: List[Dict[str, Any]]
) -> List[Dict[str, Any]]:
    """Hồ sơ khớp người được nhắc tới: theo tên (trọn từ), không có tên thì theo quan hệ.

    Quan hệ chung chung (OTHER: vợ, ông, anh...) không đủ để tự chọn hồ sơ.
    """
    return split_profile_matches(person, patients)[0]


def split_profile_matches(
    person: Dict[str, Any], patients: List[Dict[str, Any]]
) -> "tuple[List[Dict[str, Any]], List[Dict[str, Any]]]":
    """(khớp chắc chắn, khớp tên nhưng lệch quan hệ).

    "con gái tên Hoa" và hồ sơ "Lê Thị Hoa (Người thân)": trùng tên nhưng quan hệ
    khác, nên không tự chọn mà hỏi lại khách.
    """
    name = person.get("name")
    relation = person.get("relation")
    specific = relation in ("FATHER", "MOTHER", "CHILD")
    if name:
        wanted = _name_words(name)
        by_name = [p for p in patients if f" {wanted} " in f" {_name_words(p.get('fullName'))} "]
        if not specific:
            return by_name, []
        sure = [p for p in by_name if p.get("relationship") == relation]
        loose = [p for p in by_name if p.get("relationship") != relation]
        return sure, loose
    if specific:
        return [p for p in patients if p.get("relationship") == relation], []
    return [], []


def person_subject(person: Dict[str, Any]) -> str:
    """Cách gọi người được nhắc tới trong câu trả lời: "mẹ", "bé An", "mẹ (tên Lan)"."""
    label = person.get("label") or "người thân"
    name = person.get("name")
    if not name:
        return label
    if label in ("bé", "con", "cháu"):
        return f"{label} {name}"
    return f"{label} tên {name}"


def format_profile_list(patients: List[Dict[str, Any]]) -> str:
    lines = []
    for patient in patients:
        label = "Chủ tài khoản" if patient.get("isPrimary") else RELATION_LABELS.get(
            str(patient.get("relationship") or ""), "Người thân"
        )
        name = patient.get("fullName") or patient.get("patientCode") or "Hồ sơ"
        lines.append(f"• {name} ({label})")
    return "\n".join(lines)
