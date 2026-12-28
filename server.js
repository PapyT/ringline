import crypto from "node:crypto";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildAgentConfig,
  dayKey,
  fmtPhone,
  handleMessage,
  normalizePhone,
  parseHm,
  summarizeCall,
} from "./agent.js";
import { aiConfig, answerWithAi } from "./ai.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT) || 3000;
// Optional: set AI_API_KEY to let an AI model answer questions the rules do not cover.
// With no key, the demo stays rule based and makes no network calls.
const AI = aiConfig();

app.use(express.json());

const AREAS = [
  { code: "201", city: "New Jersey" },
  { code: "212", city: "New York" },
  { code: "415", city: "San Francisco" },
  { code: "512", city: "Austin" },
];
const NUMBER_TAILS = ["0142", "0167", "0183", "0195"];
const DEMO_CALLER = "+1 (201) 555-0188";

// Each visitor gets their own demo, so many people can try the link at the same time.
// State lives in memory only: it resets when the server restarts or the visitor clicks Start again.
const MAX_SESSIONS = 500;
const SESSIONS = new Map();
const SID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

function fresh() {
  return {
    business: null,
    agent: null,
    number: null,
    bookings: [],
    calls: [],
    seq: { booking: 0 },
  };
}

function sessionId(req, res) {
  let sid = String(req.get("x-ringline-session") || "");
  if (!SID_RE.test(sid)) {
    const m = /(?:^|;\s*)rl_sid=([a-zA-Z0-9_-]{8,64})/.exec(req.headers.cookie || "");
    sid = m ? m[1] : crypto.randomUUID();
    res.setHeader("Set-Cookie", `rl_sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`);
  }
  return sid;
}

function session(req, res) {
  const sid = sessionId(req, res);
  let db = SESSIONS.get(sid);
  if (!db) {
    db = fresh();
    SESSIONS.set(sid, db);
    if (SESSIONS.size > MAX_SESSIONS) SESSIONS.delete(SESSIONS.keys().next().value);
  } else {
    SESSIONS.delete(sid);
    SESSIONS.set(sid, db);
  }
  return db;
}

function now() {
  return new Date().toISOString();
}

function numberPool() {
  const pool = [];
  for (const a of AREAS) {
    for (const tail of NUMBER_TAILS) {
      pool.push({ e164: `+1${a.code}555${tail}`, area: a.code, city: a.city });
    }
  }
  return pool;
}

function publicState(db) {
  const d = new Date();
  return {
    demo: true,
    ai: AI ? { enabled: true, model: AI.models[0], models: AI.models } : { enabled: false },
    today: dayKey(d),
    now: d.toISOString(),
    business: db.business,
    agent: db.agent,
    number: db.number,
    areas: AREAS,
    bookings: db.bookings,
    calls: db.calls,
  };
}

// "Do you take walk-ins? - Yes." / "Q: ... A: ..." / "Do you ...: Yes."  One per line.
function parseFaqs(text) {
  const out = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let m = /^q:\s*(.+?)\s*[-\u2013]?\s*a:\s*(.+)$/i.exec(line);
    if (m) {
      out.push({ q: m[1].replace(/[-\u2013]\s*$/, "").trim(), a: m[2].trim() });
      continue;
    }
    m = /^(.+?)\s+[-\u2013]\s+(.+)$/.exec(line);
    if (m) {
      out.push({ q: m[1].trim(), a: m[2].trim() });
      continue;
    }
    m = /^(.+?):\s+(.+)$/.exec(line);
    if (m) {
      out.push({ q: m[1].trim(), a: m[2].trim() });
    }
  }
  return out.slice(0, 12);
}

app.get("/api/health", (req, res) => {
  res.json({ ok: true });
});

app.get("/api/state", (req, res) => {
  res.json(publicState(session(req, res)));
});

app.post("/api/business", (req, res) => {
  const db = session(req, res);
  const b = req.body || {};
  const name = String(b.name || "").trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: "Add a business name." });

  const openMin = parseHm(b.open);
  const closeMin = parseHm(b.close);
  if (openMin == null || closeMin == null || closeMin <= openMin) {
    return res.status(400).json({ error: "Add opening and closing times, for example 09:00 and 18:00." });
  }

  const days = Array.isArray(b.days)
    ? [...new Set(b.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))]
    : [];
  if (!days.length) return res.status(400).json({ error: "Pick at least one working day." });

  const services = (Array.isArray(b.services) ? b.services : [])
    .map((s) => ({
      name: String(s?.name || "").trim().slice(0, 40),
      price: Number(s?.price),
      minutes: Number(s?.minutes) || 30,
    }))
    .filter((s) => s.name && Number.isFinite(s.price) && s.price >= 0)
    .map((s) => ({
      ...s,
      price: Math.round(s.price * 100) / 100,
      minutes: Math.min(240, Math.max(5, Math.round(s.minutes))),
    }))
    .slice(0, 8);
  if (!services.length) {
    return res.status(400).json({ error: "Add at least one service with a name and a price." });
  }

  const transferRaw = String(b.transferPhone || "").trim();
  const transferPhone = transferRaw ? normalizePhone(transferRaw) : null;
  if (transferRaw && !transferPhone) {
    return res.status(400).json({ error: "The transfer number is not valid. Use 10 digits, for example 732-555-0120." });
  }

  const business = {
    id: "biz-1",
    name,
    type: String(b.type || "").trim().slice(0, 40),
    address: String(b.address || "").trim().slice(0, 120),
    open: b.open,
    close: b.close,
    days: days.sort(),
    services,
    faqs: parseFaqs(b.faqs),
    transferPhone,
    aiDisclosure: b.aiDisclosure !== false,
    recordingLine: b.recordingLine !== false,
    createdAt: now(),
  };

  Object.assign(db, fresh());
  db.business = business;
  db.agent = buildAgentConfig(business);
  res.status(201).json({ state: publicState(db) });
});

