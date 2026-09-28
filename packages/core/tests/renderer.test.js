import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { renderAscii, processAscii } from "../index.js";

const example = name => fs.readFileSync(new URL(`../../../examples/${name}`, import.meta.url), "utf8");

// Structure that ASCII can carry: kinds, names, keys, component names, primitive props and text layers
function shape(node) {
  if (node.componentName !== undefined) {
    const props = Object.entries(node.properties || {}).filter(([, v]) => typeof v !== "object").map(([k, v]) => `${k}=${v}`);
    for (const [path, text] of Object.entries(node.texts || {})) props.push(`text.${path}=${text}`);
    return `${node.componentName}${node.key ? `#${node.key}` : ""}{${props.join(",")}}`;
  }
  if (node.type === "TEXT") return `"${node.text}"`;
  const direction = node.direction || (node.type === "ROW" ? "HORIZONTAL" : "VERTICAL");
  return `${direction[0]}${node.name ? `(${node.name})` : ""}${node.key ? `#${node.key}` : ""}[${(node.children || []).map(shape).join(", ")}]`;
}
const screenShape = layout => shape({ direction: layout.layout.direction, name: layout.screen.name, key: layout.screen.key, children: layout.layout.children });

test("finance dashboard v2 → ASCII → v2 keeps the structure, and ASCII is a fixed point", () => {
  const layout = JSON.parse(example("layouts/finance-dashboard.v2.json"));
  const { ascii, warnings } = renderAscii(layout);
  const again = processAscii(ascii).layout;
  assert.equal(screenShape(again), screenShape(layout));
  assert.equal(again.screen.name, layout.screen.name);
  assert.equal(again.layout.direction, "HORIZONTAL");
  assert.equal(renderAscii(again).ascii, ascii);
  assert.ok(warnings.some(w => w.includes('"Sidebar".sections')), "complex props are reported, not silently dropped");
  assert.ok(ascii.includes("text.Text@1: Tất cả | text.Text@2: Tuần này"), "text layers are written as text.<path>");
});

test("wireframes survive ASCII → v2 → ASCII → v2", () => {
  for (const file of ["dashboard.ascii", "mobile-login.ascii"]) {
    const first = processAscii(example(file)).layout;
    const second = processAscii(renderAscii(first).ascii).layout;
    assert.equal(screenShape(second), screenShape(first), file);
  }
});

test("only keys that cannot be re-derived are written, as #key", () => {
  const layout = {
    version: "2.0",
    screen: { name: "Keys", key: "keys-demo" },
    layout: {
      type: "SCREEN",
      children: [
        { componentName: "Card", key: "c.card.0" },
        { componentName: "Card", key: "hero" },
        { type: "CONTAINER", name: "Main", key: "main", children: [{ type: "TEXT", text: "a" }, { type: "TEXT", text: "b" }] },
        { componentName: "Card", key: "x:weird key" }
      ]
    }
  };
  const { ascii, warnings } = renderAscii(layout);
  assert.match(ascii, /^\+-- Keys #keys-demo -+/);
  assert.ok(ascii.includes("[Card]"));
  assert.ok(ascii.includes("[Card#hero]"));
  assert.ok(ascii.includes("+-- Main #main "));
  assert.ok(warnings.some(w => w.includes('key "x:weird key" không viết được')));

  const again = processAscii(ascii).layout;
  assert.equal(again.screen.key, "keys-demo");
  assert.deepEqual(again.layout.children.map(c => c.key), [undefined, "hero", "main", undefined]);
});

test("compact mode shortens props and says it cannot be compiled back", () => {
  const layout = processAscii(example("dashboard.ascii")).layout;
  const { ascii, warnings } = renderAscii(layout, { compact: true });
  assert.ok(ascii.includes("[StatCard: Title: Doanh thu | Value: $124,592 | …]"));
  assert.ok(warnings.some(w => w.includes("không dùng để biên dịch lại")));
});

test("v1 layouts are drawn row by row; derived keys are counted over the whole list", () => {
  const layout = processAscii(example("dashboard.ascii"), {}, { schema: "v1" }).layout;
  // Keys as the plugin reads them back: derived over all instances
  layout.instances.forEach((item, i, all) => {
    item.key = `c.${item.componentName.toLowerCase()}.${all.slice(0, i).filter(o => o.componentName === item.componentName).length}`;
  });
  const { ascii, warnings } = renderAscii(layout);
  const buttons = ascii.split("\n").find(line => line.includes("Xuất Báo Cáo CSV"));
  assert.ok(buttons.includes("Thêm Giao Dịch"), "items with the same y share a line");
  assert.ok(!ascii.includes("#c."), "derived keys are not written");
  assert.ok(!warnings.some(w => w.includes("key")), warnings.join("\n"));
});
