"""Catalog search: normalization, transliteration, term building and ranking.

Search is a single PostgreSQL-backed path used by the API.  This module holds
the pure text logic plus the deterministic ranking constants; the router only
serializes results.

Design notes
------------
* Search terms are derived data.  ``food_search_terms`` stores one row per
  (food, language, term type, normalized term) and is rebuilt by imports, the
  translation workflow and ``search reindex``.
* Approved translations get normal ranking. Pending Russian/Ukrainian machine
  translations are still indexed, at a lower rank, and keep their visible
  pending status.
* Transliterations are generated variants, never written to ``food_aliases``.
* Canonical identity and nutrient values are never touched by search code.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from typing import Any, Iterable

from sqlalchemy import and_, or_
from sqlalchemy.orm import Session

from app.models.models import (
    CatalogItem,
    CommunityFood,
    FoodAlias,
    FoodBarcode,
    FoodSearchTerm,
    FoodTranslation,
)

TERM_TYPES = (
    "canonical", "translation", "machine", "alias", "transliteration",
)
APPROVED = "approved"

_APOSTROPHES = "'’‘`´ʹ"
_DASHES = "-–—−‑‐"
_APOSTROPHE_RE = re.compile(r"[" + re.escape(_APOSTROPHES) + "]")
_DASH_RE = re.compile(r"[" + re.escape(_DASHES) + "]")
_NON_WORD_RE = re.compile(r"[^\w\s]+", re.UNICODE)
_SPACES_RE = re.compile(r"\s+")
_CYRILLIC_RE = re.compile(r"[а-яёіїєґ]", re.IGNORECASE)

# Search-friendly transliteration tables.  They are not official standards:
# the goal is to match what people type, so ambiguous letters produce variants.
_RU_TABLE = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e",
    "ж": "zh", "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m",
    "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u",
    "ф": "f", "х": "kh", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "shch",
    "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
}
_UK_TABLE = {
    "а": "a", "б": "b", "в": "v", "г": "h", "ґ": "g", "д": "d", "е": "e",
    "є": "ye", "ж": "zh", "з": "z", "и": "y", "і": "i", "ї": "yi", "й": "y",
    "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p", "р": "r",
    "с": "s", "т": "t", "у": "u", "ф": "f", "х": "kh", "ц": "ts", "ч": "ch",
    "ш": "sh", "щ": "shch", "ь": "", "ю": "yu", "я": "ya",
}
_TABLES = {"ru": _RU_TABLE, "uk": _UK_TABLE}

# Ranking tiers.  Match quality dominates; term type breaks exact ties; the
# transliteration type is always below original-language matches.
_TIERS: dict[tuple[str, str], int] = {
    ("canonical", "exact"): 100,
    ("translation", "exact"): 90,
    ("machine", "exact"): 65,
    ("alias", "exact"): 80,
    ("transliteration", "exact"): 70,
    ("canonical", "prefix"): 60,
    ("translation", "prefix"): 56,
    ("machine", "prefix"): 42,
    ("alias", "prefix"): 52,
    ("transliteration", "prefix"): 45,
    ("canonical", "partial"): 30,
    ("translation", "partial"): 27,
    ("machine", "partial"): 18,
    ("alias", "partial"): 24,
    ("transliteration", "partial"): 20,
    ("canonical", "tokens"): 26,
    ("translation", "tokens"): 24,
    ("machine", "tokens"): 15,
    ("alias", "tokens"): 21,
    ("transliteration", "tokens"): 17,
}
BARCODE_SCORE = 1000
LANGUAGE_BONUS = 3
MIN_PARTIAL_LENGTH = 2

_STEM_SUFFIXES = (
    "ового", "евого", "ного", "ной", "ную", "ным", "ными", "ные", "ая", "яя",
    "ого", "его", "ому", "ему", "ями", "ами", "ые", "ие", "ов", "ев",
    "ый", "ий", "ой", "ы", "и", "а", "я", "у", "ю", "е", "о", "s",
)
_LATIN_WORD_RE = re.compile(r"\b[a-z]{3,}\b")
_ALLOWED_LATIN_TOKENS = frozenset({"dha", "epa", "ala", "gla", "cla", "mct"})


def _machine_cleanliness_penalty(
    term_type: str, normalized: str, requested_language: str,
) -> int:
    """Slightly demote noisy/untranslated machine RU/UK entries in search ranking."""
    if term_type != "machine":
        return 0
    if (requested_language or "").split("-", 1)[0].lower() not in {"ru", "uk"}:
        return 0
    penalty = 0
    if any(tok not in _ALLOWED_LATIN_TOKENS for tok in _LATIN_WORD_RE.findall(normalized)):
        penalty += 6
    if len(normalized) > 65:
        penalty += 3
    return penalty


def _stem_token(token: str) -> str:
    """Light Cyrillic/Latin stemmer for forgiving catalog search."""
    if len(token) < 4 or token.isdigit():
        return token
    for suffix in _STEM_SUFFIXES:
        if len(token) > len(suffix) + 2 and token.endswith(suffix):
            return token[: -len(suffix)]
    return token


def _score_token_match(
    term_type: str, normalized: str, stems: list[str],
    term_language: str, requested_language: str,
) -> tuple[int, int] | None:
    if not stems or not all(stem in normalized for stem in stems):
        return None
    tier = _TIERS.get((term_type, "tokens"))
    if tier is None:
        return None
    score = tier
    if term_type != "transliteration" and _language_matches(
        term_language, requested_language
    ):
        score += LANGUAGE_BONUS
    penalty = _machine_cleanliness_penalty(term_type, normalized, requested_language)
    if penalty:
        score = max(1, score - penalty)
    return score, len(normalized)


@dataclass(frozen=True)
class SearchTerm:
    language: str
    term_type: str
    term: str
    normalized: str


@dataclass(frozen=True)
class SearchHit:
    kind: str  # "curated" or "community"
    item: Any
    score: int
    term_length: int


def normalize_text(value: Any) -> str:
    """Casefold, strip diacritics, unify punctuation and collapse whitespace.

    Only characters that do not change the meaning are removed: apostrophes are
    dropped, dashes become spaces, other punctuation separates tokens.  Letters
    and digits are preserved.
    """
    text = unicodedata.normalize("NFKC", str(value or ""))
    text = text.casefold()
    text = text.replace("ё", "е")
    text = _APOSTROPHE_RE.sub("", text)
    text = _DASH_RE.sub(" ", text)
    text = unicodedata.normalize("NFKD", text)
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = _NON_WORD_RE.sub(" ", text)
    text = text.replace("_", " ")
    return _SPACES_RE.sub(" ", text).strip()


def has_cyrillic(value: str) -> bool:
    return bool(_CYRILLIC_RE.search(value or ""))


def _transliterate_raw(text: str, table: dict[str, str]) -> str:
    lowered = str(text or "").casefold()
    return "".join(table.get(ch, ch) for ch in lowered)


def transliteration_variants(text: str, language: str) -> list[str]:
    """Return normalized latin variants for a Cyrillic term.

    The primary form follows the language table; the secondary form uses the
    "ia/iu/ie/i" soft-vowel spellings, and a third form simplifies ``kh`` to
    ``h``.  This matches common user input such as ``kartoplia`` for
    ``картопля`` without storing every generated word as an alias.
    """
    if not has_cyrillic(text):
        return []
    table = _TABLES.get(language)
    if table is None:
        return []
    primary = _transliterate_raw(text, table)
    variants = {normalize_text(primary)}
    secondary = (
        primary.replace("ya", "ia").replace("yu", "iu")
        .replace("ye", "ie").replace("yi", "i")
    )
    variants.add(normalize_text(secondary))
    variants.add(normalize_text(primary.replace("kh", "h")))
    return sorted(variant for variant in variants if variant)


def _language_matches(term_language: str, requested: str) -> bool:
    term = (term_language or "und").lower()
    primary = requested.split("-")[0].lower()
    return term == primary


def _term_variants(base: SearchTerm) -> list[SearchTerm]:
    variants: list[SearchTerm] = []
    languages = (
        [base.language] if base.language in _TABLES
        else ["ru", "uk"] if base.language in {"und", ""} else []
    )
    for language in languages:
        for variant in transliteration_variants(base.term, language):
            variants.append(SearchTerm(
                language=language, term_type="transliteration",
                term=variant, normalized=variant,
            ))
    return variants


def build_search_terms(
    *,
    names: Iterable[str],
    translations: Iterable[tuple[str, str, str]],
    aliases: Iterable[tuple[str, str]],
    machine_translations: Iterable[tuple[str, str, str]] = (),
) -> list[SearchTerm]:
    """Build deduplicated search terms for one food.

    `translations` is `(language, name, review_status)`; only approved
    translations are indexed at normal rank. Russian/Ukrainian pending machine
    translations are separately indexed at lower rank. `aliases` is a pair.
    """
    terms: list[SearchTerm] = []
    seen: set[tuple[str, str, str]] = set()

    def add(language: str, term_type: str, term: str) -> None:
        term = str(term or "").strip()
        normalized = normalize_text(term)
        if not term or not normalized:
            return
        key = ((language or "und").lower(), term_type, normalized)
        if key in seen:
            return
        seen.add(key)
        terms.append(SearchTerm(
            language=key[0], term_type=term_type, term=term, normalized=normalized,
        ))

    for name in names:
        add("und", "canonical", name)
    for language, name, review_status in translations:
        if (review_status or "").lower() != APPROVED:
            continue
        add(language, "translation", name)
    for language, name, review_status in machine_translations:
        if (review_status or "").lower() == "pending" and language.lower() in {"ru", "uk"}:
            add(language, "machine", name)
    for language, alias in aliases:
        add(language or "und", "alias", alias)

    for base in list(terms):
        for variant in _term_variants(base):
            add(variant.language, variant.term_type, variant.term)
    return terms


def terms_for_food(food: CatalogItem) -> list[SearchTerm]:
    """Build terms from a fully loaded CatalogItem (translations + aliases)."""
    return build_search_terms(
        names=[food.name, food.name_original or ""],
        translations=[
            (row.language, row.name, row.review_status)
            for row in food.translations
        ],
        aliases=[(row.language, row.alias) for row in food.aliases],
        machine_translations=[
            (row.language, row.name, row.review_status)
            for row in food.translations
            if row.translation_status == "machine"
        ],
    )


def rebuild_search_terms(session: Session, food: CatalogItem) -> int:
    """Replace the stored search terms of one food; returns the new count."""
    session.query(FoodSearchTerm).filter_by(food_id=food.id).delete(
        synchronize_session=False
    )
    terms = terms_for_food(food)
    for term in terms:
        session.add(FoodSearchTerm(
            food_id=food.id, language=term.language,
            term_type=term.term_type, term=term.term[:200],
            normalized=term.normalized[:200],
        ))
    return len(terms)


def rebuild_search_terms_for_food_id(session: Session, food_id: int) -> int:
    """Rebuild one food from freshly queried translations and aliases."""
    food = session.get(CatalogItem, food_id)
    if food is None:
        return 0
    session.query(FoodSearchTerm).filter_by(food_id=food_id).delete(
        synchronize_session=False
    )
    translations = session.query(FoodTranslation).filter_by(food_id=food_id).all()
    aliases = session.query(FoodAlias).filter_by(food_id=food_id).all()
    terms = build_search_terms(
        names=[food.name, food.name_original or ""],
        translations=[(row.language, row.name, row.review_status)
                      for row in translations],
        aliases=[(row.language, row.alias) for row in aliases],
        machine_translations=[
            (row.language, row.name, row.review_status)
            for row in translations if row.translation_status == "machine"
        ],
    )
    for term in terms:
        session.add(FoodSearchTerm(
            food_id=food_id, language=term.language,
            term_type=term.term_type, term=term.term[:200],
            normalized=term.normalized[:200],
        ))
    return len(terms)


def rebuild_all_search_terms(session: Session) -> int:
    total = 0
    for food_id in (row[0] for row in session.query(CatalogItem.id)):
        total += rebuild_search_terms_for_food_id(session, food_id)
    return total


def query_variants(query: str, language: str) -> list[tuple[str, str]]:
    """Return ``(normalized_variant, language)`` pairs for a raw query."""
    base = normalize_text(query)
    if not base:
        return []
    variants: list[tuple[str, str]] = [(base, language)]
    raw = str(query or "").casefold().replace("ё", "е")
    languages = [language.split("-")[0]] if language.split("-")[0] in _TABLES else ["ru", "uk"]
    for variant_language in languages:
        for variant in transliteration_variants(raw, variant_language):
            if variant and variant != base:
                variants.append((variant, variant_language))
    deduped: list[tuple[str, str]] = []
    seen: set[str] = set()
    for variant, variant_language in variants:
        if variant in seen:
            continue
        seen.add(variant)
        deduped.append((variant, variant_language))
    return deduped


def score_term(
    term_type: str, normalized: str, variant: str,
    term_language: str, requested_language: str,
) -> tuple[int, int] | None:
    """Return ``(score, term_length)`` for one term/variant pair."""
    if normalized == variant:
        match = "exact"
    elif normalized.startswith(variant):
        match = "prefix"
    elif len(variant) >= MIN_PARTIAL_LENGTH and variant in normalized:
        match = "partial"
    else:
        return None
    tier = _TIERS.get((term_type, match))
    if tier is None:
        return None
    score = tier
    if term_type != "transliteration" and _language_matches(
        term_language, requested_language
    ):
        score += LANGUAGE_BONUS
    penalty = _machine_cleanliness_penalty(term_type, normalized, requested_language)
    if penalty:
        score = max(1, score - penalty)
    return score, len(normalized)


def looks_like_barcode(query: str) -> str | None:
    digits = "".join(ch for ch in str(query or "") if ch.isdigit())
    if 8 <= len(digits) <= 14 and digits == "".join(str(query or "").split()):
        return digits
    return None


def search_catalog(
    session: Session, query: str, *, language: str = "ru", limit: int = 50,
) -> list[SearchHit]:
    """Search curated and community foods; returns ranked hits."""
    variants = query_variants(query, language)
    if not variants:
        return []

    best: dict[tuple[str, int], tuple[int, int]] = {}
    barcode = looks_like_barcode(query)
    if barcode:
        for row in session.query(FoodBarcode).filter(FoodBarcode.barcode == barcode):
            best[("curated", row.food_id)] = (BARCODE_SCORE, 0)
        community = (
            session.query(CommunityFood)
            .filter(CommunityFood.barcode == barcode)
            .first()
        )
        if community is not None:
            best[("community", community.id)] = (BARCODE_SCORE, 0)

    candidate_limit = max(200, limit * 10)
    variant_strings = [variant for variant, _ in variants]

    # Phase 1: single batched exact/prefix query per table across all variants.
    p1_term_preds = [
        pred
        for variant in variant_strings
        for pred in (
            FoodSearchTerm.normalized == variant,
            FoodSearchTerm.normalized.like(f"{variant}%"),
        )
    ]
    rows = (
        session.query(
            FoodSearchTerm.food_id, FoodSearchTerm.term_type,
            FoodSearchTerm.language, FoodSearchTerm.normalized,
        )
        .filter(or_(*p1_term_preds))
        .limit(candidate_limit * len(variant_strings))
        .all()
    )
    for food_id, term_type, term_language, normalized in rows:
        for variant in variant_strings:
            scored = score_term(
                term_type, normalized, variant, term_language, language
            )
            if scored is None:
                continue
            key = ("curated", food_id)
            if key not in best or scored[0] > best[key][0]:
                best[key] = scored

    p1_comm_preds = [
        pred
        for variant in variant_strings
        for pred in (
            CommunityFood.normalized_name == variant,
            CommunityFood.normalized_name.like(f"{variant}%"),
        )
    ]
    community_rows = (
        session.query(CommunityFood.id, CommunityFood.normalized_name)
        .filter(or_(*p1_comm_preds))
        .limit(candidate_limit * len(variant_strings))
        .all()
    )
    for community_id, normalized_name in community_rows:
        norm = normalized_name or ""
        for variant in variant_strings:
            scored = score_term(
                "canonical", norm, variant, "und", language
            )
            if scored is None:
                continue
            key = ("community", community_id)
            if key not in best or scored[0] > best[key][0]:
                best[key] = scored

    # Every exact/prefix score (>= 33) strictly exceeds every partial/token
    # score (<= 30). Skip full-table partial/token scans when Phase 1 already
    # produced at least ``limit`` active hits.
    need_phase2 = True
    if len(best) >= limit:
        curated_p1 = [key[1] for key in best if key[0] == "curated"]
        active_count = sum(1 for key in best if key[0] == "community")
        if curated_p1 and active_count < limit:
            active_count += (
                session.query(CatalogItem.id)
                .filter(CatalogItem.id.in_(curated_p1), CatalogItem.is_active.is_(True))
                .count()
            )
        if active_count >= limit:
            need_phase2 = False

    if need_phase2:
        partial_variants = [v for v in variant_strings if len(v) >= MIN_PARTIAL_LENGTH]
        if partial_variants:
            p2_term_preds = [
                FoodSearchTerm.normalized.like(f"%{v}%") for v in partial_variants
            ]
            rows = (
                session.query(
                    FoodSearchTerm.food_id, FoodSearchTerm.term_type,
                    FoodSearchTerm.language, FoodSearchTerm.normalized,
                )
                .filter(or_(*p2_term_preds))
                .limit(candidate_limit * len(partial_variants))
                .all()
            )
            for food_id, term_type, term_language, normalized in rows:
                for variant in partial_variants:
                    scored = score_term(
                        term_type, normalized, variant, term_language, language
                    )
                    if scored is None:
                        continue
                    key = ("curated", food_id)
                    if key not in best or scored[0] > best[key][0]:
                        best[key] = scored

            p2_comm_preds = [
                CommunityFood.normalized_name.like(f"%{v}%") for v in partial_variants
            ]
            community_rows = (
                session.query(CommunityFood.id, CommunityFood.normalized_name)
                .filter(or_(*p2_comm_preds))
                .limit(candidate_limit * len(partial_variants))
                .all()
            )
            for community_id, normalized_name in community_rows:
                norm = normalized_name or ""
                for variant in partial_variants:
                    scored = score_term(
                        "canonical", norm, variant, "und", language
                    )
                    if scored is None:
                        continue
                    key = ("community", community_id)
                    if key not in best or scored[0] > best[key][0]:
                        best[key] = scored

        # Forgiving token-based search: word-order independent multi-word queries
        # ("грудка куриная" -> "Куриная грудка") and inflected single words
        # ("творога" -> "Творог", "помидоры" -> "Помидор").
        stem_groups: list[list[str]] = []
        seen_stems: set[tuple[str, ...]] = set()
        for variant in variant_strings:
            raw_tokens = [tok for tok in variant.split() if len(tok) >= 2]
            stems = [_stem_token(tok) for tok in raw_tokens]
            if len(stems) >= 2 or (
                len(stems) == 1 and len(stems[0]) >= 3 and stems[0] != variant
            ):
                key_stems = tuple(stems)
                if key_stems not in seen_stems:
                    seen_stems.add(key_stems)
                    stem_groups.append(stems)

        if stem_groups:
            token_rows = (
                session.query(
                    FoodSearchTerm.food_id, FoodSearchTerm.term_type,
                    FoodSearchTerm.language, FoodSearchTerm.normalized,
                )
                .filter(or_(*(
                    and_(*(FoodSearchTerm.normalized.like(f"%{s}%") for s in stems))
                    for stems in stem_groups
                )))
                .limit(candidate_limit * len(stem_groups))
                .all()
            )
            for food_id, term_type, term_language, normalized in token_rows:
                for stems in stem_groups:
                    scored = _score_token_match(
                        term_type, normalized, stems, term_language, language
                    )
                    if scored is None:
                        continue
                    key = ("curated", food_id)
                    if key not in best or scored[0] > best[key][0]:
                        best[key] = scored

            community_token_rows = (
                session.query(CommunityFood.id, CommunityFood.normalized_name)
                .filter(or_(*(
                    and_(*(CommunityFood.normalized_name.like(f"%{s}%") for s in stems))
                    for stems in stem_groups
                )))
                .limit(candidate_limit * len(stem_groups))
                .all()
            )
            for community_id, normalized_name in community_token_rows:
                norm = normalized_name or ""
                for stems in stem_groups:
                    scored = _score_token_match(
                        "canonical", norm, stems, "und", language
                    )
                    if scored is None:
                        continue
                    key = ("community", community_id)
                    if key not in best or scored[0] > best[key][0]:
                        best[key] = scored

    if not best:
        return []

    # Sort before ORM hydration so we only load full selectin relationships for
    # the top candidates needed to fill ``limit``.
    ranked_keys = sorted(
        best.items(),
        key=lambda entry: (-entry[1][0], entry[1][1], entry[0][1]),
    )
    window_size = max(limit * 2, limit + 20)
    curated: dict[int, CatalogItem] = {}
    community: dict[int, CommunityFood] = {}
    hits: list[SearchHit] = []
    offset = 0

    while offset < len(ranked_keys) and len(hits) < limit:
        batch = ranked_keys[offset : offset + window_size]
        offset += window_size
        curated_ids = [key[1] for key, _ in batch if key[0] == "curated" and key[1] not in curated]
        community_ids = [key[1] for key, _ in batch if key[0] == "community" and key[1] not in community]
        if curated_ids:
            for row in (
                session.query(CatalogItem)
                .filter(CatalogItem.id.in_(curated_ids), CatalogItem.is_active.is_(True))
                .all()
            ):
                curated[row.id] = row
        if community_ids:
            for row in (
                session.query(CommunityFood)
                .filter(CommunityFood.id.in_(community_ids))
                .all()
            ):
                community[row.id] = row
        for (kind, item_id), (score, term_length) in batch:
            item = curated.get(item_id) if kind == "curated" else community.get(item_id)
            if item is None:
                continue
            hits.append(SearchHit(
                kind=kind, item=item, score=score, term_length=term_length,
            ))
            if len(hits) >= limit:
                break

    return hits[:limit]
