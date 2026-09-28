// ============================================================================
// ASCII TO FIGMA PLUGIN CONTROLLER (code.js)
// Decoupled ASCII-to-Figma UI Kit Assembly Engine
// ============================================================================

figma.showUI(__html__, { width: 330, height: 320, themeColors: true });

// Utility: Convert Hex color to Figma RGB [0..1]
function hexToRgb(hex) {
  let clean = hex.replace("#", "");
  if (clean.length === 3) {
    clean = clean.split("").map(c => c + c).join("");
  }
  const num = parseInt(clean, 16);
  return {
    r: ((num >> 16) & 255) / 255,
    g: ((num >> 8) & 255) / 255,
    b: (num & 255) / 255
  };
}

// Color Library Cache & Smart Binding Engine (Supporting Variables & Paint Styles)
let cachedPaintStyles = null;
let cachedColorVariables = null;
let resolvedColorVariables = null;

function initColorLibraryCache() {
  try {
    cachedPaintStyles = figma.getLocalPaintStyles();
  } catch (e) {
    cachedPaintStyles = [];
  }
  try {
    if (typeof figma.variables !== "undefined" && typeof figma.variables.getLocalVariables === "function") {
      cachedColorVariables = figma.variables.getLocalVariables("COLOR");
    } else {
      cachedColorVariables = [];
    }
  } catch (e) {
    cachedColorVariables = [];
  }

  // Resolve variable alias chain to extract base RGBA for matching
  resolvedColorVariables = [];
  if (cachedColorVariables && cachedColorVariables.length > 0) {
    const varsById = {};
    for (const v of cachedColorVariables) {
      varsById[v.id] = v;
    }

    for (const v of cachedColorVariables) {
      if (!v.valuesByMode) continue;
      const modeIds = Object.keys(v.valuesByMode);
      if (modeIds.length === 0) continue;

      let val = v.valuesByMode[modeIds[0]];
      let depth = 0;
      while (val && val.type === "VARIABLE_ALIAS" && depth < 10) {
        depth++;
        const targetVar = varsById[val.id];
        if (!targetVar || !targetVar.valuesByMode) break;
        const targetModes = Object.keys(targetVar.valuesByMode);
        if (targetModes.length === 0) break;
        val = targetVar.valuesByMode[targetModes[0]];
      }

      if (val && typeof val === "object" && typeof val.r === "number") {
        const isSemantic = v.name.startsWith("background/") ||
                           v.name.startsWith("border/") ||
                           v.name.startsWith("label/") ||
                           v.name.startsWith("layer/") ||
                           v.name.startsWith("button/") ||
                           v.name.startsWith("utility/");
        resolvedColorVariables.push({
          variable: v,
          r: val.r,
          g: val.g,
          b: val.b,
          name: v.name,
          isSemantic
        });
      }
    }
  }
}

function findMatchingLibraryColor(rgb, nameHint) {
  if (!resolvedColorVariables) initColorLibraryCache();

  // 1. Search semantic variables first if nameHint is provided
  if (nameHint && resolvedColorVariables.length > 0) {
    const hintLower = nameHint.toLowerCase();
    let prefix = null;
    if (hintLower.includes("bg") || hintLower.includes("background")) prefix = "background/";
    else if (hintLower.includes("border") || hintLower.includes("stroke")) prefix = "border/";
    else if (hintLower.includes("text") || hintLower.includes("title") || hintLower.includes("label")) prefix = "label/";
    else if (hintLower.includes("primary") || hintLower.includes("btn") || hintLower.includes("button")) prefix = "button/";

    if (prefix) {
      for (const item of resolvedColorVariables) {
        if (item.name.startsWith(prefix)) {
          const diff = Math.abs(item.r - rgb.r) + Math.abs(item.g - rgb.g) + Math.abs(item.b - rgb.b);
          if (diff < 0.08) {
            return { type: "variable", variable: item.variable, name: item.name };
          }
        }
      }
    }

    // Direct name match
    for (const item of resolvedColorVariables) {
      if (item.name.toLowerCase().includes(hintLower)) {
        const diff = Math.abs(item.r - rgb.r) + Math.abs(item.g - rgb.g) + Math.abs(item.b - rgb.b);
        if (diff < 0.08) {
          return { type: "variable", variable: item.variable, name: item.name };
        }
      }
    }
  }

  // 2. Search local Paint Styles (if any)
  if (cachedPaintStyles && cachedPaintStyles.length > 0) {
    for (const style of cachedPaintStyles) {
      if (style.paints && style.paints.length === 1 && style.paints[0].type === "SOLID") {
        const pColor = style.paints[0].color;
        const diff = Math.abs(pColor.r - rgb.r) + Math.abs(pColor.g - rgb.g) + Math.abs(pColor.b - rgb.b);
        if (diff < 0.05) {
          return { type: "paintStyle", style: style, name: style.name };
        }
      }
    }
  }

  // 3. Search closest resolved Color Variable
  if (resolvedColorVariables && resolvedColorVariables.length > 0) {
    let bestVar = null;
    let minDiff = 0.30; // Matches any color to the closest Design System Variable token
    for (const item of resolvedColorVariables) {
      const diff = Math.abs(item.r - rgb.r) + Math.abs(item.g - rgb.g) + Math.abs(item.b - rgb.b);
      if (diff < minDiff) {
        minDiff = diff;
        bestVar = item;
      }
    }
    if (bestVar) {
      return { type: "variable", variable: bestVar.variable, name: bestVar.name };
    }
  }

  return null;
}

function applySmartFill(node, hexOrRgb, nameHint) {
  const rgb = typeof hexOrRgb === "string" ? hexToRgb(hexOrRgb) : hexOrRgb;
  const match = findMatchingLibraryColor(rgb, nameHint);
  if (match) {
    if (match.type === "variable") {
      try {
        const boundPaint = figma.variables.setBoundVariableForPaint({ type: "SOLID", color: rgb }, "color", match.variable);
        node.fills = [boundPaint];
        return;
      } catch (e) {
        try {
          node.setBoundVariable("fills", match.variable);
          return;
        } catch (e2) {}
      }
    } else if (match.type === "paintStyle") {
      node.fillStyleId = match.style.id;
      return;
    }
  }
  node.fills = [{ type: "SOLID", color: rgb }];
}

function applySmartStroke(node, hexOrRgb, nameHint) {
  const rgb = typeof hexOrRgb === "string" ? hexToRgb(hexOrRgb) : hexOrRgb;
  const match = findMatchingLibraryColor(rgb, nameHint);
  if (match) {
    if (match.type === "variable") {
      try {
        const boundStroke = figma.variables.setBoundVariableForPaint({ type: "SOLID", color: rgb }, "color", match.variable);
        node.strokes = [boundStroke];
        return;
      } catch (e) {
        try {
          node.setBoundVariable("strokes", match.variable);
          return;
        } catch (e2) {}
      }
    } else if (match.type === "paintStyle") {
      node.strokeStyleId = match.style.id;
      return;
    }
  }
  node.strokes = [{ type: "SOLID", color: rgb }];
}

let memoryRegistry = null;

