"""Local voice/text nutrition parsing backed by the user's catalog and STT service."""

from __future__ import annotations

import logging
import re
import threading
import time
from dataclasses import dataclass

import httpx
from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.core.config import STT_TIMEOUT_SECONDS, STT_URL
from app.services.voice_gemini import FoodMention
from app.models.models import (
    CatalogItem,
    FoodAlias,
    FoodTranslation,
    MealEntry,
    PersonalFood,
    User,
)

logger = logging.getLogger(__name__)

MAX_AUDIO_BYTES = 1_500_000
CATALOG_CACHE_TTL_SECONDS = 86400.0

_MEAL_SECTION_RE = re.compile(
    r"(?:^|(?<=[\s,;.!?]))"
    r"(?:(?:на|к|в|за|for|at)\s+)?"
    r"("
    r"завтрак[аеу]?|позавтракал[аи]?|сніданок|сніданку|поснідав(?:ла)?|утром|зранку|breakfast|"
    r"обед[аеу]?|пообедал[аи]?|обід[уа]?|пообідав(?:ла)?|lunch|"
    r"ужин[аеу]?|поужинал[аи]?|вечер[юяі]|повечеряв(?:ла)?|вечером|ввечері|dinner|"
    r"перекус[аеу]?|перекусил[аи]?|перекусив(?:ла)?|полдник[аеу]?|snack"
    r")\b"
    r"[\s:,-]*",
    re.I,
)

_MEAL_TOKEN_TO_TYPE: dict[str, str] = {}
for _mt, _stems in (
    ("breakfast", ("завтрак", "позавтрак", "снідан", "поснід", "утром", "зранку", "breakfast")),
    ("lunch", ("обед", "пообед", "обід", "пообід", "lunch")),
    ("dinner", ("ужин", "поужин", "вечер", "повечер", "ввечер", "dinner")),
    ("snack", ("перекус", "полдник", "snack")),
):
    for _s in _stems:
        _MEAL_TOKEN_TO_TYPE[_s] = _mt

_FILLER_RE = re.compile(
    r"\b(?:я|сегодня|съел[аи]?|поел[аи]?|покушал[аи]?|скушал[аи]?|выпил[аи]?|попил[аи]?|"
    r"добавь|запиши|посчитай|ещё|еще|потом|затем|примерно|около|где-то|просто|"
    r"сьогодні|з'?їв|з'?їла|випив|випила|додай|i|ate|had|drank|log|add)\b",
    re.I,
)

_EDGE_CONJUNCTIONS_RE = re.compile(
    r"^(?:[\s,;:.+\-]+|(?:а|и|і|та|но|потом|затем|ещё|еще|также|а\s+также|then|and|plus)\b[\s,;:.+\-]*)+"
    r"|(?:[\s,;:.+\-]+|\b(?:а|и|і|та|но|потом|затем|ещё|еще|также|а\s+также|then|and|plus)\s*)+$",
    re.I,
)

_WATER_NOUN = r"(?:вод(?:ы|у|а|и|ички|ичку)|water)"
_VOL_L_UNIT = r"(?:л|литр[аові]*|літр[аиіові]*|l|liter[s]?)"
_VOL_ML_UNIT = r"(?:мл|миллилитр[аові]*|мілілітр[аиіові]*|ml|milliliter[s]?)"
_GLASS_UNIT = r"(?:стакан(?:чик)?[аові]*|склянк[аиуі]|кружк[аиуі]|чашк[аиуі]|glass(?:es)?|cup[s]?)"
_BOTTLE_UNIT = r"(?:бутылк[аиу]|пляшк[аиу]|bottle[s]?)"

_WATER_PATTERNS: tuple[tuple[re.Pattern[str], int | None], ...] = (
    (re.compile(rf"(\d+(?:[.,]\d+)?)\s*{_VOL_L_UNIT}\s+{_WATER_NOUN}\b", re.I), 1000),
    (re.compile(rf"(\d+(?:[.,]\d+)?)\s*{_VOL_ML_UNIT}\s+{_WATER_NOUN}\b", re.I), 1),
    (re.compile(rf"\b{_WATER_NOUN}\s+(\d+(?:[.,]\d+)?)\s*{_VOL_L_UNIT}\b", re.I), 1000),
    (re.compile(rf"\b{_WATER_NOUN}\s+(\d+(?:[.,]\d+)?)\s*{_VOL_ML_UNIT}\b", re.I), 1),
    (re.compile(rf"(?:(\d+(?:[.,]\d+)?)\s*)?{_GLASS_UNIT}\s+{_WATER_NOUN}\b", re.I), 250),
    (re.compile(rf"\b{_WATER_NOUN}\s+(?:(\d+(?:[.,]\d+)?)\s*)?{_GLASS_UNIT}\b", re.I), 250),
    (re.compile(rf"(?:(\d+(?:[.,]\d+)?)\s*)?{_BOTTLE_UNIT}\s+{_WATER_NOUN}\b", re.I), 500),
    (re.compile(rf"\b{_WATER_NOUN}\s+(?:(\d+(?:[.,]\d+)?)\s*)?{_BOTTLE_UNIT}\b", re.I), 500),
)

