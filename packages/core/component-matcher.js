// ============================================================================
// ASCII-TO-FIGMA CORE: COMPONENT MATCHER (component-matcher.js)
// Maps ASCII tags to UI Kit Registry components, most reliable strategy first:
//   exact name → case-insensitive → normalized → synonyms → whole-word match.
// No loose substring matching: "[Button]" must never resolve to an icon such as
// "radio_button_checked". Icon/logo pages are excluded — icons go through the
// "icon" property instead of being placed as tags.
// ============================================================================

import { isIconLikeEntry, isPrivateComponentName, registryEntries } from "./registry-tools.js";

// Keyed by normalized tag (lowercase, alphanumerics only)
const SYNONYMS = {
  btn: ["Button"],
  cta: ["Button"],
  input: ["Input", "Text Field", "TextField", "Text Input"],
  textfield: ["Text Field", "TextField", "Input"],
  textinput: ["Text Input", "Text Field", "Input"],
  search: ["SearchBar", "Search Bar", "Search Field", "Search Input"],
  searchbar: ["Search Bar", "Search Field", "Search Input"],
  searchfield: ["Search Field", "SearchBar", "Search Bar"],
  stats: ["StatCard", "Stat Card", "Metric"],
  stat: ["StatCard", "Stat Card", "Metric"],
  metric: ["StatCard", "Stat Card"],
  kpi: ["StatCard", "Stat Card", "Metric"],
  navbar: ["Navbar", "Nav Bar", "Navigation Bar", "Top Nav", "Header"],
  nav: ["Navbar", "Navigation Bar", "Top Nav"],
  topnav: ["Top Nav", "Navbar", "Navigation Bar"],
  header: ["Header", "Navbar", "Navigation Bar"],
  table: ["DataTable", "Data Table", "Table"],
  datatable: ["Data Table", "Table"],
  badge: ["Badge", "Tag"],
  tag: ["Tag", "Badge"],
  select: ["Select", "Select Input", "Dropdown"],
  dropdown: ["Dropdown", "Select", "Select Input"],
  toggle: ["Switch", "Toggle"],
  switch: ["Switch", "Toggle"],
  tabs: ["Tabs", "Segmented Control"],
  modal: ["Dialog", "Modal"],
  dialog: ["Dialog", "Modal"],
  drawer: ["Drawer", "Sidebar"]
};

const PREFERRED_WORDS = new Set(["primary", "default", "basic", "base", "standard", "main"]);
const WORD_MATCH_THRESHOLD = 68;

function singularize(token) {
  return token.length > 3 && token.endsWith("s") && !token.endsWith("ss") ? token.slice(0, -1) : token;
}

export function tokenize(name) {
  return String(name || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(singularize);
}

function normalize(name) {
  return String(name || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

const catalogCache = new WeakMap();

function buildCatalog(registry) {
  if (registry && typeof registry === "object" && catalogCache.has(registry)) return catalogCache.get(registry);

  const all = registryEntries(registry).map(def => ({
    def,
    name: def.name,
    lower: def.name.trim().toLowerCase(),
    normalized: normalize(def.name),
    tokens: tokenize(def.name),
    pageTokens: tokenize(def.pageName),
    isPrivate: isPrivateComponentName(def.name),
    isIconLike: isIconLikeEntry(def)
  }));
  // Private components can still be named explicitly (exact match), never guessed
  const exactPool = all.filter(e => !e.isIconLike);
  const fuzzyPool = exactPool.filter(e => !e.isPrivate);

  const catalog = { all, exactPool, fuzzyPool };
  if (registry && typeof registry === "object") catalogCache.set(registry, catalog);
  return catalog;
}

function wordMatchScore(tagTokens, entry) {
  if (tagTokens.length === 0) return 0;
  if (!tagTokens.every(t => entry.tokens.includes(t))) return 0;
  const extra = entry.tokens.length - tagTokens.length;
  let score = 70 - 5 * extra;
  if (tagTokens.some(t => entry.pageTokens.includes(t))) score += 5;
  if (entry.tokens.some(t => PREFERRED_WORDS.has(t))) score += 3;
  return score;
}

function result(entry, strategy, score, candidates = []) {
  return {
    componentName: entry ? entry.name : null,
    matched: Boolean(entry),
    strategy,
    score,
    def: entry ? entry.def : null,
    candidates
  };
}

export function matchComponent(rawTag, registry = {}) {
  const tag = String(rawTag || "").trim();
  const catalog = buildCatalog(registry);
  const lower = tag.toLowerCase();
  const normalized = normalize(tag);

  const exact = catalog.exactPool.find(e => e.name === tag);
  if (exact) return result(exact, "exact", 100);

  const caseless = catalog.exactPool.find(e => e.lower === lower);
  if (caseless) return result(caseless, "case-insensitive", 95);

  const normal = catalog.fuzzyPool.find(e => e.normalized === normalized);
  if (normal) return result(normal, "normalized", 90);

  for (const synonym of SYNONYMS[normalized] || []) {
    const synNormalized = normalize(synonym);
    const found = catalog.fuzzyPool.find(e => e.normalized === synNormalized);
    if (found) return result(found, "synonym", 85);
  }

  const tagTokens = tokenize(tag);
  const ranked = catalog.fuzzyPool
    .map(entry => ({ entry, score: wordMatchScore(tagTokens, entry) }))
    .filter(c => c.score > 0)
    .sort((a, b) => b.score - a.score || a.entry.name.length - b.entry.name.length || a.entry.name.localeCompare(b.entry.name));

  const candidates = ranked.slice(0, 3).map(c => c.entry.name);
  if (ranked.length > 0 && ranked[0].score >= WORD_MATCH_THRESHOLD) {
    return result(ranked[0].entry, "word", ranked[0].score, candidates);
  }
  return result(null, "none", 0, candidates);
}

// One match per component element (text elements are skipped), in element order
export function matchComponents(elements, registry = {}) {
  return elements
    .filter(el => el.kind === "component")
    .map(element => {
      const match = matchComponent(element.rawTag, registry);
      const def = match.def;
      return {
        element,
        componentName: match.matched ? match.componentName : element.rawTag,
        matched: match.matched,
        strategy: match.strategy,
        score: match.score,
        candidates: match.candidates,
        componentKey: def && def.key ? def.key : null,
        nodeId: def && def.id ? def.id : null,
        defaultWidth: def && def.defaultWidth ? def.defaultWidth : null,
        defaultHeight: def && def.defaultHeight ? def.defaultHeight : null
      };
    });
}
