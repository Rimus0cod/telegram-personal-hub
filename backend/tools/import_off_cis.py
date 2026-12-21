"""Streaming bulk importer for Open Food Facts (Ukraine / CIS) supermarket products.

Reads the official Open Food Facts gzipped TSV dump directly (either from a
local file or streamed from S3), applies strict quality filters (valid barcode,
complete & sane macros, clean Cyrillic name, deduplication), and batch-inserts
into PostgreSQL (catalog_foods, food_barcodes, food_translations,
nutrient_profiles, food_servings, food_search_terms).

Usage:
    python -m tools.import_off_cis --limit 30000           # dry-run scan
    python -m tools.import_off_cis --limit 30000 --commit  # insert into DB
"""

from __future__ import annotations

import argparse
import csv
import gzip
import json
import math
import re
import sys
import urllib.request
from typing import Any

from sqlalchemy.orm import Session

from app.database import SessionLocal
from app.models.models import (
    CatalogItem,
    FoodBarcode,
    FoodServing,
    FoodSource,
    FoodTranslation,
    NutrientProfile,
)
from app.services.food_search import normalize_text, rebuild_search_terms_for_food_id

OFF_DUMP_URL = "https://openfoodfacts-ds.s3.eu-west-3.amazonaws.com/en.openfoodfacts.org.products.csv.gz"

TARGET_COUNTRIES = frozenset({
    "en:ukraine",
    "en:russia",
    "en:belarus",
    "en:kazakhstan",
    "en:moldova",
})

_CYRILLIC_RE = re.compile(r"[а-яёіїєґ]", re.I)
_FOREIGN_DIACRITIC_RE = re.compile(r"[à-öø-ÿąćęłńóśźżčďěňřšťůžğış]", re.I)
_NON_EUROPEAN_SCRIPT_RE = re.compile(
    r"[\u0370-\u03FF\u0590-\u05FF\u0600-\u06FF\u0900-\u097F"
    r"\u0E00-\u0E7F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]"
)
_BARCODE_RE = re.compile(r"^\d{8,14}$")
_SERVING_NUM_RE = re.compile(r"(\d+(?:[.,]\d+)?)")


def _parse_float(value: str | None) -> float | None:
    if not value:
        return None
    try:
        num = float(str(value).strip().replace(",", "."))
    except ValueError:
        return None
    return num if math.isfinite(num) else None


def _clean_text(value: str | None, max_len: int = 160) -> str:
    if not value:
        return ""
    text = re.sub(r"\s+", " ", str(value)).strip(" ,;:-")
    return text[:max_len]


def _pick_category(categories_en: str) -> str:
    low = (categories_en or "").lower()
    if any(k in low for k in ("milk", "dairy", "yogurt", "cheese", "kefir", "butter", "cream")):
        return "Молочные"
    if any(k in low for k in ("meat", "poultry", "chicken", "beef", "pork", "sausage", "ham")):
        return "Мясо и птица"
    if any(k in low for k in ("fish", "seafood", "tuna", "salmon", "shrimp")):
        return "Рыба"
    if any(k in low for k in ("bread", "bakery", "biscuit", "cookie", "cake", "pastry", "wafer")):
        return "Выпечка и сладости"
    if any(k in low for k in ("chocolate", "candy", "sweet", "confection", "ice cream", "dessert")):
        return "Выпечка и сладости"
    if any(k in low for k in ("beverage", "drink", "juice", "soda", "water", "tea", "coffee")):
        return "Напитки"
    if any(k in low for k in ("cereal", "pasta", "noodle", "rice", "grain", "oat", "flour")):
        return "Крупы и гарниры"
    if any(k in low for k in ("snack", "chip", "crisp", "nut", "seed", "popcorn")):
        return "Снеки и орехи"
    if any(k in low for k in ("sauce", "condiment", "dressing", "ketchup", "mayonnaise", "oil")):
        return "Соусы и добавки"
    if any(k in low for k in ("fruit", "vegetable", "salad", "berry")):
        return "Овощи и фрукты"
    return "Магазинные продукты"