// ----------------------------------------------------------------------------
// 1. SCANNER MODULE: Scan Components in All Pages / Current Page / Selection
// ----------------------------------------------------------------------------
async function handleScanUiKit(options) {
  const scope = options.scope || "all"; // "all" | "page" | "selection"
  let pagesToScan = [];

  if (scope === "all" || scope === "document") {
    pagesToScan = figma.root.children;
  } else {
    pagesToScan = [figma.currentPage];
  }

  const registry = {
    metadata: {
      scannedAt: new Date().toISOString(),
      fileName: figma.root.name,
      scope: scope,
      totalPagesScanned: pagesToScan.length,
      pageNames: pagesToScan.map(p => p.name)
    },
    components: {}
  };

  const foundComponents = [];

  function traverse(node, currentPgName) {
    if (node.type === "COMPONENT_SET") {
      const variants = {};
      // Extract variant axes and options
      for (const child of node.children) {
        if (child.type === "COMPONENT" && child.variantProperties) {
          for (const [propName, propVal] of Object.entries(child.variantProperties)) {
            if (!variants[propName]) variants[propName] = [];
            if (!variants[propName].includes(propVal)) {
              variants[propName].push(propVal);
            }
          }
        }
      }

      const defaultVariant = node.defaultVariant || node.children[0];
      const entry = {
        name: node.name,
        type: "COMPONENT_SET",
        id: node.id,
        key: node.key,
        pageName: currentPgName,
        defaultWidth: defaultVariant ? defaultVariant.width : node.width,
        defaultHeight: defaultVariant ? defaultVariant.height : node.height,
        hasAutoLayout: defaultVariant ? defaultVariant.layoutMode !== "NONE" : false,
        variants: variants,
        exposedProps: Object.keys(node.componentPropertyDefinitions || {})
      };

      registry.components[node.name] = entry;
      foundComponents.push(entry);
      return; // Do not traverse into component set children individually
    }

    if (node.type === "COMPONENT" && node.parent.type !== "COMPONENT_SET") {
      const entry = {
        name: node.name,
        type: "COMPONENT",
        id: node.id,
        key: node.key,
        pageName: currentPgName,
        defaultWidth: node.width,
        defaultHeight: node.height,
        hasAutoLayout: node.layoutMode !== "NONE",
        exposedProps: Object.keys(node.componentPropertyDefinitions || {})
      };

      registry.components[node.name] = entry;
      foundComponents.push(entry);
      return;
    }

    if ("children" in node) {
      for (const child of node.children) {
        traverse(child, currentPgName);
      }
    }
  }

  if (scope === "selection" && figma.currentPage.selection.length > 0) {
    for (const n of figma.currentPage.selection) {
      traverse(n, figma.currentPage.name);
    }
  } else {
    for (const page of pagesToScan) {
      if (typeof page.loadAsync === "function") {
        await page.loadAsync();
      }
      traverse(page, page.name);
    }
  }

  // Cache registry into memory for instant component lookup by name
  memoryRegistry = {};
  for (const [name, comp] of Object.entries(registry.components)) {
    memoryRegistry[name.toLowerCase()] = comp;
  }

  figma.ui.postMessage({
    type: "ui-kit-scanned",
    count: foundComponents.length,
    pagesCount: pagesToScan.length,
    registry: registry
  });
}

// ----------------------------------------------------------------------------
// Fast & Safe Node Lookup across pages without loading unnecessary pages
// ----------------------------------------------------------------------------
async function getNodeByIdSafe(nodeId) {
  if (!nodeId) return null;
  try {
    if (typeof figma.getNodeByIdAsync === "function") {
      return await figma.getNodeByIdAsync(nodeId);
    }
    return figma.getNodeById(nodeId);
  } catch (err) {
    return null;
  }
}

// ----------------------------------------------------------------------------
// Icon Master Component Resolver
// ----------------------------------------------------------------------------
async function findIconComponent(iconName) {
  if (!iconName) return null;
  const clean = String(iconName).toLowerCase().replace(/^[↳►↪︎\s]+/, "").trim();

  // 1. Static dictionary of known icons from VOIT DS
  const KNOWN_ICONS = {
    "add": "14410:72144",
    "plus": "14410:72144",
    "close": "14410:72295",
    "search": "14410:72772",
    "ios_share": "14410:72517",
    "download": "14410:72355"
  };
  if (KNOWN_ICONS[clean]) {
    const found = await getNodeByIdSafe(KNOWN_ICONS[clean]);
    if (found) return found;
  }

  // 2. Check memoryRegistry if available
  if (memoryRegistry && memoryRegistry[clean]) {
    const found = await getNodeByIdSafe(memoryRegistry[clean].id);
    if (found) return found;
  }

  // 3. Search in Pages (specifically 'Icons' page first)
  const iconsPage = figma.root.children.find(p => p.name.toLowerCase().includes("icon"));
  if (iconsPage) {
    if (typeof iconsPage.loadAsync === "function") {
      await iconsPage.loadAsync();
    }
    const found = iconsPage.findOne(n =>
      (n.type === "COMPONENT" || n.type === "COMPONENT_SET") &&
      n.name.toLowerCase() === clean
    );
    if (found) return found;
  }

  // 4. Current page search
  const foundInCurrent = figma.currentPage.findOne(n =>
    (n.type === "COMPONENT" || n.type === "COMPONENT_SET") &&
    n.name.toLowerCase() === clean
  );
  if (foundInCurrent) return foundInCurrent;

  return null;
}

