import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateLayout } from "../validator.js";

const layout = name => JSON.parse(fs.readFileSync(new URL(`../../../examples/layouts/${name}`, import.meta.url), "utf8"));
const screen = { name: "Test", width: 1440, height: 900 };
const tree = children => ({ version: "2.0", screen, layout: { type: "SCREEN", direction: "VERTICAL", children } });

test("bundled example layouts are valid without warnings", () => {
  for (const file of ["finance-dashboard.v2.json", "finance-dashboard.v1.json"]) {
    const result = validateLayout(layout(file));
    assert.ok(result.valid, `${file}: ${result.errors.join("\n")}`);
    assert.deepEqual(result.warnings, [], file);
  }
});

test("HUG parent with a FILL child on its main axis is flagged", () => {
  const result = validateLayout(tree([{
    type: "ROW",
    name: "Toolbar",
    sizing: { vertical: "HUG" },
    children: [{ componentName: "Button", sizing: { horizontal: "FILL" } }]
  }]));
  assert.ok(result.valid);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /"Toolbar" HUG theo chiều ngang nhưng con "Button" FILL/);
});

test("cross-axis FILL is fine unless every child fills", () => {
  const ok = validateLayout(tree([{
    type: "ROW", name: "Cards", sizing: { horizontal: "FILL" },
    children: [{ componentName: "A", sizing: { vertical: "FILL" } }, { componentName: "B" }]
  }]));
  assert.deepEqual(ok.warnings, []);

  const collapse = validateLayout(tree([{
    type: "ROW", name: "Cards", alignItems: "STRETCH", sizing: { horizontal: "FILL" },
    children: [{ componentName: "A" }, { componentName: "B" }]
  }]));
  assert.equal(collapse.warnings.length, 1);
  assert.match(collapse.warnings[0], /mọi con đều FILL/);
});

test("structural errors block rendering", () => {
  const result = validateLayout({
    version: "2.0",
    screen: { width: -1, bg: "blue", targetNodeId: "abc" },
    layout: {
      type: "SCREEN",
      children: [
        { type: "ROW", gap: "16", padding: [1, 2, 3, 4, 5], sizing: { horizontal: "STRETCH" }, children: "oops" },
        { componentName: "", properties: "x" },
        { type: "TEXT" }
      ]
    }
  });
  assert.equal(result.valid, false);
  for (const fragment of ["screen.width", "screen.bg", "screen.targetNodeId", ".gap", ".padding", "sizing.horizontal", ".children phải là mảng", "componentName", ".properties", "TEXT cần"]) {
    assert.ok(result.errors.some(e => e.includes(fragment)), `missing error about ${fragment}:\n${result.errors.join("\n")}`);
  }
});

test("payload shape and actions", () => {
  assert.equal(validateLayout(null).valid, false);
  assert.equal(validateLayout({ screen }).valid, false);
  assert.ok(validateLayout({ action: "link-colors", targetNodeId: "1:2" }).valid);
  assert.equal(validateLayout({ action: "delete-everything" }).valid, false);
  const v1 = validateLayout({ version: "1.0", screen, instances: [{ componentName: "Button", x: 0, y: "10" }] });
  assert.equal(v1.valid, false);
  assert.match(v1.errors[0], /\.y phải là số/);
});

test("texts must map layer paths to text; index-based textOverrides is gone", () => {
  const ok = validateLayout(tree([{ componentName: "Button", texts: { Title: "Lưu", "Text@2": 3 } }]));
  assert.deepEqual(ok.errors, []);
  const bad = validateLayout(tree([
    { componentName: "Button", texts: ["Lưu"] },
    { componentName: "Chip", texts: { Title: null } },
    { componentName: "Tabs", textOverrides: ["A", "B"] }
  ]));
  assert.equal(bad.errors.length, 3);
  assert.match(bad.errors[0], /texts phải là object/);
  assert.match(bad.errors[1], /texts\["Title"\] phải là chuỗi/);
  assert.match(bad.errors[2], /textOverrides đã bỏ/);
  const update = validateLayout({ action: "update-nodes", key: "s", set: [{ key: "a", texts: { Title: null } }] });
  assert.deepEqual(update.errors, [], "null puts the component's text back in update-nodes");
});

test("components, toggles and #RRGGBBAA colors", () => {
  const ok = validateLayout(tree([{
    type: "CONTAINER", name: "QLBT/Thẻ", component: true, bg: "#0F172A66",
    children: [
      { type: "TEXT", text: "Cảnh báo", toggle: "Cảnh báo" },
      { type: "TEXT", text: "Đang thu thập", toggle: { name: "Đang thu thập", default: false } },
      { type: "CONTAINER", name: "Nested", component: true, bg: "#FFFFFF" }
    ]
  }]));
  assert.ok(ok.valid, ok.errors.join("\n"));
  assert.deepEqual(ok.warnings.map(w => w.replace(/^.*: /, "")), ["component không lồng được trong component khác → sẽ dựng như frame"]);

  const bad = validateLayout(tree([
    { type: "TEXT", text: "x", toggle: "Hiện" },
    { type: "CONTAINER", component: "yes", bg: "#12345" },
    { type: "CONTAINER", component: true, bg: "#FFF", children: [{ type: "TEXT", text: "y", toggle: { name: "" } }] }
  ]));
  assert.equal(bad.valid, false);
  assert.equal(bad.errors.length, 3, bad.errors.join("\n"));
  assert.ok(bad.warnings.some(w => w.includes('"toggle" chỉ có tác dụng')));
  assert.ok(bad.warnings.some(w => w.includes('component nên có "name"')));
});