def _row_to_candidate(row: dict[str, str]) -> dict[str, Any] | None:
    code = (row.get("code") or "").strip()
    if not _BARCODE_RE.match(code):
        return None

    countries_raw = (row.get("countries_tags") or "").lower()
    if not countries_raw:
        return None
    countries = {c.strip() for c in countries_raw.split(",") if c.strip()}
    if not (countries & TARGET_COUNTRIES):
        return None

    # Prefer clean Cyrillic name.
    name_base = _clean_text(row.get("product_name"), 140)
    if not name_base or len(name_base) < 3:
        return None
    if not _CYRILLIC_RE.search(name_base):
        return None
    if _NON_EUROPEAN_SCRIPT_RE.search(name_base) or _FOREIGN_DIACRITIC_RE.search(name_base):
        return None

    # Require complete, sane macros per 100 g.
    kcal = _parse_float(row.get("energy-kcal_100g"))
    if kcal is None:
        kj = _parse_float(row.get("energy_100g"))
        if kj is not None and kj >= 0:
            kcal = kj / 4.184
    protein = _parse_float(row.get("proteins_100g"))
    carbs = _parse_float(row.get("carbohydrates_100g"))
    fat = _parse_float(row.get("fat_100g"))
    if kcal is None or protein is None or carbs is None or fat is None:
        return None
    if not (0 <= kcal <= 950 and 0 <= protein <= 100 and 0 <= carbs <= 100 and 0 <= fat <= 100):
        return None
    if protein + carbs + fat > 105:
        return None
    approx = 4 * protein + 4 * carbs + 9 * fat
    if kcal > 25 and abs(kcal - approx) > max(120, 0.45 * kcal):
        return None

    brand = _clean_text((row.get("brands") or "").split(",", 1)[0], 60)
    if brand and (_NON_EUROPEAN_SCRIPT_RE.search(brand) or _FOREIGN_DIACRITIC_RE.search(brand)):
        brand = ""
    display = name_base
    if brand and brand.lower() not in name_base.lower():
        display = f"{name_base} · {brand}"[:195]

    serving_g = _parse_float(row.get("serving_quantity"))
    if serving_g is None:
        m = _SERVING_NUM_RE.search(row.get("serving_size") or "")
        if m:
            serving_g = _parse_float(m.group(1))
    if serving_g is not None and not (5 <= serving_g <= 1000):
        serving_g = None

    # Detect Ukrainian vs Russian naming lightly for translation language tag.
    is_uk = bool(re.search(r"[іїєґ]", name_base, re.I)) or ("en:ukraine" in countries)
    is_ru = "en:russia" in countries or "en:belarus" in countries or "en:kazakhstan" in countries

    return {
        "barcode": code,
        "display": display,
        "name_base": name_base,
        "brand": brand,
        "category": _pick_category(row.get("categories_en") or ""),
        "kcal": round(kcal, 1),
        "protein": round(protein, 1),
        "carbs": round(carbs, 1),
        "fat": round(fat, 1),
        "serving_g": round(serving_g, 1) if serving_g is not None else 100.0,
        "is_ukraine": "en:ukraine" in countries,
        "primary_lang": "uk" if (is_uk and not is_ru) else "ru",
        "norm_key": (normalize_text(name_base), normalize_text(brand)),
    }


def _open_stream(source: str):
    if source.startswith("http://") or source.startswith("https://"):
        req = urllib.request.Request(
            source, headers={"User-Agent": "TelegramPersonalHub/1.0 (OFF bulk importer)"}
        )
        raw = urllib.request.urlopen(req, timeout=60)
        return gzip.GzipFile(fileobj=raw, mode="rb")
    if source.endswith(".gz"):
        return gzip.open(source, "rb")
    return open(source, "rb")


