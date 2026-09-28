// ============================================================================
// ORCA CORE: ASCII PARSER (ascii-parser.js)
// Extracts 2D spatial bounding boxes and semantic component tags from ASCII text
// ============================================================================

export function parseAscii(asciiText, options = {}) {
  const targetWidth = options.targetWidth || 1440;
  const targetHeight = options.targetHeight || 900;
  const paddingX = options.paddingX || 40;
  const paddingTop = options.paddingTop || 40;

  const rawLines = asciiText.split(/\r?\n/);
  // Filter out completely empty leading/trailing lines
  const lines = rawLines.filter((l, idx) => l.trim().length > 0 || (idx > 0 && idx < rawLines.length - 1));

  if (lines.length === 0) {
    return { screen: { width: targetWidth, height: targetHeight }, elements: [] };
  }

  // Calculate max column width of the ASCII diagram
  let maxCols = 1;
  lines.forEach(l => {
    if (l.length > maxCols) maxCols = l.length;
  });

  const availableWidth = targetWidth - (paddingX * 2);
  const colRatio = availableWidth / maxCols;
  const rowRatio = Math.max(28, Math.floor((targetHeight - paddingTop * 2) / Math.max(lines.length, 25)));

  const elements = [];

  // Pass 1: Extract inline Bracketed tags [ComponentName: Value / Text]
  lines.forEach((line, rowIndex) => {
    const bracketRegex = /\[([a-zA-Z0-9_\-\s]+)(?::\s*([^\]]+))?\]/g;
    let match;
    while ((match = bracketRegex.exec(line)) !== null) {
      const rawTag = match[1].trim();
      const rawVal = match[2] ? match[2].trim() : "";
      const startCol = match.index;
      const endCol = match.index + match[0].length;
      const colSpan = endCol - startCol;

      // Extract key-value props if format is "Title: X | Value: Y"
      const props = {};
      if (rawVal.includes("|")) {
        const parts = rawVal.split("|");
        parts.forEach(p => {
          if (p.includes(":")) {
            const [k, v] = p.split(":");
            props[k.trim()] = v.trim();
          } else {
            props["Text"] = p.trim();
          }
        });
      } else if (rawVal) {
        props["Label"] = rawVal;
        props["Title"] = rawVal;
      } else {
        props["Label"] = rawTag;
      }

      elements.push({
        rawTag: rawTag,
        rawVal: rawVal,
        startCol,
        endCol,
        rowIndex,
        props,
        computedX: Math.round(paddingX + (startCol * colRatio)),
        computedY: Math.round(paddingTop + (rowIndex * rowRatio)),
        computedWidth: Math.max(120, Math.round(colSpan * colRatio)),
        computedHeight: Math.max(48, Math.round(rowRatio * 1.5))
      });
    }
  });

  return {
    screen: {
      width: targetWidth,
      height: Math.max(targetHeight, Math.round(paddingTop * 2 + lines.length * rowRatio)),
      maxCols,
      rowCount: lines.length
    },
    elements
  };
}
