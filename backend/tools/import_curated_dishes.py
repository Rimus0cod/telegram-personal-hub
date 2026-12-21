"""Import curated RU/UK/EN everyday dishes JSON into PostgreSQL catalog.

Usage:
    python -m tools.import_curated_dishes --input curated_dishes.json           # dry-run
    python -m tools.import_curated_dishes --input curated_dishes.json --commit  # apply
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from sqlalchemy.orm import Session

from app.database import SessionLocal
from app.models.models import (
    CatalogItem,
    FoodServing,
    FoodTranslation,
    NutrientProfile,
)
from app.services.food_search import rebuild_search_terms_for_food_id


def import_curated_dishes(session: Session, items: list[dict], *, commit: bool = False) -> dict:
    existing_sids = {
        row[0]
        for row in session.query(CatalogItem.source_id)
        .filter(CatalogItem.source == "manual")
        .all()
        if row[0]
    }
    existing_names = {
        (row[0] or "").strip().lower()
        for row in session.query(CatalogItem.name_ru)
        .filter(CatalogItem.source == "manual", CatalogItem.name_ru.isnot(None))
        .all()
    }

    added = 0
    skipped = 0
    added_ids: list[int] = []

    for rec in items:
        sid = str(rec.get("source_id") or "").strip()[:200]
        ru = str(rec.get("ru") or "").strip()[:200]
        uk = str(rec.get("uk") or "").strip()[:200]
        en = str(rec.get("en") or "").strip()[:200]
        if not sid or not ru or not uk or not en:
            skipped += 1
            continue
        if sid in existing_sids or ru.lower() in existing_names:
            skipped += 1
            continue
        existing_sids.add(sid)
        existing_names.add(ru.lower())
        added += 1
        if not commit:
            continue

        serving_g = max(5, min(600, int(rec.get("serving_g") or 100)))
        serving_label = str(rec.get("serving_label") or f"{serving_g} г").strip()[:120]
        item = CatalogItem(
            source="manual",
            source_id=sid,
            name=ru,
            name_original=en,
            name_ru=ru,
            name_uk=uk,
            category=str(rec.get("category") or "Основные блюда")[:80],
            type=str(rec.get("type") or "prepared_meal")[:16],
            kcal=float(rec["kcal"]),
            protein=float(rec["protein"]),
            carbs=float(rec["carbs"]),
            fat=float(rec["fat"]),
            serving_size=float(serving_g),
            serving_unit="g",
            is_active=True,
        )
        session.add(item)
        session.flush()
        added_ids.append(item.id)

        for lang, name in (("ru", ru), ("uk", uk), ("en", en)):
            session.add(
                FoodTranslation(
                    food_id=item.id,
                    language=lang,
                    name=name,
                    translation_source="gemini-3.5-flash-lite",
                    translation_status="verified",
                    review_status="approved",
                    is_primary=(lang == "ru"),
                )
            )
        session.add(
            NutrientProfile(
                food_id=item.id,
                reference_amount=100,
                reference_unit="g",
                kcal=float(rec["kcal"]),
                protein=float(rec["protein"]),
                carbs=float(rec["carbs"]),
                fat=float(rec["fat"]),
                source_code="manual",
                source_record_id=sid,
                is_primary=True,
                review_status="approved",
            )
        )
        session.add(
            FoodServing(
                food_id=item.id,
                amount=1,
                unit="serving",
                grams=float(serving_g),
                description=f"{serving_label} ({serving_g} г)",
                is_default=True,
                source_code="manual",
            )
        )
        session.add(
            FoodServing(
                food_id=item.id,
                amount=100,
                unit="g",
                grams=100.0,
                description="100 г",
                is_default=False,
                source_code="manual",
            )
        )

    reindexed = 0
    if commit and added_ids:
        session.flush()
        for food_id in added_ids:
            reindexed += rebuild_search_terms_for_food_id(session, food_id)
        session.commit()

    return {
        "input": len(items),
        "added": added,
        "skipped": skipped,
        "reindexed_terms": reindexed,
        "committed": commit,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--commit", action="store_true")
    args = parser.parse_args()

    items = json.loads(args.input.read_text(encoding="utf-8-sig"))
    session = SessionLocal()
    try:
        report = import_curated_dishes(session, items, commit=args.commit)
    finally:
        session.close()
    print(json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
