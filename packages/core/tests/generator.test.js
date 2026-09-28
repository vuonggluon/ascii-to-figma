import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { processAscii, compileToMcpScript } from "../index.js";

const example = name => fs.readFileSync(new URL(`../../../examples/${name}`, import.meta.url), "utf8");
const registry = JSON.parse(example("sample-ui-kit-registry.json"));

const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test("v1 absolute layout never overlaps components", () => {
  const { layout, validation } = processAscii(example("dashboard.ascii"), registry, { schema: "v1" });
  assert.equal(layout.version, "1.0");
  assert.equal(layout.screen.layoutMode, "NONE");
  assert.ok(validation.valid, validation.errors.join("\n"));
  const boxes = layout.instances;
  assert.equal(boxes.length, 8);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      assert.ok(!overlaps(boxes[i], boxes[j]), `${boxes[i].componentName}#${i} overlaps ${boxes[j].componentName}#${j}`);
    }
  }
  assert.ok(layout.screen.height >= Math.max(...boxes.map(b => b.y + b.height)), "screen must contain every component");
  assert.deepEqual(boxes[6].properties, { Label: "Xuất Báo Cáo CSV" });
});

test("v2 layout follows the boxes of the wireframe", () => {
  const { layout, validation, warnings } = processAscii(example("dashboard.ascii"), registry, { defaultName: "dashboard" });
  assert.equal(layout.version, "2.0");
  assert.equal(layout.screen.name, "dashboard");
  assert.ok(validation.valid, validation.errors.join("\n"));
  assert.deepEqual(validation.warnings, []);
  assert.deepEqual(warnings, []);

  // Header box holds only the Navbar (collapsed); the body box becomes a container
  const [navbar, body] = layout.layout.children;
  assert.equal(navbar.componentName, "Navbar");
  assert.equal(navbar.nodeId, "101:201");
  assert.deepEqual(navbar.sizing, { horizontal: "FILL", vertical: "HUG" });
  assert.equal(body.type, "CONTAINER");
  assert.deepEqual(body.sizing, { horizontal: "FILL", vertical: "HUG" });
  assert.deepEqual(body.children.map(c => c.componentName || c.type), ["StatCard", "StatCard", "StatCard", "ChartCard", "RecentActivity", "ROW"]);

  const buttons = body.children[5];
  assert.equal(buttons.justifyContent, "SPACE_BETWEEN");
  assert.deepEqual(buttons.children.map(c => c.properties.Label), ["Xuất Báo Cáo CSV", "Thêm Giao Dịch"]);
  assert.ok(layout.screen.height > 900, "screen grows with content");
});

test("nested boxes: titles, keys, side-by-side sizing and screen key", () => {
  const ascii = `
+-- Checkout #checkout -----------------------------------------------+
|  [Navbar: BrandName: Shop]                                          |
|  +-- Giỏ hàng #cart ----------------+  +-- Tóm tắt ---------------+ |
|  | [Card#item1: Title: Áo thun]     |  | Tổng: 250k               | |
|  | [Card#item2: Title: Quần jean]   |  | [Button#pay: Thanh toán] | |
|  +----------------------------------+  +--------------------------+ |
|  [Button: Quay lại]                               [Button: Tiếp]    |
+---------------------------------------------------------------------+`;
  const { layout, validation } = processAscii(ascii, registry, { defaultName: "file-name" });
  assert.ok(validation.valid, validation.errors.join("\n"));
  assert.deepEqual(validation.warnings, []);
  assert.equal(layout.screen.name, "Checkout");
  assert.equal(layout.screen.key, "checkout");

  const [navbar, boxes, actions] = layout.layout.children;
  assert.equal(navbar.componentName, "Navbar");
  assert.equal(boxes.type, "ROW");
  const [cart, summary] = boxes.children;
  assert.equal(cart.name, "Giỏ hàng");
  assert.equal(cart.key, "cart");
  assert.deepEqual(cart.sizing, { horizontal: "FILL", vertical: "HUG" }, "widest box fills");
  assert.equal(summary.sizing.horizontal, "FIXED", "narrower box keeps its width");
  assert.deepEqual(cart.children.map(c => c.key), ["item1", "item2"]);
  assert.deepEqual(summary.children.map(c => c.type || c.key), ["TEXT", "pay"]);
  assert.equal(actions.justifyContent, "SPACE_BETWEEN");
});

test("v2 layout keeps plain text and reports unmatched tags", () => {
  const { layout, validation, warnings } = processAscii(example("mobile-login.ascii"), registry, { targetWidth: 390, targetHeight: 844 });
  assert.ok(validation.valid, validation.errors.join("\n"));
  const texts = layout.layout.children.filter(c => c.type === "TEXT").map(c => c.text);
  assert.deepEqual(texts, ["Chào mừng quay trở lại!", "Đăng nhập để tiếp tục"]);
  assert.equal(warnings.length, 3, "Logo + 2 Input are not in the sample registry");
  assert.match(warnings[0], /\[Logo\]/);
});

test("MCP script embeds the plugin engine and is valid JavaScript", () => {
  const { layout } = processAscii(example("dashboard.ascii"), registry);
  const script = compileToMcpScript(layout);
  assert.ok(script.includes("async function handleAssembleLayout"));
  assert.ok(script.includes('"componentName": "Navbar"'));
  assert.doesNotThrow(() => new Function("figma", script));
});
