"""Idempotent cleanup for noisy USDA machine translations (RU/UK).

Usage:
    python -m tools.clean_usda_translations            # dry-run preview
    python -m tools.clean_usda_translations --commit   # apply changes & reindex
"""

from __future__ import annotations

import argparse
import re

from sqlalchemy.orm import Session

from app.database import SessionLocal
from app.models.models import FoodTranslation
from app.services.food_search import rebuild_search_terms_for_food_id

# Ordered phrase/word replacements for frequent leftover English/foreign tokens
# found in USDA machine translations. Conservative around known brand names.
_WORD_REPLACEMENTS_RU: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bcos\s+или\s+ромэн\b", re.I), "ромэн"),
    (re.compile(r"\bкон\s+frijoles\b", re.I), "с фасолью"),
    (re.compile(r"\breduced\s+calorie\b", re.I), "низкокалорийный"),
    (re.compile(r"\bbased\b", re.I), "на основе"),
    (re.compile(r"\bdomesticated\b", re.I), "домашняя"),
    (re.compile(r"\bcondiments\b", re.I), "приправы"),
    (re.compile(r"\bflavor(?:ed)?\b", re.I), "вкус"),
    (re.compile(r"\bchocolate\b", re.I), "шоколадный"),
    (re.compile(r"\bgranulated\b", re.I), "сахарный песок"),
    (re.compile(r"\bmelons\b", re.I), "дыня"),
    (re.compile(r"\bsugars\b", re.I), "сахар"),
    (re.compile(r"\boven\b", re.I), "духовке"),
    (re.compile(r"\blinks\b", re.I), "колбаски"),
    (re.compile(r"\bgrain\b", re.I), "зерновой"),
    (re.compile(r"\bcalorie\b", re.I), "калорий"),
    (re.compile(r"\breduced\b", re.I), "пониженный"),
    (re.compile(r"\bcreamer\b", re.I), "сливки сухие"),
    (re.compile(r"\bfilled\b", re.I), "с начинкой"),
    (re.compile(r"\bbird\b", re.I), "птица"),
    (re.compile(r"\bsheanut\b", re.I), "ши"),
    (re.compile(r"\bchorizo\b", re.I), "чоризо"),
    (re.compile(r"\bbartlett\b", re.I), "Бартлетт"),
    (re.compile(r"\bnavels\b", re.I), "навел"),
    (re.compile(r"\bseco\b", re.I), "секо"),
    (re.compile(r"\btype\b", re.I), "тип"),
    (re.compile(r"\bmeal\b", re.I), "мука"),
    (re.compile(r"(?<!-)\bbone\b(?!-)", re.I), "кость"),
    (re.compile(r"\bspray\b", re.I), "спрей"),
    (re.compile(r"\bmalt\b", re.I), "солод"),
    (re.compile(r"\b(?:usda|grade)\b", re.I), ""),
)

_WORD_REPLACEMENTS_UK: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bcos\s+або\s+ромен\b", re.I), "ромен"),
    (re.compile(r"\bкон\s+frijoles\b", re.I), "з квасолею"),
    (re.compile(r"\breduced\s+calorie\b", re.I), "низькокалорійний"),
    (re.compile(r"\bbased\b", re.I), "на основі"),
    (re.compile(r"\bdomesticated\b", re.I), "домашня"),
    (re.compile(r"\bcondiments\b", re.I), "приправи"),
    (re.compile(r"\bflavor(?:ed)?\b", re.I), "смак"),
    (re.compile(r"\bchocolate\b", re.I), "шоколадний"),
    (re.compile(r"\bgranulated\b", re.I), "цукор-пісок"),
    (re.compile(r"\bmelons\b", re.I), "диня"),
    (re.compile(r"\bsugars\b", re.I), "цукор"),
    (re.compile(r"\boven\b", re.I), "духовці"),
    (re.compile(r"\blinks\b", re.I), "ковбаски"),
    (re.compile(r"\bgrain\b", re.I), "зерновий"),
    (re.compile(r"\bcalorie\b", re.I), "калорій"),
    (re.compile(r"\breduced\b", re.I), "знижений"),
    (re.compile(r"\bcreamer\b", re.I), "вершки сухі"),
    (re.compile(r"\bfilled\b", re.I), "з начинкою"),
    (re.compile(r"\bbird\b", re.I), "птиця"),
    (re.compile(r"\bsheanut\b", re.I), "ши"),
    (re.compile(r"\bchorizo\b", re.I), "чорізо"),
    (re.compile(r"\bbartlett\b", re.I), "Бартлетт"),
    (re.compile(r"\bnavels\b", re.I), "навел"),
    (re.compile(r"\bseco\b", re.I), "секо"),
    (re.compile(r"\btype\b", re.I), "тип"),
    (re.compile(r"\bmeal\b", re.I), "борошно"),
    (re.compile(r"(?<!-)\bbone\b(?!-)", re.I), "кістка"),
    (re.compile(r"\bspray\b", re.I), "спрей"),
    (re.compile(r"\bmalt\b", re.I), "солод"),
    (re.compile(r"\b(?:usda|grade)\b", re.I), ""),
)

