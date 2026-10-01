// ============================================================================
// ASCII-TO-FIGMA CORE: COMMANDS (commands.js)
// Agent-facing operations used by the CLI. Each returns a small plain object:
// the agent reads what changed and the warnings, never the whole layout back
// unless it asks for it (readScreen). Designed to keep tokens low:
//   - pushAscii: send the ASCII itself (+ small overrides by key) instead of JSON;
//   - updateNodes: change a few nodes by key instead of re-sending the screen;
//   - readScreen: ASCII (optionally with every key) or minified JSON;
//   - searchComponents: a few registry lines instead of the whole kit.
// ============================================================================

import fs from "node:fs";
import path from "node:path";
import { parseAscii } from "./ascii-parser.js";
import { matchComponent, matchComponents } from "./component-matcher.js";
import { compileToLayoutV1, compileToLayoutV2 } from "./generator.js";
import { renderAscii } from "./ascii-renderer.js";
import { validateLayout } from "./validator.js";
import { assignKeys } from "./keys.js";
import { searchRegistry, describeEntry, mergeRegistry, findTextStyleEntry, textStyleEntries } from "./registry-tools.js";
import { pushLayoutToBridge, runOnFigma, requestScan, waitForRenderResult, readBridgeToken, listOpenFiles } from "./bridge-client.js";

export const DEFAULT_REGISTRY_FILE = "ui-kit-registry.json";

const isPlainObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const upper = value => (typeof value === "string" ? value.toUpperCase() : "");

// Explicit file, or ./ui-kit-registry.json when present (so tags resolve to real component names)
export function loadRegistry(file) {
  const target = file || (fs.existsSync(DEFAULT_REGISTRY_FILE) ? DEFAULT_REGISTRY_FILE : null);
  if (!target) return { registry: {}, file: null };
  if (!fs.existsSync(target)) throw new Error(`Không tìm thấy registry: ${target}`);
  return { registry: JSON.parse(fs.readFileSync(target, "utf8")), file: path.resolve(target) };
}

// null deletes a field; objects merge recursively; arrays and primitives replace
export function deepMerge(target, patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete target[key];
    else if (isPlainObject(value) && isPlainObject(target[key])) deepMerge(target[key], value);
    else target[key] = isPlainObject(value) || Array.isArray(value) ? JSON.parse(JSON.stringify(value)) : value;
  }
  return target;
}

// Index every node by key and by key path ("parent/child"), with the same key rules as the plugin
function indexNodes(layout) {
  const byPath = new Map();
  const byKey = new Map();
  const visit = (children, parentPath) => {
    if (!Array.isArray(children)) return;
    const { keys } = assignKeys(children);
    children.forEach((child, i) => {
      if (!keys[i]) return;
      const nodePath = parentPath ? `${parentPath}/${keys[i]}` : keys[i];
      byPath.set(nodePath, child);
      if (!byKey.has(keys[i])) byKey.set(keys[i], []);
      byKey.get(keys[i]).push(nodePath);
      visit(child.children, nodePath);
    });
  };
  if (Array.isArray(layout.instances)) {
    visit(layout.instances, "");
  } else {
    const tree = layout.layout || layout.tree;
    if (tree) visit(upper(tree.type) === "SCREEN" || tree.isRootContainer ? tree.children : [tree], "");
  }
  return { byPath, byKey };
}

// target: a key, a full key path, or the end of one ("list/a" matches "f.0/list/a")
export function findByKey(layout, target) {
  const { byPath, byKey } = indexNodes(layout);
  if (byPath.has(target)) return { node: byPath.get(target) };
  const paths = target.includes("/")
    ? [...byPath.keys()].filter(p => p.endsWith(`/${target}`))
    : byKey.get(target) || [];
  if (paths.length === 1) return { node: byPath.get(paths[0]) };
  if (paths.length > 1) return { error: `key "${target}" có ở ${paths.length} chỗ (${paths.slice(0, 3).join(", ")}) — dùng đường dẫn đầy đủ` };
  return { error: `Không có node với key "${target}" (xem key: preview --keys / pull --keys)` };
}

