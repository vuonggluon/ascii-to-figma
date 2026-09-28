// ============================================================================
// ASCII-TO-FIGMA LIVE BRIDGE SERVER (bridge-server.js)
// Real-time zero-dependency HTTP & SSE Bridge between AI Agent and Figma Plugin
// ============================================================================

import http from "http";
import fs from "fs";
import path from "path";

export const DEFAULT_BRIDGE_PORT = 4848;

class BridgeServer {
  constructor(port = DEFAULT_BRIDGE_PORT) {
    this.port = port;
    this.clients = new Set();
    this.lastResult = null;
    this.pendingLayout = null;
    this.server = null;
  }

  start() {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => {
        // Enable CORS for all local requests
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }

        const url = new URL(req.url, `http://localhost:${this.port}`);

        // 1. SSE Stream for Figma Plugin
        if (url.pathname === "/events") {
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            "Connection": "keep-alive"
          });
          res.write("event: connected\ndata: {\"status\":\"ok\",\"message\":\"Live Bridge connected\"}\n\n");

          this.clients.add(res);
          console.log(`[Bridge Server] 🟢 Figma Plugin connected! (Active plugins: ${this.clients.size})`);

          // If there is a queued pending layout, dispatch it immediately!
          if (this.pendingLayout) {
            const sseData = `event: assemble-layout\ndata: ${JSON.stringify(this.pendingLayout)}\n\n`;
            res.write(sseData);
            console.log(`[Bridge Server] ⚡ Auto-dispatched queued layout "${this.pendingLayout.screen?.name || 'Screen'}" to newly connected plugin!`);
            this.pendingLayout = null;
          }

          // Keep-alive heartbeat every 15s
          const heartbeat = setInterval(() => {
            res.write(": heartbeat\n\n");
          }, 15000);

          req.on("close", () => {
            clearInterval(heartbeat);
            this.clients.delete(res);
            console.log(`[Bridge Server] 🔴 Figma Plugin disconnected. (Active plugins: ${this.clients.size})`);
          });
          return;
        }

        // 2. Render Endpoint: AI Agent pushes layout to Figma
        if (url.pathname === "/render" && req.method === "POST") {
          let body = "";
          req.on("data", chunk => { body += chunk; });
          req.on("end", () => {
            try {
              const payload = JSON.parse(body);

              if (this.clients.size === 0) {
                this.pendingLayout = payload;
                console.log(`[Bridge Server] 📥 Queued layout "${payload.screen?.name || 'Screen'}" for when Figma Plugin connects.`);
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({
                  success: true,
                  queued: true,
                  message: "Layout queued! It will automatically render the moment you open the ASCII to Figma plugin in Figma.",
                  instances: payload.instances?.length || 0
                }));
                return;
              }

              // Broadcast payload to all connected Figma plugin clients
              const sseData = `event: assemble-layout\ndata: ${JSON.stringify(payload)}\n\n`;
              for (const client of this.clients) {
                client.write(sseData);
              }

              console.log(`[Bridge Server] ⚡ Dispatched layout "${payload.screen?.name || 'Screen'}" (${payload.instances?.length || 0} instances) to ${this.clients.size} Figma plugin(s)!`);

              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({
                success: true,
                message: `Layout dispatched to ${this.clients.size} active Figma plugin(s)`,
                instances: payload.instances?.length || 0
              }));
            } catch (err) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ success: false, error: "Invalid JSON body: " + err.message }));
            }
          });
          return;
        }

        // 3. Status/Feedback Endpoint: Figma reports execution outcome
        if (url.pathname === "/status" && req.method === "POST") {
          let body = "";
          req.on("data", chunk => { body += chunk; });
          req.on("end", () => {
            try {
              const feedback = JSON.parse(body);
              this.lastResult = {
                ...feedback,
                receivedAt: new Date().toISOString()
              };
              console.log(`[Bridge Server] ✅ Figma assembled: ${feedback.screenName || 'Screen'} (Success: ${feedback.successCount}, Fallback: ${feedback.fallbackCount})`);

              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ received: true }));
            } catch (e) {
              res.writeHead(400);
              res.end();
            }
          });
          return;
        }

        // 3b. Registry Endpoint: Save or read UI Kit registry
        if (url.pathname === "/registry" && req.method === "POST") {
          let body = "";
          req.on("data", chunk => { body += chunk; });
          req.on("end", () => {
            try {
              const registry = JSON.parse(body);
              const targetPath = path.resolve(process.cwd(), "ui-kit-registry.json");
              fs.writeFileSync(targetPath, JSON.stringify(registry, null, 2), "utf8");
              const count = Object.keys(registry.components || {}).length;
              console.log(`[Bridge Server] 💾 Automatically updated ui-kit-registry.json with ${count} components!`);
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ success: true, count, path: targetPath }));
            } catch (err) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ success: false, error: err.message }));
            }
          });
          return;
        }

        if (url.pathname === "/registry" && req.method === "GET") {
          const targetPath = path.resolve(process.cwd(), "ui-kit-registry.json");
          if (fs.existsSync(targetPath)) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(fs.readFileSync(targetPath, "utf8"));
          } else {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "ui-kit-registry.json not found" }));
          }
          return;
        }

        // 3c. Trigger Scan Endpoint: Agent requests plugin to scan UI Kit
        if (url.pathname === "/scan" && req.method === "POST") {
          let body = "";
          req.on("data", chunk => { body += chunk; });
          req.on("end", () => {
            let options = { scope: "all" };
            try { if (body) options = JSON.parse(body); } catch (e) {}
            const sseData = `event: scan-ui-kit\ndata: ${JSON.stringify(options)}\n\n`;
            for (const client of this.clients) {
              client.write(sseData);
            }
            console.log(`[Bridge Server] 🔍 Dispatched scan-ui-kit command to ${this.clients.size} active Figma plugin(s)!`);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ success: true, dispatched: this.clients.size }));
          });
          return;
        }

        // 4. Status Check for CLI / Agent
        if (url.pathname === "/status" && req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            status: "running",
            connectedPlugins: this.clients.size,
            lastResult: this.lastResult
          }));
          return;
        }

        // Default 404
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Endpoint not found" }));
      });

      this.server.listen(this.port, () => {
        console.log(`[Bridge Server] 🚀 Live Bridge running on http://localhost:${this.port}`);
        console.log(`[Bridge Server] • SSE Event stream: http://localhost:${this.port}/events`);
        console.log(`[Bridge Server] • POST Layout: http://localhost:${this.port}/render`);
        resolve();
      });

      this.server.on("error", (err) => {
        if (err.code === "EADDRINUSE") {
          console.log(`[Bridge Server] ⚠️ Port ${this.port} in use, attempting to reuse existing server.`);
          resolve();
        } else {
          reject(err);
        }
      });
    });
  }

  stop() {
    if (this.server) {
      this.server.close();
      console.log(`[Bridge Server] Stopped.`);
    }
  }
}

// Function to push layout directly to the running bridge
export async function pushLayoutToBridge(layout, port = DEFAULT_BRIDGE_PORT) {
  const res = await fetch(`http://localhost:${port}/render`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(layout)
  });
  return await res.json();
}

// Direct execution from CLI: `node packages/core/bridge-server.js`
if (process.argv[1] && process.argv[1].endsWith("bridge-server.js")) {
  const port = parseInt(process.env.BRIDGE_PORT || DEFAULT_BRIDGE_PORT, 10);
  const bridge = new BridgeServer(port);
  bridge.start();
}
