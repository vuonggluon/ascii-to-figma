// ============================================================================
// ORCA CORE: COMPONENT MATCHER (component-matcher.js)
// Maps parsed ASCII elements to indexed Figma UI Kit components and variants
// ============================================================================

export function matchComponents(parsedElements, registry = {}) {
  const registeredComponents = (registry && registry.components) ? registry.components : {};
  const matchedInstances = [];

  // Common synonym map to aid LLM / user shorthand
  const synonymMap = {
    "btn": "Button",
    "button": "Button",
    "input": "Input",
    "textfield": "Input",
    "search": "SearchBar",
    "card": "Card",
    "stats": "StatCard",
    "statcard": "StatCard",
    "navbar": "Navbar",
    "header": "Header",
    "avatar": "Avatar",
    "table": "DataTable",
    "badge": "Badge"
  };

  parsedElements.forEach(elem => {
    const rawTagLower = elem.rawTag.toLowerCase();
    let matchedDef = null;
    let canonicalName = elem.rawTag;

    // 1. Check exact match in registry
    if (registeredComponents[elem.rawTag]) {
      matchedDef = registeredComponents[elem.rawTag];
      canonicalName = elem.rawTag;
    } else {
      // 2. Check synonyms
      const mapped = synonymMap[rawTagLower];
      if (mapped && registeredComponents[mapped]) {
        matchedDef = registeredComponents[mapped];
        canonicalName = mapped;
      } else {
        // 3. Check case-insensitive partial match
        for (const [name, def] of Object.entries(registeredComponents)) {
          if (name.toLowerCase() === rawTagLower || name.toLowerCase().includes(rawTagLower)) {
            matchedDef = def;
            canonicalName = name;
            break;
          }
        }
      }
    }

    const instance = {
      componentName: canonicalName,
      componentKey: matchedDef ? matchedDef.key : null,
      nodeId: matchedDef ? matchedDef.id : null,
      x: elem.computedX,
      y: elem.computedY,
      width: matchedDef ? (matchedDef.defaultWidth || elem.computedWidth) : elem.computedWidth,
      height: matchedDef ? (matchedDef.defaultHeight || elem.computedHeight) : elem.computedHeight,
      properties: elem.props
    };

    // If component is a Component Set, select appropriate default variant
    if (matchedDef && matchedDef.variants) {
      instance.variant = {};
      for (const [varProp, varVals] of Object.entries(matchedDef.variants)) {
        instance.variant[varProp] = varVals[0]; // pick first default
      }
    }

    matchedInstances.push(instance);
  });

  return matchedInstances;
}