// ----------------------------------------------------------------------------
// Reusable Component Instance Resolver
// ----------------------------------------------------------------------------
async function resolveComponentInstance(item) {
  let masterComponent = null;

  // 0. Direct Fallback Check: StatCard, Metric, TransactionRow, Sidebar, or explicit isFallback
  const isFallbackExplicit = item.isFallback === true ||
    (item.componentName && /^(statcard|stat|metric|containercard|transactionrow|transaction|custombutton|actionbutton|chartlegend)$/i.test(item.componentName.trim()));

  if (!isFallbackExplicit || item.nodeId) {
    // 1. Try finding by nodeId (fastest & targeted - loads ONLY that specific page)
    if (item.nodeId) {
      try {
        const found = await getNodeByIdSafe(item.nodeId);
        if (found && (found.type === "COMPONENT" || found.type === "COMPONENT_SET")) {
          masterComponent = found.type === "COMPONENT_SET" ? (found.defaultVariant || found.children[0]) : found;
        }
      } catch (e) {}
    }

    // 2. Try finding by componentKey (from Library or same file)
    if (!masterComponent && item.componentKey) {
      try {
        masterComponent = await figma.importComponentByKeyAsync(item.componentKey);
      } catch (e) {}
    }

    // 3. Fast lookup: Check memory registry from prior scan or current page ONLY
    if (!masterComponent && item.componentName) {
      const lowerName = item.componentName.toLowerCase().trim();

      // 3a. Check cached memory registry
      if (memoryRegistry && memoryRegistry[lowerName]) {
        const regEntry = memoryRegistry[lowerName];
        const found = await getNodeByIdSafe(regEntry.id);
        if (found && (found.type === "COMPONENT" || found.type === "COMPONENT_SET")) {
          masterComponent = found.type === "COMPONENT_SET" ? (found.defaultVariant || found.children[0]) : found;
        }
      }

      // 3b. Check current page ONLY (0 cross-page traversal)
      if (!masterComponent) {
        const found = figma.currentPage.findOne(n =>
          (n.type === "COMPONENT" || n.type === "COMPONENT_SET") &&
          n.name.toLowerCase() === lowerName
        );
        if (found) {
          masterComponent = found.type === "COMPONENT_SET" ? (found.defaultVariant || found.children[0]) : found;
        }
      }
    }
  }

  // If Master Component found, create instance
  if (masterComponent && masterComponent.createInstance) {
    const instance = masterComponent.createInstance();
    if (item.x !== undefined) instance.x = item.x;
    if (item.y !== undefined) instance.y = item.y;

    const targetW = item.width || (item.sizing && item.sizing.width);
    const targetH = item.height || (item.sizing && item.sizing.height);
    if (targetW && targetH && instance.resizingStopped !== true) {
      try {
        instance.resize(targetW, targetH);
      } catch (e) {}
    } else if (targetW && instance.resizingStopped !== true) {
      try {
        instance.resize(targetW, instance.height);
      } catch (e) {}
    }

    // Apply component properties with smart fuzzy match & button label handling
    if (item.properties && instance.setProperties) {
      try {
        const availableProps = instance.componentProperties || {};
        const propsToSet = {};

        // 1. Smart Icon & Label detection:
        let iconToSwap = item.properties.icon || item.properties.iconLeading || item.properties.iconLeft || item.icon;
        let rawLabel = item.properties.label || item.properties.Label || item.properties.title || item.properties.Title || item.properties.text;
        let labelVal = rawLabel;

        // Auto-detect "+" in button text: If label starts with "+" (e.g. "+ Chuyển Tiền" or "+ Thêm Thẻ Mới"), auto-pick icon "add" and strip "+" from text!
        if (typeof rawLabel === "string" && /^\+\s*/.test(rawLabel.trim())) {
          if (!iconToSwap) iconToSwap = "add";
          labelVal = rawLabel.trim().replace(/^\+\s*/, "");
        }

        // Apply Icon Leading / Trailing toggles
        for (const k of Object.keys(availableProps)) {
          const clean = k.split("#")[0].replace(/^[↳►↪︎\s]+/, "").toLowerCase();
          if (clean === "icon leading" || clean === "leading icon") {
            if (iconToSwap || item.properties["Icon Leading"] === true || item.properties.iconLeading === true) {
              propsToSet[k] = true;
            } else {
              propsToSet[k] = false;
            }
          }
          if (clean === "icon trailing" || clean === "trailing icon") {
            if (item.properties["Icon Trailing"] === true || item.properties.iconTrailing === true) {
              propsToSet[k] = true;
            } else {
              propsToSet[k] = false;
            }
          }
        }

        // Apply text label
        if (labelVal && typeof labelVal === "string") {
          for (const k of Object.keys(availableProps)) {
            const propDef = availableProps[k];
            const clean = k.split("#")[0].replace(/^[↳►↪︎\s]+/, "").toLowerCase();
            if (clean === "text" || clean === "label") {
              if (propDef.type === "BOOLEAN") {
                propsToSet[k] = true;
              } else if (propDef.type === "TEXT") {
                propsToSet[k] = labelVal;
              }
            }
          }
        }

        // 2. Standard property loop
        for (const [userKey, userValue] of Object.entries(item.properties)) {
          if (userKey === "label" || userKey === "variant" || userKey === "bg") continue;
          if (userKey in availableProps) {
            propsToSet[userKey] = userValue;
            continue;
          }

          const cleanUserKey = userKey.toLowerCase().replace(/^[↳►↪︎\s]+/, "").trim();
          let matchedKey = null;

          for (const compPropKey of Object.keys(availableProps)) {
            const baseName = compPropKey.split("#")[0].trim();
            const cleanBaseName = baseName.toLowerCase().replace(/^[↳►↪︎\s]+/, "").trim();

            if (baseName.toLowerCase() === userKey.toLowerCase() || cleanBaseName === cleanUserKey) {
              matchedKey = compPropKey;
              break;
            }
          }

          if (matchedKey) {
            const propDef = availableProps[matchedKey];
            if (propDef.type === "BOOLEAN") {
              propsToSet[matchedKey] = (userValue === true || userValue === "true");
            } else if (propDef.type === "TEXT" || propDef.type === "VARIANT") {
              propsToSet[matchedKey] = String(userValue);
            } else {
              propsToSet[matchedKey] = userValue;
            }
          }
        }

        if (Object.keys(propsToSet).length > 0) {
          try {
            const textNodes = instance.findAll(n => n.type === "TEXT");
            for (const tn of textNodes) {
              if (tn.fontName && typeof tn.fontName === "object" && tn.fontName.family) {
                try { await figma.loadFontAsync(tn.fontName); } catch (e) {}
              }
            }
            instance.setProperties(propsToSet);
          } catch (setPropErr) {
            console.warn("Could not set properties on instance:", setPropErr);
          }
        }

        // Direct single text layer override verification
        if (labelVal && typeof labelVal === "string") {
          const textNodes = instance.findAll(n => n.type === "TEXT");
          if (textNodes.length === 1 && textNodes[0].characters !== labelVal) {
            try {
              if (textNodes[0].fontName && typeof textNodes[0].fontName === "object") {
                await figma.loadFontAsync(textNodes[0].fontName);
              }
              textNodes[0].characters = labelVal;
            } catch (tnErr) {}
          }
        }

        // 3. Perform component swap for Leading Icon if specified
        if (iconToSwap) {
          try {
            const iconComp = await findIconComponent(iconToSwap);
            if (iconComp) {
              const compToSwap = iconComp.type === "COMPONENT_SET"
                ? (iconComp.findChild(c => c.name.includes("Outlined") || c.name.includes("Filled")) || iconComp.defaultVariant || iconComp.children[0])
                : iconComp;

              if (compToSwap && (compToSwap.type === "COMPONENT" || compToSwap.type === "COMPONENT_SET")) {
                const iconLeadingShell = instance.findOne(n => n.name === "Icon Leading");
                let iconInst = null;
                if (iconLeadingShell) {
                  const nested = iconLeadingShell.findAll(n => n.type === "INSTANCE");
                  if (nested.length > 0) iconInst = nested[0];
                  else iconInst = iconLeadingShell.findOne(n => n.name === "circle" || n.name === "Icon");
                }
                if (!iconInst) {
                  iconInst = instance.findOne(n => n.name === "circle" || (n.type === "INSTANCE" && n.name !== "Icon Leading" && n.name !== "Icon Trailing"));
                }

                if (iconInst && typeof iconInst.swapComponent === "function") {
                  const origW = iconInst.width;
                  const origH = iconInst.height;
                  const finalComp = compToSwap.type === "COMPONENT_SET" ? (compToSwap.defaultVariant || compToSwap.children[0]) : compToSwap;
                  iconInst.swapComponent(finalComp);
                  if (origW && origH) {
                    try { iconInst.resize(origW, origH); } catch (e) {}
                  }

                  // Match icon vector fills to button text color
                  const textNode = instance.findOne(n => n.type === "TEXT");
                  if (textNode && textNode.fills && textNode.fills.length > 0 && textNode.fills[0].color) {
                    const textColor = textNode.fills[0].color;
                    const vectorNodes = iconInst.findAll(n => "fills" in n);
                    for (const vn of vectorNodes) {
                      applySmartFill(vn, textColor);
                    }
                  }
                }
              }
            }
          } catch (swapErr) {
            console.warn("Icon swap failed:", swapErr);
          }
        }
      } catch (e) {
        console.warn("Could not set properties on instance:", e);
      }
    }

    // Apply direct text overrides / segment labels
    const overrides = item.textOverrides || item.labels || item.segments;
    if (overrides && Array.isArray(overrides)) {
      try {
        const textNodes = instance.findAll(n => n.type === "TEXT");
        for (let tIdx = 0; tIdx < Math.min(overrides.length, textNodes.length); tIdx++) {
          try {
            const tn = textNodes[tIdx];
            if (tn.fontName && typeof tn.fontName === "object" && tn.fontName.family) {
              await figma.loadFontAsync(tn.fontName);
            }
            tn.characters = String(overrides[tIdx]);
          } catch (singleErr) {
            console.warn(`Text override failed at index ${tIdx}:`, singleErr);
          }
        }
      } catch (tErr) {}
    }

    return { node: instance, isMaster: true };
  }

  // Fallback
  const placeholder = createFallbackComponent(item);
  if (item.x !== undefined) placeholder.x = item.x;
  if (item.y !== undefined) placeholder.y = item.y;
  return { node: placeholder, isMaster: false };
}

