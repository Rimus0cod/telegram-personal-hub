"""Language, script, and nutrition-quality filtering for Open Food Facts search."""

from __future__ import annotations

import math
import re
from typing import Any

from app.services.food_search import normalize_text

_CYRILLIC_RE = re.compile(r"[а-яёіїєґ]", re.I)
_FOREIGN_DIACRITIC_RE = re.compile(r"[à-öø-ÿąćęłńóśźżčďěňřšťůžğış]", re.I)
_NON_EUROPEAN_SCRIPT_RE = re.compile(
    r"[\u0370-\u03FF"  # Greek
    r"\u0590-\u05FF"  # Hebrew
    r"\u0600-\u06FF"  # Arabic
    r"\u0900-\u097F"  # Devanagari
    r"\u0E00-\u0E7F"  # Thai
    r"\u3040-\u30FF"  # Hiragana / Katakana
    r"\u3400-\u4DBF"  # CJK Extension A
    r"\u4E00-\u9FFF"  # CJK Unified Ideographs
    r"\uAC00-\uD7AF]"  # Hangul
)

_LOCAL_COUNTRY_TAGS = frozenset({
    "en:ukraine",
    "en:russia",
    "en:belarus",
    "en:kazakhstan",
    "en:moldova",
})


def _extract_kcal(product: dict[str, Any]) -> float | None:
    nutriments = product.get("nutriments")
    if not isinstance(nutriments, dict):
        return None
    raw_kcal = nutriments.get("energy-kcal_100g")
    if raw_kcal is not None:
        try:
            kcal = float(raw_kcal)
            if math.isfinite(kcal) and kcal >= 0:
                return kcal
        except (TypeError, ValueError):
            return None
    raw_kj = nutriments.get("energy_100g")
    if raw_kj is not None:
        try:
            kj = float(raw_kj)
            if math.isfinite(kj) and kj >= 0:
                return kj / 4.184
        except (TypeError, ValueError):
            return None
    return None


def _pick_display_name(product: dict[str, Any], primary_lang: str) -> str:
    if primary_lang == "uk":
        candidates = (
            product.get("product_name_uk"),
            product.get("product_name_ru"),
            product.get("product_name"),
        )
    elif primary_lang == "ru":
        candidates = (
            product.get("product_name_ru"),
            product.get("product_name_uk"),
            product.get("product_name"),
        )
    else:
        candidates = (
            product.get("product_name_en"),
            product.get("product_name"),
        )
    for raw in candidates:
        text = str(raw or "").strip()
        if text:
            return text
    return ""


def _country_tags(product: dict[str, Any]) -> set[str]:
    raw = product.get("countries_tags")
    if not isinstance(raw, list):
        return set()
    return {str(tag).strip().lower() for tag in raw if tag}


def filter_off_products(
    products: list[dict[str, Any]],
    language: str = "ru",
    limit: int = 20,
) -> list[dict[str, Any]]:
    """Filter Open Food Facts results to readable, valid products for the UI language."""
    primary_lang = (language or "ru").strip().lower().split("-", 1)[0]
    if primary_lang not in {"ru", "uk", "en"}:
        primary_lang = "ru"

    filtered: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()

    for product in products:
        if not isinstance(product, dict):
            continue
        if _extract_kcal(product) is None:
            continue

        name = _pick_display_name(product, primary_lang)
        if not name or _NON_EUROPEAN_SCRIPT_RE.search(name):
            continue

        if primary_lang in {"ru", "uk"}:
            has_cyr = bool(_CYRILLIC_RE.search(name))
            is_local_latin_brand = (
                not has_cyr
                and bool(_country_tags(product) & _LOCAL_COUNTRY_TAGS)
                and not _FOREIGN_DIACRITIC_RE.search(name)
            )
            if not (has_cyr or is_local_latin_brand):
                continue
        else:
            has_en_name = bool(str(product.get("product_name_en") or "").strip())
            if not has_en_name and _FOREIGN_DIACRITIC_RE.search(name):
                continue

        brand = str(product.get("brands") or "").strip()
        dedupe_key = (normalize_text(name), normalize_text(brand))
        if not dedupe_key[0] or dedupe_key in seen:
            continue
        seen.add(dedupe_key)

        cleaned = dict(product)
        cleaned["product_name"] = name
        if primary_lang in {"ru", "uk"}:
            cleaned["product_name_ru"] = name
        filtered.append(cleaned)
        if len(filtered) >= limit:
            break

    return filtered