_COMPOUND_REPLACEMENTS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(?:пол[\s\-]?кило(?:грамм[аові]*)?|пів[\s\-]?кіло(?:грам[аиіові]*)?)\b", re.I), "500 г"),
    (re.compile(r"\b(?:пол[\s\-]?литр[аові]?|пів[\s\-]?літр[аиіові]?)\b", re.I), "500 мл"),
    (re.compile(r"\b(?:пол[\s\-]?стакан(?:чик)?[аові]*|пів[\s\-]?склянк[аиуі])\b", re.I), "0.5 стакана"),
    (re.compile(r"\b(?:пол[\s\-]?(?:кружк|чашк)[аиуі]|пів[\s\-]?(?:кружк|чашк)[аиуі])\b", re.I), "0.5 кружки"),
    (re.compile(r"\b(?:пол[\s\-]?бутылк[аиу]|пів[\s\-]?пляшк[аиу])\b", re.I), "0.5 бутылки"),
    (re.compile(r"\b(?:пол[\s\-]?(?:тарелк|порци)[аиуяюі]|пів[\s\-]?порці[їюяі])\b", re.I), "0.5 порции"),
)

# Spoken cardinal numbers mapped to (numeric_value, magnitude_scale).
# Scales: 1000=thousands, 100=hundreds, 20=tens (20..90), 1=units/teens (0..19), 0=fractional (0.5).
_SPOKEN_NUMBERS: dict[str, tuple[float, int]] = {
    # Zero / Fractional / special
    "ноль": (0.0, 1), "нуль": (0.0, 1), "zero": (0.0, 1),
    "пол": (0.5, 0), "пів": (0.5, 0), "половина": (0.5, 0), "половину": (0.5, 0), "half": (0.5, 0),
    "полтора": (1.5, 1), "полторы": (1.5, 1), "півтора": (1.5, 1), "півтори": (1.5, 1),
    "пару": (2.0, 1), "пара": (2.0, 1), "парочку": (2.0, 1),
    # Units (RU/UK/EN)
    "один": (1.0, 1), "одна": (1.0, 1), "одну": (1.0, 1), "одного": (1.0, 1), "одно": (1.0, 1), "одне": (1.0, 1), "one": (1.0, 1),
    "два": (2.0, 1), "две": (2.0, 1), "дві": (2.0, 1), "двух": (2.0, 1), "two": (2.0, 1),
    "три": (3.0, 1), "трёх": (3.0, 1), "трех": (3.0, 1), "three": (3.0, 1),
    "четыре": (4.0, 1), "чотири": (4.0, 1), "четырёх": (4.0, 1), "four": (4.0, 1),
    "пять": (5.0, 1), "п'ять": (5.0, 1), "пяти": (5.0, 1), "five": (5.0, 1),
    "шесть": (6.0, 1), "шість": (6.0, 1), "six": (6.0, 1),
    "семь": (7.0, 1), "сім": (7.0, 1), "seven": (7.0, 1),
    "восемь": (8.0, 1), "вісім": (8.0, 1), "eight": (8.0, 1),
    "девять": (9.0, 1), "дев'ять": (9.0, 1), "nine": (9.0, 1),
    # Teens (RU/UK/EN)
    "десять": (10.0, 1), "ten": (10.0, 1),
    "одиннадцать": (11.0, 1), "одинадцять": (11.0, 1), "eleven": (11.0, 1),
    "двенадцать": (12.0, 1), "дванадцять": (12.0, 1), "twelve": (12.0, 1),
    "тринадцать": (13.0, 1), "тринадцять": (13.0, 1), "thirteen": (13.0, 1),
    "четырнадцать": (14.0, 1), "чотирнадцять": (14.0, 1), "fourteen": (14.0, 1),
    "пятнадцать": (15.0, 1), "п'ятнадцять": (15.0, 1), "fifteen": (15.0, 1),
    "шестнадцать": (16.0, 1), "шістнадцять": (16.0, 1), "sixteen": (16.0, 1),
    "семнадцать": (17.0, 1), "сімнадцять": (17.0, 1), "seventeen": (17.0, 1),
    "восемнадцать": (18.0, 1), "вісімнадцять": (18.0, 1), "eighteen": (18.0, 1),
    "девятнадцать": (19.0, 1), "дев'ятнадцять": (19.0, 1), "nineteen": (19.0, 1),
    # Tens (RU/UK/EN)
    "двадцать": (20.0, 20), "двадцять": (20.0, 20), "twenty": (20.0, 20),
    "тридцать": (30.0, 20), "тридцять": (30.0, 20), "thirty": (30.0, 20),
    "сорок": (40.0, 20), "forty": (40.0, 20),
    "пятьдесят": (50.0, 20), "п'ятдесят": (50.0, 20), "fifty": (50.0, 20),
    "шестьдесят": (60.0, 20), "шістдесят": (60.0, 20), "sixty": (60.0, 20),
    "семьдесят": (70.0, 20), "сімдесят": (70.0, 20), "seventy": (70.0, 20),
    "восемьдесят": (80.0, 20), "вісімдесят": (80.0, 20), "eighty": (80.0, 20),
    "девяносто": (90.0, 20), "дев'яносто": (90.0, 20), "ninety": (90.0, 20),
    # Hundreds (RU/UK)
    "сто": (100.0, 100), "сотня": (100.0, 100), "сотню": (100.0, 100),
    "двести": (200.0, 100), "двісті": (200.0, 100),
    "триста": (300.0, 100),
    "четыреста": (400.0, 100), "чотириста": (400.0, 100),
    "пятьсот": (500.0, 100), "п'ятсот": (500.0, 100),
    "шестьсот": (600.0, 100), "шістсот": (600.0, 100),
    "семьсот": (700.0, 100), "сімсот": (700.0, 100),
    "восемьсот": (800.0, 100), "вісімсот": (800.0, 100),
    "девятьсот": (900.0, 100), "дев'ятсот": (900.0, 100),
    # Thousands (RU/UK/EN)
    "тысяча": (1000.0, 1000), "тысячу": (1000.0, 1000), "тысячи": (1000.0, 1000),
    "тисяча": (1000.0, 1000), "тисячу": (1000.0, 1000), "тисячі": (1000.0, 1000),
    "thousand": (1000.0, 1000),
    "hundred": (100.0, 100),
}

