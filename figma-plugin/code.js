// ============================================================================
// ASCII TO FIGMA PLUGIN CONTROLLER (code.js)
// Decoupled ASCII-to-Figma UI Kit Assembly Engine
//
// - Runs with documentAccess: "dynamic-page": only async node/style/variable APIs.
// - This file is also embedded verbatim in the Figma Remote MCP script
//   (packages/core/generator.js), so it must not declare top-level names
//   `payload`, `__messages`, `__ui` or `__html__`.
// ============================================================================

figma.showUI(__html__, { width: 330, height: 320, themeColors: true });

const BASE_FONT_FAMILY = "Inter";
const DEFAULT_SCREEN_BG = "#F8FAFC";
// Max summed RGB distance (0..3) for binding a raw color to a Variable / Paint Style: ≈ ±2/255 per channel,
// so binding never visibly changes a color
const COLOR_MATCH_TOLERANCE = 0.03;
const MAX_WARNINGS = 100;
const CONTAINER_TYPES = ["SCREEN", "CONTAINER", "ROW", "COLUMN", "FRAME", "STACK"];
const COUNTER_ALIGN = { START: "MIN", FLEX_START: "MIN", MIN: "MIN", CENTER: "CENTER", END: "MAX", FLEX_END: "MAX", MAX: "MAX", BASELINE: "BASELINE", STRETCH: "MIN" };
const PRIMARY_ALIGN = { START: "MIN", FLEX_START: "MIN", MIN: "MIN", CENTER: "CENTER", END: "MAX", FLEX_END: "MAX", MAX: "MAX", SPACE_BETWEEN: "SPACE_BETWEEN" };
const AXIS_LABEL = { horizontal: "ngang", vertical: "dọc" };

// ----------------------------------------------------------------------------
// Warnings: every recoverable problem is reported back (UI banner + Live Bridge /status)
// ----------------------------------------------------------------------------
let assemblyWarnings = [];

function warn(message) {
  console.warn("[ASCII→Figma]", message);
  if (assemblyWarnings.includes(message)) return;
  if (assemblyWarnings.length < MAX_WARNINGS) assemblyWarnings.push(message);
  else if (assemblyWarnings.length === MAX_WARNINGS) assemblyWarnings.push("… (còn cảnh báo khác đã bị ẩn)");
}

function errorMessage(err) {
  return err && err.message ? err.message : String(err);
}

function isPositiveNumber(value) {
  return typeof value === "number" && isFinite(value) && value > 0;
}

function pickString() {
  for (const value of arguments) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return undefined;
}

function nameTokens(name) {
  return String(name || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function postProgress(current, total, componentName) {
  figma.ui.postMessage({ type: "assemble-progress", current, total, componentName });
}

function postStatus(message) {
  figma.ui.postMessage({ type: "assemble-progress", message });
}

function trySizing(node, horizontal, vertical) {
  try {
    if (horizontal) node.layoutSizingHorizontal = horizontal;
    if (vertical) node.layoutSizingVertical = vertical;
  } catch (e) {
    warn(`Không đặt được sizing ${horizontal || ""}${vertical ? "/" + vertical : ""} cho "${node.name}": ${errorMessage(e)}`);
  }
}

// ----------------------------------------------------------------------------
// Colors
// ----------------------------------------------------------------------------
// "#RGB" | "#RRGGBB" | "#RRGGBBAA" → { r, g, b } (+ a when the hex carries an alpha channel)
function hexToRgb(hex) {
  if (typeof hex !== "string") return null;
  let clean = hex.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(clean)) clean = clean.split("").map(c => c + c).join("");
  if (!/^([0-9a-f]{6}|[0-9a-f]{8})$/i.test(clean)) return null;
  const channel = index => parseInt(clean.slice(index, index + 2), 16) / 255;
  const rgb = { r: channel(0), g: channel(2), b: channel(4) };
  if (clean.length === 8) rgb.a = channel(6);
  return rgb;
}

function toRgb(color) {
  if (typeof color === "string") {
    const parsed = hexToRgb(color);
    return parsed ? { r: parsed.r, g: parsed.g, b: parsed.b } : null;
  }
  if (color && typeof color.r === "number" && typeof color.g === "number" && typeof color.b === "number") {
    return { r: color.r, g: color.g, b: color.b };
  }
  return null;
}

function rgbToHex(c) {
  const part = v => Math.round(v * 255).toString(16).padStart(2, "0");
  return `#${part(c.r)}${part(c.g)}${part(c.b)}`.toUpperCase();
}

// Solid paint for a hex color; "#RRGGBBAA" becomes the paint's opacity (dim overlays, tints)
function solidPaint(color) {
  const rgb = toRgb(color);
  if (!rgb) return null;
  const parsed = typeof color === "string" ? hexToRgb(color) : null;
  const paint = { type: "SOLID", color: rgb };
  if (parsed && typeof parsed.a === "number" && parsed.a < 1) paint.opacity = Math.round(parsed.a * 1000) / 1000;
  return paint;
}

// Color intent (e.g. "label/secondary") recorded when the engine creates a node, used when linking to Variables
const colorHints = new Map();

function setFillColor(node, color, hint) {
  const paint = solidPaint(color);
  if (!paint) {
    warn(`Màu không hợp lệ ${JSON.stringify(color)} trên "${node.name}" (cần dạng #RRGGBB hoặc #RRGGBBAA)`);
    return;
  }
  node.fills = [paint];
  if (hint) colorHints.set(`${node.id}:fills`, hint);
}

function setStrokeColor(node, color, hint) {
  const paint = solidPaint(color);
  if (!paint) {
    warn(`Màu viền không hợp lệ ${JSON.stringify(color)} trên "${node.name}" (cần dạng #RRGGBB hoặc #RRGGBBAA)`);
    return;
  }
  node.strokes = [paint];
  if (hint) colorHints.set(`${node.id}:strokes`, hint);
}

// ----------------------------------------------------------------------------
// Color library: local Paint Styles + COLOR Variables (aliases resolved)
// ----------------------------------------------------------------------------
let colorLibrary = null;
const SEMANTIC_PREFIX = /^(background|bg|surface|border|stroke|label|text|foreground|fg|layer|button|utility|semantic)\//i;
const HINT_CATEGORIES = [
  { pattern: /\b(bg|background|surface|layer)\b/, words: ["background", "bg", "surface", "layer"] },
  { pattern: /\b(border|stroke|divider|outline)\b/, words: ["border", "stroke", "divider", "outline"] },
  { pattern: /\b(text|title|label|foreground|fg|muted|heading|caption)\b/, words: ["text", "label", "foreground", "fg", "content"] },
  { pattern: /\b(success|positive)\b/, words: ["success", "positive"] },
  { pattern: /\b(error|danger|negative|destructive)\b/, words: ["error", "danger", "negative", "destructive"] },
  { pattern: /\b(primary|btn|button|accent|brand)\b/, words: ["button", "primary", "accent", "brand"] }
];

function firstModeValue(variable) {
  const modes = variable && variable.valuesByMode ? Object.keys(variable.valuesByMode) : [];
  return modes.length > 0 ? variable.valuesByMode[modes[0]] : null;
}

function isAlias(value) {
  return Boolean(value && value.type === "VARIABLE_ALIAS");
}

async function resolveColorValue(value, variablesById) {
  let current = value;
  for (let depth = 0; depth < 10 && isAlias(current); depth++) {
    let target = variablesById.get(current.id);
    if (!target && figma.variables && typeof figma.variables.getVariableByIdAsync === "function") {
      try {
        target = await figma.variables.getVariableByIdAsync(current.id);
      } catch (e) {
        target = null;
      }
      if (target) variablesById.set(target.id, target);
    }
    if (!target) return null;
    current = firstModeValue(target);
  }
  return current && typeof current.r === "number" ? current : null;
}

// Paint Styles of a published library (not local to this file). The CLI sends {key, name} from the registry with each
// push; they are imported once and then linked like local styles (raw color within tolerance → style)
let libraryPaintStyleSpecs = [];
const importedPaintStyles = new Map(); // key → PaintStyle | null

async function importLibraryPaintStyles(localNames) {
  const styles = [];
  for (const spec of libraryPaintStyleSpecs) {
    if (!spec || typeof spec.key !== "string" || localNames.has(String(spec.name).toLowerCase())) continue;
    if (!importedPaintStyles.has(spec.key)) {
      let style = null;
      try {
        const imported = await figma.importStyleByKeyAsync(spec.key);
        style = imported && imported.type === "PAINT" ? imported : null;
      } catch (e) {
        warn(`Không import được Paint Style "${spec.name || spec.key}" của thư viện (đã bật thư viện trong file này chưa?): ${errorMessage(e)}`);
      }
      importedPaintStyles.set(spec.key, style);
    }
    if (importedPaintStyles.get(spec.key)) styles.push(importedPaintStyles.get(spec.key));
  }
  return styles;
}

async function loadColorLibrary() {
  const library = { paintStyles: [], variables: [] };
  try {
    library.paintStyles = await figma.getLocalPaintStylesAsync();
  } catch (e) {
    warn(`Không đọc được Paint Styles: ${errorMessage(e)}`);
  }
  if (libraryPaintStyleSpecs.length) {
    library.paintStyles = library.paintStyles.concat(await importLibraryPaintStyles(new Set(library.paintStyles.map(st => String(st.name).toLowerCase()))));
  }

  let localVariables = [];
  try {
    if (figma.variables && typeof figma.variables.getLocalVariablesAsync === "function") {
      localVariables = await figma.variables.getLocalVariablesAsync("COLOR");
    }
  } catch (e) {
    warn(`Không đọc được Color Variables: ${errorMessage(e)}`);
  }

  const variablesById = new Map(localVariables.map(v => [v.id, v]));
  for (const variable of localVariables) {
    const raw = firstModeValue(variable);
    const color = await resolveColorValue(raw, variablesById);
    if (!color) continue;
    library.variables.push({
      variable,
      name: variable.name,
      r: color.r,
      g: color.g,
      b: color.b,
      // Semantic tokens alias a primitive (or follow a semantic naming scheme)
      isSemantic: isAlias(raw) || SEMANTIC_PREFIX.test(variable.name),
      tokens: variable.name.toLowerCase().split(/[\/\s._-]+/)
    });
  }

  colorLibrary = library;
  return library;
}

function colorDistance(a, b) {
  return Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b);
}

function findMatchingLibraryColor(rgb, hint) {
  if (!colorLibrary || !rgb) return null;
  const hintLower = String(hint || "").toLowerCase();
  const category = HINT_CATEGORIES.find(c => c.pattern.test(hintLower));
  const inCategory = item => Boolean(category) && item.tokens.some(t => category.words.includes(t));

  const close = colorLibrary.variables
    .map(item => ({ item, distance: colorDistance(item, rgb) }))
    .filter(c => c.distance <= COLOR_MATCH_TOLERANCE);

  const pickVariable = predicate => {
    let best = null;
    for (const candidate of close) {
      if (predicate(candidate.item) && (!best || candidate.distance < best.distance)) best = candidate;
    }
    return best ? { type: "variable", variable: best.item.variable, name: best.item.name } : null;
  };

  const pickPaintStyle = () => {
    for (const style of colorLibrary.paintStyles) {
      const paints = style.paints;
      if (paints && paints.length === 1 && paints[0].type === "SOLID" && colorDistance(paints[0].color, rgb) <= COLOR_MATCH_TOLERANCE) {
        return { type: "paintStyle", style, name: style.name };
      }
    }
    return null;
  };

  return pickVariable(i => i.isSemantic && inCategory(i)) ||
    pickVariable(inCategory) ||
    pickPaintStyle() ||
    pickVariable(i => i.isSemantic) ||
    pickVariable(() => true);
}

// ----------------------------------------------------------------------------
// Color linking: bind raw fills/strokes to library Variables / Paint Styles.
// Never enters INSTANCE nodes — their internals belong to the master component.
// ----------------------------------------------------------------------------
function isVectorLike(node) {
  return ["VECTOR", "BOOLEAN_OPERATION", "STAR", "ELLIPSE", "LINE", "POLYGON"].includes(node.type);
}

function isIllustrationName(node) {
  const nameLower = (node.name || "").toLowerCase();
  return nameLower.includes("illustration") || nameLower.includes("chart dot");
}

async function linkPaints(node, prop, stats) {
  const paints = node[prop];
  if (!Array.isArray(paints) || paints.length === 0) return;
  const styleId = prop === "fills" ? node.fillStyleId : node.strokeStyleId;
  if (styleId) return;

  const hint = colorHints.get(`${node.id}:${prop}`) || (prop === "strokes" ? "border" : node.type === "TEXT" ? "text" : node.name);
  let changed = false;
  const next = [];
  for (const paint of paints) {
    // Translucent paints stay raw: binding a color Variable (or a Paint Style) resets the paint's opacity
    if (paint.type !== "SOLID" || (paint.boundVariables && paint.boundVariables.color) || paint.opacity < 1) {
      next.push(paint);
      continue;
    }
    const match = findMatchingLibraryColor(paint.color, hint);
    if (match && match.type === "variable") {
      try {
        next.push(figma.variables.setBoundVariableForPaint(paint, "color", match.variable));
        changed = true;
        stats.updated++;
        continue;
      } catch (e) {
        warn(`Không gắn được Variable "${match.name}" cho "${node.name}": ${errorMessage(e)}`);
      }
    } else if (match && match.type === "paintStyle" && paints.length === 1) {
      try {
        if (prop === "fills") await node.setFillStyleIdAsync(match.style.id);
        else await node.setStrokeStyleIdAsync(match.style.id);
        stats.updated++;
        return;
      } catch (e) {
        warn(`Không gắn được Paint Style "${match.name}" cho "${node.name}": ${errorMessage(e)}`);
      }
    }
    next.push(paint);
  }
  if (changed) node[prop] = next;
}

async function linkColorsInTree(node, stats) {
  if (node.type === "INSTANCE") {
    stats.skippedInstances++;
    return;
  }
  if (!isVectorLike(node) && !isIllustrationName(node)) {
    await linkPaints(node, "fills", stats);
    await linkPaints(node, "strokes", stats);
  }
  if ("children" in node) {
    for (const child of node.children) await linkColorsInTree(child, stats);
  }
}

async function linkColors(targetNode) {
  if (!colorLibrary) await loadColorLibrary();
  const stats = { updated: 0, skippedInstances: 0 };
  await linkColorsInTree(targetNode, stats);
  return stats;
}

async function resolveTargetNode(nodeId) {
  if (nodeId) {
    const found = await getNodeByIdSafe(nodeId);
    if (found) return found;
    warn(`Không tìm thấy node ${nodeId} → dùng layer đang chọn`);
  }
  return figma.currentPage.selection[0] || null;
}

async function handleLinkColors(options) {
  assemblyWarnings = [];
  try {
    const target = await resolveTargetNode(options.nodeId);
    if (!target) {
      figma.ui.postMessage({ type: "link-colors-complete", success: false, error: "Vui lòng chọn một frame màn hình để chuẩn hóa màu." });
      return;
    }
    await loadColorLibrary();
    const stats = await linkColors(target);
    figma.ui.postMessage({
      type: "link-colors-complete",
      success: true,
      updatedCount: stats.updated,
      skippedInstances: stats.skippedInstances,
      nodeName: target.name,
      warnings: assemblyWarnings.slice()
    });
  } catch (e) {
    figma.ui.postMessage({ type: "link-colors-complete", success: false, error: errorMessage(e), warnings: assemblyWarnings.slice() });
  }
}

// ----------------------------------------------------------------------------
// Color Inspector Utility: Diagnose Raw Fills vs Paint Styles vs Variables
// ----------------------------------------------------------------------------
async function inspectColors(targetNode) {
  const library = colorLibrary || await loadColorLibrary();
  const paintStyles = library.paintStyles.map(s => ({
    id: s.id,
    name: s.name,
    hex: s.paints && s.paints.length > 0 && s.paints[0].type === "SOLID" ? rgbToHex(s.paints[0].color) : null
  }));
  const variables = library.variables.map(v => ({
    id: v.variable.id,
    name: v.name,
    resolvedType: v.variable.resolvedType,
    hex: rgbToHex(v),
    isSemantic: v.isSemantic
  }));

  let collections = [];
  try {
    if (figma.variables && typeof figma.variables.getLocalVariableCollectionsAsync === "function") {
      collections = (await figma.variables.getLocalVariableCollectionsAsync()).map(c => ({ id: c.id, name: c.name, modes: c.modes }));
    }
  } catch (e) {
    warn(`Không đọc được Variable Collections: ${errorMessage(e)}`);
  }

  const rawLayers = [];
  const styledLayers = [];
  const boundVarLayers = [];
  let totalNodesChecked = 0;

  function isIllustrationOrIcon(node) {
    if (isVectorLike(node)) return true;
    const nameLower = (node.name || "").toLowerCase();
    return ["icon", "illustration", "vector", "avatar"].some(word => nameLower.includes(word));
  }

  function inspectPaints(node, prop, currentPath, insideInstance) {
    const paints = node[prop];
    if (!Array.isArray(paints)) return;
    const styleId = prop === "fills" ? node.fillStyleId : node.strokeStyleId;
    const label = prop === "fills" ? "fill" : "stroke";
    for (const paint of paints) {
      if (paint.type !== "SOLID") continue;
      const base = { path: currentPath, id: node.id, type: node.type, prop: label, hex: rgbToHex(paint.color), insideInstance };
      const boundVar = (paint.boundVariables && paint.boundVariables.color) || (node.boundVariables && node.boundVariables[prop]);
      if (styleId) {
        const style = paintStyles.find(p => p.id === styleId);
        styledLayers.push({ ...base, styleName: style ? style.name : styleId });
      } else if (boundVar) {
        boundVarLayers.push({ ...base, boundVar });
      } else {
        rawLayers.push({ ...base, isIllustration: isIllustrationOrIcon(node) });
      }
    }
  }

  function traverse(node, pathStr, insideInstance) {
    totalNodesChecked++;
    const currentPath = pathStr ? `${pathStr} > ${node.name}` : node.name;
    inspectPaints(node, "fills", currentPath, insideInstance);
    inspectPaints(node, "strokes", currentPath, insideInstance);
    if ("children" in node) {
      for (const child of node.children) traverse(child, currentPath, insideInstance || node.type === "INSTANCE");
    }
  }

  traverse(targetNode, "", false);

  const uiRawLayers = rawLayers.filter(l => !l.isIllustration);
  const illustrationRawLayers = rawLayers.filter(l => l.isIllustration);

  return {
    screenName: targetNode.name,
    targetNodeId: targetNode.id,
    totalNodesChecked,
    paintStylesCount: paintStyles.length,
    paintStyles,
    colorVariablesCount: variables.length,
    colorVariables: variables,
    collections,
    styledLayersCount: styledLayers.length,
    boundVarLayersCount: boundVarLayers.length,
    totalRawCount: rawLayers.length,
    uiRawCount: uiRawLayers.length,
    illustrationRawCount: illustrationRawLayers.length,
    uiRawLayers,
    illustrationRawLayers
  };
}

// ----------------------------------------------------------------------------
// Fonts
// ----------------------------------------------------------------------------
const loadedFonts = new Set();
const FONT_WEIGHTS = {
  "400": "Regular", "500": "Medium", "600": "Semi Bold", "700": "Bold",
  regular: "Regular", medium: "Medium", semibold: "Semi Bold", "semi bold": "Semi Bold", bold: "Bold"
};
const TEXT_ALIGN = { LEFT: "LEFT", CENTER: "CENTER", RIGHT: "RIGHT", JUSTIFIED: "JUSTIFIED" };

function fontKey(font) {
  return `${font.family}::${font.style}`;
}

async function loadFont(font) {
  const key = fontKey(font);
  if (loadedFonts.has(key)) return true;
  try {
    await figma.loadFontAsync(font);
    loadedFonts.add(key);
    return true;
  } catch (e) {
    return false;
  }
}

async function preloadBaseFonts() {
  // Figma ships Inter "Semi Bold"; some installs name it "SemiBold"
  for (const style of ["Regular", "Medium", "Semi Bold", "SemiBold", "Bold"]) {
    await loadFont({ family: BASE_FONT_FAMILY, style });
  }
  if (!loadedFonts.has(`${BASE_FONT_FAMILY}::Regular`)) {
    warn(`Không tải được font ${BASE_FONT_FAMILY} Regular — text của placeholder có thể lỗi`);
  }
}

function resolveFontStyle(style) {
  const wanted = FONT_WEIGHTS[String(style).toLowerCase()] || String(style);
  const candidates = wanted === "Semi Bold" ? ["Semi Bold", "SemiBold", "Bold"] : [wanted];
  for (const candidate of candidates) {
    if (loadedFonts.has(`${BASE_FONT_FAMILY}::${candidate}`)) return candidate;
  }
  return "Regular";
}

async function loadFontsForTextNode(textNode) {
  let fonts = [];
  try {
    fonts = textNode.fontName === figma.mixed
      ? textNode.getRangeAllFontNames(0, textNode.characters.length)
      : [textNode.fontName];
  } catch (e) {
    fonts = [];
  }
  let ok = true;
  for (const font of fonts) {
    if (!(await loadFont(font))) {
      ok = false;
      warn(`Thiếu font "${font.family} ${font.style}" cho layer "${textNode.name}" — cài font này để đổi được text`);
    }
  }
  return ok;
}

async function loadInstanceFonts(instance) {
  for (const textNode of instance.findAll(n => n.type === "TEXT")) {
    await loadFontsForTextNode(textNode);
  }
}

function makeText(characters, options) {
  const opts = options || {};
  const text = figma.createText();
  text.fontName = { family: BASE_FONT_FAMILY, style: resolveFontStyle(opts.style || "Regular") };
  text.fontSize = opts.size || 14;
  text.characters = characters === undefined || characters === null ? "" : String(characters);
  if (opts.name) text.name = opts.name;
  if (opts.color) setFillColor(text, opts.color, opts.hint || "text");
  if (opts.align) text.textAlignHorizontal = opts.align;
  return text;
}

// ----------------------------------------------------------------------------
// Text styles: "textStyle" on a TEXT node (by name, or textStyleKey for a library style),
// and auto-linking of raw engine texts to the style with the same font, weight and size
// ----------------------------------------------------------------------------
let textStyleLibrary = null; // { styles: TextStyle[], byName: Map<lowercase name, TextStyle> }

function normalizeFontStyle(style) {
  return String(style || "").toLowerCase().replace(/[\s_-]+/g, "");
}

async function loadTextStyleLibrary() {
  let styles = [];
  try {
    styles = await figma.getLocalTextStylesAsync();
  } catch (e) {
    warn(`Không đọc được Text Styles: ${errorMessage(e)}`);
  }
  const byName = new Map();
  for (const style of styles) {
    const name = String(style.name || "").trim().toLowerCase();
    if (name && !byName.has(name)) byName.set(name, style);
  }
  textStyleLibrary = { styles, byName };
  return textStyleLibrary;
}

async function findTextStyle(spec) {
  const library = textStyleLibrary || await loadTextStyleLibrary();
  const name = String(spec.textStyle || "").trim();
  const local = library.byName.get(name.toLowerCase());
  if (local) return local;
  if (typeof spec.textStyleKey === "string" && spec.textStyleKey.trim()) {
    try {
      const imported = await figma.importStyleByKeyAsync(spec.textStyleKey.trim());
      if (imported && imported.type === "TEXT") return imported;
    } catch (e) { /* not a published library style */ }
  }
  return null;
}

