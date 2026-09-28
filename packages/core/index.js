export { parseAscii } from './ascii-parser.js';
export { matchComponents } from './component-matcher.js';
export { compileToOrcaJson, compileToMcpScript } from './generator.js';

import { parseAscii } from './ascii-parser.js';
import { matchComponents } from './component-matcher.js';
import { compileToOrcaJson, compileToMcpScript } from './generator.js';

export function processAsciiToOrca(asciiText, registry = {}, options = {}) {
  const parsed = parseAscii(asciiText, options);
  const instances = matchComponents(parsed.elements, registry);
  const orcaJson = compileToOrcaJson(parsed, instances, options);
  const mcpScript = compileToMcpScript(orcaJson);

  return {
    parsed,
    instances,
    orcaJson,
    mcpScript
  };
}