_GRAMMAR_FIXES_RU: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bобжаренный\s+всуху\b", re.I), "сухой обжарки"),
    (re.compile(r"\bобычный\s+упаковка\b", re.I), "обычная упаковка"),
    (re.compile(r"\bсухой\s+смесь\b", re.I), "сухая смесь"),
    (re.compile(r"\bобезжиренный,\s*жидкое\b", re.I), "обезжиренное, жидкое"),
    (re.compile(r"\bс\s+добавлением\s+витамин\s+и\b", re.I), "с витаминами и"),
    (re.compile(r"\bтолько\s+отделяемое\s+постное\s+мясо\b", re.I), "постная"),
    (re.compile(r"\bотделяемое\s+постное\s+мясо\s+и\s+жир\b", re.I), "с жиром"),
)

_GRAMMAR_FIXES_UK: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bобсмажений\s+насухо\b", re.I), "сухого обсмаження"),
    (re.compile(r"\bзвичайний\s+упаковка\b", re.I), "звичайна упаковка"),
    (re.compile(r"\bсухий\s+суміш\b", re.I), "суха суміш"),
    (re.compile(r"\bзнежирений,\s*рідке\b", re.I), "знежирене, рідке"),
    (re.compile(r"\bз\s+додаванням\s+вітамін\s+і\b", re.I), "з вітамінами і"),
    (re.compile(r"\bтільки\s+відокремлюване\s+пісне\s+м['’]ясо\b", re.I), "пісна"),
    (re.compile(r"\bвідокремлюване\s+пісне\s+м['’]ясо\s+і\s+жир\b", re.I), "з жиром"),
)

_DROP_CLAUSES_RU: tuple[re.Pattern[str], ...] = (
    re.compile(r"^с\s+удалением\s+наружного\s+жира\s+до\s+[\d/.,]+\s+дюйм[а-я]*$", re.I),
    re.compile(r"^категория\s+(?:чойс|селект|прайм)$", re.I),
    re.compile(r"^все\s+категории$", re.I),
    re.compile(r"^вид\s+не\s+указан$", re.I),
    re.compile(r"^импортный$", re.I),
    re.compile(r"^отцеженные\s+тв[её]рдые\s+части$", re.I),
    re.compile(r"^обычн(?:ый|ая)\s+упаковка$", re.I),
    re.compile(r"^коммерческий$", re.I),
    re.compile(r"^все\s+коммерческие\s+сорта$", re.I),
)

_DROP_CLAUSES_UK: tuple[re.Pattern[str], ...] = (
    re.compile(r"^з\s+видаленням\s+зовнішнього\s+жиру\s+до\s+[\d/.,]+\s+дюйм[а-яіїєґ]*$", re.I),
    re.compile(r"^категорія\s+(?:чойс|селект|прайм)$", re.I),
    re.compile(r"^(?:усі|всі)\s+категорії$", re.I),
    re.compile(r"^вид\s+не\s+вказано$", re.I),
    re.compile(r"^імпортний$", re.I),
    re.compile(r"^відціджені\s+тверді\s+частини$", re.I),
    re.compile(r"^звичайн(?:ий|а)\s+упаковка$", re.I),
    re.compile(r"^комерційний$", re.I),
    re.compile(r"^(?:усі|всі)\s+комерційні\s+сорти$", re.I),
)

_DUP_PAREN_RE = re.compile(r"\s*\(([^(),]+?)\s+(?:или|або|or)\s+\1\)", re.I)
_COOKED_GENERAL_RU = {"приготовленный", "приготовленная", "приготовленное", "приготовленные"}
_COOKED_SPECIFIC_RU = (
    "приготовленный на гриле",
    "приготовленный на пару",
    "приготовленная на гриле",
    "приготовленная на пару",
)
_COOKED_GENERAL_UK = {"приготований", "приготована", "приготоване", "приготовані"}
_COOKED_SPECIFIC_UK = (
    "приготований на грилі",
    "приготований на парі",
    "приготована на грилі",
    "приготована на парі",
)


