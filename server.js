import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { runApproval, runChat } from "./agent.js";
import { anthropicClient } from "./anthropic.js";
import { calendarClients, nowEastern } from "./calendars.js";

const apiFiles = new Map([
  ["/", ["text/html", "index.html"]],
  ["/style.css", ["text/css", "style.css"]],
  ["/app.js", ["text/javascript", "app.js"]]
]);
const optionLifetime = 30 * 60_000;
const sessionLifetime = 4 * 60 * 60_000;

function send(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

async function readInput(req) {
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return null;
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 8192) {
      req.resume();
      return null;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
}

export function createAgentServer({ messageClient, campusUrl, personalUrl }) {
  const calendars = calendarClients(campusUrl, personalUrl);
  const sessions = new Map();
  const assets = new Map([...apiFiles].map(([path, [mime, file]]) => [
    path, [mime + "; charset=utf-8", readFileSync(new URL(`./public/${file}`, import.meta.url))]
  ]));

  return createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const host = req.headers.host;
    if (host !== `127.0.0.1:${req.socket.localPort}` && host !== `localhost:${req.socket.localPort}`) {
      return send(res, 403, { error: "Open the agent on localhost." });
    }
    const path = req.url?.split("?")[0];
    const asset = assets.get(path);
    if (req.method === "GET" && asset) {
      res.writeHead(200, { "Content-Type": asset[0], "Cache-Control": "no-store" });
      return res.end(asset[1]);
    }
    if (req.method === "GET" && path === "/api/config") {
      return send(res, 200, { campusUrl, personalUrl });
    }
    if (req.method !== "POST" || (path !== "/api/chat" && path !== "/api/approve")) {
      return send(res, 404, { error: "Not found." });
    }
    if (req.headers.origin && req.headers.origin !== "http://" + host) {
      return send(res, 403, { error: "Open the agent page to use this action." });
    }
    const input = await readInput(req).catch(() => null);
    const approval = path === "/api/approve";
    const message = typeof input?.message === "string" ? input.message.trim() : "";
    if ((!approval && (!message || message.length > 2000)) ||
        (approval && (typeof input?.optionId !== "string" || input.optionId.length !== 36))) {
      return send(res, 400, { error: approval ? "Select a valid event to approve." : "Enter a message of 1–2,000 characters." });
    }
    const now = Date.now();
    const cookie = req.headers.cookie?.split(";").map(part => part.trim()).find(part => part.startsWith("planner_session="));
    let session = sessions.get(cookie?.slice("planner_session=".length));
    if (session && now - session.touched > sessionLifetime && !session.busy) session = null;
    if (!session) {
      if (approval) return send(res, 403, { error: "Find activities in this session before approving an event." });
      for (const [key, value] of sessions) {
        if (!value.busy && now - value.touched > sessionLifetime) sessions.delete(key);
      }
      if (sessions.size >= 100) return send(res, 503, { error: "Too many active sessions. Try again later." });
      const key = randomUUID();
      session = { history: [], options: new Map(), touched: now, busy: false };
      sessions.set(key, session);
      res.setHeader("Set-Cookie", `planner_session=${key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=14400`);
    }
    if (session.busy) return send(res, 409, { error: "Wait for the current request to finish." });
    const approved = approval ? session.options.get(input.optionId) : null;
    if (approval && (!approved || now - approved.offeredAt > optionLifetime)) {
      return send(res, 403, { error: "This option expired or was not offered here. Ask for fresh options." });
    }
    if (approved && !approved.saved) {
      const local = nowEastern();
      if (`${approved.date} ${approved.start_time}` < `${local.date} ${local.time}`) {
        return send(res, 409, { error: "This event has already started. Ask for fresh options." });
      }
    }
    session.busy = true;
    session.touched = now;
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(180000)]);
    const emit = event => {
      if (!res.destroyed) res.write(JSON.stringify(event) + "\n");
    };
    res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" });
    emit({ type: "started" });
    try {
      if (approved) {
        const saved = approved.saved ?? await runApproval({ messageClient, calendars, option: approved, emit, signal });
        approved.saved = saved;
        session.history.push(
          { role: "user", content: `I approved adding ${JSON.stringify(saved.title)} on ${saved.date}.` },
          { role: "assistant", content: "The personal calendar confirmed that event was added." }
        );
        emit({ type: "added", optionId: approved.id, title: saved.title, date: saved.date });
      } else {
        const result = await runChat({ messageClient, calendars, history: session.history, message, emit, signal });
        for (const item of result.options) session.options.set(item.id, { ...item, offeredAt: Date.now() });
        for (const [id, item] of session.options) {
          if (Date.now() - item.offeredAt > optionLifetime || session.options.size > 24) session.options.delete(id);
        }
        session.history.push({ role: "user", content: message }, {
          role: "assistant",
          content: [result.answer, ...result.options.map(item => `${item.title} on ${item.date} at ${item.start_time}`)].join("\n")
        });
        emit({ type: "reply", text: result.answer, options: result.options });
      }
    } catch (error) {
      emit({ type: "error", text: signal.aborted ? "The request timed out or was interrupted. Try again." : error.message });
    } finally {
      session.history = session.history.slice(-12);
      session.busy = false;
      res.end();
    }
  });
}

if (import.meta.main) {
  const envPath = fileURLToPath(new URL("../.env", import.meta.url));
  if (existsSync(envPath)) loadEnvFile(envPath);
  const port = Number(process.env.AGENT_PORT ?? 3177);
  const campusUrl = process.env.CAMPUS_CALENDAR_URL ?? "http://127.0.0.1:3174";
  const personalUrl = process.env.PERSONAL_CALENDAR_URL ?? "http://127.0.0.1:3176";
  const messageClient = anthropicClient(process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_MODEL);
  createAgentServer({ messageClient, campusUrl, personalUrl }).listen(port, "127.0.0.1",
    () => console.log(`Personal agent running at http://127.0.0.1:${port}`));
}
