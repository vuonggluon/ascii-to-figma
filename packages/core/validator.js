// ============================================================================
// ASCII-TO-FIGMA CORE: LAYOUT VALIDATOR (validator.js)
// Checks a Declarative Layout JSON (schema v2.0 tree, v1.0 flat, or a color
// action) before it reaches Figma. Errors block rendering; warnings flag layouts
// that will render but likely not as intended (e.g. HUG parent + FILL child).
// ============================================================================

import { EXPLICIT_KEY_PATTERN } from "./keys.js";

const SIZING_VALUES = new Set(["FIXED", "HUG", "FILL"]);
const CONTAINER_TYPES = new Set(["SCREEN", "CONTAINER", "ROW", "COLUMN", "FRAME", "STACK"]);
const DIRECTIONS = new Set(["HORIZONTAL", "VERTICAL"]);
const ALIGN_ITEMS = new Set(["START", "FLEX_START", "MIN", "CENTER", "END", "FLEX_END", "MAX", "BASELINE", "STRETCH"]);
const JUSTIFY_CONTENT = new Set(["START", "FLEX_START", "MIN", "CENTER", "END", "FLEX_END", "MAX", "SPACE_BETWEEN"]);
const ACTIONS = new Set(["inspect-colors", "link-colors", "list-screens", "delete-screen", "read-screen", "update-nodes", "snapshot", "list-texts", "set-links", "inspect-node", "set-connectors", "read-tokens", "remove-node", "set-positions", "set-text-styles"]);
const HEX_COLOR = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const NODE_ID = /^\d+:\d+$/;
const MAX_DEPTH = 40;
const MAX_KEY_LENGTH = 120;
const AXIS_LABEL = { horizontal: "ngang", vertical: "dọc" };

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isPositive = value => typeof value === "number" && Number.isFinite(value) && value > 0;

function describe(spec, index) {
  if (!isObject(spec)) return `[${index}]`;
  const label = spec.name || spec.componentName || spec.type || "node";
  return `[${index}] "${label}"`;
}

function nodeKind(spec) {
  const type = typeof spec.type === "string" ? spec.type.toUpperCase() : undefined;
  if (type === "TEXT") return "text";
  if (spec.componentName !== undefined || type === "INSTANCE") return "instance";
  return "container";
}

function isHorizontalContainer(spec) {
  const type = typeof spec.type === "string" ? spec.type.toUpperCase() : undefined;
  return spec.direction ? spec.direction === "HORIZONTAL" : type === "ROW";
}

// Effective sizing the plugin gives a container frame (FIXED needs a size, default is HUG)
function containerSizing(spec) {
  const sizing = isObject(spec.sizing) ? spec.sizing : {};
  const axis = (mode, size) => (mode === "FIXED" && isPositive(size) ? "FIXED" : mode === "FILL" ? "FILL" : "HUG");
  return { horizontal: axis(sizing.horizontal, sizing.width), vertical: axis(sizing.vertical, sizing.height) };
}

// Children sizing after applying the parent's alignItems: "STRETCH" default
function childSizing(child, stretchAxis) {
  const sizing = isObject(child.sizing) ? { ...child.sizing } : {};
  if (stretchAxis && !sizing[stretchAxis]) sizing[stretchAxis] = "FILL";
  return sizing;
}

