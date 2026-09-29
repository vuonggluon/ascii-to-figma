// ============================================================================
// ASCII-TO-FIGMA CORE: ASCII PARSER (ascii-parser.js)
// Reads an ASCII wireframe into:
//   - elements: component tags [Component#key: Prop: Value | ...] and plain text,
//     with row/column positions (used by the flat v1.0 compiler);
//   - root: a tree of boxes (+--- Title #key ---+ ... +---+) containing those
//     elements (used by the v2.0 AutoLayout compiler).
// ============================================================================

// Tag name must start with a letter or "_" so "[x]", "[ ]", "[1]" are not treated as components
const TAG_REGEX = /\[([\p{L}_][\p{L}\p{N}_.\-\/ ]*?)(?:#([A-Za-z0-9][A-Za-z0-9_.-]*))?(?:\s*:\s*([^\]]*))?\]/gu;
// "Key: value" — key starts with a letter, value keeps any further ":" (URLs, times...)
const KEY_VALUE_REGEX = /^([\p{L}_↳►][\p{L}\p{N}_\- ]{0,48}?)\s*:\s*(.*)$/su;
// "text.<layer path>: value" writes a text layer inside the component (path from `a2f search`)
const TEXT_LAYER_REGEX = /^text\.([^:]+?)\s*:\s*(.*)$/su;
export const TEXT_PROP_PREFIX = "text.";
// Segments made only of box-drawing / ruler characters are borders, not text
const BORDER_ONLY_REGEX = /^[\s+\-=_*#~.:─━┄┈┌┐└┘├┤┬┴┼╭╮╯╰═╔╗╚╝╠╣╦╩╬]*$/u;
// Vertical borders and masked cells split a line into independent text segments
const SEGMENT_REGEX = /[^|│┃║\u0000]+/gu;
const MASK = "\u0000";

const H_EDGE = "-─━═=";
const V_EDGE = "|│┃║";
const CORNERS = "+┌┐└┘├┤┬┴┼╔╗╚╝╠╣╦╩╬╭╮╰╯";
// Hand-drawn boxes (especially with Vietnamese text) are often off by a column or two
const EDGE_TOLERANCE = 2;
const TITLE_REGEX = /^(.*?)(?:\s*#([A-Za-z0-9][A-Za-z0-9_.-]*))?$/;

const isCorner = ch => CORNERS.includes(ch);
const isHorizontalEdge = ch => H_EDGE.includes(ch) || isCorner(ch);
const isVerticalEdge = ch => V_EDGE.includes(ch) || isCorner(ch);

export function parseTagProps(rawVal) {
  const props = {};
  if (!rawVal) return props;

  const bareValues = [];
  for (const segment of String(rawVal).split("|")) {
    const part = segment.trim();
    if (!part) continue;
    const layer = part.match(TEXT_LAYER_REGEX);
    if (layer) {
      props[`${TEXT_PROP_PREFIX}${layer[1].trim()}`] = layer[2].trim();
      continue;
    }
    const kv = part.match(KEY_VALUE_REGEX);
    // "https://..." has a key-like prefix but is a bare value
    if (kv && !kv[2].startsWith("//")) {
      props[kv[1].trim()] = kv[2].trim();
    } else {
      bareValues.push(part);
    }
  }

  // [Button: Lưu] → Label; any further bare values → Text
  if (bareValues.length > 0 && props.Label === undefined) props.Label = bareValues.shift();
  if (bareValues.length > 0 && props.Text === undefined) props.Text = bareValues.join(" | ");
  return props;
}

export function parseBoxTitle(raw) {
  const match = String(raw || "").trim().match(TITLE_REGEX);
  const title = match[1].trim();
  return { title: title || undefined, key: match[2] || undefined };
}

// Top edge between two corners: "-----" or "-- Title #key ---" (title surrounded by spaces)
function parseTopEdge(segment) {
  if (segment.length === 0) return null;
  if ([...segment].every(isHorizontalEdge)) return { title: undefined, key: undefined };
  const match = segment.match(/^([-─━═=+┬┴┼]+)\s+(.+?)\s+([-─━═=+┬┴┼]+)$/u);
  // A title never contains corners, vertical edges, brackets or edge runs (that would be the next box)
  if (!match || /[+┌┐└┘├┤┬┴┼|│┃║\[\]]|--|──|━━|══/.test(match[2])) return null;
  return parseBoxTitle(match[2]);
}

function isBottomEdge(segment) {
  return segment.length > 0 && [...segment].every(isHorizontalEdge);
}

// Column of a vertical edge near `col` on this line (exact match preferred), or -1.
// A shifted match must not be a column that already holds an edge on the box's top row:
// that is the border of an enclosing or neighbouring box, not this box drawn a little off.
function edgeColumn(line, col, topLine) {
  if (isVerticalEdge(line[col] || " ")) return col;
  const free = c => isVerticalEdge(line[c] || " ") && !isVerticalEdge(topLine[c] || " ");
  for (let d = 1; d <= EDGE_TOLERANCE; d++) {
    if (free(col + d)) return col + d;
    if (free(col - d)) return col - d;
  }
  return -1;
}

function findBoxes(lines, warnings) {
  const boxes = [];
  const seen = new Set();

  for (let top = 0; top < lines.length; top++) {
    const line = lines[top];
    for (let left = 0; left < line.length; left++) {
      if (!isCorner(line[left])) continue;
      for (let right = left + 2; right < line.length; right++) {
        if (!isCorner(line[right])) continue;
        const edge = parseTopEdge(line.slice(left + 1, right));
        if (!edge) continue;

        // Walk down both vertical edges; every row where both close with a bottom edge is a box
        // (continuing past junctions finds the outer frame of divided boxes as well)
        const rowEdges = [];
        let previousClosed = false;
        for (let row = top + 1; row < lines.length; row++) {
          const current = lines[row];
          const l = edgeColumn(current, left, line);
          const r = edgeColumn(current, right, line);
          if (l < 0 || r < 0 || r <= l) break;
          // Both edges outside the corners are the enclosing box's borders (content below a nested box)
          if (l < left && r > right) break;
          const cornerRow = isCorner(current[l]) && isCorner(current[r]);
          // Right below a bottom edge (or below this top edge), another corner row is the top of the next box, not a divider
          if ((previousClosed || row === top + 1) && cornerRow) break;
          const closes = row > top + 1 && cornerRow && isBottomEdge(current.slice(l + 1, r));
          previousClosed = closes;
          rowEdges.push([row, l, r]);
          if (closes) {
            const id = `${top}:${left}:${row}:${right}`;
            if (!seen.has(id)) {
              seen.add(id);
              boxes.push({ top, left, bottom: row, right, title: edge.title, key: edge.key, rowEdges: rowEdges.slice() });
            }
          }
        }
      }
    }
  }

  for (const box of boxes) {
    const shifted = box.rowEdges.filter(([, l, r]) => l !== box.left || r !== box.right);
    if (shifted.length === 0) continue;
    const worst = Math.max(...shifted.map(([, l, r]) => Math.max(Math.abs(l - box.left), Math.abs(r - box.right))));
    const label = box.title ? `"${box.title}"` : `dòng ${box.top + 1}–${box.bottom + 1}`;
    warnings.push(`Khung ${label}: viền lệch tới ${worst} cột ở ${shifted.length} dòng — đã tự căn lại`);
  }
  return boxes;
}

const area = box => (box.bottom - box.top + 1) * (box.right - box.left + 1);
const containsBox = (outer, inner) =>
  outer !== inner && outer.top <= inner.top && outer.left <= inner.left && outer.bottom >= inner.bottom && outer.right >= inner.right;
// Uses the edges actually found on that row, so items next to a shifted border stay inside
const insideBox = (box, el) => {
  if (!(box.top < el.rowIndex && el.rowIndex < box.bottom)) return false;
  const [left, right] = box.edgesByRow.get(el.rowIndex) || [box.left, box.right];
  return left < el.startCol && el.endCol - 1 < right;
};

function buildTree(boxes, elements, rowCount, maxCols) {
  const root = { kind: "box", top: -1, left: -1, bottom: rowCount, right: maxCols, children: [] };
  const byAreaAsc = boxes.slice().sort((a, b) => area(a) - area(b));

  for (const box of boxes) {
    box.kind = "box";
    box.children = [];
    box.edgesByRow = new Map(box.rowEdges.map(([row, l, r]) => [row, [l, r]]));
  }
  for (const box of boxes) {
    const parent = byAreaAsc.find(candidate => area(candidate) > area(box) && containsBox(candidate, box));
    (parent || root).children.push(box);
  }
  for (const el of elements) {
    const parent = byAreaAsc.find(box => insideBox(box, el));
    (parent || root).children.push(el);
  }

  const position = node => (node.kind === "box" ? [node.top, node.left] : [node.rowIndex, node.startCol]);
  const sortTree = node => {
    node.children.sort((a, b) => position(a)[0] - position(b)[0] || position(a)[1] - position(b)[1]);
    node.children.filter(c => c.kind === "box").forEach(sortTree);
  };
  sortTree(root);
  for (const box of boxes) {
    delete box.rowEdges;
    delete box.edgesByRow;
  }
  return root;
}

export function parseAscii(asciiText) {
  const allLines = String(asciiText ?? "").normalize("NFC").replace(/\t/g, "    ").split(/\r?\n/);

  // Trim blank lines at the top and bottom only; inner blank lines keep row spacing
  let start = 0;
  let end = allLines.length;
  while (start < end && !allLines[start].trim()) start++;
  while (end > start && !allLines[end - 1].trim()) end--;
  const lines = allLines.slice(start, end);
  const maxCols = Math.max(1, ...lines.map(l => l.length));
  const warnings = [];

  const boxes = findBoxes(lines, warnings);
  const masked = lines.map(line => line.padEnd(maxCols, " ").split(""));
  const mask = (row, col) => {
    if (masked[row] && col >= 0 && col < masked[row].length) masked[row][col] = MASK;
  };
  for (const box of boxes) {
    for (let col = box.left; col <= box.right; col++) mask(box.top, col);
    for (const [row, l, r] of box.rowEdges) {
      if (row === box.bottom) {
        for (let col = l; col <= r; col++) mask(row, col);
      } else {
        mask(row, l);
        mask(row, r);
      }
    }
  }

  const elements = [];
  lines.forEach((line, rowIndex) => {
    for (const match of line.matchAll(TAG_REGEX)) {
      const rawTag = match[1].trim();
      const startCol = match.index;
      const endCol = match.index + match[0].length;
      for (let i = startCol; i < endCol; i++) masked[rowIndex][i] = MASK;
      if (rawTag.length < 2) continue;

      const rawVal = (match[3] || "").trim();
      const element = { kind: "component", rawTag, rawVal, props: parseTagProps(rawVal), rowIndex, startCol, endCol };
      if (match[2]) element.key = match[2];
      elements.push(element);
    }

    // Plain text: what is left after removing tags and borders; 3+ spaces separate columns
    const rest = masked[rowIndex].join("").replace(/ {3,}/g, gap => MASK.repeat(gap.length));
    for (const segment of rest.matchAll(SEGMENT_REGEX)) {
      const text = segment[0].trim();
      if (!text || BORDER_ONLY_REGEX.test(text)) continue;
      const startCol = segment.index + segment[0].indexOf(text);
      elements.push({ kind: "text", text, rowIndex, startCol, endCol: startCol + text.length });
    }
  });

  elements.sort((a, b) => a.rowIndex - b.rowIndex || a.startCol - b.startCol);
  const root = buildTree(boxes, elements, lines.length, maxCols);

  // A single outer box around everything is the screen itself: its title/key name the screen
  let screen = root;
  if (root.children.length === 1 && root.children[0].kind === "box") {
    screen = root.children[0];
  }

  return {
    rowCount: lines.length,
    maxCols,
    elements,
    root: screen,
    title: screen === root ? undefined : screen.title,
    screenKey: screen === root ? undefined : screen.key,
    warnings: [...new Set(warnings)]
  };
}
