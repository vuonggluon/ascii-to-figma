// ============================================================================
// ASCII-TO-FIGMA CORE: CODE GENERATOR (generator.js)
// Turns parsed ASCII + registry matches into Declarative Layout JSON:
//   - v2.0 (default): AutoLayout tree — every ASCII box becomes a CONTAINER,
//     items sharing a line inside a box become a ROW.
//   - v1.0: flat absolute coordinates, rows stacked by measured height so
//     components never overlap.
// Also wraps the plugin engine into a Figma Remote MCP (use_figma) script.
// ============================================================================

import fs from "node:fs";
import { TEXT_PROP_PREFIX } from "./ascii-parser.js";

const PLUGIN_SOURCE_URL = new URL("../../figma-plugin/code.js", import.meta.url);
const UNMATCHED_SIZE = { width: 240, height: 80 };
const TEXT_LINE_HEIGHT = 24;
const TEXT_CHAR_WIDTH = 8;
const ROW_GAP = 16;
const SCREEN_PADDING = [32, 40, 32, 40];
const BOX_PADDING = 16;
const BOX_GAP = 16;
// A lone tag covering at least this share of the wireframe width stretches to full width
const FULL_WIDTH_RATIO = 0.5;
// Tags in one row, close together and each covering this share of the width, become equal columns
const COLUMN_RATIO = 0.2;
// Whitespace (in characters) between two tags that means "push apart"
const SPACE_BETWEEN_COLS = 8;
// Boxes side by side whose widths are within this ratio of the widest one share the row equally
const SIMILAR_WIDTH_RATIO = 0.85;
const FILL_WIDTH = { horizontal: "FILL", vertical: "HUG" };
const HUG = { horizontal: "HUG", vertical: "HUG" };

function groupRows(elements) {
  const rows = [];
  for (const el of elements) {
    const last = rows[rows.length - 1];
    if (last && last.rowIndex === el.rowIndex) last.items.push(el);
    else rows.push({ rowIndex: el.rowIndex, items: [el] });
  }
  return rows;
}

function matchLookup(matches) {
  return new Map(matches.map(m => [m.element, m]));
}

function elementSize(el, match, colRatio) {
  if (el.kind === "text") {
    return { width: Math.max(40, el.text.length * TEXT_CHAR_WIDTH), height: TEXT_LINE_HEIGHT };
  }
  if (match && match.matched) {
    return {
      width: match.defaultWidth || Math.max(120, Math.round((el.endCol - el.startCol) * colRatio)),
      height: match.defaultHeight || UNMATCHED_SIZE.height
    };
  }
  return {
    width: Math.max(UNMATCHED_SIZE.width, Math.round((el.endCol - el.startCol) * colRatio)),
    height: UNMATCHED_SIZE.height
  };
}

// Tag props → { properties, texts }: "text.<path>" entries write text layers, the rest are component props
function tagPayload(props) {
  const payload = {};
  for (const [name, value] of Object.entries(props || {})) {
    const bucket = name.startsWith(TEXT_PROP_PREFIX) ? "texts" : "properties";
    const field = bucket === "texts" ? name.slice(TEXT_PROP_PREFIX.length) : name;
    payload[bucket] = payload[bucket] || {};
    payload[bucket][field] = value;
  }
  return payload;
}

function instanceFields(match) {
  const fields = { componentName: match.componentName };
  if (match.element.key) fields.key = match.element.key;
  if (match.componentKey) fields.componentKey = match.componentKey;
  if (match.nodeId) fields.nodeId = match.nodeId;
  return fields;
}

// Explicit option > title of the outer ASCII box > file name
function screenBase(parsed, options, layoutMode, height) {
  const screen = {
    name: options.name || parsed.title || options.defaultName || "Assembled Screen",
    width: options.targetWidth || 1440,
    height,
    bg: options.bg || "#F8FAFC",
    layoutMode
  };
  const key = options.key || parsed.screenKey;
  if (key) screen.key = key;
  return screen;
}

// ---------------------------------------------------------------------------
// Schema v1.0 — flat absolute coordinates
// ---------------------------------------------------------------------------
export function compileToLayoutV1(parsed, matches, options = {}) {
  const width = options.targetWidth || 1440;
  const minHeight = options.targetHeight || 900;
  const paddingX = options.paddingX ?? 40;
  const paddingTop = options.paddingTop ?? 40;
  const colRatio = (width - paddingX * 2) / parsed.maxCols;
  const byElement = matchLookup(matches);

  const instances = [];
  let y = paddingTop;
  let previousRow = null;

  for (const row of groupRows(parsed.elements)) {
    // Blank ASCII lines add a little extra breathing room
    if (previousRow !== null) y += Math.min(row.rowIndex - previousRow - 1, 3) * (ROW_GAP / 2);
    previousRow = row.rowIndex;

    let rowHeight = 0;
    let cursorX = -Infinity;
    for (const el of row.items) {
      const match = byElement.get(el);
      const size = elementSize(el, match, colRatio);
      const x = Math.max(Math.round(paddingX + el.startCol * colRatio), cursorX + ROW_GAP);
      if (el.kind === "text") {
        instances.push({ type: "TEXT", text: el.text, fontSize: 14, x, y });
      } else {
        const instance = { ...instanceFields(match), x, y, width: size.width, height: size.height, ...tagPayload(el.props) };
        instances.push(instance);
      }
      cursorX = x + size.width;
      rowHeight = Math.max(rowHeight, size.height);
    }
    y += rowHeight + ROW_GAP;
  }

  return {
    version: "1.0",
    engine: "ascii-figma-assembler",
    screen: screenBase(parsed, options, "NONE", Math.max(minHeight, Math.round(y - ROW_GAP + paddingTop))),
    instances
  };
}