async function setTextStyle(node, style, label) {
  if (!(await loadFont(style.fontName))) {
    warn(`${label}: không tải được font "${style.fontName.family} ${style.fontName.style}" của text style "${style.name}"`);
    return false;
  }
  try {
    await node.setTextStyleIdAsync(style.id);
    return true;
  } catch (e) {
    warn(`${label}: không gắn được text style "${style.name}" — ${errorMessage(e)}`);
    return false;
  }
}

// The style controls font, size, line height and letter spacing; fill and alignment stay on the node
async function applyTextStyle(node, spec) {
  const wanted = typeof spec.textStyle === "string" && spec.textStyle.trim();
  if (!wanted) return;
  const label = `Text "${String(node.characters).slice(0, 30)}"`;
  const style = await findTextStyle(spec);
  if (!style) {
    warn(`${label}: không có text style "${spec.textStyle}" → giữ cỡ/độ đậm ghi tay (xem \`a2f styles\`)`);
    return;
  }
  await setTextStyle(node, style, label);
}

function textStyleSignature(fontName, fontSize) {
  return `${String(fontName.family).toLowerCase()}|${normalizeFontStyle(fontName.style)}|${Math.round(fontSize * 100) / 100}`;
}

// Raw texts the engine created (not inside instances) take the style with the same family, weight
// and size. Never rounds: a text with no exact match stays raw and is reported.
async function linkTextStyles(root) {
  const library = textStyleLibrary || await loadTextStyleLibrary();
  const stats = { updated: 0, unmatched: new Map() };
  if (library.styles.length === 0) return stats;
  const bySignature = new Map();
  for (const style of library.styles) {
    const signature = textStyleSignature(style.fontName, style.fontSize);
    if (!bySignature.has(signature)) bySignature.set(signature, style);
  }

  const texts = [];
  const walk = node => {
    if (node.type === "TEXT") {
      if (readData(node, PD_KIND) === "text") texts.push(node);
      return;
    }
    if (node.type === "INSTANCE" || !("children" in node)) return;
    for (const child of node.children) walk(child);
  };
  walk(root);

  for (const text of texts) {
    if (text.textStyleId) continue; // styled (by the spec or by the designer), or mixed
    if (text.fontName === figma.mixed || typeof text.fontSize !== "number") continue;
    const style = bySignature.get(textStyleSignature(text.fontName, text.fontSize));
    if (style) {
      if (await setTextStyle(text, style, `Text "${String(text.characters).slice(0, 30)}"`)) stats.updated++;
    } else {
      const combo = `${text.fontSize} ${text.fontName.style}`;
      stats.unmatched.set(combo, (stats.unmatched.get(combo) || 0) + 1);
    }
  }
  return stats;
}

function reportUnmatchedTextStyles(stats) {
  if (!stats || stats.unmatched.size === 0) return;
  const total = [...stats.unmatched.values()].reduce((sum, n) => sum + n, 0);
  const combos = [...stats.unmatched].sort((a, b) => b[1] - a[1]).map(([combo, n]) => `${combo} ×${n}`).join(", ");
  warn(`${total} text chưa khớp text style nào (cỡ/độ đậm): ${combos} — dùng "textStyle" hoặc đổi cỡ cho khớp thang của DS`);
}

async function describeTextStyles() {
  const library = await loadTextStyleLibrary();
  const result = {};
  for (const style of library.styles) {
    const lineHeight = style.lineHeight && style.lineHeight.unit === "PIXELS" ? style.lineHeight.value
      : style.lineHeight && style.lineHeight.unit === "PERCENT" ? `${style.lineHeight.value}%` : "auto";
    result[style.name] = {
      name: style.name, id: style.id, key: style.key,
      fontFamily: style.fontName.family, fontStyle: style.fontName.style, fontSize: style.fontSize, lineHeight
    };
  }
  return result;
}

async function describePaintStyles() {
  const result = {};
  for (const style of await figma.getLocalPaintStylesAsync()) {
    const paint = (style.paints || [])[0];
    result[style.name] = { name: style.name, key: style.key, ...(paint && paint.type === "SOLID" ? { hex: hexAlpha(paint.color, paint.opacity) } : { type: paint ? paint.type : "EMPTY" }) };
  }
  return result;
}

// ----------------------------------------------------------------------------
// Component index (name → components across ALL pages) & UI Kit scanner
// ----------------------------------------------------------------------------
let componentIndex = null; // Map<lowercase name, [{ id, name, pageName, isPrivate }]>

function isPrivateComponentName(name) {
  return /^[_.]/.test(String(name || "").trim());
}

function cleanPropName(key) {
  return String(key).split("#")[0].replace(/^[↳►↪︎\s]+/, "").trim();
}

function isComponentNode(node) {
  return Boolean(node) && (node.type === "COMPONENT" || node.type === "COMPONENT_SET");
}

// Standalone components and component sets (not the variants inside a set)
function isStandaloneComponent(node) {
  return node.type === "COMPONENT_SET" || (node.type === "COMPONENT" && !(node.parent && node.parent.type === "COMPONENT_SET"));
}

function toMaster(node) {
  return node.type === "COMPONENT_SET" ? (node.defaultVariant || node.children[0]) : node;
}

function pageOf(node) {
  let current = node;
  while (current && current.type !== "PAGE") current = current.parent;
  return current || null;
}

async function loadPage(page) {
  if (page && typeof page.loadAsync === "function") await page.loadAsync();
}

async function getNodeByIdSafe(nodeId) {
  if (!nodeId || typeof nodeId !== "string") return null;
  try {
    return await figma.getNodeByIdAsync(nodeId);
  } catch (err) {
    return null;
  }
}

function collectComponentNodes(root) {
  const matches = typeof root.findAllWithCriteria === "function"
    ? root.findAllWithCriteria({ types: ["COMPONENT", "COMPONENT_SET"] })
    : root.findAll(n => n.type === "COMPONENT" || n.type === "COMPONENT_SET");
  const nodes = isComponentNode(root) ? [root].concat(matches) : matches;
  return nodes.filter(isStandaloneComponent);
}

function buildComponentIndex(entries) {
  const index = new Map();
  for (const entry of entries) {
    const key = entry.name.trim().toLowerCase();
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(entry);
  }
  return index;
}

async function ensureComponentIndex() {
  if (componentIndex) return componentIndex;
  postStatus("Đang lập chỉ mục component của file (chỉ chạy lần đầu)…");
  const entries = [];
  for (const page of figma.root.children) {
    await loadPage(page);
    for (const node of collectComponentNodes(page)) {
      entries.push({ id: node.id, name: node.name, pageName: page.name, isPrivate: isPrivateComponentName(node.name) });
    }
  }
  componentIndex = buildComponentIndex(entries);
  return componentIndex;
}

function describeComponent(node, pageName) {
  const isSet = node.type === "COMPONENT_SET";
  const sizeSource = isSet ? (node.defaultVariant || node.children[0]) : node;
  const entry = {
    name: node.name,
    type: node.type,
    id: node.id,
    key: node.key,
    pageName,
    defaultWidth: sizeSource ? sizeSource.width : node.width,
    defaultHeight: sizeSource ? sizeSource.height : node.height,
    hasAutoLayout: sizeSource ? sizeSource.layoutMode !== "NONE" : false
  };

  if (isSet) {
    const variants = {};
    for (const child of node.children) {
      if (child.type !== "COMPONENT") continue;
      // Figma throws on variants of a set with errors (e.g. two variants with the same values)
      let variantProps = null;
      try {
        variantProps = child.variantProperties;
      } catch (e) {
        warn(`Component set "${node.name}" đang lỗi trong Figma (${errorMessage(e)}) — registry thiếu một phần variants, hãy sửa set này`);
        continue;
      }
      if (!variantProps) continue;
      for (const [propName, propVal] of Object.entries(variantProps)) {
        if (!variants[propName]) variants[propName] = [];
        if (!variants[propName].includes(propVal)) variants[propName].push(propVal);
      }
    }
    entry.variants = variants;
  }

  let definitions = {};
  try {
    definitions = node.componentPropertyDefinitions || {};
  } catch (e) {
    warn(`Không đọc được properties của "${node.name}": ${errorMessage(e)}`);
  }
  // Strip Figma's "#123:4" suffixes: agents use the readable name, the plugin matches it back
  const props = [];
  for (const key of Object.keys(definitions)) {
    const clean = cleanPropName(key);
    if (clean && !props.includes(clean)) props.push(clean);
  }
  entry.exposedProps = props;

  // Visible text layers an agent can write through "texts" (path → default text). For a set, every
  // variant counts: the default one may have no text (Avatar "Image") while others do ("Initial" → "SM")
  if (sizeSource) {
    const sources = isSet ? [sizeSource].concat(node.children.filter(c => c !== sizeSource && c.type === "COMPONENT")) : [sizeSource];
    const layers = [];
    const seen = new Set();
    for (const source of sources) {
      for (const layer of describeTextLayers(source)) {
        if (layer.hidden || seen.has(layer.path)) continue;
        seen.add(layer.path);
        layers.push(layer);
      }
    }
    if (layers.length > 0) {
      entry.texts = {};
      for (const layer of layers.slice(0, MAX_SCAN_TEXTS)) {
        const text = layer.text.replace(/\s+/g, " ").trim();
        entry.texts[layer.path] = text.length > MAX_SCAN_TEXT_LENGTH ? `${text.slice(0, MAX_SCAN_TEXT_LENGTH - 1)}…` : text;
      }
      if (layers.length > MAX_SCAN_TEXTS) entry.moreTexts = layers.length - MAX_SCAN_TEXTS;
    }
  }
  return entry;
}

async function handleScanUiKit(options) {
  assemblyWarnings = [];
  const scope = options.scope || "all"; // "all" | "page" | "selection"
  const scanAll = scope === "all" || scope === "document";
  const roots = [];
  let pagesToScan;

  if (scope === "selection" && figma.currentPage.selection.length > 0) {
    pagesToScan = [figma.currentPage];
    for (const node of figma.currentPage.selection) roots.push({ node, pageName: figma.currentPage.name });
  } else {
    pagesToScan = scanAll ? figma.root.children.slice() : [figma.currentPage];
    for (let i = 0; i < pagesToScan.length; i++) {
      const page = pagesToScan[i];
      // Loading every page of a large Design System takes a while: show which one is in progress
      if (pagesToScan.length > 1) postStatus(`Đang tải trang ${i + 1}/${pagesToScan.length}: ${page.name}`);
      await loadPage(page);
      roots.push({ node: page, pageName: page.name });
    }
  }
  postStatus("Đang đọc components…");

  const registry = {
    metadata: {
      scannedAt: new Date().toISOString(),
      fileName: figma.root.name,
      scope,
      totalPagesScanned: pagesToScan.length,
      pageNames: pagesToScan.map(p => p.name)
    },
    components: {}
  };

  const indexEntries = [];
  let totalFound = 0;
  let skippedPrivate = 0;
  let duplicateNames = 0;

  for (const { node, pageName } of roots) {
    if (!("findAll" in node) && !isComponentNode(node)) continue;
    for (const comp of collectComponentNodes(node)) {
      const isPrivate = isPrivateComponentName(comp.name);
      indexEntries.push({ id: comp.id, name: comp.name, pageName, isPrivate });
      if (isPrivate) {
        skippedPrivate++;
        continue;
      }
      totalFound++;
      const existing = registry.components[comp.name];
      if (existing) {
        // Keep the first one addressable by name; the others stay reachable through nodeId
        duplicateNames++;
        existing.duplicates = existing.duplicates || [];
        existing.duplicates.push({ id: comp.id, key: comp.key, pageName });
      } else {
        // One broken component must not abort the scan of the whole file
        try {
          registry.components[comp.name] = describeComponent(comp, pageName);
        } catch (e) {
          warn(`Không đọc đầy đủ được "${comp.name}" (${errorMessage(e)}) — chỉ lưu id/key`);
          registry.components[comp.name] = { name: comp.name, type: comp.type, id: comp.id, key: comp.key, pageName, exposedProps: [] };
        }
      }
    }
  }

  // Text styles of the file, so agents can name them offline ("textStyle": "Caption large/Medium")
  try {
    registry.textStyles = await describeTextStyles();
  } catch (e) {
    warn(`Không đọc được Text Styles: ${errorMessage(e)}`);
  }
  // Paint Styles (name, key, hex): a file that consumes this Design System as a library links raw colors to them by key
  try {
    const paintStyles = await describePaintStyles();
    if (Object.keys(paintStyles).length) registry.paintStyles = paintStyles;
  } catch (e) {
    warn(`Không đọc được Paint Styles: ${errorMessage(e)}`);
  }

  registry.metadata.totalFound = totalFound;
  registry.metadata.duplicateNames = duplicateNames;
  registry.metadata.skippedPrivate = skippedPrivate;
  if (duplicateNames > 0) warn(`${duplicateNames} component trùng tên — registry giữ bản đầu tiên, bản còn lại nằm trong "duplicates" (dùng nodeId)`);
  if (assemblyWarnings.length > 0) registry.metadata.warnings = assemblyWarnings.slice();

  if (scanAll) componentIndex = buildComponentIndex(indexEntries);

  figma.ui.postMessage({
    type: "ui-kit-scanned",
    requestId: options.requestId,
    count: Object.keys(registry.components).length,
    pagesCount: pagesToScan.length,
    registry,
    warnings: assemblyWarnings.slice()
  });
}

// ----------------------------------------------------------------------------
// Master component resolution: nodeId → componentKey → name (current page, then index)
// ----------------------------------------------------------------------------
async function importByKey(key) {
  try {
    const component = await figma.importComponentByKeyAsync(key);
    if (component) return component;
  } catch (e) { /* not a published component — try as component set */ }
  try {
    const set = await figma.importComponentSetByKeyAsync(key);
    if (set) return toMaster(set);
  } catch (e) { /* key only resolves for published library components */ }
  return null;
}

// Tries nodeId → componentKey → name. `misses` collects why each step failed; the caller reports them
// only when nothing was found (a registry nodeId from another file is normal for library components).
async function findMasterComponent(item, misses) {
  const miss = message => {
    if (misses) misses.push(message);
  };

  if (item.nodeId) {
    const found = await getNodeByIdSafe(item.nodeId);
    if (isComponentNode(found)) return toMaster(found);
    miss(`nodeId ${item.nodeId} không có trong file này`);
  }

  if (item.componentKey) {
    const imported = await importByKey(item.componentKey);
    if (imported) return imported;
    miss("key không import được (thư viện đã publish và bật trong file này chưa?)");
  }

  if (item.componentName) {
    const lowerName = String(item.componentName).trim().toLowerCase();
    const local = figma.currentPage.findOne(n => isComponentNode(n) && isStandaloneComponent(n) && n.name.trim().toLowerCase() === lowerName);
    if (local) return toMaster(local);

    const index = await ensureComponentIndex();
    const entries = (index.get(lowerName) || []).slice().sort((a, b) => Number(a.isPrivate) - Number(b.isPrivate));
    if (entries.length > 1) {
      warn(`Có ${entries.length} component tên "${item.componentName}" → dùng bản ở trang "${entries[0].pageName}". Thêm "nodeId" để chọn chính xác.`);
    }
    for (const entry of entries) {
      const node = await getNodeByIdSafe(entry.id);
      if (isComponentNode(node)) return toMaster(node);
    }
    miss("không có component tên này trong file");
  }
  return null;
}

async function findIconComponent(iconName) {
  if (!iconName) return null;
  const clean = String(iconName).toLowerCase().replace(/^[↳►↪︎\s]+/, "").trim();

  if (/^\d+:\d+$/.test(clean)) {
    const byId = await getNodeByIdSafe(clean);
    if (isComponentNode(byId)) return byId;
  }

  const index = await ensureComponentIndex();
  // Prefer icons that live on a page named like "Icons"
  const entries = (index.get(clean) || []).slice().sort((a, b) => Number(/icon/i.test(b.pageName)) - Number(/icon/i.test(a.pageName)));
  for (const entry of entries) {
    const node = await getNodeByIdSafe(entry.id);
    if (isComponentNode(node)) return node;
  }
  return null;
}

function componentDefinitions(master) {
  try {
    const owner = master.parent && master.parent.type === "COMPONENT_SET" ? master.parent : master;
    return owner.componentPropertyDefinitions || {};
  } catch (e) {
    return {};
  }
}

function targetSize(item) {
  const sizing = item.sizing || {};
  return {
    width: isPositiveNumber(item.width) ? item.width : (isPositiveNumber(sizing.width) ? sizing.width : undefined),
    height: isPositiveNumber(item.height) ? item.height : (isPositiveNumber(sizing.height) ? sizing.height : undefined)
  };
}

function placeAt(node, item) {
  if (typeof item.x === "number") node.x = item.x;
  if (typeof item.y === "number") node.y = item.y;
}

// ----------------------------------------------------------------------------
// Instance properties (fuzzy key match, type coercion, per-prop fallback)
// ----------------------------------------------------------------------------
// Keys the engine interprets itself instead of mapping 1:1 to a component property
const ENGINE_PROP_KEYS = ["label", "variant", "bg", "icon", "iconLeading", "iconLeft", "iconTrailing"];
const LABEL_SOURCE_KEYS = ["label", "Label", "title", "Title", "text", "Text"];
const ICON_VECTOR_TYPES = ["VECTOR", "BOOLEAN_OPERATION", "STAR", "POLYGON", "LINE"];

function findPropKey(availableKeys, userKey) {
  if (availableKeys.includes(userKey)) return userKey;
  const wanted = cleanPropName(userKey).toLowerCase();
  return availableKeys.find(k => cleanPropName(k).toLowerCase() === wanted) || null;
}

async function coercePropValue(propType, definition, value, userKey, label) {
  if (propType === "BOOLEAN") {
    if (value === true || value === "true") return true;
    if (value === false || value === "false") return false;
    warn(`${label}: "${userKey}" là BOOLEAN, giá trị ${JSON.stringify(value)} không hợp lệ`);
    return undefined;
  }
  if (propType === "VARIANT") {
    const text = String(value);
    const options = (definition && definition.variantOptions) || [];
    if (options.length === 0) return text;
    const match = options.find(o => o === text) || options.find(o => o.toLowerCase() === text.toLowerCase());
    if (match) return match;
    warn(`${label}: variant "${userKey}" không có giá trị "${text}" (có: ${options.join(", ")})`);
    return undefined;
  }
  if (propType === "INSTANCE_SWAP") {
    const text = String(value);
    if (/^\d+:\d+$/.test(text)) return text;
    const component = await findIconComponent(text);
    if (component) return toMaster(component).id;
    warn(`${label}: không tìm thấy component "${text}" để swap vào "${userKey}"`);
    return undefined;
  }
  return String(value);
}

async function applyInstanceProperties(instance, item, definitions, label) {
  const properties = item.properties && typeof item.properties === "object" ? item.properties : {};
  const available = instance.componentProperties || {};
  const availableKeys = Object.keys(available);
  const propsToSet = {};

  // 1. Smart icon & label detection
  let iconToSwap = pickString(properties.icon, properties.iconLeading, properties.iconLeft, item.icon);
  const labelSourceKey = LABEL_SOURCE_KEYS.find(k => typeof properties[k] === "string" && properties[k].trim());
  const rawLabel = labelSourceKey ? properties[labelSourceKey] : undefined;
  let labelValue = rawLabel;

  // "+ Thêm Thẻ Mới" → leading "add" icon + label without the "+"
  if (rawLabel && /^\+\s*/.test(rawLabel.trim())) {
    if (!iconToSwap) iconToSwap = "add";
    labelValue = rawLabel.trim().replace(/^\+\s*/, "");
  }

  // Icon Leading / Trailing toggles
  for (const key of availableKeys) {
    if (available[key].type !== "BOOLEAN") continue;
    const clean = cleanPropName(key).toLowerCase();
    if (clean === "icon leading" || clean === "leading icon") {
      propsToSet[key] = Boolean(iconToSwap) || properties["Icon Leading"] === true || properties.iconLeading === true;
    }
    if (clean === "icon trailing" || clean === "trailing icon") {
      propsToSet[key] = properties["Icon Trailing"] === true || properties.iconTrailing === true;
    }
  }

  // Text label → "Text"/"Label" props, else the only TEXT prop named like a label ("Button label", "Title text"...)
  const textPropKeys = availableKeys.filter(key => available[key].type === "TEXT");
  let labelWritten = false;
  if (labelValue) {
    for (const key of availableKeys) {
      const clean = cleanPropName(key).toLowerCase();
      if (clean !== "text" && clean !== "label") continue;
      if (available[key].type === "BOOLEAN") propsToSet[key] = true;
      else if (available[key].type === "TEXT") {
        propsToSet[key] = labelValue;
        labelWritten = true;
      }
    }
    // The source key itself is a real prop (e.g. "Title") → the standard loop writes it
    if (!labelWritten && findPropKey(availableKeys, labelSourceKey)) labelWritten = true;
    if (!labelWritten) {
      const labelLike = textPropKeys.filter(key => /(^|[^a-z])(label|text|title|content)([^a-z]|$)/i.test(cleanPropName(key)));
      if (labelLike.length === 1) {
        propsToSet[labelLike[0]] = labelValue;
        labelWritten = true;
      }
    }
  }

  // 2. Standard property loop
  const ignored = [];
  for (const userKey of Object.keys(properties)) {
    if (ENGINE_PROP_KEYS.includes(userKey)) continue;
    const matchedKey = findPropKey(availableKeys, userKey);
    if (!matchedKey) {
      if (!LABEL_SOURCE_KEYS.includes(userKey)) ignored.push(userKey);
      continue;
    }
    if (LABEL_SOURCE_KEYS.includes(userKey) && matchedKey in propsToSet) continue;
    const definition = definitions[matchedKey] || definitions[cleanPropName(matchedKey)];
    const value = await coercePropValue(available[matchedKey].type, definition, properties[userKey], userKey, label);
    if (value !== undefined) propsToSet[matchedKey] = value;
  }
  if (ignored.length > 0) {
    const names = availableKeys.map(cleanPropName).join(", ") || "(không có)";
    warn(`${label}: bỏ qua property không tồn tại: ${ignored.join(", ")}. Có sẵn: ${names}`);
  }

  // Props set by an earlier render but gone from the spec return to the component default;
  // props the engine never set (e.g. designer overrides) are left untouched
  const specProps = Object.assign({}, propsToSet);
  const previous = readJsonData(instance, PD_PROPS);
  for (const key of Object.keys(previous)) {
    if (key in propsToSet || !(key in available)) continue;
    const definition = definitions[key] || definitions[cleanPropName(key)];
    if (definition && definition.defaultValue !== undefined) propsToSet[key] = definition.defaultValue;
  }

  // 3. Apply — one bad value must not drop all the others
  if (Object.keys(propsToSet).length > 0) {
    await loadInstanceFonts(instance);
    try {
      instance.setProperties(propsToSet);
    } catch (batchErr) {
      for (const key of Object.keys(propsToSet)) {
        try {
          instance.setProperties({ [key]: propsToSet[key] });
        } catch (e) {
          warn(`${label}: không đặt được "${cleanPropName(key)}" = ${JSON.stringify(propsToSet[key])} — ${errorMessage(e)}`);
        }
      }
    }
  }
  instance.setPluginData(PD_PROPS, JSON.stringify(specProps));

  // 4. No label property: a single text layer takes the label directly; otherwise say where it could go
  if (labelValue && !labelWritten) {
    const textNodes = instance.findAll(n => n.type === "TEXT");
    if (textNodes.length === 1) {
      if (textNodes[0].characters !== labelValue && (await loadFontsForTextNode(textNodes[0]))) {
        try {
          textNodes[0].characters = labelValue;
        } catch (e) {
          warn(`${label}: không ghi được label — ${errorMessage(e)}`);
        }
      }
    } else {
      const names = textPropKeys.map(cleanPropName).join(", ");
      // Layers bound to TEXT props are written through the props; otherwise point at the layer paths
      const layers = names ? "" : describeTextLayers(instance).filter(t => !t.hidden).map(t => `text.${t.path}`).slice(0, 8).join(", ");
      warn(`${label}: không biết ghi "${labelValue}" vào đâu (không có property Text/Label)${names ? ` — dùng tên property: ${names}` : ""}${layers ? ` — dùng ${layers}` : ""}`);
    }
  }

  // 5. Leading icon swap
  if (iconToSwap) await swapLeadingIcon(instance, iconToSwap, label);
}

