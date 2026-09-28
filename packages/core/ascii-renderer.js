// ============================================================================
// ASCII-TO-FIGMA CORE: ASCII RENDERER (ascii-renderer.js)
// Draws a Declarative Layout JSON back as an ASCII wireframe in the syntax the
// parser reads, so a screen can go Figma → JSON → ASCII → (edit) → JSON → Figma:
//   - containers become boxes titled "Name #key", rows become items on one line;
//   - components become [Component#key: Prop: Value | text.<layer>: Text | ...] tags;
//   - keys are written only when they differ from what the parser would derive.
// ASCII is a structural view: sizes, gaps, colors and complex props (arrays,
// objects) stay in the JSON — the renderer reports what it could not express.
// ============================================================================

import { explicitKeyMask, specKind, EXPLICIT_KEY_PATTERN } from "./keys.js";

const GAP = 2;
const MIN_WIDTH = 100;
// --compact: at most this many props per tag, values cut to this length (human preview only)
const COMPACT_PROPS = 2;
const COMPACT_VALUE = 24;
const TAG_NAME_PATTERN = /^[\p{L}_][\p{L}\p{N}_.\-\/ ]*$/u;

const upper = value => (typeof value === "string" ? value.toUpperCase() : "");
const isHorizontal = spec => (spec.direction ? spec.direction === "HORIZONTAL" : upper(spec.type) === "ROW");
const fillsWidth = spec => Boolean(spec.sizing && spec.sizing.horizontal === "FILL");
const pad = (text, width) => text + " ".repeat(Math.max(0, width - text.length));

function sanitize(text) {
  return String(text).replace(/\s+/g, " ").replace(/\[/g, "(").replace(/\]/g, ")").replace(/\|/g, "¦").trim();
}

class Renderer {
  constructor({ compact = false, showKeys = false } = {}) {
    this.warnings = [];
    this.compact = compact;
    this.showKeys = showKeys;
  }

  warn(message) {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }

  keySuffix(spec, emitKey, label) {
    if (!emitKey) return "";
    if (EXPLICIT_KEY_PATTERN.test(spec.key)) return `#${spec.key}`;
    this.warn(`${label}: key "${spec.key}" không viết được trong ASCII — sửa JSON (không sửa ASCII) để giữ đúng node trên Figma`);
    return "";
  }

  tag(spec, emitKey) {
    const name = String(spec.componentName || spec.nodeId || "Component");
    if (!TAG_NAME_PATTERN.test(name)) this.warn(`"${name}": tên component có ký tự không dùng được trong tag ASCII`);
    const safeName = name.replace(/[^\p{L}\p{N}_.\-\/ ]/gu, " ").replace(/\s+/g, " ").trim() || "Component";
    const props = [];
    for (const [key, value] of Object.entries(spec.properties || {})) {
      if (value !== null && typeof value === "object") {
        this.warn(`"${name}".${key}: giá trị dạng object/mảng chỉ giữ được trong JSON`);
        continue;
      }
      props.push(`${sanitize(key)}: ${sanitize(value)}`);
    }
    for (const [path, value] of Object.entries(spec.texts || {})) {
      if (value === null || typeof value === "object") continue;
      props.push(`text.${sanitize(path).replace(/:/g, "-")}: ${sanitize(value)}`);
    }
    if (spec.isFallback) this.warn(`"${name}": isFallback chỉ giữ được trong JSON`);
    let shown = props;
    if (this.compact) {
      shown = props.slice(0, COMPACT_PROPS).map(p => (p.length > COMPACT_VALUE ? `${p.slice(0, COMPACT_VALUE - 1)}…` : p));
      if (props.length > COMPACT_PROPS) shown.push("…");
    }
    return `[${safeName}${this.keySuffix(spec, emitKey, `"${name}"`)}${shown.length ? `: ${shown.join(" | ")}` : ""}]`;
  }

  // Containers are drawn as boxes, except unnamed rows (items on one line)
  drawsBox(spec, emitKey) {
    return specKind(spec) === "container" && !(upper(spec.type) === "ROW" && !spec.name && !emitKey);
  }

