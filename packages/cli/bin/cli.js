#!/usr/bin/env node

// ============================================================================
// ASCII-TO-FIGMA CLI (bin/cli.js)
// Agent-facing commands. Output is short by default; --json prints one line of
// minified JSON (exit code 1 when "ok" is false) for agents to parse cheaply.
// ============================================================================

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { compileToMcpScript, validateLayout, compactRegistry, renderAscii } from '../../core/index.js';
import { searchTextStyles, describeTextStyle } from '../../core/registry-tools.js';
import {
  loadRegistry,
  applyOverrides,
  compileAscii,
  pushLayout,
  pushAscii,
  updateNodes,
  linkScreens,
  inspectNode,
  connectScreens,
  readScreen,
  snapshotScreen,
  colorsOfScreen,
  listTexts,
  scanUiKit,
  readTokens,
  openFiles,
  removeNode,
  moveScreens,
  setTextStyles,
  DEFAULT_REGISTRY_FILE,
  listScreens,
  deleteScreen,
  searchComponents
} from '../../core/commands.js';

const REFERENCE_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../docs/agent-reference.md');
const args = process.argv.slice(2);
const command = args[0];

function printHelp() {
  console.log(`ascii-to-figma — ASCII wireframe → Figma (UI Kit components)

Figma (cần \`npm run bridge\` + plugin đang mở):
  scan [--scope all|page|selection] [--merge]   Quét UI Kit của file đang mở → ./ui-kit-registry.json (làm đầu tiên);
                                  --merge: giữ registry hiện có, chỉ thêm/thay component vừa quét (vd. component tự dựng)
  push <file.ascii|file.json|->   Dựng/cập nhật màn hình. ASCII được biên dịch trước (--overrides, -r)
  update <screen> <nodeKey> [prop=giá trị ...] [text.<layer>=chữ ...] [--text T] [--patch JSON]   Sửa vài node theo key
  update <screen> --set '[{"key":"...", ...}]'
  pull [screen|nodeId] [--format ascii|json] [--keys] [--compact] [-o file]   Đọc màn hình về
  snapshot [screen|nodeId] [-o file.png] [--scale N]   Chụp màn hình ra PNG để xem kết quả
  colors [screen|nodeId] [--link]   Đếm layer dùng Paint Style / Variable / màu raw của một màn; --link: liên kết màu raw với Paint Style của thư viện
  text-styles <styles.json>       Tạo / cập nhật Text Style local từ danh sách [{ name, family, style, size, lineHeight }] (font phải có trong file)
  move <positions.json>           Dời nhiều màn theo key: [{ key, x, y }] (đổi bố cục canvas, không dựng lại)
  remove <nodeId>                 Xoá một node ngoài cùng trên trang (dọn phần sót của lần dựng lỗi)
  files                           Các file Figma đang mở plugin (dùng tên này cho --file / A2F_FILE)
  tokens [-o file] [--pages "A,B"] [--no-survey]   Token của file đang mở → ./ui-kit-tokens.json: Variables (mọi mode), Paint/Text/Effect/Grid Style, font,
                                  và khảo sát màu / bo góc / khoảng cách / bóng / chữ đang dùng trên từng trang (cho DS vẽ bằng swatch, không có Variables)
  connect <connectors.json>       Dây nối tĩnh: nhân bản một connector có sẵn trong file (template) giữa các node như lệnh link; chạy lại được
  inspect [nodeId] [--depth N] [--detail]   Mô tả một node bất kỳ (kiểu, toạ độ, chi tiết connector/text); bỏ nodeId = node đang chọn;
                                  --detail: cả diện mạo (màu + tên Style, viền, bo góc, auto layout, bóng, text style, thuộc tính instance) để học từ màn đã xong
  link <links.json|JSON>          Gắn prototype: tương tác chạm → màn khác, hyperlink trong text, điểm bắt đầu flow (chạy lại được)
  texts <screen> <nodeKey>        Các text layer của 1 component trên màn hình (đường dẫn cho text.<layer>)
  screens [delete <key>]          Liệt kê / xoá màn hình do công cụ quản lý

Offline:
  search <từ khoá> [-r registry] [--limit N] [--icons]   Tìm component trong registry
  styles [từ khoá]                                       Text style của file (tên dùng cho "textStyle")
  compile <file.ascii> [-o file.json] [--mcp]            ASCII → layout JSON
  preview <layout.json> [--keys] [--compact]             Layout JSON → ASCII
  validate <layout.json>                                 Kiểm tra layout JSON
  registry compact <registry.json> [-o file]             Danh sách component rút gọn
  spec [ascii|json|sizing|edit|commands]                 Tài liệu cú pháp cho Agent

Cờ chung: --file <tên file Figma> (hoặc env A2F_FILE: bắt buộc khi có nhiều plugin mở cùng lúc), --json (1 dòng JSON), -r/--registry <file> (mặc định ./ui-kit-registry.json nếu có),
  --overrides <JSON|file>, --name, --key, --schema v1|v2, --width, --height, --no-wait, --timeout <giây>`);
}

