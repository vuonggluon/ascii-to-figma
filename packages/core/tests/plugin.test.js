import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createFigmaMock, loadPlugin, runMcpScript, hex } from "./helpers/figma-mock.js";
import { compileToMcpScript } from "../generator.js";
import { processAscii, renderAscii } from "../index.js";

const example = name => JSON.parse(fs.readFileSync(new URL(`../../../examples/layouts/${name}`, import.meta.url), "utf8"));
const screenTree = (children, screen = {}) => ({
  version: "2.0",
  screen: { name: "Test Screen", width: 1200, height: 800, ...screen },
  layout: { type: "SCREEN", direction: "VERTICAL", children }
});

// A small Design System spread over pages that are NOT loaded yet (dynamic-page)
function designSystem() {
  const mock = createFigmaMock();
  const icons = mock.addPage("Icons");
  const components = mock.addPage("Components");
  const legacy = mock.addPage("Legacy");

  const circle = mock.addComponent(icons, { name: "circle", width: 20, height: 20, children: [{ type: "ELLIPSE" }] });
  const add = mock.addComponent(icons, { name: "add", width: 24, height: 24, children: [{ type: "VECTOR" }] });

  mock.addComponentSet(components, {
    name: "Primary Button",
    layoutMode: "HORIZONTAL",
    definitions: {
      "Label#1:0": { type: "TEXT", defaultValue: "Button" },
      "Icon Leading#1:1": { type: "BOOLEAN", defaultValue: true },
      "Icon Trailing#1:2": { type: "BOOLEAN", defaultValue: false },
      Size: { type: "VARIANT", defaultValue: "Medium", variantOptions: ["Small", "Medium", "Large"] }
    },
    texts: [{ name: "Label", characters: "Button", propRef: "Label#1:0" }],
    slots: [{ name: "Icon Leading", component: circle }],
    variants: ["Small", "Medium", "Large"].map(size => ({ variantProperties: { Size: size } }))
  });
  mock.addComponent(components, {
    name: "Search field",
    width: 360,
    height: 40,
    layoutMode: "HORIZONTAL",
    fills: [{ type: "SOLID", color: hex("#FFFFFF") }],
    definitions: { "Placeholder#2:0": { type: "TEXT", defaultValue: "Search" } },
    texts: [{ name: "Placeholder", characters: "Search", propRef: "Placeholder#2:0" }]
  });
  mock.addComponent(components, { name: "Avatar", width: 40, height: 40 });
  mock.addComponent(legacy, { name: "Avatar", width: 32, height: 32 });
  mock.addComponent(components, { name: "_Private Base" });
  mock.addComponent(components, {
    name: "Branded Label",
    definitions: { "Text#3:0": { type: "TEXT", defaultValue: "Hi" } },
    texts: [{ name: "Text", characters: "Hi", propRef: "Text#3:0", fontName: { family: "Be Vietnam Pro", style: "Bold" } }]
  });

  const plugin = loadPlugin(mock);
  return { mock, plugin, add, circle };
}

function walk(node, visit) {
  visit(node);
  for (const child of node._children || []) walk(child, visit);
}