_NUMBER_WORDS: dict[str, float] = {k: v[0] for k, v in _SPOKEN_NUMBERS.items()}
_WORD_OR_NUM_TOKEN_RE = re.compile(r"[a-zа-яіїєґё'’]+|\d+(?:[.,]\d+)?", re.I)
_TRAILING_HALF_RE = re.compile(r"^(\s+(?:с\s+половиной|з\s+половиною|and\s+a\s+half))\b", re.I)

# Approximate default weight when user specifies pieces (e.g. "2 яйца", "банан").
_UNIT_WEIGHT_HINTS: tuple[tuple[str, int], ...] = (
    ("яйц", 55),
    ("яєц", 55),
    ("яиц", 55),
    ("egg", 55),
    ("банан", 120),
    ("banan", 120),
    ("яблок", 150),
    ("яблук", 150),
    ("груш", 150),
    ("pear", 150),
    ("appl", 150),
    ("апельсин", 150),
    ("киви", 75),
    ("ківі", 75),
    ("помидор", 120),
    ("помідор", 120),
    ("томат", 120),
    ("огур", 100),
    ("огір", 100),
    ("хлеб", 30),
    ("хліб", 30),
    ("тост", 30),
    ("сырник", 60),
    ("сирник", 60),
    ("котлет", 90),
    ("печень", 20),
    ("булочк", 70),
)

_UNIT_QTY_RE = re.compile(
    r"(?<!\w)(?:(\d+(?:[.,]\d+)?)|(" + "|".join(re.escape(w) for w in _NUMBER_WORDS) + r"))\s*"
    r"(кг|kg|килограмм[аові]*|кілограм[аиіові]*|гр\.?|грамм[аові]*|грам[аиіові]*|г|g|"
    r"л|литр[аові]*|літр[аиіові]*|liter[s]?|l|мл|миллилитр[аові]*|мілілітр[аиіові]*|milliliter[s]?|ml|"
    r"шт\.?|штук[аиі]?|pcs?|кусок|куска|ломтик[а]?|ложк[аиуі]|ст\.?\s*л\.?|ч\.?\s*л\.?|"
    r"стакан(?:чик)?[аові]*|склянк[аиуі]|кружк[аиуі]|чашк[аиуі]|cup[s]?|"
    r"бутылк[аиу]|пляшк[аиу]|bottle[s]?|тарелк[аиу]|тарілк[аиу]|порци[яюи]|порці[яюї]|serving)(?!\w)",
    re.I,
)

_BARE_QTY_RE = re.compile(
    r"^\s*(?:(\d+(?:[.,]\d+)?)|(" + "|".join(re.escape(w) for w in _NUMBER_WORDS) + r"))\s+",
    re.I,
)

_SPLIT_RE = re.compile(r"(?:(?<!\d),(?!\d)|[;+])+|\s+(?:и|та|і|а\s+также|plus|and)\s+", re.I)


@dataclass(frozen=True, slots=True)
class _TokenizedText:
    text: str
    tokens: tuple[str, ...]
    token_set: frozenset[str]
    percentages: frozenset[str]


@dataclass(frozen=True)
class _Candidate:
    name: str
    tokenized_texts: tuple[_TokenizedText, ...]
    kcal: float
    protein: float | None
    carbs: float | None
    fat: float | None
    serving_size: float
    source: str


@dataclass
class _CatalogCacheEntry:
    expires_at: float
    candidates: tuple[_Candidate, ...]
    token_index: dict[str, tuple[int, ...]]


_catalog_cache_lock = threading.Lock()
_catalog_build_locks: dict[tuple[int, str], threading.Lock] = {}
_catalog_cache: dict[tuple[int, str], _CatalogCacheEntry] = {}


