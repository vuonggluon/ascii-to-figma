// ============================================================================
// ASCII-TO-FIGMA CORE: CODE GENERATOR (generator.js)
// Generates Declarative JSON Layouts and Figma Remote MCP executable scripts
// ============================================================================

export function compileToOrcaJson(parseResult, matchedInstances, screenOptions = {}) {
  return {
    version: "1.0",
    engine: "ascii-figma-assembler",
    screen: {
      name: screenOptions.name || "Assembled Screen",
      width: parseResult.screen.width || 1440,
      height: parseResult.screen.height || 900,
      bg: screenOptions.bg || "#F8FAFC",
      layoutMode: "NONE" // ZERO AUTOLAYOUT COLLAPSE GUARANTEE
    },
    instances: matchedInstances
  };
}

export function compileToMcpScript(orcaJson) {
  const payloadStr = JSON.stringify(orcaJson, null, 2);

  return `// ============================================================================
// ASCII TO FIGMA REMOTE MCP SCRIPT
// Mode: Absolute Positioning with Indexed UI Kit Instances
// ============================================================================
(async () => {
  const payload = ${payloadStr};

  await figma.loadFontAsync({ family: "Inter", style: "Regular" });
  await figma.loadFontAsync({ family: "Inter", style: "Bold" });

  function hexToRgb(hex) {
    let clean = hex.replace("#", "");
    if (clean.length === 3) clean = clean.split("").map(c => c + c).join("");
    const num = parseInt(clean, 16);
    return { r: ((num >> 16) & 255) / 255, g: ((num >> 8) & 255) / 255, b: (num & 255) / 255 };
  }

  const root = figma.createFrame();
  root.name = payload.screen.name || "Assembled Screen";
  root.resize(payload.screen.width || 1440, payload.screen.height || 900);
  root.layoutMode = "NONE"; // Absolute Positioning for Screen Container
  root.fills = [{ type: "SOLID", color: hexToRgb(payload.screen.bg || "#F8FAFC") }];

  for (const item of (payload.instances || [])) {
    let master = null;

    if (item.componentKey) {
      try { master = await figma.importComponentByKeyAsync(item.componentKey); } catch (e) {}
    }
    if (!master && item.nodeId) {
      const f = figma.getNodeById(item.nodeId);
      if (f && (f.type === "COMPONENT" || f.type === "COMPONENT_SET")) {
        master = f.type === "COMPONENT_SET" ? (f.defaultVariant || f.children[0]) : f;
      }
    }
    if (!master && item.componentName) {
      const f = figma.currentPage.findOne(n => 
        (n.type === "COMPONENT" || n.type === "COMPONENT_SET") && 
        n.name.toLowerCase() === item.componentName.toLowerCase()
      );
      if (f) master = f.type === "COMPONENT_SET" ? (f.defaultVariant || f.children[0]) : f;
    }

    if (master && master.createInstance) {
      const inst = master.createInstance();
      inst.x = item.x || 0;
      inst.y = item.y || 0;
      if (item.properties && inst.setProperties) {
        try { inst.setProperties(item.properties); } catch (e) {}
      }
      root.appendChild(inst);
    } else {
      // Mockup Card Placeholder with safe internal autolayout
      const card = figma.createFrame();
      card.name = item.componentName || "Component";
      card.resize(item.width || 200, item.height || 60);
      card.x = item.x || 0;
      card.y = item.y || 0;
      card.cornerRadius = 8;
      card.fills = [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }];
      card.strokes = [{ type: "SOLID", color: { r: 0.85, g: 0.88, b: 0.92 } }];

      const t = figma.createText();
      t.characters = item.componentName || "Instance";
      t.fontSize = 12;
      t.x = 12; t.y = 12;
      card.appendChild(t);
      root.appendChild(card);
    }
  }

  figma.currentPage.appendChild(root);
  figma.currentPage.selection = [root];
  figma.viewport.scrollAndZoomIntoView([root]);

  return { status: "SUCCESS", screenId: root.id, totalInstances: payload.instances.length };
})();`;
}
