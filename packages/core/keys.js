// ============================================================================
// ASCII-TO-FIGMA CORE: NODE IDENTITY (keys.js)
// Every layout node has a key, unique among its siblings. The plugin stores it
// in pluginData so a re-render updates the same Figma node instead of creating
// a new one. Nodes without an explicit "key" get a derived one:
//   "<kind>.<slug of name>.<n-th sibling with that name>"   e.g. c.primary-button.0, f.main-content.0, t.0
// kind: c = component, f = frame/container, t = text. Derived keys use the same
// characters as explicit ones, so every key can be written in ASCII ([Button#c.button.0]).
// figma-plugin/code.js keeps an identical copy of these rules — keep in sync.
// ============================================================================

// Explicit keys that can also be written in ASCII ([Button#save: ...], "+-- Title #main --+")
export const EXPLICIT_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export function specKind(spec) {
  const type = typeof spec.type === "string" ? spec.type.toUpperCase() : "";
  if (type === "TEXT") return "text";
  if (spec.componentName !== undefined || type === "INSTANCE") return "instance";
  return "container";
}

export function slugKey(name) {
  return String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function derivedKeyBase(spec, kind = specKind(spec)) {
  const slug = kind === "text" ? "" : slugKey(kind === "instance" ? (spec.componentName || spec.nodeId) : spec.name);
  const prefix = kind === "text" ? "t" : kind === "instance" ? "c" : "f";
  return slug ? `${prefix}.${slug}` : prefix;
}

// Keys for a list of sibling specs (null for invalid entries); duplicates get a "~<index>" suffix
export function assignKeys(children) {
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
      const base = derivedKeyBase(spec);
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

// Which sibling keys must be written out explicitly so that re-deriving the others gives back the
// same keys (e.g. when rendering a layout to ASCII). Explicit keys don't consume derived counters,
// so this iterates until stable.
export function explicitKeyMask(siblings) {
  const explicit = siblings.map(() => false);
  // Restart after each new explicit key: it no longer consumes a derived counter
  for (let changed = true; changed;) {
    changed = false;
    const counts = new Map();
    for (let index = 0; index < siblings.length && !changed; index++) {
      const spec = siblings[index];
      if (explicit[index] || !spec || typeof spec !== "object" || Array.isArray(spec)) continue;
      const base = derivedKeyBase(spec);
      const n = counts.get(base) || 0;
      counts.set(base, n + 1);
      if (typeof spec.key === "string" && spec.key.trim() && spec.key.trim() !== `${base}.${n}`) {
        explicit[index] = true;
        changed = true;
      }
    }
  }
  return explicit;
}