  title(spec, emitKey) {
    const label = spec.name ? sanitize(spec.name).replace(/#/g, "") : "";
    return [label, this.keySuffix(spec, emitKey, `"${spec.name || "container"}"`)].filter(Boolean).join(" ");
  }

  // showKeys: every key is written (the agent can then address any node); otherwise only non-derived ones
  childKeys(children) {
    const explicit = explicitKeyMask(children);
    if (!this.showKeys) return explicit;
    // Unnamed rows stay inline (no box just to show a derived key)
    return children.map((child, i) => {
      if (!child || typeof child.key !== "string" || !child.key) return false;
      const inlineRow = specKind(child) === "container" && upper(child.type) === "ROW" && !child.name;
      return inlineRow ? explicit[i] : true;
    });
  }

  measure(spec, emitKey) {
    const kind = specKind(spec);
    if (kind === "text") return sanitize(spec.text ?? spec.characters ?? "").length;
    if (kind === "instance") return this.tag(spec, emitKey).length;
    const children = Array.isArray(spec.children) ? spec.children : [];
    const keys = this.childKeys(children);
    const sizes = children.map((child, i) => this.measure(child, keys[i]));
    const content = isHorizontal(spec)
      ? sizes.reduce((sum, w) => sum + w, 0) + GAP * Math.max(sizes.length - 1, 0)
      : Math.max(0, ...sizes);
    if (!this.drawsBox(spec, emitKey)) return content;
    const title = this.title(spec, emitKey);
    return Math.max(content + 4, title ? title.length + 7 : 4);
  }

  // Renders a node into lines of exactly `width` characters
  render(spec, width, emitKey) {
    const kind = specKind(spec);
    if (kind === "text") return [pad(sanitize(spec.text ?? spec.characters ?? ""), width)];
    if (kind === "instance") return [pad(this.tag(spec, emitKey), width)];

    const children = Array.isArray(spec.children) ? spec.children : [];
    if (!this.drawsBox(spec, emitKey)) return this.renderContent(spec, children, width);

    const title = this.title(spec, emitKey);
    const top = title ? `+-- ${title} ${"-".repeat(width - 6 - title.length)}+` : `+${"-".repeat(width - 2)}+`;
    const inner = this.renderContent(spec, children, width - 4);
    const body = (inner.length ? inner : [" ".repeat(width - 4)]).map(line => `| ${line} |`);
    return [top, ...body, `+${"-".repeat(width - 2)}+`];
  }

  renderContent(spec, children, width) {
    const keys = this.childKeys(children);
    if (isHorizontal(spec)) return this.renderRow(spec, children, keys, width);

    const lines = [];
    children.forEach((child, i) => {
      const min = this.measure(child, keys[i]);
      // Boxes keep their own width unless they fill the parent
      const childWidth = this.drawsBox(child, keys[i]) && !fillsWidth(child) ? Math.min(width, min) : width;
      for (const line of this.render(child, Math.max(childWidth, min), keys[i])) lines.push(pad(line, width));
    });
    return lines;
  }

  renderRow(spec, children, keys, width) {
    const widths = children.map((child, i) => this.measure(child, keys[i]));
    let leftover = width - widths.reduce((sum, w) => sum + w, 0) - GAP * Math.max(children.length - 1, 0);
    const gaps = children.map((_, i) => (i === 0 ? 0 : GAP));

    const growable = children.map((child, i) => (this.drawsBox(child, keys[i]) && fillsWidth(child) ? i : -1)).filter(i => i >= 0);
    if (leftover > 0 && growable.length > 0) {
      growable.forEach((index, n) => {
        const share = Math.floor(leftover / growable.length) + (n < leftover % growable.length ? 1 : 0);
        widths[index] += share;
      });
      leftover = 0;
    } else if (leftover > 0 && spec.justifyContent === "SPACE_BETWEEN" && children.length > 1) {
      for (let i = 1; i < children.length; i++) {
        gaps[i] += Math.floor(leftover / (children.length - 1)) + (i - 1 < leftover % (children.length - 1) ? 1 : 0);
      }
      leftover = 0;
    }

    const blocks = children.map((child, i) => this.render(child, widths[i], keys[i]));
    const height = Math.max(1, ...blocks.map(b => b.length));
    const lines = [];
    for (let row = 0; row < height; row++) {
      let line = "";
      blocks.forEach((block, i) => {
        line += " ".repeat(gaps[i]) + (block[row] ?? " ".repeat(widths[i]));
      });
      lines.push(pad(line, width));
    }
    return lines;
  }
}

function renderFlat(layout, renderer) {
  // Keys are derived over the whole instance list (as the plugin does), not per drawn row
  const all = (layout.instances || []).filter(i => i && typeof i === "object");
  const explicit = renderer.showKeys ? all.map(() => true) : explicitKeyMask(all);
  const items = all.map((item, i) => (explicit[i] ? item : { ...item, key: undefined }));
  const sorted = items.slice().sort((a, b) => (a.y || 0) - (b.y || 0) || (a.x || 0) - (b.x || 0));
  const rows = [];
  for (const item of sorted) {
    const last = rows[rows.length - 1];
    const top = item.y || 0;
    if (last && top < last.bottom) {
      last.items.push(item);
      last.bottom = Math.max(last.bottom, top + (item.height || 24));
    } else {
      rows.push({ bottom: top + (item.height || 24), items: [item] });
    }
  }
  const children = rows.map(row => (row.items.length === 1 ? row.items[0] : { type: "ROW", children: row.items.sort((a, b) => (a.x || 0) - (b.x || 0)) }));
  const screen = layout.screen || {};
  return { type: "CONTAINER", name: screen.name, key: screen.key, direction: "VERTICAL", children };
}

export function renderAscii(layout, { width = MIN_WIDTH, compact = false, showKeys = false } = {}) {
  const renderer = new Renderer({ compact, showKeys });
  if (compact) renderer.warn("Bản ASCII rút gọn chỉ để xem — không dùng để biên dịch lại (đã cắt bớt property)");
  const screen = (layout && layout.screen) || {};
  let root;

  if (layout && Array.isArray(layout.instances)) {
    root = renderFlat(layout, renderer);
    renderer.warn("Layout v1.0 (tọa độ tuyệt đối) chỉ được vẽ lại theo hàng; vị trí chính xác nằm trong JSON");
  } else {
    const tree = (layout && (layout.layout || layout.tree)) || {};
    const isScreenTree = upper(tree.type) === "SCREEN" || tree.isRootContainer;
    const children = isScreenTree ? (tree.children || []) : [tree];
    const horizontal = screen.layoutMode === "HORIZONTAL" || tree.direction === "HORIZONTAL";
    root = {
      type: "CONTAINER",
      name: screen.name,
      key: screen.key,
      direction: isScreenTree && horizontal ? "HORIZONTAL" : "VERTICAL",
      justifyContent: isScreenTree ? tree.justifyContent : undefined,
      children
    };
  }

  const emitRootKey = typeof root.key === "string" && root.key.length > 0;
  const total = Math.max(width, renderer.measure(root, emitRootKey));
  const ascii = renderer.render(root, total, emitRootKey).map(line => line.replace(/\s+$/, "")).join("\n");
  return { ascii, warnings: renderer.warnings };
}