def invalidate_catalog_cache() -> None:
    """Clear the shared in-memory catalog cache (e.g. after catalog imports/edits)."""
    with _catalog_cache_lock:
        _catalog_cache.clear()


def _build_tokenized_texts(raw_texts: list[str]) -> tuple[_TokenizedText, ...]:
    seen: set[str] = set()
    out: list[_TokenizedText] = []
    for raw in raw_texts:
        s_low = (raw or "").lower().strip()
        if not s_low or s_low in seen:
            continue
        seen.add(s_low)
        tokens = tuple(_tokenize(s_low))
        if tokens:
            out.append(
                _TokenizedText(
                    text=s_low,
                    tokens=tokens,
                    token_set=frozenset(tokens),
                    percentages=frozenset(_extract_percentages(s_low)),
                )
            )
    return tuple(out)


def _index_key(token: str) -> str:
    return token[:3] if len(token) >= 3 else token


def _choose_catalog_display(
    name: str,
    name_ru: str | None,
    name_uk: str | None,
    translations: list[tuple[str, str | None, str | None, str | None]],
    lang: str,
) -> str:
    target = "uk" if lang.startswith("uk") else ("ru" if lang.startswith("ru") else "en")
    best_verified: str | None = None
    best_machine: str | None = None
    for tr_name, tr_lang, review_status, translation_status in translations:
        if not tr_name or (tr_lang or "").lower() != target:
            continue
        if (review_status or "").lower() == "approved" and (translation_status or "").lower() != "machine":
            best_verified = tr_name
            break
        if best_machine is None:
            best_machine = tr_name
    if best_verified:
        return best_verified
    if target == "uk" and name_uk:
        return name_uk
    if target == "ru" and name_ru:
        return name_ru
    if best_machine:
        return best_machine
    return name_ru or name_uk or name


def _normalize_word(word: str) -> str:
    w = word.lower().replace("ё", "е").strip(".,!?:;()[]{}\"'`’")
    if w in {"яйцо", "яйце", "яйца", "яйця", "яиц", "яєць"}:
        return "яйц"
    # Minimal Cyrillic/Latin stemming for common food inflections.
    for suffix in (
        "ового", "евого", "ной", "ную", "ного", "ным", "ными", "ные", "ая", "яя",
        "ого", "его", "ому", "ему", "ями", "ами", "ов", "ев", "ия", "ие",
        "ый", "ий", "ой", "ы", "и", "а", "я", "у", "ю", "е", "о", "s",
    ):
        if len(w) > len(suffix) + 3 and w.endswith(suffix):
            return w[: -len(suffix)]
    return w


_FAT_QUALIFIER_COMMA_RE = re.compile(
    r"\s*(?:(?<!\d),|,(?!\d))\s*(?=(?:\d+(?:[.,]\d+)?\s*(?:%|процент[аові]*\b)(?:\s+жир[а-яіїєґ]*\b)?|"
    r"\d+(?:[.,]\d+)?\s*жир[а-яіїєґ]*\b|"
    r"(?:обезжирен[а-яёіїєґ]*|знежирен[а-яіїєґ]*|нежирн[а-яёіїєґ]*)\b))",
    re.I,
)
_BARE_FAT_PCT_RE = re.compile(r"\b(\d+(?:[.,]\d+)?)\s+(жир(?:а|ности|ності)?)\b", re.I)
_PCT_RE = re.compile(r"(\d+(?:[.,]\d+)?)\s*%")


def _tokenize(text: str) -> list[str]:
    return [
        t
        for t in (_normalize_word(part) for part in re.findall(r"[a-zа-яіїєґё0-9']+", text.lower()))
        if len(t) >= 2 or t.isdigit()
    ]


def _format_number(value: float) -> str:
    if value == int(value):
        return str(int(value))
    return f"{value:g}"


def _normalize_spoken_numbers(text: str) -> str:
    """Convert compound half-units and spoken cardinal numbers (RU/UK/EN) to digits."""
    result = text.replace("’", "'").replace("ʼ", "'")
    for pattern, replacement in _COMPOUND_REPLACEMENTS:
        result = pattern.sub(replacement, result)

    tokens = list(_WORD_OR_NUM_TOKEN_RE.finditer(result))
    if not tokens:
        return result

    out: list[str] = []
    pos = 0
    i = 0
    n = len(tokens)
    while i < n:
        tok = tokens[i]
        raw_word = tok.group(0)
        key = raw_word.lower().replace("’", "'")
        if key not in _SPOKEN_NUMBERS:
            i += 1
            continue

        start = tok.start()
        end = tok.end()
        val, prev_scale = _SPOKEN_NUMBERS[key]
        total = val
        j = i + 1
        while j < n:
            next_tok = tokens[j]
            gap = result[end : next_tok.start()]
            # Only combine adjacent words separated by whitespace or a single hyphen.
            if not gap or not re.fullmatch(r"[\s\-]+", gap):
                break
            next_key = next_tok.group(0).lower().replace("’", "'")
            entry = _SPOKEN_NUMBERS.get(next_key)
            if entry is None:
                break
            n_val, n_scale = entry
            if n_scale in (100, 1000) and prev_scale < n_scale and total < n_scale:
                # English-style multipliers like "two hundred", "five thousand".
                total *= n_val
                prev_scale = n_scale
            elif n_scale < prev_scale and n_scale > 0:
                total += n_val
                prev_scale = n_scale
            else:
                break
            end = next_tok.end()
            j += 1

        half_match = _TRAILING_HALF_RE.match(result[end:])
        if half_match:
            total += 0.5
            end += half_match.end()

        out.append(result[pos:start])
        out.append(_format_number(total))
        pos = end
        i = j

    out.append(result[pos:])
    return re.sub(
        r"(\d+(?:[.,]\d+)?)\s*(?:відсот(?:ок|ки|ків)|процент(?:а|ов)?|percent)\b",
        r"\1%", "".join(out), flags=re.I,
    )


