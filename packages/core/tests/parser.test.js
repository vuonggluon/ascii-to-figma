import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseAscii, parseTagProps } from "../ascii-parser.js";

const example = name => fs.readFileSync(new URL(`../../../examples/${name}`, import.meta.url), "utf8");

test("single key: value inside a tag is parsed as a property (the AGENTS.md format)", () => {
  assert.deepEqual(parseTagProps("Label: Xuất Báo Cáo CSV"), { Label: "Xuất Báo Cáo CSV" });
  assert.deepEqual(parseTagProps("HeaderTitle: Lịch sử giao dịch gần đây"), { HeaderTitle: "Lịch sử giao dịch gần đây" });
});

test("values keep their own colons (URLs, times)", () => {
  assert.deepEqual(parseTagProps("URL: https://a.b/c | Text: Hi"), { URL: "https://a.b/c", Text: "Hi" });
  assert.deepEqual(parseTagProps("Time: 10:30"), { Time: "10:30" });
  assert.deepEqual(parseTagProps("Note: Chú ý: abc"), { Note: "Chú ý: abc" });
});

test("bare values become Label, extra bare values become Text", () => {
  assert.deepEqual(parseTagProps("Lưu"), { Label: "Lưu" });
  assert.deepEqual(parseTagProps("10:30"), { Label: "10:30" });
  assert.deepEqual(parseTagProps("https://a.b"), { Label: "https://a.b" });
  assert.deepEqual(parseTagProps("Email / Số điện thoại"), { Label: "Email / Số điện thoại" });
  assert.deepEqual(parseTagProps("A | Size: Large | B"), { Label: "A", Size: "Large", Text: "B" });
  assert.deepEqual(parseTagProps(""), {});
});

test("dashboard example: tags keep row/column and props", () => {
  const parsed = parseAscii(example("dashboard.ascii"));
  const components = parsed.elements.filter(e => e.kind === "component");
  assert.equal(components.length, 8);
  assert.deepEqual(components.map(c => c.rawTag), ["Navbar", "StatCard", "StatCard", "StatCard", "ChartCard", "RecentActivity", "Button", "Button"]);
  assert.deepEqual(components[6].props, { Label: "Xuất Báo Cáo CSV" });
  assert.equal(components[6].rowIndex, components[7].rowIndex);
  assert.ok(components[7].startCol > components[6].endCol);
  assert.equal(parsed.elements.filter(e => e.kind === "text").length, 0, "borders must not be read as text");
});

test("mobile login example: plain text lines are kept, borders are not", () => {
  const parsed = parseAscii(example("mobile-login.ascii"));
  const texts = parsed.elements.filter(e => e.kind === "text").map(e => e.text);
  assert.deepEqual(texts, ["Chào mừng quay trở lại!", "Đăng nhập để tiếp tục"]);
  const logo = parsed.elements.find(e => e.rawTag === "Logo");
  assert.deepEqual(logo.props, { Label: "Orca App" });
});

test("checkbox-like brackets and blank edges are ignored; non-tag brackets stay text", () => {
  const parsed = parseAscii("\n\n  [x] Nhớ đăng nhập   [1]\n  [Tổng quan: Title: Doanh thu]\n\n");
  assert.equal(parsed.rowCount, 2);
  const components = parsed.elements.filter(e => e.kind === "component");
  assert.deepEqual(components.map(c => c.rawTag), ["Tổng quan"]);
  assert.deepEqual(parsed.elements.filter(e => e.kind === "text").map(e => e.text), ["Nhớ đăng nhập", "[1]"]);
});

const nested = `
+-- Checkout #checkout -----------------------------------------------+
|  [Navbar: BrandName: Shop]                                          |
|  +-- Giỏ hàng #cart ----------------+  +-- Tóm tắt ---------------+ |
|  | [Card#item1: Title: Áo thun]     |  | Tổng: 250k               | |
|  | [Card#item2: Title: Quần jean]   |  | [Button#pay: Thanh toán] | |
|  +----------------------------------+  +--------------------------+ |
|  [Button: Quay lại]                               [Button: Tiếp]    |
+---------------------------------------------------------------------+`;