app.get("/api/numbers", (req, res) => {
  const db = session(req, res);
  if (!db.business) return res.status(409).json({ error: "Create the business first." });
  const area = String(req.query.area || "201");
  if (!AREAS.some((a) => a.code === area)) {
    return res.status(400).json({ error: "Pick one of the listed area codes." });
  }
  const numbers = numberPool()
    .filter((n) => n.area === area && (!db.number || n.e164 !== db.number.e164))
    .map((n) => ({ ...n, display: fmtPhone(n.e164) }));
  res.json({ numbers });
});

app.post("/api/numbers/claim", (req, res) => {
  const db = session(req, res);
  if (!db.business) return res.status(409).json({ error: "Create the business first." });
  if (db.number) return res.status(409).json({ error: "This business already has a number." });
  const e164 = String(req.body?.e164 || "");
  const found = numberPool().find((n) => n.e164 === e164);
  if (!found) return res.status(400).json({ error: "Pick one of the numbers from the list." });
  db.number = { ...found, display: fmtPhone(e164), claimedAt: now() };
  res.status(201).json({ state: publicState(db) });
});

app.post("/api/calls", (req, res) => {
  const db = session(req, res);
  if (!db.business) return res.status(409).json({ error: "Create the business first." });
  if (!db.number) return res.status(409).json({ error: "Get a phone number first." });
  if (db.calls.some((c) => c.status === "active")) {
    return res.status(409).json({ error: "A call is already active. End it first." });
  }
  const call = {
    id: `call-${db.calls.length + 1}`,
    businessId: db.business.id,
    to: db.number.display,
    from: DEMO_CALLER,
    status: "active",
    startedAt: now(),
    endedAt: null,
    turns: [{ role: "agent", text: db.agent.greeting, at: now() }],
    toolCalls: [],
    stage: "idle",
    pending: null,
    collected: {},
    booking: null,
    message: null,
    transferred: false,
    summary: "",
  };
  db.calls.unshift(call);
  res.status(201).json({ callId: call.id, state: publicState(db) });
});

app.post("/api/calls/:id/messages", async (req, res) => {
  const db = session(req, res);
  const call = db.calls.find((c) => c.id === req.params.id);
  if (!call) return res.status(404).json({ error: "Call not found." });
  if (call.status !== "active") return res.status(409).json({ error: "This call has ended." });
  const text = String(req.body?.text || "").trim().slice(0, 500);
  if (!text) return res.status(400).json({ error: "Type what the caller says." });

  call.turns.push({ role: "caller", text, at: now() });
  const out = handleMessage(call, text, {
    business: db.business,
    agent: db.agent,
    bookings: db.bookings,
    now: new Date(),
    nextBookingId: () => ++db.seq.booking,
  });
  let reply = out.reply;
  if (out.fallback && AI) {
    // aiTry keeps the result for each model (ok, HTTP 429, timeout…) on the call.
    const diag = [];
    const smart = await answerWithAi({
      prompt: db.agent.prompt,
      call,
      text,
      config: AI,
      diag,
    });
    call.aiTry = diag;
    if (smart) {
      // The AI answered, so the call stays as it was: no message prompt.
      reply = smart;
      call.stage = "idle";
      call.pending = null;
      call.messageReason = null;
    }
  }
  call.toolCalls.push(...out.toolCalls);
  call.turns.push({ role: "agent", text: reply, at: now() });
  res.json({ reply, toolCalls: out.toolCalls, state: publicState(db) });
});

app.post("/api/calls/:id/end", (req, res) => {
  const db = session(req, res);
  const call = db.calls.find((c) => c.id === req.params.id);
  if (!call) return res.status(404).json({ error: "Call not found." });
  if (call.status !== "active") return res.status(409).json({ error: "This call already ended." });
  call.status = "ended";
  call.endedAt = now();
  call.summary = summarizeCall(call);
  call.stage = "idle";
  call.pending = null;
  res.json({ state: publicState(db) });
});

app.post("/api/reset", (req, res) => {
  const db = session(req, res);
  Object.assign(db, fresh());
  res.json({ state: publicState(db) });
});

app.use("/api", (req, res) => {
  res.status(404).json({ error: "Not found." });
});

const dist = path.join(__dirname, "dist");
app.use(express.static(dist));
app.use((req, res) => {
  res.sendFile(path.join(dist, "index.html"));
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Ringline demo is running at http://localhost:${PORT}`);
});
