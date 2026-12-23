from datetime import date, datetime, timezone
from sqlalchemy import Boolean, CheckConstraint, Date, DateTime, Double, ForeignKey, Integer, String, Text, BigInteger, Index, JSON, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.database import Base

def now(): return datetime.now(timezone.utc)

class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    telegram_id: Mapped[int] = mapped_column(BigInteger, unique=True, index=True)
    username: Mapped[str | None] = mapped_column(String(64))
    first_name: Mapped[str] = mapped_column(String(128))
    last_name: Mapped[str | None] = mapped_column(String(128))
    last_city: Mapped[str | None] = mapped_column(String(120))
    calorie_target: Mapped[int] = mapped_column(Integer, default=2000, server_default=text("2000"))
    protein_target: Mapped[int] = mapped_column(Integer, default=120, server_default=text("120"))
    carbs_target: Mapped[int] = mapped_column(Integer, default=250, server_default=text("250"))
    fat_target: Mapped[int] = mapped_column(Integer, default=70, server_default=text("70"))
    water_target_ml: Mapped[int] = mapped_column(Integer, default=2200, server_default=text("2200"))
    evening_reminder_hour: Mapped[int | None] = mapped_column(Integer)
    reminder_tz_offset_min: Mapped[int] = mapped_column(Integer, default=120, server_default=text("120"))
    last_reminder_day: Mapped[str | None] = mapped_column(String(10))
    pro_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    notes: Mapped[list["Note"]] = relationship(cascade="all, delete-orphan")
    tasks: Mapped[list["Task"]] = relationship(cascade="all, delete-orphan")
    sessions: Mapped[list["FocusSession"]] = relationship(cascade="all, delete-orphan")
    meals: Mapped[list["MealEntry"]] = relationship(cascade="all, delete-orphan")

