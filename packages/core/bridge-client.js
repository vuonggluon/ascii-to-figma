// ============================================================================
// ASCII-TO-FIGMA LIVE BRIDGE CLIENT (bridge-client.js)
// Used by agents / CLI to push layouts to the bridge and wait for the render
// result reported back by the Figma plugin.
// ============================================================================

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_BRIDGE_PORT = 4848;
// Loopback only: the bridge must never be reachable from the LAN
export const DEFAULT_BRIDGE_HOST = "127.0.0.1";
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const DEFAULT_TOKEN_FILE = path.join(PACKAGE_ROOT, ".bridge-token");

export function bridgePort() {
  return parseInt(process.env.BRIDGE_PORT || DEFAULT_BRIDGE_PORT, 10);
}

// Token precedence: BRIDGE_TOKEN env → token file written by `npm run bridge`
export function readBridgeToken(tokenFile = DEFAULT_TOKEN_FILE) {
  if (process.env.BRIDGE_TOKEN) return process.env.BRIDGE_TOKEN.trim();
  try {
    return fs.readFileSync(tokenFile, "utf8").trim() || null;
  } catch {
    return null;
  }
}

function baseUrl({ host = DEFAULT_BRIDGE_HOST, port = bridgePort() } = {}) {
  return `http://${host}:${port}`;
}

async function request(method, route, { body, token, file, ...target } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  if (file) headers["X-A2F-File"] = encodeURIComponent(String(file));
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${baseUrl(target)}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

export async function pushLayoutToBridge(layout, options = {}) {
  const token = options.token ?? readBridgeToken();
  const { status, data } = await request("POST", "/render", { ...options, token, body: layout });
  return { httpStatus: status, ...data };
}

// Asks the plugin to scan the open Figma file; the registry it saves answers requestId
export async function requestScan(scope, options = {}) {
  const token = options.token ?? readBridgeToken();
  const { status, data } = await request("POST", "/scan", { ...options, token, body: { scope } });
  return { httpStatus: status, ...data };
}

// Long-polls the bridge until the plugin reports the render result (or timeout)
export async function waitForRenderResult(requestId, { timeoutSec = 60, ...options } = {}) {
  const token = options.token ?? readBridgeToken();
  const deadline = Date.now() + timeoutSec * 1000;
  while (true) {
    const remaining = Math.ceil((deadline - Date.now()) / 1000);
    if (remaining <= 0) return { status: "timeout" };
    const { status, data } = await request("GET", `/result/${encodeURIComponent(requestId)}?wait=${Math.min(remaining, 25)}`, { ...options, token });
    if (status === 404) return { status: "unknown", ...data };
    if (status !== 200 && status !== 202) return { status: "error", httpStatus: status, ...data };
    if (data.status !== "pending" && data.status !== "queued") return data;
  }
}

// Sends a layout or an action to Figma and waits for the plugin's answer
export async function runOnFigma(payload, { timeoutSec = 60, ...options } = {}) {
  const token = options.token ?? readBridgeToken();
  if (!token) throw new Error("Chưa có bridge token. Hãy chạy `npm run bridge` trước (token được lưu vào .bridge-token).");

  let response;
  try {
    response = await pushLayoutToBridge(payload, { ...options, token });
  } catch (err) {
    throw new Error(`Không kết nối được Live Bridge (${err.cause?.code || err.message}). Hãy chạy \`npm run bridge\`.`);
  }
  if (!response.success) {
    const details = (response.errors || []).map(e => `\n  - ${e}`).join("");
    throw new Error(`Bridge từ chối (${response.httpStatus}): ${response.error}${details}`);
  }

  const outcome = await waitForRenderResult(response.requestId, { ...options, token, timeoutSec });
  if (outcome.status === "timeout") {
    throw new Error(`Chưa nhận kết quả sau ${timeoutSec}s${response.queued ? " — mở plugin ASCII to Figma trên Figma" : " — kiểm tra plugin trên Figma"}.`);
  }
  if (outcome.status === "superseded") throw new Error("Yêu cầu đã bị thay bằng yêu cầu mới hơn trong hàng đợi.");
  if (outcome.status !== "done") throw new Error(`Không lấy được kết quả: ${outcome.error || outcome.status}`);
  return { response, result: outcome.result || {} };
}

// Names of the Figma files that have the plugin open ("" = an old plugin that does not report its file)
export async function listOpenFiles(options = {}) {
  const token = options.token ?? readBridgeToken();
  const { status, data } = await request("GET", "/status", { ...options, token });
  if (status !== 200) throw new Error(`Bridge từ chối (${status}): ${data.error || ""}`);
  return data.plugins || [];
}