// Overrides add what ASCII cannot express (sizes, colors, object props...) to specific nodes:
//   { "<key or key/path>": { ...partial node }, "@screen": { ...partial screen } }
export function applyOverrides(layout, overrides) {
  const errors = [];
  const result = JSON.parse(JSON.stringify(layout));
  if (!overrides) return { layout: result, errors };
  if (!isPlainObject(overrides)) return { layout: result, errors: ["overrides phải là object { key: { ... } }"] };

  for (const [target, patch] of Object.entries(overrides)) {
    if (!isPlainObject(patch)) {
      errors.push(`overrides["${target}"] phải là object`);
      continue;
    }
    if (target === "@screen") {
      result.screen = deepMerge(result.screen || {}, patch);
      continue;
    }
    // The root layout (padding, gap, alignment of the screen's content)
    if (target === "@layout") {
      if ("children" in patch) errors.push(`overrides["@layout"]: không ghi đè "children" — sửa cấu trúc trong ASCII`);
      else if (result.layout) deepMerge(result.layout, patch);
      else errors.push(`overrides["@layout"]: layout v1.0 không có layout gốc`);
      continue;
    }
    if ("children" in patch) {
      errors.push(`overrides["${target}"]: không ghi đè "children" — sửa cấu trúc trong ASCII`);
      continue;
    }
    const found = findByKey(result, target);
    if (found.error) errors.push(`overrides: ${found.error}`);
    else deepMerge(found.node, patch);
  }
  return { layout: result, errors };
}

// ASCII → layout JSON (+ overrides), validated; nothing is sent to Figma
export function compileAscii(ascii, options = {}) {
  const parsed = parseAscii(ascii);
  const matches = matchComponents(parsed.elements, options.registry || {});
  const compileOptions = {
    name: options.name,
    key: options.key,
    defaultName: options.defaultName,
    targetWidth: options.width,
    targetHeight: options.height
  };
  const compiled = String(options.schema || "2").replace(/^v/i, "").startsWith("1")
    ? compileToLayoutV1(parsed, matches, compileOptions)
    : compileToLayoutV2(parsed, matches, compileOptions);

  const { layout, errors } = applyOverrides(compiled, options.overrides);
  const validation = validateLayout(layout);
  return {
    layout,
    errors: [...errors, ...validation.errors],
    warnings: [...parsed.warnings, ...unmatchedWarnings(layout, options.registry), ...validation.warnings]
  };
}

// One line per missing component name, after overrides (nodes marked isFallback are intentional)
function unmatchedWarnings(layout, registry) {
  if (!registry || !registry.components || Object.keys(registry.components).length === 0) return [];
  const missing = new Map();
  const visit = node => {
    if (!node || typeof node !== "object") return;
    if (node.componentName !== undefined && node.isFallback !== true && !node.nodeId && !matchComponent(node.componentName, registry).matched) {
      missing.set(node.componentName, (missing.get(node.componentName) || 0) + 1);
    }
    (node.children || []).forEach(visit);
  };
  (layout.instances || []).forEach(visit);
  visit(layout.layout || layout.tree);
  return [...missing].map(([name, count]) => {
    const { candidates } = matchComponent(name, registry);
    return `[${name}]${count > 1 ? ` ×${count}` : ""}: không có trong registry → placeholder${candidates.length ? ` (gần giống: ${candidates.join(", ")})` : ""}`;
  });
}

// Plugin result → what the agent needs to read (no ids, no zero counters)
export function summarizeResult(result, extraWarnings = []) {
  const changes = Object.fromEntries(Object.entries(result.changes || {}).filter(([, v]) => v));
  const warnings = [...extraWarnings, ...(result.warnings || [])];
  const summary = { ok: result.success !== false };
  if (result.screenKey) summary.screen = result.screenKey;
  if (Object.keys(changes).length) summary.changes = changes;
  if (result.successCount) summary.components = result.successCount;
  if (result.fallbackCount) summary.placeholders = result.fallbackCount;
  if (result.notFound) summary.notFound = result.notFound;
  if (warnings.length) summary.warnings = [...new Set(warnings)];
  if (result.error) summary.error = result.error;
  return summary;
}

