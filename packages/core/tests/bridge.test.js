import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BridgeServer } from "../bridge-server.js";
import { pushLayoutToBridge, waitForRenderResult, runOnFigma } from "../bridge-client.js";
import { createFigmaMock, loadPlugin } from "./helpers/figma-mock.js";
import { spawn } from "node:child_process";

const TOKEN = "test-token";
const layout = { version: "2.0", screen: { name: "Bridge Test", width: 800, height: 600 }, layout: { type: "SCREEN", children: [{ componentName: "Button" }] } };
let bridge;
let tmpDir;
let base;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-test-"));
  bridge = new BridgeServer({ port: 0, token: TOKEN, tokenFile: null, registryPath: path.join(tmpDir, "ui-kit-registry.json"), log: () => {} });
  await bridge.start();
  base = `http://127.0.0.1:${bridge.port}`;
});

after(async () => {
  await bridge.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const post = (route, body, headers = {}) => fetch(`${base}${route}`, {
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body)
});

// Minimal SSE reader: resolves with the first event of the given name
function nextEvent(eventName, headers = {}) {
  const controller = new AbortController();
  const done = (async () => {
    const res = await fetch(`${base}/events`, { headers, signal: controller.signal });
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      const match = buffer.match(new RegExp(`event: ${eventName}\\ndata: (.*)\\n\\n`));
      if (match) return JSON.parse(match[1]);
    }
  })();
  return { done: done.finally(() => controller.abort()), controller };
}

test("binds to loopback only, on both IPv4 and IPv6 so the plugin's \"localhost\" always connects", async () => {
  const addresses = [bridge.server, ...bridge.extraServers].map(server => server.address().address);
  assert.ok(addresses.every(address => address === "127.0.0.1" || address === "::1"), addresses.join(", "));
  for (const host of ["127.0.0.1", "localhost", ...(addresses.includes("::1") ? ["[::1]"] : [])]) {
    const res = await fetch(`http://${host}:${bridge.port}/health`);
    assert.equal(res.status, 200, host);
  }
});

test("agent endpoints require the token", async () => {
  assert.equal((await post("/render", layout)).status, 401);
  assert.equal((await post("/render", layout, { Authorization: "Bearer wrong" })).status, 401);
  assert.equal((await fetch(`${base}/registry`)).status, 401);
  assert.equal((await fetch(`${base}/status`)).status, 401);
  assert.equal((await fetch(`${base}/health`)).status, 200);
});

test("browser origins other than the plugin iframe are rejected", async () => {
  const evil = await post("/render", layout, { Authorization: `Bearer ${TOKEN}`, Origin: "https://evil.example" });
  assert.equal(evil.status, 403);
  const preflight = await fetch(`${base}/status`, { method: "OPTIONS", headers: { Origin: "null" } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "null");
});

test("invalid layouts are rejected before reaching Figma", async () => {
  const res = await post("/render", { screen: {}, layout: { type: "SCREEN", children: "oops" } }, { Authorization: `Bearer ${TOKEN}` });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.ok(body.errors.some(e => e.includes("children")));
  assert.equal((await post("/render", "{not json", { Authorization: `Bearer ${TOKEN}` })).status, 400);
  const textPlain = await fetch(`${base}/render`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "text/plain" }, body: JSON.stringify(layout) });
  assert.equal(textPlain.status, 415);
});

test("oversized bodies get 413", async () => {
  const huge = JSON.stringify({ blob: "x".repeat(6 * 1024 * 1024) });
  assert.equal((await post("/render", huge, { Authorization: `Bearer ${TOKEN}` })).status, 413);
});

