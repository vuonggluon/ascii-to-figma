// ============================================================================
// ASCII-TO-FIGMA CORE: REGISTRY TOOLS (registry-tools.js)
// Helpers shared by the matcher and the CLI to keep the UI Kit registry usable
// as LLM context: skip icon/logo libraries and private components.
// ============================================================================

// Pages that hold icon / logo / emoji libraries: thousands of entries an agent never places as components
export const ICON_PAGE_PATTERN = /icon|logo|emoji|flag|illustration/i;
const MAX_VARIANT_VALUES = 8;
const MAX_LISTED_TEXTS = 8;
const PREFERRED_WORDS = ["primary", "default", "basic", "base", "standard", "main"];

// Figma convention: components starting with "_" or "." are private building blocks
export function isPrivateComponentName(name) {
  return /^[_.]/.test(String(name || "").trim());
}

export function isIconLikeEntry(entry) {
  return Boolean(entry && ICON_PAGE_PATTERN.test(entry.pageName || ""));
}

export function registryEntries(registry) {
  const components = registry && registry.components ? registry.components : {};
  return Object.entries(components).map(([key, def]) => ({ ...def, name: def.name || key }));
}

function describeVariants(variants) {
  return Object.entries(variants)
    .map(([axis, values]) => {
      const shown = values.slice(0, MAX_VARIANT_VALUES).join("/");
      return `${axis}: ${shown}${values.length > MAX_VARIANT_VALUES ? "/…" : ""}`;
    })
    .join(", ");
}

// One line per component: "- Name (Page: X | Variants: [...] | Props: [...])"
export function describeEntry(entry) {
  const parts = [];
  if (entry.pageName) parts.push(`Page: ${String(entry.pageName).trim()}`);
  if (entry.variants && Object.keys(entry.variants).length > 0) parts.push(`Variants: [${describeVariants(entry.variants)}]`);
  const props = (entry.exposedProps || []).map(p => String(p).split("#")[0].trim());
  const variantAxes = new Set(Object.keys(entry.variants || {}));
  const nonVariantProps = [...new Set(props)].filter(p => p && !variantAxes.has(p));
  if (nonVariantProps.length > 0) parts.push(`Props: [${nonVariantProps.join(", ")}]`);
  // Text layers written with "text.<path>: …" (path → default text)
  const texts = Object.entries(entry.texts || {});
  if (texts.length > 0) {
    const hidden = Math.max(0, texts.length - MAX_LISTED_TEXTS) + (entry.moreTexts || 0);
    const shown = texts.slice(0, MAX_LISTED_TEXTS).map(([path, text]) => `${path}="${text}"`);
    parts.push(`Texts: [${shown.join(", ")}${hidden > 0 ? `, +${hidden}` : ""}]`);
  }
  if (entry.duplicates && entry.duplicates.length) parts.push(`${entry.duplicates.length + 1} bản trùng tên → dùng nodeId ${entry.id}`);
  return `- ${entry.name}${parts.length ? ` (${parts.join(" | ")})` : ""}`;
}