def _meal_type_for_token(token: str) -> str | None:
    low = token.lower().replace("ё", "е")
    for stem, meal_type in _MEAL_TOKEN_TO_TYPE.items():
        if low.startswith(stem):
            return meal_type
    return None


def _trim_segment(text: str) -> str:
    cleaned = _EDGE_CONJUNCTIONS_RE.sub("", text).strip()
    return cleaned


def _split_by_meal_sections(text: str) -> list[tuple[str | None, str]]:
    """Split text into (meal_type, segment_text) sections by meal markers."""
    matches = list(_MEAL_SECTION_RE.finditer(text))
    if not matches:
        return [(None, text)]

    if len(matches) == 1:
        m = matches[0]
        after = text[m.end() :]
        before = text[: m.start()]
        meal_type = _meal_type_for_token(m.group(1))
        # Trailing marker like "200 г творога и банан на завтрак"
        if not re.search(r"[a-zа-яіїєґё0-9]", after, re.I):
            cleaned_before = _trim_segment(before)
            return [(meal_type, cleaned_before)] if cleaned_before else []

    sections: list[tuple[str | None, str]] = []
    first_before = _trim_segment(text[: matches[0].start()])
    if first_before:
        sections.append((None, first_before))

    for idx, m in enumerate(matches):
        seg_end = matches[idx + 1].start() if idx + 1 < len(matches) else len(text)
        seg_text = _trim_segment(text[m.end() : seg_end])
        if seg_text:
            sections.append((_meal_type_for_token(m.group(1)), seg_text))

    return sections


def _extract_water_ml(text: str) -> tuple[int, str]:
    total = 0
    cleaned = text
    for pattern, multiplier in _WATER_PATTERNS:
        while True:
            match = pattern.search(cleaned)
            if not match:
                break
            raw = (match.group(1) or "1").lower().replace(",", ".")
            qty = _NUMBER_WORDS.get(raw)
            if qty is None:
                try:
                    qty = float(raw)
                except ValueError:
                    qty = 1.0
            factor = 250 if multiplier is None else multiplier
            total += int(round(qty * factor))
            cleaned = cleaned[: match.start()] + " " + cleaned[match.end() :]
    return min(5000, total), cleaned


def _default_piece_grams(query: str, fallback: float = 100.0) -> int:
    lower = query.lower()
    for needle, grams in _UNIT_WEIGHT_HINTS:
        if needle in lower:
            return grams
    return max(1, int(round(fallback)))


def _parse_clause(raw_clause: str) -> tuple[str, int | None, bool]:
    """Return (food_query, explicit_grams_or_none, is_piece_count)."""
    clause = _FILLER_RE.sub(" ", raw_clause).strip()
    clause = re.sub(r"\s+", " ", clause).strip(" .:-")
    if not clause:
        return "", None, False

    qty_match = _UNIT_QTY_RE.search(clause)
    if qty_match:
        num_raw = (qty_match.group(1) or qty_match.group(2) or "1").lower().replace(",", ".")
        qty = _NUMBER_WORDS.get(num_raw)
        if qty is None:
            qty = float(num_raw)
        unit = qty_match.group(3).lower().replace(" ", "").rstrip(".")
        rest = (clause[: qty_match.start()] + " " + clause[qty_match.end() :]).strip()
        rest = re.sub(r"\s+", " ", rest).strip(" .:-")
        if (
            unit in {"кг", "kg", "л", "l"}
            or unit.startswith(("литр", "літр", "liter", "килограмм", "кілограм"))
        ):
            return rest, max(1, min(10000, int(round(qty * 1000)))), False
        if (
            unit in {"г", "g", "гр", "мл", "ml"}
            or unit.startswith(("грам", "миллилитр", "мілілітр", "milliliter"))
        ):
            return rest, max(1, min(10000, int(round(qty)))), False
        if unit.startswith(("ст.л", "ложк")) or unit == "стл":
            return rest, max(1, min(10000, int(round(qty * 15)))), False
        if unit.startswith("ч.л") or unit == "чл":
            return rest, max(1, min(10000, int(round(qty * 5)))), False
        if unit.startswith(("стакан", "склянк", "кружк", "чашк", "cup")):
            return rest, max(1, min(10000, int(round(qty * 250)))), False
        if unit.startswith(("бутылк", "пляшк", "bottle")):
            return rest, max(1, min(10000, int(round(qty * 500)))), False
        if unit.startswith(("тарелк", "тарілк", "порци", "порці", "serving")):
            return rest, max(1, min(10000, int(round(qty * 250)))), False
        if unit in {"кусок", "куска", "ломтик", "ломтика"}:
            return rest, max(1, min(10000, int(round(qty * 30)))), False
        # Pieces
        return rest, max(1, min(10000, int(round(qty * _default_piece_grams(rest, 100))))), True

    bare = _BARE_QTY_RE.match(clause)
    if bare:
        num_raw = (bare.group(1) or bare.group(2) or "1").lower().replace(",", ".")
        qty = _NUMBER_WORDS.get(num_raw)
        if qty is None:
            qty = float(num_raw)
        if qty > 0:
            rest = clause[bare.end() :].strip()
            return rest, max(1, min(10000, int(round(qty * _default_piece_grams(rest, 100))))), True

    return clause, None, False


