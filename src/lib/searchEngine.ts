import { convertLayout, getStem } from './utils';

export interface SearchableProduct {
  id: string | number;
  name?: string;
  brand?: string;
  category?: string;
  article?: string;
  description?: string;
  price?: number;
  stock?: number;
  type?: 'auto' | 'plumbing' | string;
  image?: string;
  image_url?: string;
  created_at?: string;
  [key: string]: any;
}

export interface SearchProductsOptions {
  preferredMode?: 'auto' | 'plumbing';
  strictMode?: boolean;
  category?: string | null;
  brands?: string[];
  minPrice?: number;
  maxPrice?: number;
  sortBy?: 'relevance' | 'popular' | 'price_asc' | 'price_desc' | 'newest';
  offset?: number;
  limit?: number;
}

export interface SearchProductsResult<T extends SearchableProduct> {
  items: T[];
  totalCount: number;
  usedLayoutFallback: boolean;
  usedFuzzyFallback: boolean;
}

// Curated Ukrainian / Russian / English auto-parts, MTZ & plumbing synonym groups.
// Every word in a group expands to the other stems/terms in the same group (at lower weight than exact match).
const SYNONYM_GROUPS: string[][] = [
  ['олива', 'масло', 'мастило', 'oil'],
  ['фільтр', 'фильтр', 'filter'],
  ['антифриз', 'тосол', 'antifreeze', 'tosol'],
  ['акумулятор', 'аккумулятор', 'акб', 'battery'],
  ['гальмівний', 'тормозний', 'тормозной'],
  ['колодки', 'колодка', 'накладки', 'накладка'],
  ['підшипник', 'подшипник'],
  ['ремінь', 'ремень'],
  ['свічка', 'свічки', 'свеча', 'свечи'],
  ['двірники', 'двірник', 'дворники', 'щітка', 'щітки', 'щетка', 'щетки', 'склоочисник'],
  ['лампа', 'лампочка', 'автолампа', 'лампи'],
  ['амортизатор', 'стійка', 'стойка'],
  ['пильник', 'пильовик', 'пыльник'],
  ['сальник', 'манжета'],
  ['прокладка', 'ущільнювач', 'уплотнитель'],
  ['шарова', 'шаровий', 'кульова', 'кульовий'],
  ['герметик', 'силікон', 'силикон'],
  ['змішувач', 'смеситель'],
  ['кран', 'вентиль'],
  ['шланг', 'рукав'],
  ['фітинг', 'фітінг', 'фитинг'],
  ['сифон', 'сіфон'],
  ['насос', 'помпа'],
  ['відвід', 'коліно', 'кутник', 'уголок'],
  ['трійник', 'тройник'],
  ['перехідник', 'переходник'],
  ['запобіжник', 'предохранитель'],
  ['дзеркало', 'зеркало'],
  ['хомут', 'стяжка'],
  ['болт', 'гвинт', 'винт'],
  ['полив', 'зрошення', 'орошение'],
  ['бош', 'bosch'],
  ['кастрол', 'castrol'],
  ['шелл', 'шел', 'shell'],
  ['мотул', 'мотюль', 'motul'],
  ['мобіл', 'мобіль', 'mobil'],
  ['зік', 'zic'],
  ['ельф', 'elf'],
  ['гроє', 'грое', 'grohe'],
  ['рехау', 'rehau'],
  ['кніпекс', 'knipex'],
  ['хансгрое', 'hansgrohe'],
  ['вд', 'wd'],
  ['вд40', 'wd40'],
  ['мтз', 'mtz'],
  ['ваз', 'vaz'],
  ['газ', 'gaz'],
  ['заз', 'zaz'],
  ['камаз', 'kamaz'],
  ['юмз', 'yumz'],
  ['дизель', 'дт'],
];