// ----------------------------------------------------------------------------
// 2-PASS BOTTOM-UP HIERARCHICAL AUTOLAYOUT ENGINE
// ----------------------------------------------------------------------------
async function assembleHierarchicalAutoLayout(payload, root) {
  const pendingFillList = [];
  let successCount = 0;
  let fallbackCount = 0;

  async function buildNode(spec) {
    if (!spec) return null;

    // A. Leaf Instance (Component or Fallback)
    if (spec.componentName || spec.type === "INSTANCE") {
      const res = await resolveComponentInstance(spec);
      if (!res || !res.node) return null;
      if (res.isMaster) successCount++; else fallbackCount++;

      const sizing = spec.sizing || {};
      if (sizing.horizontal === "FILL" || sizing.vertical === "FILL") {
        pendingFillList.push({
          node: res.node,
          horizontal: sizing.horizontal,
          vertical: sizing.vertical
        });
      }
      return res.node;
    }

    // B. Container / Row / Column Frame
    const frame = figma.createFrame();
    frame.name = spec.name || (spec.direction === "HORIZONTAL" || spec.type === "ROW" ? "Row" : "Column");
    const isHorizontal = spec.direction === "HORIZONTAL" || spec.type === "ROW";
    frame.layoutMode = isHorizontal ? "HORIZONTAL" : "VERTICAL";

    // Padding
    if (Array.isArray(spec.padding)) {
      frame.paddingTop = spec.padding[0] || 0;
      frame.paddingRight = spec.padding[1] !== undefined ? spec.padding[1] : (spec.padding[0] || 0);
      frame.paddingBottom = spec.padding[2] !== undefined ? spec.padding[2] : (spec.padding[0] || 0);
      frame.paddingLeft = spec.padding[3] !== undefined ? spec.padding[3] : (spec.padding[1] !== undefined ? spec.padding[1] : (spec.padding[0] || 0));
    } else if (typeof spec.padding === "number") {
      frame.paddingTop = spec.padding;
      frame.paddingRight = spec.padding;
      frame.paddingBottom = spec.padding;
      frame.paddingLeft = spec.padding;
    } else {
      frame.paddingTop = 0;
      frame.paddingRight = 0;
      frame.paddingBottom = 0;
      frame.paddingLeft = 0;
    }

    // Gap
    frame.itemSpacing = spec.gap !== undefined ? spec.gap : 16;

    // Alignment
    if (spec.alignItems === "CENTER") frame.counterAxisAlignItems = "CENTER";
    else if (spec.alignItems === "END" || spec.alignItems === "FLEX_END") frame.counterAxisAlignItems = "MAX";
    else if (spec.alignItems === "BASELINE") frame.counterAxisAlignItems = "BASELINE";
    else frame.counterAxisAlignItems = "MIN";

    if (spec.justifyContent === "SPACE_BETWEEN") frame.primaryAxisAlignItems = "SPACE_BETWEEN";
    else if (spec.justifyContent === "CENTER") frame.primaryAxisAlignItems = "CENTER";
    else if (spec.justifyContent === "END" || spec.justifyContent === "FLEX_END") frame.primaryAxisAlignItems = "MAX";
    else frame.primaryAxisAlignItems = "MIN";

    // Appearance
    if (spec.bg) {
      applySmartFill(frame, spec.bg);
    } else {
      frame.fills = [];
    }
    if (spec.cornerRadius) frame.cornerRadius = spec.cornerRadius;
    if (spec.strokeColor) {
      applySmartStroke(frame, spec.strokeColor);
      frame.strokeWeight = spec.strokeWeight || 1;
    }

    // PASS 1: Build & append all children FIRST (Bottom-Up)
    for (const childSpec of (spec.children || [])) {
      try {
        const childNode = await buildNode(childSpec);
        if (childNode) {
          frame.appendChild(childNode);
        }
      } catch (childErr) {
        console.warn(`[AutoLayout] Error building child "${childSpec.name || childSpec.componentName}":`, childErr);
      }
    }

    // Initial safe sizing: default to HUG or FIXED
    const sizing = spec.sizing || {};
    if (sizing.horizontal === "FIXED" && sizing.width) {
      frame.layoutSizingHorizontal = "FIXED";
      frame.resize(sizing.width, frame.height);
    } else {
      frame.layoutSizingHorizontal = "HUG";
    }

    if (sizing.vertical === "FIXED" && sizing.height) {
      frame.layoutSizingVertical = "FIXED";
      frame.resize(frame.width, sizing.height);
    } else {
      frame.layoutSizingVertical = "HUG";
    }

    // If FILL is desired, defer to Pass 2
    if (sizing.horizontal === "FILL" || sizing.vertical === "FILL") {
      pendingFillList.push({
        node: frame,
        horizontal: sizing.horizontal,
        vertical: sizing.vertical
      });
    }

    return frame;
  }

  // Setup Root Screen Frame with AutoLayout
  const screenData = payload.screen || {};
  const isHorizontalRoot = screenData.layoutMode === "HORIZONTAL" || (payload.layout && payload.layout.direction === "HORIZONTAL");
  root.layoutMode = isHorizontalRoot ? "HORIZONTAL" : "VERTICAL";
  root.itemSpacing = screenData.gap || 0;
  root.paddingTop = 0;
  root.paddingRight = 0;
  root.paddingBottom = 0;
  root.paddingLeft = 0;
  root.resize(screenData.width || 1440, screenData.height || 960);
  if (root.parent && root.parent.type !== "PAGE" && root.parent.layoutMode && root.parent.layoutMode !== "NONE") {
    try { root.layoutSizingHorizontal = "FIXED"; } catch (e) {}
  }

  // PASS 1: Build tree
  const treeRoot = payload.layout || payload.tree;
  if (treeRoot.type === "SCREEN" || treeRoot.isRootContainer) {
    for (const childSpec of (treeRoot.children || [])) {
      const childNode = await buildNode(childSpec);
      if (childNode) {
        root.appendChild(childNode);
      }
    }
  } else {
    const rootNode = await buildNode(treeRoot);
    if (rootNode) {
      root.appendChild(rootNode);
    }
  }

  // PASS 2: Top-Down Resolution of FILL constraints
  for (const item of pendingFillList) {
    const { node, horizontal, vertical } = item;
    if (node.parent && node.parent.layoutMode && node.parent.layoutMode !== "NONE") {
      try {
        if (horizontal === "FILL") {
          node.layoutSizingHorizontal = "FILL";
        }
        if (vertical === "FILL") {
          node.layoutSizingVertical = "FILL";
        }
      } catch (sizingErr) {
        console.warn(`[AutoLayout Pass 2] Could not set FILL on ${node.name}:`, sizingErr);
      }
    }
  }

  return { successCount, fallbackCount, totalInstances: successCount + fallbackCount };
}

// ----------------------------------------------------------------------------
// Color Inspector Utility: Diagnose Raw Fills vs Paint Styles vs Variables
// ----------------------------------------------------------------------------
async function inspectColors(nodeId) {
  initColorLibraryCache();
  const targetNode = await getNodeByIdSafe(nodeId);
  if (!targetNode) {
    return { error: `Node ${nodeId} not found` };
  }

  // 1. Gather all local paint styles
  const paintStyles = (cachedPaintStyles || []).map(s => {
    let hex = null;
    if (s.paints && s.paints.length > 0 && s.paints[0].type === "SOLID") {
      const c = s.paints[0].color;
      hex = `#${Math.round(c.r * 255).toString(16).padStart(2, '0')}${Math.round(c.g * 255).toString(16).padStart(2, '0')}${Math.round(c.b * 255).toString(16).padStart(2, '0')}`.toUpperCase();
    }
    return { id: s.id, name: s.name, hex };
  });

  // 2. Gather all local color variables
  let variables = [];
  try {
    if (typeof figma.variables !== "undefined" && typeof figma.variables.getLocalVariables === "function") {
      const vars = figma.variables.getLocalVariables("COLOR");
      variables = vars.map(v => {
        let hex = null;
        try {
          const modeId = Object.keys(v.valuesByMode)[0];
          const val = v.valuesByMode[modeId];
          if (val && typeof val === "object" && "r" in val) {
            hex = `#${Math.round(val.r * 255).toString(16).padStart(2, '0')}${Math.round(val.g * 255).toString(16).padStart(2, '0')}${Math.round(val.b * 255).toString(16).padStart(2, '0')}`.toUpperCase();
          }
        } catch (ve) {}
        return { id: v.id, name: v.name, resolvedType: v.resolvedType, hex };
      });
    }
  } catch (e) {}

  // 3. Gather all variable collections
  let collections = [];
  try {
    if (typeof figma.variables !== "undefined" && typeof figma.variables.getLocalVariableCollections === "function") {
      collections = figma.variables.getLocalVariableCollections().map(c => ({ id: c.id, name: c.name, modes: c.modes }));
    }
  } catch (e) {}

  // 4. Traverse targetNode and inspect every layer
  const rawLayers = [];
  const styledLayers = [];
  const boundVarLayers = [];
  let totalNodesChecked = 0;

  function toHex(c) {
    return `#${Math.round(c.r * 255).toString(16).padStart(2, '0')}${Math.round(c.g * 255).toString(16).padStart(2, '0')}${Math.round(c.b * 255).toString(16).padStart(2, '0')}`.toUpperCase();
  }

  function isIllustrationOrIcon(node) {
    if (node.type === "VECTOR" || node.type === "BOOLEAN_OPERATION" || node.type === "STAR" || node.type === "ELLIPSE" || node.type === "LINE") {
      return true;
    }
    const nameLower = (node.name || "").toLowerCase();
    if (nameLower.includes("icon") || nameLower.includes("illustration") || nameLower.includes("vector") || nameLower.includes("avatar")) {
      return true;
    }
    return false;
  }

  function traverse(node, pathStr) {
    totalNodesChecked++;
    const currentPath = pathStr ? `${pathStr} > ${node.name}` : node.name;
    const isIllustration = isIllustrationOrIcon(node);

    // Inspect fills
    if ("fills" in node && Array.isArray(node.fills)) {
      for (const fill of node.fills) {
        if (fill.type === "SOLID") {
          const hex = toHex(fill.color);
          const hasStyle = Boolean(node.fillStyleId);
          let styleName = null;
          if (hasStyle) {
            const st = paintStyles.find(p => p.id === node.fillStyleId);
            styleName = st ? st.name : node.fillStyleId;
          }

          let boundVar = null;
          if (node.boundVariables && node.boundVariables.fills) {
            boundVar = node.boundVariables.fills;
          }

          if (hasStyle) {
            styledLayers.push({ path: currentPath, id: node.id, type: node.type, prop: "fill", hex, styleName });
          } else if (boundVar) {
            boundVarLayers.push({ path: currentPath, id: node.id, type: node.type, prop: "fill", hex, boundVar });
          } else {
            rawLayers.push({ path: currentPath, id: node.id, type: node.type, prop: "fill", hex, isIllustration });
          }
        }
      }
    }

    // Inspect strokes
    if ("strokes" in node && Array.isArray(node.strokes)) {
      for (const stroke of node.strokes) {
        if (stroke.type === "SOLID") {
          const hex = toHex(stroke.color);
          const hasStyle = Boolean(node.strokeStyleId);
          let styleName = null;
          if (hasStyle) {
            const st = paintStyles.find(p => p.id === node.strokeStyleId);
            styleName = st ? st.name : node.strokeStyleId;
          }

          let boundVar = null;
          if (node.boundVariables && node.boundVariables.strokes) {
            boundVar = node.boundVariables.strokes;
          }

          if (hasStyle) {
            styledLayers.push({ path: currentPath, id: node.id, type: node.type, prop: "stroke", hex, styleName });
          } else if (boundVar) {
            boundVarLayers.push({ path: currentPath, id: node.id, type: node.type, prop: "stroke", hex, boundVar });
          } else {
            rawLayers.push({ path: currentPath, id: node.id, type: node.type, prop: "stroke", hex, isIllustration });
          }
        }
      }
    }

    if ("children" in node) {
      for (const child of node.children) {
        traverse(child, currentPath);
      }
    }
  }

  traverse(targetNode, "");

  const uiRawLayers = rawLayers.filter(l => !l.isIllustration);
  const illustrationRawLayers = rawLayers.filter(l => l.isIllustration);

  return {
    screenName: targetNode.name,
    targetNodeId: targetNode.id,
    totalNodesChecked,
    paintStylesCount: paintStyles.length,
    paintStyles: paintStyles,
    colorVariablesCount: variables.length,
    colorVariables: variables,
    collections: collections,
    styledLayersCount: styledLayers.length,
    boundVarLayersCount: boundVarLayers.length,
    totalRawCount: rawLayers.length,
    uiRawCount: uiRawLayers.length,
    illustrationRawCount: illustrationRawLayers.length,
    uiRawLayers: uiRawLayers,
    illustrationRawLayers: illustrationRawLayers
  };
}