// TEXT nodes naming a text style get its key from the registry, so a style of a library file
// (not local to the file being edited) can be imported; unknown names are reported before pushing
export function withTextStyleKeys(layout, registry) {
  const warnings = [];
  if (textStyleEntries(registry).length === 0) return { layout, warnings };
  const result = JSON.parse(JSON.stringify(layout));
  const missing = new Map();
  const visit = node => {
    if (!isPlainObject(node)) return;
    if (upper(node.type) === "TEXT" && typeof node.textStyle === "string" && node.textStyle.trim()) {
      const style = findTextStyleEntry(registry, node.textStyle);
      if (!style) missing.set(node.textStyle, (missing.get(node.textStyle) || 0) + 1);
      else if (style.key && !node.textStyleKey) node.textStyleKey = style.key;
    }
    (node.children || []).forEach(visit);
  };
  (result.instances || []).forEach(visit);
  visit(result.layout || result.tree);
  for (const [name, count] of missing) warnings.push(`text style "${name}"${count > 1 ? ` ×${count}` : ""} không có trong registry (xem \`a2f styles\`)`);
  return { layout: result, warnings };
}

// Paint Styles of the Design System (name, key, hex) from the registry: a file that consumes the DS as a library
// cannot list them, so the plugin imports them by key and links raw colors to them
export function paintStyleSpecs(registry) {
  return Object.values((registry && registry.paintStyles) || {}).filter(style => style && style.key && style.hex)
    .map(({ name, key, hex }) => ({ name, key, hex }));
}

export async function pushLayout(layout, options = {}) {
  const styled = withTextStyleKeys(layout, options.registry);
  layout = styled.layout;
  const paintStyles = paintStyleSpecs(options.registry);
  if (paintStyles.length && layout.paintStyles === undefined) layout = { ...layout, paintStyles };
  const validation = validateLayout(layout);
  if (!validation.valid) return { ok: false, errors: validation.errors, warnings: validation.warnings };
  const extra = [...(options.warnings || []), ...styled.warnings, ...validation.warnings];

  if (options.wait === false) {
    const response = await pushLayoutToBridge(layout, options);
    if (!response.success) return { ok: false, error: response.error, errors: response.errors };
    return { ok: true, queued: Boolean(response.queued), requestId: response.requestId, ...(extra.length ? { warnings: extra } : {}) };
  }
  const { result } = await runOnFigma(layout, options);
  return summarizeResult(result, extra);
}

export async function pushAscii(ascii, options = {}) {
  const compiled = compileAscii(ascii, options);
  if (compiled.errors.length) return { ok: false, errors: compiled.errors, warnings: compiled.warnings };
  return pushLayout(compiled.layout, { ...options, warnings: compiled.warnings });
}

// set: [{ key: "<key or key/path>", properties?, text?, sizing?, bg?, ... }] — only these fields change
export async function updateNodes(screenKey, set, options = {}) {
  const payload = { action: "update-nodes", key: screenKey, set };
  const paintStyles = paintStyleSpecs(options.registry);
  if (paintStyles.length) payload.paintStyles = paintStyles;
  const validation = validateLayout(payload);
  if (!validation.valid) return { ok: false, errors: validation.errors };
  const { result } = await runOnFigma(payload, options);
  return summarizeResult(result);
}

// links: [{ screen, node?, layer?, to, trigger?: "tap" | "delay:<giây>" | "drag", action?: "back", transition?: "slide-up" }]
// links: [{ screen, node|nodeId, layer?, to }] — screen/to are keys, or the node id ("160:15229") of a top-level frame a2f did not build; nodeId = exact layer
// (also inside instances). Prototype links only reach frames of the same page. action: "back" | "none" (clears the layer's interactions).
// hyperlinks: [{ screen, node, to }] (text → screen) · starts: [{ screen, name }] (flow starting points)
export async function linkScreens({ links = [], hyperlinks = [], starts = [], reset = true } = {}, options = {}) {
  const payload = { action: "set-links", links, hyperlinks, starts, reset };
  const validation = validateLayout(payload);
  if (!validation.valid) return { ok: false, errors: validation.errors };
  const { result } = await runOnFigma(payload, options);
  const summary = summarizeResult(result);
  for (const field of ["links", "hyperlinks", "starts", "cleared", "missing"]) if (result[field] !== undefined) summary[field] = result[field];
  return summary;
}