const STOP_WORDS = new Set([
  'купити', 'купить', 'замовити', 'заказать', 'ціна', 'цена',
  'в', 'на', 'з', 'із', 'зі', 'для', 'і', 'та', 'й', 'не',
  'що', 'це', 'а', 'але', 'чи', 'або', 'як', 'про', 'до', 'по',
  'біля', 'під', 'над', 'через', 'при', 'від', 'от', 'с', 'и',
]);

// Map Ukrainian & Russian lookalike vowels/consonants so e.g. "фильтр" matches "фільтр", "подшипник" matches "підшипник"
export function foldCyrillic(str: string): string {
  return str
    .toLowerCase()
    .replace(/[’'`]/g, '')
    .replace(/[іїы]/g, 'и')
    .replace(/[єэё]/g, 'е')
    .replace(/ґ/g, 'г')
    .replace(/[ьъ]/g, '');
}

function normalizeText(str: string): string {
  return String(str ?? '')
    .toLowerCase()
    .replace(/[’'`]/g, "'")
    .trim();
}

function tokenize(str: string): string[] {
  const norm = normalizeText(str);
  if (!norm) return [];
  const matches = norm.match(/[a-zа-яіїєґёъыэ0-9]+/g);
  return matches ? matches : [];
}

function compactAlnum(str: string): string {
  return normalizeText(str).replace(/[^a-zа-яіїєґёъыэ0-9]/g, '');
}

function getSafeStem(word: string): string {
  const stem = getStem(word);
  // Prevent overly short 2-char stems from causing noisy matches
  return stem.length >= 3 ? stem : word;
}

// Precompute fast synonym lookup keyed by word, stem, and folded form
const SYNONYM_LOOKUP = new Map<string, string[]>();
for (const group of SYNONYM_GROUPS) {
  const expandedForms = new Set<string>();
  for (const w of group) {
    expandedForms.add(w);
    const st = getSafeStem(w);
    if (st.length >= 3) expandedForms.add(st);
  }
  const list = Array.from(expandedForms);
  for (const w of group) {
    const keys = new Set<string>([w, getSafeStem(w), foldCyrillic(w), foldCyrillic(getSafeStem(w))]);
    for (const k of keys) {
      if (!k || k.length < 2) continue;
      const existing = SYNONYM_LOOKUP.get(k);
      if (existing) {
        SYNONYM_LOOKUP.set(k, Array.from(new Set([...existing, ...list])));
      } else {
        SYNONYM_LOOKUP.set(k, list);
      }
    }
  }
}

interface IndexedProduct {
  nameNorm: string;
  nameWords: string[];
  nameFolded: string[];
  nameCompact: string;
  brandWords: string[];
  brandFolded: string[];
  brandCompact: string;
  categoryWords: string[];
  categoryFolded: string[];
  articleNorm: string;
  articleCompact: string;
  articleWords: string[];
  descWords: string[];
  descFolded: string[];
  hasPhoto: boolean;
}

const productIndexCache = new WeakMap<object, IndexedProduct>();

function getIndexedProduct(product: SearchableProduct): IndexedProduct {
  const cached = productIndexCache.get(product);
  if (cached) return cached;

  const nameNorm = normalizeText(product.name || '');
  const nameWords = tokenize(nameNorm);
  const nameFolded = nameWords.map(foldCyrillic);
  const nameCompact = compactAlnum(nameNorm);

  const brandWords = tokenize(product.brand || '');
  const brandFolded = brandWords.map(foldCyrillic);
  const brandCompact = compactAlnum(product.brand || '');

  const categoryWords = tokenize(product.category || '');
  const categoryFolded = categoryWords.map(foldCyrillic);

  const articleNorm = normalizeText(product.article || '');
  const articleCompact = compactAlnum(articleNorm);
  const articleWords = tokenize(articleNorm);

  const descWords = tokenize(product.description || '');
  const descFolded = descWords.map(foldCyrillic);

  const img = String(product.image_url || product.image || '').trim();
  const hasPhoto = Boolean(img) && !img.includes('placeholder') && !img.startsWith('data:image/svg');

  const indexed: IndexedProduct = {
    nameNorm,
    nameWords,
    nameFolded,
    nameCompact,
    brandWords,
    brandFolded,
    brandCompact,
    categoryWords,
    categoryFolded,
    articleNorm,
    articleCompact,
    articleWords,
    descWords,
    descFolded,
    hasPhoto,
  };
  productIndexCache.set(product, indexed);
  return indexed;
}

interface QueryToken {
  raw: string;
  stem: string;
  folded: string;
  foldedStem: string;
  compact: string;
  hasDigit: boolean;
  isPureNumber: boolean;
  synonyms: Array<{ term: string; stem: string; folded: string }>;
}

function buildQueryTokens(rawQuery: string): {
  tokens: QueryToken[];
  phraseNorm: string;
  phraseCompact: string;
} {
  const phraseNorm = normalizeText(rawQuery);
  const phraseCompact = compactAlnum(rawQuery);

  // Split by whitespace and separators while keeping hyphenated codes intact first (e.g. 10w-40, wd-40, mtz-80)
  const rawParts = phraseNorm
    .replace(/[,;:+()"/\\]+/g, ' ')
    .split(/\s+/)
    .map((p) => p.trim())
    .filter(Boolean);

  let filtered = rawParts.filter((p) => !STOP_WORDS.has(p));
  if (filtered.length === 0) filtered = rawParts;

  const tokens: QueryToken[] = filtered.map((part) => {
    const clean = part.replace(/^-+|-+$/g, '');
    const raw = clean || part;
    const stem = getSafeStem(raw);
    const folded = foldCyrillic(raw);
    const foldedStem = foldCyrillic(stem);
    const compact = compactAlnum(raw);
    const hasDigit = /\d/.test(raw);
    const isPureNumber = /^\d+$/.test(raw);

    // Collect synonyms from exact, stem, and folded forms
    const synRaw = new Set<string>();
    for (const key of [raw, stem, folded, foldedStem, compact]) {
      const found = SYNONYM_LOOKUP.get(key);
      if (found) {
        for (const s of found) {
          if (s !== raw && s !== stem && foldCyrillic(s) !== folded) {
            synRaw.add(s);
          }
        }
      }
    }

    const synonyms = Array.from(synRaw).map((term) => ({
      term,
      stem: getSafeStem(term),
      folded: foldCyrillic(getSafeStem(term)),
    }));

    return {
      raw,
      stem,
      folded,
      foldedStem,
      compact,
      hasDigit,
      isPureNumber,
      synonyms,
    };
  });

  return { tokens, phraseNorm, phraseCompact };
}

/**
 * Checks if a single word matches a query term at WORD START (prefix boundary).
 * Never matches in the middle of an alphabetic word (e.g. "олив" will NEVER match "полив").
 */
function wordPrefixMatch(
  words: string[],
  foldedWords: string[],
  token: QueryToken,
  allowFuzzy1Edit = false
): 'exact_first' | 'exact' | 'prefix_first' | 'prefix' | 'folded' | 'synonym_first' | 'synonym' | 'fuzzy' | null {
  let best: 'exact_first' | 'exact' | 'prefix_first' | 'prefix' | 'folded' | 'synonym_first' | 'synonym' | 'fuzzy' | null = null;
  const rank = {
    exact_first: 8,
    exact: 7,
    prefix_first: 6,
    prefix: 5,
    folded: 4,
    synonym_first: 3,
    synonym: 2,
    fuzzy: 1,
  };
  const consider = (cand: keyof typeof rank) => {
    if (!best || rank[cand] > rank[best]) best = cand;
  };

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const fw = foldedWords[i];

    // 1. Exact whole word match
    if (w === token.raw) {
      if (i === 0) return 'exact_first';
      consider('exact');
      continue;
    }

    // 2. Prefix / stem match at word boundary
    if (
      w.startsWith(token.raw) ||
      (token.stem.length >= 3 && w.startsWith(token.stem) && !token.isPureNumber)
    ) {
      consider(i === 0 ? 'prefix_first' : 'prefix');
      continue;
    }

    // 3. UA/RU orthographic folded match at word boundary (e.g. "фильтр" <-> "фільтр", "подшипник" <-> "підшипник")
    if (
      !token.isPureNumber &&
      (fw === token.folded ||
        (token.folded.length >= 3 && fw.startsWith(token.folded)) ||
        (token.foldedStem.length >= 3 && fw.startsWith(token.foldedStem)))
    ) {
      consider('folded');
      continue;
    }

    // 4. Synonym word-start match (e.g. "олива" -> "масло", "масла", "мастило")
    for (const syn of token.synonyms) {
      if (
        w === syn.term ||
        (syn.stem.length >= 3 && w.startsWith(syn.stem)) ||
        (syn.folded.length >= 3 && fw.startsWith(syn.folded)) ||
        (syn.term.length === 2 && w === syn.term)
      ) {
        consider(i === 0 ? 'synonym_first' : 'synonym');
        break;
      }
    }

    // 5. Optional 1-character typo tolerance for longer words (>= 5 chars) when strict search returned 0 results
    if (allowFuzzy1Edit && !best && token.folded.length >= 5 && fw.length >= 4) {
      const candidatePrefix = fw.slice(0, Math.min(fw.length, token.folded.length + 1));
      if (isWithinOneEdit(token.folded, candidatePrefix) || isWithinOneEdit(token.folded, fw)) {
        consider('fuzzy');
      }
    }
  }

  return best;
}

function isWithinOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      edits++;
      if (edits > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else {
        i++;
        j++;
      }
    }
  }
  if (i < a.length || j < b.length) edits++;
  return edits <= 1;
}

function scoreSingleToken(
  idx: IndexedProduct,
  token: QueryToken,
  allowFuzzy: boolean
): number {
  let tokenScore = 0;

  // 1. Article match (OEM / part codes — allows substring inside article if >= 3 chars)
  if (idx.articleCompact && token.compact.length >= 2) {
    if (idx.articleCompact === token.compact) {
      tokenScore = Math.max(tokenScore, 900);
    } else if (idx.articleCompact.startsWith(token.compact)) {
      tokenScore = Math.max(tokenScore, 520);
    } else if (token.compact.length >= 3 && idx.articleCompact.includes(token.compact)) {
      tokenScore = Math.max(tokenScore, 360);
    }
  }

  // 2. Name match (highest priority for natural language searches)
  const nameHit = wordPrefixMatch(idx.nameWords, idx.nameFolded, token, allowFuzzy);
  if (nameHit === 'exact_first') tokenScore = Math.max(tokenScore, 260);
  else if (nameHit === 'exact') tokenScore = Math.max(tokenScore, 200);
  else if (nameHit === 'prefix_first') tokenScore = Math.max(tokenScore, 185);
  else if (nameHit === 'prefix') tokenScore = Math.max(tokenScore, 150);
  else if (nameHit === 'folded') tokenScore = Math.max(tokenScore, 125);
  else if (nameHit === 'synonym_first') tokenScore = Math.max(tokenScore, 135);
  else if (nameHit === 'synonym') tokenScore = Math.max(tokenScore, 85);
  else if (nameHit === 'fuzzy') tokenScore = Math.max(tokenScore, 60);

  // Alphanumeric compact code in name (e.g. "10w40" matching "10W-40", "wd40" matching "WD-40", "мтз80" matching "МТЗ-80")
  if (token.hasDigit && !token.isPureNumber && token.compact.length >= 3 && idx.nameCompact.includes(token.compact)) {
    tokenScore = Math.max(tokenScore, 165);
  }

  // 3. Brand match
  const brandHit = wordPrefixMatch(idx.brandWords, idx.brandFolded, token, allowFuzzy);
  if (brandHit === 'exact_first' || brandHit === 'exact') tokenScore = Math.max(tokenScore, 140);
  else if (brandHit === 'prefix_first' || brandHit === 'prefix' || brandHit === 'folded') tokenScore = Math.max(tokenScore, 105);
  else if (brandHit === 'synonym_first' || brandHit === 'synonym') tokenScore = Math.max(tokenScore, 85);
  else if (brandHit === 'fuzzy') tokenScore = Math.max(tokenScore, 50);

  // 4. Category match
  const catHit = wordPrefixMatch(idx.categoryWords, idx.categoryFolded, token, false);
  if (catHit === 'exact_first' || catHit === 'exact') tokenScore = Math.max(tokenScore, 85);
  else if (catHit === 'prefix_first' || catHit === 'prefix' || catHit === 'folded') tokenScore = Math.max(tokenScore, 68);
  else if (catHit === 'synonym_first' || catHit === 'synonym') tokenScore = Math.max(tokenScore, 52);

  // 5. Description match (word-boundary ONLY, strictly lower weight than name/brand/category)
  if (tokenScore === 0) {
    const descHit = wordPrefixMatch(idx.descWords, idx.descFolded, token, false);
    if (descHit === 'exact_first' || descHit === 'exact') tokenScore = 24;
    else if (descHit === 'prefix_first' || descHit === 'prefix' || descHit === 'folded') tokenScore = 18;
    else if (descHit === 'synonym_first' || descHit === 'synonym') tokenScore = 12;
  }

  return tokenScore;
}

function scoreProductAgainstQuery(
  product: SearchableProduct,
  tokens: QueryToken[],
  phraseNorm: string,
  phraseCompact: string,
  preferredMode?: 'auto' | 'plumbing',
  allowFuzzy = false
): number {
  const idx = getIndexedProduct(product);

  // Fast exact full-article shortcut
  if (phraseCompact.length >= 3 && idx.articleCompact === phraseCompact) {
    return 1500 + (Number(product.stock) > 0 ? 20 : 0);
  }

  let totalScore = 0;

  // Every meaningful search keyword must match at least one field (AND semantics)
  for (const token of tokens) {
    const s = scoreSingleToken(idx, token, allowFuzzy);
    if (s <= 0) return 0;
    totalScore += s;
  }

  // Whole-phrase bonuses in product name
  if (phraseNorm.length >= 2) {
    if (idx.nameNorm === phraseNorm) {
      totalScore += 420;
    } else if (idx.nameNorm.startsWith(phraseNorm)) {
      totalScore += 220;
    } else if (tokens.length > 1 && idx.nameNorm.includes(phraseNorm)) {
      totalScore += 150;
    } else if (phraseCompact.length >= 4 && /\d/.test(phraseCompact) && idx.nameCompact.includes(phraseCompact)) {
      totalScore += 140;
    }
  }

  // Mild preference for active storefront section (Auto vs Plumbing) so equally relevant items appear first,
  // while still letting strong exact matches from the other section surface naturally.
  if (preferredMode && (product.type || 'auto') === preferredMode) {
    totalScore += 28;
  }

  // In-stock and real-photo tie-breakers (kept modest so relevance ALWAYS wins over stock count!)
  if (Number(product.stock) > 0) {
    totalScore += 18;
  }
  if (idx.hasPhoto) {
    totalScore += 5;
  }

  return totalScore;
}

function runScoredSearch<T extends SearchableProduct>(
  candidates: T[],
  rawQuery: string,
  preferredMode?: 'auto' | 'plumbing',
  allowFuzzy = false
): Array<{ item: T; score: number }> {
  const { tokens, phraseNorm, phraseCompact } = buildQueryTokens(rawQuery);
  if (tokens.length === 0) return [];

  const scored: Array<{ item: T; score: number }> = [];
  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    const score = scoreProductAgainstQuery(item, tokens, phraseNorm, phraseCompact, preferredMode, allowFuzzy);
    if (score > 0) {
      scored.push({ item, score });
    }
  }
  return scored;
}

export function filterAndRankProducts<T extends SearchableProduct>(
  products: T[],
  rawQuery: string,
  options: SearchProductsOptions = {}
): SearchProductsResult<T> {
  const {
    preferredMode,
    strictMode = false,
    category,
    brands,
    minPrice,
    maxPrice,
    sortBy = 'relevance',
    offset = 0,
    limit,
  } = options;

  const trimmed = rawQuery.trim();
  const brandSet = brands && brands.length > 0 ? new Set(brands) : null;

  // Apply structured catalog filters first (cheap O(n) pass)
  const candidates = products.filter((p) => {
    if (strictMode && preferredMode && (p.type || 'auto') !== preferredMode) return false;
    if (category && p.category !== category) return false;
    if (brandSet && !brandSet.has(String(p.brand || ''))) return false;
    const price = Number(p.price ?? 0);
    if (minPrice !== undefined && price < minPrice) return false;
    if (maxPrice !== undefined && price > maxPrice) return false;
    return true;
  });

  if (!trimmed) {
    const sliced = limit !== undefined ? candidates.slice(offset, offset + limit) : candidates.slice(offset);
    return {
      items: sliced,
      totalCount: candidates.length,
      usedLayoutFallback: false,
      usedFuzzyFallback: false,
    };
  }

  let usedLayoutFallback = false;
  let usedFuzzyFallback = false;

  // 1. Primary strict word-boundary + stem + UA/RU + synonym search
  let scored = runScoredSearch(candidates, trimmed, preferredMode, false);

  // 2. Wrong keyboard layout fallback (e.g. "jkbdf" -> "олива", "abkmn" -> "фільт") ONLY when primary returned 0 hits
  if (scored.length === 0) {
    const hasCyrillic = /[а-яіїєґёъыэ]/i.test(trimmed);
    const converted = convertLayout(trimmed, !hasCyrillic);
    if (converted && converted.toLowerCase() !== trimmed.toLowerCase()) {
      const layoutScored = runScoredSearch(candidates, converted, preferredMode, false);
      if (layoutScored.length > 0) {
        scored = layoutScored;
        usedLayoutFallback = true;
      }
    }
  }

  // 3. 1-character typo tolerance fallback ONLY when still 0 hits
  if (scored.length === 0) {
    const fuzzyScored = runScoredSearch(candidates, trimmed, preferredMode, true);
    if (fuzzyScored.length > 0) {
      scored = fuzzyScored;
      usedFuzzyFallback = true;
    }
  }

  // Sort results: relevance is default for search; explicit price/newest sorts override relevance
  if (sortBy === 'price_asc') {
    scored.sort((a, b) => (Number(a.item.price) || 0) - (Number(b.item.price) || 0) || b.score - a.score);
  } else if (sortBy === 'price_desc') {
    scored.sort((a, b) => (Number(b.item.price) || 0) - (Number(a.item.price) || 0) || b.score - a.score);
  } else if (sortBy === 'newest') {
    scored.sort((a, b) => String(b.item.created_at || '').localeCompare(String(a.item.created_at || '')) || b.score - a.score);
  } else {
    // Pure relevance order, with gentle tie-breakers (in-stock, alphabetical)
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const aStock = Number(a.item.stock) > 0 ? 1 : 0;
      const bStock = Number(b.item.stock) > 0 ? 1 : 0;
      if (bStock !== aStock) return bStock - aStock;
      return String(a.item.name || '').localeCompare(String(b.item.name || ''), 'uk');
    });
  }

  const totalCount = scored.length;
  const pageSlice = limit !== undefined ? scored.slice(offset, offset + limit) : scored.slice(offset);

  return {
    items: pageSlice.map((entry) => entry.item),
    totalCount,
    usedLayoutFallback,
    usedFuzzyFallback,
  };
}