test("queued layout is delivered on connect and the result reaches the agent", async () => {
  const pushed = await pushLayoutToBridge(layout, { token: TOKEN, port: bridge.port });
  assert.equal(pushed.success, true);
  assert.equal(pushed.queued, true);
  assert.ok(pushed.requestId);

  const pending = await fetch(`${base}/result/${pushed.requestId}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.equal(pending.status, 202);

  // The plugin connects, receives the queued layout (with requestId) and reports back
  const { done } = nextEvent("assemble-layout", { Origin: "null" });
  const delivered = await done;
  assert.equal(delivered.requestId, pushed.requestId);
  assert.equal(delivered.screen.name, "Bridge Test");

  const waiting = waitForRenderResult(pushed.requestId, { token: TOKEN, port: bridge.port, timeoutSec: 5 });
  const report = await post("/status", { requestId: pushed.requestId, success: true, screenName: "Bridge Test", screenId: "1:2", successCount: 1, fallbackCount: 0, warnings: ["w"] }, { Origin: "null" });
  assert.equal(report.status, 200);

  const outcome = await waiting;
  assert.equal(outcome.status, "done");
  assert.equal(outcome.result.screenId, "1:2");
  assert.deepEqual(outcome.result.warnings, ["w"]);
});

test("registry uploads are validated and written atomically", async () => {
  assert.equal((await post("/registry", { components: { A: { nope: true } } }, { Origin: "null" })).status, 400);
  const registry = { metadata: {}, components: { Button: { name: "Button", id: "1:2" } } };
  const res = await post("/registry", registry, { Origin: "null" });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(bridge.registryPath, "utf8")), registry);
  const read = await fetch(`${base}/registry`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.deepEqual(await read.json(), registry);
});

// Stand-in for figma-plugin/ui.html: forwards SSE layouts to the plugin (running on the mock) and reports results
async function attachPlugin() {
  const mock = createFigmaMock();
  const plugin = loadPlugin(mock);
  const controller = new AbortController();
  const pump = (async () => {
    const res = await fetch(`${base}/events`, { headers: { Origin: "null" }, signal: controller.signal });
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (.*)\ndata: (.*)$/m.exec(block);
        if (event && event[1] === "assemble-layout") {
          const result = await plugin.assemble(JSON.parse(event[2]));
          await post("/status", result, { Origin: "null" });
        }
        if (event && event[1] === "scan-ui-kit") {
          const options = JSON.parse(event[2]);
          const message = await plugin.send({ type: "scan-ui-kit", options });
          if (message.type === "ui-kit-scanned") {
            await post(`/registry?requestId=${encodeURIComponent(message.requestId)}`, message.registry, { Origin: "null" });
          } else {
            await post("/status", { type: "scan-failed", action: "scan", success: false, requestId: message.requestId, error: message.error }, { Origin: "null" });
          }
        }
      }
    }
  })().catch(() => {});
  while (bridge.clients.size === 0) await new Promise(resolve => setTimeout(resolve, 10));
  return {
    mock,
    async detach() {
      controller.abort();
      await pump;
      while (bridge.clients.size > 0) await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
}

test("client → bridge → plugin → client: push, list-screens and read-screen", async () => {
  const { detach } = await attachPlugin();
  const options = { token: TOKEN, port: bridge.port, timeoutSec: 5 };

  const pushed = await runOnFigma({ ...layout, screen: { ...layout.screen, key: "bridge-e2e" } }, options);
  assert.equal(pushed.result.success, true, pushed.result.error);
  assert.equal(pushed.result.screenKey, "bridge-e2e");
  assert.deepEqual(pushed.result.changes, { created: 1, updated: 0, removed: 0, kept: 0 });

  const listed = await runOnFigma({ action: "list-screens" }, options);
  assert.deepEqual(listed.result.screens.map(s => s.key), ["bridge-e2e"]);

  const read = await runOnFigma({ action: "read-screen", key: "bridge-e2e" }, options);
  assert.equal(read.result.layout.screen.key, "bridge-e2e");
  assert.equal(read.result.layout.layout.children[0].componentName, "Button");

  await assert.rejects(runOnFigma({ action: "delete-screen" }, options), /delete-screen cần "key"/);
  await detach();
});

test("scan needs a connected plugin; the agent gets the saved registry or the plugin's error", async () => {
  const noPlugin = await post("/scan", { scope: "all" }, { Authorization: `Bearer ${TOKEN}` });
  assert.equal(noPlugin.status, 409);

  const { mock, detach } = await attachPlugin();
  const kit = mock.addPage("Kit");
  mock.addComponent(kit, { name: "Chip", texts: [{ name: "Label", characters: "Chip" }] });
  const started = await (await post("/scan", { scope: "all" }, { Authorization: `Bearer ${TOKEN}` })).json();
  assert.equal(started.success, true);
  const outcome = await waitForRenderResult(started.requestId, { token: TOKEN, port: bridge.port, timeoutSec: 5 });
  assert.equal(outcome.status, "done");
  assert.equal(outcome.result.count, 1);
  assert.equal(outcome.result.path, bridge.registryPath);
  assert.deepEqual(JSON.parse(fs.readFileSync(bridge.registryPath, "utf8")).components.Chip.texts, { Label: "Chip" });

  // Registry uploads for ids the bridge never issued do not touch any result
  await post("/registry?requestId=forged", { metadata: {}, components: {} }, { Origin: "null" });
  assert.equal(bridge.results.has("forged"), false);
  await detach();
});

test("CLI --json: push ASCII with overrides, update by key, pull with keys, screens", async () => {
  const { mock, detach } = await attachPlugin();
  const cli = new URL("../../cli/bin/cli.js", import.meta.url).pathname;
  const run = (...cliArgs) => new Promise(resolve => {
    const child = spawn(process.execPath, [cli, ...cliArgs, "--json"], {
      cwd: tmpDir,
      env: { ...process.env, BRIDGE_PORT: String(bridge.port), BRIDGE_TOKEN: TOKEN }
    });
    let stdout = "";
    child.stdout.on("data", d => (stdout += d));
    child.on("close", code => resolve({ code, json: JSON.parse(stdout.trim().split("\n").pop()) }));
  });

  fs.writeFileSync(path.join(tmpDir, "orders.ascii"), `
+-- Đơn hàng #orders -------------------+
| [Card#o1: Title: Đơn 1001]            |
| [Button#save: Lưu]                    |
+---------------------------------------+`);
  fs.rmSync(path.join(tmpDir, "ui-kit-registry.json"), { force: true });
  const noRegistry = await run("push", "orders.ascii");
  assert.equal(noRegistry.code, 1);
  assert.match(noRegistry.json.error, /Chưa có ui-kit-registry\.json .*a2f scan/);
  assert.match((await run("search", "button")).json.error, /a2f scan/);

  const scanned = await run("scan");
  assert.equal(scanned.code, 0, JSON.stringify(scanned.json));
  assert.equal(scanned.json.components, 0);
  assert.deepEqual(scanned.json.warnings, ["Không có component nào — kiểm tra plugin đang mở đúng file UI Kit (hoặc chọn scope khác)"]);

  const pushed = await run("push", "orders.ascii", "--overrides", JSON.stringify({ o1: { sizing: { horizontal: "FILL" } } }));
  assert.equal(pushed.code, 0, JSON.stringify(pushed.json));
  assert.equal(pushed.json.screen, "orders");
  assert.deepEqual(pushed.json.changes, { created: 2 });
  assert.equal(pushed.json.placeholders, 2);

  const updated = await run("update", "orders", "save", "Label=Lưu nháp");
  assert.equal(updated.code, 0, JSON.stringify(updated.json));
  assert.deepEqual(updated.json.changes, { created: 1, removed: 1 }, "placeholder rebuilt with the new label");

  const pulled = await run("pull", "orders", "--keys");
  assert.equal(pulled.code, 0);
  assert.ok(pulled.json.ascii.includes("[Card#o1: Title: Đơn 1001]"));
  assert.ok(pulled.json.ascii.includes("[Button#save: Label: Lưu nháp]"));

  const screens = await run("screens");
  assert.deepEqual(screens.json, { ok: true, screens: [{ key: "orders", name: "Đơn hàng", page: "Page 1" }] });

  const shot = await run("snapshot", "orders", "-o", "orders.png", "--scale", "2");
  assert.equal(shot.code, 0, JSON.stringify(shot.json));
  assert.equal(shot.json.file, "orders.png");
  assert.equal(shot.json.scale, 2);
  assert.deepEqual([...fs.readFileSync(path.join(tmpDir, "orders.png")).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  const status = await fetch(`http://127.0.0.1:${bridge.port}/status`, { headers: { Authorization: `Bearer ${TOKEN}` } }).then(r => r.json());
  assert.ok(!status.lastResult.image.startsWith("iVBOR"), "GET /status does not carry the image");

  const bad = await run("update", "orders", "nope", "Label=x");
  assert.equal(bad.code, 1);
  assert.equal(bad.json.ok, false);
  assert.ok(mock.nodes.size > 0);
  await detach();
});

test("with several plugins open, requests are routed by file name and untargeted ones are refused", async () => {
  const open = file => {
    const box = { text: "", controller: new AbortController() };
    fetch(`${base}/events?file=${encodeURIComponent(file)}`, { signal: box.controller.signal })
      .then(async res => { for await (const chunk of res.body) box.text += Buffer.from(chunk).toString(); })
      .catch(() => {});
    return box;
  };
  const until = async (check) => { for (let i = 0; i < 100 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 20)); };
  const ds = open("Coca - Project Management");
  const app = open("Untitled");
  await until(() => bridge.clients.size === 2);
  assert.equal(bridge.clients.size, 2);
  const auth = { Authorization: `Bearer ${TOKEN}` };

  assert.equal((await post("/render", layout, auth)).status, 409, "two plugins and no target: refused, nothing is built anywhere");
  assert.equal((await post("/scan", { scope: "all" }, auth)).status, 409);
  assert.equal((await post("/render", layout, { ...auth, "X-A2F-File": "Nope" })).status, 409);

  const sent = await post("/render", layout, { ...auth, "X-A2F-File": "untitled" });
  assert.equal(sent.status, 200, "a part of the name is enough");
  await until(() => app.text.includes("event: assemble-layout"));
  assert.match(app.text, /event: assemble-layout/);
  assert.doesNotMatch(ds.text, /event: assemble-layout/, "the other file's plugin gets nothing");

  const status = await (await fetch(`${base}/status`, { headers: auth })).json();
  assert.deepEqual(status.plugins.sort(), ["Coca - Project Management", "Untitled"]);

  ds.controller.abort();
  app.controller.abort();
  await until(() => bridge.clients.size === 0);
});

test("CLI files lists the open plugins; --file and A2F_FILE name the target, an unknown file is refused", async () => {
  const { detach } = await attachPlugin();
  const cli = new URL("../../cli/bin/cli.js", import.meta.url).pathname;
  const run = (env, ...cliArgs) => new Promise(resolve => {
    const child = spawn(process.execPath, [cli, ...cliArgs, "--json"], { cwd: tmpDir, env: { ...process.env, BRIDGE_PORT: String(bridge.port), BRIDGE_TOKEN: TOKEN, ...env } });
    let stdout = "";
    child.stdout.on("data", d => (stdout += d));
    child.on("close", code => resolve({ code, json: JSON.parse(stdout.trim().split("\n").pop()) }));
  });

  const files = await run({}, "files");
  assert.equal(files.code, 0, JSON.stringify(files.json));
  assert.deepEqual(files.json.files, [""], "the stand-in plugin reports no file name, like an old plugin");

  const byFlag = await run({}, "screens", "--file", "Nope");
  assert.equal(byFlag.code, 1);
  assert.match(byFlag.json.error, /Không có plugin nào đang mở trong file "nope"/);
  const byEnv = await run({ A2F_FILE: "Nope" }, "screens");
  assert.equal(byEnv.code, 1);
  assert.match(byEnv.json.error, /Không có plugin nào đang mở trong file "nope"/);

  assert.equal((await run({}, "screens")).code, 0, "no target + one plugin: goes through");
  await detach();
});

test("a malformed X-A2F-File header is a 400, not an internal error", async () => {
  const { detach } = await attachPlugin();
  const auth = { Authorization: `Bearer ${TOKEN}` };
  const res = await post("/render", layout, { ...auth, "X-A2F-File": "%E0%A4%A" });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /X-A2F-File/);
  assert.equal((await post("/scan", { scope: "all" }, { ...auth, "X-A2F-File": "%" })).status, 400);
  await detach();
});
