import type { CatalogFoodItem } from './food-catalog';

export function dedupeSearchFoods<T extends { id?: string; name: string }>(foods: T[]): T[] {
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  return foods.filter((food) => {
    if (food.id) {
      if (seenIds.has(food.id)) return false;
      seenIds.add(food.id);
    }
    const key = normalize(food.name);
    if (seenNames.has(key)) return false;
    seenNames.add(key);
    return true;
  });
}

export function mergeSearchFoods(
  serverActive: boolean,
  serverFoods: CatalogFoodItem[],
  remoteFoods: CatalogFoodItem[],
  localFoods: CatalogFoodItem[],
): CatalogFoodItem[] {
  return dedupeSearchFoods(
    serverActive ? [...serverFoods, ...remoteFoods] : [...remoteFoods, ...localFoods],
  );
}

/**
 * Combine server, remote and local results with personal foods.
 *
 * Personal foods are private and never appear in the server index, so they must
 * always be matched against the query independently of whether the server
 * returned any global results. Global results keep their server ranking; personal
 * foods are appended after them.
 */
export function combineSearchResults(
  serverActive: boolean,
  serverFoods: CatalogFoodItem[],
  remoteFoods: CatalogFoodItem[],
  localFoods: CatalogFoodItem[],
  personalFoods: CatalogFoodItem[],
  query: string,
): CatalogFoodItem[] {
  const matches = (food: CatalogFoodItem) =>
    foodSearchMatches(food.name, food.category, query, food.searchTerms);
  const personalMatches = personalFoods.filter(matches);
  // serverFoods and remoteFoods are already query-matched by their providers;
  // only the local catalog needs explicit filtering when the server is inactive.
  const base = serverActive
    ? [...serverFoods, ...remoteFoods]
    : [...remoteFoods, ...localFoods.filter(matches)];
  return dedupeSearchFoods([...base, ...personalMatches]);
}

const translations: [string, string[]][] = [
 ['мандарин', ['mandarin', 'mandarins', 'tangerine', 'tangerines', 'clementine', 'clementines', 'мандарины', 'мандарини']],
 ['яблоко', ['apple', 'apples', 'яблуко', 'яблука']], ['банан', ['banana', 'bananas', 'банан', 'банани']],
 ['апельсин', ['orange', 'oranges', 'апельсин', 'апельсини']], ['груша', ['pear', 'pears', 'груша', 'груші']],
 ['виноград', ['grape', 'grapes', 'виноград', 'виноград']], ['киви', ['kiwi', 'kiwifruit', 'ківі', 'киви']],
 ['персик', ['peach', 'peaches', 'персик', 'персики']], ['нектарин', ['nectarine', 'nectarines', 'нектарин', 'нектарини']],
 ['абрикос', ['apricot', 'apricots', 'абрикос', 'абрикоси']], ['слива', ['plum', 'plums', 'слива', 'сливи']],
 ['черешня', ['sweet cherry', 'sweet cherries', 'cherry', 'cherries', 'черешня', 'черешні']],
 ['вишня', ['sour cherry', 'sour cherries', 'вишня', 'вишні']], ['клубника', ['strawberry', 'strawberries', 'полуниця', 'полуниці']],
 ['малина', ['raspberry', 'raspberries', 'малина', 'малини']], ['черника', ['bilberry', 'bilberries', 'черника', 'чорниця']],
 ['голубика', ['blueberry', 'blueberries', 'голубика', 'лохина']], ['смородина', ['currant', 'blackcurrant', 'black currant', 'смородина', 'смородина чорна']],
 ['арбуз', ['watermelon', 'watermelons', 'кавун', 'кавуни']], ['дыня', ['melon', 'melons', 'cantaloupe', 'диня', 'дині']],
 ['хурма', ['persimmon', 'persimmons', 'хурма', 'хурму']], ['гранат', ['pomegranate', 'pomegranates', 'гранат', 'гранат']],
 ['грейпфрут', ['grapefruit', 'grapefruits', 'грейпфрут', 'грейпфрути']], ['помело', ['pomelo', 'pomelos', 'помело']],
 ['ананас', ['pineapple', 'pineapples', 'ананас', 'ананаси']], ['манго', ['mango', 'mangoes', 'манго']],
 ['лимон', ['lemon', 'lemons', 'лимон', 'лимони']], ['лайм', ['lime', 'limes', 'лайм', 'лайми']],
 ['папайя', ['papaya', 'papayas', 'папая']], ['финики', ['date', 'dates', 'фінік', 'фініки']],
 ['куриная грудка', ['chicken breast', 'chicken fillet', 'куряча грудка', 'куряче філе']],
 ['курица', ['chicken', 'курка', 'курятина']], ['индейка', ['turkey', 'індичка']],
 ['говядина', ['beef', 'яловичина']], ['свинина', ['pork', 'свинина']], ['лосось', ['salmon', 'сьомга', 'лосось']],
 ['тунец', ['tuna', 'тунець']], ['яйцо', ['egg', 'eggs', 'яйце', 'яйця']], ['творог', ['cottage cheese', 'quark', 'сир кисломолочний']],
 ['йогурт', ['yogurt', 'yoghurt', 'йогурт']], ['молоко', ['milk', 'молоко']], ['сыр', ['cheese', 'сир']],
 ['рис', ['rice', 'рис']], ['гречка', ['buckwheat', 'гре́чка', 'гречка']], ['овсянка', ['oatmeal', 'porridge oats', 'вівсянка']],
 ['макароны', ['pasta', 'макарони', 'паста']], ['хлеб', ['bread', 'хліб']], ['картофель', ['potato', 'potatoes', 'картопля', 'картошка', 'картошку', 'картошки']],
 ['варёный', ['отварной', 'отварная', 'отварные', 'варёная', 'варёные', 'варёное', 'boiled']],
 ['запечённый', ['запечённая', 'запечённое', 'запечённые', 'запеченный', 'запеченная', 'baked']],
 ['жареный', ['жареная', 'жареное', 'жареные', 'fried']],
 ['тушёный', ['тушёная', 'тушёное', 'тушёные', 'тушеный', 'stewed']],
 ['готовый', ['готовая', 'готовое', 'готовые', 'ready']],
 ['помидор', ['tomato', 'tomatoes', 'томат', 'помідор', 'помідори']], ['огурец', ['cucumber', 'cucumbers', 'огірок', 'огірки']],
 ['морковь', ['carrot', 'carrots', 'морква']], ['лук', ['onion', 'onions', 'цибуля']], ['колбаса', ['sausage', 'sausages', 'ковбаса', 'ковбаса']],
 ['сосиски', ['frankfurter', 'frankfurters', 'sausages', 'сосиски']], ['суп', ['soup', 'суп']],
 ['апельсиновый сок', ['orange juice', 'апельсиновий сік']], ['ккал', ['calories', 'calorie', 'kcal', 'калорії']],
];