def _capitalize_first(text: str) -> str:
    for idx, ch in enumerate(text):
        if ch.isalpha():
            return text[:idx] + ch.upper() + text[idx + 1 :]
    return text


def clean_machine_translation(name: str, language: str) -> str:
    """Clean leftover English words, raw glossary bugs, and bureaucratic USDA tails."""
    original = (name or "").strip()
    if not original:
        return original

    lang = (language or "").split("-", 1)[0].lower()
    if lang == "uk":
        word_reps = _WORD_REPLACEMENTS_UK
        grammar_reps = _GRAMMAR_FIXES_UK
        drop_patterns = _DROP_CLAUSES_UK
        cooked_general = _COOKED_GENERAL_UK
        cooked_specific = _COOKED_SPECIFIC_UK
    else:
        word_reps = _WORD_REPLACEMENTS_RU
        grammar_reps = _GRAMMAR_FIXES_RU
        drop_patterns = _DROP_CLAUSES_RU
        cooked_general = _COOKED_GENERAL_RU
        cooked_specific = _COOKED_SPECIFIC_RU

    text = original
    text = _DUP_PAREN_RE.sub("", text)
    for pattern, replacement in grammar_reps:
        text = pattern.sub(replacement, text)
    for pattern, replacement in word_reps:
        text = pattern.sub(replacement, text)

    # Split into comma-separated clauses and filter noise/duplicates.
    raw_clauses = [re.sub(r"\s+", " ", part).strip(" -–—") for part in text.split(",")]
    clauses: list[str] = []
    seen_lower: set[str] = set()
    for part in raw_clauses:
        if not part:
            continue
        low = part.lower()
        if any(p.match(part) for p in drop_patterns):
            continue
        if low in seen_lower:
            continue
        seen_lower.add(low)
        clauses.append(part)

    # Drop generic "приготовленный" when a more specific cooking method is present.
    lows = {c.lower() for c in clauses}
    if any(spec in lows for spec in cooked_specific):
        clauses = [c for c in clauses if c.lower() not in cooked_general]

    # Collapse redundant whitespace/punctuation.
    cleaned = ", ".join(clauses)
    cleaned = re.sub(r"\(\s*\)", "", cleaned)
    cleaned = re.sub(r"\s*,\s*,+", ", ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ,;:-")
    if not cleaned:
        return original
    return _capitalize_first(cleaned)


def clean_database_translations(session: Session, *, commit: bool = False) -> dict:
    """Clean all pending/machine RU/UK rows in ``food_translations``."""
    rows = (
        session.query(FoodTranslation)
        .filter(
            FoodTranslation.translation_status == "machine",
            FoodTranslation.language.in_(("ru", "uk")),
        )
        .order_by(FoodTranslation.id.asc())
        .all()
    )
    changed_food_ids: set[int] = set()
    changed_count = 0
    samples: list[tuple[str, str, str]] = []

    for row in rows:
        cleaned = clean_machine_translation(row.name, row.language)[:200]
        if cleaned != row.name:
            if len(samples) < 15:
                samples.append((row.language, row.name, cleaned))
            changed_count += 1
            changed_food_ids.add(row.food_id)
            if commit:
                row.name = cleaned

    reindexed = 0
    if commit and changed_food_ids:
        session.flush()
        for food_id in sorted(changed_food_ids):
            reindexed += rebuild_search_terms_for_food_id(session, food_id)
        session.commit()

    return {
        "scanned": len(rows),
        "changed": changed_count,
        "foods_affected": len(changed_food_ids),
        "reindexed": reindexed,
        "committed": commit,
        "samples": samples,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Clean noisy USDA machine translations.")
    parser.add_argument("--commit", action="store_true", help="Write changes and reindex search terms.")
    args = parser.parse_args()

    session = SessionLocal()
    try:
        report = clean_database_translations(session, commit=args.commit)
    finally:
        session.close()

    print(
        f"scanned={report['scanned']} changed={report['changed']} "
        f"foods_affected={report['foods_affected']} reindexed={report['reindexed']} "
        f"committed={report['committed']}"
    )
    for lang, before, after in report["samples"]:
        print(f"  [{lang}] {before!r} -> {after!r}")


if __name__ == "__main__":
    main()