def _get_shared_catalog_cache(db: Session, lang: str) -> _CatalogCacheEntry:
    lang_key = "uk" if lang.startswith("uk") else ("ru" if lang.startswith("ru") else "en")
    bind = db.get_bind()
    cache_key = (id(bind), lang_key)
    now = time.monotonic()

    with _catalog_cache_lock:
        cached = _catalog_cache.get(cache_key)
        if cached is not None and cached.expires_at > now:
            return cached
        build_lock = _catalog_build_locks.setdefault(cache_key, threading.Lock())

    with build_lock:
        now = time.monotonic()
        with _catalog_cache_lock:
            cached = _catalog_cache.get(cache_key)
            if cached is not None and cached.expires_at > now:
                return cached

        # Load scalar catalog columns plus translations & aliases in 3 flat SQL
        # queries (no ORM object hydration, no unused selectin relationships,
        # no deprecated noload()).
        t0 = time.perf_counter()
        catalog_rows = (
            db.query(
                CatalogItem.id,
                CatalogItem.name,
                CatalogItem.name_ru,
                CatalogItem.name_uk,
                CatalogItem.name_original,
                CatalogItem.kcal,
                CatalogItem.protein,
                CatalogItem.carbs,
                CatalogItem.fat,
                CatalogItem.serving_size,
            )
            .filter(CatalogItem.is_active.is_(True))
            .all()
        )
        translations_by_food: dict[int, list[tuple[str, str | None, str | None, str | None]]] = {}
        aliases_by_food: dict[int, list[str]] = {}
        if catalog_rows:
            for food_id, tr_name, tr_lang, review_status, translation_status in (
                db.query(
                    FoodTranslation.food_id,
                    FoodTranslation.name,
                    FoodTranslation.language,
                    FoodTranslation.review_status,
                    FoodTranslation.translation_status,
                )
                .join(CatalogItem, CatalogItem.id == FoodTranslation.food_id)
                .filter(CatalogItem.is_active.is_(True))
                .all()
            ):
                translations_by_food.setdefault(food_id, []).append(
                    (tr_name, tr_lang, review_status, translation_status)
                )
            for food_id, alias in (
                db.query(FoodAlias.food_id, FoodAlias.alias)
                .join(CatalogItem, CatalogItem.id == FoodAlias.food_id)
                .filter(CatalogItem.is_active.is_(True))
                .all()
            ):
                if alias:
                    aliases_by_food.setdefault(food_id, []).append(alias)

        candidates_list: list[_Candidate] = []
        temp_index: dict[str, set[int]] = {}
        for food_id, name, name_ru, name_uk, name_orig, kcal, protein, carbs, fat, serving_size in catalog_rows:
            tr_rows = translations_by_food.get(food_id, ())
            display = _choose_catalog_display(name, name_ru, name_uk, tr_rows, lang_key)
            texts = [display, name, name_ru or "", name_uk or "", name_orig or ""]
            texts.extend(tr_name for tr_name, _, _, _ in tr_rows if tr_name)
            texts.extend(aliases_by_food.get(food_id, ()))
            tokenized = _build_tokenized_texts(texts)
            if not tokenized:
                continue
            idx = len(candidates_list)
            candidates_list.append(
                _Candidate(
                    name=display,
                    tokenized_texts=tokenized,
                    kcal=float(kcal or 0),
                    protein=None if protein is None else float(protein),
                    carbs=None if carbs is None else float(carbs),
                    fat=None if fat is None else float(fat),
                    serving_size=float(serving_size or 100),
                    source="catalog",
                )
            )
            for entry in tokenized:
                for tok in entry.tokens:
                    temp_index.setdefault(_index_key(tok), set()).add(idx)

        built = _CatalogCacheEntry(
            expires_at=time.monotonic() + CATALOG_CACHE_TTL_SECONDS,
            candidates=tuple(candidates_list),
            token_index={k: tuple(sorted(v)) for k, v in temp_index.items()},
        )
        with _catalog_cache_lock:
            _catalog_cache[cache_key] = built
        logger.info(
            "catalog_cache_built lang=%s rows=%d ms=%.0f",
            lang_key, len(built.candidates), (time.perf_counter() - t0) * 1000,
        )
        return built