function words(text) {
  return String(text || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(w => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

// Ranked search over the registry, so an agent loads a handful of components instead of the whole kit
export function searchRegistry(registry, query, { limit = 10, includeIcons = false, includePrivate = false } = {}) {
  const wanted = words(query);
  const needle = String(query || "").trim().toLowerCase();
  if (!needle) return [];
  const scored = [];
  for (const entry of registryEntries(registry)) {
    if (!includeIcons && isIconLikeEntry(entry)) continue;
    if (!includePrivate && isPrivateComponentName(entry.name)) continue;
    const name = entry.name.toLowerCase();
    const nameWords = words(entry.name);
    const extraWords = words([entry.pageName, ...(entry.exposedProps || []).map(p => String(p).split("#")[0]), ...Object.keys(entry.variants || {})].join(" "));
    let score = 0;
    if (name === needle) score = 100;
    else if (wanted.length && wanted.every(w => nameWords.includes(w))) score = 80 - (nameWords.length - wanted.length);
    else if (name.includes(needle)) score = 60;
    else {
      const hits = wanted.filter(w => nameWords.includes(w) || extraWords.includes(w)).length;
      if (hits) score = 20 + (40 * hits) / wanted.length;
    }
    if (score > 0) {
      // Same tie-breakers as the matcher: component lives on a page named after the query, "primary"/"default" variants first
      if (wanted.some(w => words(entry.pageName).includes(w))) score += 5;
      if (nameWords.some(w => PREFERRED_WORDS.includes(w))) score += 3;
      scored.push({ entry, score });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.entry.name.length - b.entry.name.length || a.entry.name.localeCompare(b.entry.name));
  return scored.slice(0, limit).map(s => s.entry);
}

// Compact, token-friendly component list to paste into an agent's context
export function compactRegistry(registry, { includeIcons = false, includePrivate = false } = {}) {
  const entries = registryEntries(registry);
  const icons = entries.filter(isIconLikeEntry);
  const privates = entries.filter(e => isPrivateComponentName(e.name));
  const kept = entries.filter(e =>
    (includeIcons || !isIconLikeEntry(e)) && (includePrivate || !isPrivateComponentName(e.name))
  );

  const fileName = registry && registry.metadata && registry.metadata.fileName;
  const skipped = [];
  if (!includeIcons && icons.length) skipped.push(`${icons.length} icon/logo`);
  if (!includePrivate && privates.length) skipped.push(`${privates.length} private`);

  const lines = [
    `# UI KIT COMPONENTS${fileName ? ` — ${fileName}` : ""} (${kept.length} components${skipped.length ? `; bỏ qua ${skipped.join(", ")}` : ""})`
  ];
  if (!includeIcons && icons.length) {
    lines.push(`# Icon: truyền tên icon qua property "icon" (vd "add", "search"), không dùng làm tag riêng.`);
  }

  for (const entry of kept) lines.push(describeEntry(entry));
  return lines.join("\n");
}

// Adds a partial scan (e.g. the page holding a project's own components) to an existing registry:
// entries of the scanned pages from the same file are replaced (so deleted components go away),
// everything else — typically the Design System — is kept. A selection scan only adds/replaces.
export function mergeRegistry(base, scanned) {
  const baseMeta = (base && base.metadata) || {};
  const meta = (scanned && scanned.metadata) || {};
  const baseComponents = (base && base.components) || {};
  const incoming = (scanned && scanned.components) || {};
  const replacedPages = meta.scope === "selection" ? new Set() : new Set(meta.pageNames || []);
  const fromScannedFile = def => (def.fileName || baseMeta.fileName) === meta.fileName;

  const components = {};
  const stats = { added: 0, replaced: 0, removed: 0 };
  for (const [name, def] of Object.entries(baseComponents)) {
    if (name in incoming) {
      stats.replaced++;
      continue;
    }
    if (replacedPages.has(def.pageName) && fromScannedFile(def)) {
      stats.removed++;
      continue;
    }
    components[name] = def;
  }
  for (const [name, def] of Object.entries(incoming)) {
    if (!(name in baseComponents)) stats.added++;
    components[name] = meta.fileName && meta.fileName !== baseMeta.fileName ? { ...def, fileName: meta.fileName } : def;
  }

  const merge = { scannedAt: meta.scannedAt, fileName: meta.fileName, scope: meta.scope, pageNames: meta.pageNames, count: Object.keys(incoming).length };
  const metadata = Object.keys(baseMeta).length
    ? { ...baseMeta, merged: [...(Array.isArray(baseMeta.merged) ? baseMeta.merged : []), merge] }
    : { ...meta };
  const registry = { metadata, components };
  const textStyles = { ...((base && base.textStyles) || {}), ...((scanned && scanned.textStyles) || {}) };
  if (Object.keys(textStyles).length) registry.textStyles = textStyles;
  const paintStyles = { ...((base && base.paintStyles) || {}), ...((scanned && scanned.paintStyles) || {}) };
  if (Object.keys(paintStyles).length) registry.paintStyles = paintStyles;
  return { registry, stats };
}

// Text styles of the scanned file: { [name]: { name, id, key, fontFamily, fontStyle, fontSize, lineHeight } }
export function textStyleEntries(registry) {
  return Object.values((registry && registry.textStyles) || {});
}

export function findTextStyleEntry(registry, name) {
  const wanted = String(name || "").trim().toLowerCase();
  return textStyleEntries(registry).find(style => String(style.name).toLowerCase() === wanted) || null;
}

// "- Caption large/Medium · Inter Medium 14/20"
export function describeTextStyle(style) {
  return `- ${style.name} · ${style.fontFamily} ${style.fontStyle} ${style.fontSize}/${style.lineHeight}`;
}

export function searchTextStyles(registry, query = "") {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  return textStyleEntries(registry).filter(style => {
    const haystack = `${style.name} ${style.fontStyle} ${style.fontSize}`.toLowerCase();
    return words.every(word => haystack.includes(word));
  });
}