test('set-links: cần "to" (trừ action back) và các hyperlink đủ trường', () => {
  const ok = validateLayout({ action: 'set-links', links: [{ screen: 'a', to: 'b' }, { screen: 'a', action: 'back' }], hyperlinks: [{ screen: 'a', node: 't', to: 'b' }], starts: [{ screen: 'a' }] });
  assert.equal(ok.valid, true);
  const bad = validateLayout({ action: 'set-links', links: [{ screen: 'a' }], hyperlinks: [{ screen: 'a' }] });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.some(e => e.includes('links[0]')));
});

test('set-links: action none gỡ tương tác của một layer, không cần "to"', () => {
  const ok = validateLayout({ action: 'set-links', links: [{ screen: 'a', nodeId: 'I1:2;3:4', action: 'none' }] });
  assert.equal(ok.valid, true, ok.errors.join('\n'));
});

test('set-connectors: strokeWeight là số dương (chung hoặc từng dây)', () => {
  const base = { action: 'set-connectors', template: '12481:256394' };
  assert.equal(validateLayout({ ...base, strokeWeight: 2, connectors: [{ screen: 'a', to: 'b', strokeWeight: 3 }] }).valid, true);
  assert.equal(validateLayout({ ...base, strokeWeight: 0, connectors: [{ screen: 'a', to: 'b' }] }).valid, false);
  assert.equal(validateLayout({ ...base, connectors: [{ screen: 'a', to: 'b', strokeWeight: 'dày' }] }).valid, false);
});

test('set-connectors: cần template là id node và các dây có "to"', () => {
  assert.equal(validateLayout({ action: 'set-connectors', template: '12481:256394', connectors: [{ screen: 'a', to: 'b', label: 'Tap' }] }).valid, true);
  const bad = validateLayout({ action: 'set-connectors', template: 'abc', connectors: [{ screen: 'a' }] });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.some(e => e.includes('template')));
});

test("container shadow needs a color and numeric offsets", () => {
  const withShadow = shadow => validateLayout(tree([{ type: "CONTAINER", bg: "#FFFFFF", shadow, children: [{ type: "TEXT", text: "x" }] }]));
  assert.equal(withShadow({ x: 0, y: 4, blur: 12, spread: 1, color: "#00000040" }).valid, true);
  assert.ok(withShadow({ x: 0, y: 4, blur: 12 }).errors.some(e => e.includes("shadow cần")), "no color");
  assert.ok(withShadow({ x: "0", y: 4, blur: 12, color: "#000" }).errors.some(e => e.includes("shadow.x")));
  assert.ok(withShadow("soft").errors.some(e => e.includes("shadow phải là")));
});

test("set-positions, set-text-styles, remove-node, inspect detail and paintStyles are validated", () => {
  assert.equal(validateLayout({ action: "set-positions", positions: [{ key: "a", x: 1, y: 2 }] }).valid, true);
  assert.equal(validateLayout({ action: "set-positions", positions: [{ key: "a", x: 1 }] }).valid, false);
  assert.equal(validateLayout({ action: "set-positions" }).valid, false);

  const style = { name: "T/One", family: "Inter", style: "Regular", size: 14, lineHeight: 20 };
  assert.equal(validateLayout({ action: "set-text-styles", styles: [style] }).valid, true);
  assert.equal(validateLayout({ action: "set-text-styles", styles: [] }).valid, false);
  assert.equal(validateLayout({ action: "set-text-styles", styles: [{ ...style, size: "14" }] }).valid, false);

  assert.equal(validateLayout({ action: "remove-node", targetNodeId: "12:34" }).valid, true);
  assert.equal(validateLayout({ action: "remove-node" }).valid, false);
  assert.equal(validateLayout({ action: "remove-node", targetNodeId: "abc" }).valid, false);

  assert.equal(validateLayout({ action: "inspect-node", detail: true }).valid, true);
  assert.equal(validateLayout({ action: "inspect-node", detail: "yes" }).valid, false);

  assert.equal(validateLayout({ action: "update-nodes", key: "a", set: [{ key: "n", text: "x" }], paintStyles: [{ name: "Blue", key: "k1", hex: "#0062FF" }] }).valid, true);
  assert.equal(validateLayout({ action: "update-nodes", key: "a", set: [{ key: "n", text: "x" }], paintStyles: [{ name: "Blue" }] }).valid, false);
});
