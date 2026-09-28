#!/usr/bin/env node

// ============================================================================
// ASCII-TO-FIGMA CLI (bin/cli.js)
// Command Line Interface for ASCII-to-Figma UI Kit Compilation
// ============================================================================

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { processAsciiToOrca } from '../../core/index.js';

const args = process.argv.slice(2);
const command = args[0];

function printHelp() {
  console.log(`
📐 ASCII-TO-FIGMA CLI - Decoupled ASCII-to-Figma UI Kit Assembly Engine

SỬ DỤNG:
  ascii-to-figma compile <file.ascii> [flags]    Biên dịch wireframe ASCII thành Declarative JSON
  ascii-to-figma help                            Hiển thị hướng dẫn này

FLAGS:
  --registry, -r <file.json>                     Đường dẫn tệp ui-kit-registry.json
  --output, -o <file.json>                       Lưu kết quả JSON ra tệp
  --mcp                                          Xuất đoạn mã JavaScript cho Figma Remote MCP (use_figma)
  --width <number>                               Độ rộng viewport (mặc định: 1440)
  --height <number>                              Độ cao viewport (mặc định: 900)

VÍ DỤ:
  node packages/cli/bin/cli.js compile examples/dashboard.ascii --registry examples/sample-ui-kit-registry.json
  node packages/cli/bin/cli.js compile examples/dashboard.ascii -r examples/sample-ui-kit-registry.json --mcp
`);
}

if (!command || command === 'help' || command === '--help' || command === '-h') {
  printHelp();
  process.exit(0);
}

if (command === 'compile') {
  const asciiPath = args[1];
  if (!asciiPath) {
    console.error('❌ Lỗi: Thiếu đường dẫn tệp ASCII wireframe!');
    printHelp();
    process.exit(1);
  }

  if (!fs.existsSync(asciiPath)) {
    console.error(`❌ Lỗi: Không tìm thấy tệp: ${asciiPath}`);
    process.exit(1);
  }

  const asciiContent = fs.readFileSync(asciiPath, 'utf8');

  // Parse flags
  let registryPath = null;
  let outputPath = null;
  let exportMcp = false;
  let width = 1440;
  let height = 900;

  for (let i = 2; i < args.length; i++) {
    if (args[i] === '--registry' || args[i] === '-r') {
      registryPath = args[++i];
    } else if (args[i] === '--output' || args[i] === '-o') {
      outputPath = args[++i];
    } else if (args[i] === '--mcp') {
      exportMcp = true;
    } else if (args[i] === '--width') {
      width = parseInt(args[++i], 10);
    } else if (args[i] === '--height') {
      height = parseInt(args[++i], 10);
    }
  }

  let registry = {};
  if (registryPath && fs.existsSync(registryPath)) {
    try {
      registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      console.log(`📦 Đã nạp UI Kit Registry từ: ${registryPath} (${Object.keys(registry.components || {}).length} components)`);
    } catch (e) {
      console.warn(`⚠️ Cảnh báo: Lỗi đọc tệp registry, dùng fallback matching (${e.message})`);
    }
  }

  const result = processAsciiToOrca(asciiContent, registry, {
    targetWidth: width,
    targetHeight: height,
    name: path.basename(asciiPath, path.extname(asciiPath))
  });

  console.log(`\n✅ Đã trích xuất thành công: ${result.instances.length} components từ lưới ASCII!`);
  console.log(`📏 Kích thước Canvas: ${result.orcaJson.screen.width}x${result.orcaJson.screen.height}px (layoutMode: NONE - Tọa độ Tuyệt đối)`);

  if (exportMcp) {
    console.log(`\n================ SCRIPT CHO FIGMA REMOTE MCP (use_figma) ================`);
    console.log(result.mcpScript);
    console.log(`=========================================================================\n`);
  } else {
    const formattedJson = JSON.stringify(result.orcaJson, null, 2);
    if (outputPath) {
      fs.writeFileSync(outputPath, formattedJson, 'utf8');
      console.log(`💾 Đã lưu kết quả Declarative Layout JSON vào: ${outputPath}`);
    } else {
      console.log(`\n================ DECLARATIVE LAYOUT JSON ================`);
      console.log(formattedJson);
      console.log(`=========================================================\n`);
      console.log(`💡 Mẹo: Dùng cờ --output <file.json> để lưu hoặc --mcp để lấy script MCP!`);
    }
  }

} else {
  console.error(`❌ Lệnh không hợp lệ: ${command}`);
  printHelp();
  process.exit(1);
}
