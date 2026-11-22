"""RAG tối giản: knowledge JSONL + token-overlap search.

# ponytail: lexical overlap đủ khi KB nhỏ; đổi sang embedding khi chunk >~500 hoặc recall kém.
"""

from __future__ import annotations

import json
import math
import re
import unicodedata
from functools import lru_cache
from pathlib import Path
from typing import Iterable

_DATA = Path(__file__).resolve().parent.parent.parent / "data" / "knowledge.jsonl"
_TOKEN = re.compile(r"[a-zA-Zà-ỹÀ-Ỹđ0-9]+", re.UNICODE)

# Từ hỏi/đệm phổ biến: giữ lại sẽ làm câu hỏi khớp nhầm mọi đoạn kiến thức.
_STOPWORDS_ACCENTED = {
    "có", "không", "là", "gì", "tôi", "mình", "bạn", "cho", "và", "của", "thì",
    "được", "nào", "nhé", "ạ", "ơi", "em", "anh", "chị", "thế", "này", "đó",
    "những", "các", "một", "với", "khi", "muốn", "hỏi", "vậy", "bị", "nha",
    "nhỉ", "sao", "ở", "đâu", "bao", "nhiêu", "mà", "rồi", "để", "hay",
    "hoặc", "thể", "nên", "làm", "như", "biết", "giúp", "xin", "dạ",
}
# Bản không dấu: chỉ những từ không bị trùng nghĩa quan trọng (vd "dau" = đau, "the" = thẻ).
_STOPWORDS_PLAIN = {
    "co", "khong", "la", "gi", "toi", "minh", "cho", "va", "duoc", "nao",
    "nhe", "nay", "nhung", "cac", "mot", "voi", "khi", "muon", "hoi", "vay",
    "bi", "nha", "sao", "bao", "nhieu", "thi", "de", "hay", "lam", "nhu",
    "biet", "giup", "xin",
}


def _strip_accents(text: str) -> str:
    normalized = unicodedata.normalize("NFD", text)
    stripped = "".join(ch for ch in normalized if unicodedata.category(ch) != "Mn")
    return stripped.replace("đ", "d").replace("Đ", "D")


# Cụm từ không ghép qua dấu câu: "giá, bảng giá" không tạo cặp "giá_bảng"
_SEGMENT = re.compile(r"[,.;:!?()\[\]\n/|–]+")
# Cặp từ chưa từng xuất hiện trong kho: trọng số vừa phải để câu hỏi ngoài kiến thức
# ("giờ làm việc", "địa chỉ ở đâu") không bị kéo về đoạn chỉ trùng một từ đơn.
_UNSEEN_BIGRAM_WEIGHT = 2.0


def _is_stop(token: str) -> bool:
    stop = _STOPWORDS_PLAIN if _strip_accents(token) == token else _STOPWORDS_ACCENTED
    return token in stop


def _segment_tokens(text: str) -> list[list[str]]:
    return [
        [raw.lower() for raw in _TOKEN.findall(segment)]
        for segment in _SEGMENT.split(unicodedata.normalize("NFC", text))
    ]


def _query_terms(text: str) -> tuple[set[str], set[str]]:
    """(từ đơn, cặp từ liền nhau) của câu hỏi; giữ nguyên dấu như người dùng gõ, bỏ từ đệm.

    Tiếng Việt ghép âm tiết thành từ ("địa chỉ", "chảy máu", "bác sĩ") nên khớp theo
    cặp từ giúp phân biệt "chỉ nha khoa" với "địa chỉ".
    """
    unigrams: set[str] = set()
    bigrams: set[str] = set()
    for tokens in _segment_tokens(text):
        unigrams.update(t for t in tokens if len(t) > 1 and not _is_stop(t))
        bigrams.update(
            f"{a}_{b}" for a, b in zip(tokens, tokens[1:]) if not (_is_stop(a) and _is_stop(b))
        )
    return unigrams, bigrams


def _tokens(text: str) -> set[str]:
    """Từ đơn của câu hỏi (bỏ từ đệm)."""
    return _query_terms(text)[0]


def _doc_tokens(text: str) -> set[str]:
    """Từ đơn + cặp từ của tài liệu, cả bản có dấu và không dấu: câu có dấu khớp chính
    xác ("mở" không trùng "mô"), câu gõ không dấu vẫn khớp được."""
    out: set[str] = set()
    for tokens in _segment_tokens(text):
        for token in tokens:
            if len(token) > 1:
                out.add(token)
                out.add(_strip_accents(token))
        for a, b in zip(tokens, tokens[1:]):
            out.add(f"{a}_{b}")
            out.add(f"{_strip_accents(a)}_{_strip_accents(b)}")
    return out