// ----------------------------------------------------------------------------
// 2. ASSEMBLER MODULE: Build Screen with AutoLayout or Absolute Coordinates
// ----------------------------------------------------------------------------
async function handleAssembleLayout(payload) {
  try {
    // Pre-load standard fonts for fallbacks / texts
    try {
      await figma.loadFontAsync({ family: "Inter", style: "Regular" });
      await figma.loadFontAsync({ family: "Inter", style: "Medium" });
      await figma.loadFontAsync({ family: "Inter", style: "Bold" });
      try { await figma.loadFontAsync({ family: "Inter", style: "SemiBold" }); } catch (e) {}
      try { await figma.loadFontAsync({ family: "Inter", style: "Semi Bold" }); } catch (e) {}
    } catch (fontErr) {
      console.warn("Could not pre-load Inter fonts:", fontErr);
    }

    if (payload.action === "inspect-colors") {
      const report = await inspectColors(payload.targetNodeId || "14668:4092");
      figma.ui.postMessage({
        type: "assemble-complete",
        success: true,
        inspectionReport: report
      });
      return;
    }

    if (payload.action === "link-colors") {
      await handleLinkColors({ nodeId: payload.targetNodeId || "14668:4092" });
      const report = await inspectColors(payload.targetNodeId || "14668:4092");
      figma.ui.postMessage({
        type: "assemble-complete",
        success: true,
        inspectionReport: report
      });
      return;
    }

    const screenData = payload.screen || {};
    const rootWidth = screenData.width || 1440;
    const rootHeight = screenData.height || 900;
    const rootBg = screenData.bg || "#F8FAFC";

    // IN-PLACE UPDATE CHECK: Find existing screen frame on canvas to avoid creating duplicate screens
    let root = null;
    let isExistingFrame = false;

    // 1. By explicit targetNodeId
    if (screenData.targetNodeId || screenData.id) {
      try {
        const found = await getNodeByIdSafe(screenData.targetNodeId || screenData.id);
        if (found && found.type === "FRAME") {
          root = found;
          isExistingFrame = true;
        }
      } catch (e) {}
    }

    // 2. By current user selection on canvas
    if (!root && figma.currentPage.selection.length === 1) {
      const selected = figma.currentPage.selection[0];
      if (selected.type === "FRAME" && selected.parent === figma.currentPage) {
        root = selected;
        isExistingFrame = true;
      }
    }

    // 3. By matching screen name on current page (e.g. "Finance Dashboard")
    if (!root && screenData.name) {
      const targetNameLower = screenData.name.toLowerCase().trim();
      const baseName = targetNameLower.split("-")[0].trim();
      const matched = figma.currentPage.children.find(n => {
        if (n.type !== "FRAME") return false;
        const nNameLower = n.name.toLowerCase().trim();
        if (nNameLower === targetNameLower) return true;
        return baseName.length > 5 && nNameLower.includes(baseName);
      });
      if (matched) {
        root = matched;
        isExistingFrame = true;
      }
    }

    // 4. Create new frame ONLY if no existing screen was found!
    if (!root) {
      root = figma.createFrame();
      root.name = screenData.name || "Assembled Screen";
      root.resize(rootWidth, rootHeight);
      root.layoutMode = "NONE"; // <--- ABSOLUTE COORDINATES: ZERO COLLAPSE!
      applySmartFill(root, rootBg, "bg");

      if (screenData.x !== undefined && screenData.y !== undefined) {
        root.x = screenData.x;
        root.y = screenData.y;
      } else {
        const center = figma.viewport.center;
        root.x = Math.round(center.x - rootWidth / 2);
        root.y = Math.round(center.y - rootHeight / 2);
      }
      figma.currentPage.appendChild(root);
    } else {
      // Reuse existing frame in-place!
      console.log(`[Assembler] 🔄 Reusing and updating existing screen frame "${root.name}" (id: ${root.id}) in-place`);
      if (screenData.name) root.name = screenData.name;
      root.resize(rootWidth, rootHeight);
      root.layoutMode = "NONE";
      applySmartFill(root, rootBg, "bg");

      // If full layout refresh (default), clean up previous children inside the frame
      if (payload.mode !== "patch") {
        while (root.children.length > 0) {
          root.children[0].remove();
        }
      }
    }

    let successCount = 0;
    let fallbackCount = 0;
    let totalInstances = 0;

    // Check if payload uses the 2-Pass Bottom-Up Hierarchical AutoLayout Engine
    if (payload.layout || payload.tree) {
      console.log("[Assembler] 🚀 Using 2-Pass Bottom-Up AutoLayout Engine!");
      const res = await assembleHierarchicalAutoLayout(payload, root);
      successCount = res.successCount;
      fallbackCount = res.fallbackCount;
      totalInstances = res.totalInstances;
    } else {
      // Legacy / Flat Absolute Coordinates mode
      console.log("[Assembler] 📐 Using Flat Absolute Coordinates Engine");
      const instances = payload.instances || [];
      totalInstances = instances.length;
      for (let i = 0; i < instances.length; i++) {
        const item = instances[i];
        figma.ui.postMessage({
          type: "assemble-progress",
          current: i + 1,
          total: instances.length,
          componentName: item.componentName || "Component"
        });
        const res = await resolveComponentInstance(item);
        if (res && res.node) {
          root.appendChild(res.node);
          if (res.isMaster) successCount++; else fallbackCount++;
        }
        await new Promise(r => setTimeout(r, 0));
      }
    }

    // Auto-link all colors in the assembled screen to Library Paint Styles!
    try {
      await handleLinkColors({ nodeId: root.id });
    } catch (e) {
      console.warn("[Assembler] Auto link colors warning:", e);
    }

    figma.currentPage.appendChild(root);
    figma.currentPage.selection = [root];
    figma.viewport.scrollAndZoomIntoView([root]);

    figma.ui.postMessage({
      type: "assemble-complete",
      success: true,
      screenName: root.name,
      totalInstances: totalInstances,
      successCount: successCount,
      fallbackCount: fallbackCount
    });

  } catch (error) {
    figma.ui.postMessage({
      type: "assemble-complete",
      success: false,
      error: error.message
    });
  }
}

