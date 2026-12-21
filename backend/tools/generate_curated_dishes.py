"""Generate a clean curated catalog of everyday RU/UK/EN dishes & fitness foods via Gemini.

Writes a validated JSON file ready for ``import_curated_dishes.py``.
Never prints or logs API keys.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import sys
import time
from typing import Any

import httpx

SYSTEM_INSTRUCTION = """You are a certified nutritionist building a clean, accurate food catalog for Ukrainian and Russian-speaking users.
Return ONLY a valid JSON array of food objects. Each object must have EXACTLY these keys:
- "slug": lowercase ASCII unique id (a-z, 0-9, underscore)
- "ru": concise natural Russian name (capitalize first letter)
- "uk": concise natural Ukrainian name (capitalize first letter)
- "en": concise natural English name (capitalize first letter)
- "category": one of ["Супы", "Каши и завтраки", "Основные блюда", "Фастфуд и стритфуд", "Салаты", "Напитки", "Спортпит и ПП", "Выпечка и сладости", "Снеки и орехи", "Соусы и добавки"]
- "type": "prepared_meal" or "ingredient"
- "kcal": realistic calories per 100g/100ml (number, 0..900)
- "protein": grams per 100g/100ml (number, 0..100)
- "carbs": grams per 100g/100ml (number, 0..100)
- "fat": grams per 100g/100ml (number, 0..100)
- "serving_g": typical single serving weight in grams/ml (integer, 5..600)
- "serving_label": short Russian label like "1 тарелка", "1 порция", "1 шт", "1 стакан", "1 чашка", "1 ст. л."