@lru_cache(maxsize=1)
def _load_chunks() -> tuple[dict, ...]:
    if not _DATA.is_file():
        return ()
    chunks: list[dict] = []
    for line in _DATA.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        chunks.append(json.loads(line))
    return tuple(chunks)


@lru_cache(maxsize=1)
def _index() -> tuple[tuple[dict, frozenset, frozenset], ...]:
    """(chunk, token của nội dung+tag, token của tag) cho từng chunk."""
    out = []
    for ch in _load_chunks():
        tag_tokens = frozenset(_doc_tokens(", ".join(ch.get("tags") or [])))
        out.append((ch, frozenset(_doc_tokens(ch.get("text") or "")) | tag_tokens, tag_tokens))
    return tuple(out)


@lru_cache(maxsize=1)
def _idf() -> dict[str, float]:
    """Từ càng hiếm trong kho càng có trọng số cao: "răng", "lịch", "bác sĩ" xuất hiện
    khắp nơi nên gần như không tự kéo một đoạn lên được."""
    index = _index()
    total = len(index)
    df: dict[str, int] = {}
    for _, tokens, _ in index:
        for token in tokens:
            df[token] = df.get(token, 0) + 1
    return {token: math.log((total + 1) / (count + 1)) + 1.0 for token, count in df.items()}


def _weight(token: str, idf: dict[str, float], unseen: float) -> float:
    return idf.get(token, idf.get(_strip_accents(token), unseen))


def retrieve(
    query: str,
    top_k: int = 4,
    min_score: float = 0.33,
    audience: str | None = None,
    exclude_sources: Iterable[str] = (),
) -> list[dict]:
    """Trả về các chunk liên quan nhất.

    score = tổng IDF của từ/cặp từ trùng / tổng IDF của câu hỏi (+ thưởng nhẹ khi trùng tag).
    Từ không có trong kho vẫn tính vào mẫu số, nên câu hỏi ngoài kiến thức (vd. "chủ nhật có
    mở cửa không") không kéo về các đoạn chỉ trùng một từ phụ.
    audience="patient" bỏ các chunk chỉ dành cho nhân viên (đơn thuốc, mẫu HSBA...).
    """
    unigrams, bigrams = _query_terms(query)
    if not unigrams:
        return []
    idf = _idf()
    unseen = math.log(len(_index()) + 1) + 1.0
    weights = {token: _weight(token, idf, unseen) for token in unigrams}
    weights.update({pair: _weight(pair, idf, _UNSEEN_BIGRAM_WEIGHT) for pair in bigrams})
    total = sum(weights.values())
    excluded = set(exclude_sources)
    scored: list[tuple[float, dict]] = []
    for ch, tokens, tag_tokens in _index():
        if audience and ch.get("audience", "all") not in ("all", audience):
            continue
        if ch.get("source") in excluded:
            continue
        matched = sum(w for t, w in weights.items() if t in tokens)
        if not matched:
            continue
        tag_matched = sum(w for t, w in weights.items() if t in tag_tokens)
        score = matched / total + 0.15 * (tag_matched / total)
        if score >= min_score:
            scored.append((score, ch))
    if not scored:
        return []
    scored.sort(key=lambda x: x[0], reverse=True)
    # Bỏ các đoạn kém hơn hẳn đoạn tốt nhất (chỉ trùng vài từ phụ)
    cutoff = scored[0][0] * 0.5
    return [c for score, c in scored[:top_k] if score >= cutoff]


def format_context(chunks: list[dict]) -> str:
    if not chunks:
        return ""
    lines = []
    for i, ch in enumerate(chunks, 1):
        src = ch.get("source") or "kb"
        lines.append(f"[{i}|{src}] {ch.get('text', '').strip()}")
    return "\n".join(lines)


def build_rag_block(
    query: str,
    top_k: int = 4,
    audience: str | None = None,
    exclude_sources: Iterable[str] = (),
) -> str:
    ctx = format_context(
        retrieve(
            query,
            top_k=top_k,
            audience=audience,
            exclude_sources=exclude_sources,
        )
    )
    if not ctx:
        return ""
    return (
        "Kiến thức phòng khám (chỉ dùng nếu liên quan; không bịa ngoài đoạn này):\n"
        f"{ctx}"
    )