// Fallback helper when component key isn't in current file library
function createFallbackComponent(item) {
  const nameLower = (item.componentName || "").toLowerCase();

  // 1. Special renderer: Chart Legend with 2x2 responsive grid and FILL height support
  if (nameLower.includes("legend") && item.properties && Array.isArray(item.properties.items)) {
    const legend = figma.createFrame();
    legend.name = "Chart Legend";
    const targetW = item.width || (item.sizing && item.sizing.width) || 350;
    const targetH = item.height || (item.sizing && item.sizing.height) || 68;
    legend.resize(targetW, targetH);
    legend.layoutMode = "VERTICAL";
    legend.itemSpacing = 8;
    legend.primaryAxisAlignItems = "CENTER";
    legend.counterAxisAlignItems = "CENTER";
    legend.fills = [];

    const items = item.properties.items;
    for (let i = 0; i < items.length; i += 2) {
      const row = figma.createFrame();
      row.name = `Legend Row ${Math.floor(i / 2) + 1}`;
      row.resize(targetW, 28);
      row.layoutMode = "HORIZONTAL";
      row.itemSpacing = 8;
      row.fills = [];
      row.counterAxisAlignItems = "CENTER";

      for (let j = i; j < Math.min(i + 2, items.length); j++) {
        const it = items[j];
        const tag = figma.createFrame();
        tag.name = it.label || "Tag";
        tag.resize(165, 28);
        tag.layoutMode = "HORIZONTAL";
        tag.primaryAxisAlignItems = "SPACE_BETWEEN";
        tag.counterAxisAlignItems = "CENTER";
        tag.paddingLeft = 10;
        tag.paddingRight = 10;
        tag.paddingTop = 6;
        tag.paddingBottom = 6;
        tag.cornerRadius = 8;

        applySmartFill(tag, "#F8FAFC", "background/subtle");
        applySmartStroke(tag, "#E2E8F0", "border/subtle");
        tag.strokeWeight = 1;

        // Left container: Dot + Label
        const leftSide = figma.createFrame();
        leftSide.name = "Left";
        leftSide.resize(100, 16);
        leftSide.layoutMode = "HORIZONTAL";
        leftSide.counterAxisAlignItems = "CENTER";
        leftSide.itemSpacing = 6;
        leftSide.fills = [];

        const dot = figma.createEllipse();
        dot.resize(8, 8);
        dot.fills = [{ type: "SOLID", color: hexToRgb(it.color || "#004CFF") }];
        leftSide.appendChild(dot);

        const txt = figma.createText();
        txt.fontName = { family: "Inter", style: "Medium" };
        txt.fontSize = 11;
        txt.characters = it.label;
        applySmartFill(txt, "#334155", "label/secondary");
        leftSide.appendChild(txt);

        try { leftSide.layoutSizingHorizontal = "HUG"; } catch (e) {}
        try { leftSide.layoutSizingVertical = "HUG"; } catch (e) {}

        tag.appendChild(leftSide);

        // Right side: Percentage Value (bold)
        const valTxt = figma.createText();
        valTxt.fontName = { family: "Inter", style: "Bold" };
        valTxt.fontSize = 11;
        valTxt.characters = it.value || "";
        applySmartFill(valTxt, "#0F172A", "label/primary");
        tag.appendChild(valTxt);

        try { tag.layoutSizingVertical = "HUG"; } catch (e) {}

        row.appendChild(tag);
        try { tag.layoutSizingHorizontal = "FILL"; } catch (e) {}
      }

      legend.appendChild(row);
      try { row.layoutSizingHorizontal = "FILL"; } catch (e) {}
      try { row.layoutSizingVertical = "HUG"; } catch (e) {}
    }

    try { legend.layoutSizingVertical = "HUG"; } catch (e) {}
    return legend;
  }


  // 2. Special renderer: Transaction Row with icon circle, merchant/date info, and amount/status
  if (nameLower.includes("transaction")) {
    const row = figma.createFrame();
    row.name = item.properties?.merchant || "Transaction Row";
    row.resize(item.width || 680, item.height || 50);
    row.layoutMode = "HORIZONTAL";
    row.primaryAxisAlignItems = "CENTER";
    row.counterAxisAlignItems = "CENTER";
    row.primaryAxisSizingMode = "FIXED";
    row.counterAxisSizingMode = "FIXED";
    row.paddingLeft = 10;
    row.paddingRight = 14;
    row.paddingTop = 6;
    row.paddingBottom = 6;
    row.cornerRadius = 8;
    row.fills = [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }];

    // Left container: Icon + info
    const leftBox = figma.createFrame();
    leftBox.name = "Left Info";
    leftBox.layoutMode = "HORIZONTAL";
    leftBox.counterAxisAlignItems = "CENTER";
    leftBox.itemSpacing = 12;
    leftBox.fills = [];

    // Icon Circle
    const iconCircle = figma.createFrame();
    iconCircle.resize(36, 36);
    iconCircle.cornerRadius = 18;
    const bgCol = item.properties?.iconBg ? hexToRgb(item.properties.iconBg) : { r: 0.95, g: 0.96, b: 0.98 };
    iconCircle.fills = [{ type: "SOLID", color: bgCol }];
    iconCircle.layoutMode = "HORIZONTAL";
    iconCircle.primaryAxisAlignItems = "CENTER";
    iconCircle.counterAxisAlignItems = "CENTER";

    const iconText = figma.createText();
    iconText.fontName = { family: "Inter", style: "Medium" };
    iconText.fontSize = 15;
    iconText.characters = item.properties?.icon || "💳";
    iconCircle.appendChild(iconText);
    leftBox.appendChild(iconCircle);

    // Title & Category Stack
    const infoStack = figma.createFrame();
    infoStack.name = "Details";
    infoStack.layoutMode = "VERTICAL";
    infoStack.itemSpacing = 2;
    infoStack.fills = [];

    const titleText = figma.createText();
    titleText.fontName = { family: "Inter", style: "Bold" };
    titleText.fontSize = 13;
    titleText.characters = String(item.properties?.merchant || "Merchant");
    titleText.fills = [{ type: "SOLID", color: { r: 0.08, g: 0.10, b: 0.15 } }];
    infoStack.appendChild(titleText);

    const catText = figma.createText();
    catText.fontName = { family: "Inter", style: "Regular" };
    catText.fontSize = 11;
    catText.characters = String(item.properties?.category || "");
    catText.fills = [{ type: "SOLID", color: { r: 0.40, g: 0.45, b: 0.55 } }];
    infoStack.appendChild(catText);

    leftBox.appendChild(infoStack);
    row.appendChild(leftBox);

    // Spacer
    const spacer = figma.createFrame();
    spacer.name = "Spacer";
    spacer.fills = [];
    spacer.layoutGrow = 1;
    row.appendChild(spacer);

    // Right container: Amount + Status
    const rightBox = figma.createFrame();
    rightBox.name = "Right Amount";
    rightBox.layoutMode = "VERTICAL";
    rightBox.itemSpacing = 2;
    rightBox.counterAxisAlignItems = "MAX";
    rightBox.fills = [];

    const amtText = figma.createText();
    amtText.fontName = { family: "Inter", style: "Bold" };
    amtText.fontSize = 13;
    amtText.textAlignHorizontal = "RIGHT";
    amtText.characters = String(item.properties?.amount || "$0.00");
    const isPos = String(item.properties?.amount || "").includes("+");
    if (isPos) {
      amtText.fills = [{ type: "SOLID", color: { r: 0.09, g: 0.64, b: 0.29 } }]; // Green
    } else {
      amtText.fills = [{ type: "SOLID", color: { r: 0.08, g: 0.10, b: 0.15 } }];
    }
    rightBox.appendChild(amtText);

    const stText = figma.createText();
    stText.fontName = { family: "Inter", style: "Regular" };
    stText.fontSize = 11;
    stText.textAlignHorizontal = "RIGHT";
    stText.characters = String(item.properties?.status || "Thành công");
    stText.fills = [{ type: "SOLID", color: { r: 0.55, g: 0.60, b: 0.70 } }];
    rightBox.appendChild(stText);

    row.appendChild(rightBox);
    return row;
  }

  // 3. Special renderer: Sidebar with Brand Logo, Navigation Groups, and Profile Footer
  if (nameLower.includes("sidebar")) {
    const sb = figma.createFrame();
    sb.name = "Sidebar";
    sb.resize(item.width || 240, item.height || 960);
    sb.layoutMode = "VERTICAL";
    sb.primaryAxisSizingMode = "FIXED";
    sb.counterAxisSizingMode = "FIXED";
    sb.paddingLeft = 16;
    sb.paddingRight = 16;
    sb.paddingTop = 20;
    sb.paddingBottom = 20;
    sb.itemSpacing = 16;
    sb.fills = [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }];
    sb.strokes = [{ type: "SOLID", color: { r: 0.90, g: 0.92, b: 0.95 } }];
    sb.strokeWeight = 1;

    // Header (Brand)
    const header = figma.createFrame();
    header.name = "Brand Header";
    header.resize(208, 36);
    header.layoutMode = "HORIZONTAL";
    header.counterAxisAlignItems = "CENTER";
    header.itemSpacing = 10;
    header.fills = [];

    const brandIcon = figma.createFrame();
    brandIcon.resize(32, 32);
    brandIcon.cornerRadius = 8;
    brandIcon.fills = [{ type: "SOLID", color: { r: 0, g: 0.30, b: 1 } }];
    brandIcon.layoutMode = "HORIZONTAL";
    brandIcon.primaryAxisAlignItems = "CENTER";
    brandIcon.counterAxisAlignItems = "CENTER";
    const brandLetter = figma.createText();
    brandLetter.fontName = { family: "Inter", style: "Bold" };
    brandLetter.fontSize = 16;
    brandLetter.characters = "V";
    brandLetter.fills = [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }];
    brandIcon.appendChild(brandLetter);
    header.appendChild(brandIcon);

    const brandInfo = figma.createFrame();
    brandInfo.layoutMode = "VERTICAL";
    brandInfo.itemSpacing = 1;
    brandInfo.fills = [];

    const brandName = figma.createText();
    brandName.fontName = { family: "Inter", style: "Bold" };
    brandName.fontSize = 15;
    brandName.characters = item.properties?.BrandName || "VOIT Finance";
    brandName.fills = [{ type: "SOLID", color: { r: 0.08, g: 0.10, b: 0.15 } }];
    brandInfo.appendChild(brandName);

    const brandSub = figma.createText();
    brandSub.fontName = { family: "Inter", style: "Medium" };
    brandSub.fontSize = 11;
    brandSub.characters = item.properties?.Tagline || "Tài chính số";
    brandSub.fills = [{ type: "SOLID", color: { r: 0.50, g: 0.55, b: 0.65 } }];
    brandInfo.appendChild(brandSub);
    header.appendChild(brandInfo);

    sb.appendChild(header);

    // Separator
    const sep1 = figma.createFrame();
    sep1.resize(208, 1);
    sep1.fills = [{ type: "SOLID", color: { r: 0.92, g: 0.94, b: 0.96 } }];
    sb.appendChild(sep1);

    // Section 1: MENU CHÍNH
    const sec1Label = figma.createText();
    sec1Label.fontName = { family: "Inter", style: "Bold" };
    sec1Label.fontSize = 10;
    sec1Label.characters = "MENU CHÍNH";
    sec1Label.fills = [{ type: "SOLID", color: { r: 0.60, g: 0.65, b: 0.75 } }];
    sb.appendChild(sec1Label);

    const menuItems = [
      { icon: "📊", label: "Tổng quan", active: true },
      { icon: "💳", label: "Giao dịch", active: false },
      { icon: "📈", label: "Danh mục đầu tư", active: false },
      { icon: "📑", label: "Báo cáo tài chính", active: false },
      { icon: "👛", label: "Ví & Thẻ", active: false }
    ];

    for (const m of menuItems) {
      const itemFrame = figma.createFrame();
      itemFrame.name = m.label;
      itemFrame.resize(208, 34);
      itemFrame.layoutMode = "HORIZONTAL";
      itemFrame.counterAxisAlignItems = "CENTER";
      itemFrame.paddingLeft = 12;
      itemFrame.paddingRight = 12;
      itemFrame.paddingTop = 8;
      itemFrame.paddingBottom = 8;
      itemFrame.itemSpacing = 10;
      itemFrame.cornerRadius = 8;

      if (m.active) {
        itemFrame.fills = [{ type: "SOLID", color: { r: 0.93, g: 0.96, b: 1 } }];
      } else {
        itemFrame.fills = [];
      }

      const mIcon = figma.createText();
      mIcon.fontName = { family: "Inter", style: "Regular" };
      mIcon.fontSize = 14;
      mIcon.characters = m.icon;
      itemFrame.appendChild(mIcon);

      const mText = figma.createText();
      mText.fontName = { family: "Inter", style: m.active ? "Bold" : "Medium" };
      mText.fontSize = 13;
      mText.characters = m.label;
      mText.fills = [{ type: "SOLID", color: m.active ? { r: 0, g: 0.30, b: 1 } : { r: 0.25, g: 0.30, b: 0.40 } }];
      itemFrame.appendChild(mText);

      sb.appendChild(itemFrame);
    }

    // Section 2: HỆ THỐNG
    const sec2Label = figma.createText();
    sec2Label.fontName = { family: "Inter", style: "Bold" };
    sec2Label.fontSize = 10;
    sec2Label.characters = "HỆ THỐNG";
    sec2Label.fills = [{ type: "SOLID", color: { r: 0.60, g: 0.65, b: 0.75 } }];
    sb.appendChild(sec2Label);

    const sysItems = [
      { icon: "⚙️", label: "Cài đặt" },
      { icon: "🛡️", label: "Bảo mật & 2FA" },
      { icon: "❓", label: "Trung tâm hỗ trợ" }
    ];

    for (const s of sysItems) {
      const sFrame = figma.createFrame();
      sFrame.name = s.label;
      sFrame.resize(208, 34);
      sFrame.layoutMode = "HORIZONTAL";
      sFrame.counterAxisAlignItems = "CENTER";
      sFrame.paddingLeft = 12;
      sFrame.paddingRight = 12;
      sFrame.paddingTop = 8;
      sFrame.paddingBottom = 8;
      sFrame.itemSpacing = 10;
      sFrame.cornerRadius = 8;
      sFrame.fills = [];

      const sIcon = figma.createText();
      sIcon.fontName = { family: "Inter", style: "Regular" };
      sIcon.fontSize = 14;
      sIcon.characters = s.icon;
      sFrame.appendChild(sIcon);

      const sText = figma.createText();
      sText.fontName = { family: "Inter", style: "Medium" };
      sText.fontSize = 13;
      sText.characters = s.label;
      sText.fills = [{ type: "SOLID", color: { r: 0.30, g: 0.35, b: 0.45 } }];
      sFrame.appendChild(sText);

      sb.appendChild(sFrame);
    }

    // Spacer
    const sbSpacer = figma.createFrame();
    sbSpacer.name = "Flex Spacer";
    sbSpacer.fills = [];
    sbSpacer.layoutGrow = 1;
    sb.appendChild(sbSpacer);

    // Profile Footer Card
    const profile = figma.createFrame();
    profile.name = "User Profile";
    profile.resize(208, 48);
    profile.layoutMode = "HORIZONTAL";
    profile.counterAxisAlignItems = "CENTER";
    profile.itemSpacing = 10;
    profile.paddingTop = 8;
    profile.paddingBottom = 8;
    profile.paddingLeft = 10;
    profile.paddingRight = 10;
    profile.cornerRadius = 10;
    profile.fills = [{ type: "SOLID", color: { r: 0.97, g: 0.98, b: 0.99 } }];

    const userAv = figma.createFrame();
    userAv.resize(34, 34);
    userAv.cornerRadius = 17;
    userAv.fills = [{ type: "SOLID", color: { r: 0, g: 0.30, b: 1 } }];
    userAv.layoutMode = "HORIZONTAL";
    userAv.primaryAxisAlignItems = "CENTER";
    userAv.counterAxisAlignItems = "CENTER";

    const avInitial = figma.createText();
    avInitial.fontName = { family: "Inter", style: "Bold" };
    avInitial.fontSize = 12;
    avInitial.characters = "VN";
    avInitial.fills = [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }];
    userAv.appendChild(avInitial);
    profile.appendChild(userAv);

    const userDetails = figma.createFrame();
    userDetails.layoutMode = "VERTICAL";
    userDetails.itemSpacing = 1;
    userDetails.fills = [];

    const uName = figma.createText();
    uName.fontName = { family: "Inter", style: "Bold" };
    uName.fontSize = 12;
    uName.characters = item.properties?.UserName || "Vương Nguyễn";
    uName.fills = [{ type: "SOLID", color: { r: 0.08, g: 0.10, b: 0.15 } }];
    userDetails.appendChild(uName);

    const uRole = figma.createText();
    uRole.fontName = { family: "Inter", style: "Regular" };
    uRole.fontSize = 10;
    uRole.characters = item.properties?.UserRole || "VIP Investor";
    uRole.fills = [{ type: "SOLID", color: { r: 0.40, g: 0.45, b: 0.55 } }];
    userDetails.appendChild(uRole);

    profile.appendChild(userDetails);
    sb.appendChild(profile);

    return sb;
  }

  // 4. Special renderer: Custom / Action Button with zero truncation
  if (nameLower.includes("button") || nameLower.includes("action")) {
    const btn = figma.createFrame();
    btn.name = item.properties?.label || item.componentName || "Button";
    btn.resize(item.width || 140, item.height || 40);
    btn.layoutMode = "HORIZONTAL";
    btn.primaryAxisAlignItems = "CENTER";
    btn.counterAxisAlignItems = "CENTER";
    btn.primaryAxisSizingMode = "FIXED";
    btn.counterAxisSizingMode = "FIXED";
    btn.cornerRadius = item.properties?.cornerRadius !== undefined ? item.properties.cornerRadius : 10;

    const isPrimary = item.properties?.variant !== "secondary" && item.properties?.variant !== "outline";
    if (isPrimary) {
      const bgColor = item.properties?.bg ? hexToRgb(item.properties.bg) : { r: 0.06, g: 0.09, b: 0.16 };
      btn.fills = [{ type: "SOLID", color: bgColor }];
    } else {
      btn.fills = [{ type: "SOLID", color: { r: 0.94, g: 0.95, b: 0.97 } }];
      btn.strokes = [{ type: "SOLID", color: { r: 0.88, g: 0.90, b: 0.94 } }];
      btn.strokeWeight = 1;
    }

    const btnText = figma.createText();
    btnText.fontName = { family: "Inter", style: "Medium" };
    btnText.fontSize = 13;
    btnText.characters = String(item.properties?.label || item.properties?.["↳ Text"] || "Button");
    btnText.fills = [{ type: "SOLID", color: isPrimary ? { r: 1, g: 1, b: 1 } : { r: 0.10, g: 0.13, b: 0.20 } }];
    btn.appendChild(btnText);

    return btn;
  }

  const card = figma.createFrame();
  const isStat = nameLower.includes("stat") || (item.properties && item.properties.Value);
  const isContainer = nameLower.includes("container") || nameLower.includes("card");

  card.name = `${item.componentName || "Component"}`;
  card.layoutMode = "VERTICAL";
  card.itemSpacing = isStat ? 8 : 8;
  card.paddingLeft = 18;
  card.paddingRight = 18;
  card.paddingTop = 16;
  card.paddingBottom = 16;
  card.cornerRadius = 14;
  try { card.layoutSizingVertical = "HUG"; } catch (e) {}
  card.fills = [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }];
  card.strokes = [{ type: "SOLID", color: { r: 0.90, g: 0.92, b: 0.95 } }];
  card.strokeWeight = 1;

  if (isStat && item.properties) {
    // 1. Label / Title
    const label = figma.createText();
    label.fontName = { family: "Inter", style: "Medium" };
    label.fontSize = 12;
    const titleVal = item.properties.Title || item.properties.title || item.properties.Label || item.properties.label || item.componentName || "Metric";
    label.characters = String(titleVal);
    applySmartFill(label, { r: 0.40, g: 0.45, b: 0.55 }, "text/muted");
    card.appendChild(label);

    // 2. Large Value
    const valRaw = item.properties.Value !== undefined ? item.properties.Value : (item.properties.value !== undefined ? item.properties.value : "--");
    const valText = String(valRaw);
    const valueNode = figma.createText();
    valueNode.fontName = { family: "Inter", style: "Bold" };
    valueNode.fontSize = 24;
    valueNode.characters = valText;
    applySmartFill(valueNode, { r: 0.08, g: 0.10, b: 0.15 }, "text/primary");
    card.appendChild(valueNode);

    // 3. Subtitle / Trend
    const subVal = item.properties.Subtitle || item.properties.subtitle || item.properties.trendText || item.properties.trend;
    if (subVal) {
      const sub = figma.createText();
      sub.fontName = { family: "Inter", style: "Medium" };
      sub.fontSize = 11;
      const subStr = String(subVal);
      sub.characters = subStr;
      const isPositive = subStr.includes("+");
      const isNegative = subStr.includes("-");
      if (isPositive) {
        applySmartFill(sub, { r: 0.05, g: 0.65, b: 0.35 }, "success");
      } else if (isNegative) {
        applySmartFill(sub, { r: 0.85, g: 0.20, b: 0.20 }, "error");
      } else {
        applySmartFill(sub, { r: 0.45, g: 0.50, b: 0.60 }, "text/muted");
      }
      card.appendChild(sub);
    }
  } else {
    // General Container Card
    const title = figma.createText();
    title.fontName = { family: "Inter", style: "Bold" };
    title.fontSize = 14;
    title.characters = item.properties && item.properties.Title ? String(item.properties.Title) : (item.componentName || "Card");
    applySmartFill(title, "#141A26", "text");
    card.appendChild(title);

    if (item.properties && item.properties.Subtitle) {
      const sub = figma.createText();
      sub.fontName = { family: "Inter", style: "Regular" };
      sub.fontSize = 11;
      sub.characters = String(item.properties.Subtitle);
      applySmartFill(sub, "#66738C", "muted");
      card.appendChild(sub);
    }
  }

  return card;
}