def _insert_batch(session: Session, batch: list[dict[str, Any]]) -> tuple[int, int]:
    food_ids: list[int] = []
    for rec in batch:
        item = CatalogItem(
            source="openfoodfacts",
            source_id=rec["barcode"],
            name=rec["display"],
            name_original=rec["display"],
            name_ru=rec["display"],
            name_uk=rec["display"] if rec["is_ukraine"] else None,
            category=rec["category"],
            type="ingredient",
            kcal=rec["kcal"],
            protein=rec["protein"],
            carbs=rec["carbs"],
            fat=rec["fat"],
            serving_size=rec["serving_g"],
            serving_unit="g",
            source_url=f"https://world.openfoodfacts.org/product/{rec['barcode']}",
            is_active=True,
        )
        session.add(item)
        session.flush()
        food_ids.append(item.id)

        session.add(
            FoodBarcode(
                food_id=item.id,
                barcode=rec["barcode"],
                source_code="openfoodfacts",
            )
        )
        session.add(
            FoodTranslation(
                food_id=item.id,
                language=rec["primary_lang"],
                name=rec["display"],
                translation_source="openfoodfacts",
                translation_status="verified",
                review_status="approved",
                is_primary=True,
            )
        )
        other_lang = "ru" if rec["primary_lang"] == "uk" else ("uk" if rec["is_ukraine"] else None)
        if other_lang:
            session.add(
                FoodTranslation(
                    food_id=item.id,
                    language=other_lang,
                    name=rec["display"],
                    translation_source="openfoodfacts",
                    translation_status="verified",
                    review_status="approved",
                    is_primary=False,
                )
            )
        session.add(
            NutrientProfile(
                food_id=item.id,
                reference_amount=100,
                reference_unit="g",
                kcal=rec["kcal"],
                protein=rec["protein"],
                carbs=rec["carbs"],
                fat=rec["fat"],
                source_code="openfoodfacts",
                source_record_id=rec["barcode"],
                is_primary=True,
                review_status="approved",
            )
        )
        session.add(
            FoodServing(
                food_id=item.id,
                amount=100,
                unit="g",
                grams=100.0,
                description="100 г",
                is_default=(rec["serving_g"] == 100.0),
                source_code="openfoodfacts",
            )
        )
        if rec["serving_g"] != 100.0:
            session.add(
                FoodServing(
                    food_id=item.id,
                    amount=1,
                    unit="serving",
                    grams=rec["serving_g"],
                    description=f"Порция ({int(round(rec['serving_g']))} г)",
                    is_default=True,
                    source_code="openfoodfacts",
                )
            )

    terms_count = 0
    for food_id in food_ids:
        terms_count += rebuild_search_terms_for_food_id(session, food_id)
    session.commit()
    return len(food_ids), terms_count


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", default=OFF_DUMP_URL, help="Local .csv/.csv.gz path or HTTP URL")
    parser.add_argument("--limit", type=int, default=30000, help="Max clean products to import")
    parser.add_argument("--batch-size", type=int, default=500)
    parser.add_argument("--commit", action="store_true")
    args = parser.parse_args()

    csv.field_size_limit(sys.maxsize)
    session = SessionLocal()
    try:
        existing_barcodes = {
            row[0] for row in session.query(FoodBarcode.barcode).all() if row[0]
        }
        existing_sids = {
            row[0]
            for row in session.query(CatalogItem.source_id)
            .filter(CatalogItem.source == "openfoodfacts")
            .all()
            if row[0]
        }
        seen_names: set[tuple[str, str]] = set()

        if args.commit:
            off_source = session.get(FoodSource, "openfoodfacts")
            if off_source is not None:
                off_source.storage_permission = True
                off_source.approval_status = "approved"
                off_source.license = "Open Database License (ODbL) 1.0"
                off_source.attribution_required = True
                session.commit()

        scanned = 0
        accepted = 0
        inserted = 0
        terms_total = 0
        ua_count = 0
        batch: list[dict[str, Any]] = []
        samples: list[str] = []

        with _open_stream(args.source) as raw_stream:
            reader = csv.DictReader(
                (line.decode("utf-8", errors="replace") for line in raw_stream),
                delimiter="\t",
            )
            for row in reader:
                scanned += 1
                if scanned % 250000 == 0:
                    print(
                        f"scanned={scanned} accepted={accepted} ua={ua_count} inserted={inserted}",
                        flush=True,
                    )
                cand = _row_to_candidate(row)
                if cand is None:
                    continue
                if cand["barcode"] in existing_barcodes or cand["barcode"] in existing_sids:
                    continue
                if not cand["norm_key"][0] or cand["norm_key"] in seen_names:
                    continue

                seen_names.add(cand["norm_key"])
                existing_barcodes.add(cand["barcode"])
                accepted += 1
                if cand["is_ukraine"]:
                    ua_count += 1
                if len(samples) < 12:
                    samples.append(f"{cand['barcode']} | {cand['display']} | {cand['kcal']} kcal | UA={cand['is_ukraine']}")

                if args.commit:
                    batch.append(cand)
                    if len(batch) >= args.batch_size:
                        ins, tms = _insert_batch(session, batch)
                        inserted += ins
                        terms_total += tms
                        batch.clear()

                if accepted >= args.limit:
                    break

        if args.commit and batch:
            ins, tms = _insert_batch(session, batch)
            inserted += ins
            terms_total += tms
            batch.clear()

        print(json.dumps({
            "scanned": scanned,
            "accepted": accepted,
            "ukraine_tagged": ua_count,
            "inserted": inserted,
            "terms_rebuilt": terms_total,
            "committed": args.commit,
        }, ensure_ascii=False))
        for s in samples:
            print("  SAMPLE:", s)
    finally:
        session.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