const VALUE_FLAGS = {
  '--registry': 'registry', '-r': 'registry', '--output': 'output', '-o': 'output', '--schema': 'schema',
  '--name': 'name', '--key': 'key', '--width': 'width', '--height': 'height', '--ascii': 'ascii',
  '--overrides': 'overrides', '--timeout': 'timeout', '--text': 'text', '--patch': 'patch', '--set': 'set',
  '--format': 'format', '--limit': 'limit', '--scale': 'scale', '--scope': 'scope', '--depth': 'depth', '--pages': 'pages', '--file': 'file'
};
const BOOLEAN_FLAGS = {
  '--mcp': 'mcp', '--json': 'json', '--no-wait': 'noWait', '--keys': 'keys', '--compact': 'compact',
  '--icons': 'icons', '--include-icons': 'icons', '--include-private': 'includePrivate', '--merge': 'merge', '--no-survey': 'noSurvey', '--detail': 'detail', '--link': 'link'
};

let flags = { _: [], json: args.includes('--json') };

function fail(message, extra = {}) {
  if (flags.json) console.log(JSON.stringify({ ok: false, error: message, ...extra }));
  else console.error(`✗ ${message}`);
  process.exit(1);
}

function parseFlags(list) {
  const parsed = { _: [] };
  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    if (VALUE_FLAGS[arg]) {
      if (i + 1 >= list.length) fail(`Thiếu giá trị cho ${arg}`);
      parsed[VALUE_FLAGS[arg]] = list[++i];
    } else if (BOOLEAN_FLAGS[arg]) {
      parsed[BOOLEAN_FLAGS[arg]] = true;
    } else if (arg.startsWith('--')) {
      fail(`Cờ không hợp lệ: ${arg}`);
    } else {
      parsed._.push(arg);
    }
  }
  for (const key of ['width', 'height', 'timeout', 'limit', 'scale']) {
    if (parsed[key] !== undefined) {
      parsed[key] = Number(parsed[key]);
      if (!(parsed[key] > 0)) fail(`--${key} phải là số > 0`);
    }
  }
  return parsed;
}

function readInput(file, label) {
  if (!file) fail(`Thiếu ${label}`);
  if (file === '-') return fs.readFileSync(0, 'utf8');
  if (!fs.existsSync(file)) fail(`Không tìm thấy tệp: ${file}`);
  return fs.readFileSync(file, 'utf8');
}

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch (e) {
    fail(`${label} không phải JSON hợp lệ (${e.message})`);
  }
}