// ---------------------------------------------------------------------------
// Schema v2.0 — AutoLayout tree built from the box tree of the wireframe
// ---------------------------------------------------------------------------
function span(item) {
  return item.kind === "box"
    ? { rowStart: item.top, rowEnd: item.bottom, colStart: item.left, colEnd: item.right + 1 }
    : { rowStart: item.rowIndex, rowEnd: item.rowIndex, colStart: item.startCol, colEnd: item.endCol };
}

// Items whose line ranges overlap sit on the same visual row
function groupIntoRows(items) {
  const rows = [];
  const sorted = items.slice().sort((a, b) => span(a).rowStart - span(b).rowStart || span(a).colStart - span(b).colStart);
  for (const item of sorted) {
    const s = span(item);
    const last = rows[rows.length - 1];
    if (last && s.rowStart <= last.rowEnd) {
      last.items.push(item);
      last.rowEnd = Math.max(last.rowEnd, s.rowEnd);
    } else {
      rows.push({ rowEnd: s.rowEnd, items: [item] });
    }
  }
  return rows;
}

// Inside a row, items whose column ranges overlap are stacked in one column
function groupIntoColumns(items) {
  const columns = [];
  const sorted = items.slice().sort((a, b) => span(a).colStart - span(b).colStart);
  for (const item of sorted) {
    const s = span(item);
    const last = columns[columns.length - 1];
    if (last && s.colStart < last.colEnd) {
      last.items.push(item);
      last.colEnd = Math.max(last.colEnd, s.colEnd);
    } else {
      columns.push({ colStart: s.colStart, colEnd: s.colEnd, items: [item] });
    }
  }
  return columns;
}

function compileLeaf(el, ctx, sizing) {
  if (el.kind === "text") return { type: "TEXT", text: el.text, fontSize: 14 };
  const match = ctx.byElement.get(el);
  const node = { ...instanceFields(match), ...tagPayload(el.props) };
  if (sizing) node.sizing = sizing;
  ctx.heights.set(node, match.matched && match.defaultHeight ? match.defaultHeight : UNMATCHED_SIZE.height);
  return node;
}

function compileBox(box, ctx, sizing) {
  const fills = sizing.horizontal !== "HUG";
  let children = compileItems(box.children, ctx, Math.max(1, box.right - box.left - 1), fills);
  const node = { type: "CONTAINER", direction: "VERTICAL", padding: BOX_PADDING, gap: BOX_GAP };
  if (box.title) node.name = box.title;
  if (box.key) node.key = box.key;

  // A box holding a single row lays that row out itself
  if (children.length === 1 && children[0].type === "ROW") {
    const row = children[0];
    node.direction = "HORIZONTAL";
    if (row.alignItems) node.alignItems = row.alignItems;
    if (row.justifyContent) node.justifyContent = row.justifyContent;
    children = row.children;
  }
  // An untitled box around one item is only a visual frame
  if (!box.title && !box.key && children.length === 1 && children[0].type !== "TEXT") {
    const only = { ...children[0], sizing };
    if (ctx.heights.has(children[0])) ctx.heights.set(only, ctx.heights.get(children[0]));
    return only;
  }
  node.sizing = sizing;
  node.children = children;
  return node;
}

function compileItem(item, ctx, sizing) {
  if (item.kind === "box") return compileBox(item, ctx, sizing || HUG);
  return compileLeaf(item, ctx, sizing);
}

function compileColumn(column, ctx, sizing) {
  if (column.items.length === 1) return compileItem(column.items[0], ctx, sizing);
  const columnSizing = sizing || HUG;
  return {
    type: "CONTAINER",
    direction: "VERTICAL",
    gap: ROW_GAP,
    sizing: columnSizing,
    children: compileItems(column.items, ctx, column.colEnd - column.colStart, columnSizing.horizontal !== "HUG")
  };
}