// Shared with the plugin (figma-plugin/code.js keeps an equivalent copy)
export function findFillConflicts(parentName, parentSizing, isHorizontal, children, stretchAxis) {
  const messages = [];
  const validChildren = children.filter(isObject);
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

function validateSizing(sizing, path, report) {
  if (sizing === undefined) return;
  if (!isObject(sizing)) {
    report.error(`${path}.sizing phải là object { horizontal, vertical, width?, height? }`);
    return;
  }
  for (const axis of ["horizontal", "vertical"]) {
    const mode = sizing[axis];
    if (mode === undefined) continue;
    if (!SIZING_VALUES.has(mode)) {
      report.error(`${path}.sizing.${axis} = ${JSON.stringify(mode)} không hợp lệ (FIXED | HUG | FILL)`);
      continue;
    }
    const sizeKey = axis === "horizontal" ? "width" : "height";
    if (mode === "FIXED" && !isPositive(sizing[sizeKey])) {
      report.warning(`${path}: sizing.${axis} = FIXED nhưng thiếu sizing.${sizeKey} > 0`);
    }
  }
  for (const key of ["width", "height"]) {
    if (sizing[key] !== undefined && !isPositive(sizing[key])) report.error(`${path}.sizing.${key} phải là số > 0`);
  }
}

function validatePadding(padding, path, report) {
  if (padding === undefined) return;
  const ok = (typeof padding === "number" && Number.isFinite(padding)) ||
    (Array.isArray(padding) && padding.length >= 1 && padding.length <= 4 && padding.every(v => typeof v === "number" && Number.isFinite(v)));
  if (!ok) report.error(`${path}.padding phải là số hoặc mảng 1–4 số [top, right, bottom, left]`);
}

function validateColor(value, path, report) {
  if (value !== undefined && !(typeof value === "string" && HEX_COLOR.test(value))) {
    report.error(`${path} = ${JSON.stringify(value)} không phải màu hex (#RRGGBB, hoặc #RRGGBBAA khi cần độ trong suốt)`);
  }
}

function validateContainerProps(spec, path, report) {
  if (spec.direction !== undefined && !DIRECTIONS.has(spec.direction)) {
    report.error(`${path}.direction phải là HORIZONTAL hoặc VERTICAL`);
  }
  if (spec.gap !== undefined && !(typeof spec.gap === "number" && Number.isFinite(spec.gap))) {
    report.error(`${path}.gap phải là số`);
  }
  if (spec.alignItems !== undefined && !ALIGN_ITEMS.has(spec.alignItems)) {
    report.error(`${path}.alignItems ${JSON.stringify(spec.alignItems)} không hợp lệ (${[...ALIGN_ITEMS].join(" | ")})`);
  }
  if (spec.justifyContent !== undefined && !JUSTIFY_CONTENT.has(spec.justifyContent)) {
    report.error(`${path}.justifyContent ${JSON.stringify(spec.justifyContent)} không hợp lệ (${[...JUSTIFY_CONTENT].join(" | ")})`);
  }
  if (spec.alignItems === "BASELINE" && !isHorizontalContainer(spec)) {
    report.warning(`${path}: alignItems BASELINE chỉ có tác dụng với container HORIZONTAL`);
  }
  validatePadding(spec.padding, path, report);
  const radius = spec.cornerRadius;
  if (radius !== undefined && !(typeof radius === "number" && Number.isFinite(radius) && radius >= 0) &&
    !(Array.isArray(radius) && radius.length === 4 && radius.every(v => typeof v === "number" && Number.isFinite(v) && v >= 0))) {
    report.error(`${path}.cornerRadius phải là số ≥ 0 hoặc [trên-trái, trên-phải, dưới-phải, dưới-trái]`);
  }
  validateColor(spec.bg, `${path}.bg`, report);
  validateColor(spec.strokeColor, `${path}.strokeColor`, report);
  if (spec.shadow !== undefined) {
    if (!isObject(spec.shadow)) report.error(`${path}.shadow phải là {x, y, blur, spread?, color}`);
    else {
      for (const field of ["x", "y", "blur", "spread"]) {
        if (spec.shadow[field] !== undefined && !Number.isFinite(spec.shadow[field])) report.error(`${path}.shadow.${field} phải là số`);
      }
      validateColor(spec.shadow.color, `${path}.shadow.color`, report);
      if (spec.shadow.color === undefined) report.error(`${path}.shadow cần "color" (#RRGGBB hoặc #RRGGBBAA)`);
    }
  }
  if (spec.clipsContent !== undefined && typeof spec.clipsContent !== "boolean") {
    report.error(`${path}.clipsContent phải là true/false`);
  }
}

const REMOVED_TEXT_FIELDS = ["textOverrides", "labels", "segments"];

// texts: { "<layer path>": "text" } — null (update-nodes only) puts the component's own text back
function validateTexts(texts, path, report, { allowNull = false } = {}) {
  if (texts === undefined) return;
  if (!isObject(texts)) return report.error(`${path}.texts phải là object { "<tên layer>": "nội dung" }`);
  for (const [layer, value] of Object.entries(texts)) {
    if (!layer.trim()) report.error(`${path}.texts: tên layer rỗng`);
    const ok = typeof value === "string" || typeof value === "number" || (allowNull && value === null);
    if (!ok) report.error(`${path}.texts["${layer}"] phải là chuỗi${allowNull ? " (hoặc null để trả về chữ gốc)" : ""}`);
  }
}

function validateInstance(spec, path, report) {
  if (spec.componentName !== undefined && (typeof spec.componentName !== "string" || !spec.componentName.trim())) {
    report.error(`${path}.componentName phải là chuỗi khác rỗng`);
  }
  if (!spec.componentName && !spec.nodeId && !spec.componentKey) {
    report.error(`${path}: INSTANCE cần componentName, nodeId hoặc componentKey`);
  }
  if (spec.nodeId !== undefined && !(typeof spec.nodeId === "string" && NODE_ID.test(spec.nodeId))) {
    report.warning(`${path}.nodeId ${JSON.stringify(spec.nodeId)} không đúng dạng "123:456"`);
  }
  if (spec.properties !== undefined && !isObject(spec.properties)) {
    report.error(`${path}.properties phải là object`);
  }
  if (spec.variant !== undefined) {
    report.warning(`${path}.variant không được dùng — đưa variant vào properties (vd "properties": { "Size": "Large" })`);
  }
  validateTexts(spec.texts, path, report);
  validateColor(spec.tint, `${path}.tint`, report);
  for (const key of REMOVED_TEXT_FIELDS) {
    if (spec[key] !== undefined) report.error(`${path}.${key} đã bỏ (ghi theo thứ tự layer) — dùng "texts": { "<tên layer>": "nội dung" }, tên layer xem bằng \`a2f search\``);
  }
  if (Array.isArray(spec.children) && spec.children.length > 0) {
    report.warning(`${path}: component instance không nhận "children" — phần này sẽ bị bỏ qua`);
  }
}

function validateText(spec, path, report) {
  const text = spec.text ?? spec.characters;
  if (typeof text !== "string" && typeof text !== "number") report.error(`${path}: TEXT cần "text"`);
  if (spec.fontSize !== undefined && !isPositive(spec.fontSize)) report.error(`${path}.fontSize phải là số > 0`);
  validateColor(spec.color, `${path}.color`, report);
  if (spec.textStyle !== undefined) {
    if (typeof spec.textStyle !== "string" || !spec.textStyle.trim()) report.error(`${path}.textStyle phải là tên text style (vd "Caption large/Medium")`);
    else if (spec.fontSize !== undefined || spec.fontWeight !== undefined) {
      report.warning(`${path}: có "textStyle" nên fontSize/fontWeight bị bỏ qua — text style quyết định font, cỡ và line-height`);
    }
  }
  if (spec.textStyleKey !== undefined && (typeof spec.textStyleKey !== "string" || !spec.textStyleKey.trim())) {
    report.error(`${path}.textStyleKey phải là key của text style (chuỗi)`);
  }
}

function validateNodeKey(spec, path, report) {
  if (spec.key === undefined) return;
  if (typeof spec.key !== "string" || !spec.key.trim() || spec.key.length > MAX_KEY_LENGTH || /[\r\n]/.test(spec.key)) {
    report.error(`${path}.key phải là chuỗi một dòng, 1–${MAX_KEY_LENGTH} ký tự`);
  }
}

// Explicit keys identify a node among its siblings: they must be unique there
function validateSiblingKeys(children, path, report) {
  const seen = new Set();
  for (const child of children) {
    if (!isObject(child) || typeof child.key !== "string") continue;
    if (seen.has(child.key)) report.error(`${path}: key "${child.key}" bị trùng giữa các node cùng cấp`);
    seen.add(child.key);
  }
}

// "toggle": "Name" | { name, default } — visibility bound to a boolean property of the enclosing component
function validateToggle(spec, path, insideComponent, report) {
  if (spec.toggle === undefined) return;
  const toggle = spec.toggle;
  const ok = (typeof toggle === "string" && toggle.trim()) ||
    (isObject(toggle) && typeof toggle.name === "string" && toggle.name.trim() && (toggle.default === undefined || typeof toggle.default === "boolean"));
  if (!ok) return report.error(`${path}.toggle phải là tên property (chuỗi) hoặc { "name": "...", "default": true|false }`);
  if (!insideComponent) report.warning(`${path}: "toggle" chỉ có tác dụng với layer nằm trong một container "component": true → bị bỏ qua`);
}

// "position": "ABSOLUTE" + x/y: floats over its auto-layout parent; it cannot FILL
function validatePosition(spec, path, report) {
  if (spec.position === undefined) return;
  const position = typeof spec.position === "string" ? spec.position.toUpperCase() : "";
  if (position !== "ABSOLUTE" && position !== "AUTO") return report.error(`${path}.position phải là "ABSOLUTE" hoặc "AUTO"`);
  for (const axis of ["x", "y"]) {
    if (spec[axis] !== undefined && !(typeof spec[axis] === "number" && Number.isFinite(spec[axis]))) report.error(`${path}.${axis} phải là số`);
  }
  const sizing = isObject(spec.sizing) ? spec.sizing : {};
  if (position === "ABSOLUTE" && (sizing.horizontal === "FILL" || sizing.vertical === "FILL")) {
    report.warning(`${path}: layer "position": "ABSOLUTE" không FILL được — dùng FIXED với width/height`);
  }
}

function validateTreeNode(spec, path, depth, report, insideComponent = false) {
  if (!isObject(spec)) {
    report.error(`${path}: node phải là object`);
    return;
  }
  if (depth > MAX_DEPTH) {
    report.error(`${path}: cây lồng quá sâu (> ${MAX_DEPTH} cấp)`);
    return;
  }
  const kind = nodeKind(spec);
  const type = typeof spec.type === "string" ? spec.type.toUpperCase() : undefined;
  validateSizing(spec.sizing, path, report);
  validateNodeKey(spec, path, report);
  validateToggle(spec, path, insideComponent, report);
  validatePosition(spec, path, report);

  if (kind === "text") return validateText(spec, path, report);
  if (kind === "instance") return validateInstance(spec, path, report);

  if (type && !CONTAINER_TYPES.has(type)) {
    report.warning(`${path}: type "${spec.type}" không được hỗ trợ → sẽ dựng như CONTAINER`);
  }
  validateContainerProps(spec, path, report);
  if (spec.component !== undefined && typeof spec.component !== "boolean") {
    report.error(`${path}.component phải là true/false`);
  }
  const isComponent = spec.component === true;
  if (isComponent && insideComponent) report.warning(`${path}: component không lồng được trong component khác → sẽ dựng như frame`);
  if (isComponent && !insideComponent && !(typeof spec.name === "string" && spec.name.trim())) {
    report.warning(`${path}: component nên có "name" — đó là tên dùng trong ASCII ([Tên component: …])`);
  }

  if (spec.children === undefined || (Array.isArray(spec.children) && spec.children.length === 0)) {
    // An empty frame with a fill or stroke is a shape (chart bar, divider, swatch); only invisible ones are suspicious
    if (!spec.bg && !spec.strokeColor) report.warning(`${path}: container không có children → frame rỗng`);
    return;
  }
  if (!Array.isArray(spec.children)) {
    report.error(`${path}.children phải là mảng`);
    return;
  }

  const horizontal = isHorizontalContainer(spec);
  const stretchAxis = spec.alignItems === "STRETCH" ? (horizontal ? "vertical" : "horizontal") : null;
  validateSiblingKeys(spec.children, path, report);
  for (const message of findFillConflicts(spec.name || path, containerSizing(spec), horizontal, spec.children, stretchAxis)) {
    report.warning(`${path}: ${message}`);
  }
  spec.children.forEach((child, index) => validateTreeNode(child, `${path} > ${describe(child, index)}`, depth + 1, report, insideComponent || isComponent));
}

function validateScreen(screen, report, { requireSize }) {
  if (screen === undefined) return;
  if (!isObject(screen)) {
    report.error(`screen phải là object`);
    return;
  }
  const isSection = String(screen.type || "").toUpperCase() === "SECTION";
  for (const key of ["width", "height"]) {
    if (isSection && key === "height" && screen.height === undefined) continue; // a section grows around its content
    const hug = key === "height" && typeof screen.height === "string" && screen.height.toUpperCase() === "HUG";
    if (screen[key] !== undefined && !isPositive(screen[key]) && !hug) report.error(`screen.${key} phải là số > 0${key === "height" ? ' (hoặc "HUG": cao theo nội dung)' : ""}`);
    else if (requireSize && screen[key] === undefined) report.warning(`screen.${key} chưa có → dùng mặc định`);
  }
  validateColor(screen.bg, "screen.bg", report);
  if (screen.type !== undefined && !["FRAME", "SECTION"].includes(String(screen.type).toUpperCase())) {
    report.error(`screen.type phải là "FRAME" (mặc định) hoặc "SECTION"`);
  }
  for (const flag of ["linkColors", "linkTextStyles", "restack", "reposition"]) {
    if (screen[flag] !== undefined && typeof screen[flag] !== "boolean") report.error(`screen.${flag} phải là true/false`);
  }
  if (screen.layoutMode !== undefined && !["NONE", "HORIZONTAL", "VERTICAL"].includes(screen.layoutMode)) {
    report.error(`screen.layoutMode phải là NONE | HORIZONTAL | VERTICAL`);
  }
  if (screen.targetNodeId !== undefined && !(typeof screen.targetNodeId === "string" && NODE_ID.test(screen.targetNodeId))) {
    report.error(`screen.targetNodeId ${JSON.stringify(screen.targetNodeId)} không đúng dạng "123:456"`);
  }
  if (screen.target !== undefined && screen.target !== "selection") {
    report.error(`screen.target chỉ nhận giá trị "selection"`);
  }
  if (screen.key !== undefined && !(typeof screen.key === "string" && EXPLICIT_KEY_PATTERN.test(screen.key))) {
    report.error(`screen.key ${JSON.stringify(screen.key)} không hợp lệ (chữ, số, "_", "-", "." — tối đa 64 ký tự)`);
  }

  validatePadding(screen.padding, "screen", report);
}

// update-nodes: { key: screenKey, set: [{ key: "<node key or path>", ...fields to change }] }
function validateUpdateSet(payload, report) {
  if (payload.key === undefined) report.error(`update-nodes cần "key" của màn hình`);
  if (!Array.isArray(payload.set) || payload.set.length === 0) {
    report.error(`update-nodes cần "set": mảng [{ key, ...thay đổi }]`);
    return;
  }
  payload.set.forEach((entry, index) => {
    const path = `set[${index}]`;
    if (!isObject(entry)) return report.error(`${path} phải là object`);
    if (typeof entry.key !== "string" || !entry.key.trim()) report.error(`${path}.key phải là key (hoặc đường dẫn key) của node`);
    if (Object.keys(entry).length < 2) report.error(`${path}: không có thay đổi nào ngoài "key"`);
    if ("children" in entry) report.error(`${path}: update-nodes không đổi "children" — đẩy lại cả layout để đổi cấu trúc`);
    if (entry.properties !== undefined && !isObject(entry.properties)) report.error(`${path}.properties phải là object`);
    validateTexts(entry.texts, path, report, { allowNull: true });
    for (const key of REMOVED_TEXT_FIELDS) {
      if (entry[key] !== undefined) report.error(`${path}.${key} đã bỏ — dùng "texts"`);
    }
    if (entry.sizing !== undefined) validateSizing(entry.sizing, path, report);
    for (const color of ["bg", "strokeColor", "color"]) {
      if (entry[color] !== undefined && entry[color] !== null) validateColor(entry[color], `${path}.${color}`, report);
    }
  });
}

function validateLinks(payload, report) {
  const list = (name, need) => {
    if (payload[name] === undefined) return [];
    if (!Array.isArray(payload[name])) { report.error(`${name} phải là mảng`); return []; }
    payload[name].forEach((entry, i) => {
      if (!isObject(entry)) return report.error(`${name}[${i}] phải là object`);
      for (const field of need) {
        if (typeof entry[field] !== "string" || !entry[field]) report.error(`${name}[${i}] cần "${field}"`);
      }
    });
    return payload[name];
  };
  list("links", ["screen"]).forEach((entry, i) => {
    if (entry.action === "back" || entry.action === "none") return; // "none": no interaction on that layer (removes the one it has)
    if (typeof entry.to !== "string" || !entry.to) report.error(`links[${i}] cần "to" (key màn hình đích) hoặc action "back" / "none"`);
  });
  list("hyperlinks", ["screen", "node", "to"]);
  list("starts", ["screen"]);
}

export function validateLayout(payload) {
  const errors = [];
  const warnings = [];
  const report = { error: m => errors.push(m), warning: m => warnings.push(m) };
  const done = schema => ({ valid: errors.length === 0, schema, errors, warnings });

  if (!isObject(payload)) {
    report.error("Payload phải là object JSON");
    return done(null);
  }

  if (payload.paintStyles !== undefined) {
    if (!Array.isArray(payload.paintStyles) || !payload.paintStyles.every(st => isObject(st) && typeof st.key === "string" && st.key && typeof st.name === "string")) {
      report.error(`paintStyles phải là mảng {name, key, hex} (Paint Style của thư viện)`);
    }
  }

  if (payload.action !== undefined) {
    if (!ACTIONS.has(payload.action)) report.error(`action ${JSON.stringify(payload.action)} không hỗ trợ (${[...ACTIONS].join(" | ")})`);
    if (payload.targetNodeId !== undefined && !NODE_ID.test(String(payload.targetNodeId))) {
      report.error(`targetNodeId ${JSON.stringify(payload.targetNodeId)} không đúng dạng "123:456"`);
    }
    if (payload.key !== undefined && !(typeof payload.key === "string" && EXPLICIT_KEY_PATTERN.test(payload.key))) {
      report.error(`key ${JSON.stringify(payload.key)} không hợp lệ`);
    }
    if (payload.action === "delete-screen" && payload.key === undefined) report.error(`delete-screen cần "key"`);
    if (payload.action === "set-positions") {
      if (!Array.isArray(payload.positions) || !payload.positions.every(p => isObject(p) && typeof p.key === "string" && Number.isFinite(p.x) && Number.isFinite(p.y))) {
        report.error(`set-positions cần "positions": [{ key, x, y }]`);
      }
    }
    if (payload.action === "set-text-styles") {
      const ok = Array.isArray(payload.styles) && payload.styles.length > 0 && payload.styles.every(st => isObject(st) && typeof st.name === "string" && st.name && typeof st.family === "string" && typeof st.style === "string" && Number.isFinite(st.size) && Number.isFinite(st.lineHeight));
      if (!ok) report.error(`set-text-styles cần "styles": [{ name, family, style, size, lineHeight }]`);
    }
    if (payload.action === "remove-node" && payload.targetNodeId === undefined) report.error(`remove-node cần "targetNodeId"`);
    if (payload.action === "list-texts" && (payload.key === undefined || typeof payload.node !== "string" || !payload.node)) {
      report.error(`list-texts cần "key" (màn hình) và "node" (key của component)`);
    }
    if (payload.action === "inspect-node" && payload.detail !== undefined && typeof payload.detail !== "boolean") report.error(`detail phải là true/false`);
    if (payload.action === "read-tokens") {
      if (payload.pages !== undefined && !(Array.isArray(payload.pages) && payload.pages.every(p => typeof p === "string" && p))) {
        report.error(`pages phải là mảng tên trang (chuỗi)`);
      }
      if (payload.survey !== undefined && typeof payload.survey !== "boolean") report.error(`survey phải là true/false`);
    }
    if (payload.action === "update-nodes") validateUpdateSet(payload, report);
    if (payload.action === "set-links") validateLinks(payload, report);
    if (payload.action === "set-connectors") {
      if (payload.adopt !== undefined) {
        if (typeof payload.adopt !== "string" || !NODE_ID.test(payload.adopt)) report.error(`adopt phải là id "123:456" của một connector`);
      } else if (typeof payload.template !== "string" || !NODE_ID.test(payload.template)) report.error(`set-connectors cần "template" (id "123:456" của connector mẫu)`);
      validateLinks({ links: payload.connectors }, report);
      const weights = [payload.strokeWeight, ...(Array.isArray(payload.connectors) ? payload.connectors.map(c => isObject(c) ? c.strokeWeight : undefined) : [])];
      if (weights.some(w => w !== undefined && !(Number.isFinite(w) && w > 0))) report.error(`strokeWeight phải là số > 0`);
    }
    if (payload.scale !== undefined && !(typeof payload.scale === "number" && payload.scale > 0 && payload.scale <= 4)) {
      report.error(`scale ${JSON.stringify(payload.scale)} phải là số trong (0, 4]`);
    }
    const needsTarget = ["read-screen", "snapshot", "inspect-colors", "link-colors"].includes(payload.action);
    if (needsTarget && payload.targetNodeId === undefined && payload.key === undefined) {
      report.warning(`Không có key/targetNodeId → plugin dùng frame đang được chọn`);
    }
    return done("action");
  }

  if (payload.mode !== undefined && payload.mode !== "patch") {
    report.error(`mode chỉ nhận giá trị "patch" (chỉ thêm/cập nhật, không xoá node cũ)`);
  }

  const tree = payload.layout ?? payload.tree;
  if (tree !== undefined) {
    validateScreen(payload.screen, report, { requireSize: true });
    if (!isObject(tree)) {
      report.error(`layout phải là object`);
      return done("2.0");
    }
    const treeType = typeof tree.type === "string" ? tree.type.toUpperCase() : undefined;
    if (treeType === "SCREEN" || tree.isRootContainer) {
      validateContainerProps(tree, "layout", report);
      if (!Array.isArray(tree.children)) {
        report.error(`layout.children phải là mảng`);
      } else {
        validateSiblingKeys(tree.children, "layout", report);
        const screen = isObject(payload.screen) ? payload.screen : {};
        const horizontal = screen.layoutMode === "HORIZONTAL" || tree.direction === "HORIZONTAL";
        const stretchAxis = tree.alignItems === "STRETCH" ? (horizontal ? "vertical" : "horizontal") : null;
        for (const message of findFillConflicts("SCREEN", { horizontal: "FIXED", vertical: "FIXED" }, horizontal, tree.children, stretchAxis)) {
          report.warning(`layout: ${message}`);
        }
        // A section has no auto layout: its direct children cannot FILL (they are stacked by padding/gap)
        if (String(screen.type || "").toUpperCase() === "SECTION") {
          const filling = tree.children.filter(child => isObject(child) && (childSizing(child, stretchAxis).horizontal === "FILL" || childSizing(child, stretchAxis).vertical === "FILL"));
          if (filling.length) {
            report.warning(`layout: screen là SECTION (không có auto layout) nên con trực tiếp không FILL được: ${filling.slice(0, 3).map((c, i) => describe(c, i)).join(", ")} — dùng width/height FIXED`);
          }
        }
        tree.children.forEach((child, index) => validateTreeNode(child, `layout > ${describe(child, index)}`, 1, report));
      }
    } else {
      validateTreeNode(tree, "layout", 0, report);
    }
    return done("2.0");
  }

  if (payload.instances !== undefined) {
    validateScreen(payload.screen, report, { requireSize: true });
    if (!Array.isArray(payload.instances)) {
      report.error(`instances phải là mảng`);
      return done("1.0");
    }
    validateSiblingKeys(payload.instances, "instances", report);
    payload.instances.forEach((item, index) => {
      const path = `instances > ${describe(item, index)}`;
      if (!isObject(item)) return report.error(`${path}: phải là object`);
      validateNodeKey(item, path, report);
      for (const key of ["x", "y"]) {
        if (item[key] !== undefined && !(typeof item[key] === "number" && Number.isFinite(item[key]))) report.error(`${path}.${key} phải là số`);
        else if (item[key] === undefined) report.warning(`${path}: thiếu ${key} → đặt tại 0`);
      }
      for (const key of ["width", "height"]) {
        if (item[key] !== undefined && !isPositive(item[key])) report.error(`${path}.${key} phải là số > 0`);
      }
      if (nodeKind(item) === "text") validateText(item, path, report);
      else validateInstance(item, path, report);
    });
    return done("1.0");
  }

  report.error(`Payload cần "layout" (schema v2.0), "instances" (schema v1.0) hoặc "action"`);
  return done(null);
}