// Static connectors: copies of a connector already in the file (template id) between the nodes of `connectors`
// connectors: [{ screen, node?, nodeId?, layer?, to, label?, trigger?, dashed?, strokeWeight?, startCap? }] — screen / to are keys, or the node id ("160:15229")
// of a frame a2f did not build; node / nodeId / layer = the tapped element (the line starts there); label defaults to the gesture (trigger: tap | drag | delay:<s>);
// strokeWeight (also at the top level) overrides the template's line width
export async function connectScreens({ template, connectors = [], reset = true, adopt, park, strokeWeight } = {}, options = {}) {
  const payload = adopt ? { action: "set-connectors", adopt, park } : { action: "set-connectors", template, connectors, reset, ...(strokeWeight !== undefined ? { strokeWeight } : {}) };
  const validation = validateLayout(payload);
  if (!validation.valid) return { ok: false, errors: validation.errors };
  const { result } = await runOnFigma(payload, options);
  const summary = summarizeResult(result);
  for (const field of ["connectors", "cleared", "missing", "adopted"]) if (result[field] !== undefined) summary[field] = result[field];
  return summary;
}

// Any node of the open file (id "123:456" or the current selection): type, geometry, connector/text details
export async function inspectNode(nodeId, options = {}) {
  const payload = { action: "inspect-node", depth: options.depth || 2 };
  if (options.detail) payload.detail = true;
  if (nodeId) payload.targetNodeId = nodeId;
  const validation = validateLayout(payload);
  if (!validation.valid) return { ok: false, errors: validation.errors };
  const { result } = await runOnFigma(payload, options);
  if (!result.success) return summarizeResult(result);
  return { ok: true, page: result.page, node: result.node, editor: result.editor, api: result.api };
}

export async function readScreen(target, options = {}) {
  const payload = { action: "read-screen" };
  if (target && /^\d+:\d+$/.test(target)) payload.targetNodeId = target;
  else if (target) payload.key = target;
  const { result } = await runOnFigma(payload, options);
  if (!result.success) return summarizeResult(result);

  const answer = { ok: true, screen: result.screenKey || result.screenId };
  if (options.format === "json") {
    answer.layout = result.layout;
  } else {
    const rendered = renderAscii(result.layout, { showKeys: options.showKeys, compact: options.compact, width: options.width });
    answer.ascii = rendered.ascii;
    if (rendered.warnings.length) answer.jsonOnly = rendered.warnings;
  }
  if (result.warnings && result.warnings.length) answer.warnings = result.warnings;
  return answer;
}

const SCAN_SCOPES = ["all", "page", "selection"];

function samePath(a, b) {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
}

// Scans the UI Kit in the Figma file open in the plugin; the bridge writes ui-kit-registry.json
// merge: keep the current registry (the Design System) and add/replace what this scan found —
// used after pushing a board of local components: `scan --scope page --merge`
export async function scanUiKit({ scope = "all", timeoutSec = 300, merge = false, ...options } = {}) {
  if (!SCAN_SCOPES.includes(scope)) return { ok: false, error: `scope phải là ${SCAN_SCOPES.join(" | ")}` };
  const token = options.token ?? readBridgeToken();
  if (!token) throw new Error("Chưa có bridge token. Hãy chạy `npm run bridge` trước (token được lưu vào .bridge-token).");
  const registryFile = options.registryFile || DEFAULT_REGISTRY_FILE;
  const base = merge && fs.existsSync(registryFile) ? JSON.parse(fs.readFileSync(registryFile, "utf8")) : null;

  let response;
  try {
    response = await requestScan(scope, { ...options, token });
  } catch (err) {
    throw new Error(`Không kết nối được Live Bridge (${err.cause?.code || err.message}). Hãy chạy \`npm run bridge\`.`);
  }
  if (!response.success) return { ok: false, error: response.error || `Bridge từ chối (${response.httpStatus})` };

  const outcome = await waitForRenderResult(response.requestId, { ...options, token, timeoutSec });
  if (outcome.status === "timeout") {
    return { ok: false, error: `Chưa quét xong sau ${timeoutSec}s — xem banner trên plugin; file lớn thì tăng --timeout` };
  }
  if (outcome.status !== "done") return { ok: false, error: `Không lấy được kết quả quét: ${outcome.error || outcome.status}` };
  const result = outcome.result || {};
  if (result.success === false) return { ok: false, error: `Plugin báo lỗi khi quét: ${result.error}` };

  const warnings = [...(result.warnings || [])];
  if (response.dispatched > 1) warnings.push(`${response.dispatched} plugin đang mở cùng lúc — mỗi plugin quét file của nó và ghi đè registry; chỉ mở plugin trong file UI Kit rồi quét lại`);
  if (result.count === 0) warnings.push("Không có component nào — kiểm tra plugin đang mở đúng file UI Kit (hoặc chọn scope khác)");
  if (result.path && !samePath(result.path, DEFAULT_REGISTRY_FILE)) {
    warnings.push(`Bridge lưu registry ở ${result.path} — chạy CLI trong thư mục đó hoặc thêm -r ${result.path}`);
  }
  const answer = { ok: true, components: result.count, pages: result.pages, file: result.path };
  if (base) {
    const written = result.path || registryFile;
    const scanned = JSON.parse(fs.readFileSync(written, "utf8"));
    const { registry, stats } = mergeRegistry(base, scanned);
    fs.writeFileSync(written, JSON.stringify(registry, null, 2), "utf8");
    answer.components = Object.keys(registry.components).length;
    answer.merged = stats;
  }
  if (warnings.length) answer.warnings = warnings;
  return answer;
}