async function swapLeadingIcon(instance, iconName, label) {
  const iconComp = await findIconComponent(iconName);
  if (!iconComp) {
    warn(`${label}: không tìm thấy icon "${iconName}"`);
    return;
  }
  const target = iconComp.type === "COMPONENT_SET"
    ? (iconComp.findChild(c => c.name.includes("Outlined") || c.name.includes("Filled")) || iconComp.defaultVariant || iconComp.children[0])
    : iconComp;

  const shell = instance.findOne(n => n.name === "Icon Leading");
  let slot = null;
  if (shell) {
    const nested = shell.findAll(n => n.type === "INSTANCE");
    slot = nested.length > 0 ? nested[0] : shell.findOne(n => n.name === "circle" || n.name === "Icon");
    // "Icon Leading" may itself be the icon instance
    if (!slot && shell.type === "INSTANCE") slot = shell;
  }
  if (!slot) {
    slot = instance.findOne(n => n.name === "circle" || (n.type === "INSTANCE" && n.name !== "Icon Leading" && n.name !== "Icon Trailing"));
  }
  if (!slot || typeof slot.swapComponent !== "function") {
    warn(`${label}: không tìm thấy chỗ đặt icon (layer "Icon Leading")`);
    return;
  }

  const width = slot.width;
  const height = slot.height;
  try {
    slot.swapComponent(toMaster(target));
  } catch (e) {
    warn(`${label}: swap icon "${iconName}" thất bại — ${errorMessage(e)}`);
    return;
  }
  try {
    slot.resize(width, height);
  } catch (e) {
    warn(`${label}: không giữ được kích thước icon — ${errorMessage(e)}`);
  }

  // Match icon vectors to the button text color (keeps the text's bound variable, if any)
  const textNode = instance.findOne(n => n.type === "TEXT");
  if (textNode && Array.isArray(textNode.fills) && textNode.fills.length > 0) {
    for (const vector of slot.findAll(n => ICON_VECTOR_TYPES.includes(n.type) && Array.isArray(n.fills) && n.fills.length > 0)) {
      vector.fills = textNode.fills;
    }
  }
}

// ----------------------------------------------------------------------------
// Text layers inside a component, addressed by the path of layer names (never by order):
//   "Title"            shortest suffix of the name path that is unique in the component
//   "Header/Title"     a longer suffix when the last name alone is ambiguous
//   "Text@2"           the 2nd layer ending with "Text" (document order) when no path is unique
// Hidden layers count too, so a path does not change when a boolean prop shows/hides a layer.
// ----------------------------------------------------------------------------
const MAX_SCAN_TEXTS = 16;
const MAX_SCAN_TEXT_LENGTH = 40;

// "/", "|", ":", "[", "]" would break the path or the ASCII tag syntax
function layerSegment(name) {
  return String(name || "").replace(/[\/|:\[\]]/g, "-").replace(/\s+/g, " ").trim() || "-";
}

function normalizeSegment(segment) {
  return String(segment).normalize("NFC").trim().toLowerCase();
}

function textLayerEntries(root) {
  return root.findAll(n => n.type === "TEXT").map(node => {
    const segments = [];
    for (let current = node; current && current !== root; current = current.parent) segments.unshift(layerSegment(current.name));
    return { node, segments, normalized: segments.map(normalizeSegment) };
  });
}

function endsWithSegments(entry, suffix) {
  const offset = entry.normalized.length - suffix.length;
  return offset >= 0 && suffix.every((segment, i) => entry.normalized[offset + i] === segment);
}

function labelTextEntries(entries) {
  return entries.map(entry => {
    for (let size = 1; size <= entry.segments.length; size++) {
      const suffix = entry.normalized.slice(-size);
      if (entries.filter(other => endsWithSegments(other, suffix)).length === 1) return entry.segments.slice(-size).join("/");
    }
    const last = entry.normalized.slice(-1);
    const same = entries.filter(other => endsWithSegments(other, last));
    return `${entry.segments[entry.segments.length - 1]}@${same.indexOf(entry) + 1}`;
  });
}

function resolveTextPath(entries, path) {
  const match = /^(.*?)@(\d+)$/.exec(String(path).trim());
  const suffix = (match ? match[1] : String(path)).split("/").map(normalizeSegment).filter(Boolean);
  if (suffix.length === 0) return { error: "đường dẫn rỗng" };
  const candidates = entries.filter(entry => endsWithSegments(entry, suffix));
  if (match) {
    const entry = candidates[Number(match[2]) - 1];
    return entry ? { entry } : { error: candidates.length ? `chỉ có ${candidates.length} layer khớp` : "không có layer nào khớp" };
  }
  if (candidates.length === 1) return { entry: candidates[0] };
  return { error: candidates.length ? `khớp ${candidates.length} layer — ghi rõ hơn` : "không có layer nào khớp", candidates };
}

function isVisibleWithin(node, root) {
  for (let current = node; current && current !== root; current = current.parent) {
    if (current.visible === false) return false;
  }
  return true;
}

// [{ path, text, hidden }] — what an agent can write through "texts"
function describeTextLayers(root) {
  const entries = textLayerEntries(root);
  const labels = labelTextEntries(entries);
  return entries.map((entry, i) => ({ path: labels[i], text: entry.node.characters, hidden: !isVisibleWithin(entry.node, root) }));
}

async function writeTextLayer(node, value, label, path) {
  if (node.characters === value) return;
  if (!(await loadFontsForTextNode(node))) return;
  try {
    node.characters = value;
  } catch (e) {
    warn(`${label}: không ghi được text "${path}" — ${errorMessage(e)}`);
  }
}

async function applyTexts(instance, spec, label) {
  const texts = spec.texts && typeof spec.texts === "object" && !Array.isArray(spec.texts) ? spec.texts : {};
  const previous = readJsonData(instance, PD_TEXTS);
  if (Object.keys(texts).length === 0 && Object.keys(previous).length === 0) return;

  const entries = textLayerEntries(instance);
  const written = new Set();
  const applied = {};
  for (const path of Object.keys(texts)) {
    const found = resolveTextPath(entries, path);
    if (!found.entry) {
      const labels = labelTextEntries(entries);
      const pool = found.candidates && found.candidates.length ? found.candidates.map(c => labels[entries.indexOf(c)]) : labels;
      warn(`${label}: text "${path}" — ${found.error}. Có: ${pool.slice(0, 12).join(", ")}${pool.length > 12 ? ", …" : ""}`);
      continue;
    }
    written.add(found.entry.node);
    applied[path] = String(texts[path]);
    await writeTextLayer(found.entry.node, applied[path], label, path);
  }

  // Texts set by an earlier render but gone from the spec go back to the component's own text;
  // layers the engine never wrote (designer edits) are left untouched
  const removed = Object.keys(previous).filter(path => !(path in texts));
  if (removed.length > 0) {
    let main = null;
    try {
      main = await instance.getMainComponentAsync();
    } catch (e) {
      main = null;
    }
    const mainEntries = main ? textLayerEntries(main) : [];
    for (const path of removed) {
      const current = resolveTextPath(entries, path).entry;
      const original = resolveTextPath(mainEntries, path).entry;
      if (current && original && !written.has(current.node)) await writeTextLayer(current.node, original.node.characters, label, path);
    }
  }
  instance.setPluginData(PD_TEXTS, Object.keys(applied).length ? JSON.stringify(applied) : "");
}

// Visible texts that differ from the main component (+ the ones the engine wrote), keyed by path
function readInstanceTexts(instance, main) {
  const entries = textLayerEntries(instance);
  if (entries.length === 0) return undefined;
  const labels = labelTextEntries(entries);
  const mainEntries = textLayerEntries(main);
  const setByEngine = new Set();
  for (const path of Object.keys(readJsonData(instance, PD_TEXTS))) {
    const found = resolveTextPath(entries, path).entry;
    if (found) setByEngine.add(found.node);
  }
  const texts = {};
  entries.forEach((entry, i) => {
    const engine = setByEngine.has(entry.node);
    if (!engine && !isVisibleWithin(entry.node, instance)) return;
    const original = resolveTextPath(mainEntries, labels[i]).entry;
    if (engine || !original || original.node.characters !== entry.node.characters) texts[labels[i]] = entry.node.characters;
  });
  return Object.keys(texts).length ? texts : undefined;
}

// ----------------------------------------------------------------------------
// Fallback placeholders (when no master component exists or isFallback: true)
// ----------------------------------------------------------------------------
function normalizePadding(padding) {
  if (typeof padding === "number" && isFinite(padding)) return [padding, padding, padding, padding];
  if (Array.isArray(padding) && padding.length > 0) {
    const values = padding.map(v => (typeof v === "number" && isFinite(v) ? v : 0));
    const top = values[0];
    const right = values.length > 1 ? values[1] : top;
    const bottom = values.length > 2 ? values[2] : top;
    const left = values.length > 3 ? values[3] : right;
    return [top, right, bottom, left];
  }
  return [0, 0, 0, 0];
}

function makeAutoFrame(name, direction, options) {
  const opts = options || {};
  const frame = figma.createFrame();
  frame.name = name;
  frame.layoutMode = direction;
  frame.fills = [];
  if (opts.gap !== undefined) frame.itemSpacing = opts.gap;
  if (opts.padding) {
    const padding = normalizePadding(opts.padding);
    frame.paddingTop = padding[0];
    frame.paddingRight = padding[1];
    frame.paddingBottom = padding[2];
    frame.paddingLeft = padding[3];
  }
  if (opts.align) frame.counterAxisAlignItems = opts.align;
  if (opts.justify) frame.primaryAxisAlignItems = opts.justify;
  if (opts.radius) frame.cornerRadius = opts.radius;
  if (opts.fill) setFillColor(frame, opts.fill, opts.fillHint);
  if (opts.stroke) {
    setStrokeColor(frame, opts.stroke, opts.strokeHint || "border");
    frame.strokeWeight = 1;
  }
  return frame;
}

function makeSpacer(name) {
  const spacer = figma.createFrame();
  spacer.name = name;
  spacer.fills = [];
  spacer.resize(1, 1);
  return spacer;
}

function initials(name) {
  const words = String(name).trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const last = words.length > 1 ? words[words.length - 1].charAt(0) : "";
  return (words[0].charAt(0) + last).toUpperCase();
}

function normalizeMenuItems(items) {
  return (Array.isArray(items) ? items : []).map(item =>
    typeof item === "string" ? { label: item } : { label: String(item && item.label !== undefined ? item.label : ""), icon: item && item.icon, active: Boolean(item && item.active) }
  );
}

function sidebarSections(props) {
  if (Array.isArray(props.sections)) {
    return props.sections.map(section => ({ title: section && section.title, items: normalizeMenuItems(section && section.items) }));
  }
  if (Array.isArray(props.items)) return [{ title: props.sectionTitle, items: normalizeMenuItems(props.items) }];
  const defaults = normalizeMenuItems(["Tổng quan", "Báo cáo", "Cài đặt"]);
  defaults[0].active = true;
  return [{ items: defaults }];
}

function renderLegend(item, size) {
  const width = size.width || 350;
  const legend = makeAutoFrame("Chart Legend", "VERTICAL", { gap: 8, align: "CENTER", justify: "CENTER" });
  legend.resize(width, size.height || 68);

  const entries = item.properties.items;
  for (let i = 0; i < entries.length; i += 2) {
    const row = makeAutoFrame(`Legend Row ${Math.floor(i / 2) + 1}`, "HORIZONTAL", { gap: 8, align: "CENTER" });
    row.resize(width, 28);

    for (const entry of entries.slice(i, i + 2)) {
      const tag = makeAutoFrame((entry && entry.label) || "Tag", "HORIZONTAL", {
        justify: "SPACE_BETWEEN", align: "CENTER", padding: [6, 10, 6, 10], radius: 8,
        fill: "#F8FAFC", fillHint: "background/subtle", stroke: "#E2E8F0", strokeHint: "border/subtle"
      });
      tag.resize(165, 28);

      const left = makeAutoFrame("Left", "HORIZONTAL", { gap: 6, align: "CENTER" });
      const dot = figma.createEllipse();
      dot.resize(8, 8);
      setFillColor(dot, (entry && entry.color) || "#004CFF");
      left.appendChild(dot);
      left.appendChild(makeText(entry && entry.label, { style: "Medium", size: 11, color: "#334155", hint: "label/secondary" }));
      trySizing(left, "HUG", "HUG");
      tag.appendChild(left);

      tag.appendChild(makeText((entry && entry.value) || "", { style: "Bold", size: 11, color: "#0F172A", hint: "label/primary" }));
      trySizing(tag, null, "HUG");
      row.appendChild(tag);
      trySizing(tag, "FILL", null);
    }

    legend.appendChild(row);
    trySizing(row, "FILL", "HUG");
  }

  trySizing(legend, null, "HUG");
  return legend;
}

function renderTransactionRow(item, size) {
  const props = item.properties || {};
  const row = makeAutoFrame(props.merchant || "Transaction Row", "HORIZONTAL", {
    align: "CENTER", justify: "CENTER", padding: [6, 14, 6, 10], radius: 8, fill: "#FFFFFF"
  });
  row.resize(size.width || 680, size.height || 50);
  trySizing(row, "FIXED", "FIXED");

  const left = makeAutoFrame("Left Info", "HORIZONTAL", { gap: 12, align: "CENTER" });
  const iconCircle = makeAutoFrame("Icon", "HORIZONTAL", { align: "CENTER", justify: "CENTER", radius: 18, fill: props.iconBg || "#F2F5FA" });
  iconCircle.resize(36, 36);
  iconCircle.appendChild(makeText(props.icon || "💳", { style: "Medium", size: 15 }));
  left.appendChild(iconCircle);

  const details = makeAutoFrame("Details", "VERTICAL", { gap: 2 });
  details.appendChild(makeText(props.merchant || "Merchant", { style: "Bold", size: 13, color: "#141A26" }));
  details.appendChild(makeText(props.category || props.date || "", { size: 11, color: "#66738C" }));
  trySizing(details, "HUG", "HUG");
  left.appendChild(details);
  trySizing(left, "HUG", "HUG");
  row.appendChild(left);

  const spacer = makeSpacer("Spacer");
  row.appendChild(spacer);
  trySizing(spacer, "FILL", null);

  const amount = String(props.amount || "$0.00");
  const isIncome = props.isIncome === true || amount.includes("+");
  const right = makeAutoFrame("Right Amount", "VERTICAL", { gap: 2, align: "MAX" });
  right.appendChild(makeText(amount, { style: "Bold", size: 13, color: isIncome ? "#17A34A" : "#141A26", hint: isIncome ? "success" : "text", align: "RIGHT" }));
  if (props.status) right.appendChild(makeText(props.status, { size: 11, color: "#8C99B3", align: "RIGHT" }));
  trySizing(right, "HUG", "HUG");
  row.appendChild(right);
  return row;
}

function renderSidebar(item, size) {
  const props = item.properties || {};
  const width = size.width || 240;
  const brandColor = props.brandColor || "#004CFF";
  const sidebar = makeAutoFrame("Sidebar", "VERTICAL", { gap: 16, padding: [20, 16, 20, 16], fill: "#FFFFFF", stroke: "#E6EBF2" });
  sidebar.resize(width, size.height || 960);
  trySizing(sidebar, "FIXED", "FIXED");
  const append = child => {
    sidebar.appendChild(child);
    trySizing(child, "FILL", null);
  };

  // Brand header
  const brandName = String(props.BrandName || props.brandName || "Brand");
  const header = makeAutoFrame("Brand Header", "HORIZONTAL", { gap: 10, align: "CENTER" });
  const logo = makeAutoFrame("Brand Logo", "HORIZONTAL", { align: "CENTER", justify: "CENTER", radius: 8, fill: brandColor });
  logo.resize(32, 32);
  logo.appendChild(makeText(brandName.trim().charAt(0).toUpperCase() || "B", { style: "Bold", size: 16, color: "#FFFFFF" }));
  header.appendChild(logo);
  const brandInfo = makeAutoFrame("Brand Info", "VERTICAL", { gap: 1 });
  brandInfo.appendChild(makeText(brandName, { style: "Bold", size: 15, color: "#141A26" }));
  const tagline = props.Tagline || props.tagline;
  if (tagline) brandInfo.appendChild(makeText(tagline, { style: "Medium", size: 11, color: "#808CA6" }));
  trySizing(brandInfo, "HUG", "HUG");
  header.appendChild(brandInfo);
  trySizing(header, null, "HUG");
  append(header);

  const separator = makeSpacer("Separator");
  separator.resize(width - 32, 1);
  setFillColor(separator, "#EBF0F5", "border/subtle");
  append(separator);

  // Navigation sections (properties.sections: [{ title, items: [string | { label, icon, active }] }])
  for (const section of sidebarSections(props)) {
    if (section.title) {
      sidebar.appendChild(makeText(section.title, { style: "Bold", size: 10, color: "#99A6BF" }));
    }
    for (const entry of section.items) {
      const menuItem = makeAutoFrame(entry.label || "Menu item", "HORIZONTAL", {
        gap: 10, align: "CENTER", padding: [8, 12, 8, 12], radius: 8, fill: entry.active ? "#EDF5FF" : undefined
      });
      menuItem.resize(width - 32, 34);
      if (entry.icon) menuItem.appendChild(makeText(entry.icon, { size: 14 }));
      menuItem.appendChild(makeText(entry.label, { style: entry.active ? "Bold" : "Medium", size: 13, color: entry.active ? brandColor : "#404D66" }));
      append(menuItem);
    }
  }

  const spacer = makeSpacer("Flex Spacer");
  sidebar.appendChild(spacer);
  trySizing(spacer, "FILL", "FILL");

  // Profile footer (only when a user is given)
  const userName = props.UserName || props.userName;
  if (userName) {
    const profile = makeAutoFrame("User Profile", "HORIZONTAL", { gap: 10, align: "CENTER", padding: [8, 10, 8, 10], radius: 10, fill: "#F7FAFC" });
    const avatar = makeAutoFrame("Avatar", "HORIZONTAL", { align: "CENTER", justify: "CENTER", radius: 17, fill: brandColor });
    avatar.resize(34, 34);
    avatar.appendChild(makeText(initials(userName), { style: "Bold", size: 12, color: "#FFFFFF" }));
    profile.appendChild(avatar);
    const userDetails = makeAutoFrame("User Details", "VERTICAL", { gap: 1 });
    userDetails.appendChild(makeText(userName, { style: "Bold", size: 12, color: "#141A26" }));
    const role = props.UserRole || props.userRole;
    if (role) userDetails.appendChild(makeText(role, { size: 10, color: "#66738C" }));
    trySizing(userDetails, "HUG", "HUG");
    profile.appendChild(userDetails);
    trySizing(profile, null, "HUG");
    append(profile);
  }
  return sidebar;
}

function renderButton(item, size) {
  const props = item.properties || {};
  const label = String(pickString(props.label, props.Label, props.Text, props["↳ Text"]) || item.componentName || "Button");
  const variant = String(props.variant || "").toLowerCase();
  const isPrimary = variant !== "secondary" && variant !== "outline";
  const button = makeAutoFrame(label, "HORIZONTAL", {
    align: "CENTER",
    justify: "CENTER",
    radius: typeof props.cornerRadius === "number" ? props.cornerRadius : 10,
    fill: isPrimary ? (props.bg || "#0F1729") : "#F0F2F7",
    fillHint: isPrimary ? "button/primary" : "button/secondary",
    stroke: isPrimary ? undefined : "#E0E6F0"
  });
  button.resize(size.width || 140, size.height || 40);
  trySizing(button, "FIXED", "FIXED");
  button.appendChild(makeText(label, { style: "Medium", size: 13, color: isPrimary ? "#FFFFFF" : "#1A2133" }));
  return button;
}

function renderCard(item, size, tokens) {
  const props = item.properties || {};
  const isStat = tokens.includes("stat") || tokens.includes("metric") || tokens.includes("kpi") || props.Value !== undefined || props.value !== undefined;
  const card = makeAutoFrame(item.componentName || "Component", "VERTICAL", {
    gap: 8, padding: [16, 18, 16, 18], radius: 14, fill: "#FFFFFF", fillHint: "background", stroke: "#E6EBF2"
  });
  card.resize(size.width || 280, size.height || 10);
  trySizing(card, "FIXED", size.height ? "FIXED" : "HUG");
  const add = text => {
    card.appendChild(text);
    trySizing(text, "FILL", null);
  };

  if (isStat) {
    add(makeText(pickString(props.Title, props.title, props.Label, props.label) || item.componentName || "Metric", { style: "Medium", size: 12, color: "#66738C", hint: "text/muted" }));
    const value = props.Value !== undefined ? props.Value : (props.value !== undefined ? props.value : "--");
    add(makeText(value, { style: "Bold", size: 24, color: "#141A26", hint: "text/primary" }));
    const subtitle = pickString(props.Subtitle, props.subtitle, props.trendText, props.trend);
    if (subtitle) {
      const color = subtitle.includes("+") ? "#0DA659" : subtitle.includes("-") ? "#D93333" : "#738099";
      const hint = subtitle.includes("+") ? "success" : subtitle.includes("-") ? "error" : "text/muted";
      add(makeText(subtitle, { style: "Medium", size: 11, color, hint }));
    }
  } else {
    add(makeText(pickString(props.Title, props.Label, props.Text) || item.componentName || "Card", { style: "Bold", size: 14, color: "#141A26", hint: "text" }));
    if (props.Subtitle) add(makeText(props.Subtitle, { size: 11, color: "#66738C", hint: "text/muted" }));
  }
  return card;
}

function createFallbackComponent(item) {
  const tokens = nameTokens(item.componentName || "");
  const size = targetSize(item);
  const props = item.properties || {};

  if (tokens.includes("legend") && Array.isArray(props.items)) return renderLegend(item, size);
  if (tokens.includes("transaction")) return renderTransactionRow(item, size);
  if (tokens.join("").includes("sidebar")) return renderSidebar(item, size);
  if (tokens.includes("button") || tokens.includes("btn") || tokens.includes("cta")) return renderButton(item, size);
  return renderCard(item, size, tokens);
}

// ----------------------------------------------------------------------------
// NODE IDENTITY — mirror of packages/core/keys.js (keep the rules identical)
// Derived keys: "<c|f|t>.<slug of name>.<n>", e.g. c.primary-button.0
// Every node the engine creates carries its key in pluginData, so re-rendering
// the same layout updates those nodes in place instead of rebuilding the screen.
// ----------------------------------------------------------------------------
const PD_KEY = "a2f:key";              // key of a node among its siblings
const PD_KIND = "a2f:kind";            // screen | container | text | instance | placeholder
const PD_COMPONENT = "a2f:component";  // component (set) id an instance was created from
const PD_PROPS = "a2f:props";          // component props the engine set last time
const PD_TEXTS = "a2f:texts";          // text layers (by path) the engine wrote last time
const PD_RESIZED = "a2f:resized";      // the engine resized this instance away from its natural size
const PD_SPEC = "a2f:spec";            // placeholder spec, so it can be read back and reused
const PD_SCREEN = "a2f:screen";        // screen key of a managed screen frame
const PD_TOGGLE = "a2f:toggle";        // { name, default }: layer visibility bound to a boolean property of its component
const PD_TOGGLES = "a2f:toggles";      // on a component: boolean properties the engine created (names)
const PD_TINT = "a2f:tint";            // on an instance: color the engine painted its vectors with (icons)
const PD_SECTION_LAYOUT = "a2f:section"; // on a section screen: { padding, gap, direction } used to place new children
const PD_NAME = "a2f:name";            // on an instance: layer name the engine gave it (text paths of a parent component)
const SCREEN_INDEX = "a2f:screens";    // on figma.root: { [screenKey]: nodeId }