def warm_catalog_cache_for_bind(bind, lang: str = "ru") -> None:
    """Ensure the shared catalog cache is warm for ``bind`` and ``lang``."""
    lang_key = "uk" if lang.startswith("uk") else ("ru" if lang.startswith("ru") else "en")
    cache_key = (id(bind), lang_key)
    with _catalog_cache_lock:
        cached = _catalog_cache.get(cache_key)
        if cached is not None and cached.expires_at > time.monotonic():
            return
    session = Session(bind=bind)
    try:
        _get_shared_catalog_cache(session, lang_key)
    except Exception as exc:
        logger.warning("catalog_cache_warmup_failed lang=%s (%s)", lang_key, type(exc).__name__)
    finally:
        session.close()


def _load_user_candidates(db: Session, user: User) -> list[_Candidate]:
    """Load private user-scoped candidates (never cached across users)."""
    candidates: list[_Candidate] = []

    personal_rows = db.query(PersonalFood).filter(PersonalFood.user_id == user.id).all()
    for p in personal_rows:
        tokenized = _build_tokenized_texts([p.name, p.brand or ""])
        if not tokenized:
            continue
        candidates.append(
            _Candidate(
                name=p.name,
                tokenized_texts=tokenized,
                kcal=float(p.kcal or 0),
                protein=None if p.protein is None else float(p.protein),
                carbs=None if p.carbs is None else float(p.carbs),
                fat=None if p.fat is None else float(p.fat),
                serving_size=float(p.serving_size or 100),
                source="personal",
            )
        )

    recent_rows = (
        db.query(MealEntry)
        .filter(MealEntry.user_id == user.id)
        .order_by(MealEntry.id.desc())
        .limit(120)
        .all()
    )
    seen_recent: set[str] = set()
    for m in recent_rows:
        key = m.name.strip().lower()
        if not key or key in seen_recent:
            continue
        seen_recent.add(key)
        tokenized = _build_tokenized_texts([m.name])
        if not tokenized:
            continue
        base_g = max(1.0, float(m.serving_grams or 100))
        candidates.append(
            _Candidate(
                name=m.name,
                tokenized_texts=tokenized,
                kcal=float(m.calories) * 100.0 / base_g,
                protein=None if m.protein is None else float(m.protein) * 100.0 / base_g,
                carbs=None if m.carbs is None else float(m.carbs) * 100.0 / base_g,
                fat=None if m.fat is None else float(m.fat) * 100.0 / base_g,
                serving_size=base_g,
                source="recent",
            )
        )

    return candidates


def _extract_percentages(text: str) -> set[str]:
    out: set[str] = set()
    for match in _PCT_RE.finditer(text):
        raw = match.group(1).replace(",", ".")
        try:
            val = float(raw)
        except ValueError:
            continue
        out.add(f"{val:g}")
    return out


def _score_candidate(query: str, q_tokens: list[str], candidate: _Candidate) -> float:
    q_low = query.lower().strip()
    q_pcts = _extract_percentages(q_low)
    best = 0.0
    source_bonus = 0.15 if candidate.source == "personal" else (0.08 if candidate.source == "recent" else 0.0)
    for entry in candidate.tokenized_texts:
        if entry.text == q_low:
            return 10.0 + source_bonus
        if not entry.tokens or not q_tokens:
            continue
        overlap = sum(
            1
            for qt in q_tokens
            if qt in entry.token_set
            or any(ct.startswith(qt) or qt.startswith(ct) for ct in entry.token_set if min(len(qt), len(ct)) >= 3)
        )
        if overlap == 0:
            continue
        coverage = overlap / len(q_tokens)
        precision = overlap / len(entry.tokens)
        score = coverage * 2.0 + precision
        if q_low in entry.text:
            score += 0.5
        if q_pcts:
            if not entry.percentages:
                score -= 0.5
            elif q_pcts & entry.percentages:
                score += 2.0
            else:
                score -= 1.5
        if score > best:
            best = score
    return (best + source_bonus) if best > 0 else 0.0


def _scale_item(candidate: _Candidate, query: str, grams: int, meal_type: str | None = None) -> dict:
    ratio = grams / 100.0
    return {
        "query": query,
        "matched": True,
        "name": candidate.name,
        "meal_type": meal_type,
        "grams": grams,
        "calories": int(round(candidate.kcal * ratio)),
        "protein": None if candidate.protein is None else round(candidate.protein * ratio, 1),
        "carbs": None if candidate.carbs is None else round(candidate.carbs * ratio, 1),
        "fat": None if candidate.fat is None else round(candidate.fat * ratio, 1),
        "kcal_per_100g": round(candidate.kcal, 1),
        "protein_per_100g": None if candidate.protein is None else round(candidate.protein, 1),
        "carbs_per_100g": None if candidate.carbs is None else round(candidate.carbs, 1),
        "fat_per_100g": None if candidate.fat is None else round(candidate.fat, 1),
        "source": candidate.source,
    }


