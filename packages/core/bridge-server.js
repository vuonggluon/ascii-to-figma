// ============================================================================
// ASCII-TO-FIGMA LIVE BRIDGE SERVER (bridge-server.js)
// Zero-dependency HTTP + SSE bridge between AI Agent / CLI and the Figma plugin.
//
// Security model (the bridge can rewrite frames on the designer's canvas):
//   - listens on loopback only: 127.0.0.1 and ::1 ("localhost" for the plugin), never the LAN;
//   - browser requests are accepted only from the plugin iframe (Origin "null")
//     or figma.com — any other web page gets 403;
//   - agent endpoints (/render, /scan, GET /registry, GET /status, /result)
//     require the token stored in .bridge-token (or env BRIDGE_TOKEN);
//   - request bodies are size-limited and layouts are validated before dispatch.
// ============================================================================

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import { validateLayout } from "./validator.js";
import {
  DEFAULT_BRIDGE_HOST,
  DEFAULT_BRIDGE_PORT,
  DEFAULT_TOKEN_FILE,
  bridgePort,
  readBridgeToken
} from "./bridge-client.js";

export { DEFAULT_BRIDGE_PORT, DEFAULT_BRIDGE_HOST };
export { pushLayoutToBridge, waitForRenderResult, readBridgeToken } from "./bridge-client.js";

// Figma plugin iframes have a "null" origin; extra origins can be added with BRIDGE_ALLOWED_ORIGINS=a,b
const DEFAULT_BROWSER_ORIGINS = ["null", "https://www.figma.com", "https://figma.com"];
const MAX_LAYOUT_BYTES = 5 * 1024 * 1024;
const MAX_REGISTRY_BYTES = 25 * 1024 * 1024;
// Results may carry a base64 PNG snapshot (see exportSnapshot in the plugin)
const MAX_STATUS_BYTES = 16 * 1024 * 1024;
const MAX_STORED_RESULTS = 50;
const MAX_WAIT_SEC = 60;
const HEARTBEAT_MS = 15000;

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function countComponents(payload) {
  if (Array.isArray(payload.instances)) return payload.instances.filter(i => i && i.type !== "TEXT").length;
  let count = 0;
  const walk = node => {
    if (!node || typeof node !== "object") return;
    if (node.componentName || node.type === "INSTANCE") count++;
    if (Array.isArray(node.children)) node.children.forEach(walk);
  };
  walk(payload.layout || payload.tree);
  return count;
}

function isValidRegistry(registry) {
  if (!registry || typeof registry !== "object" || !registry.components || typeof registry.components !== "object") return false;
  return Object.values(registry.components).every(c =>
    c && typeof c === "object" && typeof c.name === "string" && typeof c.id === "string"
  );
}

function tokensEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export class BridgeServer {
  constructor(options = {}) {
    this.port = options.port ?? DEFAULT_BRIDGE_PORT;
    this.host = options.host ?? DEFAULT_BRIDGE_HOST;
    this.tokenFile = options.tokenFile === undefined ? DEFAULT_TOKEN_FILE : options.tokenFile;
    this.token = options.token ?? null;
    this.registryPath = options.registryPath || process.env.REGISTRY_PATH || path.resolve(process.cwd(), "ui-kit-registry.json");
    this.log = options.log ?? (message => console.log(`[Bridge Server] ${message}`));
    const extraOrigins = (options.allowedOrigins ?? (process.env.BRIDGE_ALLOWED_ORIGINS || "").split(",")).map(o => o.trim()).filter(Boolean);
    this.allowedOrigins = new Set([...DEFAULT_BROWSER_ORIGINS, ...extraOrigins]);
    this.clients = new Set();
    this.pendingLayout = null;
    this.lastResult = null;
    this.results = new Map();
    this.waiters = new Map();
    this.server = null;
  }

  ensureToken() {
    if (this.token) return;
    this.token = this.tokenFile ? readBridgeToken(this.tokenFile) : null;
    if (this.token) return;
    this.token = crypto.randomBytes(24).toString("hex");
    if (this.tokenFile) fs.writeFileSync(this.tokenFile, `${this.token}\n`, { mode: 0o600 });
  }

  listenOn(host, port) {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this.handle(req, res).catch(err => this.fail(res, err));
      });
      server.once("error", reject);
      server.listen(port, host, () => resolve(server));
    });
  }

  async start() {
    this.ensureToken();
    try {
      this.server = await this.listenOn(this.host, this.port);
    } catch (err) {
      if (err.code === "EADDRINUSE") {
        throw new Error(`Port ${this.port} đang được dùng — có thể Live Bridge đã chạy sẵn. Dừng tiến trình cũ hoặc đặt BRIDGE_PORT khác.`);
      }
      throw err;
    }
    this.port = this.server.address().port;

    // The plugin connects to "localhost", which may resolve to ::1 first: serve the IPv6 loopback too
    this.extraServers = [];
    if (this.host === DEFAULT_BRIDGE_HOST) {
      try {
        this.extraServers.push(await this.listenOn("::1", this.port));
      } catch (err) {
        this.log(`⚠️ Không lắng nghe được trên ::1 (${err.code || err.message}) — chỉ dùng 127.0.0.1`);
      }
    }
    return this;
  }

  stop() {
    for (const client of this.clients) client.end();
    this.clients.clear();
    for (const resolvers of this.waiters.values()) resolvers.forEach(resolve => resolve());
    this.waiters.clear();
    const servers = [this.server, ...(this.extraServers || [])].filter(Boolean);
    return Promise.all(servers.map(server => new Promise(resolve => server.close(() => resolve())))).then(() => undefined);
  }

  // --------------------------------------------------------------------------
  // HTTP plumbing
  // --------------------------------------------------------------------------
  applyCors(req, res) {
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    if (!this.allowedOrigins.has(origin)) return false;
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    return true;
  }

  requireToken(req) {
    const header = req.headers.authorization || "";
    const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : req.headers["x-bridge-token"];
    if (!provided || !tokensEqual(provided, this.token)) {
      throw new HttpError(401, "Thiếu hoặc sai bridge token. Dùng `npm run push -- <file>` hoặc header `Authorization: Bearer $(cat .bridge-token)`.");
    }
  }

  readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      // Keep draining after the limit (without buffering) so a 413 response can still be sent
      req.on("data", chunk => {
        size += chunk.length;
        if (size <= limit) chunks.push(chunk);
      });
      req.on("end", () => {
        if (size > limit) reject(new HttpError(413, `Body vượt giới hạn ${Math.round(limit / 1024 / 1024)}MB`));
        else resolve(Buffer.concat(chunks).toString("utf8"));
      });
      req.on("error", reject);
    });
  }

  async readJson(req, limit, { allowEmpty = false } = {}) {
    const contentType = req.headers["content-type"] || "";
    const body = await this.readBody(req, limit);
    if (!body.trim() && allowEmpty) return {};
    if (!contentType.includes("application/json")) throw new HttpError(415, "Content-Type phải là application/json");
    try {
      return JSON.parse(body);
    } catch (err) {
      throw new HttpError(400, `JSON không hợp lệ: ${err.message}`);
    }
  }

  send(res, status, data) {
    if (res.headersSent) return;
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  }

  fail(res, err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) this.log(`❌ Lỗi nội bộ: ${err.stack || err.message}`);
    this.send(res, status, { success: false, error: err.message, ...(err.extra || {}) });
  }

  async handle(req, res) {
    if (!this.applyCors(req, res)) {
      this.log(`⛔ Chặn request ${req.method} ${req.url} từ Origin ${req.headers.origin} (thêm vào BRIDGE_ALLOWED_ORIGINS nếu đây là plugin của bạn)`);
      throw new HttpError(403, `Origin ${req.headers.origin} không được phép gọi Live Bridge`);
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url, `http://${this.host}:${this.port}`);
    const route = `${req.method} ${url.pathname}`;

    if (route === "GET /health") return this.send(res, 200, { status: "running", connectedPlugins: this.clients.size });
    if (route === "GET /events") return this.openEventStream(req, res);
    if (route === "POST /status") return this.receiveStatus(req, res);
    if (route === "POST /registry") return this.saveRegistry(req, res);

    // Agent endpoints
    if (route === "POST /render") { this.requireToken(req); return this.render(req, res); }
    if (route === "POST /scan") { this.requireToken(req); return this.scan(req, res); }
    if (route === "GET /registry") { this.requireToken(req); return this.readRegistry(res); }
    if (route === "GET /status") {
      this.requireToken(req);
      return this.send(res, 200, { status: "running", connectedPlugins: this.clients.size, plugins: [...this.clients].map(c => this.fileOf(c)), pendingLayout: Boolean(this.pendingLayout), lastResult: this.lastResult });
    }
    if (req.method === "GET" && url.pathname.startsWith("/result/")) {
      this.requireToken(req);
      return this.readResult(decodeURIComponent(url.pathname.slice("/result/".length)), url, res);
    }

    throw new HttpError(404, "Endpoint not found");
  }

  // --------------------------------------------------------------------------
  // Plugin side
  // --------------------------------------------------------------------------
  // Name of the Figma file a plugin reports (?file=), "" for an old plugin that does not
  fileOf(client) {
    return client.a2fFile || "";
  }

  // Plugins to send a request to. With several plugins open (e.g. the Design System file and the file that uses it)
  // the agent must name the file (header X-A2F-File), otherwise a push could be built in the wrong file.
  pickClients(req) {
    let wanted;
    try {
      wanted = decodeURIComponent(String(req.headers["x-a2f-file"] || "")).trim().toLowerCase();
    } catch (err) {
      throw new HttpError(400, "Header X-A2F-File không hợp lệ — tên file phải được mã hoá bằng encodeURIComponent");
    }
    const all = [...this.clients];
    const names = all.map(c => `"${this.fileOf(c) || "(plugin cũ, chưa báo tên file)"}"`).join(", ");
    if (!wanted) {
      if (all.length > 1) throw new HttpError(409, `Có ${all.length} plugin đang mở (${names}) — chỉ định file bằng --file <tên> (hoặc biến môi trường A2F_FILE) để không dựng nhầm file`, { files: all.map(c => this.fileOf(c)) });
      return all;
    }
    const exact = all.filter(c => this.fileOf(c).toLowerCase() === wanted);
    const found = exact.length ? exact : all.filter(c => this.fileOf(c).toLowerCase().includes(wanted));
    if (found.length === 0) throw new HttpError(409, `Không có plugin nào đang mở trong file "${wanted}" (đang mở: ${names || "không có"}) — mở plugin trong file đó (plugin cũ cần đóng và mở lại để báo tên file)`, { files: all.map(c => this.fileOf(c)) });
    if (found.length > 1) throw new HttpError(409, `"${wanted}" khớp ${found.length} plugin (${found.map(c => `"${this.fileOf(c)}"`).join(", ")}) — nêu tên file đầy đủ hơn`);
    return found;
  }

  openEventStream(req, res) {
    res.a2fFile = (new URL(req.url, "http://bridge").searchParams.get("file") || "").trim();
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive"
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ status: "ok", message: "Live Bridge connected" })}\n\n`);
    this.clients.add(res);
    this.log(`🟢 Figma Plugin connected${res.a2fFile ? ` in "${res.a2fFile}"` : ""}! (Active plugins: ${this.clients.size})`);

    if (this.pendingLayout) {
      const layout = this.pendingLayout;
      this.pendingLayout = null;
      this.writeEvent(res, "assemble-layout", layout);
      this.updateResult(layout.requestId, { status: "dispatched" });
      this.log(`⚡ Auto-dispatched queued layout "${layout.screen?.name || "Screen"}" to newly connected plugin!`);
    }

    const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), HEARTBEAT_MS);
    req.on("close", () => {
      clearInterval(heartbeat);
      this.clients.delete(res);
      this.log(`🔴 Figma Plugin${res.a2fFile ? ` "${res.a2fFile}"` : ""} disconnected. (Active plugins: ${this.clients.size})`);
    });
  }

  writeEvent(res, event, data) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  broadcast(event, data) {
    for (const client of this.clients) this.writeEvent(client, event, data);
  }

  async receiveStatus(req, res) {
    const feedback = await this.readJson(req, MAX_STATUS_BYTES);
    const received = { ...feedback, receivedAt: new Date().toISOString() };
    // GET /status stays small: the image is only kept on the request's own result
    const { image, ...summary } = received;
    this.lastResult = image ? { ...summary, image: "(base64 PNG — xem /result/<requestId>)" } : received;
    if (feedback.requestId) this.updateResult(feedback.requestId, { status: "done", result: received });

    const warnings = Array.isArray(feedback.warnings) ? feedback.warnings.length : 0;
    if (feedback.success === false) {
      this.log(`❌ Figma báo lỗi: ${feedback.error}`);
    } else {
      this.log(`✅ Figma assembled: ${feedback.screenName || "Screen"} (Success: ${feedback.successCount ?? "-"}, Fallback: ${feedback.fallbackCount ?? "-"}, Warnings: ${warnings})`);
    }
    this.send(res, 200, { received: true });
  }

  async saveRegistry(req, res) {
    const registry = await this.readJson(req, MAX_REGISTRY_BYTES);
    if (!isValidRegistry(registry)) throw new HttpError(400, "Registry không đúng định dạng { metadata, components: { [name]: { name, id, ... } } }");
    const tmpPath = `${this.registryPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(registry, null, 2), "utf8");
    fs.renameSync(tmpPath, this.registryPath);
    const count = Object.keys(registry.components).length;
    this.log(`💾 Updated ${this.registryPath} with ${count} components`);

    // A scan the agent asked for (POST /scan) is answered here; unknown ids are ignored
    const requestId = new URL(req.url, "http://bridge").searchParams.get("requestId");
    if (requestId && this.results.has(requestId)) {
      const metadata = registry.metadata || {};
      this.updateResult(requestId, {
        status: "done",
        result: { success: true, action: "scan", count, path: this.registryPath, pages: metadata.totalPagesScanned, warnings: Array.isArray(metadata.warnings) ? metadata.warnings : [] }
      });
    }
    this.send(res, 200, { success: true, count, path: this.registryPath });
  }

  // --------------------------------------------------------------------------
  // Agent side
  // --------------------------------------------------------------------------
  async render(req, res) {
    const payload = await this.readJson(req, MAX_LAYOUT_BYTES);
    const validation = validateLayout(payload);
    if (!validation.valid) {
      throw new HttpError(400, "Layout không hợp lệ", { errors: validation.errors, warnings: validation.warnings });
    }

    const requestId = crypto.randomUUID();
    const layout = { ...payload, requestId };
    const name = layout.screen?.name || layout.action || "Screen";
    const components = countComponents(layout);

    if (this.clients.size === 0) {
      if (this.pendingLayout) this.updateResult(this.pendingLayout.requestId, { status: "superseded" });
      this.pendingLayout = layout;
      this.updateResult(requestId, { status: "queued", screenName: name });
      this.log(`📥 Queued layout "${name}" for when Figma Plugin connects.`);
      return this.send(res, 200, {
        success: true,
        queued: true,
        requestId,
        components,
        warnings: validation.warnings,
        message: "Layout queued! It will render the moment you open the ASCII to Figma plugin in Figma."
      });
    }

    const targets = this.pickClients(req);
    for (const client of targets) this.writeEvent(client, "assemble-layout", layout);
    this.updateResult(requestId, { status: "dispatched", screenName: name });
    this.log(`⚡ Dispatched layout "${name}" (${components} components) to ${targets.length} Figma plugin(s)${targets[0] && this.fileOf(targets[0]) ? ` (${this.fileOf(targets[0])})` : ""}!`);
    this.send(res, 200, {
      success: true,
      queued: false,
      requestId,
      components,
      warnings: validation.warnings,
      message: `Layout dispatched to ${targets.length} active Figma plugin(s)`
    });
  }

  async scan(req, res) {
    const options = await this.readJson(req, 64 * 1024, { allowEmpty: true });
    const scope = ["all", "page", "selection"].includes(options.scope) ? options.scope : "all";
    // Scanning reads the file open in Figma: without a plugin there is nothing to queue it for
    if (this.clients.size === 0) {
      throw new HttpError(409, "Chưa có plugin nào kết nối — mở plugin ASCII to Figma trong file Figma cần quét");
    }
    const targets = this.pickClients(req);
    const requestId = crypto.randomUUID();
    this.updateResult(requestId, { status: "dispatched", action: "scan" });
    for (const client of targets) this.writeEvent(client, "scan-ui-kit", { scope, requestId });
    this.log(`🔍 Dispatched scan-ui-kit (${scope}) to ${targets.length} Figma plugin(s)!`);
    this.send(res, 200, { success: true, requestId, dispatched: targets.length });
  }

  readRegistry(res) {
    if (!fs.existsSync(this.registryPath)) throw new HttpError(404, "ui-kit-registry.json not found");
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(fs.readFileSync(this.registryPath, "utf8"));
  }

  updateResult(requestId, patch) {
    if (!requestId) return;
    const entry = { ...(this.results.get(requestId) || { createdAt: new Date().toISOString() }), ...patch };
    this.results.delete(requestId);
    this.results.set(requestId, entry);
    while (this.results.size > MAX_STORED_RESULTS) this.results.delete(this.results.keys().next().value);

    if (entry.status === "done" || entry.status === "superseded") {
      const resolvers = this.waiters.get(requestId);
      this.waiters.delete(requestId);
      if (resolvers) resolvers.forEach(resolve => resolve());
    }
  }

  async readResult(requestId, url, res) {
    const entry = this.results.get(requestId);
    if (!entry) throw new HttpError(404, `Không có request ${requestId}`);

    const waitSec = Math.min(Math.max(parseInt(url.searchParams.get("wait") || "0", 10) || 0, 0), MAX_WAIT_SEC);
    const finished = () => ["done", "superseded"].includes(this.results.get(requestId)?.status);
    if (!finished() && waitSec > 0) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, waitSec * 1000);
        const resolvers = this.waiters.get(requestId) || new Set();
        resolvers.add(() => { clearTimeout(timer); resolve(); });
        this.waiters.set(requestId, resolvers);
      });
    }

    const latest = this.results.get(requestId) || entry;
    const pending = !["done", "superseded"].includes(latest.status);
    this.send(res, pending ? 202 : 200, { requestId, ...latest, status: pending ? (latest.status === "queued" ? "queued" : "pending") : latest.status });
  }
}

// Direct execution: `node packages/core/bridge-server.js`
const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const bridge = new BridgeServer({ port: bridgePort() });
  bridge.start()
    .then(() => {
      bridge.log(`🚀 Live Bridge running on http://localhost:${bridge.port} (${[bridge.host, ...bridge.extraServers.map(() => "::1")].join(" + ")})`);
      bridge.log(`• SSE Event stream: http://localhost:${bridge.port}/events`);
      bridge.log(`• POST Layout: http://localhost:${bridge.port}/render (cần token)`);
      bridge.log(`• Token: ${process.env.BRIDGE_TOKEN ? "env BRIDGE_TOKEN" : bridge.tokenFile}`);
    })
    .catch(err => {
      console.error(`[Bridge Server] ❌ ${err.message}`);
      process.exit(1);
    });
}