const normalize = (value: string) => value.toLocaleLowerCase().normalize('NFKC').replace(/[’'`´]/g, '').replace(/[–—−‑]/g, ' ').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
const aliasPairs = translations.flatMap(([canonical, aliases]) => aliases.map(alias => [normalize(alias), normalize(canonical)] as const)).sort((a, b) => b[0].length - a[0].length);
const tokenStems: Record<string, string[]> = {
 'курица': ['кур'], 'говядина': ['говяж', 'говядин'], 'свинина': ['свин'], 'картофель': ['картоф'],
 'варёный': ['вар'], 'вареный': ['вар'], 'вареныи': ['вар'], 'отварной': ['вар'], 'отварнои': ['вар'], 'запечённый': ['запеч'], 'запеченный': ['запеч'], 'запеченныи': ['запеч'], 'жареный': ['жарен'], 'жареныи': ['жарен'], 'тушёный': ['тушен'], 'тушеный': ['тушен'], 'тушеныи': ['тушен'], 'готовый': ['готов'], 'готовыи': ['готов'],
 'морковь': ['морков'], 'огурец': ['огур'], 'вишня': ['виш'], 'черешня': ['череш'], 'гречка': ['греч'],
 'овсянка': ['овсян'], 'яйцо': ['яйц'], 'клубника': ['клубник', 'полуниц'], 'голубика': ['голубик', 'лохин'],
 'смородина': ['смородин'], 'малина': ['малин'], 'персик': ['персик'], 'абрикос': ['абрикос'], 'слива': ['слив'],
 'арбуз': ['арбуз', 'кавун'], 'дыня': ['дын', 'дыня'], 'мандарины': ['мандарин', 'мандарин'],
 'мандарин': ['мандарин'], 'апельсин': ['апельсин'], 'яблоко': ['яблок'], 'банан': ['банан'], 'груша': ['груш'],
};

export function foodSearchMatches(name: string, category: string, rawQuery: string, extraTerms: string[] = []) {
 const query = normalize(rawQuery);
 if (!query) return true;
 const normalizedName = [name, ...extraTerms].map(normalize).join(' '), normalizedCategory = normalize(category);
 if (normalizedName.includes(query) || normalizedCategory.includes(query)) return true;
 let translated = ` ${query} `;
 for (const [alias, canonical] of aliasPairs) {
  if (translated.includes(` ${alias} `)) translated = translated.replaceAll(` ${alias} `, ` ${canonical} `);
 }
 const tokens = translated.split(/[^\p{L}\p{N}]+/u).filter(token => token.length > 1 && !['the', 'and', 'with', 'fresh', 'raw', 'of', 'a', 'с', 'и', 'на', 'для'].includes(token));
 return tokens.length > 0 && tokens.every(token => [token,...(tokenStems[token]||[])].some(stem => normalizedName.includes(stem) || normalizedCategory.includes(stem)));
}