def parse_nutrition_text(db: Session, user: User, text: str, lang: str = "ru") -> dict:
    transcript = text.strip()
    normalized = _normalize_spoken_numbers(transcript)
    sections = _split_by_meal_sections(normalized)

    primary_meal_type: str | None = None
    total_water_ml = 0
    mentions: list[FoodMention] = []

    for section_meal_type, seg_text in sections:
        if primary_meal_type is None and section_meal_type is not None:
            primary_meal_type = section_meal_type
        seg_water, working = _extract_water_ml(seg_text)
        total_water_ml = min(5000, total_water_ml + seg_water)
        # Keep fat-percentage qualifiers (e.g. "200 г творога, 0 жира") attached
        # to the preceding food instead of splitting on Whisper's comma.
        working = _FAT_QUALIFIER_COMMA_RE.sub(" ", working)
        working = _BARE_FAT_PCT_RE.sub(r"\1% \2", working)

        for raw_clause in _SPLIT_RE.split(working):
            query, explicit_grams, _is_pieces = _parse_clause(raw_clause)
            if not query:
                continue
            mentions.append(FoodMention(
                name=query[:500], quantity=explicit_grams or 1,
                unit="g" if explicit_grams is not None else "piece", meal_type=section_meal_type,
            ))

    return match_nutrition_items(
        db, user, lang, transcript, mentions, total_water_ml, primary_meal_type,
    )


def match_nutrition_items(
    db: Session, user: User, lang: str, transcript: str, mentions: list[FoodMention],
    total_water_ml: int, primary_meal_type: str | None = None,
) -> dict:
    """Resolve local and cloud mentions against the same private and shared foods."""
    user_candidates = _load_user_candidates(db, user)
    catalog_cache = _get_shared_catalog_cache(db, lang)
    items: list[dict] = []
    for mention in mentions:
        query = mention.name
        section_meal_type = mention.meal_type
        if primary_meal_type is None:
            primary_meal_type = section_meal_type
        q_tokens = _tokenize(query)
        if not q_tokens:
            continue
        best_candidate: _Candidate | None = None
        best_score = 0.0
        for candidate in user_candidates:
            score = _score_candidate(query, q_tokens, candidate)
            if score > best_score:
                best_score = score
                best_candidate = candidate
        matched_catalog_indices: set[int] = set()
        for qt in q_tokens:
            matched_catalog_indices.update(catalog_cache.token_index.get(_index_key(qt), ()))
        for idx in matched_catalog_indices:
            candidate = catalog_cache.candidates[idx]
            score = _score_candidate(query, q_tokens, candidate)
            if score > best_score:
                best_score = score
                best_candidate = candidate
        matched = best_candidate if best_score >= 1.2 else None
        serving = (matched.serving_size or 100) if matched else 100
        unit_grams = 1
        if mention.unit == "piece":
            unit_grams = _default_piece_grams(query, serving)
        elif mention.unit == "serving":
            unit_grams = serving
        grams = max(1, min(10000, round(mention.quantity * unit_grams)))
        if matched:
            items.append(_scale_item(matched, query, grams, section_meal_type))
        else:
            items.append(
                {
                    "query": query,
                    "matched": False,
                    "name": query.capitalize(),
                    "meal_type": section_meal_type,
                    "grams": grams,
                    "calories": 0,
                    "protein": None,
                    "carbs": None,
                    "fat": None,
                    "kcal_per_100g": 0.0,
                    "protein_per_100g": None,
                    "carbs_per_100g": None,
                    "fat_per_100g": None,
                    "source": "unmatched",
                }
            )

    return {
        "transcript": transcript,
        "meal_type": primary_meal_type,
        "water_ml": total_water_ml,
        "items": items,
    }


_stt_client_lock = threading.Lock()
_stt_client: httpx.Client | None = None


def _get_stt_client() -> httpx.Client:
    global _stt_client
    with _stt_client_lock:
        if _stt_client is None or _stt_client.is_closed:
            _stt_client = httpx.Client(timeout=STT_TIMEOUT_SECONDS)
        return _stt_client


def close_stt_client() -> None:
    """Close the shared STT HTTP client on shutdown."""
    global _stt_client
    with _stt_client_lock:
        if _stt_client is not None and not _stt_client.is_closed:
            try:
                _stt_client.close()
            except Exception:  # noqa: BLE001 - best-effort cleanup
                pass
        _stt_client = None


def transcribe_audio(audio_bytes: bytes, content_type: str, lang: str | None = None) -> str:
    if not STT_URL:
        raise HTTPException(503, "Local speech-to-text service is not configured")
    params = {"lang": lang} if lang else None
    try:
        response = _get_stt_client().post(
            f"{STT_URL}/transcribe",
            content=audio_bytes,
            params=params,
            headers={"Content-Type": content_type or "audio/webm"},
            timeout=STT_TIMEOUT_SECONDS,
        )
    except httpx.HTTPError:
        raise HTTPException(503, "Speech-to-text service is unavailable") from None
    if response.status_code != 200:
        raise HTTPException(503, "Speech-to-text transcription failed")
    data = response.json()
    return str(data.get("text") or "").strip()