Make sure macros are nutritionally realistic and kcal ≈ 4*protein + 4*carbs + 9*fat (within ~15%).
No duplicate dishes.
"""

CATEGORY_PROMPTS: list[tuple[str, str]] = [
    ("Супы", "Generate 40 everyday soups popular in Ukraine/CIS and globally (borscht with pork/chicken/beef/vegetarian, solyanka, rassolnik, okroshka on kefir/kvass, chicken noodle soup, mushroom cream soup, pumpkin cream soup, pea soup, kharcho, tom yum, miso soup, ukha, kapustniak, bograch, beetroot soup, cheese soup, lentil soup, minestrone, gazpacho, ramen broth, pho bo, etc.)."),
    ("Каши и завтраки", "Generate 50 everyday porridges & breakfasts (oatmeal on water/milk, buckwheat, rice, bulgur, couscous, quinoa, pearl barley, millet, semolina, corn porridge, syrniki fried/baked/with raisins, lazy varenyky, pancakes/oladyi, crepes plain/with cottage cheese/meat/jam/condensed milk, fried eggs, scrambled eggs, omelette plain/cheese/veggies, shakshuka, eggs benedict, granola, muesli, avocado toast, bruschetta, cottage cheese with sour cream/berries, chia pudding, smoothie bowl, etc.)."),
    ("Основные блюда", "Generate 70 popular home-cooked main dishes (plov chicken/beef/pork, cutlets chicken/pork/beef/fish/turkey, Kiev cutlet, meatballs/tefteli, cabbage rolls/golubtsi, stuffed peppers, beef stroganoff, goulash, pork/chicken chop, baked/fried potato, mashed potato, potato pancakes/draniki/deruny, cottage cheese casserole, banosh, varenyky with potato/cottage cheese/cherry/cabbage, pelmeni boiled/fried, manti, khinkali, cheburek, khachapuri Adjarian/Imeretian, samsa, pasta carbonara/bolognese/pesto/alfredo, lasagna, mac and cheese, macaroni navy style, vegetable stew, baked salmon/mackerel/hake/cod, fried pike-perch, grilled chicken thigh/drumstick/wings, pork shashlik, chicken shashlik, roasted duck, etc.)."),
    ("Фастфуд и стритфуд", "Generate 50 popular fast-food & street-food dishes (shawarma chicken/beef/falafel/cheese, doner, kebab, hamburger, cheeseburger, double cheeseburger, Big Mac, chicken burger, fish burger, nuggets, chicken strips, wings KFC style, French fries, potato wedges, cheese sticks, pizza Margherita/Pepperoni/Four Cheese/Hawaiian/Meat Lovers/BBQ Chicken, hot dog, French hot dog, sushi Philadelphia/California/Salmon Maki/Cucumber Maki/Baked Roll/Tempura Roll, poke bowl salmon/tuna/chicken, wok noodles chicken/beef/shrimp, fried rice with chicken/egg, falafel, burrito, quesadilla, taco, corn dog, etc.)."),
    ("Салаты", "Generate 40 popular salads (Olivier with sausage/chicken, vinaigrette, Caesar with chicken/shrimp/salmon, Greek, Herring under a fur coat/shuba, crab stick salad, Mimosa, coleslaw, fresh vegetable salad with oil/sour cream, Caprese, Korean carrot, sauerkraut, pickled cucumbers, pickled tomatoes, beet salad with garlic/walnuts, warm beef salad, tuna salad, avocado shrimp salad, radish cucumber salad, seaweed salad/chuka, hummus veggie bowl, etc.)."),
    ("Напитки", "Generate 45 popular drinks & coffees (espresso, americano, cappuccino on regular/oat/almond/lactose-free milk, latte on regular/oat/almond milk, flat white, raf coffee, mocha, iced latte, bumble coffee, cocoa on milk, matcha latte, hot chocolate, black tea/green tea unsweetened/with sugar, uzvar, compote, mors, kvass, lemonade, orange/apple/grapefruit/tomato/pomegranate juice, kefir 1%/2.5%, ryazhenka 2.5%/4%, ayran, tan, milkshake, berry smoothie, Coca-Cola/Zero, Pepsi, energy drink, isotonic drink, coconut water, etc.)."),
    ("Спортпит и ПП", "Generate 45 sports nutrition & healthy-eating staples (whey protein powder, whey isolate, casein protein, mass gainer, vegan pea/soy protein, protein bar 20g/low sugar, protein cookie, protein pudding, protein shake RTD, BCAA, creatine monohydrate, peanut butter, almond butter, cashew butter, tahini, chia seeds, flax seeds, hemp seeds, rice cakes, buckwheat cakes, corn cakes, crisp bread, tofu firm/silken, tempeh, edamame, boiled chickpeas, boiled red/green lentils, boiled mung bean, Greek yogurt 0%/2%/10%, skyr, cottage cheese 0%/5%/9%, egg whites liquid, rice noodles, soba, shirataki, etc.)."),
    ("Выпечка и сладости", "Generate 55 popular bakery items & desserts (croissant plain/chocolate/almond, Napoleon cake, honey cake/medovik, Prague cake, Kyiv cake, tiramisu, New York cheesecake, chocolate brownie, blueberry muffin, donut glazed/filled, eclair, cinnamon roll/Cinnabon, apple strudel, charlotte, waffle, Belgian waffle, glazed curd snack/syrok, marshmallow/zefir, marmalade, pastila, halva sunflower/sesame, condensed milk/sgushchenka, boiled condensed milk, dark chocolate 70%/85%, milk chocolate, white chocolate, Nutella, Snickers, Twix, Mars, Bounty, KitKat, Raffaello, Ferrero Rocher, oatmeal cookies, Marie biscuits, gingerbread/pryanik, baklava, ice cream plombir/chocolate/fruit sorbet, etc.)."),
    ("Снеки и орехи", "Generate 30 popular snacks & nuts (potato chips salted/paprika/cheese, tortilla chips/nachos, popcorn salted/sweet/cheese, salted peanuts, roasted almonds, walnuts, cashews, hazelnuts, pistachios, Brazil nuts, macadamia, pumpkin seeds, sunflower seeds, dried apricots, prunes, dates, raisins, dried figs, dried mango, banana chips, beef jerky, chicken jerky, crab sticks, salted pretzels, breadsticks/grissini, cheese puffs, sunflower kozinaki, etc.)."),
    ("Соусы и добавки", "Generate 30 popular sauces & condiments (sour cream 10%/15%/20%, mayonnaise 67%/light 30%, ketchup, mustard Dijon/Russian, soy sauce, teriyaki sauce, pesto, BBQ sauce, cheese sauce, garlic sauce, tartar sauce, Caesar dressing, sweet chili sauce, sriracha, balsamic glaze, olive oil, sunflower oil, coconut oil, avocado oil, butter 82.5%, ghee, honey, strawberry jam, raspberry jam, maple syrup, agave syrup, cream cheese Philadelphia, melted cheese, adjika, horseradish, etc.)."),
]


def _resolve_key(env_file: Path | None) -> str:
    for var in ("GEMINI_API_KEY", "GOOGLE_API_KEY", "gemini"):
        val = os.getenv(var, "").strip()
        if val:
            return val
    if env_file and env_file.is_file():
        found: dict[str, str] = {}
        for line in env_file.read_text(encoding="utf-8", errors="replace").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            if k in {"GEMINI_API_KEY", "GOOGLE_API_KEY", "gemini"} and v.strip():
                found[k] = v.strip().strip('"').strip("'")
        for var in ("GEMINI_API_KEY", "GOOGLE_API_KEY", "gemini"):
            if var in found:
                return found[var]
    return ""


def _fetch_category(api_key: str, model: str, category: str, prompt: str) -> list[dict[str, Any]]:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    payload = {
        "system_instruction": {"parts": [{"text": SYSTEM_INSTRUCTION}]},
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.2,
            "responseMimeType": "application/json",
            "responseSchema": {
                "type": "ARRAY",
                "items": {
                    "type": "OBJECT",
                    "properties": {
                        "slug": {"type": "STRING"},
                        "ru": {"type": "STRING"},
                        "uk": {"type": "STRING"},
                        "en": {"type": "STRING"},
                        "category": {"type": "STRING"},
                        "type": {"type": "STRING"},
                        "kcal": {"type": "NUMBER"},
                        "protein": {"type": "NUMBER"},
                        "carbs": {"type": "NUMBER"},
                        "fat": {"type": "NUMBER"},
                        "serving_g": {"type": "INTEGER"},
                        "serving_label": {"type": "STRING"},
                    },
                    "required": [
                        "slug", "ru", "uk", "en", "category", "type",
                        "kcal", "protein", "carbs", "fat", "serving_g", "serving_label",
                    ],
                },
            },
        },
    }
    last_err: Exception | None = None
    for attempt in range(1, 6):
        try:
            resp = httpx.post(
                url,
                headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                json=payload,
                timeout=120,
            )
            if resp.status_code in {429, 500, 502, 503, 504}:
                last_err = RuntimeError(f"HTTP {resp.status_code}")
                time.sleep(min(25.0, 2.0 ** attempt))
                continue
            if resp.status_code != 200:
                raise RuntimeError(f"Gemini HTTP {resp.status_code}: {resp.text[:300]}")
            data = resp.json()
            parts = ((data.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
            text = "".join(p.get("text", "") for p in parts if isinstance(p, dict)).strip()
            items = json.loads(text)
            if not isinstance(items, list):
                raise ValueError(f"{category}: expected JSON array")
            return items
        except (httpx.HTTPError, ValueError) as exc:
            last_err = exc
            time.sleep(min(20.0, 2.0 ** attempt))
    raise RuntimeError(f"{category}: failed after retries ({last_err})")


def _validate_item(raw: dict[str, Any], fallback_category: str) -> dict[str, Any] | None:
    slug = re.sub(r"[^a-z0-9_]+", "_", str(raw.get("slug") or "").lower()).strip("_")[:100]
    ru = str(raw.get("ru") or "").strip()[:180]
    uk = str(raw.get("uk") or "").strip()[:180]
    en = str(raw.get("en") or "").strip()[:180]
    if not slug or not ru or not uk or not en:
        return None
    try:
        kcal = round(float(raw["kcal"]), 1)
        p = round(float(raw["protein"]), 1)
        c = round(float(raw["carbs"]), 1)
        f = round(float(raw["fat"]), 1)
        serving_g = max(5, min(600, int(round(float(raw["serving_g"])))))
    except (KeyError, TypeError, ValueError):
        return None
    if not (0 <= kcal <= 950 and 0 <= p <= 100 and 0 <= c <= 100 and 0 <= f <= 100):
        return None
    if p + c + f > 105:
        return None
    approx = 4 * p + 4 * c + 9 * f
    if kcal > 25 and abs(kcal - approx) > max(80, 0.35 * kcal):
        return None
    item_type = str(raw.get("type") or "prepared_meal").strip()
    if item_type not in {"prepared_meal", "ingredient"}:
        item_type = "prepared_meal"
    serving_label = str(raw.get("serving_label") or f"{serving_g} г").strip()[:80]
    return {
        "source_id": f"curated_v2:{slug}",
        "ru": ru,
        "uk": uk,
        "en": en,
        "category": fallback_category,
        "type": item_type,
        "kcal": kcal,
        "protein": p,
        "carbs": c,
        "fat": f,
        "serving_g": serving_g,
        "serving_label": serving_label,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--env-file", type=Path, default=None)
    parser.add_argument("--model", default="gemini-3.5-flash-lite")
    args = parser.parse_args()

    api_key = _resolve_key(args.env_file)
    if not api_key:
        print("ERROR: missing Gemini API key", file=sys.stderr)
        return 1

    all_items: list[dict[str, Any]] = []
    seen_slugs: set[str] = set()
    seen_ru: set[str] = set()

    for category, prompt in CATEGORY_PROMPTS:
        raw_items = _fetch_category(api_key, args.model, category, prompt)
        kept = 0
        for raw in raw_items:
            if not isinstance(raw, dict):
                continue
            item = _validate_item(raw, category)
            if not item:
                continue
            if item["source_id"] in seen_slugs or item["ru"].lower() in seen_ru:
                continue
            seen_slugs.add(item["source_id"])
            seen_ru.add(item["ru"].lower())
            all_items.append(item)
            kept += 1
        print(f"category={category!r} raw={len(raw_items)} kept={kept} total={len(all_items)}", flush=True)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(all_items, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"DONE total_curated={len(all_items)} output={args.output}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
