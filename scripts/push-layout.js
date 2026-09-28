#!/usr/bin/env node
// ============================================================================
// PUSH LAYOUT TO FIGMA VIA LIVE BRIDGE
// Usage: node scripts/push-layout.js [path-to-layout.json]
// ============================================================================

import fs from "fs";
import { pushLayoutToBridge, DEFAULT_BRIDGE_PORT } from "../packages/core/bridge-server.js";

const filePath = process.argv[2] || "layout-v2.json";

if (!fs.existsSync(filePath)) {
  console.error(`❌ File not found: ${filePath}`);
  process.exit(1);
}

try {
  const content = fs.readFileSync(filePath, "utf-8");
  const layout = JSON.parse(content);
  console.log(`📤 Pushing layout "${layout.screen?.name || 'Screen'}" to Figma via Live Bridge (port ${DEFAULT_BRIDGE_PORT})...`);

  const result = await pushLayoutToBridge(layout);
  if (result.success) {
    console.log(`✅ Success: ${result.message}`);
  } else {
    console.warn(`⚠️ Warning: ${result.error}`);
    console.log(`💡 Mẹo: Hãy mở Plugin "ASCII to Figma" trên ứng dụng Figma để Live Bridge tự động kết nối và nhận lệnh!`);
  }
} catch (err) {
  console.error(`❌ Error: ${err.message}`);
  process.exit(1);
}
