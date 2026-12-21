"""Tests for idempotent USDA machine-translation cleanup."""

from app.models.models import CatalogItem, FoodSearchTerm, FoodTranslation
from tools.clean_usda_translations import (
    clean_database_translations,
    clean_machine_translation,
)


def test_clean_machine_translation_fixes_english_tails_and_is_idempotent():
    cases = [
        (
            "ru",
            "Луковые кольца, в панировке, частично обжаренный, замороженный, приготовленный, разогретый в oven",
            "Луковые кольца, в панировке, частично обжаренный, замороженный, приготовленный, разогретый в духовке",
        ),
        (
            "ru",
            "Говядина, короткая поясничная часть, T-bone стейк, на кости, только отделяемое постное мясо, с удалением наружного жира до 1/8 дюйма, категория чойс, приготовленный, приготовленный на гриле",
            "Говядина, короткая поясничная часть, T-bone стейк, на кости, постная, приготовленный на гриле",
        ),
        (
            "ru",
            "Молоко, обезжиренный, жидкое, с добавлением витамин и витамин D (обезжиренный или обезжиренный)",
            "Молоко, обезжиренное, жидкое, с витаминами и витамин D",
        ),
        (
            "ru",
            "Фасоль, стручковый, зелёный, консервированный, обычный упаковка, отцеженные твёрдые части",
            "Фасоль, стручковый, зелёный, консервированный",
        ),
        (
            "ru",
            "Melons, канталупа, сырой",
            "Дыня, канталупа, сырой",
        ),
        (
            "ru",
            "Sugars, granulated",
            "Сахар, сахарный песок",
        ),
        (
            "ru",
            "Яйца, Grade, большой, яичный белок",
            "Яйца, большой, яичный белок",
        ),
        (
            "uk",
            "Цибулеві кільця, у паніровці, розігрітий у oven, категорія чойс",
            "Цибулеві кільця, у паніровці, розігрітий у духовці",
        ),
    ]
    for lang, raw, expected in cases:
        cleaned = clean_machine_translation(raw, lang)
        assert cleaned == expected, f"[{lang}] {raw!r} -> {cleaned!r}"
        assert clean_machine_translation(cleaned, lang) == cleaned


def test_clean_database_translations_only_updates_machine_and_reindexes(api):
    db = api.db
    machine_item = CatalogItem(
        source="test_clean",
        source_id="clean:1",
        name="Melons, cantaloupe, raw",
        name_original="Melons, cantaloupe, raw",
        category="Фрукты",
        type="ingredient",
        kcal=34,
        protein=0.8,
        carbs=8.2,
        fat=0.2,
        serving_size=100,
        serving_unit="g",
        is_active=True,
    )
    verified_item = CatalogItem(
        source="test_clean",
        source_id="clean:2",
        name="Verified food",
        name_original="Verified food",
        category="Тест",
        type="ingredient",
        kcal=100,
        protein=5,
        carbs=10,
        fat=2,
        serving_size=100,
        serving_unit="g",
        is_active=True,
    )
    db.add_all([machine_item, verified_item])
    db.commit()
    db.refresh(machine_item)
    db.refresh(verified_item)

    db.add_all([
        FoodTranslation(
            food_id=machine_item.id,
            language="ru",
            name="Melons, канталупа, сырой, категория чойс",
            translation_source="glossary",
            translation_status="machine",
            review_status="pending",
            is_primary=False,
        ),
        FoodTranslation(
            food_id=verified_item.id,
            language="ru",
            name="Ручной продукт, категория чойс",
            translation_source="manual",
            translation_status="verified",
            review_status="approved",
            is_primary=False,
        ),
    ])
    db.commit()

    dry = clean_database_translations(db, commit=False)
    assert dry["changed"] >= 1
    assert dry["committed"] is False
    # Not written yet
    unchanged = db.query(FoodTranslation).filter_by(food_id=machine_item.id, language="ru").one()
    assert "Melons" in unchanged.name

    applied = clean_database_translations(db, commit=True)
    assert applied["changed"] >= 1
    assert applied["committed"] is True

    updated = db.query(FoodTranslation).filter_by(food_id=machine_item.id, language="ru").one()
    assert updated.name == "Дыня, канталупа, сырой"

    # Verified translation must stay completely untouched.
    kept = db.query(FoodTranslation).filter_by(food_id=verified_item.id, language="ru").one()
    assert kept.name == "Ручной продукт, категория чойс"

    # Search terms rebuilt with cleaned Russian word.
    terms = [
        t.normalized
        for t in db.query(FoodSearchTerm).filter_by(food_id=machine_item.id, language="ru").all()
    ]
    assert any("дыня" in term for term in terms)