function specKind(spec) {
  const type = typeof spec.type === "string" ? spec.type.toUpperCase() : "";
  if (type === "TEXT") return "text";
  if (spec.componentName !== undefined || type === "INSTANCE") return "instance";
  return "container";
}

function derivedKeyBase(spec, kind) {
  const slug = kind === "text" ? "" : slugKey(kind === "instance" ? (spec.componentName || spec.nodeId) : spec.name);
  const prefix = kind === "text" ? "t" : kind === "instance" ? "c" : "f";
  return slug ? `${prefix}.${slug}` : prefix;
}

function assignKeys(children) {
  const counts = new Map();
  const used = new Set();
  const keys = [];
  const duplicates = [];
  children.forEach((spec, index) => {
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
      keys.push(null);
      return;
    }
    let key;
    if (typeof spec.key === "string" && spec.key.trim()) {
      key = spec.key.trim();
    } else {
      const base = derivedKeyBase(spec, specKind(spec));
      const n = counts.get(base) || 0;
      counts.set(base, n + 1);
      key = `${base}.${n}`;
    }
    if (used.has(key)) {
      duplicates.push(key);
      key = `${key}.dup${index}`;
    }
    used.add(key);
    keys.push(key);
  });
  return { keys, duplicates };
}

function slugKey(name) {
  return String(name || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function readData(node, key) {
  try {
    return node.getPluginData(key);
  } catch (e) {
    return "";
  }
}

function readJsonData(node, key) {
  try {
    const raw = readData(node, key);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function markNode(node, key, kind) {
  node.setPluginData(PD_KEY, key);
  node.setPluginData(PD_KIND, kind);
}

function componentFamily(master) {
  return master.parent && master.parent.type === "COMPONENT_SET" ? master.parent : master;
}

// ----------------------------------------------------------------------------
// Local components: containers with "component": true become main components; layers with
// "toggle" get their visibility bound to a boolean property ("Cảnh báo: false" on an instance)
// ----------------------------------------------------------------------------
function toggleSpecOf(spec) {
  const raw = spec && spec.toggle;
  if (typeof raw === "string" && raw.trim()) return { name: raw.trim(), default: true };
  if (raw && typeof raw === "object" && typeof raw.name === "string" && raw.name.trim()) {
    return { name: raw.name.trim(), default: raw.default !== false };
  }
  return null;
}

function unbindVisibility(node) {
  const refs = node.componentPropertyReferences;
  if (refs && refs.visible) {
    const rest = Object.assign({}, refs);
    delete rest.visible;
    trySet(node, "componentPropertyReferences", rest);
  }
  node.visible = true;
}

// Records the toggle on the node; syncToggles() binds it once its component is built
function markToggle(node, spec) {
  const toggle = toggleSpecOf(spec);
  if (toggle) {
    node.setPluginData(PD_TOGGLE, JSON.stringify(toggle));
  } else if (readData(node, PD_TOGGLE)) {
    // The toggle was removed from the spec: the layer is always shown again
    unbindVisibility(node);
    node.setPluginData(PD_TOGGLE, "");
  }
}

function findBooleanProp(definitions, name) {
  const wanted = name.toLowerCase();
  return Object.keys(definitions).find(key => definitions[key].type === "BOOLEAN" && cleanPropName(key).toLowerCase() === wanted) || null;
}

// Layers of a component that carry a toggle (not inside instances or nested components)
function toggledLayers(component) {
  const found = [];
  const walk = node => {
    for (const child of node.children) {
      if (readData(child, PD_TOGGLE)) found.push(child);
      if ("children" in child && child.type !== "INSTANCE" && child.type !== "COMPONENT") walk(child);
    }
  };
  walk(component);
  return found;
}

function syncToggles(component, path) {
  let definitions;
  try {
    definitions = component.componentPropertyDefinitions;
  } catch (e) {
    warn(`${path}: không đọc được properties của component — ${errorMessage(e)}`);
    return;
  }
  const created = readJsonData(component, PD_TOGGLES);
  const owned = new Set(Array.isArray(created) ? created : []);
  const used = new Set();
  for (const layer of toggledLayers(component)) {
    let toggle;
    try {
      toggle = JSON.parse(readData(layer, PD_TOGGLE));
    } catch (e) {
      continue;
    }
    try {
      let propKey = findBooleanProp(definitions, toggle.name);
      if (!propKey) {
        propKey = component.addComponentProperty(toggle.name, "BOOLEAN", toggle.default);
        owned.add(toggle.name);
        definitions = component.componentPropertyDefinitions;
      } else if (owned.has(toggle.name) && definitions[propKey].defaultValue !== toggle.default) {
        propKey = component.editComponentProperty(propKey, { defaultValue: toggle.default });
        definitions = component.componentPropertyDefinitions;
      }
      layer.visible = toggle.default;
      layer.componentPropertyReferences = Object.assign({}, layer.componentPropertyReferences, { visible: propKey });
      used.add(toggle.name);
    } catch (e) {
      warn(`${path}: không tạo được toggle "${toggle.name}" cho "${layer.name}" — ${errorMessage(e)}`);
    }
  }
  // Properties the engine created that no layer uses anymore; the designer's own ones stay
  for (const name of owned) {
    if (used.has(name)) continue;
    const propKey = findBooleanProp(definitions, name);
    if (propKey) {
      try {
        component.deleteComponentProperty(propKey);
      } catch (e) {
        warn(`${path}: không xoá được property "${name}" — ${errorMessage(e)}`);
      }
    }
    owned.delete(name);
  }
  component.setPluginData(PD_TOGGLES, owned.size ? JSON.stringify([...owned]) : "");
}

// A main component (or a frame holding some) that instances still use must never be deleted
async function hasLiveInstances(node) {
  const components = node.type === "COMPONENT"
    ? [node]
    : ("findAllWithCriteria" in node ? node.findAllWithCriteria({ types: ["COMPONENT"] }) : []);
  for (const component of components) {
    try {
      if ((await component.getInstancesAsync()).length > 0) return true;
    } catch (e) {
      return true; // unknown: keep it
    }
  }
  return false;
}

function trySet(node, prop, value) {
  try {
    node[prop] = value;
  } catch (e) {
    warn(`Không đặt được ${prop} = ${value} cho "${node.name}": ${errorMessage(e)}`);
  }
}

// ----------------------------------------------------------------------------
// Managed screens (screen.key ↔ frame), indexed on the document
// ----------------------------------------------------------------------------
function readScreenIndex() {
  try {
    return JSON.parse(figma.root.getPluginData(SCREEN_INDEX) || "{}");
  } catch (e) {
    return {};
  }
}

function writeScreenIndex(index) {
  figma.root.setPluginData(SCREEN_INDEX, JSON.stringify(index));
}

function screenKeyOf(frame) {
  return readData(frame, PD_SCREEN);
}

async function findScreenByKey(key) {
  const index = readScreenIndex();
  if (index[key]) {
    const node = await getNodeByIdSafe(index[key]);
    if (node && !node.removed && (node.type === "FRAME" || node.type === "SECTION") && screenKeyOf(node) === key) return node;
  }
  return topLevelFrames(figma.currentPage).find(frame => screenKeyOf(frame) === key) || null;
}

async function uniqueScreenKey(base, frame) {
  const stem = base || "screen";
  let key = stem;
  for (let n = 2; ; n++) {
    const holder = await findScreenByKey(key);
    if (!holder || holder === frame) return key;
    key = `${stem}-${n}`;
  }
}

function registerScreen(frame, key) {
  frame.setPluginData(PD_SCREEN, key);
  frame.setPluginData(PD_KIND, "screen");
  const index = readScreenIndex();
  for (const existingKey of Object.keys(index)) {
    if (index[existingKey] === frame.id && existingKey !== key) delete index[existingKey];
  }
  index[key] = frame.id;
  writeScreenIndex(index);
}

function describeScreen(frame, key) {
  const page = pageOf(frame);
  return { key, id: frame.id, name: frame.name, page: page ? page.name : undefined, width: frame.width, height: frame.height };
}

async function listScreens() {
  const index = readScreenIndex();
  const screens = [];
  let changed = false;
  for (const key of Object.keys(index)) {
    const node = await getNodeByIdSafe(index[key]);
    if (!node || node.removed || screenKeyOf(node) !== key) {
      delete index[key];
      changed = true;
      continue;
    }
    screens.push(describeScreen(node, key));
  }
  for (const frame of topLevelFrames(figma.currentPage)) {
    const key = screenKeyOf(frame);
    if (key && !index[key]) {
      index[key] = frame.id;
      changed = true;
      screens.push(describeScreen(frame, key));
    }
  }
  if (changed) writeScreenIndex(index);
  return screens;
}

// ----------------------------------------------------------------------------
// 2-PASS BOTTOM-UP HIERARCHICAL AUTOLAYOUT ENGINE (keyed reconciliation)
// Pass 1 builds or updates children before their parent frame (safe HUG / FIXED
// sizing). Pass 2 applies FILL top-down: the queue is filled in pre-order, so a
// parent always gets its FILL size before its children fill it.
// ----------------------------------------------------------------------------
function applyAutoLayout(frame, spec, direction, defaultGap) {
  frame.layoutMode = direction;
  const padding = normalizePadding(spec.padding);
  frame.paddingTop = padding[0];
  frame.paddingRight = padding[1];
  frame.paddingBottom = padding[2];
  frame.paddingLeft = padding[3];
  frame.itemSpacing = typeof spec.gap === "number" && isFinite(spec.gap) ? spec.gap : defaultGap;

  if (spec.alignItems !== undefined && !COUNTER_ALIGN[spec.alignItems]) warn(`"${frame.name}": alignItems "${spec.alignItems}" không hỗ trợ → dùng START`);
  if (spec.justifyContent !== undefined && !PRIMARY_ALIGN[spec.justifyContent]) warn(`"${frame.name}": justifyContent "${spec.justifyContent}" không hỗ trợ → dùng START`);
  try {
    frame.counterAxisAlignItems = COUNTER_ALIGN[spec.alignItems] || "MIN";
  } catch (e) {
    warn(`"${frame.name}": alignItems ${spec.alignItems} không áp dụng được — ${errorMessage(e)}`);
  }
  frame.primaryAxisAlignItems = PRIMARY_ALIGN[spec.justifyContent] || "MIN";
}

// Sets every appearance property explicitly, so an update also clears what the spec no longer has
// figma.createFrame() clips by default, which cuts the outside strokes / shadows of UI Kit cards
// touching the frame's edges (padding 0). Layout frames let children draw outside them; only a
// rounded container clips, so full-bleed children (a table in a card) keep its rounded corners.
// cornerRadius: n, or [topLeft, topRight, bottomRight, bottomLeft] (bottom sheet: [16, 16, 0, 0])
function cornerRadii(value) {
  if (Array.isArray(value) && value.length === 4 && value.every(v => typeof v === "number" && isFinite(v) && v >= 0)) return value;
  return null;
}

function defaultClipsContent(spec) {
  const radii = cornerRadii(spec.cornerRadius);
  return radii ? radii.some(v => v > 0) : isPositiveNumber(spec.cornerRadius);
}

function applyFrameAppearance(frame, spec) {
  if (spec.bg) setFillColor(frame, spec.bg, "background");
  else frame.fills = [];
  const radii = cornerRadii(spec.cornerRadius);
  if (radii) {
    frame.topLeftRadius = radii[0];
    frame.topRightRadius = radii[1];
    frame.bottomRightRadius = radii[2];
    frame.bottomLeftRadius = radii[3];
  } else {
    frame.cornerRadius = isPositiveNumber(spec.cornerRadius) ? spec.cornerRadius : 0;
  }
  frame.clipsContent = typeof spec.clipsContent === "boolean" ? spec.clipsContent : defaultClipsContent(spec);
  if (spec.strokeColor) {
    setStrokeColor(frame, spec.strokeColor, "border");
    frame.strokeWeight = isPositiveNumber(spec.strokeWeight) ? spec.strokeWeight : 1;
  } else {
    frame.strokes = [];
  }
  // shadow: { x, y, blur, spread?, color: "#RRGGBBAA" } → one drop shadow (a selected segment, a floating toast)
  const shadow = spec.shadow && typeof spec.shadow === "object" ? spec.shadow : null;
  const shadowColor = shadow ? hexToRgb(shadow.color) : null;
  frame.effects = shadowColor
    ? [{ type: "DROP_SHADOW", color: { r: shadowColor.r, g: shadowColor.g, b: shadowColor.b, a: typeof shadowColor.a === "number" ? shadowColor.a : 1 }, offset: { x: Number(shadow.x) || 0, y: Number(shadow.y) || 0 }, radius: Math.max(0, Number(shadow.blur) || 0), spread: Number(shadow.spread) || 0, visible: true, blendMode: "NORMAL" }]
    : [];
}

function sizingOf(spec) {
  return spec.sizing && typeof spec.sizing === "object" ? spec.sizing : {};
}

function applyInitialSizing(frame, sizing, path) {
  const fixedWidth = sizing.horizontal === "FIXED" && isPositiveNumber(sizing.width);
  const fixedHeight = sizing.vertical === "FIXED" && isPositiveNumber(sizing.height);
  if (sizing.horizontal === "FIXED" && !fixedWidth) warn(`${path}: sizing.horizontal FIXED nhưng thiếu width → dùng HUG`);
  if (sizing.vertical === "FIXED" && !fixedHeight) warn(`${path}: sizing.vertical FIXED nhưng thiếu height → dùng HUG`);

  // Resize first, then set sizing modes (resize would otherwise flip HUG axes to FIXED)
  if (fixedWidth || fixedHeight) {
    frame.resize(fixedWidth ? sizing.width : frame.width, fixedHeight ? sizing.height : frame.height);
  }
  frame.layoutSizingHorizontal = fixedWidth ? "FIXED" : "HUG";
  frame.layoutSizingVertical = fixedHeight ? "FIXED" : "HUG";
}

// Effective sizing the engine gives a container (same rules as packages/core/validator.js)
function containerSizing(spec) {
  const sizing = sizingOf(spec);
  const axis = (mode, size) => (mode === "FIXED" && isPositiveNumber(size) ? "FIXED" : mode === "FILL" ? "FILL" : "HUG");
  return { horizontal: axis(sizing.horizontal, sizing.width), vertical: axis(sizing.vertical, sizing.height) };
}

function childSizing(child, stretchAxis) {
  const sizing = Object.assign({}, sizingOf(child));
  if (stretchAxis && !sizing[stretchAxis]) sizing[stretchAxis] = "FILL";
  return sizing;
}

// Mirror of findFillConflicts() in packages/core/validator.js — keep messages in sync
function findFillConflicts(parentName, parentSizing, isHorizontal, children, stretchAxis) {
  const messages = [];
  const validChildren = children.filter(c => c && typeof c === "object" && !Array.isArray(c));
  for (const axis of ["horizontal", "vertical"]) {
    if (parentSizing[axis] !== "HUG") continue;
    const fillChildren = validChildren.filter(c => childSizing(c, stretchAxis)[axis] === "FILL");
    if (fillChildren.length === 0) continue;
    const names = fillChildren.map(c => `"${c.name || c.componentName || c.type || "node"}"`).slice(0, 3).join(", ");
    const isPrimaryAxis = (axis === "horizontal") === isHorizontal;
    if (isPrimaryAxis) {
      messages.push(`"${parentName}" HUG theo chiều ${AXIS_LABEL[axis]} nhưng con ${names} FILL cùng chiều → xung đột HUG/FILL. Đặt cha FILL hoặc FIXED (có ${axis === "horizontal" ? "width" : "height"}).`);
    } else if (fillChildren.length === validChildren.length) {
      messages.push(`"${parentName}" HUG theo chiều ${AXIS_LABEL[axis]} và mọi con đều FILL chiều này → không con nào xác định kích thước, dễ sụp layout. Cho ít nhất một con HUG/FIXED hoặc đặt cha FIXED.`);
    }
  }
  return messages;
}

function describeSpec(spec, index) {
  if (!spec || typeof spec !== "object") return `[${index}]`;
  return `[${index}] "${spec.name || spec.componentName || spec.type || "node"}"`;
}

function countLeafInstances(spec) {
  if (!spec || typeof spec !== "object") return 0;
  if (spec.componentName !== undefined || spec.type === "INSTANCE") return 1;
  return Array.isArray(spec.children) ? spec.children.reduce((sum, child) => sum + countLeafInstances(child), 0) : 0;
}

function applyFills(queue) {
  for (const entry of queue) {
    const node = entry.node;
    const parent = node.parent;
    if (node.removed || !parent || !("layoutMode" in parent) || parent.layoutMode === "NONE") {
      if (!node.removed) warn(`"${node.name}": FILL chỉ dùng được khi cha là auto-layout → bỏ qua`);
      continue;
    }
    try {
      if (entry.horizontal === "FILL") node.layoutSizingHorizontal = "FILL";
      if (entry.vertical === "FILL") node.layoutSizingVertical = "FILL";
    } catch (e) {
      warn(`Không đặt được FILL cho "${node.name}": ${errorMessage(e)}`);
    }
  }
}

function placeholderSpec(spec) {
  const stored = { componentName: spec.componentName, isFallback: true };
  for (const key of ["properties", "width", "height", "sizing", "texts"]) {
    if (spec[key] !== undefined) stored[key] = spec[key];
  }
  return stored;
}

async function configureInstance(instance, spec, master, label) {
  const size = targetSize(spec);
  if (size.width || size.height) {
    try {
      instance.resize(size.width || instance.width, size.height || instance.height);
      instance.setPluginData(PD_RESIZED, "1");
    } catch (e) {
      warn(`${label}: không resize được về ${size.width || "auto"}×${size.height || "auto"} — ${errorMessage(e)}`);
    }
  } else if (readData(instance, PD_RESIZED)) {
    // The size came from an earlier render and is no longer in the spec: back to the component's size
    try {
      instance.resize(master.width, master.height);
    } catch (e) {
      warn(`${label}: không trả được về kích thước gốc — ${errorMessage(e)}`);
    }
    instance.setPluginData(PD_RESIZED, "");
  }
  await applyInstanceProperties(instance, spec, componentDefinitions(master), label);
  await applyTexts(instance, spec, label);
}

// A name on an instance makes the text paths of an enclosing component readable ("Company/Label")
function applyInstanceName(instance, spec, family) {
  const name = typeof spec.name === "string" ? spec.name.trim() : "";
  if (name) {
    instance.name = name;
    instance.setPluginData(PD_NAME, name);
  } else if (readData(instance, PD_NAME)) {
    instance.name = family.name;
    instance.setPluginData(PD_NAME, "");
  }
}

// "tint": one color for every painted vector of an instance — recolors icons (strokes and fills)
const TINT_TYPES = ["VECTOR", "BOOLEAN_OPERATION", "STAR", "POLYGON", "LINE", "ELLIPSE", "RECTANGLE"];

function tintableLayers(root) {
  return root.findAll(n => TINT_TYPES.includes(n.type));
}

function paintedSolid(paints) {
  return Array.isArray(paints) && paints.some(p => p.type === "SOLID" && p.visible !== false);
}

function tintPaints(paints, color) {
  return paints.map(p => (p.type === "SOLID" ? { type: "SOLID", color, opacity: typeof p.opacity === "number" ? p.opacity : 1, visible: p.visible !== false } : p));
}

async function applyTint(instance, spec, label) {
  const tint = typeof spec.tint === "string" && spec.tint.trim() ? spec.tint.trim() : "";
  const previous = readData(instance, PD_TINT);
  if (!tint && !previous) return;
  if (tint) {
    const paint = solidPaint(tint);
    if (!paint) return warn(`${label}: tint ${JSON.stringify(tint)} không phải màu hex`);
    for (const layer of tintableLayers(instance)) {
      try {
        if (paintedSolid(layer.fills)) layer.fills = tintPaints(layer.fills, paint.color);
        if (paintedSolid(layer.strokes)) layer.strokes = tintPaints(layer.strokes, paint.color);
      } catch (e) {
        warn(`${label}: không đổi màu được "${layer.name}" — ${errorMessage(e)}`);
      }
    }
    instance.setPluginData(PD_TINT, tint);
    return;
  }
  // Tint removed from the spec: the vectors take the main component's paints back
  let main = null;
  try {
    main = await instance.getMainComponentAsync();
  } catch (e) {
    main = null;
  }
  const originals = main ? tintableLayers(main) : [];
  tintableLayers(instance).forEach((layer, i) => {
    const original = originals[i];
    if (!original) return;
    try {
      layer.fills = original.fills;
      layer.strokes = original.strokes;
    } catch (e) { /* locked layer: leave it */ }
  });
  instance.setPluginData(PD_TINT, "");
}

function styleText(text, spec) {
  text.fontName = { family: BASE_FONT_FAMILY, style: resolveFontStyle(spec.fontWeight || "Regular") };
  text.fontSize = isPositiveNumber(spec.fontSize) ? spec.fontSize : 14;
  text.characters = String(spec.text !== undefined ? spec.text : (spec.characters !== undefined ? spec.characters : ""));
  if (spec.name) text.name = spec.name;
  setFillColor(text, spec.color || "#0F172A", "text");
  text.textAlignHorizontal = TEXT_ALIGN[String(spec.textAlign || "").toUpperCase()] || "LEFT";
  const sizing = sizingOf(spec);
  if (sizing.horizontal === "FIXED" && isPositiveNumber(sizing.width)) {
    text.textAutoResize = "HEIGHT";
    text.resize(sizing.width, text.height);
  }
}

function createBuilder(options) {
  const ctx = {
    fillQueue: [],
    counts: { success: 0, fallback: 0, built: 0 },
    stats: { created: 0, updated: 0, removed: 0, kept: 0 },
    total: options.total || 0,
    prune: options.prune !== false,
    absolute: Boolean(options.absolute),
    componentDepth: 0, // > 0 while building the children of a main component
    created: new Set() // nodes created by this render (a section places only these)
  };

  function queueFill(node, spec, stretchAxis) {
    if (ctx.absolute) return;
    const sizing = childSizing(spec, stretchAxis);
    if (sizing.horizontal === "FILL" || sizing.vertical === "FILL") {
      ctx.fillQueue.push({ node, horizontal: sizing.horizontal, vertical: sizing.vertical });
    }
  }

  // Leaves: apply explicit HUG, and drop a FILL left over from a previous render
  function applyLeafSizing(node, spec, stretchAxis) {
    if (ctx.absolute) return;
    const sizing = childSizing(spec, stretchAxis);
    const canHug = node.type === "TEXT" || ("layoutMode" in node && node.layoutMode !== "NONE");
    for (const axis of ["horizontal", "vertical"]) {
      const prop = axis === "horizontal" ? "layoutSizingHorizontal" : "layoutSizingVertical";
      const current = node[prop];
      if (sizing[axis] === "HUG" && canHug && current !== "HUG") trySet(node, prop, "HUG");
      else if (sizing[axis] !== "FILL" && current === "FILL") trySet(node, prop, canHug ? "HUG" : "FIXED");
    }
  }

  async function reconcileText(current, spec, key, stretchAxis) {
    let node;
    if (current && current.type === "TEXT" && readData(current, PD_KIND) === "text") {
      node = current;
      ctx.stats.updated++;
    } else {
      node = figma.createText();
      ctx.stats.created++;
      ctx.created.add(node);
    }
    // No style in the spec: the raw font/size below apply (a style left from an earlier render is detached)
    if (!(typeof spec.textStyle === "string" && spec.textStyle.trim()) && typeof node.textStyleId === "string" && node.textStyleId) {
      try {
        await node.setTextStyleIdAsync("");
      } catch (e) { /* detached below anyway */ }
    }
    styleText(node, spec);
    await applyTextStyle(node, spec);
    markNode(node, key, "text");
    if (ctx.absolute) placeAt(node, spec);
    applyLeafSizing(node, spec, stretchAxis);
    queueFill(node, spec, stretchAxis);
    return node;
  }

  async function reconcileInstance(current, spec, key, stretchAxis) {
    ctx.counts.built++;
    postProgress(ctx.counts.built, ctx.total, spec.componentName || spec.nodeId || "Component");
    const misses = [];
    const master = spec.isFallback === true ? null : await findMasterComponent(spec, misses);
    let node = null;

    if (master && typeof master.createInstance === "function") {
      const family = componentFamily(master);
      const label = `"${spec.componentName || master.name}"`;
      if (current && current.type === "INSTANCE" && readData(current, PD_KIND) === "instance") {
        node = current;
        if (readData(current, PD_COMPONENT) !== family.id) {
          // Different component for the same key: swap keeps the node (id, position, comments)
          try {
            current.swapComponent(master);
          } catch (e) {
            warn(`${label}: không swap được sang component mới → dựng lại — ${errorMessage(e)}`);
            node = null;
          }
        }
      }
      if (node) ctx.stats.updated++;
      else {
        node = master.createInstance();
        ctx.stats.created++;
        ctx.created.add(node);
      }
      markNode(node, key, "instance");
      node.setPluginData(PD_COMPONENT, family.id);
      await configureInstance(node, spec, master, label);
      applyInstanceName(node, spec, family);
      await applyTint(node, spec, label);
      ctx.counts.success++;
    } else {
      if (spec.isFallback !== true) {
        warn(`Không tìm thấy master component "${spec.componentName || spec.nodeId}" (${misses.join("; ") || "thiếu componentName"}) → dựng placeholder.`);
      }
      const stored = JSON.stringify(placeholderSpec(spec));
      if (current && readData(current, PD_KIND) === "placeholder" && readData(current, PD_SPEC) === stored) {
        node = current; // unchanged placeholder: keep it as is
        ctx.stats.updated++;
      } else {
        node = createFallbackComponent(spec);
        node.setPluginData(PD_SPEC, stored);
        ctx.stats.created++;
        ctx.created.add(node);
      }
      markNode(node, key, "placeholder");
      ctx.counts.fallback++;
    }

    if (ctx.absolute) placeAt(node, spec);
    applyLeafSizing(node, spec, stretchAxis);
    queueFill(node, spec, stretchAxis);
    return node;
  }

  async function reconcileContainer(current, spec, key, path, stretchAxis, options) {
    const type = typeof spec.type === "string" ? spec.type.toUpperCase() : "";
    if (type && !CONTAINER_TYPES.includes(type)) warn(`${path}: type "${spec.type}" không hỗ trợ → dựng như CONTAINER`);
    const horizontal = spec.direction ? spec.direction === "HORIZONTAL" : type === "ROW";

    let wantsComponent = spec.component === true;
    if (wantsComponent && ctx.componentDepth > 0) {
      warn(`${path}: component không lồng được trong component khác → dựng như frame`);
      wantsComponent = false;
    }

    let frame;
    const reusable = current && readData(current, PD_KIND) === "container" && (current.type === "FRAME" || current.type === "COMPONENT");
    if (reusable) {
      frame = current;
      if (wantsComponent && current.type === "FRAME") {
        // Same as "Create component" in Figma: keeps the layer's place and children
        frame = figma.createComponentFromNode(current);
      } else if (!wantsComponent && current.type === "COMPONENT") {
        warn(`${path}: đã bỏ "component" nhưng layer này đang là main component → giữ nguyên (chuyển về frame bằng tay nếu cần)`);
      }
      ctx.stats.updated++;
    } else {
      frame = wantsComponent ? figma.createComponent() : figma.createFrame();
      ctx.stats.created++;
      ctx.created.add(frame);
    }
    const isComponent = frame.type === "COMPONENT";
    markNode(frame, key, "container");
    frame.name = spec.name || (horizontal ? "Row" : "Column");
    applyAutoLayout(frame, spec, horizontal ? "HORIZONTAL" : "VERTICAL", 16);
    applyFrameAppearance(frame, spec);
    queueFill(frame, spec, stretchAxis);

    // PASS 1: build / update children FIRST (bottom-up), then size the frame safely
    if (!(options && options.keepChildren)) {
      if (isComponent) ctx.componentDepth++;
      try {
        await reconcileChildren(frame, spec, spec.children, path, containerSizing(spec));
      } finally {
        if (isComponent) ctx.componentDepth--;
      }
      if (isComponent) syncToggles(frame, path);
    }
    applyInitialSizing(frame, sizingOf(spec), path);
    return frame;
  }

  async function reconcileNode(current, spec, key, path, stretchAxis, options) {
    const kind = specKind(spec);
    let node;
    if (kind === "text") node = await reconcileText(current, spec, key, stretchAxis);
    else if (kind === "instance") node = await reconcileInstance(current, spec, key, stretchAxis);
    else node = await reconcileContainer(current, spec, key, path, stretchAxis, options);
    if (spec.toggle !== undefined && ctx.componentDepth === 0) {
      warn(`${path}: "toggle" chỉ dùng cho layer nằm trong một component ("component": true) → bỏ qua`);
    } else if (ctx.componentDepth > 0 || readData(node, PD_TOGGLE)) {
      markToggle(node, ctx.componentDepth > 0 ? spec : {});
    }
    return node;
  }

  async function reconcileChildren(frame, parentSpec, children, path, parentSizing) {
    const list = children === undefined ? [] : children;
    if (!Array.isArray(list)) {
      warn(`${path}: "children" phải là mảng — giữ nguyên nội dung cũ`);
      return;
    }
    const isHorizontal = frame.layoutMode === "HORIZONTAL";
    const stretchAxis = !ctx.absolute && parentSpec.alignItems === "STRETCH" ? (isHorizontal ? "vertical" : "horizontal") : null;
    if (!ctx.absolute) {
      for (const message of findFillConflicts(parentSpec.name || path, parentSizing, isHorizontal, list, stretchAxis)) {
        warn(`${path}: ${message}`);
      }
    }

    // Existing children: managed ones by key; the rest was added by hand and is left alone
    const existing = new Map();
    const duplicatesOnCanvas = [];
    const unmanaged = [];
    for (const child of frame.children) {
      const key = readData(child, PD_KEY);
      if (!key) unmanaged.push(child);
      else if (existing.has(key)) duplicatesOnCanvas.push(child);
      else existing.set(key, child);
    }

    const { keys, duplicates } = assignKeys(list);
    if (duplicates.length > 0) warn(`${path}: key bị trùng giữa các node cùng cấp: ${[...new Set(duplicates)].join(", ")}`);

    const ordered = [];
    const replaced = [];
    const specByNode = new Map();
    for (let i = 0; i < list.length; i++) {
      const childPath = `${path} > ${describeSpec(list[i], i)}`;
      if (!keys[i]) {
        warn(`${childPath}: node không hợp lệ (cần object)`);
        continue;
      }
      const current = existing.get(keys[i]) || null;
      try {
        const node = await reconcileNode(current, list[i], keys[i], childPath, stretchAxis);
        if (current && node !== current) replaced.push(current);
        ordered.push(node);
        specByNode.set(node, list[i]);
      } catch (e) {
        warn(`${childPath}: lỗi khi dựng — ${errorMessage(e)}`);
        if (current) ordered.push(current);
      }
    }

    const toRemove = replaced.concat(duplicatesOnCanvas);
    if (ctx.prune) {
      for (const node of existing.values()) {
        if (!ordered.includes(node) && !replaced.includes(node)) toRemove.push(node);
      }
    }
    for (const node of toRemove) {
      if (node.removed) continue;
      if (await hasLiveInstances(node)) {
        // Deleting it would break every instance: hand it over to the designer instead
        node.setPluginData(PD_KEY, "");
        node.setPluginData(PD_KIND, "");
        ctx.stats.kept++;
        warn(`${path}: giữ lại "${node.name}" vì component trong đó đang có instance — xoá tay khi không còn dùng`);
        continue;
      }
      node.remove();
      ctx.stats.removed++;
    }

    // Managed children first, in spec order; hand-made layers keep their relative order after them
    ordered.forEach((node, index) => {
      if (frame.children[index] !== node) frame.insertChild(index, node);
    });
    // "position": "ABSOLUTE" children float over the auto layout at x/y (a dim overlay over a screen)
    if (!ctx.absolute && "layoutMode" in frame && frame.layoutMode !== "NONE") {
      ordered.forEach(node => applyPositioning(node, specByNode.get(node), path));
    }

    if (unmanaged.length > 0) {
      ctx.stats.kept += unmanaged.length;
      const names = unmanaged.slice(0, 3).map(n => `"${n.name}"`).join(", ");
      warn(`${path}: giữ lại ${unmanaged.length} layer không do công cụ tạo (${names}${unmanaged.length > 3 ? ", …" : ""})`);
    }
  }

  return { ctx, reconcileChildren, reconcileNode };
}

async function buildInto(root, payload, isTree) {
  const tree = payload.layout || payload.tree;
  if (isTree && (!tree || typeof tree !== "object" || Array.isArray(tree))) throw new Error('"layout" phải là object');

  const builder = createBuilder({
    total: isTree ? countLeafInstances(tree) : payload.instances.filter(i => i && i.type !== "TEXT").length,
    prune: payload.mode !== "patch",
    absolute: !isTree
  });
  const fixed = { horizontal: "FIXED", vertical: "FIXED" };
  if (!isTree) {
    await builder.reconcileChildren(root, {}, payload.instances, "instances", fixed);
  } else if (String(tree.type || "").toUpperCase() === "SCREEN" || tree.isRootContainer) {
    await builder.reconcileChildren(root, tree, tree.children, "layout", fixed);
  } else {
    await builder.reconcileChildren(root, {}, [tree], "layout", fixed);
  }

  // PASS 2: top-down resolution of FILL constraints
  applyFills(builder.ctx.fillQueue);
  return builder.ctx;
}

// ----------------------------------------------------------------------------
// READ BACK: Figma frame → Declarative Layout JSON (v2.0, or v1.0 for absolute screens)
// ----------------------------------------------------------------------------
const REVERSE_COUNTER_ALIGN = { CENTER: "CENTER", MAX: "END", BASELINE: "BASELINE" };
const REVERSE_PRIMARY_ALIGN = { CENTER: "CENTER", MAX: "END", SPACE_BETWEEN: "SPACE_BETWEEN" };
const MAX_READ_NODES = 2000;

function round2(value) {
  return Math.round(value * 100) / 100;
}

function solidHex(paints) {
  if (!Array.isArray(paints)) return undefined;
  const paint = paints.find(p => p.type === "SOLID" && p.visible !== false);
  if (!paint) return undefined;
  const alpha = typeof paint.opacity === "number" && paint.opacity < 1
    ? Math.round(paint.opacity * 255).toString(16).padStart(2, "0").toUpperCase()
    : "";
  return rgbToHex(paint.color) + alpha;
}

function compact(object) {
  for (const key of Object.keys(object)) {
    if (object[key] === undefined) delete object[key];
  }
  return object;
}

// One visible drop shadow round-trips as `shadow`; any other combination of effects has no layout field
function readShadow(node) {
  const effects = Array.isArray(node.effects) ? node.effects.filter(e => e.visible !== false) : [];
  if (effects.length !== 1 || effects[0].type !== "DROP_SHADOW") return undefined;
  const effect = effects[0];
  return compact({ x: round2(effect.offset.x), y: round2(effect.offset.y), blur: round2(effect.radius), spread: effect.spread ? round2(effect.spread) : undefined, color: hexAlpha(effect.color) });
}

function readCornerRadius(node) {
  if (typeof node.cornerRadius === "number") return node.cornerRadius > 0 ? round2(node.cornerRadius) : undefined;
  const radii = ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"].map(k => round2(node[k] || 0));
  return radii.some(v => v > 0) ? radii : undefined;
}

function readPadding(frame) {
  const values = [frame.paddingTop, frame.paddingRight, frame.paddingBottom, frame.paddingLeft].map(round2);
  if (values.every(v => v === 0)) return undefined;
  return values.every(v => v === values[0]) ? values[0] : values;
}

// Only what differs from the engine's defaults: FILL, and FIXED sizes that are not the natural size
function readSizing(node, parent, natural) {
  const inAutoLayout = parent && "layoutMode" in parent && parent.layoutMode !== "NONE";
  const sizing = {};
  for (const [axis, prop, dim] of [["horizontal", "layoutSizingHorizontal", "width"], ["vertical", "layoutSizingVertical", "height"]]) {
    let mode;
    try {
      mode = node[prop];
    } catch (e) {
      mode = undefined;
    }
    if (mode === "FILL" && inAutoLayout) {
      sizing[axis] = "FILL";
    } else if (mode === "FIXED" && !(natural && Math.abs(natural[dim] - node[dim]) < 0.5)) {
      sizing[axis] = "FIXED";
      sizing[dim] = round2(node[dim]);
    }
  }
  return Object.keys(sizing).length > 0 ? sizing : undefined;
}

function readInstanceProps(instance, family) {
  let definitions = {};
  try {
    definitions = family.componentPropertyDefinitions || {};
  } catch (e) {
    definitions = {};
  }
  // Props the engine set are always written out (re-pushing must reproduce them, e.g. Icon Leading),
  // other props only when they differ from the component default
  const setByEngine = readJsonData(instance, PD_PROPS);
  const props = {};
  for (const [key, prop] of Object.entries(instance.componentProperties || {})) {
    if (prop.type === "INSTANCE_SWAP") continue;
    const definition = definitions[key];
    if (!(key in setByEngine) && definition && definition.defaultValue === prop.value) continue;
    props[cleanPropName(key)] = prop.value;
  }
  return props;
}

// options.shallow: containers without their children (used as the base of a partial update)
async function serializeNode(node, parent, budget, options) {
  const toggle = readJsonData(node, PD_TOGGLE);
  const hasToggle = typeof toggle.name === "string";
  // A toggled layer hidden by default is still part of its component
  if (node.visible === false && !hasToggle) {
    budget.hidden++;
    return null;
  }
  const spec = await serializeNodeInner(node, parent, budget, options);
  if (spec && hasToggle) spec.toggle = toggle.default === false ? { name: toggle.name, default: false } : toggle.name;
  if (spec && node.layoutPositioning === "ABSOLUTE") {
    spec.position = "ABSOLUTE";
    spec.x = round2(node.x);
    spec.y = round2(node.y);
  }
  return spec;
}

async function serializeNodeInner(node, parent, budget, options) {
  if (++budget.count > MAX_READ_NODES) {
    budget.truncated = true;
    return null;
  }
  const key = readData(node, PD_KEY) || undefined;
  const kind = readData(node, PD_KIND);

  if (kind === "placeholder") {
    // Exactly the spec it was built from, so pushing it back reuses the placeholder
    return compact(Object.assign({}, readJsonData(node, PD_SPEC), { key }));
  }

  if (node.type === "INSTANCE") {
    let main = null;
    try {
      main = await node.getMainComponentAsync();
    } catch (e) {
      main = null;
    }
    if (!main) {
      budget.skipped++;
      return null;
    }
    const family = componentFamily(main);
    const properties = readInstanceProps(node, family);
    return compact({
      componentName: family.name,
      key,
      nodeId: family.id,
      name: readData(node, PD_NAME) || undefined,
      properties: Object.keys(properties).length > 0 ? properties : undefined,
      tint: readData(node, PD_TINT) || undefined,
      texts: readInstanceTexts(node, main),
      sizing: readSizing(node, parent, { width: main.width, height: main.height })
    });
  }

  if (node.type === "TEXT") {
    const style = node.fontName && node.fontName !== figma.mixed ? node.fontName.style : undefined;
    let textStyle;
    if (typeof node.textStyleId === "string" && node.textStyleId) {
      try {
        const found = await figma.getStyleByIdAsync(node.textStyleId);
        if (found) textStyle = found.name;
      } catch (e) { /* style from a library that is not available */ }
    }
    return compact({
      type: "TEXT",
      key,
      text: node.characters,
      textStyle,
      fontSize: !textStyle && typeof node.fontSize === "number" ? round2(node.fontSize) : undefined,
      fontWeight: !textStyle && style && style !== "Regular" ? style : undefined,
      color: solidHex(node.fills),
      textAlign: node.textAlignHorizontal && node.textAlignHorizontal !== "LEFT" ? node.textAlignHorizontal : undefined,
      sizing: readSizing(node, parent)
    });
  }

  if ("children" in node && ["FRAME", "GROUP", "SECTION", "COMPONENT"].includes(node.type)) {
    const autoLayout = "layoutMode" in node && node.layoutMode !== "NONE";
    if (!autoLayout) budget.approximated++;
    const horizontal = autoLayout && node.layoutMode === "HORIZONTAL";
    const defaultName = horizontal ? "Row" : "Column";
    const spec = compact({
      type: horizontal ? "ROW" : "CONTAINER",
      key,
      name: node.name && node.name !== defaultName ? node.name : undefined,
      component: node.type === "COMPONENT" ? true : undefined,
      gap: autoLayout && round2(node.itemSpacing) !== 16 ? round2(node.itemSpacing) : undefined,
      padding: autoLayout ? readPadding(node) : undefined,
      alignItems: autoLayout ? REVERSE_COUNTER_ALIGN[node.counterAxisAlignItems] : undefined,
      justifyContent: autoLayout ? REVERSE_PRIMARY_ALIGN[node.primaryAxisAlignItems] : undefined,
      bg: solidHex(node.fills),
      cornerRadius: readCornerRadius(node),
      strokeColor: solidHex(node.strokes),
      shadow: readShadow(node),
      clipsContent: typeof node.clipsContent === "boolean" && node.clipsContent !== defaultClipsContent(node) ? node.clipsContent : undefined,
      sizing: readSizing(node, parent)
    });
    if (options && options.shallow) return spec;
    // Absolute layers are approximated as a vertical stack in reading order
    const children = autoLayout ? node.children.slice() : node.children.slice().sort((a, b) => a.y - b.y || a.x - b.x);
    spec.children = [];
    for (const child of children) {
      const childSpec = await serializeNode(child, node, budget);
      if (childSpec) spec.children.push(childSpec);
    }
    return spec;
  }

  budget.skipped++;
  return null;
}

async function serializeScreen(root) {
  const budget = { count: 0, hidden: 0, skipped: 0, approximated: 0, truncated: false };
  const key = screenKeyOf(root) || undefined;
  const screen = compact({
    name: root.name,
    key,
    // Unmanaged frames are addressed by id; pushing the layout back adopts the frame
    targetNodeId: key ? undefined : root.id,
    // Canvas position: only used when the screen is created, so new screens can be placed next to it
    x: round2(root.x),
    y: round2(root.y),
    width: round2(root.width),
    height: "layoutMode" in root && root.layoutMode !== "NONE" && root.layoutSizingVertical === "HUG" ? "HUG" : round2(root.height),
    bg: solidHex(root.fills)
  });

  let layout;
  if (root.type === "SECTION") {
    screen.type = "SECTION";
    screen.height = round2(root.height);
    const saved = readJsonData(root, PD_SECTION_LAYOUT);
    const tree = compact({
      type: "SCREEN",
      direction: saved.direction === "HORIZONTAL" ? "HORIZONTAL" : "VERTICAL",
      padding: saved.padding,
      gap: saved.gap
    });
    tree.children = [];
    for (const child of root.children) {
      const spec = await serializeNode(child, root, budget);
      if (spec) tree.children.push(spec);
    }
    layout = { version: "2.0", engine: "bottom-up-autolayout", screen, layout: tree };
  } else if (!("layoutMode" in root) || root.layoutMode === "NONE") {
    screen.layoutMode = "NONE";
    const instances = [];
    for (const child of root.children) {
      let spec = await serializeNode(child, root, budget);
      if (!spec) continue;
      if (spec.componentName === undefined && spec.type !== "TEXT") {
        // v1.0 only knows components and text: nested frames become placeholders
        spec = compact({ componentName: child.name, key: spec.key, isFallback: true });
      }
      delete spec.sizing;
      spec.x = round2(child.x);
      spec.y = round2(child.y);
      if (spec.componentName !== undefined) {
        spec.width = round2(child.width);
        spec.height = round2(child.height);
      }
      instances.push(spec);
    }
    layout = { version: "1.0", engine: "ascii-figma-assembler", screen, instances };
  } else {
    screen.layoutMode = root.layoutMode;
    const tree = compact({
      type: "SCREEN",
      direction: root.layoutMode,
      padding: readPadding(root),
      gap: round2(root.itemSpacing) || undefined,
      alignItems: REVERSE_COUNTER_ALIGN[root.counterAxisAlignItems],
      justifyContent: REVERSE_PRIMARY_ALIGN[root.primaryAxisAlignItems]
    });
    tree.children = [];
    for (const child of root.children) {
      const spec = await serializeNode(child, root, budget);
      if (spec) tree.children.push(spec);
    }
    layout = { version: "2.0", engine: "bottom-up-autolayout", screen, layout: tree };
  }

  if (budget.truncated) warn(`Màn hình quá lớn: chỉ đọc ${MAX_READ_NODES} node đầu tiên`);
  if (budget.approximated > 0) warn(`${budget.approximated} frame không dùng auto-layout được xấp xỉ thành cột dọc`);
  if (budget.skipped > 0) warn(`Bỏ qua ${budget.skipped} layer không biểu diễn được (vector, hình, ảnh...)`);
  if (budget.hidden > 0) warn(`Bỏ qua ${budget.hidden} layer đang ẩn`);
  return layout;
}

// ----------------------------------------------------------------------------
// ASSEMBLER MODULE: Build Screen with AutoLayout or Absolute Coordinates
// ----------------------------------------------------------------------------
function topLevelFrames(page) {
  const frames = [];
  for (const node of page.children) {
    if (node.type === "FRAME") frames.push(node);
    else if (node.type === "SECTION") {
      if (screenKeyOf(node)) frames.push(node); // a section screen (e.g. a board of components)
      for (const child of node.children) if (child.type === "FRAME") frames.push(child);
    }
  }
  return frames;
}

// In-place update target, most explicit signal first:
// screen.key → targetNodeId → target: "selection" → unique name among managed screens
async function findTargetFrame(screen) {
  const key = typeof screen.key === "string" ? screen.key.trim() : "";
  if (key) {
    const byKey = await findScreenByKey(key);
    if (byKey) return { root: byKey, via: "key" };
  }

  const nodeId = screen.targetNodeId || screen.id;
  if (nodeId) {
    const found = await getNodeByIdSafe(nodeId);
    if (found && found.type === "FRAME") return { root: found, via: "targetNodeId" };
    warn(`targetNodeId "${nodeId}" không tồn tại hoặc không phải FRAME → ${key || !screen.name ? "tạo frame mới" : "thử khớp theo tên"}`);
  }

  if (screen.target === "selection") {
    const selection = figma.currentPage.selection;
    if (selection.length === 1 && selection[0].type === "FRAME") return { root: selection[0], via: "selection" };
    warn('screen.target = "selection" nhưng không có đúng 1 frame đang được chọn → tạo frame mới');
  }

  // Name matching only considers screens this engine created: hand-made frames are never taken by name
  if (!key && screen.name) {
    const wanted = String(screen.name).trim().toLowerCase();
    const sameName = topLevelFrames(figma.currentPage).filter(n => n.name.trim().toLowerCase() === wanted);
    const managed = sameName.filter(n => screenKeyOf(n));
    if (managed.length === 1) return { root: managed[0], via: "name" };
    if (managed.length > 1) {
      warn(`Có ${managed.length} màn hình tên "${screen.name}" → tạo frame mới. Dùng screen.key để cập nhật đúng màn hình.`);
    } else if (sameName.length > 0) {
      warn(`Frame "${screen.name}" đã có nhưng không do công cụ tạo → giữ nguyên và tạo frame mới (dùng targetNodeId nếu muốn thay nó).`);
    }
  }
  return { root: null, via: "new" };
}

// ----------------------------------------------------------------------------
// Section screens ("screen": { "type": "SECTION" }): a Figma Section instead of an auto-layout
// frame — the usual home of a board of main components. No auto layout inside: new children are
// stacked with the layout's padding/gap, existing ones stay where the designer put them.
// ----------------------------------------------------------------------------
function wantsSectionRoot(payload) {
  const screen = payload.screen || {};
  return Boolean(payload.layout || payload.tree) && String(screen.type || "").toUpperCase() === "SECTION";
}

function resizeRoot(node, width, height) {
  if (node.type === "SECTION") node.resizeWithoutConstraints(width, height);
  else node.resize(width, height);
}

// FRAME ⇄ SECTION keeping every child (same nodes: main components keep their instances)
function convertRoot(old, toSection) {
  const next = toSection ? figma.createSection() : figma.createFrame();
  const parent = old.parent;
  if (parent && typeof parent.insertChild === "function") parent.insertChild(parent.children.indexOf(old), next);
  next.name = old.name;
  next.x = old.x;
  next.y = old.y;
  if (!toSection) next.fills = [];
  resizeRoot(next, old.width, old.height);
  for (const child of old.children.slice()) {
    const x = child.x;
    const y = child.y;
    next.appendChild(child);
    if (toSection) {
      child.x = x;
      child.y = y;
    }
  }
  for (const key of [PD_SCREEN, PD_KIND]) {
    const value = readData(old, key);
    if (value) next.setPluginData(key, value);
  }
  old.remove();
  return next;
}

function configureRootSection(section, payload, width) {
  const tree = payload.layout || payload.tree || {};
  section.setPluginData(PD_SECTION_LAYOUT, JSON.stringify({
    padding: tree.padding !== undefined ? tree.padding : 24,
    gap: typeof tree.gap === "number" ? tree.gap : 24,
    direction: tree.direction === "HORIZONTAL" ? "HORIZONTAL" : "VERTICAL"
  }));
  if (section.width < width) resizeRoot(section, width, Math.max(section.height, 100));
}

// restack: every managed child is placed again in spec order and the section fits its content
function layoutSection(section, created, restack) {
  const saved = readJsonData(section, PD_SECTION_LAYOUT);
  const padding = normalizePadding(saved.padding !== undefined ? saved.padding : 24);
  const gap = typeof saved.gap === "number" ? saved.gap : 24;
  const horizontal = saved.direction === "HORIZONTAL";
  let cursor = horizontal ? padding[3] : padding[0];
  const placed = [];
  const overlaps = node => placed.some(other =>
    node.x < other.x + other.width && other.x < node.x + node.width && node.y < other.y + other.height && other.y < node.y + node.height);
  for (const child of section.children) {
    if (!readData(child, PD_KEY)) continue; // hand-made layers stay where they are
    // New children are stacked; existing ones keep the designer's position unless they sit on another one
    if (restack || created.has(child) || overlaps(child)) {
      child.x = horizontal ? cursor : padding[3];
      child.y = horizontal ? padding[0] : cursor;
    }
    placed.push(child);
    cursor = Math.max(cursor, (horizontal ? child.x + child.width : child.y + child.height) + gap);
  }
  // Grow around the content; never shrink what the designer enlarged
  let right = 0;
  let bottom = 0;
  for (const child of section.children) {
    right = Math.max(right, child.x + child.width);
    bottom = Math.max(bottom, child.y + child.height);
  }
  if (restack) resizeRoot(section, right + padding[1], bottom + padding[2]);
  else resizeRoot(section, Math.max(section.width, right + padding[1]), Math.max(section.height, bottom + padding[2]));
}

function configureRootFrame(frame, payload, isTree, width, height) {
  const screen = payload.screen || {};
  if (!isTree) {
    frame.layoutMode = "NONE"; // ABSOLUTE COORDINATES
    frame.resize(width, height);
    return;
  }

  const tree = payload.layout || payload.tree || {};
  const isScreenTree = String(tree.type || "").toUpperCase() === "SCREEN" || tree.isRootContainer;
  const horizontal = screen.layoutMode === "HORIZONTAL" || tree.direction === "HORIZONTAL";
  applyAutoLayout(frame, {
    padding: isScreenTree && tree.padding !== undefined ? tree.padding : screen.padding,
    gap: isScreenTree && typeof tree.gap === "number" ? tree.gap : (typeof screen.gap === "number" ? screen.gap : 0),
    alignItems: isScreenTree ? tree.alignItems : undefined,
    justifyContent: isScreenTree ? tree.justifyContent : undefined
  }, horizontal ? "HORIZONTAL" : "VERTICAL", 0);

  // The screen is the fixed anchor every FILL resolves against
  frame.resize(width, height);
  frame.primaryAxisSizingMode = "FIXED";
  frame.counterAxisSizingMode = "FIXED";
  if (frame.parent && frame.parent.type !== "PAGE" && "layoutMode" in frame.parent && frame.parent.layoutMode !== "NONE") {
    trySizing(frame, "FIXED", "FIXED");
  }
  // "height": "HUG" — a scrolling mobile screen as tall as its content (set again after the build)
  if (hugsHeight(screen)) {
    if (horizontal) frame.counterAxisSizingMode = "AUTO";
    else frame.primaryAxisSizingMode = "AUTO";
  }
}

function hugsHeight(screen) {
  return typeof (screen && screen.height) === "string" && screen.height.toUpperCase() === "HUG";
}

function placeNewFrame(frame, screen, width, height) {
  if (typeof screen.x === "number" && typeof screen.y === "number") {
    frame.x = screen.x;
    frame.y = screen.y;
  } else {
    const center = figma.viewport.center;
    frame.x = Math.round(center.x - width / 2);
    frame.y = Math.round(center.y - height / 2);
  }
}

async function focusNode(node) {
  const page = pageOf(node);
  if (page && page !== figma.currentPage) {
    try {
      await figma.setCurrentPageAsync(page);
    } catch (e) {
      warn(`Không chuyển được sang trang "${page.name}": ${errorMessage(e)}`);
      return;
    }
  }
  figma.currentPage.selection = [node];
  figma.viewport.scrollAndZoomIntoView([node]);
}

async function resolveScreenTarget(payload) {
  if (payload.key) {
    const byKey = await findScreenByKey(String(payload.key));
    if (!byKey) throw new Error(`Không có màn hình với key "${payload.key}"`);
    return byKey;
  }
  const target = await resolveTargetNode(payload.targetNodeId || (payload.screen && payload.screen.targetNodeId));
  if (!target) throw new Error("Cần key, targetNodeId hoặc chọn một frame trên canvas");
  return target;
}

// ----------------------------------------------------------------------------
// PARTIAL UPDATE: change a few nodes by key without re-sending the screen
// ----------------------------------------------------------------------------
function keyedChildren(node) {
  return "children" in node && node.type !== "INSTANCE" ? node.children.filter(child => readData(child, PD_KEY)) : [];
}

// "key" (unique on the screen), a full key path, or its end ("list/a" matches "f.0/list/a")
function findNodeByKeyPath(root, target) {
  const matches = [];
  const exact = [];
  const isPath = target.includes("/");
  const walk = (node, parentPath) => {
    for (const child of keyedChildren(node)) {
      const key = readData(child, PD_KEY);
      const nodePath = parentPath ? `${parentPath}/${key}` : key;
      if (nodePath === target) exact.push({ node: child, path: nodePath });
      else if (isPath ? nodePath.endsWith(`/${target}`) : key === target) matches.push({ node: child, path: nodePath });
      walk(child, nodePath);
    }
  };
  walk(root, "");
  if (exact.length === 1) return { node: exact[0].node };
  if (matches.length === 1) return { node: matches[0].node };
  if (matches.length === 0) return { error: `Không có node với key "${target}" trên màn hình (xem key: pull --keys)` };
  return { error: `key "${target}" có ở ${matches.length} chỗ (${matches.slice(0, 3).map(m => m.path).join(", ")}) — dùng đường dẫn đầy đủ` };
}

function isAbsoluteSpec(spec) {
  return Boolean(spec) && String(spec.position || "").toUpperCase() === "ABSOLUTE";
}

function applyPositioning(node, spec, path) {
  if (!spec || !("layoutPositioning" in node)) return;
  if (isAbsoluteSpec(spec)) {
    trySet(node, "layoutPositioning", "ABSOLUTE");
    node.x = typeof spec.x === "number" ? spec.x : 0;
    node.y = typeof spec.y === "number" ? spec.y : 0;
  } else if (node.layoutPositioning === "ABSOLUTE") {
    trySet(node, "layoutPositioning", "AUTO");
  }
}

// Nearest main component above a node (below the screen frame), or null
function componentAncestor(node, screen) {
  for (let current = node.parent; current && current !== screen && current.type !== "PAGE"; current = current.parent) {
    if (current.type === "COMPONENT") return current;
  }
  return null;
}

// Patch onto the node's current state: null removes a field, properties merge by name (case-insensitive)
function mergeSpec(base, patch) {
  const result = JSON.parse(JSON.stringify(base));
  for (const field of Object.keys(patch)) {
    const value = patch[field];
    if (field === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
      const props = result.properties || {};
      for (const name of Object.keys(value)) {
        const wanted = cleanPropName(name).toLowerCase();
        for (const existing of Object.keys(props)) {
          if (cleanPropName(existing).toLowerCase() === wanted) delete props[existing];
        }
        if (value[name] !== null) props[name] = value[name];
      }
      result.properties = props;
    } else if (field === "texts" && value && typeof value === "object" && !Array.isArray(value)) {
      const texts = Object.assign({}, result.texts, value);
      for (const path of Object.keys(value)) if (value[path] === null) delete texts[path];
      result.texts = texts;
    } else if (value === null) {
      delete result[field];
    } else if (value && typeof value === "object" && !Array.isArray(value) && result[field] && typeof result[field] === "object") {
      result[field] = Object.assign({}, result[field], value);
    } else {
      result[field] = value;
    }
  }
  return result;
}

async function handleUpdateNodes(payload, requestId) {
  if (!payload.key) throw new Error('update-nodes cần "key" của màn hình');
  if (!Array.isArray(payload.set) || payload.set.length === 0) throw new Error('update-nodes cần mảng "set"');
  const screen = await findScreenByKey(String(payload.key));
  if (!screen) throw new Error(`Không có màn hình với key "${payload.key}"`);

  await preloadBaseFonts();
  // v1 screens are absolute; a section screen keeps its children where they are (no x/y from the spec)
  const absolute = screen.type !== "SECTION" && (!("layoutMode" in screen) || screen.layoutMode === "NONE");
  const builder = createBuilder({ total: payload.set.length, absolute });
  const touched = [];
  const notFound = [];

  for (const entry of payload.set) {
    if (!entry || typeof entry !== "object" || typeof entry.key !== "string") {
      warn('update-nodes: mỗi phần tử của "set" cần "key"');
      continue;
    }
    const found = findNodeByKeyPath(screen, entry.key);
    if (found.error) {
      notFound.push(entry.key);
      warn(found.error);
      continue;
    }
    const node = found.node;
    const parent = node.parent;
    const base = (await serializeNode(node, parent, { count: 0, hidden: 0, skipped: 0, approximated: 0 }, { shallow: true })) || {};
    if (absolute && parent === screen) {
      base.x = node.x;
      base.y = node.y;
    }
    const patch = Object.assign({}, entry);
    delete patch.key;
    const spec = mergeSpec(base, patch);
    const index = parent.children.indexOf(node);
    const owner = componentAncestor(node, screen);
    builder.ctx.componentDepth = owner ? 1 : 0;
    try {
      const updated = await builder.reconcileNode(node, spec, readData(node, PD_KEY), `update > ${entry.key}`, null, { keepChildren: true });
      if (updated !== node) {
        parent.insertChild(index, updated);
        if (await hasLiveInstances(node)) {
          node.setPluginData(PD_KEY, "");
          node.setPluginData(PD_KIND, "");
          warn(`update > ${entry.key}: giữ lại "${node.name}" vì component trong đó đang có instance`);
        } else {
          node.remove();
          builder.ctx.stats.removed++;
        }
      }
      if (owner) syncToggles(owner, `update > ${entry.key}`);
      touched.push(updated);
    } catch (e) {
      warn(`update > ${entry.key}: ${errorMessage(e)}`);
    } finally {
      builder.ctx.componentDepth = 0;
    }
  }

  applyFills(builder.ctx.fillQueue);
  if (touched.length === 0) throw new Error(`Không cập nhật được node nào${notFound.length ? ` (không tìm thấy: ${notFound.join(", ")})` : ""}`);
  if (payload.linkColors !== false) {
    try {
      await loadColorLibrary();
      for (const node of touched) await linkColors(node);
    } catch (e) {
      warn(`Liên kết màu thất bại: ${errorMessage(e)}`);
    }
  }
  if (payload.linkTextStyles !== false) {
    try {
      textStyleLibrary = null;
      for (const node of touched) reportUnmatchedTextStyles(await linkTextStyles(node));
    } catch (e) {
      warn(`Liên kết text style thất bại: ${errorMessage(e)}`);
    }
  }

  postActionResult(requestId, "update-nodes", {
    screenName: screen.name,
    screenId: screen.id,
    screenKey: String(payload.key),
    changes: builder.ctx.stats,
    successCount: builder.ctx.counts.success,
    fallbackCount: builder.ctx.counts.fallback,
    notFound: notFound.length ? notFound : undefined
  });
}

function postActionResult(requestId, action, data) {
  figma.ui.postMessage(Object.assign({ type: "assemble-complete", success: true, requestId, action, warnings: assemblyWarnings.slice() }, data));
}

// PNG of a screen so the agent can see what was rendered. The image travels UI → bridge as base64,
// so large screens are exported at a lower scale instead of exceeding the bridge's body limit.
const MAX_SNAPSHOT_BASE64 = 12 * 1024 * 1024;

async function exportSnapshot(node, requestedScale) {
  let scale = isPositiveNumber(requestedScale) ? Math.min(requestedScale, 4) : 1;
  for (let attempt = 0; attempt < 4; attempt++) {
    const bytes = await node.exportAsync({ format: "PNG", constraint: { type: "SCALE", value: scale } });
    const image = figma.base64Encode(bytes);
    if (image.length <= MAX_SNAPSHOT_BASE64) {
      if (attempt > 0) warn(`Ảnh quá lớn — đã giảm scale xuống ${scale}`);
      return { image, format: "PNG", scale, width: Math.round(node.width * scale), height: Math.round(node.height * scale) };
    }
    scale = scale / 2;
  }
  throw new Error("Ảnh chụp màn hình quá lớn kể cả khi giảm scale");
}


// ----------------------------------------------------------------------------
// PROTOTYPE LINKS: tap targets → other screens, text hyperlinks, flow starting points
// ----------------------------------------------------------------------------
const PD_LINK = "a2f:link"; // set on every node whose reactions this tool wrote (cleared on the next run)

function isShownWithin(node, root) {
  for (let current = node; current && current !== root; current = current.parent) {
    if (current.visible === false) return false;
  }
  return true;
}

// "Layer/Sub" by layer name, or "text=Đăng" → the button (nearest instance) holding that text; only visible layers
function findLayerBySpec(root, spec) {
  let current = root;
  const parts = String(spec).startsWith("text=") ? [String(spec)] : String(spec).split("/"); // texts may contain "/"
  for (const part of parts) {
    let found = null;
    if (part.startsWith("text=")) {
      const wanted = part.slice(5).trim();
      const text = current.findAll(n => n.type === "TEXT" && n.characters.trim() === wanted && isShownWithin(n, current))[0];
      if (text) {
        found = text;
        for (let p = text.parent; p && p !== current; p = p.parent) {
          if (p.type === "INSTANCE") { found = p; break; }
        }
      }
    } else {
      found = current.findAll(n => n.name === part && isShownWithin(n, current))[0] || null;
    }
    if (!found) return null;
    current = found;
  }
  return current;
}

// What a static wire says: the gesture, since the line already starts at the element that is touched
function triggerLabel(trigger) {
  const kind = String(trigger || "tap").toLowerCase();
  if (kind.startsWith("delay")) return `After ${Number(kind.split(":")[1]) || 1}s`;
  if (kind === "drag") return "Drag";
  return "Tap";
}

function reactionFor(link, destination) {
  const kind = String(link.trigger || "tap");
  let trigger = { type: "ON_CLICK" };
  if (kind.startsWith("delay")) trigger = { type: "AFTER_TIMEOUT", timeout: Number(kind.split(":")[1]) || 1 };
  else if (kind === "drag") trigger = { type: "ON_DRAG" };
  const action = link.action === "back"
    ? { type: "BACK" }
    : {
      type: "NODE",
      destinationId: destination.id,
      navigation: "NAVIGATE",
      transition: link.transition === "slide-up" ? { type: "MOVE_IN", direction: "BOTTOM", matchLayers: false, easing: { type: "EASE_OUT" }, duration: 0.3 } : null,
      preserveScrollPosition: false
    };
  return { trigger, actions: [action] };
}

async function writeReactions(node, reactions) {
  if (typeof node.setReactionsAsync === "function") await node.setReactionsAsync(reactions);
  else node.reactions = reactions;
}

// A screen is addressed by its key, or by the node id ("160:15229") of a top-level frame nobody pushed with a2f
async function resolveScreenRef(ref) {
  if (/^\d+:\d+$/.test(ref)) {
    const node = await getNodeByIdSafe(ref);
    return node && !node.removed && (node.type === "FRAME" || node.type === "SECTION") ? node : null;
  }
  return findScreenByKey(ref);
}

function isInside(node, root) {
  for (let current = node; current; current = current.parent) if (current === root) return true;
  return false;
}

async function handleSetLinks(payload, requestId) {
  assemblyWarnings = [];
  const links = Array.isArray(payload.links) ? payload.links : [];
  const frames = new Map();
  const frameOf = async key => {
    if (!frames.has(key)) frames.set(key, await resolveScreenRef(String(key)));
    return frames.get(key);
  };

  // Reset what an earlier run wrote (hand-made reactions on other nodes stay)
  let cleared = 0;
  if (payload.reset !== false) {
    for (const key of Object.keys(readScreenIndex())) {
      const frame = await frameOf(key);
      if (!frame) continue;
      for (const node of frame.findAll(n => n.getPluginData(PD_LINK) === "1")) {
        await writeReactions(node, []);
        node.setPluginData(PD_LINK, "");
        cleared++;
      }
    }
  }

  const bySource = new Map();
  let missing = 0;
  for (const link of links) {
    const from = await frameOf(link.screen);
    const to = link.action === "back" || link.action === "none" ? from : await frameOf(link.to);
    if (!from || !to) {
      warn(`link ${link.screen} → ${link.to}: không có màn hình "${!from ? link.screen : link.to}"`);
      missing++;
      continue;
    }
    let source = from;
    if (link.nodeId) { // exact layer of a hand-made screen (a node id, also inside instances: "I160:11196;3325:4208")
      const node = await getNodeByIdSafe(String(link.nodeId));
      if (!node || node.removed || !isInside(node, from)) { warn(`link ${link.screen} nodeId "${link.nodeId}": không có node này trong màn hình`); missing++; continue; }
      source = node;
    } else if (link.node) {
      const found = findNodeByKeyPath(from, String(link.node));
      if (found.error) { warn(`link ${link.screen}/${link.node}: ${found.error}`); missing++; continue; }
      source = found.node;
    }
    if (link.layer) {
      const layer = findLayerBySpec(source, link.layer);
      if (!layer) { warn(`link ${link.screen}/${link.node || ""} layer "${link.layer}": không thấy layer đang hiện`); missing++; continue; }
      source = layer;
    }
    if (!bySource.has(source.id)) bySource.set(source.id, { node: source, reactions: [] });
    if (link.action !== "none") bySource.get(source.id).reactions.push(reactionFor(link, to)); // "none": the layer ends up without interaction
  }
  let linked = 0;
  for (const { node, reactions } of bySource.values()) {
    try {
      await writeReactions(node, reactions);
      node.setPluginData(PD_LINK, "1");
      linked += reactions.length;
    } catch (e) {
      warn(`Không gắn được tương tác lên "${node.name}": ${errorMessage(e)}`);
    }
  }

  // Text hyperlinks (index tables): whole text → a screen
  let hyperlinks = 0;
  for (const entry of Array.isArray(payload.hyperlinks) ? payload.hyperlinks : []) {
    const from = await frameOf(entry.screen);
    const to = await frameOf(entry.to);
    if (!from || !to) { warn(`hyperlink ${entry.screen} → ${entry.to}: thiếu màn hình`); continue; }
    const found = findNodeByKeyPath(from, String(entry.node));
    if (found.error || found.node.type !== "TEXT") { warn(`hyperlink ${entry.screen}/${entry.node}: không phải text hoặc không tìm thấy`); continue; }
    try {
      const text = found.node;
      if (text.fontName !== figma.mixed) await figma.loadFontAsync(text.fontName);
      text.setRangeHyperlink(0, text.characters.length, { type: "NODE", value: to.id });
      hyperlinks++;
    } catch (e) {
      warn(`Không gắn được hyperlink lên "${entry.node}": ${errorMessage(e)}`);
    }
  }

  // Flow starting points (per page)
  let starts = 0;
  const perPage = new Map();
  for (const entry of Array.isArray(payload.starts) ? payload.starts : []) {
    const frame = await frameOf(entry.screen);
    if (!frame) { warn(`start ${entry.screen}: không có màn hình`); continue; }
    const page = pageOf(frame);
    if (!perPage.has(page)) perPage.set(page, []);
    perPage.get(page).push({ nodeId: frame.id, name: String(entry.name || frame.name) });
  }
  for (const [page, list] of perPage) {
    try {
      page.flowStartingPoints = list;
      starts += list.length;
    } catch (e) {
      warn(`Không đặt được điểm bắt đầu flow: ${errorMessage(e)}`);
    }
  }

  postActionResult(requestId, "set-links", { links: linked, hyperlinks, starts, cleared, missing });
}


// Read-only description of any node (type, geometry, connector / text details): what an existing design piece is made of
function describeAnyNode(node, depth) {
  const info = { id: node.id, name: node.name, type: node.type, parentId: node.parent && node.parent.id };
  for (const f of ["x", "y", "width", "height", "visible", "rotation", "opacity"]) if (f in node) info[f] = node[f];
  if (node.type === "CONNECTOR") {
    for (const f of ["connectorLineType", "connectorStartStrokeCap", "connectorEndStrokeCap", "strokeWeight", "strokeAlign", "dashPattern", "cornerRadius"]) {
      try { info[f] = node[f]; } catch (e) { /* not on this node */ }
    }
    try { info.strokes = JSON.parse(JSON.stringify(node.strokes)); } catch (e) { /* none */ }
    try { info.connectorStart = JSON.parse(JSON.stringify(node.connectorStart)); } catch (e) { /* none */ }
    try { info.connectorEnd = JSON.parse(JSON.stringify(node.connectorEnd)); } catch (e) { /* none */ }
    try { info.text = { characters: node.text.characters, fontName: node.text.fontName, fontSize: node.text.fontSize, fills: JSON.parse(JSON.stringify(node.text.fills)) }; } catch (e) { /* none */ }
  }
  if (node.type === "TEXT") info.characters = node.characters;
  if (node.type === "INSTANCE") { try { info.main = node.mainComponent && node.mainComponent.name; } catch (e) { /* none */ } }
  try { if (Array.isArray(node.reactions) && node.reactions.length) info.reactions = JSON.parse(JSON.stringify(node.reactions)); } catch (e) { /* no prototype interactions on this node */ }
  if (node.type === "PAGE") { try { info.flowStartingPoints = node.flowStartingPoints; } catch (e) { /* none */ } }
  if (depth > 0 && "children" in node) info.children = node.children.map(c => describeAnyNode(c, depth - 1));
  else if ("children" in node) info.childCount = node.children.length;
  return info;
}

// `inspect --detail`: how a node looks, to learn a design language from finished screens —
// fills / strokes (hex + Style / Variable name), radius, auto layout, effects, text style, instance props
async function styleNameOf(id, cache) {
  if (typeof id !== "string" || !id) return null;
  if (!cache.has(id)) {
    let name = null;
    try { const style = await figma.getStyleByIdAsync(id); name = style ? style.name : null; } catch (e) { /* style of an unavailable library */ }
    cache.set(id, name);
  }
  return cache.get(id);
}

async function lookOfPaints(paints, styleId, cache) {
  if (!Array.isArray(paints)) return undefined;
  const style = await styleNameOf(styleId, cache);
  const list = paints.filter(p => p.visible !== false).map(p => {
    if (p.type !== "SOLID") return { type: p.type };
    const entry = { hex: hexAlpha(p.color, p.opacity) };
    if (p.boundVariables && p.boundVariables.color) entry.variable = p.boundVariables.color.id;
    return entry;
  });
  if (!list.length) return undefined;
  return style ? { paints: list, style } : list.length === 1 ? list[0] : list;
}

async function describeLook(node, depth, cache) {
  const info = { id: node.id, name: node.name, type: node.type };
  if ("width" in node) info.size = `${round2(node.width)}×${round2(node.height)}`;
  if (node.parent && node.parent.type !== "PAGE" && "x" in node) info.at = `${round2(node.x)},${round2(node.y)}`;
  if (node.visible === false) info.hidden = true;
  if (typeof node.opacity === "number" && node.opacity < 1) info.opacity = round2(node.opacity);
  const fills = await lookOfPaints(node.fills, node.fillStyleId, cache);
  if (fills) info[node.type === "TEXT" ? "color" : "fill"] = fills;
  const strokes = await lookOfPaints(node.strokes, node.strokeStyleId, cache);
  if (strokes) {
    info.stroke = strokes;
    if (typeof node.strokeWeight === "number") info.strokeWeight = node.strokeWeight;
    if (node.strokeAlign && node.strokeAlign !== "INSIDE") info.strokeAlign = node.strokeAlign;
    if (Array.isArray(node.dashPattern) && node.dashPattern.length) info.dash = node.dashPattern;
  }
  if ("cornerRadius" in node && !["TEXT", "VECTOR"].includes(node.type)) {
    const radius = typeof node.cornerRadius === "number" ? node.cornerRadius : [node.topLeftRadius, node.topRightRadius, node.bottomRightRadius, node.bottomLeftRadius];
    if (Array.isArray(radius) ? radius.some(Boolean) : radius) info.radius = radius;
  }
  if (node.layoutMode && node.layoutMode !== "NONE") {
    info.layout = { mode: node.layoutMode, gap: node.itemSpacing, pad: [node.paddingTop, node.paddingRight, node.paddingBottom, node.paddingLeft], main: node.primaryAxisAlignItems, cross: node.counterAxisAlignItems };
    if (node.layoutWrap === "WRAP") info.layout.wrap = true;
  }
  if (node.layoutSizingHorizontal || node.layoutSizingVertical) info.sizing = `${node.layoutSizingHorizontal || "-"}/${node.layoutSizingVertical || "-"}`;
  if (node.clipsContent === true && "children" in node) info.clip = true;
  if (Array.isArray(node.effects) && node.effects.some(e => e.visible !== false)) {
    info.effects = node.effects.filter(e => e.visible !== false).map(e => (e.color ? `${e.type} ${e.offset ? `${e.offset.x},${e.offset.y}` : ""} blur ${e.radius} spread ${e.spread || 0} ${hexAlpha(e.color)}` : `${e.type} ${e.radius}`));
    const style = await styleNameOf(node.effectStyleId, cache);
    if (style) info.effectStyle = style;
  }
  if (node.type === "TEXT") {
    info.text = node.characters;
    if (typeof node.fontSize === "number" && node.fontName && typeof node.fontName === "object") info.font = `${node.fontName.family} ${node.fontName.style} ${node.fontSize}/${unitText(node.lineHeight)}`;
    const style = await styleNameOf(node.textStyleId, cache);
    if (style) info.textStyle = style;
    if (node.textAlignHorizontal && node.textAlignHorizontal !== "LEFT") info.align = node.textAlignHorizontal;
  }
  if (node.type === "INSTANCE") {
    try {
      const main = node.mainComponent;
      if (main) info.main = main.parent && main.parent.type === "COMPONENT_SET" ? `${main.parent.name} · ${main.name}` : main.name;
      const props = {};
      for (const [name, prop] of Object.entries(node.componentProperties || {})) props[name.split("#")[0]] = prop.value;
      if (Object.keys(props).length) info.props = props;
    } catch (e) { /* main component not available */ }
  }
  if (depth > 0 && "children" in node) {
    info.children = [];
    for (const child of node.children) info.children.push(await describeLook(child, depth - 1, cache));
  } else if ("children" in node && node.children.length) info.childCount = node.children.length;
  return info;
}

// ----------------------------------------------------------------------------
// STATIC CONNECTORS: copies of a designer-made connector (style, arrow, label font) between the same nodes as the prototype links
// ----------------------------------------------------------------------------
const PD_CONNECTOR = "a2f:connector";

function boxOf(node) {
  return node.absoluteBoundingBox || { x: node.x, y: node.y, width: node.width, height: node.height };
}

// ---- Routing: a line never crosses a screen. Vertical runs stay in the gutters between columns (all rows share the same
// columns), horizontal runs stay in the gaps above / below a row. Waypoints are tiny invisible rectangles; every stretch
// between two stops is one elbow connector (only the last has the arrow head, the middle one carries the label).
const ROUTE_GUTTER = 90;   // half of the gap between two screens
const ROUTE_ABOVE = 35;    // first lane above a row
const ROUTE_LANE = 14;

function createRouter() {
  const lanes = new Map();
  const gutters = new Map();
  return {
    // Lowest free lane on a horizontal channel for the span [a, b]
    lane(key, a, b) {
      const list = lanes.get(key) || [];
      lanes.set(key, list);
      const lo = Math.min(a, b) - 12, hi = Math.max(a, b) + 12;
      let n = 0;
      while (list.some(seg => seg.n === n && seg.lo < hi && lo < seg.hi)) n++;
      list.push({ n, lo, hi });
      return Math.min(n, 4);
    },
    // Successive uses of the same gutter get 0, -14, +14, -28 … so vertical runs do not overlap
    gutter(x) {
      const key = Math.round(x);
      const n = gutters.get(key) || 0;
      gutters.set(key, n + 1);
      const step = Math.ceil(n / 2) * ROUTE_LANE;
      return n === 0 ? 0 : (n % 2 ? -step : step);
    }
  };
}

function rowBottomOf(frame) {
  const page = pageOf(frame);
  const y = boxOf(frame).y;
  let bottom = 0;
  for (const other of (frame.parent && frame.parent.type === "SECTION" ? frame.parent : page).children) { // the frames of its own Section, or of the page
    if (other.type !== "FRAME") continue;
    const box = boxOf(other);
    if (Math.abs(box.y - y) < 2) bottom = Math.max(bottom, box.y + box.height);
  }
  return bottom;
}

// stops: [{ node, out }, { x, y, in, out }, …, { node, in }]
function planRoute(source, from, to, router) {
  const f = boxOf(from), t = boxOf(to);
  const sameRow = Math.abs(f.y - t.y) < 2;
  const gap = t.x - (f.x + f.width);
  if (sameRow && t.x > f.x && gap < 300) return [{ node: source, out: "RIGHT" }, { node: to, in: "LEFT" }]; // next screen: straight

  if (sameRow && t.x < f.x && f.x - (t.x + t.width) < 300) return [{ node: source, out: "LEFT" }, { node: to, in: "RIGHT" }]; // previous screen: straight back

  // Same column, other row: out to the right gutter and back in on the right of the target
  if (!sameRow && Math.abs(t.x - f.x) < 10) return [{ node: source, out: "RIGHT" }, { node: to, in: "RIGHT" }];

  const forward = t.x > f.x;
  const xa = (forward ? f.x + f.width + ROUTE_GUTTER : f.x - ROUTE_GUTTER) + router.gutter(forward ? f.x + f.width : f.x);
  const xb = (forward ? t.x - ROUTE_GUTTER : t.x + t.width + ROUTE_GUTTER) + router.gutter(forward ? t.x : t.x + t.width);
  const below = !sameRow && t.y > f.y;
  const laneKey = below ? `bottom:${Math.round(f.y)}` : `top:${Math.round(f.y)}`;
  const n = router.lane(laneKey, xa, xb);
  const y = below ? rowBottomOf(from) + 45 + n * ROUTE_LANE : f.y - ROUTE_ABOVE - n * ROUTE_LANE;
  const goingDown = y > boxOf(source).y; // the first vertical run goes down when the channel is below the source
  return [
    { node: source, out: forward ? "RIGHT" : "LEFT" },
    { x: xa, y, in: goingDown ? "TOP" : "BOTTOM", out: forward ? "RIGHT" : "LEFT" },
    { x: xb, y, in: forward ? "LEFT" : "RIGHT", out: t.y > y ? "BOTTOM" : "TOP" },
    { node: to, in: forward ? "LEFT" : "RIGHT" }
  ];
}

async function handleSetConnectors(payload, requestId) {
  assemblyWarnings = [];
  if (payload.adopt) {
    // Make an existing connector the template: not ours any more (reset keeps it), parked between two screens, named as a template
    const node = await getNodeByIdSafe(String(payload.adopt));
    if (!node || node.type !== "CONNECTOR") throw new Error(`"adopt" phải là id của một connector (nhận: ${payload.adopt})`);
    const a = await findScreenByKey(String((payload.park || {}).screen || ""));
    const b = await findScreenByKey(String((payload.park || {}).to || ""));
    if (a && b) {
      node.connectorStart = { endpointNodeId: a.id, magnet: "RIGHT" };
      node.connectorEnd = { endpointNodeId: b.id, magnet: "LEFT" };
    }
    node.setPluginData(PD_CONNECTOR, "");
    node.name = "Tap (mẫu dây nối — a2f nhân bản từ đây, đừng xoá)";
    postActionResult(requestId, "set-connectors", { adopted: node.id, connectors: 0, cleared: 0, missing: 0 });
    return;
  }
  const template = await getNodeByIdSafe(String(payload.template || ""));
  if (!template || template.type !== "CONNECTOR") throw new Error(`"template" phải là id của một connector trong file (nhận: ${payload.template})`);
  const frames = new Map();
  const frameOf = async key => {
    if (!frames.has(key)) frames.set(key, await resolveScreenRef(String(key)));
    return frames.get(key);
  };

  let cleared = 0;
  if (payload.reset !== false) {
    const isOurs = n => n.type === "CONNECTOR" ? (n.getPluginData(PD_CONNECTOR) === "1" || n.name.includes(" → ")) : (n.type === "RECTANGLE" && n.getPluginData(PD_CONNECTOR) === "wp");
    // Screens that sit in a Section (hand-made flows): only the lines of that Section go. Keyed screens: the pages they are on
    const sections = new Set();
    let wholePages = false;
    for (const entry of Array.isArray(payload.connectors) ? payload.connectors : []) {
      const frame = await frameOf(entry.screen);
      if (frame && frame.parent && frame.parent.type === "SECTION") sections.add(frame.parent); else wholePages = true;
    }
    const scopes = [];
    if (wholePages || !sections.size) {
      const pages = new Set([pageOf(template)]);
      for (const key of Object.keys(readScreenIndex())) {
        const frame = await frameOf(key);
        if (frame) pages.add(pageOf(frame));
      }
      for (const page of pages) { await loadPage(page); scopes.push(page); }
    }
    scopes.push(...sections);
    for (const scope of scopes) {
      for (const node of scope.findAll(n => n.id !== template.id && isOurs(n))) {
        if (node.removed) continue; // taken away together with a waypoint it was attached to
        try { node.remove(); cleared++; } catch (e) { /* already gone */ }
      }
    }
  }

  const textFont = template.text.fontName;
  if (textFont !== figma.mixed) await figma.loadFontAsync(textFont);

  // The Design editor can neither clone nor create a connector directly, but cloning a frame that holds one works:
  // the template goes into a temporary frame, each arrow is a clone of that frame, and the template is put back after
  const originalParent = template.parent;
  const originalIndex = originalParent.children.indexOf(template);
  const holder = figma.createFrame();
  holder.name = "(a2f connector template)";
  holder.fills = [];
  let created = 0, missing = 0;
  const router = createRouter();
  try {
    holder.appendChild(template);
    for (const entry of Array.isArray(payload.connectors) ? payload.connectors : []) {
      const from = await frameOf(entry.screen);
      const to = await frameOf(entry.to);
      if (!from || !to) { warn(`connector ${entry.screen} → ${entry.to}: thiếu màn hình`); missing++; continue; }
      let source = from;
      if (entry.nodeId) { // exact layer of a hand-made screen (a node id, also inside instances: "I160:11196;3325:4208")
        const node = await getNodeByIdSafe(String(entry.nodeId));
        if (!node || node.removed || !isInside(node, from)) { warn(`connector ${entry.screen} nodeId "${entry.nodeId}": không có node này trong màn hình`); missing++; continue; }
        source = node;
      } else if (entry.node) {
        const found = findNodeByKeyPath(from, String(entry.node));
        if (found.error) { warn(`connector ${entry.screen}/${entry.node}: ${found.error}`); missing++; continue; }
        source = found.node;
      }
      if (entry.layer) {
        const layer = findLayerBySpec(source, entry.layer);
        if (!layer) { warn(`connector ${entry.screen}/${entry.node || ""} layer "${entry.layer}": không thấy layer đang hiện`); missing++; continue; }
        source = layer;
      }
      const element = source !== from ? source : null; // the thing that is tapped: the line starts there, not at the screen's edge
      // The lines live next to the screens they join (the Section or the page that holds them), not wherever the template was pasted
      const host = from.parent && (from.parent.type === "SECTION" || from.parent.type === "PAGE") ? from.parent : originalParent;
      const made = [];
      try {
        // A connector cannot attach to a layer inside an instance, so the line is attached to an invisible 2×2 marker laid on the
        // element's edge; the marker lives in the screen (it moves with it) and is removed with the lines by `reset`
        const frameBox = boxOf(from);
        const forward = boxOf(to).x >= frameBox.x;
        const hostOrigin = host.type === "PAGE" ? { x: 0, y: 0 } : boxOf(host);
        if (element) {
          const box = boxOf(element);
          const spot = figma.createRectangle();
          spot.resize(2, 2);
          spot.fills = [];
          spot.name = `(dây nối · điểm chạm) ${String(entry.label || triggerLabel(entry.trigger))}`;
          spot.setPluginData(PD_CONNECTOR, "wp");
          const holderOfSpot = from.type === "FRAME" ? from : host;
          holderOfSpot.appendChild(spot);
          if (holderOfSpot.layoutMode && holderOfSpot.layoutMode !== "NONE") spot.layoutPositioning = "ABSOLUTE";
          const origin = holderOfSpot === from ? frameBox : (holderOfSpot.type === "PAGE" ? { x: 0, y: 0 } : boxOf(holderOfSpot));
          spot.x = (forward ? box.x + box.width : box.x) - origin.x - 1; // on the side of the element that faces the next screen
          spot.y = box.y + box.height / 2 - origin.y - 1;
          made.push(spot);
          source = spot;
        }
        let stops = planRoute(source, from, to, router);
        const toBox = boxOf(to);
        const columnGap = toBox.x - (frameBox.x + frameBox.width);
        if (element && Math.abs(toBox.x - frameBox.x) < 10 && Math.abs(toBox.y - frameBox.y) > 10) {
          // Same column, another row: down (or up) the gutter on the right, then into the side of the target, in straight runs
          const eb = boxOf(element), gx = frameBox.x + frameBox.width + 60, down = toBox.y > frameBox.y;
          stops = [
            { node: source, out: "RIGHT" },
            { x: gx, y: eb.y + eb.height / 2, in: "LEFT", out: down ? "BOTTOM" : "TOP" },
            { x: gx, y: toBox.y + toBox.height / 2, in: down ? "TOP" : "BOTTOM", out: "LEFT" },
            { node: to, in: "RIGHT" }
          ];
        } else if (element && columnGap >= 0 && columnGap < 300) {
          // The next column, in whatever row: the gutter between the columns is free, the line finds its own way through it
          stops = [{ node: source, out: "RIGHT" }, { node: to, in: "LEFT" }];
        }
        if (element && stops.length === 2) {
          // Next screen: first leave the tapped screen in a straight run, so the label sits in the gap and not over the screen
          const eb = boxOf(element);
          stops.splice(1, 0, { x: forward ? frameBox.x + frameBox.width + 24 : frameBox.x - 24, y: eb.y + eb.height / 2, in: forward ? "LEFT" : "RIGHT", out: forward ? "RIGHT" : "LEFT" });
        }
        // Waypoints first (invisible 2×2 rectangles), then one connector per stretch
        for (const stop of stops) {
          if (stop.node) continue;
          const dot = figma.createRectangle();
          dot.resize(2, 2);
          dot.x = stop.x - 1 - hostOrigin.x;
          dot.y = stop.y - 1 - hostOrigin.y;
          dot.fills = [];
          dot.name = "(dây nối · điểm chuyển hướng)";
          dot.setPluginData(PD_CONNECTOR, "wp");
          host.appendChild(dot);
          stop.node = dot;
          made.push(dot);
        }
        const label = String(entry.label || triggerLabel(entry.trigger));
        const middle = element && stops.length === 3 ? 1 : Math.floor((stops.length - 2) / 2); // from an element: the label rides the last stretch, in the gap
        for (let i = 0; i < stops.length - 1; i++) {
          const copy = holder.clone();
          const line = copy.children[0];
          host.appendChild(line);
          made.push(line);
          copy.remove();
          const last = i === stops.length - 2;
          line.name = `${label} · ${entry.screen} → ${entry.to}${stops.length > 2 ? ` (${i + 1}/${stops.length - 1})` : ""}`;
          line.connectorStart = { endpointNodeId: stops[i].node.id, magnet: stops[i].out };
          line.connectorEnd = { endpointNodeId: stops[i + 1].node.id, magnet: stops[i + 1].in };
          if (!last) line.connectorEndStrokeCap = "NONE";
          if (i === 0 && element) line.connectorStartStrokeCap = String(entry.startCap || "CIRCLE_FILLED"); // a dot on the tapped element
          line.text.characters = i === middle ? label : "";
          line.dashPattern = entry.dashed ? [8, 8] : [];
          const weight = Number(entry.strokeWeight !== undefined ? entry.strokeWeight : payload.strokeWeight);
          if (Number.isFinite(weight) && weight > 0) line.strokeWeight = weight; // else the template's own width
          line.setPluginData(PD_CONNECTOR, "1");
        }
        created++;
      } catch (e) {
        warn(`Không nối được ${entry.screen} → ${entry.to}: ${errorMessage(e)}`);
        for (const node of made) { try { node.remove(); } catch (err) { /* already gone */ } }
        missing++;
      }
    }
  } finally {
    originalParent.insertChild(Math.min(originalIndex, originalParent.children.length), template);
    holder.remove();
  }
  postActionResult(requestId, "set-connectors", { connectors: created, cleared, missing });
}

// ----------------------------------------------------------------------------
// Design tokens of the open file (`a2f tokens`): Variables with every mode, Paint / Text / Effect / Grid
// Styles, and a survey of what the pages really use (colors, radii, spacing, shadows, type) for files
// whose Design System is drawn as swatches instead of being defined as Variables
// ----------------------------------------------------------------------------
const SURVEY_NODE_CAP = 15000;

function hexAlpha(color, opacity) {
  const alpha = Math.round((typeof color.a === "number" ? color.a : 1) * (typeof opacity === "number" ? opacity : 1) * 255);
  return rgbToHex(color) + (alpha < 255 ? alpha.toString(16).padStart(2, "0").toUpperCase() : "");
}

function unitText(value) {
  if (!value || value.unit === "AUTO") return "auto";
  return value.unit === "PERCENT" ? `${round2(value.value)}%` : `${round2(value.value)}px`;
}

async function readVariableTokens(tokens) {
  if (!figma.variables || typeof figma.variables.getLocalVariablesAsync !== "function") {
    warn("Figma này không cho plugin đọc Variables");
    return new Map();
  }
  const collections = await figma.variables.getLocalVariableCollectionsAsync();
  const variables = await figma.variables.getLocalVariablesAsync();
  const byId = new Map(variables.map(v => [v.id, v]));
  const collectionById = new Map(collections.map(c => [c.id, c]));
  const modeName = (collection, modeId) => ((collection && collection.modes.find(m => m.modeId === modeId)) || {}).name || modeId;

  // Follows aliases to the final value; the mode is kept while the target has it, else the target's first mode
  async function resolve(raw, modeId) {
    let current = raw;
    let mode = modeId;
    let via = null;
    for (let hops = 0; hops < 10 && isAlias(current); hops++) {
      let target = byId.get(current.id);
      if (!target) {
        try { target = await figma.variables.getVariableByIdAsync(current.id); } catch (e) { target = null; }
      }
      if (!target) return { value: null, alias: via };
      via = via || target.name;
      if (target.valuesByMode[mode] === undefined) mode = Object.keys(target.valuesByMode)[0];
      current = target.valuesByMode[mode];
    }
    return { value: current && typeof current.r === "number" ? hexAlpha(current) : current, alias: via };
  }

  for (const c of collections) {
    tokens.collections.push({ name: c.name, modes: c.modes.map(m => m.name), defaultMode: modeName(c, c.defaultModeId), variables: c.variableIds.length });
  }
  for (const variable of variables) {
    const collection = collectionById.get(variable.variableCollectionId);
    const entry = { name: variable.name, collection: collection ? collection.name : variable.variableCollectionId, type: variable.resolvedType, values: {} };
    const scopes = variable.scopes || [];
    if (scopes.length && !(scopes.length === 1 && scopes[0] === "ALL_SCOPES")) entry.scopes = scopes;
    if (variable.description) entry.description = variable.description;
    const aliases = {};
    for (const [modeId, raw] of Object.entries(variable.valuesByMode)) {
      const resolved = await resolve(raw, modeId);
      const mode = modeName(collection, modeId);
      entry.values[mode] = resolved.value;
      if (resolved.alias) aliases[mode] = resolved.alias;
    }
    if (Object.keys(aliases).length) entry.aliases = aliases;
    tokens.variables.push(entry);
  }
  return byId;
}

async function readStyleTokens(tokens) {
  const maps = { paint: new Map(), text: new Map() };
  const safe = async (label, read) => {
    try { return await read(); } catch (e) { warn(`Không đọc được ${label}: ${errorMessage(e)}`); return []; }
  };
  const paintStyles = await safe("Paint Styles", () => figma.getLocalPaintStylesAsync());
  const textStyles = await safe("Text Styles", () => figma.getLocalTextStylesAsync());
  const effectStyles = await safe("Effect Styles", () => figma.getLocalEffectStylesAsync());
  const gridStyles = await safe("Grid Styles", () => figma.getLocalGridStylesAsync());

  for (const style of paintStyles) {
    maps.paint.set(style.id, style.name);
    tokens.paintStyles.push({ name: style.name, paints: (style.paints || []).map(p => (p.type === "SOLID" ? { type: p.type, hex: hexAlpha(p.color, p.opacity) } : { type: p.type })) });
  }
  const families = new Map();
  for (const style of textStyles) {
    maps.text.set(style.id, style.name);
    const entry = { name: style.name, fontFamily: style.fontName.family, fontStyle: style.fontName.style, fontSize: style.fontSize, lineHeight: unitText(style.lineHeight), letterSpacing: unitText(style.letterSpacing) };
    if (style.textCase && style.textCase !== "ORIGINAL") entry.textCase = style.textCase;
    if (style.textDecoration && style.textDecoration !== "NONE") entry.textDecoration = style.textDecoration;
    if (style.paragraphSpacing) entry.paragraphSpacing = style.paragraphSpacing;
    tokens.textStyles.push(entry);
    if (!families.has(style.fontName.family)) families.set(style.fontName.family, new Set());
    families.get(style.fontName.family).add(style.fontName.style);
  }
  for (const style of effectStyles) {
    tokens.effectStyles.push({
      name: style.name,
      effects: (style.effects || []).map(e => ({
        type: e.type, visible: e.visible !== false,
        ...(e.color ? { color: hexAlpha(e.color) } : {}),
        ...(e.offset ? { x: e.offset.x, y: e.offset.y } : {}),
        blur: e.radius, ...(e.spread ? { spread: e.spread } : {})
      }))
    });
  }
  for (const style of gridStyles) tokens.gridStyles.push({ name: style.name, grids: (style.layoutGrids || []).map(g => `${g.pattern}${g.count ? ` ×${g.count}` : ""}${g.gutterSize ? ` gutter ${g.gutterSize}` : ""}${g.sectionSize ? ` size ${g.sectionSize}` : ""}`) });

  // Are the fonts of the text styles installed / hosted for this plugin?
  try {
    const available = await figma.listAvailableFontsAsync();
    for (const [family, styles] of families) {
      const have = new Set(available.filter(f => f.fontName.family === family).map(f => f.fontName.style));
      tokens.fonts[family] = { used: [...styles], missing: [...styles].filter(s => !have.has(s)), available: [...have] };
    }
  } catch (e) {
    warn(`Không đọc được danh sách font: ${errorMessage(e)}`);
  }
  return maps;
}

async function surveyPage(page, names) {
  await loadPage(page);
  const colors = new Map();
  const tallies = { radii: new Map(), strokeWeights: new Map(), gaps: new Map(), paddings: new Map(), effects: new Map(), texts: new Map() };
  const bump = (map, key, sample) => {
    let entry = map.get(key);
    if (!entry) { entry = { count: 0, samples: [] }; map.set(key, entry); }
    entry.count++;
    if (sample && entry.samples.length < 3 && !entry.samples.includes(sample)) entry.samples.push(sample);
    return entry;
  };
  const addOnce = (list, value) => { if (value && !list.includes(value)) list.push(value); };
  const isSet = v => typeof v !== "symbol" && v !== undefined && v !== null;

  const topLevel = page.children.map(n => ({ name: n.name, type: n.type, w: Math.round(n.width), h: Math.round(n.height) }));
  const outline = page.children.slice(0, 40).map(n => ({ name: n.name, type: n.type, children: "children" in n ? n.children.slice(0, 30).map(c => `${c.name} (${c.type})`) : [] }));

  const stack = page.children.slice();
  let nodes = 0;
  let truncated = false;
  while (stack.length) {
    const node = stack.pop();
    if (node.visible === false) continue;
    if (++nodes > SURVEY_NODE_CAP) { truncated = true; break; }
    const sample = node.parent && node.parent.type !== "PAGE" ? `${node.name} ‹ ${node.parent.name}` : node.name;

    for (const [prop, role] of [["fills", node.type === "TEXT" ? "text" : "fill"], ["strokes", "stroke"]]) {
      const paints = node[prop];
      if (!Array.isArray(paints)) continue;
      const styleId = prop === "fills" ? node.fillStyleId : node.strokeStyleId;
      for (const paint of paints) {
        if (paint.visible === false || paint.type !== "SOLID") continue;
        const hex = hexAlpha(paint.color, paint.opacity);
        const entry = bump(colors, `${role} ${hex}`, sample);
        entry.role = role;
        entry.hex = hex;
        entry.bound = entry.bound || [];
        entry.style = entry.style || [];
        const bound = paint.boundVariables && paint.boundVariables.color;
        if (bound) addOnce(entry.bound, (names.variables.get(bound.id) || {}).name || bound.id);
        if (typeof styleId === "string" && styleId) addOnce(entry.style, names.paint.get(styleId) || styleId);
      }
      if (role === "stroke" && paints.some(p => p.visible !== false) && typeof node.strokeWeight === "number") bump(tallies.strokeWeights, String(node.strokeWeight), sample);
    }

    if (["FRAME", "RECTANGLE", "COMPONENT", "INSTANCE"].includes(node.type) && "cornerRadius" in node) {
      const radius = typeof node.cornerRadius === "number"
        ? node.cornerRadius
        : `${node.topLeftRadius}/${node.topRightRadius}/${node.bottomRightRadius}/${node.bottomLeftRadius}`;
      if (radius !== 0) bump(tallies.radii, String(radius), sample);
    }
    if (node.layoutMode && node.layoutMode !== "NONE") {
      if (isSet(node.itemSpacing) && node.primaryAxisAlignItems !== "SPACE_BETWEEN") bump(tallies.gaps, String(node.itemSpacing), sample);
      const pad = [node.paddingTop, node.paddingRight, node.paddingBottom, node.paddingLeft];
      if (pad.every(isSet) && pad.some(p => p)) bump(tallies.paddings, pad.every(p => p === pad[0]) ? String(pad[0]) : pad.join("/"), sample);
    }
    if (Array.isArray(node.effects)) {
      for (const e of node.effects) {
        if (e.visible === false) continue;
        const text = e.color ? `${e.type} ${e.offset ? `${e.offset.x},${e.offset.y}` : ""} blur ${e.radius} spread ${e.spread || 0} ${hexAlpha(e.color)}` : `${e.type} ${e.radius}`;
        bump(tallies.effects, text, sample);
      }
    }
    if (node.type === "TEXT" && isSet(node.fontName) && isSet(node.fontSize)) {
      const key = `${node.fontName.family} ${node.fontName.style} ${node.fontSize}/${isSet(node.lineHeight) ? unitText(node.lineHeight) : "mixed"}`;
      const entry = bump(tallies.texts, key, node.characters.slice(0, 24));
      entry.style = entry.style || [];
      if (typeof node.textStyleId === "string" && node.textStyleId) addOnce(entry.style, names.text.get(node.textStyleId) || node.textStyleId);
    }
    if ("children" in node) for (const child of node.children) stack.push(child);
  }

  const ranked = (map, limit) => [...map.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, limit);
  const asObject = (map, limit = 30) => Object.fromEntries(ranked(map, limit).map(([k, v]) => [k, v.count]));
  return {
    name: page.name, nodes, truncated, topLevel: topLevel.slice(0, 80), topLevelCount: topLevel.length, outline,
    colors: ranked(colors, 80).map(([, v]) => ({ hex: v.hex, role: v.role, count: v.count, ...(v.bound.length ? { variable: v.bound } : {}), ...(v.style.length ? { paintStyle: v.style } : {}), samples: v.samples })),
    radii: asObject(tallies.radii), strokeWeights: asObject(tallies.strokeWeights), gaps: asObject(tallies.gaps), paddings: asObject(tallies.paddings),
    effects: ranked(tallies.effects, 20).map(([desc, v]) => ({ desc, count: v.count, samples: v.samples })),
    texts: ranked(tallies.texts, 50).map(([font, v]) => ({ font, count: v.count, ...(v.style.length ? { textStyle: v.style } : {}), samples: v.samples }))
  };
}

async function readTokens(payload) {
  const tokens = { file: figma.root.name, editor: figma.editorType, scannedAt: new Date().toISOString(), collections: [], variables: [], paintStyles: [], textStyles: [], effectStyles: [], gridStyles: [], fonts: {}, pages: [] };
  const variablesById = await readVariableTokens(tokens);
  const styleNames = await readStyleTokens(tokens);
  if (payload.survey !== false) {
    const wanted = Array.isArray(payload.pages) && payload.pages.length ? new Set(payload.pages.map(String)) : null;
    const names = { variables: variablesById, paint: styleNames.paint, text: styleNames.text };
    for (const page of figma.root.children) {
      if (wanted && !wanted.has(page.name)) {
        tokens.pages.push({ name: page.name, surveyed: false });
        continue;
      }
      tokens.pages.push(Object.assign({ surveyed: true }, await surveyPage(page, names)));
    }
    if (wanted) for (const name of wanted) if (!figma.root.children.some(p => p.name === name)) warn(`Không có trang "${name}"`);
  }
  return tokens;
}

async function handleAction(payload, requestId) {
  const action = payload.action;

  if (action === "read-tokens") {
    postActionResult(requestId, action, { tokens: await readTokens(payload) });
    return;
  }

  if (action === "set-connectors") {
    await handleSetConnectors(payload, requestId);
    return;
  }

  if (action === "inspect-node") {
    const node = payload.targetNodeId ? await getNodeByIdSafe(String(payload.targetNodeId)) : figma.currentPage.selection[0];
    if (!node) throw new Error("Không tìm thấy node (truyền targetNodeId hoặc chọn một node)");
    const depth = Number(payload.depth) || 2;
    postActionResult(requestId, action, { node: payload.detail ? await describeLook(node, depth, new Map()) : describeAnyNode(node, depth), page: (pageOf(node) || {}).name, editor: figma.editorType, api: { createConnector: typeof figma.createConnector, setBoundVariableForPaint: typeof (figma.variables && figma.variables.setBoundVariableForPaint), getVariableByIdAsync: typeof (figma.variables && figma.variables.getVariableByIdAsync) } });
    return;
  }

  if (action === "set-links") {
    await handleSetLinks(payload, requestId);
    return;
  }

  if (action === "list-screens") {
    postActionResult(requestId, action, { screens: await listScreens() });
    return;
  }

  // Local Text Styles from a spec: [{ name, family, style, size, lineHeight (px), letterSpacing? (%) }]. An existing local style of the
  // same name is updated in place (so screens that use it follow); the report says which font styles the file really has.
  if (action === "set-text-styles") {
    const available = await figma.listAvailableFontsAsync();
    const styleNamesOf = family => available.filter(f => f.fontName.family === family).map(f => f.fontName.style);
    const existing = new Map((await figma.getLocalTextStylesAsync()).map(st => [st.name, st]));
    const report = { created: [], updated: [], failed: [] };
    for (const spec of payload.styles || []) {
      try {
        const family = String(spec.family);
        // "SemiBold" and "Semi Bold" are the same weight in different installs
        const have = styleNamesOf(family);
        const wanted = String(spec.style);
        const style = have.includes(wanted) ? wanted : have.find(s => s.replace(/\s+/g, "").toLowerCase() === wanted.replace(/\s+/g, "").toLowerCase());
        if (!style) throw new Error(`font "${family}" không có kiểu "${wanted}" (có: ${have.join(", ") || "không có font này"})`);
        const fontName = { family, style };
        await figma.loadFontAsync(fontName);
        let target = existing.get(spec.name);
        const isNew = !target;
        if (!target) { target = figma.createTextStyle(); target.name = spec.name; existing.set(spec.name, target); }
        target.fontName = fontName;
        target.fontSize = Number(spec.size);
        target.lineHeight = { unit: "PIXELS", value: Number(spec.lineHeight) };
        target.letterSpacing = { unit: "PERCENT", value: Number(spec.letterSpacing) || 0 };
        (isNew ? report.created : report.updated).push(spec.name);
      } catch (e) {
        report.failed.push(`${spec.name}: ${errorMessage(e)}`);
      }
    }
    textStyleLibrary = null;
    postActionResult(requestId, action, { styles: report });
    return;
  }

  // Move screens by key: [{ key, x, y }] (canvas layout changed, the frames themselves did not)
  if (action === "set-positions") {
    let moved = 0;
    const missing = [];
    for (const entry of payload.positions || []) {
      const frame = await findScreenByKey(String(entry.key));
      if (!frame) { missing.push(entry.key); continue; }
      frame.x = entry.x;
      frame.y = entry.y;
      moved++;
    }
    if (missing.length) warn(`Không có màn hình: ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? "…" : ""}`);
    postActionResult(requestId, action, { moved, missing: missing.length });
    return;
  }

  // Leftovers of a failed build (loose nodes on the page): remove one top-level node by id
  if (action === "remove-node") {
    const node = await getNodeByIdSafe(String(payload.targetNodeId || ""));
    if (!node) throw new Error(`Không tìm thấy node ${payload.targetNodeId}`);
    if (!node.parent || node.parent.type !== "PAGE") throw new Error(`"${node.name}" không nằm trực tiếp trên trang — chỉ xoá được node ngoài cùng`);
    if (await hasLiveInstances(node)) throw new Error(`"${node.name}" chứa main component đang có instance ở nơi khác — xoá tay trong Figma nếu chắc chắn`);
    const removed = { id: node.id, name: node.name, type: node.type };
    const index = readScreenIndex();
    for (const [key, id] of Object.entries(index)) if (id === node.id || (id && id.id === node.id)) delete index[key];
    writeScreenIndex(index);
    node.remove();
    postActionResult(requestId, action, { removed });
    return;
  }

  if (action === "delete-screen") {
    if (!payload.key) throw new Error('delete-screen cần "key"');
    const frame = await findScreenByKey(String(payload.key));
    if (!frame) throw new Error(`Không có màn hình với key "${payload.key}"`);
    if (await hasLiveInstances(frame)) {
      throw new Error(`"${frame.name}" chứa main component đang có instance ở màn khác — xoá sẽ làm hỏng các instance đó; xoá tay trong Figma nếu chắc chắn`);
    }
    const deleted = describeScreen(frame, String(payload.key));
    frame.remove();
    const index = readScreenIndex();
    delete index[payload.key];
    writeScreenIndex(index);
    postActionResult(requestId, action, { deleted, screenName: deleted.name, screenId: deleted.id });
    return;
  }

  if (action === "update-nodes") {
    await handleUpdateNodes(payload, requestId);
    return;
  }

  if (action === "read-screen") {
    const target = await resolveScreenTarget(payload);
    const layout = await serializeScreen(target);
    postActionResult(requestId, action, { layout, screenName: target.name, screenId: target.id, screenKey: screenKeyOf(target) || undefined });
    return;
  }

  if (action === "list-texts") {
    if (!payload.key || !payload.node) throw new Error('list-texts cần "key" (màn hình) và "node" (key của component)');
    const screen = await findScreenByKey(String(payload.key));
    if (!screen) throw new Error(`Không có màn hình với key "${payload.key}"`);
    const found = findNodeByKeyPath(screen, String(payload.node));
    if (found.error) throw new Error(found.error);
    if (found.node.type !== "INSTANCE") throw new Error(`"${payload.node}" không phải component instance`);
    postActionResult(requestId, action, { screenKey: String(payload.key), node: String(payload.node), texts: describeTextLayers(found.node) });
    return;
  }

  if (action === "snapshot") {
    const target = await resolveScreenTarget(payload);
    const snapshot = await exportSnapshot(target, payload.scale);
    postActionResult(requestId, action, Object.assign({ screenName: target.name, screenId: target.id, screenKey: screenKeyOf(target) || undefined }, snapshot));
    return;
  }

  if (action === "inspect-colors" || action === "link-colors") {
    const target = await resolveScreenTarget(payload);
    await loadColorLibrary();
    const linked = action === "link-colors" ? await linkColors(target) : null;
    const report = await inspectColors(target);
    postActionResult(requestId, action, {
      screenName: target.name,
      screenId: target.id,
      linkedColors: linked ? linked.updated : undefined,
      inspectionReport: report
    });
    return;
  }

  throw new Error(`action không hỗ trợ: ${action}`);
}

async function handleAssembleLayout(payload) {
  assemblyWarnings = [];
  colorHints.clear();
  textStyleLibrary = null; // styles may have changed in Figma since the last render
  const requestId = payload && typeof payload === "object" ? payload.requestId : undefined;
  let createdRoot = null;
  let staging = null;

  try {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Payload phải là object JSON");
    libraryPaintStyleSpecs = Array.isArray(payload.paintStyles) ? payload.paintStyles : [];
    if (payload.action) {
      await handleAction(payload, requestId);
      return;
    }

    const isTree = Boolean(payload.layout || payload.tree);
    if (!isTree && !Array.isArray(payload.instances)) {
      throw new Error('Payload cần "layout" (schema v2.0) hoặc mảng "instances" (schema v1.0)');
    }

    await preloadBaseFonts();
    const screen = payload.screen || {};
    const width = isPositiveNumber(screen.width) ? screen.width : 1440;
    const height = isPositiveNumber(screen.height) ? screen.height : (isTree ? 960 : 900);
    const target = await findTargetFrame(screen);
    let root;
    let ctx;

    const asSection = wantsSectionRoot(payload);

    if (!target.root) {
      root = createdRoot = asSection ? figma.createSection() : figma.createFrame();
      if (asSection) {
        resizeRoot(root, width, 100);
        configureRootSection(root, payload, width);
      } else {
        root.fills = [];
      }
      placeNewFrame(root, screen, width, height);
      if (!asSection) configureRootFrame(root, payload, isTree, width, height);
      ctx = await buildInto(root, payload, isTree);
    } else if (asSection || (target.root.type === "SECTION" && screenKeyOf(target.root))) {
      // Section screen, or a section screen going back to a frame: children move, nothing is rebuilt
      root = target.root;
      if (asSection !== (root.type === "SECTION")) {
        root = convertRoot(root, asSection);
        warn(`"${root.name}" đã chuyển từ ${asSection ? "frame sang section" : "section sang frame"} — giữ nguyên các layer bên trong`);
      }
      if (asSection) configureRootSection(root, payload, width);
      else configureRootFrame(root, payload, isTree, width, height);
      ctx = await buildInto(root, payload, isTree);
    } else if (!screenKeyOf(target.root)) {
      // A frame this engine did not create: build aside first, then replace its content once
      staging = figma.createFrame();
      staging.name = `${screen.name || target.root.name} (đang dựng…)`;
      staging.fills = [];
      placeNewFrame(staging, screen, width, height);
      configureRootFrame(staging, payload, isTree, width, height);
      ctx = await buildInto(staging, payload, isTree);

      root = target.root;
      if (payload.mode !== "patch") {
        for (const child of root.children.slice()) child.remove();
      }
      configureRootFrame(root, payload, isTree, width, height);
      for (const child of staging.children.slice()) root.appendChild(child);
      applyFills(ctx.fillQueue);
      staging.remove();
      staging = null;
      warn(`Frame "${root.name}" chưa do công cụ quản lý → lần này đã thay toàn bộ nội dung (Cmd+Z để hoàn tác). Từ lần sau chỉ cập nhật phần thay đổi.`);
    } else {
      // IN-PLACE UPDATE of a managed screen: only what changed is touched
      root = target.root;
      console.log(`[Assembler] 🔄 Updating screen "${root.name}" (id: ${root.id}) in-place`);
      configureRootFrame(root, payload, isTree, width, height);
      ctx = await buildInto(root, payload, isTree);
    }

    if (root.type === "SECTION") layoutSection(root, ctx.created, screen.restack === true);

    const requestedKey = typeof screen.key === "string" && screen.key.trim() ? screen.key.trim() : "";
    const screenKey = requestedKey || screenKeyOf(root) || await uniqueScreenKey(slugKey(screen.name || root.name), root);
    registerScreen(root, screenKey);
    root.name = screen.name || (target.root ? root.name : "Assembled Screen");
    // Opt-in: move an existing screen to screen.x / screen.y (by default only new frames are placed, the designer's layout is kept)
    if (target.root && screen.reposition === true && typeof screen.x === "number" && typeof screen.y === "number") {
      root.x = screen.x;
      root.y = screen.y;
    }
    setFillColor(root, screen.bg || DEFAULT_SCREEN_BG, "background");
    createdRoot = null;

    // Bind raw colors of engine-created layers to library Variables / Paint Styles
    let linkedColors = 0;
    if (screen.linkColors !== false && payload.linkColors !== false) {
      try {
        await loadColorLibrary();
        linkedColors = (await linkColors(root)).updated;
      } catch (e) {
        warn(`Liên kết màu thất bại: ${errorMessage(e)}`);
      }
    }

    // Raw texts with the exact font/weight/size of a Text Style get that style
    let linkedTextStyles = 0;
    if (screen.linkTextStyles !== false && payload.linkTextStyles !== false) {
      try {
        const textStats = await linkTextStyles(root);
        linkedTextStyles = textStats.updated;
        reportUnmatchedTextStyles(textStats);
      } catch (e) {
        warn(`Liên kết text style thất bại: ${errorMessage(e)}`);
      }
    }

    await focusNode(root);

    figma.ui.postMessage({
      type: "assemble-complete",
      success: true,
      requestId,
      screenName: root.name,
      screenId: root.id,
      screenKey,
      targetResolvedBy: target.via,
      totalInstances: ctx.counts.success + ctx.counts.fallback,
      successCount: ctx.counts.success,
      fallbackCount: ctx.counts.fallback,
      changes: ctx.stats,
      linkedColors,
      linkedTextStyles,
      warnings: assemblyWarnings.slice()
    });
  } catch (error) {
    for (const node of [staging, createdRoot]) {
      if (!node) continue;
      try {
        node.remove();
      } catch (e) { /* already detached */ }
    }
    figma.ui.postMessage({
      type: "assemble-complete",
      success: false,
      requestId,
      action: payload && payload.action,
      error: errorMessage(error),
      warnings: assemblyWarnings.slice()
    });
  }
}

// ----------------------------------------------------------------------------
// Message Dispatcher
// ----------------------------------------------------------------------------
figma.ui.onmessage = async (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "scan-ui-kit") {
    try {
      await handleScanUiKit(msg.options || {});
    } catch (e) {
      figma.ui.postMessage({ type: "scan-failed", requestId: (msg.options || {}).requestId, error: errorMessage(e) });
    }
  } else if (msg.type === "get-file-info") {
    // The UI names the file when it connects to the bridge, so the agent can target one file among several open
    figma.ui.postMessage({ type: "file-info", name: figma.root.name });
  } else if (msg.type === "assemble-layout") {
    await handleAssembleLayout(msg.payload);
  } else if (msg.type === "link-colors") {
    await handleLinkColors(msg.options || {});
  } else if (msg.type === "resize") {
    if (typeof msg.width === "number" && typeof msg.height === "number") {
      figma.ui.resize(msg.width, msg.height);
    }
  } else if (msg.type === "close") {
    figma.closePlugin();
  }
};
