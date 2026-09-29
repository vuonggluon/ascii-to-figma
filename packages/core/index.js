export { parseAscii, parseTagProps } from './ascii-parser.js';
export { matchComponent, matchComponents } from './component-matcher.js';
export { compileToLayoutV1, compileToLayoutV2, compileToMcpScript } from './generator.js';
export { renderAscii } from './ascii-renderer.js';
export { validateLayout } from './validator.js';
export { assignKeys, explicitKeyMask, slugKey } from './keys.js';
export { compactRegistry, isIconLikeEntry, isPrivateComponentName } from './registry-tools.js';

import { parseAscii } from './ascii-parser.js';
import { matchComponents } from './component-matcher.js';
import { compileToLayoutV1, compileToLayoutV2 } from './generator.js';
import { validateLayout } from './validator.js';

// ASCII wireframe → Declarative Layout JSON (schema v2.0 by default, v1.0 with options.schema = "1.0")
export function processAscii(asciiText, registry = {}, options = {}) {
  const parsed = parseAscii(asciiText);
  const matches = matchComponents(parsed.elements, registry);
  const schema = String(options.schema || "2.0").replace(/^v/i, "");
  const layout = schema.startsWith("1") ? compileToLayoutV1(parsed, matches, options) : compileToLayoutV2(parsed, matches, options);

  const warnings = [
    ...parsed.warnings,
    ...matches
      .filter(m => !m.matched)
      .map(m => {
        const hint = m.candidates.length ? ` (gần giống: ${m.candidates.join(", ")})` : "";
        return `[${m.element.rawTag}] dòng ${m.element.rowIndex + 1}: không có trong registry → plugin sẽ dựng placeholder${hint}`;
      })
  ];

  return { parsed, matches, layout, validation: validateLayout(layout), warnings };
}