// Figma files that have the plugin open — the names to pass as `file` when more than one is open
export async function openFiles(options = {}) {
  try {
    return { ok: true, files: await listOpenFiles(options) };
  } catch (err) {
    throw new Error(`Không kết nối được Live Bridge (${err.cause?.code || err.message}). Hãy chạy \`npm run bridge\`.`);
  }
}

export const DEFAULT_TOKENS_FILE = "ui-kit-tokens.json";

// Design tokens of the open Figma file (Variables with every mode, Paint/Text/Effect/Grid Styles, fonts, and
// a survey of the colors / radii / spacing / shadows / type the pages use) → ui-kit-tokens.json.
// Only counts come back: the agent reads the file for the part it needs.
export async function readTokens(options = {}) {
  const payload = { action: "read-tokens" };
  if (options.pages) payload.pages = options.pages;
  if (options.survey === false) payload.survey = false;
  const validation = validateLayout(payload);
  if (!validation.valid) return { ok: false, errors: validation.errors };
  const { result } = await runOnFigma(payload, { timeoutSec: 120, ...options });
  if (!result.success) return summarizeResult(result);
  if (!result.tokens) return { ok: false, error: "Plugin không trả về token — đóng và mở lại plugin để nạp bản mới" };

  const tokens = result.tokens;
  const file = options.output || DEFAULT_TOKENS_FILE;
  fs.writeFileSync(file, JSON.stringify(tokens, null, 2), "utf8");
  const answer = {
    ok: true,
    file,
    figmaFile: tokens.file,
    collections: tokens.collections.map(c => `${c.name} (${c.variables} biến, mode: ${c.modes.join("/")})`),
    variables: tokens.variables.length,
    paintStyles: tokens.paintStyles.length,
    textStyles: tokens.textStyles.length,
    effectStyles: tokens.effectStyles.length,
    gridStyles: tokens.gridStyles.length,
    fonts: Object.entries(tokens.fonts).map(([family, f]) => `${family}: ${f.used.join(", ")}${f.missing.length ? ` (THIẾU ${f.missing.join(", ")})` : ""}`),
    pages: tokens.pages.map(p => (p.surveyed ? `${p.name}: ${p.nodes} node${p.truncated ? " (cắt)" : ""}, ${p.colors.length} màu` : `${p.name}: bỏ qua`))
  };
  if (result.warnings && result.warnings.length) answer.warnings = result.warnings;
  return answer;
}

// Text layers of one component on a screen: [{ path, text, hidden }] — paths to use in "texts"
export async function listTexts(screenKey, nodeKey, options = {}) {
  const payload = { action: "list-texts", key: screenKey, node: nodeKey };
  const validation = validateLayout(payload);
  if (!validation.valid) return { ok: false, errors: validation.errors };
  const { result } = await runOnFigma(payload, options);
  if (!result.success) return summarizeResult(result);
  return { ok: true, screen: screenKey, node: nodeKey, texts: result.texts };
}