// ----------------------------------------------------------------------------
// Color Linking Utility: Link raw fills & strokes to library Variables / PaintStyles
// ----------------------------------------------------------------------------
async function handleLinkColors(options = {}) {
  initColorLibraryCache();
  const targetNodeId = options.nodeId;
  let targetNode = null;
  if (targetNodeId) {
    targetNode = await getNodeByIdSafe(targetNodeId);
  }
  if (!targetNode && figma.currentPage.selection.length > 0) {
    targetNode = figma.currentPage.selection[0];
  }
  if (!targetNode) {
    figma.ui.postMessage({ type: "link-colors-complete", success: false, error: "Vui lòng chọn một frame màn hình để chuẩn hóa màu." });
    return;
  }

  let updatedCount = 0;

  function isIllustrationOrIcon(node) {
    if (node.type === "VECTOR" || node.type === "BOOLEAN_OPERATION" || node.type === "STAR" || node.type === "ELLIPSE" || node.type === "LINE") {
      return true;
    }
    const nameLower = (node.name || "").toLowerCase();
    if (nameLower.includes("illustration") || nameLower.includes("pie chart dot") || nameLower.includes("chart dot")) {
      return true;
    }
    return false;
  }

  function traverse(node) {
    const isIllustration = isIllustrationOrIcon(node);

    // 1. Process Fills
    if ("fills" in node && Array.isArray(node.fills) && !isIllustration) {
      let changed = false;
      const newFills = node.fills.map(fill => {
        if (fill.type === "SOLID" && !node.fillStyleId) {
          if (fill.boundVariables && fill.boundVariables.color) {
            return fill;
          }
          const hint = node.type === "TEXT" ? "text" : (node.name || "");
          const match = findMatchingLibraryColor(fill.color, hint);
          if (match) {
            if (match.type === "variable") {
              try {
                const bound = figma.variables.setBoundVariableForPaint(fill, "color", match.variable);
                updatedCount++;
                changed = true;
                return bound;
              } catch (e) {}
            } else if (match.type === "paintStyle") {
              node.fillStyleId = match.style.id;
              updatedCount++;
            }
          }
        }
        return fill;
      });
      if (changed) {
        node.fills = newFills;
      }
    }

    // 2. Process Strokes
    if ("strokes" in node && Array.isArray(node.strokes) && !isIllustration) {
      let changed = false;
      const newStrokes = node.strokes.map(stroke => {
        if (stroke.type === "SOLID" && !node.strokeStyleId) {
          if (stroke.boundVariables && stroke.boundVariables.color) {
            return stroke;
          }
          const match = findMatchingLibraryColor(stroke.color, "border");
          if (match) {
            if (match.type === "variable") {
              try {
                const bound = figma.variables.setBoundVariableForPaint(stroke, "color", match.variable);
                updatedCount++;
                changed = true;
                return bound;
              } catch (e) {}
            } else if (match.type === "paintStyle") {
              node.strokeStyleId = match.style.id;
              updatedCount++;
            }
          }
        }
        return stroke;
      });
      if (changed) {
        node.strokes = newStrokes;
      }
    }

    if ("children" in node) {
      for (const child of node.children) {
        traverse(child);
      }
    }
  }

  traverse(targetNode);
  figma.ui.postMessage({
    type: "link-colors-complete",
    success: true,
    updatedCount,
    nodeName: targetNode.name
  });
}

// ----------------------------------------------------------------------------
// Message Dispatcher
// ----------------------------------------------------------------------------
figma.ui.onmessage = async (msg) => {
  if (msg.type === "scan-ui-kit") {
    await handleScanUiKit(msg.options || {});
  } else if (msg.type === "assemble-layout") {
    await handleAssembleLayout(msg.payload);
  } else if (msg.type === "link-colors") {
    await handleLinkColors(msg.options || {});
  } else if (msg.type === "resize") {
    if (typeof msg.width === "number" && typeof msg.height === "number") {
      figma.ui.resize(msg.width, msg.height);
    }
  } else if (msg.type === "close") {
    figma.closePlugin();
  }
};