class Note(Base):
    __tablename__ = "notes"
    __table_args__ = (Index("ix_notes_user_updated", "user_id", "updated_at"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    content: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)

class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (Index("ix_tasks_user_completed", "user_id", "completed"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    completed: Mapped[bool] = mapped_column(Boolean, default=False)
    priority: Mapped[str] = mapped_column(String(10), default="medium")
    due_date: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    scheduled_date: Mapped[str | None] = mapped_column(String(10), index=True)
    scheduled_time: Mapped[str | None] = mapped_column(String(5))
    tags: Mapped[list | None] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)

class BodyWeight(Base):
    __tablename__ = "body_weights"
    __table_args__ = (
        Index("uq_body_weights_user_day", "user_id", "day", unique=True),
        CheckConstraint("grams BETWEEN 1000 AND 1000000", name="ck_body_weights_grams"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    day: Mapped[str] = mapped_column(String(10))
    grams: Mapped[int] = mapped_column(Integer)


class WaterLog(Base):
    __tablename__ = "water_logs"
    __table_args__ = (
        Index("uq_water_logs_user_day", "user_id", "day", unique=True),
        CheckConstraint("ml BETWEEN 0 AND 20000", name="ck_water_logs_ml"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    day: Mapped[str] = mapped_column(String(10))
    ml: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))


class AiUsageEvent(Base):
    __tablename__ = "ai_usage_events"
    __table_args__ = (
        Index("ix_ai_usage_events_user_created", "user_id", "created_at"),
        Index("ix_ai_usage_events_created", "created_at"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(24))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class DailyJournal(Base):
    __tablename__ = "daily_journals"
    __table_args__ = (
        Index("uq_daily_journals_user_day", "user_id", "day", unique=True),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    day: Mapped[str] = mapped_column(String(10))
    content: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)

class FocusSession(Base):
    __tablename__ = "focus_sessions"
    __table_args__ = (
        Index("ix_focus_user_finished", "user_id", "finished_at"),
        # Idempotency key scoped to one user; NULL means "legacy session".
        Index("uq_focus_sessions_user_client", "user_id", "client_id", unique=True),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    duration: Mapped[int] = mapped_column(Integer)
    mode: Mapped[str] = mapped_column(String(16))
    completed: Mapped[bool] = mapped_column(Boolean, default=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    client_id: Mapped[str | None] = mapped_column(String(36))

class MealEntry(Base):
    __tablename__ = "meal_entries"
    __table_args__ = (Index("ix_meals_user_day", "user_id", "day"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    day: Mapped[str] = mapped_column(String(10), index=True)
    meal_type: Mapped[str] = mapped_column(String(16), default="other")
    name: Mapped[str] = mapped_column(String(160))
    calories: Mapped[int] = mapped_column(Integer)
    # Macro snapshots are nullable: NULL = unknown, 0 = a known zero. New diary
    # entries created from a product/recipe with an unknown macro keep NULL.
    protein: Mapped[float | None] = mapped_column(Double)
    carbs: Mapped[float | None] = mapped_column(Double)
    fat: Mapped[float | None] = mapped_column(Double)
    ingredients: Mapped[str] = mapped_column(Text, default="")
    serving_grams: Mapped[int] = mapped_column(Integer, default=100, server_default=text("100"))
    base_serving_grams: Mapped[int] = mapped_column(Integer, default=100, server_default=text("100"))
    base_calories: Mapped[float] = mapped_column(Double, default=0, server_default=text("0"))
    base_protein: Mapped[float | None] = mapped_column(Double)
    base_carbs: Mapped[float | None] = mapped_column(Double)
    base_fat: Mapped[float | None] = mapped_column(Double)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)

class FoodFavorite(Base):
    __tablename__ = "food_favorites"
    __table_args__ = (Index("uq_favorite_user_key", "user_id", "food_key", unique=True),)
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    food_key: Mapped[str] = mapped_column(String(64))
    snapshot: Mapped[dict] = mapped_column(JSON)


class SavedRecipe(Base):
    __tablename__ = "saved_recipes"
    __table_args__ = (Index("ix_recipes_user_name", "user_id", "name"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(160))
    meal_type: Mapped[str] = mapped_column(String(16), default="lunch")
    ingredients: Mapped[list] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)

class CommunityFood(Base):
    __tablename__ = "community_foods"
    __table_args__ = (Index("ix_community_foods_barcode", "barcode", unique=True),
                      Index("ix_community_foods_prefix", "barcode_prefix"),
                      Index("ix_community_foods_normalized", "normalized_name"),
                      Index("ix_community_foods_normalized_prefix", "normalized_name",
                            postgresql_ops={"normalized_name": "varchar_pattern_ops"}))
    id: Mapped[int] = mapped_column(primary_key=True)
    barcode: Mapped[str] = mapped_column(String(14))
    barcode_prefix: Mapped[str | None] = mapped_column(String(7), index=True)
    name: Mapped[str] = mapped_column(String(200))
    normalized_name: Mapped[str | None] = mapped_column(String(200))
    brand: Mapped[str] = mapped_column(String(120), default="")
    kcal: Mapped[float] = mapped_column(Double, default=0)
    protein: Mapped[float] = mapped_column(Double, default=0)
    carbs: Mapped[float] = mapped_column(Double, default=0)
    fat: Mapped[float] = mapped_column(Double, default=0)
    source: Mapped[str] = mapped_column(String(32), default="community")
    submitted_by: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class PersonalFood(Base):
    """A user's own product with owner-supplied nutrients (per 100 g).

    Scoped to one account: rows are never shared, never indexed in the shared
    search, and never exported through the community catalog.  This is where a
    scanned barcode with missing macros, or a fully custom product, is saved so
    manual entries cannot pollute the shared database.
    """
    __tablename__ = "personal_foods"
    __table_args__ = (
        Index("uq_personal_foods_user_barcode", "user_id", "barcode", unique=True),
        Index("ix_personal_foods_user_name", "user_id", "name"),
        Index("ix_personal_foods_normalized", "normalized_name"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    barcode: Mapped[str | None] = mapped_column(String(14))
    barcode_prefix: Mapped[str | None] = mapped_column(String(7))
    name: Mapped[str] = mapped_column(String(200))
    normalized_name: Mapped[str | None] = mapped_column(String(200))
    brand: Mapped[str] = mapped_column(String(120), default="")
    kcal: Mapped[float] = mapped_column(Double, default=0)
    # Protein, carbs and fat are optional: an empty field means "unknown" and is
    # stored as NULL, never silently converted to zero. kcal is required.
    protein: Mapped[float | None] = mapped_column(Double)
    carbs: Mapped[float | None] = mapped_column(Double)
    fat: Mapped[float | None] = mapped_column(Double)
    serving_size: Mapped[float] = mapped_column(Double, default=100)
    serving_unit: Mapped[str] = mapped_column(String(8), default="g")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class CatalogItem(Base):
    """Curated, shared food catalog stored independently of barcode products.

    ``CommunityFood`` remains the user-contributed barcode catalog because its
    required barcode and submitter columns do not fit generic imported foods.
    This table is the PostgreSQL-backed curated catalog used by Nutrition.
    """
    __tablename__ = "catalog_foods"
    __table_args__ = (
        Index("uq_catalog_foods_source_source_id", "source", "source_id", unique=True),
        Index("ix_catalog_foods_type_name", "type", "name"),
        Index("ix_catalog_foods_category", "category"),
        Index("ix_catalog_foods_active", "is_active"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    source: Mapped[str] = mapped_column(String(32), default="builtin")
    source_id: Mapped[str | None] = mapped_column(String(200))
    name: Mapped[str] = mapped_column(String(200))
    name_original: Mapped[str | None] = mapped_column(String(200))
    name_ru: Mapped[str | None] = mapped_column(String(200))
    name_uk: Mapped[str | None] = mapped_column(String(200))
    category: Mapped[str] = mapped_column(String(80), default="Другое")
    type: Mapped[str] = mapped_column(String(16), default="ingredient")
    kcal: Mapped[float] = mapped_column(Double, default=0)
    protein: Mapped[float] = mapped_column(Double, default=0)
    carbs: Mapped[float] = mapped_column(Double, default=0)
    fat: Mapped[float] = mapped_column(Double, default=0)
    serving_size: Mapped[float] = mapped_column(Double, default=100)
    serving_unit: Mapped[str] = mapped_column(String(8), default="g")
    preparation_state: Mapped[str | None] = mapped_column(String(16))
    approximate: Mapped[bool] = mapped_column(Boolean, default=False)
    source_url: Mapped[str | None] = mapped_column(String(500))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)
    translations: Mapped[list["FoodTranslation"]] = relationship(
        cascade="all, delete-orphan", lazy="selectin")
    aliases: Mapped[list["FoodAlias"]] = relationship(
        cascade="all, delete-orphan", lazy="selectin")
    nutrient_profiles: Mapped[list["NutrientProfile"]] = relationship(
        cascade="all, delete-orphan", lazy="selectin")
    servings: Mapped[list["FoodServing"]] = relationship(
        cascade="all, delete-orphan", lazy="selectin")
    barcodes: Mapped[list["FoodBarcode"]] = relationship(
        cascade="all, delete-orphan", lazy="selectin")
    search_terms: Mapped[list["FoodSearchTerm"]] = relationship(
        cascade="all, delete-orphan")
    recipe_ingredients: Mapped[list["RecipeIngredient"]] = relationship(
        cascade="all, delete-orphan",
        foreign_keys="RecipeIngredient.recipe_food_id")
    recipe_details: Mapped["RecipeDetails | None"] = relationship(
        cascade="all, delete-orphan", uselist=False, single_parent=True)


class FoodSource(Base):
    """Registry of data providers and their licensing/storage permissions."""
    __tablename__ = "food_sources"
    code: Mapped[str] = mapped_column(String(32), primary_key=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    data_types: Mapped[str] = mapped_column(String(160), default="")
    acquisition_method: Mapped[str] = mapped_column(String(64), default="")
    license: Mapped[str] = mapped_column(String(160), default="")
    attribution_required: Mapped[bool] = mapped_column(Boolean, default=False)
    storage_permission: Mapped[bool] = mapped_column(Boolean, default=False)
    translation_permission: Mapped[bool] = mapped_column(Boolean, default=False)
    redistribution_permission: Mapped[bool] = mapped_column(Boolean, default=False)
    approval_status: Mapped[str] = mapped_column(String(16), default="pending")
    limitations: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class FoodTranslation(Base):
    __tablename__ = "food_translations"
    __table_args__ = (
        Index("uq_food_translations_food_language", "food_id", "language", unique=True),
        Index("ix_food_translations_language_name", "language", "name"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    food_id: Mapped[int] = mapped_column(ForeignKey("catalog_foods.id", ondelete="CASCADE"), index=True)
    language: Mapped[str] = mapped_column(String(16), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    translation_source: Mapped[str] = mapped_column(String(32), default="manual")
    translation_status: Mapped[str] = mapped_column(String(16), default="draft")
    review_status: Mapped[str] = mapped_column(String(16), default="pending")
    is_primary: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class FoodAlias(Base):
    __tablename__ = "food_aliases"
    __table_args__ = (
        Index("uq_food_aliases_food_language_alias", "food_id", "language", "alias", unique=True),
        Index("ix_food_aliases_alias", "alias"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    food_id: Mapped[int] = mapped_column(ForeignKey("catalog_foods.id", ondelete="CASCADE"), index=True)
    language: Mapped[str] = mapped_column(String(16), default="und")
    alias: Mapped[str] = mapped_column(String(200), nullable=False)
    alias_type: Mapped[str] = mapped_column(String(16), default="search")
    source_code: Mapped[str | None] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class NutrientProfile(Base):
    __tablename__ = "nutrient_profiles"
    __table_args__ = (
        Index("ix_nutrient_profiles_primary", "food_id", "is_primary"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    food_id: Mapped[int] = mapped_column(ForeignKey("catalog_foods.id", ondelete="CASCADE"), index=True)
    reference_amount: Mapped[float] = mapped_column(Double, default=100)
    reference_unit: Mapped[str] = mapped_column(String(8), default="g")
    kcal: Mapped[float | None] = mapped_column(Double)
    protein: Mapped[float | None] = mapped_column(Double)
    carbs: Mapped[float | None] = mapped_column(Double)
    fat: Mapped[float | None] = mapped_column(Double)
    fiber: Mapped[float | None] = mapped_column(Double)
    sugar: Mapped[float | None] = mapped_column(Double)
    sodium: Mapped[float | None] = mapped_column(Double)
    saturated_fat: Mapped[float | None] = mapped_column(Double)
    source_code: Mapped[str | None] = mapped_column(String(32))
    source_record_id: Mapped[str | None] = mapped_column(String(200))
    dataset_version: Mapped[str | None] = mapped_column(String(64))
    is_primary: Mapped[bool] = mapped_column(Boolean, default=True)
    review_status: Mapped[str] = mapped_column(String(16), default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class FoodServing(Base):
    __tablename__ = "food_servings"
    id: Mapped[int] = mapped_column(primary_key=True)
    food_id: Mapped[int] = mapped_column(ForeignKey("catalog_foods.id", ondelete="CASCADE"), index=True)
    amount: Mapped[float] = mapped_column(Double, default=100)
    unit: Mapped[str] = mapped_column(String(16), default="g")
    grams: Mapped[float | None] = mapped_column(Double)
    description: Mapped[str | None] = mapped_column(String(120))
    is_default: Mapped[bool] = mapped_column(Boolean, default=False)
    source_code: Mapped[str | None] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class FoodBarcode(Base):
    __tablename__ = "food_barcodes"
    __table_args__ = (
        Index("uq_food_barcodes_barcode", "barcode", unique=True),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    food_id: Mapped[int] = mapped_column(ForeignKey("catalog_foods.id", ondelete="CASCADE"), index=True)
    barcode: Mapped[str] = mapped_column(String(14), nullable=False)
    packaging_variant: Mapped[str | None] = mapped_column(String(120))
    source_code: Mapped[str | None] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class RecipeIngredient(Base):
    __tablename__ = "recipe_ingredients"
    __table_args__ = (
        Index("uq_recipe_ingredients_position", "recipe_food_id", "position", unique=True),
        Index("ix_recipe_ingredients_food", "recipe_food_id"),
        Index("ix_recipe_ingredients_ingredient", "ingredient_food_id"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    recipe_food_id: Mapped[int] = mapped_column(ForeignKey("catalog_foods.id", ondelete="CASCADE"))
    ingredient_food_id: Mapped[int | None] = mapped_column(ForeignKey("catalog_foods.id", ondelete="SET NULL"))
    ingredient_name: Mapped[str] = mapped_column(String(200), nullable=False)
    amount: Mapped[float | None] = mapped_column(Double)
    unit: Mapped[str | None] = mapped_column(String(16))
    grams: Mapped[float | None] = mapped_column(Double)
    preparation_state: Mapped[str | None] = mapped_column(String(16))
    edible_portion: Mapped[float | None] = mapped_column(Double)
    nutrient_snapshot: Mapped[dict | None] = mapped_column(JSON)
    position: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class RecipeDetails(Base):
    """Yield and quality metadata for one prepared meal.

    Ingredient composition lives in ``recipe_ingredients``; this row records
    what the nutrient calculation used as its denominator and how reliable the
    recipe mass is.
    """
    __tablename__ = "recipe_details"
    food_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_foods.id", ondelete="CASCADE"), primary_key=True
    )
    cooked_weight_grams: Mapped[float] = mapped_column(Double, nullable=False)
    uncooked_weight_grams: Mapped[float | None] = mapped_column(Double)
    portion_count: Mapped[int | None] = mapped_column(Integer)
    quality: Mapped[str] = mapped_column(String(16), default="estimated")
    calculation_method: Mapped[str] = mapped_column(
        String(32), default="ingredient_sum"
    )
    dataset_version: Mapped[str | None] = mapped_column(String(64))
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class FoodSearchTerm(Base):
    """Derived normalized search term for one catalog food.

    Rows are rebuilt from names, approved translations and aliases.  The table
    is an index, not a source of truth: ``catalog_foods``,
    ``food_translations`` and ``food_aliases`` stay authoritative.
    """
    __tablename__ = "food_search_terms"
    __table_args__ = (
        Index("uq_food_search_terms", "food_id", "language", "term_type",
              "normalized", unique=True),
        Index("ix_food_search_terms_normalized", "normalized"),
        Index("ix_food_search_terms_normalized_prefix", "normalized",
              postgresql_ops={"normalized": "varchar_pattern_ops"}),
        Index("ix_food_search_terms_food", "food_id"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    food_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_foods.id", ondelete="CASCADE"), index=True
    )
    language: Mapped[str] = mapped_column(String(16), default="und")
    term_type: Mapped[str] = mapped_column(String(16), default="canonical")
    term: Mapped[str] = mapped_column(String(200))
    normalized: Mapped[str] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Exercise(Base):
    """One row in the shared exercise library or a user's private library.

    System rows have ``user_id = NULL`` and ``is_system = True``.  Personal rows
    always belong to exactly one user.  Names are deliberately not globally
    unique: two users may create an exercise with the same name.
    """
    __tablename__ = "exercises"
    __table_args__ = (
        Index("ix_exercises_user_name", "user_id", "name"),
        Index("ix_exercises_system_name", "is_system", "name"),
        Index("ix_exercises_equipment", "equipment"),
        CheckConstraint(
            "(is_system AND user_id IS NULL) OR "
            "(NOT is_system AND user_id IS NOT NULL)",
            name="ck_exercises_ownership",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True
    )
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str | None] = mapped_column(Text)
    equipment: Mapped[str | None] = mapped_column(String(40))
    movement_type: Mapped[str | None] = mapped_column(String(40))
    is_system: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=now, onupdate=now
    )
    muscle_groups: Mapped[list["ExerciseMuscleGroup"]] = relationship(
        cascade="all, delete-orphan", order_by="ExerciseMuscleGroup.id"
    )


class MuscleGroup(Base):
    """Stable muscle-group key; localized labels live in the frontend."""
    __tablename__ = "muscle_groups"
    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(String(40), unique=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)


class ExerciseMuscleGroup(Base):
    """Primary or secondary muscle involvement for one exercise.

    No coefficients are stored: Workout 1.0 reports direct and secondary
    involvement separately and never treats secondary work as a full set.
    """
    __tablename__ = "exercise_muscle_groups"
    __table_args__ = (
        UniqueConstraint(
            "exercise_id", "muscle_group_id",
            name="uq_exercise_muscle_groups",
        ),
        Index("ix_exercise_muscle_groups_muscle", "muscle_group_id"),
        CheckConstraint(
            "role IN ('primary', 'secondary')",
            name="ck_exercise_muscle_groups_role",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    exercise_id: Mapped[int] = mapped_column(
        ForeignKey("exercises.id", ondelete="CASCADE"), index=True
    )
    muscle_group_id: Mapped[int] = mapped_column(
        ForeignKey("muscle_groups.id", ondelete="RESTRICT")
    )
    role: Mapped[str] = mapped_column(String(10), default="primary")
    exercise: Mapped["Exercise"] = relationship(back_populates="muscle_groups")
    muscle_group: Mapped["MuscleGroup"] = relationship()


class WorkoutProgram(Base):
    """A training program.  A user can have at most one active program."""
    __tablename__ = "workout_programs"
    __table_args__ = (
        Index("ix_workout_programs_user_status", "user_id", "status"),
        Index(
            "uq_workout_programs_active_user",
            "user_id",
            unique=True,
            postgresql_where=text("status = 'active'"),
            sqlite_where=text("status = 'active'"),
        ),
        CheckConstraint(
            "status IN ('draft', 'active', 'completed', 'archived')",
            name="ck_workout_programs_status",
        ),
        CheckConstraint(
            "duration_weeks BETWEEN 1 AND 104",
            name="ck_workout_programs_duration",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str | None] = mapped_column(Text)
    goal: Mapped[str | None] = mapped_column(String(40))
    duration_weeks: Mapped[int] = mapped_column(Integer)
    start_date: Mapped[date | None] = mapped_column(Date)
    status: Mapped[str] = mapped_column(String(16), default="draft")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=now, onupdate=now
    )
    weeks: Mapped[list["ProgramWeek"]] = relationship(
        cascade="all, delete-orphan", order_by="ProgramWeek.week_number"
    )


class ProgramWeek(Base):
    __tablename__ = "program_weeks"
    __table_args__ = (
        UniqueConstraint("program_id", "week_number", name="uq_program_weeks_number"),
        CheckConstraint("week_number BETWEEN 1 AND 104", name="ck_program_weeks_number"),
        CheckConstraint(
            "week_type IN ('normal', 'volume', 'intensity', 'deload', 'recovery', 'custom')",
            name="ck_program_weeks_type",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    program_id: Mapped[int] = mapped_column(
        ForeignKey("workout_programs.id", ondelete="CASCADE"), index=True
    )
    week_number: Mapped[int] = mapped_column(Integer)
    name: Mapped[str | None] = mapped_column(String(80))
    week_type: Mapped[str] = mapped_column(String(16), default="normal")
    notes: Mapped[str | None] = mapped_column(Text)
    program: Mapped["WorkoutProgram"] = relationship(back_populates="weeks")
    schedule_entries: Mapped[list["ProgramScheduleEntry"]] = relationship(
        cascade="all, delete-orphan",
        order_by="ProgramScheduleEntry.day_of_week",
    )


class WorkoutTemplate(Base):
    """A reusable workout (Push/Pull/Legs/...); never a historical record."""
    __tablename__ = "workout_templates"
    __table_args__ = (
        Index("ix_workout_templates_user_name", "user_id", "name"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=now, onupdate=now
    )
    exercises: Mapped[list["TemplateExercise"]] = relationship(
        cascade="all, delete-orphan",
        order_by="TemplateExercise.sort_order",
    )


class TemplateExercise(Base):
    __tablename__ = "template_exercises"
    __table_args__ = (
        Index("ix_template_exercises_template_order", "template_id", "sort_order"),
        CheckConstraint(
            "rest_seconds BETWEEN 0 AND 3600",
            name="ck_template_exercises_rest",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    template_id: Mapped[int] = mapped_column(
        ForeignKey("workout_templates.id", ondelete="CASCADE"), index=True
    )
    exercise_id: Mapped[int] = mapped_column(
        ForeignKey("exercises.id", ondelete="RESTRICT"), index=True
    )
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    notes: Mapped[str | None] = mapped_column(Text)
    rest_seconds: Mapped[int] = mapped_column(Integer, default=90)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=now, onupdate=now
    )
    template: Mapped["WorkoutTemplate"] = relationship(back_populates="exercises")
    exercise: Mapped["Exercise"] = relationship()
    sets: Mapped[list["TemplateExerciseSet"]] = relationship(
        cascade="all, delete-orphan",
        order_by="TemplateExerciseSet.set_number",
    )


class TemplateExerciseSet(Base):
    """A planned set.  Plan values are independent from the session snapshots."""
    __tablename__ = "template_exercise_sets"
    __table_args__ = (
        UniqueConstraint(
            "template_exercise_id", "set_number",
            name="uq_template_exercise_sets_number",
        ),
        CheckConstraint(
            "set_type IN ('warmup', 'working', 'drop', 'failure')",
            name="ck_template_exercise_sets_type",
        ),
        CheckConstraint(
            "target_reps_min BETWEEN 1 AND 100 AND target_reps_max BETWEEN 1 AND 100",
            name="ck_template_exercise_sets_reps",
        ),
        CheckConstraint(
            "target_reps_min <= target_reps_max",
            name="ck_template_exercise_sets_rep_range",
        ),
        CheckConstraint(
            "target_weight IS NULL OR (target_weight >= 0 AND target_weight <= 1000)",
            name="ck_template_exercise_sets_weight",
        ),
        CheckConstraint(
            "target_rir IS NULL OR (target_rir >= 0 AND target_rir <= 10)",
            name="ck_template_exercise_sets_rir",
        ),
        CheckConstraint(
            "target_rpe IS NULL OR (target_rpe >= 1 AND target_rpe <= 10)",
            name="ck_template_exercise_sets_rpe",
        ),
        CheckConstraint(
            "rest_seconds IS NULL OR (rest_seconds >= 0 AND rest_seconds <= 3600)",
            name="ck_template_exercise_sets_rest",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    template_exercise_id: Mapped[int] = mapped_column(
        ForeignKey("template_exercises.id", ondelete="CASCADE"), index=True
    )
    set_number: Mapped[int] = mapped_column(Integer)
    set_type: Mapped[str] = mapped_column(String(10), default="working")
    target_reps_min: Mapped[int] = mapped_column(Integer)
    target_reps_max: Mapped[int] = mapped_column(Integer)
    target_weight: Mapped[float | None] = mapped_column(Double)
    target_rir: Mapped[int | None] = mapped_column(Integer)
    target_rpe: Mapped[float | None] = mapped_column(Double)
    rest_seconds: Mapped[int | None] = mapped_column(Integer)
    template_exercise: Mapped["TemplateExercise"] = relationship(back_populates="sets")


class ProgramScheduleEntry(Base):
    """One weekday in a program week, optionally pointing at a template."""
    __tablename__ = "program_schedule_entries"
    __table_args__ = (
        UniqueConstraint(
            "program_week_id", "day_of_week",
            name="uq_program_schedule_day",
        ),
        CheckConstraint(
            "day_of_week BETWEEN 1 AND 7",
            name="ck_program_schedule_day",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    program_week_id: Mapped[int] = mapped_column(
        ForeignKey("program_weeks.id", ondelete="CASCADE"), index=True
    )
    day_of_week: Mapped[int] = mapped_column(Integer)
    template_id: Mapped[int | None] = mapped_column(
        ForeignKey("workout_templates.id", ondelete="SET NULL"), index=True
    )
    title: Mapped[str | None] = mapped_column(String(120))
    notes: Mapped[str | None] = mapped_column(Text)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    week: Mapped["ProgramWeek"] = relationship(back_populates="schedule_entries")
    template: Mapped["WorkoutTemplate | None"] = relationship()
    exercises: Mapped[list["ScheduleEntryExercise"]] = relationship(
        cascade="all, delete-orphan",
        order_by="ScheduleEntryExercise.sort_order",
    )


class ScheduleEntryExercise(Base):
    """Immutable-by-assignment copy of one template exercise for one week.

    Editing the source template never changes this row.  The snapshot keeps the
    exercise name so history remains readable after the library row is deleted.
    """
    __tablename__ = "schedule_entry_exercises"
    __table_args__ = (
        Index(
            "ix_schedule_entry_exercises_entry_order",
            "schedule_entry_id",
            "sort_order",
        ),
        Index(
            "uq_schedule_entry_exercises_source",
            "schedule_entry_id",
            "source_template_exercise_id",
            unique=True,
        ),
        CheckConstraint(
            "rest_seconds BETWEEN 0 AND 3600",
            name="ck_schedule_entry_exercises_rest",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    schedule_entry_id: Mapped[int] = mapped_column(
        ForeignKey("program_schedule_entries.id", ondelete="CASCADE"), index=True
    )
    source_template_exercise_id: Mapped[int | None] = mapped_column(
        ForeignKey("template_exercises.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    source_exercise_id: Mapped[int | None] = mapped_column(
        ForeignKey("exercises.id", ondelete="SET NULL"), nullable=True, index=True
    )
    exercise_name_snapshot: Mapped[str] = mapped_column(String(120))
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    notes: Mapped[str | None] = mapped_column(Text)
    rest_seconds: Mapped[int] = mapped_column(Integer, default=90)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=now, onupdate=now
    )
    entry: Mapped["ProgramScheduleEntry"] = relationship(back_populates="exercises")
    source_exercise: Mapped["Exercise | None"] = relationship()
    sets: Mapped[list["ScheduleEntrySet"]] = relationship(
        cascade="all, delete-orphan",
        order_by="ScheduleEntrySet.set_number",
    )


class ScheduleEntrySet(Base):
    """Planned set inside a weekly snapshot; independent from template sets."""
    __tablename__ = "schedule_entry_sets"
    __table_args__ = (
        UniqueConstraint(
            "schedule_entry_exercise_id", "set_number",
            name="uq_schedule_entry_sets_number",
        ),
        CheckConstraint(
            "set_type IN ('warmup', 'working', 'drop', 'failure')",
            name="ck_schedule_entry_sets_type",
        ),
        CheckConstraint(
            "target_reps_min BETWEEN 1 AND 100 AND target_reps_max BETWEEN 1 AND 100",
            name="ck_schedule_entry_sets_reps",
        ),
        CheckConstraint(
            "target_reps_min <= target_reps_max",
            name="ck_schedule_entry_sets_rep_range",
        ),
        CheckConstraint(
            "target_weight IS NULL OR (target_weight >= 0 AND target_weight <= 1000)",
            name="ck_schedule_entry_sets_weight",
        ),
        CheckConstraint(
            "target_rir IS NULL OR (target_rir >= 0 AND target_rir <= 10)",
            name="ck_schedule_entry_sets_rir",
        ),
        CheckConstraint(
            "target_rpe IS NULL OR (target_rpe >= 1 AND target_rpe <= 10)",
            name="ck_schedule_entry_sets_rpe",
        ),
        CheckConstraint(
            "rest_seconds IS NULL OR (rest_seconds >= 0 AND rest_seconds <= 3600)",
            name="ck_schedule_entry_sets_rest",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    schedule_entry_exercise_id: Mapped[int] = mapped_column(
        ForeignKey("schedule_entry_exercises.id", ondelete="CASCADE"), index=True
    )
    set_number: Mapped[int] = mapped_column(Integer)
    set_type: Mapped[str] = mapped_column(String(10), default="working")
    target_reps_min: Mapped[int] = mapped_column(Integer)
    target_reps_max: Mapped[int] = mapped_column(Integer)
    target_weight: Mapped[float | None] = mapped_column(Double)
    target_rir: Mapped[int | None] = mapped_column(Integer)
    target_rpe: Mapped[float | None] = mapped_column(Double)
    rest_seconds: Mapped[int | None] = mapped_column(Integer)
    exercise: Mapped["ScheduleEntryExercise"] = relationship(back_populates="sets")


class WorkoutSession(Base):
    """A factual workout.  It never depends on live template/program rows."""
    __tablename__ = "workout_sessions"
    __table_args__ = (
        Index("ix_workout_sessions_user_status", "user_id", "status"),
        Index("ix_workout_sessions_user_started", "user_id", "started_at"),
        Index(
            "uq_workout_sessions_user_client",
            "user_id",
            "client_id",
            unique=True,
        ),
        Index(
            "uq_workout_sessions_active_user",
            "user_id",
            unique=True,
            postgresql_where=text("status = 'in_progress'"),
            sqlite_where=text("status = 'in_progress'"),
        ),
        CheckConstraint(
            "status IN ('in_progress', 'completed', 'abandoned')",
            name="ck_workout_sessions_status",
        ),
        CheckConstraint(
            "duration_seconds IS NULL OR duration_seconds >= 0",
            name="ck_workout_sessions_duration",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    program_id: Mapped[int | None] = mapped_column(
        ForeignKey("workout_programs.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    program_week_id: Mapped[int | None] = mapped_column(
        ForeignKey("program_weeks.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    template_id: Mapped[int | None] = mapped_column(
        ForeignKey("workout_templates.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(120))
    status: Mapped[str] = mapped_column(String(16), default="in_progress")
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    duration_seconds: Mapped[int | None] = mapped_column(Integer)
    notes: Mapped[str | None] = mapped_column(Text)
    client_id: Mapped[str | None] = mapped_column(String(36))
    client_fingerprint: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=now, onupdate=now
    )
    exercises: Mapped[list["WorkoutSessionExercise"]] = relationship(
        cascade="all, delete-orphan",
        order_by="WorkoutSessionExercise.sort_order",
    )


class WorkoutSessionExercise(Base):
    __tablename__ = "workout_session_exercises"
    __table_args__ = (
        Index(
            "ix_workout_session_exercises_session_order",
            "session_id",
            "sort_order",
        ),
        Index(
            "uq_workout_session_exercises_operation",
            "session_id",
            "operation_key",
            unique=True,
        ),
        CheckConstraint(
            "status IN ('pending', 'completed', 'skipped')",
            name="ck_workout_session_exercises_status",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    session_id: Mapped[int] = mapped_column(
        ForeignKey("workout_sessions.id", ondelete="CASCADE"), index=True
    )
    source_exercise_id: Mapped[int | None] = mapped_column(
        ForeignKey("exercises.id", ondelete="SET NULL"), nullable=True, index=True
    )
    exercise_name_snapshot: Mapped[str] = mapped_column(String(120))
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    notes: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16), default="pending")
    operation_key: Mapped[str | None] = mapped_column(String(64))
    operation_fingerprint: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=now, onupdate=now
    )
    session: Mapped["WorkoutSession"] = relationship(back_populates="exercises")
    sets: Mapped[list["WorkoutSessionSet"]] = relationship(
        cascade="all, delete-orphan",
        order_by="WorkoutSessionSet.set_number",
    )


class WorkoutSessionSet(Base):
    __tablename__ = "workout_session_sets"
    __table_args__ = (
        UniqueConstraint(
            "session_exercise_id", "set_number",
            name="uq_workout_session_sets_number",
        ),
        Index(
            "uq_workout_session_sets_operation",
            "session_exercise_id",
            "operation_key",
            unique=True,
        ),
        CheckConstraint(
            "set_type IN ('warmup', 'working', 'drop', 'failure')",
            name="ck_workout_session_sets_type",
        ),
        CheckConstraint(
            "target_reps_min IS NULL OR target_reps_min BETWEEN 1 AND 100",
            name="ck_session_sets_target_reps_min",
        ),
        CheckConstraint(
            "target_reps_max IS NULL OR target_reps_max BETWEEN 1 AND 100",
            name="ck_session_sets_target_reps_max",
        ),
        CheckConstraint(
            "target_reps_min IS NULL OR target_reps_max IS NULL OR target_reps_min <= target_reps_max",
            name="ck_session_sets_target_rep_range",
        ),
        CheckConstraint(
            "target_weight IS NULL OR (target_weight >= 0 AND target_weight <= 1000)",
            name="ck_session_sets_target_weight",
        ),
        CheckConstraint(
            "target_rir IS NULL OR (target_rir >= 0 AND target_rir <= 10)",
            name="ck_session_sets_target_rir",
        ),
        CheckConstraint(
            "target_rpe IS NULL OR (target_rpe >= 1 AND target_rpe <= 10)",
            name="ck_session_sets_target_rpe",
        ),
        CheckConstraint(
            "actual_reps IS NULL OR actual_reps BETWEEN 0 AND 100",
            name="ck_session_sets_actual_reps",
        ),
        CheckConstraint(
            "actual_weight IS NULL OR (actual_weight >= 0 AND actual_weight <= 1000)",
            name="ck_session_sets_actual_weight",
        ),
        CheckConstraint(
            "actual_rir IS NULL OR (actual_rir >= 0 AND actual_rir <= 10)",
            name="ck_session_sets_actual_rir",
        ),
        CheckConstraint(
            "actual_rpe IS NULL OR (actual_rpe >= 1 AND actual_rpe <= 10)",
            name="ck_session_sets_actual_rpe",
        ),
        CheckConstraint(
            "rest_seconds IS NULL OR (rest_seconds >= 0 AND rest_seconds <= 3600)",
            name="ck_session_sets_rest",
        ),
        CheckConstraint(
            "NOT completed OR actual_reps IS NOT NULL",
            name="ck_session_sets_completed_reps",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    session_exercise_id: Mapped[int] = mapped_column(
        ForeignKey("workout_session_exercises.id", ondelete="CASCADE"),
        index=True,
    )
    set_number: Mapped[int] = mapped_column(Integer)
    set_type: Mapped[str] = mapped_column(String(10), default="working")
    target_reps_min: Mapped[int | None] = mapped_column(Integer)
    target_reps_max: Mapped[int | None] = mapped_column(Integer)
    target_weight: Mapped[float | None] = mapped_column(Double)
    target_rir: Mapped[int | None] = mapped_column(Integer)
    target_rpe: Mapped[float | None] = mapped_column(Double)
    actual_reps: Mapped[int | None] = mapped_column(Integer)
    actual_weight: Mapped[float | None] = mapped_column(Double)
    actual_rir: Mapped[int | None] = mapped_column(Integer)
    actual_rpe: Mapped[float | None] = mapped_column(Double)
    completed: Mapped[bool] = mapped_column(Boolean, default=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    rest_seconds: Mapped[int | None] = mapped_column(Integer)
    notes: Mapped[str | None] = mapped_column(Text)
    operation_key: Mapped[str | None] = mapped_column(String(64))
    operation_fingerprint: Mapped[str | None] = mapped_column(String(64))
    exercise: Mapped["WorkoutSessionExercise"] = relationship(back_populates="sets")


class MobileAuthChallenge(Base):
    __tablename__ = "mobile_auth_challenges"
    id: Mapped[int] = mapped_column(primary_key=True)
    challenge_id: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    nonce_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    code_challenge: Mapped[str] = mapped_column(String(128))
    device_name: Mapped[str] = mapped_column(String(120), default="Android")
    status: Mapped[str] = mapped_column(String(16), default="pending")
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class UserSession(Base):
    __tablename__ = "user_sessions"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )
    device_name: Mapped[str] = mapped_column(String(120), default="Android")
    access_token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    refresh_token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    previous_refresh_token_hash: Mapped[str | None] = mapped_column(String(64), index=True)
    access_expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    refresh_expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    last_used_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