// Screen → PNG file, so the result can be looked at instead of only read back as structure
export async function snapshotScreen(target, options = {}) {
  const payload = { action: "snapshot" };
  if (target && /^\d+:\d+$/.test(target)) payload.targetNodeId = target;
  else if (target) payload.key = target;
  if (options.scale !== undefined) payload.scale = options.scale;
  const { result } = await runOnFigma(payload, options);
  if (!result.success) return summarizeResult(result);
  if (!result.image) return { ok: false, error: "Plugin không trả về ảnh — đóng và mở lại plugin để nạp bản mới" };

  const file = options.output || `${String(result.screenKey || result.screenId || "screen").replace(/[^\p{L}\p{N}_.-]+/gu, "-")}.png`;
  fs.writeFileSync(file, Buffer.from(result.image, "base64"));
  const answer = { ok: true, screen: result.screenKey || result.screenId, file, width: result.width, height: result.height, scale: result.scale };
  if (result.warnings && result.warnings.length) answer.warnings = result.warnings;
  return answer;
}

// Colors of a screen (key, node id, or the selection): how many layers use a Paint Style / Variable and how many still carry a raw color.
// options.link: also link the raw colors to the library Paint Styles of options.registry (the plugin does it after every push; this is for hand-made frames)
export async function colorsOfScreen(target, options = {}) {
  const payload = { action: options.link ? "link-colors" : "inspect-colors" };
  if (target && /^\d+:\d+$/.test(target)) payload.targetNodeId = target;
  else if (target) payload.key = target;
  const paintStyles = paintStyleSpecs(options.registry);
  if (paintStyles.length) payload.paintStyles = paintStyles;
  const validation = validateLayout(payload);
  if (!validation.valid) return { ok: false, errors: validation.errors };
  const { result } = await runOnFigma(payload, options);
  if (!result.success) return summarizeResult(result);
  const answer = { ok: true, screen: result.screenName, report: result.inspectionReport };
  if (result.linkedColors !== undefined) answer.linked = result.linkedColors;
  if (result.warnings && result.warnings.length) answer.warnings = result.warnings;
  return answer;
}

export async function listScreens(options = {}) {
  const { result } = await runOnFigma({ action: "list-screens" }, options);
  if (!result.success) return summarizeResult(result);
  return { ok: true, screens: result.screens.map(s => ({ key: s.key, name: s.name, page: s.page })) };
}

// Creates / updates local Text Styles in the open file: [{ name, family, style, size, lineHeight, letterSpacing? }]
export async function setTextStyles(styles, options = {}) {
  const payload = { action: "set-text-styles", styles };
  const validation = validateLayout(payload);
  if (!validation.valid) return { ok: false, errors: validation.errors };
  const { result } = await runOnFigma(payload, { timeoutSec: 120, ...options });
  if (!result.success) return summarizeResult(result);
  const report = result.styles || {};
  return { ok: !(report.failed && report.failed.length), created: report.created || [], updated: report.updated || [], ...(report.failed && report.failed.length ? { errors: report.failed } : {}) };
}

// Moves screens on the canvas by key: [{ key, x, y }] — no rebuild, just the new layout
export async function moveScreens(positions, options = {}) {
  const payload = { action: "set-positions", positions };
  const validation = validateLayout(payload);
  if (!validation.valid) return { ok: false, errors: validation.errors };
  const { result } = await runOnFigma(payload, { timeoutSec: 120, ...options });
  if (!result.success) return summarizeResult(result);
  return { ok: true, moved: result.moved, missing: result.missing, ...(result.warnings && result.warnings.length ? { warnings: result.warnings } : {}) };
}

// Removes one loose top-level node (leftover of a failed build) by id
export async function removeNode(nodeId, options = {}) {
  const payload = { action: "remove-node", targetNodeId: nodeId };
  const validation = validateLayout(payload);
  if (!validation.valid) return { ok: false, errors: validation.errors };
  const { result } = await runOnFigma(payload, options);
  if (!result.success) return summarizeResult(result);
  return { ok: true, removed: result.removed };
}

export async function deleteScreen(key, options = {}) {
  const { result } = await runOnFigma({ action: "delete-screen", key }, options);
  if (!result.success) return summarizeResult(result);
  return { ok: true, deleted: result.deleted.key, name: result.deleted.name };
}

export function searchComponents(registry, query, options = {}) {
  const results = searchRegistry(registry, query, options);
  return { ok: true, results: results.map(describeEntry) };
}
