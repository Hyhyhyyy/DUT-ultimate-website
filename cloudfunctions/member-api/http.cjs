"use strict";

const http = require("node:http");
const crypto = require("node:crypto");
const { Worker } = require("node:worker_threads");

const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");
const denied = { ok: false, error: { code: "FORBIDDEN", message: "请检查管理员账号和密码或重新登录。" } };

// CloudBase caches login sessions by environment, even across SDK clients.
// Run password verification separately so user tokens never replace the server key.
function checkPassword(password) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(require.resolve("./login.cjs"), {
      workerData: password,
      env: {
        TCB_ENV: process.env.TCB_ENV, PUBLISH_KEY: process.env.PUBLISH_KEY,
        ADMIN_UID: process.env.ADMIN_UID,
      },
    });
    const timer = setTimeout(() => worker.terminate(), 12000);
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => { clearTimeout(timer); resolve(false); });
  });
}

function serve(handler, db) {
  const sessions = db.collection("admin_sessions");
  let loginInProgress = false;
  const allowedOrigin = process.env.FRISBEE_ORIGIN;
  const adminUid = process.env.ADMIN_UID;
  if (!adminUid || !allowedOrigin || !process.env.CLOUDBASE_APIKEY || !process.env.PUBLISH_KEY) {
    throw new Error("Incomplete frisbee server configuration");
  }

  async function handle({ action, payload, session, visitor }) {
    if (action === "login") {
      if (payload?.username !== "frisbee_admin" || typeof payload.password !== "string") return denied;
      if (loginInProgress || payload.password.length > 128) return denied;
      loginInProgress = true;
      try {
        if (!await checkPassword(payload.password)) return denied;
      } finally {
        loginInProgress = false;
      }
      // Never pass an environment-wide CloudBase credential back to the site.
      const token = crypto.randomBytes(32).toString("hex");
      await sessions.doc("active").set({
        digest: digest(token), uid: adminUid, expires: Date.now() + 4 * 3600000,
      });
      return { ok: true, data: { token } };
    }
    let identity;
    if (session) {
      const doc = sessions.doc("active");
      const [active] = (await doc.get()).data;
      if (active?.uid !== adminUid || active.expires <= Date.now() || active.digest !== digest(session)) {
        return denied;
      }
      if (action === "logout") {
        await doc.remove();
        return { ok: true, data: {} };
      }
      identity = { uid: adminUid, loginType: "PASSWORD" };
    } else {
      if (typeof visitor !== "string" || !/^[a-f0-9]{64}$/.test(visitor)) return denied;
      identity = { uid: "guest-" + digest(visitor), loginType: "ANONYMOUS" };
    }
    return handler({ action, payload }, { identity });
  }

  http.createServer(async (req, res) => {
    const send = (code, data) => {
      res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify(data));
    };
    if (req.headers.origin && req.headers.origin !== allowedOrigin) return send(403, denied);
    res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "POST,OPTIONS");
    if (req.method === "OPTIONS") return send(204);
    if (req.method !== "POST") return send(405, denied);
    if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) return send(415, denied);
    const chunks = [];
    let bytes = 0;
    try {
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 3 * 1024 * 1024) return send(413, denied);
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (!body || typeof body.action !== "string") return send(400, denied);
      send(200, await handle(body));
    } catch (error) {
      console.error("Frisbee request failed", error.name, error.code);
      send(400, { ok: false, error: { code: "REQUEST_FAILED", message: "请求未完成，请稍后重试。" } });
    }
  }).listen(9000, "0.0.0.0");
}
module.exports = { serve };