test("boxes become a tree; the outer box names the screen", () => {
  const parsed = parseAscii(nested);
  assert.equal(parsed.title, "Checkout");
  assert.equal(parsed.screenKey, "checkout");
  assert.deepEqual(parsed.warnings, []);
  const kinds = parsed.root.children.map(c => (c.kind === "box" ? `box:${c.title}` : c.rawTag || c.text));
  assert.deepEqual(kinds, ["Navbar", "box:Giỏ hàng", "box:Tóm tắt", "Button", "Button"]);
  const cart = parsed.root.children[1];
  assert.equal(cart.key, "cart");
  assert.deepEqual(cart.children.map(c => c.key), ["item1", "item2"]);
  const summary = parsed.root.children[2];
  assert.deepEqual(summary.children.map(c => c.text || c.rawTag), ["Tổng: 250k", "Button"]);
  assert.equal(summary.children[1].key, "pay");
  assert.ok(!parsed.elements.some(e => e.kind === "text" && /Giỏ hàng|Checkout/.test(e.text)), "box titles are not text");
});

test("boxes drawn a column or two off are still recognised (with a warning)", () => {
  const shifted = nested.replace("|  [Navbar: BrandName: Shop]                                          |", "|  [Navbar: BrandName: Shop]                                           |");
  const parsed = parseAscii(shifted);
  assert.equal(parsed.title, "Checkout");
  assert.equal(parsed.warnings.length, 1);
  assert.match(parsed.warnings[0], /Khung "Checkout": viền lệch tới 1 cột ở 1 dòng/);
});

test("stacked and side-by-side boxes are not merged into phantom boxes", () => {
  const parsed = parseAscii(`
+-- A --------+  +-- B ----+
| [Tag: 1]    |  | [Tag: 2]|
+-------------+  +---------+
+-- C ---------------------+
| [Tag: 3]                 |
+--------------------------+`);
  assert.equal(parsed.title, undefined, "no single outer box");
  assert.deepEqual(parsed.root.children.map(c => c.title), ["A", "B", "C"]);
});

test("a nested box followed by more content does not swallow its parent's rows", () => {
  const parsed = parseAscii(`
+-- Main #main -----------------+
| [Tabs#tabs]                   |
| +-- Metrics #metrics -------+ |
| | [Metric#a]    [Metric#b]  | |
| +---------------------------+ |
| [Table#table]                 |
+-------------------------------+`);
  assert.deepEqual(parsed.warnings, []);
  const kinds = parsed.root.children.map(c => (c.kind === "box" ? `box:${c.title}` : c.key));
  assert.deepEqual(kinds, ["tabs", "box:Metrics", "table"]);
  assert.deepEqual(parsed.root.children[1].children.map(c => c.key), ["a", "b"]);
});

test("a box stacked right under a slightly wider one is not merged into a phantom box", () => {
  const parsed = parseAscii(`
+-- Col #col --------------+
| +-- A #a --------------+ |
| | [Tag#one]            | |
| +----------------------+ |
| +-- B #b -------------+  |
| | [Tag#two]           |  |
| +---------------------+  |
+--------------------------+`);
  assert.deepEqual(parsed.warnings, []);
  assert.deepEqual(parsed.root.children.map(c => c.key), ["a", "b"]);
});

test("a shifted edge that is another box's border (already there on the top row) is not borrowed", () => {
  const parsed = parseAscii(`
+-- Col #col ----------------+
| +-- A #a ----------------+ |
| | [Tag#one]              | |
| +------------------------+ |
| +-- B #b ------+           |
| | [Tag#two]    |           |
| +--------------+           |
| +-- C #c ----------------+ |
| | [Tag#three]            | |
| +------------------------+ |
+----------------------------+`);
  assert.deepEqual(parsed.warnings, []);
  assert.deepEqual(parsed.root.children.map(c => c.key), ["a", "b", "c"]);
  assert.deepEqual(parsed.root.children.map(c => c.children.map(x => x.key)), [["one"], ["two"], ["three"]]);
});

test("dashboard divider splits the outer frame into two regions", () => {
  const parsed = parseAscii(example("dashboard.ascii"));
  assert.equal(parsed.root.children.length, 2);
  assert.deepEqual(parsed.root.children[0].children.map(c => c.rawTag), ["Navbar"]);
  assert.equal(parsed.root.children[1].children.length, 7);
});
