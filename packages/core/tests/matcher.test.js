import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { matchComponent } from "../component-matcher.js";
import { compactRegistry } from "../registry-tools.js";

const sampleRegistry = JSON.parse(fs.readFileSync(new URL("../../../examples/sample-ui-kit-registry.json", import.meta.url), "utf8"));

// Shape of a real Design System scan: thousands of icons plus a few private helpers
const entry = (name, pageName, extra = {}) => ({ name, pageName, id: "1:1", key: name, type: "COMPONENT", ...extra });
const designSystem = {
  metadata: { fileName: "DS" },
  components: Object.fromEntries([
    ...["radio_button_checked", "power_input", "manage_search", "table_bar", "search", "add", "menu"].map(n => entry(n, "Icons")),
    entry("_color card", "Color"),
    entry("_Button input leading", "Text Field"),
    entry("Destructive Button", "Buttons"),
    entry("Primary Button", "Buttons", { variants: { Size: ["Small", "Medium", "Large"] }, exposedProps: ["Size", "Label", "Icon Leading"] }),
    entry("Secondary Button", "Buttons"),
    entry("Button group", "Buttons"),
    entry("Text field", "Text Field"),
    entry("Search field", "Search Field"),
    entry("Command Search", "Command Search"),
    entry("Card header", "Cards"),
    entry("Basic Card", "Card: Basic"),
    entry("Blog Card - base", "Card: Blog"),
    entry("Navigation Bar", "Top Nav / Header (website)"),
    entry("Doc Header", "Banner "),
    entry("Pie Chart", "Charts"),
    entry("Tag", "Tag"),
    entry("My Logo", "My Logo")
  ].map(e => [e.name, e]))
};

test("exact names from the sample registry match directly", () => {
  for (const name of ["Navbar", "StatCard", "Button", "DataTable"]) {
    const result = matchComponent(name, sampleRegistry);
    assert.equal(result.componentName, name);
    assert.equal(result.strategy, "exact");
  }
  assert.equal(matchComponent("searchbar", sampleRegistry).componentName, "SearchBar");
  assert.equal(matchComponent("table", sampleRegistry).componentName, "DataTable");
});

test("generic tags never resolve to icons or private components", () => {
  const expectations = {
    Button: "Primary Button",
    Input: "Text field",
    Search: "Search field",
    Card: "Basic Card",
    Navbar: "Navigation Bar",
    Header: "Navigation Bar",
    Chart: "Pie Chart",
    Tag: "Tag"
  };
  for (const [tag, expected] of Object.entries(expectations)) {
    assert.equal(matchComponent(tag, designSystem).componentName, expected, `[${tag}]`);
  }
});

test("unknown tags stay unmatched instead of guessing", () => {
  for (const tag of ["Table", "StatCard", "Menu", "Logo"]) {
    const result = matchComponent(tag, designSystem);
    assert.equal(result.matched, false, `[${tag}] should not match ${result.componentName}`);
  }
});

test("private components can still be named explicitly", () => {
  assert.equal(matchComponent("_color card", designSystem).componentName, "_color card");
});

test("compact registry drops icons/private and strips prop ids", () => {
  const text = compactRegistry({
    metadata: { fileName: "DS" },
    components: {
      ...designSystem.components,
      "Doc Header": entry("Doc Header", "Banner", { exposedProps: ["Badge#7795:6", "Tag#7795:7"] })
    }
  });
  assert.ok(!text.includes("radio_button_checked"));
  assert.ok(!text.includes("_color card"));
  assert.ok(text.includes("- Doc Header (Page: Banner | Props: [Badge, Tag])"));
  assert.ok(text.includes("- Primary Button (Page: Buttons | Variants: [Size: Small/Medium/Large] | Props: [Label, Icon Leading])"));
  assert.match(text, /bỏ qua 8 icon\/logo, 2 private/);
});

test("mergeRegistry adds a page scan to the Design System and drops components deleted from that page", async () => {
  const { mergeRegistry } = await import("../registry-tools.js");
  const base = {
    metadata: { fileName: "DS", scope: "all", pageNames: ["Buttons", "Screens"] },
    components: {
      Button: { name: "Button", id: "1:1", pageName: "Buttons" },
      "QLBT/Old": { name: "QLBT/Old", id: "2:1", pageName: "Screens" },
      "QLBT/Card": { name: "QLBT/Card", id: "2:2", pageName: "Screens" }
    }
  };
  const scanned = {
    metadata: { fileName: "DS", scope: "page", pageNames: ["Screens"], scannedAt: "now" },
    components: { "QLBT/Card": { name: "QLBT/Card", id: "2:9", pageName: "Screens" }, "QLBT/Chip": { name: "QLBT/Chip", id: "2:3", pageName: "Screens" } }
  };
  const { registry, stats } = mergeRegistry(base, scanned);
  assert.deepEqual(Object.keys(registry.components).sort(), ["Button", "QLBT/Card", "QLBT/Chip"]);
  assert.equal(registry.components["QLBT/Card"].id, "2:9");
  assert.deepEqual(stats, { added: 1, replaced: 1, removed: 1 });
  assert.equal(registry.metadata.fileName, "DS");
  assert.equal(registry.metadata.merged.length, 1);

  const styled = mergeRegistry({ ...base, textStyles: { A: { name: "A" } } }, { ...scanned, textStyles: { B: { name: "B" } } });
  assert.deepEqual(Object.keys(styled.registry.textStyles), ["A", "B"]);

  // A selection scan never removes anything
  const selection = mergeRegistry(base, { ...scanned, metadata: { ...scanned.metadata, scope: "selection" } });
  assert.equal(selection.stats.removed, 0);
});