// Inline JSON ("{...}" / "[...]") or a file path
function parseJsonArg(value, label) {
  if (value === undefined) return undefined;
  return parseJson(/^\s*[\[{]/.test(value) ? value : readInput(value, label), label);
}

const NO_REGISTRY = `Chưa có ${DEFAULT_REGISTRY_FILE} trong ${process.cwd()} — quét UI Kit trước: \`a2f scan\` (cần \`npm run bridge\` + plugin đang mở trong file Figma), hoặc chỉ định -r <registry.json>`;

// Tags only resolve to real components through the registry: without one, every component would be a placeholder
function requireRegistry() {
  let loaded;
  try {
    loaded = loadRegistry(flags.registry);
  } catch (e) {
    fail(e.message);
  }
  if (!loaded.file) fail(NO_REGISTRY);
  return loaded.registry;
}

const bridgeOptions = () => ({ timeoutSec: flags.timeout || 60, file: flags.file || process.env.A2F_FILE || undefined });
const baseName = file => (file && file !== '-' ? path.basename(file, path.extname(file)) : undefined);

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------
function changesText(changes = {}) {
  return `tạo ${changes.created || 0} · cập nhật ${changes.updated || 0} · xoá ${changes.removed || 0}${changes.kept ? ` · giữ ${changes.kept} layer tay` : ''}`;
}

function report(result, humanLines = []) {
  if (flags.json) {
    console.log(JSON.stringify(result));
  } else {
    for (const line of humanLines) console.log(line);
    for (const error of result.errors || []) console.log(`✗ ${error}`);
    if (result.error) console.log(`✗ ${result.error}`);
    if (result.notFound) console.log(`✗ Không tìm thấy key: ${result.notFound.join(', ')}`);
    for (const warning of result.warnings || []) console.log(`! ${warning}`);
    for (const note of result.jsonOnly || []) console.log(`~ ${note}`);
  }
  if (!result.ok) process.exitCode = 1;
}

function reportRender(result) {
  if (!result.ok) return report(result);
  if (result.queued !== undefined) return report(result, [`OK đã gửi${result.queued ? ' (chờ plugin mở)' : ''} — requestId ${result.requestId}`]);
  const counts = [result.components ? `${result.components} component` : '', result.placeholders ? `${result.placeholders} placeholder` : '']
    .filter(Boolean)
    .join(' · ');
  report(result, [`OK ${result.screen} — ${changesText(result.changes)}${counts ? ` · ${counts}` : ''}`]);
}

async function guard(run) {
  try {
    await run();
  } catch (e) {
    fail(e.message);
  }
}

// ---------------------------------------------------------------------------
// Figma commands (through the Live Bridge)
// ---------------------------------------------------------------------------
async function runPush() {
  const file = flags._[0];
  const text = readInput(file, 'tệp layout (.json / .ascii / -)');
  const isJson = /\.json$/i.test(file) || (file === '-' && /^\s*\{/.test(text));
  const options = { ...bridgeOptions(), wait: !flags.noWait, overrides: parseJsonArg(flags.overrides, '--overrides') };

  if (isJson) {
    let layout = parseJson(text, file);
    if (options.overrides) {
      const applied = applyOverrides(layout, options.overrides);
      if (applied.errors.length) return report({ ok: false, errors: applied.errors });
      layout = applied.layout;
    }
    // Optional for JSON: text styles named in the layout get their key (library files)
    let registry;
    try {
      registry = loadRegistry(flags.registry).registry;
    } catch (e) {
      registry = undefined;
    }
    return reportRender(await pushLayout(layout, { ...options, registry }));
  }

  reportRender(await pushAscii(text, {
    ...options,
    registry: requireRegistry(),
    name: flags.name,
    key: flags.key,
    schema: flags.schema,
    width: flags.width,
    height: flags.height,
    defaultName: baseName(file)
  }));
}

async function runUpdate() {
  const [screen, nodeKey, ...pairs] = flags._;
  if (!screen) fail('Thiếu key màn hình: update <screen> <nodeKey> prop=giá trị ...');
  let set = parseJsonArg(flags.set, '--set');
  if (!set) {
    if (!nodeKey) fail('Thiếu key node (hoặc dùng --set JSON)');
    const entry = { key: nodeKey };
    for (const pair of pairs) {
      const eq = pair.indexOf('=');
      if (eq <= 0) fail(`"${pair}" không đúng dạng prop=giá trị`);
      const name = pair.slice(0, eq);
      const bucket = name.startsWith('text.') ? 'texts' : 'properties';
      entry[bucket] = entry[bucket] || {};
      entry[bucket][bucket === 'texts' ? name.slice(5) : name] = pair.slice(eq + 1);
    }
    if (flags.text !== undefined) entry.text = flags.text;
    Object.assign(entry, parseJsonArg(flags.patch, '--patch') || {});
    set = [entry];
  }
  let registry;
  try {
    registry = loadRegistry(flags.registry).registry;
  } catch (e) {
    registry = undefined; // optional: only used to link library Paint Styles
  }
  const result = await updateNodes(screen, Array.isArray(set) ? set : [set], { ...bridgeOptions(), registry });
  if (result.ok && !result.screen) result.screen = screen;
  reportRender(result);
}

async function runPull() {
  const result = await readScreen(flags._[0], {
    ...bridgeOptions(),
    format: flags.format === 'json' ? 'json' : 'ascii',
    showKeys: flags.keys,
    compact: flags.compact,
    width: flags.width
  });
  if (!result.ok) return report(result);

  const content = result.layout ? JSON.stringify(result.layout, null, flags.output ? 2 : 0) : result.ascii;
  if (flags.output) fs.writeFileSync(flags.output, `${content}\n`, 'utf8');
  if (flags.ascii) {
    const ascii = result.ascii || renderAscii(result.layout, { showKeys: flags.keys }).ascii;
    fs.writeFileSync(flags.ascii, `${ascii}\n`, 'utf8');
  }
  if (flags.json) return report(flags.output ? { ok: true, screen: result.screen, file: flags.output, warnings: result.warnings } : result);
  if (!flags.output) console.log(content);
  report({ ...result, ok: true }, flags.output ? [`OK ${result.screen} → ${flags.output}`] : []);
}

async function runLink() {
  const file = flags._[0];
  if (!file) fail('Thiếu file: link <links.json> (links, hyperlinks, starts)');
  const spec = parseJsonArg(file, 'link');
  const result = await linkScreens(spec, bridgeOptions());
  const line = result.ok ? [`OK ${result.links} liên kết, ${result.hyperlinks} hyperlink, ${result.starts} điểm bắt đầu flow (đã xoá ${result.cleared} cũ, thiếu ${result.missing})`] : [];
  report(result, line);
}

async function runConnect() {
  const file = flags._[0];
  if (!file) fail('Thiếu file: connect <connectors.json> ({ template, connectors })');
  const result = await connectScreens(parseJsonArg(file, 'connect'), bridgeOptions());
  report(result, result.ok ? [`OK ${result.connectors} dây nối (đã xoá ${result.cleared} cũ, thiếu ${result.missing})`] : []);
}

async function runInspect() {
  const result = await inspectNode(flags._[0], { ...bridgeOptions(), depth: flags.depth, detail: flags.detail });
  console.log(JSON.stringify(result.ok ? { editor: result.editor, api: result.api, node: result.node } : result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

async function runSnapshot() {
  const result = await snapshotScreen(flags._[0], { ...bridgeOptions(), output: flags.output, scale: flags.scale });
  report(result, result.ok ? [`OK ${result.screen} → ${result.file} (${result.width}×${result.height})`] : []);
}

async function runColors() {
  let registry;
  if (flags.link) {
    try { registry = loadRegistry(flags.registry).registry; } catch (e) { registry = undefined; } // optional: Paint Styles come from the registry
  }
  const result = await colorsOfScreen(flags._[0], { ...bridgeOptions(), registry, link: Boolean(flags.link) });
  if (!result.ok) return report(result);
  const r = result.report || {};
  report(result, [`${result.screen}: ${r.uiRawCount ?? '?'} layer còn màu raw · ${r.boundVarLayersCount ?? 0} gắn Variable · ${r.styledLayersCount ?? 0} dùng Paint Style${result.linked !== undefined ? ` · vừa liên kết ${result.linked} màu` : ''}`]);
}

async function runTextStyles() {
  const file = flags._[0];
  if (!file) fail('Thiếu file: text-styles <styles.json> ([{ name, family, style, size, lineHeight }] hoặc { styles: [...] })');
  const data = parseJsonArg(file, 'text-styles');
  const result = await setTextStyles(Array.isArray(data) ? data : data.styles, bridgeOptions());
  report(result, result.ok ? [`OK tạo ${result.created.length}, cập nhật ${result.updated.length} Text Style`] : []);
}

async function runMove() {
  const file = flags._[0];
  if (!file) fail('Thiếu file: move <positions.json> ({ positions: [{ key, x, y }] } hoặc mảng)');
  const data = parseJsonArg(file, 'move');
  const result = await moveScreens(Array.isArray(data) ? data : data.positions, bridgeOptions());
  report(result, result.ok ? [`OK đã dời ${result.moved} màn${result.missing ? `, thiếu ${result.missing}` : ''}`] : []);
}

async function runRemove() {
  if (!flags._[0]) fail('Thiếu id node: remove <nodeId> (node nằm ngoài cùng trên trang)');
  const result = await removeNode(flags._[0], bridgeOptions());
  report(result, result.ok ? [`OK đã xoá ${result.removed.type} "${result.removed.name}" (${result.removed.id})`] : []);
}

async function runFiles() {
  const result = await openFiles(bridgeOptions());
  report(result, result.ok ? (result.files.length ? result.files.map(f => `  ${f || '(plugin cũ, chưa báo tên file)'}`) : ['  (chưa có plugin nào mở)']) : []);
}

async function runTokens() {
  const pages = flags.pages ? flags.pages.split(',').map(name => name.trim()).filter(Boolean) : undefined;
  const result = await readTokens({ ...bridgeOptions(), output: flags.output, pages, survey: !flags.noSurvey });
  const lines = result.ok ? [
    `OK ${result.figmaFile} → ${result.file}`,
    `  ${result.variables} Variable · ${result.textStyles} Text Style · ${result.paintStyles} Paint Style · ${result.effectStyles} Effect Style · ${result.gridStyles} Grid Style`,
    ...result.collections.map(c => `  collection: ${c}`),
    ...result.fonts.map(f => `  font: ${f}`),
    ...result.pages.map(p => `  trang ${p}`)
  ] : [];
  report(result, lines);
}

async function runScan() {
  const result = await scanUiKit({ scope: flags.scope || 'all', timeoutSec: flags.timeout || 300, merge: Boolean(flags.merge), registryFile: flags.registry, file: flags.file || process.env.A2F_FILE || undefined });
  const merged = result.merged ? ` (gộp: +${result.merged.added}, thay ${result.merged.replaced}, bỏ ${result.merged.removed})` : '';
  report(result, result.ok ? [`OK ${result.components} component (${result.pages ?? '?'} trang)${merged} → ${result.file}`] : []);
}

async function runTexts() {
  const [screen, nodeKey] = flags._;
  if (!screen || !nodeKey) fail('Thiếu tham số: texts <screen> <nodeKey>');
  const result = await listTexts(screen, nodeKey, bridgeOptions());
  const lines = result.ok ? result.texts.map(t => `${t.hidden ? '(ẩn) ' : ''}text.${t.path}: ${t.text.replace(/\s+/g, ' ')}`) : [];
  report(result, lines);
}

async function runScreens() {
  const [sub, key] = flags._;
  if (sub && sub !== 'delete') fail(`Lệnh screens không hợp lệ: ${sub}`);
  if (sub === 'delete') {
    if (!key) fail('Thiếu key: screens delete <key>');
    const result = await deleteScreen(key, bridgeOptions());
    return report(result, result.ok ? [`OK đã xoá ${result.deleted} (${result.name})`] : []);
  }
  const result = await listScreens(bridgeOptions());
  const lines = result.ok ? (result.screens.length ? result.screens.map(s => `${s.key}  ${s.name}  [${s.page}]`) : ['(chưa có màn hình nào)']) : [];
  report(result, lines);
}

// ---------------------------------------------------------------------------
// Offline commands
// ---------------------------------------------------------------------------
function runSearch() {
  const query = flags._.join(' ');
  if (!query) fail('Thiếu từ khoá: search <từ khoá>');
  const result = searchComponents(requireRegistry(), query, { limit: flags.limit || 10, includeIcons: flags.icons });
  report(result, result.results.length ? result.results : ['(không có component phù hợp)']);
}

function runStyles() {
  const registry = requireRegistry();
  if (!registry.textStyles) fail('Registry chưa có text style — quét lại: `a2f scan` (hoặc `a2f scan --scope page --merge`)');
  const styles = searchTextStyles(registry, flags._.join(' '));
  report({ ok: true, count: styles.length, textStyles: styles.map(s => ({ name: s.name, font: `${s.fontFamily} ${s.fontStyle}`, size: s.fontSize, lineHeight: s.lineHeight })) },
    styles.length ? styles.map(describeTextStyle) : ['(không có text style phù hợp)']);
}

function runCompile() {
  const file = flags._[0];
  const compiled = compileAscii(readInput(file, 'tệp ASCII'), {
    registry: requireRegistry(),
    overrides: parseJsonArg(flags.overrides, '--overrides'),
    name: flags.name,
    key: flags.key,
    schema: flags.schema,
    width: flags.width,
    height: flags.height,
    defaultName: baseName(file)
  });
  if (compiled.errors.length) return report({ ok: false, errors: compiled.errors, warnings: compiled.warnings });

  const output = flags.mcp ? compileToMcpScript(compiled.layout) : JSON.stringify(compiled.layout, null, flags.json ? 0 : 2);
  if (flags.output) {
    fs.writeFileSync(flags.output, `${output}\n`, 'utf8');
    report({ ok: true, file: flags.output, ...(compiled.warnings.length ? { warnings: compiled.warnings } : {}) }, [`OK → ${flags.output}`]);
  } else {
    console.log(output);
    if (!flags.json) for (const warning of compiled.warnings) console.error(`! ${warning}`);
  }
}

function runPreview() {
  const layout = parseJson(readInput(flags._[0], 'layout JSON'), flags._[0]);
  const { ascii, warnings } = renderAscii(layout, { width: flags.width || 100, compact: flags.compact, showKeys: flags.keys });
  if (flags.output) fs.writeFileSync(flags.output, `${ascii}\n`, 'utf8');
  if (flags.json) return report({ ok: true, ...(flags.output ? { file: flags.output } : { ascii }), ...(warnings.length ? { jsonOnly: warnings } : {}) });
  if (!flags.output) console.log(ascii);
  for (const warning of warnings) console.error(`~ ${warning}`);
}

function runValidate() {
  const validation = validateLayout(parseJson(readInput(flags._[0], 'layout JSON'), flags._[0]));
  report(
    { ok: validation.valid, schema: validation.schema, errors: validation.errors, warnings: validation.warnings },
    validation.valid ? [`OK layout hợp lệ (schema ${validation.schema})`] : []
  );
}

function runRegistry() {
  const [sub, registryPath] = flags._;
  if (sub !== 'compact') fail(`Lệnh registry không hợp lệ: ${sub || '(trống)'} — dùng "registry compact <registry.json>"`);
  const registry = parseJson(readInput(registryPath, 'registry'), registryPath);
  const text = compactRegistry(registry, { includeIcons: flags.icons, includePrivate: flags.includePrivate });
  if (flags.output) {
    fs.writeFileSync(flags.output, `${text}\n`, 'utf8');
    console.error(`OK → ${flags.output}`);
  } else {
    console.log(text);
  }
}

// Reference for agents, split by "## <topic> · ..." headings so one topic can be loaded alone
function runSpec() {
  const text = fs.readFileSync(REFERENCE_FILE, 'utf8');
  const topic = (flags._[0] || '').toLowerCase();
  if (!topic) return console.log(text.trim());
  const sections = text.split(/^(?=## )/m).filter(s => s.startsWith('## '));
  const section = sections.find(s => s.toLowerCase().startsWith(`## ${topic}`));
  if (!section) fail(`Không có mục "${topic}". Có: ${sections.map(s => s.slice(3).split(' ')[0]).join(', ')}`);
  console.log(section.trim());
}

// ---------------------------------------------------------------------------
if (!command || command === 'help' || command === '--help' || command === '-h') {
  printHelp();
} else {
  flags = parseFlags(args.slice(1));
  if (command === 'push') await guard(runPush);
  else if (command === 'update') await guard(runUpdate);
  else if (command === 'pull') await guard(runPull);
  else if (command === 'snapshot') await guard(runSnapshot);
  else if (command === 'colors') await guard(runColors);
  else if (command === 'link') await guard(runLink);
  else if (command === 'inspect') await guard(runInspect);
  else if (command === 'connect') await guard(runConnect);
  else if (command === 'texts') await guard(runTexts);
  else if (command === 'scan') await guard(runScan);
  else if (command === 'tokens') await guard(runTokens);
  else if (command === 'files') await guard(runFiles);
  else if (command === 'remove') await guard(runRemove);
  else if (command === 'move') await guard(runMove);
  else if (command === 'text-styles') await guard(runTextStyles);
  else if (command === 'screens') await guard(runScreens);
  else if (command === 'search') runSearch();
  else if (command === 'styles') runStyles();
  else if (command === 'compile') runCompile();
  else if (command === 'preview') runPreview();
  else if (command === 'validate') runValidate();
  else if (command === 'registry') runRegistry();
  else if (command === 'spec') runSpec();
  else {
    printHelp();
    fail(`Lệnh không hợp lệ: ${command}`);
  }
}
