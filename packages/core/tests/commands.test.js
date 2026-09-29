import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { applyOverrides, compileAscii, summarizeResult, searchComponents, deepMerge } from "../commands.js";

const registry = JSON.parse(fs.readFileSync(new URL("../../../examples/sample-ui-kit-registry.json", import.meta.url), "utf8"));
const wireframe = `
+-- Đơn hàng #orders ---------------------------------------+
| [SearchBar: Placeholder: Tìm đơn]        [Button: Lọc]    |
| +-- Danh sách #list ---+  +-- Chi tiết ------------------+ |
| | [StatCard#a: Title: 1]|  | [StatCard: Title: Tổng]      | |
| | [StatCard#b: Title: 2]|  | [Button#pay: Thanh toán]     | |
| +----------------------+  +------------------------------+ |
+-----------------------------------------------------------+`;

test("overrides reach nodes by explicit key, derived key and key path", () => {
  const { layout: compiled, warnings } = compileAscii(wireframe, { registry });
  assert.equal(warnings.filter(w => w.includes("viền lệch")).length, 3, "the hand-drawn boxes are 1 column off and still parsed");
  const { layout, errors } = applyOverrides(compiled, {
    "@screen": { width: 1280, bg: "#FFFFFF" },
    pay: { sizing: { horizontal: "FILL" }, properties: { Variant: "Primary" } },
    "list/a": { properties: { Value: "12" } },
    "c.searchbar.0": { sizing: { horizontal: "FIXED", width: 320 } }
  });
  assert.deepEqual(errors, []);
  assert.equal(layout.screen.width, 1280);
  const [toolbar, boxes] = layout.layout.children;
  assert.deepEqual(toolbar.children[0].sizing, { horizontal: "FIXED", width: 320 });
  const [list, detail] = boxes.children;
  assert.deepEqual(list.children[0].properties, { Title: "1", Value: "12" });
  assert.deepEqual(detail.children[1].properties, { Label: "Thanh toán", Variant: "Primary" });
  assert.equal(detail.children[1].sizing.horizontal, "FILL");
  assert.equal(compiled.screen.width, 1440, "the compiled layout is not mutated");
});

test("override errors: unknown key, ambiguous key, children", () => {
  const compiled = {
    version: "2.0",
    screen: { name: "S" },
    layout: {
      type: "SCREEN",
      children: [
        { type: "CONTAINER", name: "Left", children: [{ componentName: "Card" }] },
        { type: "CONTAINER", name: "Right", children: [{ componentName: "Card" }] }
      ]
    }
  };
  const { errors } = applyOverrides(compiled, {
    nope: { bg: "#000000" },
    "c.card.0": { bg: "#000000" },
    "f.left.0": { children: [] }
  });
  assert.equal(errors.length, 3);
  assert.match(errors[0], /Không có node với key "nope"/);
  assert.match(errors[1], /có ở 2 chỗ/);
  assert.match(errors[2], /không ghi đè "children"/);
});

test("compileAscii reports registry misses once per name, after overrides", () => {
  const result = compileAscii("[Button: Lưu]\n[Unknown: X]\n[Unknown: Y]\n[Mock: Z]", {
    registry,
    overrides: { "c.button.0": { sizing: { horizontal: "WIDE" } }, "c.mock.0": { isFallback: true } }
  });
  assert.ok(result.errors.some(e => e.includes("sizing.horizontal")));
  assert.deepEqual(result.warnings, ["[Unknown] ×2: không có trong registry → placeholder"]);
});

test("deepMerge: null deletes, objects merge, arrays replace", () => {
  const target = { a: 1, b: { c: 1, d: 2 }, e: [1, 2] };
  deepMerge(target, { a: null, b: { d: 3 }, e: [9] });
  assert.deepEqual(target, { b: { c: 1, d: 3 }, e: [9] });
});

test("summarizeResult keeps only what the agent needs", () => {
  const summary = summarizeResult({
    success: true, requestId: "x", screenName: "S", screenId: "1:2", screenKey: "s",
    changes: { created: 0, updated: 2, removed: 0, kept: 0 }, successCount: 2, fallbackCount: 0, warnings: []
  });
  assert.deepEqual(summary, { ok: true, screen: "s", changes: { updated: 2 }, components: 2 });
});

test("searchComponents ranks by name and returns registry lines", () => {
  const { results } = searchComponents(registry, "button", { limit: 2 });
  assert.equal(results.length, 1);
  assert.match(results[0], /^- Button \(Variants: \[Variant: Primary\/Secondary\/Outline\/Destructive/);
  assert.equal(searchComponents(registry, "stat card").results[0].split(" (")[0], "- StatCard");
});

test("text.<layer> in a tag becomes texts; search shows each component's text layers", () => {
  const compiled = compileAscii("[Button#pay: Size: Large | text.Header/Title: Thanh toán | text.Text@2: 250k]", { registry });
  assert.deepEqual(compiled.errors, []);
  const pay = compiled.layout.layout.children[0];
  assert.deepEqual(pay.properties, { Size: "Large" });
  assert.deepEqual(pay.texts, { "Header/Title": "Thanh toán", "Text@2": "250k" });

  const withTexts = { components: { "Page header": { name: "Page header", id: "1:1", texts: { Title: "Table header", Caption: "Caption" }, moreTexts: 3 } } };
  assert.deepEqual(searchComponents(withTexts, "page header").results, ['- Page header (Texts: [Title="Table header", Caption="Caption", +3])']);
});

test('"@layout" overrides the root layout (mobile screens: no padding, no gap)', () => {
  const layout = { version: "2.0", screen: { name: "S" }, layout: { type: "SCREEN", padding: [32, 40, 32, 40], gap: 16, children: [{ type: "TEXT", text: "a" }] } };
  const { layout: result, errors } = applyOverrides(layout, { "@layout": { padding: 0, gap: 0 }, "@screen": { width: 393, height: "HUG" } });
  assert.deepEqual(errors, []);
  assert.equal(result.layout.padding, 0);
  assert.equal(result.layout.gap, 0);
  assert.equal(result.screen.height, "HUG");
  assert.equal(result.layout.children.length, 1);
  assert.match(applyOverrides(layout, { "@layout": { children: [] } }).errors[0], /children/);
});

test("withTextStyleKeys adds the registry key of each named text style and reports unknown names", async () => {
  const { withTextStyleKeys } = await import("../commands.js");
  const registry = { components: {}, textStyles: { "Caption large/Medium": { name: "Caption large/Medium", key: "k-cap", fontFamily: "Inter", fontStyle: "Medium", fontSize: 14, lineHeight: 20 } } };
  const layout = { version: "2.0", screen: { name: "S" }, layout: { type: "SCREEN", children: [
    { type: "TEXT", text: "a", textStyle: "caption large/medium" },
    { type: "CONTAINER", children: [{ type: "TEXT", text: "b", textStyle: "Body/Huge" }, { type: "TEXT", text: "c", textStyle: "Body/Huge" }] }
  ] } };
  const { layout: result, warnings } = withTextStyleKeys(layout, registry);
  assert.equal(result.layout.children[0].textStyleKey, "k-cap");
  assert.equal(layout.layout.children[0].textStyleKey, undefined, "input untouched");
  assert.deepEqual(warnings, ['text style "Body/Huge" ×2 không có trong registry (xem `a2f styles`)']);
  assert.deepEqual(withTextStyleKeys(layout, { components: {} }).warnings, [], "no text styles in the registry → nothing to check");
});
