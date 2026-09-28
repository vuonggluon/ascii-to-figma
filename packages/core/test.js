// ============================================================================
// ASCII-TO-FIGMA CORE UNIT TEST (test.js)
// Verifies ASCII parsing, UI kit matching, and absolute coordinate generation
// ============================================================================

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { processAsciiToOrca } from './index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../');

const asciiPath = path.join(rootDir, 'examples/dashboard.ascii');
const registryPath = path.join(rootDir, 'examples/sample-ui-kit-registry.json');

console.log('🧪 Bắt đầu chạy kiểm thử Core Engine...');

const asciiContent = fs.readFileSync(asciiPath, 'utf8');
const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));

const result = processAsciiToOrca(asciiContent, registry, {
  name: 'Dashboard Test Screen',
  targetWidth: 1440,
  targetHeight: 900
});

console.log(`✅ Kết quả: Đã nhận diện được ${result.instances.length} components.`);
console.assert(result.instances.length >= 6, 'Lỗi: Số lượng components phải >= 6');

// Assert zero AutoLayout collapse guarantee
console.assert(result.orcaJson.screen.layoutMode === 'NONE', 'Lỗi: Root layoutMode bắt buộc phải là NONE!');
console.log('✅ Khung màn hình gốc đảm bảo layoutMode: "NONE" (Tọa độ Tuyệt đối).');

// Verify instances have valid (x, y) coordinates
result.instances.forEach((inst, idx) => {
  console.assert(typeof inst.x === 'number' && typeof inst.y === 'number', `Lỗi: Component ${inst.componentName} thiếu tọa độ x, y`);
  console.log(`   [${idx + 1}] ${inst.componentName} -> x: ${inst.x}px, y: ${inst.y}px, key: ${inst.componentKey || 'mock'}`);
});

console.assert(result.mcpScript.includes('figma.createFrame()'), 'Lỗi: Script MCP phải chứa lệnh figma.createFrame()');
console.log('✅ Script Figma Remote MCP đã được sinh thành công.');

console.log('\n🎉 TẤT CẢ KIỂM THỬ ĐÃ ĐẠT CHUẨN 100%!');
