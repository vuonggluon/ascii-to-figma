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