function compileItems(items, ctx, innerCols, containerFills) {
  const children = [];
  for (const row of groupIntoRows(items)) {
    const columns = groupIntoColumns(row.items);

    if (columns.length === 1) {
      for (const item of columns[0].items) {
        const s = span(item);
        const wide = containerFills && item.kind !== "text" && (s.colEnd - s.colStart) / innerCols >= FULL_WIDTH_RATIO;
        children.push(compileItem(item, ctx, wide ? FILL_WIDTH : undefined));
      }
      continue;
    }

    const widths = columns.map(c => c.colEnd - c.colStart);
    const wideGap = columns.some((c, i) => i > 0 && c.colStart - columns[i - 1].colEnd >= SPACE_BETWEEN_COLS);
    const structured = row.items.some(item => item.kind === "box") || columns.some(c => c.items.length > 1);
    let sizings = columns.map(() => undefined);
    if (containerFills && structured && !wideGap) {
      // Cards of similar width share the row; otherwise the widest fills and the others keep their width
      const widest = Math.max(...widths);
      const similar = widths.every(w => w >= widest * SIMILAR_WIDTH_RATIO);
      sizings = widths.map(w => (similar || w === widest ? FILL_WIDTH : { horizontal: "FIXED", width: Math.round(w * ctx.colRatio), vertical: "HUG" }));
    } else if (containerFills && !wideGap && columns.every(c => c.items[0].kind === "component" && (c.colEnd - c.colStart) / innerCols >= COLUMN_RATIO)) {
      sizings = columns.map(() => FILL_WIDTH);
    }

    const rowNode = {
      type: "ROW",
      gap: ROW_GAP,
      sizing: containerFills ? { horizontal: "FILL", vertical: "HUG" } : HUG,
      children: columns.map((column, i) => compileColumn(column, ctx, sizings[i]))
    };
    if (!structured) rowNode.alignItems = "CENTER";
    if (containerFills && wideGap && sizings.every(s => !s || s.horizontal !== "FILL")) rowNode.justifyContent = "SPACE_BETWEEN";
    children.push(rowNode);
  }
  return children;
}

function estimateHeight(spec, ctx) {
  if (spec.type === "TEXT") return TEXT_LINE_HEIGHT;
  if (spec.componentName !== undefined) return ctx.heights.get(spec) ?? UNMATCHED_SIZE.height;
  const padding = Array.isArray(spec.padding) ? spec.padding[0] + spec.padding[2] : 2 * (spec.padding || 0);
  const heights = (spec.children || []).map(child => estimateHeight(child, ctx));
  const horizontal = spec.direction ? spec.direction === "HORIZONTAL" : spec.type === "ROW";
  const content = horizontal
    ? Math.max(0, ...heights)
    : heights.reduce((sum, h) => sum + h, 0) + Math.max(heights.length - 1, 0) * (spec.gap ?? ROW_GAP);
  return padding + content;
}

export function compileToLayoutV2(parsed, matches, options = {}) {
  const width = options.targetWidth || 1440;
  const minHeight = options.targetHeight || 900;
  const screenBox = parsed.root;
  const innerCols = screenBox.top < 0 ? parsed.maxCols : Math.max(1, screenBox.right - screenBox.left - 1);
  const ctx = {
    byElement: matchLookup(matches),
    heights: new WeakMap(),
    colRatio: (width - SCREEN_PADDING[1] - SCREEN_PADDING[3]) / innerCols
  };

  let children = compileItems(screenBox.children, ctx, innerCols, true);
  const layout = { type: "SCREEN", direction: "VERTICAL", padding: SCREEN_PADDING, gap: ROW_GAP };
  // Everything on one row (e.g. sidebar | content): the screen itself is horizontal
  if (children.length === 1 && children[0].type === "ROW") {
    const row = children[0];
    layout.direction = "HORIZONTAL";
    if (row.alignItems) layout.alignItems = row.alignItems;
    if (row.justifyContent) layout.justifyContent = row.justifyContent;
    children = row.children;
  }
  layout.children = children;

  return {
    version: "2.0",
    engine: "bottom-up-autolayout",
    screen: screenBase(parsed, options, layout.direction, Math.max(minHeight, Math.round(estimateHeight(layout, ctx)))),
    layout
  };
}

// ---------------------------------------------------------------------------
// Figma Remote MCP (use_figma) script
// Embeds figma-plugin/code.js verbatim so MCP renders exactly like the plugin.
// A Proxy over `figma` turns the UI calls (showUI / ui.postMessage) into no-ops
// and collects the final "assemble-complete" message as the script result.
// ---------------------------------------------------------------------------
export function compileToMcpScript(layout, { pluginSource } = {}) {
  const source = pluginSource ?? fs.readFileSync(PLUGIN_SOURCE_URL, "utf8");
  return `// ============================================================================
// ASCII TO FIGMA — script cho Figma Remote MCP (use_figma)
// Chạy đúng engine của figma-plugin/code.js nên kết quả giống khi dựng qua Live Bridge.
// ============================================================================
(async (__realFigma) => {
  const payload = ${JSON.stringify(layout, null, 2)};
  const __messages = [];
  const __ui = { postMessage: (message) => { __messages.push(message); }, onmessage: null, resize() {}, close() {} };
  const __html__ = "";
  const figma = new Proxy(__realFigma, {
    get(target, prop) {
      if (prop === "showUI") return () => {};
      if (prop === "ui") return __ui;
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    }
  });

  // ---------------------------- figma-plugin/code.js ----------------------------
${source}
  // ------------------------------------------------------------------------------

  await handleAssembleLayout(payload);
  const complete = __messages.filter(m => m && m.type === "assemble-complete").pop();
  return complete || { success: false, error: "Engine không trả về kết quả" };
})(figma);
`;
}
