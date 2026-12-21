"""Import verified RU/UK translations for USDA catalog items and reindex search.

Usage:
    python -m tools.import_verified_translations --input usda_verified.json           # dry-run
    python -m tools.import_verified_translations --input usda_verified.json --commit  # apply
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from sqlalchemy.orm import Session

from app.database import SessionLocal
from app.models.models import CatalogItem, FoodTranslation
from app.services.food_search import rebuild_search_terms_for_food_id


def import_verified_translations(
    session: Session,
    records: list[dict],
    *,
    translation_source: str = "gemini-3.5-flash-lite",
    commit: bool = False,
) -> dict:
    source_ids = [str(r.get("source_id") or "").strip() for r in records]
    source_ids = [sid for sid in source_ids if sid]
    items_by_sid = {
        row.source_id: row
        for row in session.query(CatalogItem)
        .filter(CatalogItem.source == "usda", CatalogItem.source_id.in_(source_ids))
        .all()
    }
    food_ids = [row.id for row in items_by_sid.values()]
    existing_by_key: dict[tuple[int, str], FoodTranslation] = {}
    if food_ids:
        for tr in (
            session.query(FoodTranslation)
            .filter(
                FoodTranslation.food_id.in_(food_ids),
                FoodTranslation.language.in_(("ru", "uk")),
            )
            .all()
        ):
            existing_by_key[(tr.food_id, tr.language)] = tr

    updated = 0
    created = 0
    skipped_manual = 0
    missing_item = 0
    affected_food_ids: set[int] = set()

    for rec in records:
        sid = str(rec.get("source_id") or "").strip()
        item = items_by_sid.get(sid)
        if item is None:
            missing_item += 1
            continue
        for lang in ("ru", "uk"):
            text = str(rec.get(lang) or "").strip()[:200]
            if not text:
                continue
            existing = existing_by_key.get((item.id, lang))
            if existing is not None:
                # Preserve human-verified manual translations.
                if (
                    existing.translation_status == "verified"
                    and existing.translation_source == "manual"
                ):
                    skipped_manual += 1
                    continue
                if commit:
                    existing.name = text
                    existing.translation_source = translation_source
                    existing.translation_status = "verified"
                    existing.review_status = "approved"
                updated += 1
                affected_food_ids.add(item.id)
            else:
                if commit:
                    session.add(
                        FoodTranslation(
                            food_id=item.id,
                            language=lang,
                            name=text,
                            translation_source=translation_source,
                            translation_status="verified",
                            review_status="approved",
                            is_primary=False,
                        )
                    )
                created += 1
                affected_food_ids.add(item.id)

    reindexed = 0
    if commit and affected_food_ids:
        session.flush()
        sorted_ids = sorted(affected_food_ids)
        for idx, food_id in enumerate(sorted_ids, start=1):
            reindexed += rebuild_search_terms_for_food_id(session, food_id)
            if idx % 2000 == 0:
                print(f"reindexed_foods={idx}/{len(sorted_ids)}", flush=True)
        session.commit()

    return {
        "input_records": len(records),
        "updated": updated,
        "created": created,
        "skipped_manual": skipped_manual,
        "missing_item": missing_item,
        "foods_affected": len(affected_food_ids),
        "reindexed_terms": reindexed,
        "committed": commit,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--source", default="gemini-3.5-flash-lite")
    parser.add_argument("--commit", action="store_true")
    args = parser.parse_args()

    records = json.loads(args.input.read_text(encoding="utf-8-sig"))
    if not isinstance(records, list):
        raise SystemExit("Input must be a JSON array")

    session = SessionLocal()
    try:
        report = import_verified_translations(
            session, records, translation_source=args.source, commit=args.commit
        )
    finally:
        session.close()
    print(json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