function assertFiniteGeometry(root) {
  walk(root, node => {
    for (const key of ["x", "y", "width", "height", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft"]) {
      if (node[key] !== undefined) assert.ok(Number.isFinite(node[key]), `${node.name}.${key} = ${node[key]}`);
    }
  });
}

test("finance dashboard v2 example renders; unknown nodeIds fall back to name lookup", async () => {
  const { mock, plugin } = designSystem();
  const result = await plugin.assemble(example("finance-dashboard.v2.json"));
  assert.equal(result.success, true, result.error);

  const root = mock.nodes.get(result.screenId);
  assert.equal(root.name, "Finance Dashboard 1440 - High Fidelity");
  assert.equal(result.screenKey, "finance-dashboard");
  assert.equal(root.width, 1440);
  assert.equal(root.layoutMode, "HORIZONTAL");
  assertFiniteGeometry(root);

  const [sidebar, main] = root.children;
  assert.equal(sidebar.name, "Sidebar");
  assert.equal(sidebar.width, 240);
  assert.equal(sidebar.layoutSizingVertical, "FILL");
  assert.equal(main.name, "Main Content");
  assert.equal(main.layoutSizingHorizontal, "FILL");
  assert.equal(main.layoutSizingVertical, "FILL");

  // Search field / Avatar / Primary Button exist in the mock DS (other nodeIds come from the author's file)
  assert.equal(result.successCount, 3, "Search field, Avatar, Primary Button");
  assert.ok(!result.warnings.some(w => w.includes("14590:63496")), "Search field was found by name: no nodeId noise");
  assert.ok(result.warnings.some(w => w.includes('Không tìm thấy master component "Card header" (nodeId 14416:164112 không có trong file này')));
  assert.ok(result.warnings.some(w => w.includes('Có 2 component tên "Avatar"')));

  // Sidebar menu now comes from the layout JSON, not from hardcoded demo data
  const labels = sidebar.findAll(n => n.type === "TEXT").map(n => n.characters);
  assert.ok(labels.includes("Danh mục đầu tư"));
  assert.ok(labels.includes("VN"));
  assert.ok(!mock.currentPage.children.some(n => n.name.includes("đang dựng")), "staging frame is cleaned up");
});

test("lean JSON (componentName only) resolves components on other pages and applies props", async () => {
  const { mock, plugin, add } = designSystem();
  const result = await plugin.assemble(screenTree([
    { componentName: "Search field", properties: { Placeholder: "Tìm giao dịch..." } },
    { componentName: "Primary Button", properties: { label: "+ Thêm Thẻ", Size: "large" } }
  ]));
  assert.equal(result.success, true, result.error);
  assert.equal(result.successCount, 2);
  assert.equal(result.fallbackCount, 0);
  assert.deepEqual(result.warnings, []);

  const [search, button] = mock.nodes.get(result.screenId).children;
  assert.equal(search.findOne(n => n.type === "TEXT").characters, "Tìm giao dịch...");
  assert.equal(button.componentProperties.Size.value, "Large");
  assert.equal(button.componentProperties["Label#1:0"].value, "Thêm Thẻ");
  assert.equal(button.componentProperties["Icon Leading#1:1"].value, true);
  assert.equal(button.findOne(n => n.name === "Icon Leading")._mainComponent, add, "leading icon swapped to 'add'");
});

test("one bad property value does not drop the others", async () => {
  const { mock, plugin } = designSystem();
  const result = await plugin.assemble(screenTree([
    { componentName: "Primary Button", properties: { Label: "OK", Size: "Huge", Foo: "bar" } },
    { componentName: "Branded Label", properties: { Text: "Xin chào" } }
  ]));
  assert.equal(result.success, true);
  const [button, branded] = mock.nodes.get(result.screenId).children;
  assert.equal(button.componentProperties["Label#1:0"].value, "OK");
  assert.equal(button.componentProperties.Size.value, "Small", "invalid variant keeps the default variant");
  assert.ok(result.warnings.some(w => w.includes('variant "Size" không có giá trị "Huge"')));
  assert.ok(result.warnings.some(w => w.includes("bỏ qua property không tồn tại: Foo")));
  assert.ok(result.warnings.some(w => w.includes('Thiếu font "Be Vietnam Pro Bold"')));
  assert.equal(branded.findOne(n => n.type === "TEXT").characters, "Hi");
});

test("a selected frame is never wiped unless target is 'selection'", async () => {
  const { mock, plugin } = designSystem();
  const unrelated = mock.addFrame(mock.currentPage, { name: "Unrelated", childCount: 2 });
  mock.currentPage.selection = [unrelated];

  const result = await plugin.assemble(screenTree([{ componentName: "Avatar" }], { name: "New Screen" }));
  assert.equal(result.targetResolvedBy, "new");
  assert.notEqual(result.screenId, unrelated.id);
  assert.equal(unrelated.children.length, 2);

  mock.currentPage.selection = [unrelated];
  const explicit = await plugin.assemble(screenTree([{ componentName: "Avatar" }], { name: "Unrelated", target: "selection" }));
  assert.equal(explicit.targetResolvedBy, "selection");
  assert.equal(explicit.screenId, unrelated.id);
  assert.equal(unrelated.children.length, 1);
});

test("name matching only takes screens this engine created; hand-made frames are left alone", async () => {
  const { mock, plugin } = designSystem();
  const handMade = mock.addFrame(mock.currentPage, { name: "Dashboard", childCount: 3 });

  const first = await plugin.assemble(screenTree([{ componentName: "Avatar" }], { name: "Dashboard" }));
  assert.equal(first.targetResolvedBy, "new");
  assert.notEqual(first.screenId, handMade.id);
  assert.equal(handMade.children.length, 3);
  assert.ok(first.warnings.some(w => w.includes('Frame "Dashboard" đã có nhưng không do công cụ tạo')));
  assert.equal(first.screenKey, "dashboard");

  const second = await plugin.assemble(screenTree([{ componentName: "Avatar" }], { name: "dashboard" }));
  assert.equal(second.targetResolvedBy, "name");
  assert.equal(second.screenId, first.screenId);
  assert.equal(handMade.children.length, 3);
});

test("targetNodeId on another page updates the frame where it lives (Section kept)", async () => {
  const { mock, plugin } = designSystem();
  const otherPage = mock.addPage("Screens");
  const section = mock.addSection(otherPage, "Flow");
  const frame = mock.addFrame(section, { name: "Checkout", childCount: 1 });

  const result = await plugin.assemble(screenTree([{ componentName: "Avatar" }], { name: "Checkout v2", targetNodeId: frame.id }));
  assert.equal(result.success, true, result.error);
  assert.equal(result.screenId, frame.id);
  assert.equal(frame.parent, section);
  assert.equal(frame.name, "Checkout v2");
  assert.equal(mock.currentPage, otherPage);
  assert.deepEqual(mock.currentPage.selection.map(n => n.id), [frame.id]);
});

test("a failed build leaves the existing frame untouched and removes the staging frame", async () => {
  const { mock, plugin } = designSystem();
  const frame = mock.addFrame(mock.currentPage, { name: "Keep Me", childCount: 2 });
  mock.hooks.onResize = node => {
    if (node.name.includes("đang dựng")) throw new Error("boom");
  };
  const result = await plugin.assemble(screenTree([{ componentName: "Avatar" }], { targetNodeId: frame.id }));
  assert.equal(result.success, false);
  assert.match(result.error, /boom/);
  assert.equal(frame.children.length, 2);
  assert.ok(!mock.currentPage.children.some(n => n.name.includes("đang dựng")));
});

test("HUG/FILL conflicts are reported, STRETCH fills the cross axis, TEXT nodes render", async () => {
  const { mock, plugin } = designSystem();
  const result = await plugin.assemble(screenTree([
    { type: "ROW", name: "Toolbar", children: [{ componentName: "Avatar", sizing: { horizontal: "FILL" } }] },
    {
      type: "ROW", name: "Cards", alignItems: "STRETCH", sizing: { horizontal: "FILL", vertical: "FIXED", height: 120 },
      children: [{ componentName: "Stat A", isFallback: true, properties: { Title: "A", Value: "1" } }, { type: "TEXT", text: "Ghi chú", fontWeight: 600, fontSize: 18 }]
    }
  ]));
  assert.equal(result.success, true, result.error);
  assert.ok(result.warnings.some(w => w.includes('"Toolbar" HUG theo chiều ngang')));

  const cards = mock.nodes.get(result.screenId).children[1];
  const [stat, note] = cards.children;
  assert.equal(stat.layoutSizingVertical, "FILL");
  assert.equal(note.type, "TEXT");
  assert.equal(note.characters, "Ghi chú");
  assert.equal(note.fontName.style, "Semi Bold");
  assert.equal(note.fontSize, 18);
});

test("finance dashboard v1 (absolute) example renders placeholders at their coordinates", async () => {
  const { mock, plugin } = designSystem();
  const layout = example("finance-dashboard.v1.json");
  const result = await plugin.assemble(layout);
  assert.equal(result.success, true, result.error);
  const root = mock.nodes.get(result.screenId);
  assert.equal(root.layoutMode, "NONE");
  assert.equal(root.children.length, layout.instances.length);

  const statIndex = layout.instances.findIndex(i => i.componentName === "StatCard");
  const stat = root.children[statIndex];
  assert.equal(stat.x, layout.instances[statIndex].x);
  assert.equal(stat.width, layout.instances[statIndex].width);
  assertFiniteGeometry(root);
});

test("scan: private components skipped, duplicates recorded, prop ids stripped", async () => {
  const { mock, plugin } = designSystem();
  await plugin.send({ type: "scan-ui-kit", options: { scope: "all" } });
  const scanned = mock.lastMessage("ui-kit-scanned");
  const { components, metadata } = scanned.registry;

  assert.ok(!("_Private Base" in components));
  assert.equal(metadata.skippedPrivate, 1);
  assert.equal(components.Avatar.duplicates.length, 1);
  assert.deepEqual(components["Primary Button"].exposedProps, ["Label", "Icon Leading", "Icon Trailing", "Size"]);
  assert.deepEqual(components["Primary Button"].variants, { Size: ["Small", "Medium", "Large"] });
  assert.ok(scanned.warnings.some(w => w.includes("trùng tên")));
});

test("scan: a component set Figma flags as broken does not abort the whole file", async () => {
  const { mock, plugin } = designSystem();
  mock.addComponentSet(mock.figma.root.children[1], {
    name: "Broken Chip",
    hasErrors: true,
    definitions: { State: { type: "VARIANT", defaultValue: "On", variantOptions: ["On"] } },
    variants: [{ variantProperties: { State: "On" } }, { variantProperties: { State: "On" } }]
  });
  await plugin.send({ type: "scan-ui-kit", options: { scope: "all" } });
  assert.equal(mock.lastMessage("scan-failed"), undefined);
  const scanned = mock.lastMessage("ui-kit-scanned");
  assert.ok("Broken Chip" in scanned.registry.components);
  assert.ok("Primary Button" in scanned.registry.components);
  assert.ok(scanned.warnings.some(w => w.includes("Broken Chip")));
});

test("color linking binds exact semantic tokens only and never touches instance internals", async () => {
  const { mock, plugin } = designSystem();
  const white = mock.addVariable({ name: "colors/base/white", color: "#FFFFFF" });
  const surface = mock.addVariable({ name: "background/surface", aliasOf: white });
  mock.addVariable({ name: "colors/slate/50", color: "#F8FAFC" });

  const result = await plugin.assemble(screenTree([
    { type: "CONTAINER", name: "White Card", bg: "#FFFFFF", children: [{ componentName: "Search field" }] },
    { type: "CONTAINER", name: "Grey", bg: "#F2F2F2", children: [{ componentName: "Avatar" }] }
  ]));
  assert.equal(result.success, true, result.error);

  const root = mock.nodes.get(result.screenId);
  const [card, grey] = root.children;
  assert.equal(card.fills[0].boundVariables.color.id, surface.id);
  assert.equal(grey.fills[0].boundVariables, undefined, "#F2F2F2 is not close enough to any token");
  assert.equal(root.fills[0].boundVariables.color.id, mock.variables[2].id, "screen bg #F8FAFC → colors/slate/50");
  const search = card.children[0];
  assert.equal(search.fills[0].boundVariables, undefined, "instance fills belong to the master component");
});

test("generated MCP script runs the same engine", async () => {
  const { mock } = designSystem();
  const script = compileToMcpScript(screenTree([{ componentName: "Primary Button", properties: { label: "Lưu" } }], { name: "From MCP" }));
  const result = await runMcpScript(mock, script);
  assert.equal(result.success, true, result.error);
  assert.equal(result.successCount, 1);
  const button = mock.nodes.get(result.screenId).children[0];
  assert.equal(button.componentProperties["Label#1:0"].value, "Lưu");
});

// ---------------------------------------------------------------------------
// Keyed reconciliation (screen.key + node keys)
// ---------------------------------------------------------------------------
const byId = (mock, id) => mock.nodes.get(id);
const childNamed = (frame, name) => frame.children.find(n => n.name === name);

test("same screen.key updates nodes in place: ids kept, changes applied, removed nodes deleted, hand-made layers kept", async () => {
  const { mock, plugin } = designSystem();
  const first = await plugin.assemble(screenTree([
    {
      type: "ROW", name: "Toolbar", key: "toolbar", sizing: { horizontal: "FILL" },
      children: [
        { componentName: "Search field", key: "search", properties: { Placeholder: "Tìm..." } },
        { componentName: "Primary Button", key: "save", properties: { label: "Lưu", Size: "Large" } }
      ]
    },
    { type: "TEXT", text: "Tổng quan" },
    { componentName: "Avatar" }
  ], { name: "Dashboard", key: "dash" }));
  assert.equal(first.success, true, first.error);
  assert.deepEqual(first.changes, { created: 5, updated: 0, removed: 0, kept: 0 });

  const root = byId(mock, first.screenId);
  const toolbar = childNamed(root, "Toolbar");
  const save = toolbar.children[1];
  const title = root.children.find(n => n.type === "TEXT");
  mock.addFrame(root, { name: "Ghi chú tay" });

  const second = await plugin.assemble(screenTree([
    { type: "TEXT", text: "Tổng quan (mới)" },
    {
      type: "ROW", name: "Toolbar", key: "toolbar", sizing: { horizontal: "FILL" },
      children: [
        { componentName: "Search field", key: "search", properties: { Placeholder: "Tìm..." } },
        { componentName: "Primary Button", key: "save", properties: { label: "Lưu thay đổi" } }
      ]
    },
    { componentName: "Badge", isFallback: true, properties: { Title: "Mới" } }
  ], { name: "Dashboard", key: "dash" }));

  assert.equal(second.success, true, second.error);
  assert.equal(second.targetResolvedBy, "key");
  assert.equal(second.screenId, first.screenId);
  assert.deepEqual(second.changes, { created: 1, updated: 4, removed: 1, kept: 1 });

  assert.deepEqual(root.children.slice(1).map(n => n.name), ["Toolbar", "Badge", "Ghi chú tay"], "spec order first, hand-made layer last");
  assert.equal(root.children[0], title, "text node kept its id");
  assert.equal(title.characters, "Tổng quan (mới)");
  assert.equal(root.children[1], toolbar);
  assert.equal(toolbar.children[1], save);
  assert.equal(save.componentProperties["Label#1:0"].value, "Lưu thay đổi");
  assert.equal(save.componentProperties.Size.value, "Medium", "Size removed from the spec → back to the default");
  assert.ok(!root.children.some(n => n.name === "Avatar"), "node removed from the spec is deleted");
  assert.ok(second.warnings.some(w => w.includes("giữ lại 1 layer không do công cụ tạo")));
});

test("changing componentName for the same key swaps the instance and keeps its id", async () => {
  const { mock, plugin } = designSystem();
  const first = await plugin.assemble(screenTree([{ componentName: "Search field", key: "field", properties: { Placeholder: "A" } }], { key: "swap" }));
  const instance = byId(mock, first.screenId).children[0];

  const second = await plugin.assemble(screenTree([{ componentName: "Primary Button", key: "field", properties: { label: "OK" } }], { key: "swap" }));
  assert.equal(second.success, true, second.error);
  assert.deepEqual(second.changes, { created: 0, updated: 1, removed: 0, kept: 0 });
  assert.equal(byId(mock, second.screenId).children[0], instance);
  assert.equal(instance._mainComponent.parent.name, "Primary Button");
  assert.equal(instance.componentProperties["Label#1:0"].value, "OK");
});

test("patch mode keeps managed nodes missing from the spec; FILL removed from the spec is reset", async () => {
  const { mock, plugin } = designSystem();
  const first = await plugin.assemble(screenTree([
    { componentName: "Avatar", key: "a" },
    { componentName: "Search field", key: "b", sizing: { horizontal: "FILL" } }
  ], { key: "patchy" }));
  const root = byId(mock, first.screenId);
  const search = root.children[1];
  assert.equal(search.layoutSizingHorizontal, "FILL");

  const patched = await plugin.assemble({ ...screenTree([{ componentName: "Search field", key: "b" }], { key: "patchy" }), mode: "patch" });
  assert.deepEqual(patched.changes, { created: 0, updated: 1, removed: 0, kept: 0 });
  assert.equal(root.children.length, 2);
  assert.equal(search.layoutSizingHorizontal, "HUG", "stale FILL dropped (auto-layout component hugs again)");

  const full = await plugin.assemble(screenTree([{ componentName: "Search field", key: "b" }], { key: "patchy" }));
  assert.equal(full.changes.removed, 1);
  assert.equal(root.children.length, 1);
});

test("a hand-made frame targeted by id is adopted once, then updated in place", async () => {
  const { mock, plugin } = designSystem();
  const legacy = mock.addFrame(mock.currentPage, { name: "Legacy Screen", childCount: 4 });

  const adopted = await plugin.assemble(screenTree([{ componentName: "Avatar", key: "avatar" }], { name: "Legacy Screen", targetNodeId: legacy.id }));
  assert.equal(adopted.success, true, adopted.error);
  assert.equal(adopted.screenId, legacy.id);
  assert.equal(adopted.screenKey, "legacy-screen");
  assert.equal(legacy.children.length, 1);
  assert.ok(adopted.warnings.some(w => w.includes("chưa do công cụ quản lý")));
  const avatar = legacy.children[0];

  const again = await plugin.assemble(screenTree([{ componentName: "Avatar", key: "avatar" }], { key: "legacy-screen" }));
  assert.equal(again.targetResolvedBy, "key");
  assert.deepEqual(again.changes, { created: 0, updated: 1, removed: 0, kept: 0 });
  assert.equal(legacy.children[0], avatar);
});

test("read-screen gives back a layout that re-renders without changes", async () => {
  const { mock, plugin } = designSystem();
  const layout = screenTree([
    { type: "TEXT", text: "Tiêu đề", fontSize: 20, fontWeight: "Bold" },
    {
      type: "ROW", name: "Actions", gap: 12, justifyContent: "SPACE_BETWEEN", sizing: { horizontal: "FILL" },
      children: [
        { componentName: "Primary Button", properties: { label: "+ Thêm", Size: "Large" } },
        { componentName: "Search field", sizing: { horizontal: "FIXED", width: 300 } }
      ]
    },
    {
      type: "CONTAINER", name: "Card", bg: "#FFFFFF", padding: [8, 12, 8, 12], cornerRadius: 12,
      children: [{ componentName: "StatCard", isFallback: true, properties: { Title: "Doanh thu", Value: "1,2 tỷ" } }]
    }
  ], { name: "Round Trip", key: "round-trip" });
  const created = await plugin.assemble(layout);
  assert.equal(created.success, true, created.error);

  const read = await plugin.assemble({ action: "read-screen", key: "round-trip" });
  assert.equal(read.success, true, read.error);
  const back = read.layout;
  assert.equal(back.screen.key, "round-trip");
  assert.equal(back.layout.direction, "VERTICAL");
  const [text, row, card] = back.layout.children;
  assert.equal(text.text, "Tiêu đề");
  assert.equal(text.fontWeight, "Bold");
  assert.equal(row.type, "ROW");
  assert.equal(row.name, "Actions");
  assert.equal(row.gap, 12);
  assert.equal(row.justifyContent, "SPACE_BETWEEN");
  assert.equal(row.children[0].componentName, "Primary Button");
  assert.equal(row.children[0].properties.Size, "Large");
  assert.deepEqual(row.children[1].sizing, { horizontal: "FIXED", width: 300 });
  assert.equal(card.bg, "#FFFFFF");
  assert.deepEqual(card.padding, [8, 12, 8, 12]);
  assert.deepEqual(card.children[0].properties, { Title: "Doanh thu", Value: "1,2 tỷ" });

  const button = byId(mock, created.screenId).children[1].children[0];
  const again = await plugin.assemble(back);
  assert.equal(again.success, true, again.error);
  assert.equal(again.screenId, created.screenId);
  assert.equal(again.changes.created, 0);
  assert.equal(again.changes.removed, 0);
  assert.equal(button.componentProperties["Icon Leading#1:1"].value, true, "leading icon survives the round trip");
});

test("snapshot exports the screen as PNG and lowers the scale when the image is too big", async () => {
  const { plugin } = designSystem();
  const pushed = await plugin.assemble(screenTree([{ componentName: "Avatar" }], { key: "snap", width: 400, height: 300 }));
  assert.equal(pushed.success, true, pushed.error);

  const shot = await plugin.assemble({ action: "snapshot", key: "snap", scale: 2 });
  assert.equal(shot.success, true, shot.error);
  assert.equal(shot.screenKey, "snap");
  assert.deepEqual([shot.width, shot.height, shot.scale], [800, 600, 2]);
  assert.deepEqual([...Buffer.from(shot.image, "base64").subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

  // 12M pixels ≈ 16MB of base64 at scale 1 → exported again at 0.5
  const huge = await plugin.assemble(screenTree([], { key: "huge", width: 4000, height: 3000 }));
  assert.equal(huge.success, true, huge.error);
  const reduced = await plugin.assemble({ action: "snapshot", key: "huge" });
  assert.equal(reduced.success, true, reduced.error);
  assert.equal(reduced.scale, 0.5);
  assert.ok(reduced.warnings.some(w => w.includes("giảm scale")));
});

// Sample-text component with nested, repeated and hidden text layers
function pageHeaderKit() {
  const mock = createFigmaMock();
  const page = mock.addPage("Header");
  mock.addComponent(page, {
    name: "Page header",
    layoutMode: "VERTICAL",
    frames: [
      { name: "Header", texts: [{ name: "Title", characters: "Table header" }, { name: "Caption", characters: "Caption" }] },
      { name: "Actions", frames: [{ name: "Button", texts: [{ name: "Text", characters: "Button" }] }, { name: "Button", texts: [{ name: "Text", characters: "Button" }] }] },
      { name: "Meta", texts: [{ name: "Badge", characters: "Badge", hidden: true }] }
    ]
  });
  return { mock, plugin: loadPlugin(mock) };
}

test("scan lists each component's visible text layers by shortest unique path", async () => {
  const { mock, plugin } = pageHeaderKit();
  await plugin.send({ type: "scan-ui-kit", options: { scope: "all" } });
  const entry = mock.lastMessage("ui-kit-scanned").registry.components["Page header"];
  assert.deepEqual(entry.texts, { Title: "Table header", Caption: "Caption", "Text@1": "Button", "Text@2": "Button" });
});

test("texts write layers by path, revert when dropped, and round-trip through pull", async () => {
  const { mock, plugin } = pageHeaderKit();
  const header = texts => screenTree([{ componentName: "Page header", key: "head", texts }], { key: "texts-demo" });
  const layerText = (screenId, name, n = 0) => byId(mock, screenId).children[0].findAll(t => t.type === "TEXT" && t.name === name)[n].characters;

  const first = await plugin.assemble(header({ Title: "Chi tiết đơn hàng", "Header/Caption": "DH-10245", "Text@2": "Xác nhận", Text: "?", Nope: "?" }));
  assert.equal(first.success, true, first.error);
  assert.equal(layerText(first.screenId, "Title"), "Chi tiết đơn hàng");
  assert.equal(layerText(first.screenId, "Caption"), "DH-10245");
  assert.deepEqual([layerText(first.screenId, "Text", 0), layerText(first.screenId, "Text", 1)], ["Button", "Xác nhận"]);
  assert.ok(first.warnings.some(w => w.includes('text "Text" — khớp 2 layer') && w.includes("Text@1, Text@2")));
  assert.ok(first.warnings.some(w => w.includes('text "Nope" — không có layer nào khớp') && w.includes("Title, Caption")));

  const read = await plugin.assemble({ action: "read-screen", key: "texts-demo" });
  assert.deepEqual(read.layout.layout.children[0].texts, { Title: "Chi tiết đơn hàng", Caption: "DH-10245", "Text@2": "Xác nhận" });

  // A designer edit the engine never made survives; texts dropped from the layout go back to the kit's text
  byId(mock, first.screenId).children[0].findAll(t => t.name === "Text")[0].characters = "Huỷ";
  const second = await plugin.assemble(header({ Title: "Chi tiết đơn hàng" }));
  assert.equal(second.screenId, first.screenId);
  assert.equal(layerText(second.screenId, "Caption"), "Caption");
  assert.deepEqual([layerText(second.screenId, "Text", 0), layerText(second.screenId, "Text", 1)], ["Huỷ", "Button"]);

  const updated = await plugin.assemble({ action: "update-nodes", key: "texts-demo", set: [{ key: "head", texts: { Title: null, Caption: "Mới" } }] });
  assert.equal(updated.success, true, updated.error);
  assert.equal(layerText(second.screenId, "Title"), "Table header");
  assert.equal(layerText(second.screenId, "Caption"), "Mới");

  const listed = await plugin.assemble({ action: "list-texts", key: "texts-demo", node: "head" });
  assert.deepEqual(listed.texts.map(t => [t.path, t.text, t.hidden]), [
    ["Title", "Table header", false], ["Caption", "Mới", false], ["Text@1", "Huỷ", false], ["Text@2", "Button", false], ["Badge", "Badge", true]
  ]);
});

test("layout frames do not clip their children; rounded cards do; clipsContent overrides and round-trips", async () => {
  const { mock, plugin } = designSystem();
  const layout = screenTree([
    { type: "ROW", key: "metrics", padding: 0, children: [{ componentName: "Avatar" }] },
    { type: "CONTAINER", key: "card", cornerRadius: 12, bg: "#FFFFFF", children: [{ componentName: "Avatar" }] },
    { type: "CONTAINER", key: "forced", clipsContent: true, children: [{ componentName: "Avatar" }] }
  ], { key: "clip-demo" });
  const result = await plugin.assemble(layout);
  assert.equal(result.success, true, result.error);
  const [metrics, card, forced] = byId(mock, result.screenId).children;
  assert.deepEqual([metrics.clipsContent, card.clipsContent, forced.clipsContent], [false, true, true]);

  const read = await plugin.assemble({ action: "read-screen", key: "clip-demo" });
  assert.deepEqual(read.layout.layout.children.map(c => c.clipsContent), [undefined, undefined, true], "only the non-default value is written");

  // A frame the engine made before this rule is fixed by the next push
  metrics.clipsContent = true;
  await plugin.assemble(layout);
  assert.equal(metrics.clipsContent, false);
});

test("list-screens and delete-screen work by key", async () => {
  const { mock, plugin } = designSystem();
  const a = await plugin.assemble(screenTree([{ componentName: "Avatar" }], { name: "Màn hình A", key: "screen-a" }));
  await plugin.assemble(screenTree([{ componentName: "Avatar" }], { name: "Màn hình B" }));

  const listed = await plugin.assemble({ action: "list-screens" });
  assert.deepEqual(listed.screens.map(s => s.key).sort(), ["man-hinh-b", "screen-a"]);

  const deleted = await plugin.assemble({ action: "delete-screen", key: "screen-a" });
  assert.equal(deleted.success, true, deleted.error);
  assert.equal(deleted.deleted.id, a.screenId);
  assert.equal(byId(mock, a.screenId).removed, true);
  assert.deepEqual((await plugin.assemble({ action: "list-screens" })).screens.map(s => s.key), ["man-hinh-b"]);

  const missing = await plugin.assemble({ action: "delete-screen", key: "screen-a" });
  assert.equal(missing.success, false);
});

test("v1 (absolute) screens are reconciled and read back too", async () => {
  const { mock, plugin } = designSystem();
  const layout = example("finance-dashboard.v1.json");
  const first = await plugin.assemble(layout);
  assert.equal(first.success, true, first.error);
  const ids = byId(mock, first.screenId).children.map(n => n.id);

  const read = await plugin.assemble({ action: "read-screen", key: "finance-dashboard-v1" });
  assert.equal(read.layout.version, "1.0");
  assert.equal(read.layout.instances.length, layout.instances.length);
  assert.equal(read.layout.instances[0].componentName, "Sidebar");
  assert.equal(read.layout.instances[0].x, layout.instances[0].x);

  const again = await plugin.assemble(read.layout);
  assert.equal(again.success, true, again.error);
  assert.deepEqual(again.changes, { created: 0, updated: layout.instances.length, removed: 0, kept: 0 });
  assert.deepEqual(byId(mock, again.screenId).children.map(n => n.id), ids);
});

test("ASCII → Figma → read back → ASCII → Figma keeps every node (ids stable)", async () => {
  const { mock, plugin } = designSystem();
  const wireframe = `
+-- Tìm kiếm #search-page ---------------------------------------------+
|  [Search field: Placeholder: Tìm đơn hàng]          [Avatar]         |
|  +-- Kết quả #results ------------------+  +-- Bộ lọc ------------+ |
|  | [Card#o1: Title: Đơn #1001]          |  | Trạng thái           | |
|  | [Card#o2: Title: Đơn #1002]          |  | [Primary Button: Lọc]| |
|  +--------------------------------------+  +----------------------+ |
+----------------------------------------------------------------------+`;
  const compiled = processAscii(wireframe).layout;
  assert.equal(compiled.screen.key, "search-page");
  const first = await plugin.assemble(compiled);
  assert.equal(first.success, true, first.error);
  const ids = [];
  walk(byId(mock, first.screenId), n => ids.push(n.id));

  const read = await plugin.assemble({ action: "read-screen", key: "search-page" });
  const { ascii } = renderAscii(read.layout);
  assert.ok(ascii.includes("[Card#o1: Title: Đơn #1001]"));
  assert.ok(ascii.includes("+-- Kết quả #results "));

  const recompiled = processAscii(ascii).layout;
  const second = await plugin.assemble(recompiled);
  assert.equal(second.success, true, second.error);
  assert.equal(second.screenId, first.screenId);
  assert.equal(second.changes.created, 0, JSON.stringify(second.changes));
  assert.equal(second.changes.removed, 0);
  const idsAfter = [];
  walk(byId(mock, second.screenId), n => idsAfter.push(n.id));
  assert.deepEqual(idsAfter, ids);

  // Editing the ASCII only touches what changed (same-length edits keep the boxes aligned)
  const edited = ascii.replace("[Card#o2: Title: Đơn #1002]", "[Card#o2: Title: Đơn #2002]").replace("Trạng thái", "Tình trạng");
  const third = await plugin.assemble(processAscii(edited).layout);
  assert.equal(third.changes.created, 1, "only the edited placeholder is rebuilt");
  assert.equal(third.changes.removed, 1);
  const texts = [];
  walk(byId(mock, third.screenId), n => n.type === "TEXT" && texts.push(n.characters));
  assert.ok(texts.includes("Tình trạng"));
});

test("update-nodes changes only the given nodes, keeps ids, children and designer edits", async () => {
  const { mock, plugin } = designSystem();
  const first = await plugin.assemble(screenTree([
    { type: "TEXT", key: "title", text: "Tổng quan" },
    {
      type: "CONTAINER", name: "Card", key: "card", bg: "#FFFFFF",
      children: [
        { componentName: "Primary Button", key: "save", properties: { label: "Lưu", Size: "Large" } },
        { componentName: "Badge", isFallback: true, key: "badge", properties: { Title: "Mới" } }
      ]
    }
  ], { key: "upd" }));
  const root = byId(mock, first.screenId);
  const [title, card] = root.children;
  const [save, badge] = card.children;
  save.setProperties({ Size: "Small" }); // designer's manual change

  const result = await plugin.assemble({
    action: "update-nodes",
    key: "upd",
    set: [
      { key: "save", properties: { label: "Lưu nháp" } },
      { key: "title", text: "Tổng quan tuần" },
      { key: "card", bg: "#F8FAFC", gap: 24 },
      { key: "card/badge", properties: { Title: "Hot" } }
    ]
  });
  assert.equal(result.success, true, result.error);
  assert.deepEqual(result.changes, { created: 1, updated: 3, removed: 1, kept: 0 });

  assert.deepEqual(root.children, [title, card]);
  assert.equal(title.characters, "Tổng quan tuần");
  assert.equal(card.itemSpacing, 24);
  assert.equal(card.children.length, 2);
  assert.equal(card.children[0], save);
  assert.equal(save.componentProperties["Label#1:0"].value, "Lưu nháp");
  assert.equal(save.componentProperties.Size.value, "Small", "designer's change survives a patch of another prop");
  assert.notEqual(card.children[1], badge, "placeholder with new props is rebuilt in place");
  assert.equal(card.children[1].findOne(n => n.type === "TEXT").characters, "Hot");

  const missing = await plugin.assemble({ action: "update-nodes", key: "upd", set: [{ key: "nope", text: "x" }] });
  assert.equal(missing.success, false);
  assert.match(missing.error, /không tìm thấy: nope/);
});

// ---------------------------------------------------------------------------
// Design systems with other naming conventions / libraries in another file
// ---------------------------------------------------------------------------
function otherDesignSystem() {
  const mock = createFigmaMock();
  const page = mock.addPage("Components");
  const twoTexts = (a, b) => [{ name: a.split("#")[0], characters: "A", propRef: a }, { name: b.split("#")[0], characters: "B", propRef: b }];
  mock.addComponent(page, {
    name: "Button",
    definitions: { "Button label#1:0": { type: "TEXT", defaultValue: "Button" }, "Badge#1:1": { type: "TEXT", defaultValue: "1" } },
    texts: twoTexts("Button label#1:0", "Badge#1:1")
  });
  mock.addComponent(page, {
    name: "List Item",
    definitions: { "Primary text#2:0": { type: "TEXT", defaultValue: "A" }, "Secondary text#2:1": { type: "TEXT", defaultValue: "B" } },
    texts: twoTexts("Primary text#2:0", "Secondary text#2:1")
  });
  mock.addComponent(page, {
    name: "Card",
    definitions: { "Title#3:0": { type: "TEXT", defaultValue: "T" }, "Body#3:1": { type: "TEXT", defaultValue: "B" } },
    texts: twoTexts("Title#3:0", "Body#3:1")
  });
  return { mock, plugin: loadPlugin(mock) };
}

test("label goes to the only label-like TEXT prop; ambiguous labels are reported, never dropped silently", async () => {
  const { mock, plugin } = otherDesignSystem();
  const result = await plugin.assemble(screenTree([
    { componentName: "Button", properties: { Label: "Lưu" } },
    { componentName: "List Item", properties: { Label: "Đơn 1001" } },
    { componentName: "Card", properties: { Title: "Doanh thu" } }
  ]));
  assert.equal(result.success, true, result.error);
  const [button, item, card] = byId(mock, result.screenId).children;
  assert.equal(button.componentProperties["Button label#1:0"].value, "Lưu");
  assert.equal(button.componentProperties["Badge#1:1"].value, "1");
  assert.equal(item.componentProperties["Primary text#2:0"].value, "A", "two candidates: nothing guessed");
  assert.equal(card.componentProperties["Title#3:0"].value, "Doanh thu");
  assert.deepEqual(result.warnings, ['"List Item": không biết ghi "Đơn 1001" vào đâu (không có property Text/Label) — dùng tên property: Primary text, Secondary text']);
});

test("library components found by key produce no nodeId noise; total misses explain every step", async () => {
  const mock = createFigmaMock();
  const library = mock.addPage("Library file");
  const card = mock.addComponent(library, { name: "Card", key: "lib-card" });
  mock.libraryComponents.set("lib-card", card);
  library._children.splice(0); // the component lives in another file
  const plugin = loadPlugin(mock);

  const found = await plugin.assemble(screenTree([{ componentName: "Card", nodeId: "999:1", componentKey: "lib-card" }]));
  assert.equal(found.successCount, 1);
  assert.deepEqual(found.warnings, []);

  const missing = await plugin.assemble(screenTree([{ componentName: "Chip", nodeId: "999:2", componentKey: "unpublished" }]));
  assert.equal(missing.fallbackCount, 1);
  assert.deepEqual(missing.warnings, [
    'Không tìm thấy master component "Chip" (nodeId 999:2 không có trong file này; key không import được (thư viện đã publish và bật trong file này chưa?); không có component tên này trong file) → dựng placeholder.'
  ]);
});

// A board of local components (as built for a project) and a screen that uses them
function componentBoard(overrides = {}) {
  return screenTree([
    {
      type: "CONTAINER", key: "news-card", name: "QLBT/Thẻ bản tin", component: true, padding: 12, gap: 4, bg: "#FFFFFF",
      children: [
        { type: "TEXT", name: "Title", text: "Tiêu đề bài" },
        { type: "ROW", key: "warning", name: "Warning", toggle: overrides.warningToggle ?? "Cảnh báo", children: [{ type: "TEXT", name: "Warning text", text: "Dưới ngưỡng 80%" }] },
        { type: "TEXT", key: "collecting", name: "Collecting", text: "Đang thu thập số liệu…", toggle: { name: "Đang thu thập", default: false } }
      ]
    },
    { type: "CONTAINER", key: "chip", name: "QLBT/Chip", component: overrides.chipComponent, children: [{ type: "TEXT", name: "Label", text: "Chip" }] }
  ].filter(node => !(overrides.dropCard && node.key === "news-card")), { name: "QLBT · Components", key: "parts" });
}

const cardInstance = { componentName: "QLBT/Thẻ bản tin", key: "c1", properties: { "Cảnh báo": false, "Đang thu thập": true }, texts: { Title: "Bài A" } };

test("component: true builds a main component; toggles become boolean properties instances switch", async () => {
  const { mock, plugin } = designSystem();
  const board = await plugin.assemble(componentBoard());
  assert.equal(board.success, true, board.error);
  const [card, chip] = byId(mock, board.screenId).children;
  assert.equal(card.type, "COMPONENT");
  assert.equal(card.name, "QLBT/Thẻ bản tin");
  assert.equal(chip.type, "FRAME", "no component flag → plain frame");

  const defs = card.componentPropertyDefinitions;
  const keyOf = name => Object.keys(defs).find(k => k.startsWith(`${name}#`));
  assert.deepEqual(defs[keyOf("Cảnh báo")], { type: "BOOLEAN", defaultValue: true });
  assert.deepEqual(defs[keyOf("Đang thu thập")], { type: "BOOLEAN", defaultValue: false });
  const [, warning, collecting] = card.children;
  assert.equal(warning.componentPropertyReferences.visible, keyOf("Cảnh báo"));
  assert.equal(collecting.visible, false, "default false hides the layer in the main component");

  const screen = await plugin.assemble(screenTree([cardInstance], { key: "list" }));
  assert.equal(screen.success, true, screen.error);
  assert.deepEqual(screen.warnings, []);
  const instance = byId(mock, screen.screenId).children[0];
  assert.equal(instance.type, "INSTANCE");
  const layer = name => instance.findOne(n => n.name === name);
  assert.equal(layer("Warning").visible, false);
  assert.equal(layer("Collecting").visible, true);
  assert.equal(layer("Title").characters, "Bài A");

  // Pushing the board again updates the component in place: same node, instances untouched
  const again = await plugin.assemble(componentBoard());
  assert.equal(again.success, true, again.error);
  assert.equal(byId(mock, again.screenId).children[0], card);
  assert.equal(again.changes.created, 0);
  assert.equal(again.changes.removed, 0);
  assert.equal(await instance.getMainComponentAsync(), card);

  // Renaming a toggle replaces the property the engine created
  await plugin.assemble(componentBoard({ warningToggle: "Cảnh báo độ phủ" }));
  const names = Object.keys(card.componentPropertyDefinitions).map(k => k.split("#")[0]).sort();
  assert.deepEqual(names, ["Cảnh báo độ phủ", "Đang thu thập"]);
});

test("a managed frame turns into a component in place; a used component is never deleted", async () => {
  const { mock, plugin } = designSystem();
  const first = await plugin.assemble(componentBoard());
  const chip = byId(mock, first.screenId).children[1];
  const labelId = chip.children[0].id;

  const converted = await plugin.assemble(componentBoard({ chipComponent: true }));
  assert.equal(converted.success, true, converted.error);
  const component = byId(mock, converted.screenId).children[1];
  assert.equal(component.type, "COMPONENT");
  assert.equal(component.children[0].id, labelId, "children are kept");
  assert.equal(converted.changes.removed, 0);

  await plugin.assemble(screenTree([cardInstance], { key: "list" }));
  const dropped = await plugin.assemble(componentBoard({ chipComponent: true, dropCard: true }));
  assert.equal(dropped.success, true, dropped.error);
  const card = byId(mock, dropped.screenId).children.find(n => n.name === "QLBT/Thẻ bản tin");
  assert.ok(card && !card.removed, "the card still has an instance on another screen");
  assert.equal(card.getPluginData("a2f:key"), "", "handed over to the designer");
  assert.ok(dropped.warnings.some(w => w.includes("đang có instance")));

  const deleted = await plugin.assemble({ action: "delete-screen", key: "parts" });
  assert.equal(deleted.success, false);
  assert.match(deleted.error, /đang có instance/);
});

test("component boards round-trip through read-screen; toggles outside components are reported", async () => {
  const { plugin } = designSystem();
  await plugin.assemble(componentBoard());
  const read = await plugin.assemble({ action: "read-screen", key: "parts" });
  const card = read.layout.layout.children[0];
  assert.equal(card.component, true);
  assert.equal(card.children[1].toggle, "Cảnh báo");
  assert.deepEqual(card.children[2].toggle, { name: "Đang thu thập", default: false });

  const again = await plugin.assemble(read.layout);
  assert.equal(again.success, true, again.error);
  assert.equal(again.changes.created, 0);
  assert.equal(again.changes.removed, 0);

  const stray = await plugin.assemble(screenTree([{ type: "TEXT", text: "x", toggle: "Hiện" }], { key: "stray" }));
  assert.ok(stray.warnings.some(w => w.includes('"toggle" chỉ dùng')));
});

test("#RRGGBBAA colors become paint opacity, are never bound to a Variable, and read back the same", async () => {
  const { mock, plugin } = designSystem();
  mock.addVariable({ name: "background/bg-solid", color: "#0F172A" });
  const result = await plugin.assemble(screenTree([{ type: "CONTAINER", key: "dim", bg: "#0F172A66", children: [{ type: "TEXT", text: "Sheet" }] }], { key: "overlay" }));
  assert.equal(result.success, true, result.error);
  const dim = byId(mock, result.screenId).children[0];
  assert.equal(dim.fills[0].opacity, 0.4);
  assert.equal(dim.fills[0].boundVariables, undefined, "binding would reset the opacity in Figma");
  assert.deepEqual({ ...dim.fills[0].color }, hex("#0F172A"));
  const read = await plugin.assemble({ action: "read-screen", key: "overlay" });
  assert.equal(read.layout.layout.children[0].bg, "#0F172A66");
});

test('screen height "HUG" grows with the content and reads back as "HUG"', async () => {
  const { mock, plugin } = designSystem();
  const result = await plugin.assemble(screenTree([{ componentName: "Avatar" }], { key: "tall", width: 393, height: "HUG" }));
  assert.equal(result.success, true, result.error);
  const root = byId(mock, result.screenId);
  assert.equal(root.layoutSizingVertical, "HUG");
  assert.equal(root.layoutSizingHorizontal, "FIXED");
  const read = await plugin.assemble({ action: "read-screen", key: "tall" });
  assert.equal(read.layout.screen.height, "HUG");
});

test("tint recolors an icon instance and goes back to the component's paints when dropped; name round-trips", async () => {
  const { mock, plugin } = designSystem();
  const layout = tint => screenTree([{ componentName: "add", key: "i1", name: "Add icon", ...(tint ? { tint } : {}) }], { key: "icons" });
  const first = await plugin.assemble(layout("#F59E0B"));
  assert.equal(first.success, true, first.error);
  const icon = byId(mock, first.screenId).children[0];
  const vector = icon.findOne(n => n.type === "VECTOR");
  assert.deepEqual({ ...vector.fills[0].color }, hex("#F59E0B"));
  assert.equal(icon.name, "Add icon");

  const read = await plugin.assemble({ action: "read-screen", key: "icons" });
  assert.equal(read.layout.layout.children[0].tint, "#F59E0B");
  assert.equal(read.layout.layout.children[0].name, "Add icon");

  await plugin.assemble(layout(null));
  assert.deepEqual({ ...vector.fills[0].color }, hex("#000000"));
});

test("bottom-sheet corners and an absolute overlay over an auto-layout screen round-trip", async () => {
  const { mock, plugin } = designSystem();
  const layout = screenTree([
    { type: "TEXT", key: "content", text: "Nội dung phía sau" },
    {
      type: "CONTAINER", key: "dim", position: "ABSOLUTE", x: 0, y: 0, bg: "#11182766", justifyContent: "END",
      sizing: { horizontal: "FIXED", width: 393, vertical: "FIXED", height: 852 },
      children: [{ type: "CONTAINER", key: "sheet", bg: "#FFFFFF", cornerRadius: [16, 16, 0, 0], children: [{ type: "TEXT", text: "Bộ lọc" }] }]
    }
  ], { key: "sheet-demo", width: 393, height: 852 });
  const result = await plugin.assemble(layout);
  assert.equal(result.success, true, result.error);
  const [, dim] = byId(mock, result.screenId).children;
  assert.equal(dim.layoutPositioning, "ABSOLUTE");
  const sheet = dim.children[0];
  assert.deepEqual([sheet.topLeftRadius, sheet.topRightRadius, sheet.bottomRightRadius, sheet.bottomLeftRadius], [16, 16, 0, 0]);
  assert.equal(sheet.clipsContent, true);

  const read = await plugin.assemble({ action: "read-screen", key: "sheet-demo" });
  const readDim = read.layout.layout.children[1];
  assert.equal(readDim.position, "ABSOLUTE");
  assert.deepEqual(readDim.children[0].cornerRadius, [16, 16, 0, 0]);
  const again = await plugin.assemble(read.layout);
  assert.equal(again.changes.created, 0);
  assert.equal(dim.layoutPositioning, "ABSOLUTE");
});

function withTextStyles() {
  const ds = designSystem();
  ds.captionMedium = ds.mock.addTextStyle({ name: "Caption large/Medium", style: "Medium", size: 14, lineHeight: 20 });
  ds.bodySemibold = ds.mock.addTextStyle({ name: "Body small/Semibold", style: "Semi Bold", size: 16, lineHeight: 24 });
  ds.libraryStyle = ds.mock.addTextStyle({ name: "Brand/Display", style: "Bold", size: 40, lineHeight: 48, remote: true });
  return ds;
}

test("textStyle applies a Text Style by name (or by key from a library), reads back, and detaches when dropped", async () => {
  const { mock, plugin, bodySemibold, libraryStyle } = withTextStyles();
  const layout = style => screenTree([
    { type: "TEXT", key: "title", text: "Quản lý bản tin", ...(style ? { textStyle: style } : { fontSize: 17, fontWeight: "Semi Bold" }) },
    { type: "TEXT", key: "brand", text: "BOLT", textStyle: "Brand/Display", textStyleKey: libraryStyle.key }
  ], { key: "styled" });

  const first = await plugin.assemble(layout("body small/semibold"));
  assert.equal(first.success, true, first.error);
  assert.deepEqual(first.warnings, []);
  const [title, brand] = byId(mock, first.screenId).children;
  assert.equal(title.textStyleId, bodySemibold.id);
  assert.equal(title.fontSize, 16);
  assert.deepEqual({ ...title.lineHeight }, { unit: "PIXELS", value: 24 });
  assert.equal(brand.textStyleId, libraryStyle.id, "library style imported by key");

  const read = await plugin.assemble({ action: "read-screen", key: "styled" });
  const readTitle = read.layout.layout.children[0];
  assert.equal(readTitle.textStyle, "Body small/Semibold");
  assert.equal(readTitle.fontSize, undefined);
  const again = await plugin.assemble(read.layout);
  assert.equal(again.changes.created, 0);
  assert.equal(title.textStyleId, bodySemibold.id);

  await plugin.assemble(layout(null));
  assert.equal(title.textStyleId, "", "no style in the spec → raw font again");
  assert.equal(title.fontSize, 17);

  const unknown = await plugin.assemble(layout("Không có/Style"));
  assert.ok(unknown.warnings.some(w => w.includes('không có text style "Không có/Style"')));
  assert.equal(title.textStyleId, "");
});

test("raw texts with an exact font/weight/size match are linked to the style; the rest is reported", async () => {
  const { mock, plugin, captionMedium } = withTextStyles();
  const layout = extra => screenTree([
    { type: "TEXT", key: "label", text: "Toàn tập đoàn", fontSize: 14, fontWeight: "Medium" },
    { type: "TEXT", key: "meta", text: "2 giờ trước", fontSize: 13 },
    { type: "TEXT", key: "meta2", text: "3 giờ trước", fontSize: 13 },
    { type: "TEXT", key: "title", text: "Tiêu đề", fontSize: 17, fontWeight: "Semi Bold" },
    { componentName: "Branded Label", key: "kit" }
  ], { key: "auto", ...extra });

  const result = await plugin.assemble(layout());
  assert.equal(result.success, true, result.error);
  assert.equal(result.linkedTextStyles, 1);
  const [label, meta] = byId(mock, result.screenId).children;
  assert.equal(label.textStyleId, captionMedium.id);
  assert.equal(meta.textStyleId, "");
  assert.deepEqual(result.warnings, ['3 text chưa khớp text style nào (cỡ/độ đậm): 13 Regular ×2, 17 Semi Bold ×1 — dùng "textStyle" hoặc đổi cỡ cho khớp thang của DS']);
  const kitText = byId(mock, result.screenId).children[4].findOne(n => n.type === "TEXT");
  assert.equal(kitText.textStyleId, "", "texts inside instances belong to their component");

  const off = await plugin.assemble(layout({ key: "auto-off", linkTextStyles: false }));
  assert.equal(off.linkedTextStyles, 0);
  assert.equal(byId(mock, off.screenId).children[0].textStyleId, "");
});

test("scan saves the file's text styles in the registry", async () => {
  const { mock, plugin } = withTextStyles();
  await plugin.send({ type: "scan-ui-kit", options: { scope: "all" } });
  const scanned = mock.lastMessage("ui-kit-scanned");
  assert.deepEqual(Object.keys(scanned.registry.textStyles), ["Caption large/Medium", "Body small/Semibold"]);
  assert.deepEqual(
    { ...scanned.registry.textStyles["Caption large/Medium"], id: undefined, key: undefined },
    { name: "Caption large/Medium", id: undefined, key: undefined, fontFamily: "Inter", fontStyle: "Medium", fontSize: 14, lineHeight: 20 }
  );
});

test('screen.type "SECTION": a board of components lives in a Section; a frame board converts without losing its instances', async () => {
  const { mock, plugin } = designSystem();
  // The board first exists as an auto-layout frame, and a screen uses one of its components
  const frameBoard = componentBoard();
  const first = await plugin.assemble(frameBoard);
  const card = byId(mock, first.screenId).children[0];
  await plugin.assemble(screenTree([cardInstance], { key: "list" }));

  const sectionBoard = { ...componentBoard(), screen: { ...componentBoard().screen, type: "SECTION" } };
  sectionBoard.layout.padding = 24;
  sectionBoard.layout.children.forEach(child => { child.sizing = { horizontal: "FIXED", width: 393 }; });
  const converted = await plugin.assemble(sectionBoard);
  assert.equal(converted.success, true, converted.error);
  const section = byId(mock, converted.screenId);
  assert.equal(section.type, "SECTION");
  assert.equal(section.children[0], card, "same main component node");
  assert.equal(card.type, "COMPONENT");
  assert.equal(converted.changes.created || 0, 0);
  assert.ok(converted.warnings.some(w => w.includes("frame sang section")));
  assert.ok(byId(mock, first.screenId).removed, "the old frame is gone");
  const instance = byId(mock, (await plugin.assemble({ action: "list-screens" })).screens.find(s => s.key === "list").id).children[0];
  assert.equal(await instance.getMainComponentAsync(), card);

  // A new component is stacked under the others; the section grows around it
  sectionBoard.layout.children.push({ type: "CONTAINER", key: "extra", name: "QLBT/Extra", component: true, bg: "#FFFFFF", sizing: { horizontal: "FIXED", width: 393 }, children: [{ type: "TEXT", text: "Mới" }] });
  const grown = await plugin.assemble(sectionBoard);
  const extra = section.children.find(n => n.name === "QLBT/Extra");
  const chip = section.children.find(n => n.name === "QLBT/Chip");
  assert.equal(extra.x, 24);
  assert.equal(extra.y, chip.y + chip.height + 24);
  assert.ok(section.height >= extra.y + extra.height + 24);
  assert.equal(grown.changes.created, 2);

  // Pull gives the section back; listing finds it
  const read = await plugin.assemble({ action: "read-screen", key: "parts" });
  assert.equal(read.layout.screen.type, "SECTION");
  assert.equal(read.layout.layout.children[0].component, true);
  const listed = await plugin.assemble({ action: "list-screens" });
  assert.ok(listed.screens.some(s => s.key === "parts"));

  // Found by key even when it is not a top-level layer of the current page (e.g. inside another section)
  const holder = mock.addSection(mock.currentPage, "Holder");
  holder._attach(section);
  const again = await plugin.assemble({ action: "read-screen", key: "parts" });
  assert.equal(again.success, true, again.error);
});

test("a section re-stacks children that sit on top of each other; spread-out ones keep their place", async () => {
  const { mock, plugin } = designSystem();
  const board = { ...componentBoard(), screen: { ...componentBoard().screen, type: "SECTION" } };
  board.layout.padding = 24;
  board.layout.children.forEach(child => { child.sizing = { horizontal: "FIXED", width: 393 }; });
  const first = await plugin.assemble(board);
  const [card, chip] = byId(mock, first.screenId).children;
  assert.equal(chip.y, card.y + card.height + 24);

  chip.x = 600; chip.y = 40; // the designer moves one aside
  card.x = 600; card.y = 40; // …and drops another right on top of it
  await plugin.assemble(board);
  assert.deepEqual([chip.x, chip.y], [24, card.y + card.height + 24], "the overlapping one is stacked again");
  assert.deepEqual([card.x, card.y], [600, 40], "the first one stays where the designer put it");

  // "restack": everything back in spec order, the section fits its content
  const section = byId(mock, first.screenId);
  await plugin.assemble({ ...board, screen: { ...board.screen, restack: true } });
  assert.deepEqual([card.x, card.y, chip.x, chip.y], [24, 24, 24, 24 + card.height + 24]);
  assert.equal(section.height, chip.y + chip.height + 24);
});

test("scan lists text layers of every variant, not only the default one", async () => {
  const mock = createFigmaMock();
  const page = mock.addPage("Avatars");
  mock.addComponentSet(page, {
    name: "Avatar",
    definitions: { Variant: { type: "VARIANT", defaultValue: "Image", variantOptions: ["Image", "Initial"] } },
    variants: [
      { variantProperties: { Variant: "Image" } },
      { variantProperties: { Variant: "Initial" }, texts: [{ name: "SM", characters: "SM" }] }
    ]
  });
  const plugin = loadPlugin(mock);
  await plugin.send({ type: "scan-ui-kit", options: { scope: "all" } });
  assert.deepEqual(mock.lastMessage("ui-kit-scanned").registry.components.Avatar.texts, { SM: "SM" });
});

test("read-tokens: Variables with modes and aliases, Text Styles, fonts and a per-page survey", async () => {
  const { mock, plugin } = designSystem();
  const brand = mock.addVariable({ name: "brand/500", color: "#0072DE" });
  const text = mock.addVariable({ name: "text/primary", aliasOf: brand });
  mock.collections.push({ id: "VariableCollectionId:1", name: "Colors", modes: [{ modeId: "1:0", name: "Light" }], defaultModeId: "1:0", variableIds: [brand.id, text.id] });
  for (const v of [brand, text]) v.variableCollectionId = "VariableCollectionId:1";
  mock.addTextStyle({ name: "Title", family: "Urbanist", style: "Bold", size: 16, lineHeight: 20 });

  const swatches = mock.addPage("Design Style");
  const card = mock.addFrame(swatches, { name: "Card", width: 100, height: 40 });
  card.fills = [{ type: "SOLID", color: hex("#0072DE"), boundVariables: { color: { type: "VARIABLE_ALIAS", id: brand.id } } }];
  card.cornerRadius = 12;
  mock.addFrame(swatches, { name: "Card 2", width: 100, height: 40 }).fills = [{ type: "SOLID", color: hex("#0072DE") }];
  mock.addPage("Screens");

  const result = await plugin.assemble({ action: "read-tokens", pages: ["Design Style"] });
  assert.equal(result.success, true, result.error);
  const { tokens } = result;

  assert.deepEqual(tokens.collections, [{ name: "Colors", modes: ["Light"], defaultMode: "Light", variables: 2 }]);
  const alias = tokens.variables.find(v => v.name === "text/primary");
  assert.equal(alias.values.Light, "#0072DE", "alias resolved to the final color");
  assert.equal(alias.aliases.Light, "brand/500");

  assert.deepEqual(tokens.textStyles.map(s => [s.name, s.fontFamily, s.fontStyle, s.fontSize, s.lineHeight]), [["Title", "Urbanist", "Bold", 16, "20px"]]);

  const design = tokens.pages.find(p => p.name === "Design Style");
  const screens = tokens.pages.find(p => p.name === "Screens");
  assert.equal(screens.surveyed, false, "pages outside --pages are only listed");
  assert.equal(design.surveyed, true);
  const blue = design.colors.find(c => c.hex === "#0072DE");
  assert.equal(blue.count, 2);
  assert.deepEqual(blue.variable, ["brand/500"], "only the bound fill names its Variable");
  assert.deepEqual(design.radii, { 12: 1 });
});

test("read-tokens validates its options", async () => {
  const { validateLayout } = await import("../validator.js");
  assert.equal(validateLayout({ action: "read-tokens", pages: ["A", "B"], survey: false }).valid, true);
  assert.equal(validateLayout({ action: "read-tokens", pages: "A" }).valid, false);
  assert.equal(validateLayout({ action: "read-tokens", survey: "no" }).valid, false);
});

test("raw colors link to Paint Styles of a library, imported by key from payload.paintStyles", async () => {
  const { mock, plugin } = designSystem();
  const blue = mock.addPaintStyle({ name: "Blue", color: "#0062FF", remote: true });
  const layout = screenTree([{ type: "CONTAINER", name: "Blue box", bg: "#0062FF", children: [] }, { type: "CONTAINER", name: "Odd box", bg: "#123456", children: [] }]);

  const plain = await plugin.assemble(JSON.parse(JSON.stringify(layout)));
  assert.equal(plain.success, true, plain.error);
  const plainRoot = mock.nodes.get(plain.screenId);
  assert.equal(plainRoot.children.find(n => n.name === "Blue box").fillStyleId, "", "no paintStyles in the payload → stays raw");

  const linked = await plugin.assemble({ ...layout, screen: { ...layout.screen, name: "Linked" }, paintStyles: [{ name: "Blue", key: blue.key, hex: "#0062FF" }] });
  assert.equal(linked.success, true, linked.error);
  const root = mock.nodes.get(linked.screenId);
  assert.equal(root.children.find(n => n.name === "Blue box").fillStyleId, blue.id);
  assert.equal(root.children.find(n => n.name === "Odd box").fillStyleId, "", "no style within tolerance → stays raw");
});

test("scan records Paint Styles (name, key, hex) and a merged scan keeps them", async () => {
  const { mergeRegistry } = await import("../registry-tools.js");
  const base = { metadata: { fileName: "DS" }, components: {}, paintStyles: { Blue: { name: "Blue", key: "k1", hex: "#0062FF" } } };
  const scanned = { metadata: { fileName: "App", scope: "page", pageNames: ["P"] }, components: { "QLBT/Header": { id: "1:2" } } };
  const { registry } = mergeRegistry(base, scanned);
  assert.deepEqual(registry.paintStyles, base.paintStyles);
  assert.equal(registry.components["QLBT/Header"].fileName, "App");
});

test("set-text-styles creates local styles, updates same-named ones in place, and reports fonts the file lacks", async () => {
  const mock = createFigmaMock({ fonts: ["Inter::Regular", "Be Vietnam Pro::Regular", "Be Vietnam Pro::SemiBold"] });
  mock.addPage("Page 1");
  const plugin = loadPlugin(mock);
  const styles = [
    { name: "BVP/Paragraph", family: "Be Vietnam Pro", style: "Regular", size: 14, lineHeight: 22 },
    { name: "BVP/Title", family: "Be Vietnam Pro", style: "Semi Bold", size: 16, lineHeight: 24 }, // "Semi Bold" = the installed "SemiBold"
    { name: "BVP/Display", family: "Be Vietnam Pro", style: "Black", size: 80, lineHeight: 96 }
  ];
  const first = await plugin.assemble({ action: "set-text-styles", styles });
  assert.equal(first.success, true, first.error);
  assert.equal(first.styles.created.join(","), "BVP/Paragraph,BVP/Title");
  assert.equal(first.styles.failed.length, 1);
  assert.match(first.styles.failed[0], /Black/);
  const title = mock.textStyles.find(s => s.name === "BVP/Title");
  assert.equal(title.fontName.family, "Be Vietnam Pro");
  assert.equal(title.fontName.style, "SemiBold");
  assert.equal(title.lineHeight.value, 24);

  const second = await plugin.assemble({ action: "set-text-styles", styles: [{ ...styles[0], size: 15 }] });
  assert.equal(second.styles.updated.join(","), "BVP/Paragraph");
  assert.equal(mock.textStyles.filter(s => s.name === "BVP/Paragraph").length, 1, "same name: updated, not duplicated");
  assert.equal(mock.textStyles.find(s => s.name === "BVP/Paragraph").fontSize, 15);
});

test("container shadow becomes one drop shadow and goes away when the layout drops it", async () => {
  const { mock, plugin } = designSystem();
  const layout = screenTree([{ type: "CONTAINER", key: "toast", name: "Toast", bg: "#FFFFFF", shadow: { x: 0, y: 4, blur: 12, spread: 1, color: "#00000040" }, children: [{ componentName: "Avatar" }] }], { key: "shadow-demo" });
  const first = await plugin.assemble(layout);
  assert.equal(first.success, true, first.error);
  const toast = byId(mock, first.screenId).children[0];
  assert.equal(toast.effects.length, 1);
  const [effect] = toast.effects;
  assert.deepEqual([effect.type, effect.offset.x, effect.offset.y, effect.radius, effect.spread, effect.visible], ["DROP_SHADOW", 0, 4, 12, 1, true]);
  assert.ok(Math.abs(effect.color.a - 0x40 / 255) < 1e-9, "the alpha of #RRGGBBAA is kept");

  delete layout.layout.children[0].shadow;
  await plugin.assemble(layout);
  assert.equal(toast.effects.length, 0);
});

test("set-positions moves screens by key and counts the ones it cannot find", async () => {
  const { mock, plugin } = designSystem();
  const a = await plugin.assemble(screenTree([{ componentName: "Avatar" }], { key: "a" }));
  const result = await plugin.assemble({ action: "set-positions", positions: [{ key: "a", x: 500, y: 600 }, { key: "nope", x: 1, y: 2 }] });
  assert.equal(result.success, true, result.error);
  assert.deepEqual([result.moved, result.missing], [1, 1]);
  assert.deepEqual([byId(mock, a.screenId).x, byId(mock, a.screenId).y], [500, 600]);
  assert.ok(result.warnings.some(w => w.includes("nope")));
});

test("remove-node deletes a loose top-level node and forgets its screen key; nested or unknown nodes are refused", async () => {
  const { mock, plugin } = designSystem();
  const keep = await plugin.assemble(screenTree([{ componentName: "Avatar" }], { key: "keep" }));
  const loose = await plugin.assemble(screenTree([{ componentName: "Avatar" }], { key: "loose" }));

  const nested = await plugin.assemble({ action: "remove-node", targetNodeId: byId(mock, keep.screenId).children[0].id });
  assert.equal(nested.success, false);
  assert.match(nested.error, /không nằm trực tiếp trên trang/);
  assert.equal((await plugin.assemble({ action: "remove-node", targetNodeId: "999:1" })).success, false);

  const removed = await plugin.assemble({ action: "remove-node", targetNodeId: loose.screenId });
  assert.equal(removed.success, true, removed.error);
  assert.deepEqual(removed.removed, { id: loose.screenId, name: "Test Screen", type: "FRAME" });
  assert.equal(byId(mock, loose.screenId).removed, true);
  assert.equal(byId(mock, keep.screenId).removed, false);
  assert.deepEqual((await plugin.assemble({ action: "list-screens" })).screens.map(s => s.key), ["keep"]);
});

test("inspect-node --detail reports how a node looks: fill with its Style, radius, layout, shadow and text font", async () => {
  const { mock, plugin } = designSystem();
  const surface = mock.addPaintStyle({ name: "Surface", color: "#FFFFFF" });
  const pushed = await plugin.assemble(screenTree([{
    type: "CONTAINER", name: "Card", bg: "#FFFFFF", cornerRadius: 12, shadow: { x: 0, y: 2, blur: 8, color: "#0000001A" },
    children: [{ type: "TEXT", text: "Hi", fontSize: 14, color: "#111111" }]
  }], { key: "look" }));
  assert.equal(pushed.success, true, pushed.error);

  const plain = await plugin.assemble({ action: "inspect-node", targetNodeId: pushed.screenId, depth: 3 });
  assert.equal(plain.node.children[0].effects, undefined, "without --detail the answer stays small");

  const detail = await plugin.assemble({ action: "inspect-node", targetNodeId: pushed.screenId, depth: 3, detail: true });
  assert.equal(detail.success, true, detail.error);
  const [card] = detail.node.children;
  assert.deepEqual(card.fill, { paints: [{ hex: "#FFFFFF" }], style: surface.name }, "the Paint Style the raw color was linked to");
  assert.equal(card.radius, 12);
  assert.deepEqual(card.effects, ["DROP_SHADOW 0,2 blur 8 spread 0 #0000001A"]);
  assert.equal(card.layout.mode, "VERTICAL");
  assert.deepEqual([card.children[0].text, card.children[0].font, card.children[0].color], ["Hi", "Inter Regular 14/auto", { hex: "#111111" }]);
});

test("set-text-styles: a name listed twice in one request is created once, then updated", async () => {
  const mock = createFigmaMock({ fonts: ["Inter::Regular"] });
  mock.addPage("Page 1");
  const plugin = loadPlugin(mock);
  const style = { name: "T/One", family: "Inter", style: "Regular", size: 14, lineHeight: 20 };
  const result = await plugin.assemble({ action: "set-text-styles", styles: [style, { ...style, size: 16 }] });
  assert.equal(result.success, true, result.error);
  assert.equal(result.styles.created.join(","), "T/One");
  assert.equal(result.styles.updated.join(","), "T/One");
  const styles = mock.textStyles.filter(s => s.name === "T/One");
  assert.equal(styles.length, 1, "no duplicate style");
  assert.equal(styles[0].fontSize, 16, "the last entry wins");
});

test("pull writes a container's single drop shadow back, so a pulled layout pushes without losing it", async () => {
  const { mock, plugin } = designSystem();
  const layout = screenTree([
    { type: "CONTAINER", key: "toast", name: "Toast", bg: "#FFFFFF", shadow: { x: 0, y: 4, blur: 12, spread: 1, color: "#00000040" }, children: [{ componentName: "Avatar" }] },
    { type: "CONTAINER", key: "flat", name: "Flat", bg: "#FFFFFF", children: [{ componentName: "Avatar" }] }
  ], { key: "pull-shadow" });
  const pushed = await plugin.assemble(layout);
  assert.equal(pushed.success, true, pushed.error);

  const read = await plugin.assemble({ action: "read-screen", key: "pull-shadow" });
  const [toast, flat] = read.layout.layout.children;
  assert.deepEqual(JSON.parse(JSON.stringify(toast.shadow)), { x: 0, y: 4, blur: 12, spread: 1, color: "#00000040" });
  assert.equal(flat.shadow, undefined);

  const again = await plugin.assemble({ ...read.layout, screen: { ...read.layout.screen, key: "pull-shadow" } });
  assert.equal(again.success, true, again.error);
  assert.equal(byId(mock, pushed.screenId).children[0].effects.length, 1, "the shadow survives pull → push");
});
