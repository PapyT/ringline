// Ringline CRM layer: API keys, contacts, bookings from outside, and webhooks.
// Webhooks send a signed POST to the customer's URL when something happens
// (a booking, a call, a message, a contact change).
import crypto from "node:crypto";
import { dayKey, fmtPhone, fmtTime, normalizePhone, parseHm } from "./agent.js";

export const WEBHOOK_EVENTS = [
  "call.started",
  "call.ended",
  "booking.created",
  "booking.cancelled",
  "message.taken",
  "contact.created",
  "contact.updated",
];

// ---------- API keys ----------

export function newApiKey(label = "") {
  const key = `rl_${crypto.randomBytes(24).toString("hex")}`;
  return {
    key,
    record: {
      id: `key-${crypto.randomBytes(4).toString("hex")}`,
      label: String(label || "").trim().slice(0, 40) || "API key",
      hint: key.slice(-4),
      hash: hashKey(key),
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
    },
  };
}

export function hashKey(key) {
  return crypto.createHash("sha256").update(String(key)).digest("hex");
}

export function publicKey(k) {
  return {
    id: k.id,
    label: k.label,
    hint: k.hint,
    createdAt: k.createdAt,
    lastUsedAt: k.lastUsedAt,
  };
}

// ---------- contacts (the CRM's address book inside Ringline) ----------

// Create a contact, or update the one with the same phone (or email).
// Returns { contact, created } or { error, status }.
export function upsertContact(db, input, now = new Date()) {
  const b = input || {};
  const name = String(b.name || "").trim().slice(0, 80);
  const email = String(b.email || "").trim().toLowerCase().slice(0, 120);
  const phoneRaw = String(b.phone || "").trim();
  const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
  if (phoneRaw && !phone) {
    return { error: "The phone number is not valid. Use 10 digits, for example 732-555-0101.", status: 400 };
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: "The email address is not valid.", status: 400 };
  }
  if (!name && !phone && !email) {
    return { error: "Add a name, a phone number or an email.", status: 400 };
  }
  const tags = Array.isArray(b.tags)
    ? [...new Set(b.tags.map((t) => String(t).trim().slice(0, 30)).filter(Boolean))].slice(0, 12)
    : undefined;
  const notes = b.notes === undefined ? undefined : String(b.notes || "").slice(0, 2000);
  const source = b.source === undefined ? undefined : String(b.source || "").slice(0, 40);

  let existing = null;
  if (phone) existing = db.contacts.find((c) => c.phone === phone) || null;
  if (!existing && email) existing = db.contacts.find((c) => c.email === email) || null;

  if (existing) {
    if (name) existing.name = name;
    if (phone) existing.phone = phone;
    if (email) existing.email = email;
    if (tags) existing.tags = tags;
    if (notes !== undefined) existing.notes = notes;
    if (source !== undefined) existing.source = source;
    existing.updatedAt = now.toISOString();
    return { contact: existing, created: false };
  }

  const contact = {
    id: `ct-${++db.seq.contact}`,
    name: name || fmtPhone(phone) || email,
    phone: phone || null,
    email: email || null,
    tags: tags || [],
    notes: notes || "",
    source: source || "api",
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  db.contacts.push(contact);
  return { contact, created: true };
}

// ---------- bookings from a CRM or another channel ----------

// Validate and save a booking that did not come from a phone call.
// Rules match the agent's calendar: working day, inside hours, not in the past, no clash.
export function bookFromApi(db, input, now = new Date()) {
  const b = db.business;
  const b0 = input || {};
  if (!b) return { error: "Create the business first.", status: 409 };
  const wanted = String(b0.service || "").trim().toLowerCase();
  const service = b.services.find((s) => s.name.toLowerCase() === wanted);
  if (!service) {
    return { error: `Pick a service: ${b.services.map((s) => s.name).join(", ")}.`, status: 400 };
  }
  const start = new Date(String(b0.start || ""));
  if (Number.isNaN(start.getTime())) {
    return {
      error: "Add a start time in ISO format, for example 2026-12-29T14:00:00. Add a time zone, for example 2026-12-29T14:00:00-05:00.",
      status: 400,
    };
  }
  const open = parseHm(b.open);
  const close = parseHm(b.close);
  const startMin = start.getHours() * 60 + start.getMinutes();
  const end = new Date(start.getTime() + service.minutes * 60000);
  const endMin = startMin + service.minutes;
  if (!b.days.includes(start.getDay())) {
    return { error: `${b.name} is closed on ${dayKey(start)}. Working days: ${b.days.join(", ")} (0 is Sunday).`, status: 400 };
  }
  if (startMin < open || endMin > close) {
    return { error: `${service.name} takes ${service.minutes} minutes and must fit inside ${b.open} to ${b.close}.`, status: 400 };
  }
  if (start.getTime() < now.getTime()) {
    return { error: "The start time is in the past.", status: 400 };
  }
  const clash = db.bookings.some(
    (x) => x.businessId === b.id && start < new Date(x.end) && new Date(x.start) < end
  );
  if (clash) return { error: "That time overlaps another booking.", status: 409 };

  const name = String(b0.name || "").trim().slice(0, 40) || "Caller";
  const phoneRaw = String(b0.phone || "").trim();
  const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
  if (phoneRaw && !phone) {
    return { error: "The phone number is not valid. Use 10 digits, for example 732-555-0101.", status: 400 };
  }
  const booking = {
    id: `bk-${++db.seq.booking}`,
    businessId: b.id,
    service: service.name,
    price: service.price,
    minutes: service.minutes,
    start: start.toISOString(),
    end: end.toISOString(),
    day: dayKey(start),
    timeLabel: `${fmtTime(startMin)} – ${fmtTime(endMin)}`,
    callerName: name,
    callerPhone: phone || null,
    callId: null,
    source: String(b0.source || "api").slice(0, 20),
    notes: String(b0.notes || "").slice(0, 500),
    status: "booked",
    createdAt: now.toISOString(),
  };
  db.bookings.push(booking);
  return { booking };
}

// ---------- webhooks ----------

export function isPrivateHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (h === "::1" || h === "::") return true;
  if (h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80")) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const a = Number(m[1]);
  const c = Number(m[2]);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && c === 254) return true;
  if (a === 172 && c >= 16 && c <= 31) return true;
  if (a === 192 && c === 168) return true;
  if (a === 100 && c >= 64 && c <= 127) return true;
  return false;
}

export function checkWebhookUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || "").trim());
  } catch {
    return "Add a full webhook URL, for example https://crm.example.com/hooks/ringline.";
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    return "The webhook URL must start with http:// or https://.";
  }
  if (process.env.WEBHOOK_ALLOW_PRIVATE !== "true" && isPrivateHost(u.hostname)) {
    return "The webhook URL must be a public address. Local and private addresses are blocked.";
  }
  return null;
}

export function addWebhook(db, input) {
  const url = String(input?.url || "").trim().slice(0, 500);
  const bad = checkWebhookUrl(url);
  if (bad) return { error: bad, status: 400 };
  let events = Array.isArray(input?.events) && input.events.length ? [...new Set(input.events.map(String))] : ["*"];
  const unknown = events.find((e) => e !== "*" && !WEBHOOK_EVENTS.includes(e));
  if (unknown) {
    return { error: `Unknown event "${unknown}". Use ${WEBHOOK_EVENTS.join(", ")}, or * for all.`, status: 400 };
  }
  if (db.webhooks.length >= 10) return { error: "You already have 10 webhooks. Delete one first.", status: 409 };
  const secret = `whsec_${crypto.randomBytes(24).toString("hex")}`;
  const webhook = {
    id: `wh-${++db.seq.webhook}`,
    url,
    events,
    secret,
    active: true,
    createdAt: new Date().toISOString(),
  };
  db.webhooks.push(webhook);
  return { webhook };
}

export function publicWebhook(w) {
  return {
    id: w.id,
    url: w.url,
    events: w.events,
    active: w.active,
    secretHint: `whsec_…${w.secret.slice(-4)}`,
    createdAt: w.createdAt,
  };
}

// X-Ringline-Signature header value: "sha256=<hex>" of the exact body sent.
export function signWebhook(secret, rawBody) {
  return "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Send one event to one webhook. One retry on a failure or a non-2xx reply.
export async function deliverWebhook(db, webhook, event, opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;
  const timeoutMs = opts.timeoutMs ?? 5000;
  const retries = opts.retries ?? 1;
  const retryDelayMs = opts.retryDelayMs ?? 300;
  const rawBody = JSON.stringify(event);
  const started = Date.now();
  let status = "failed";
  let httpStatus = null;
  let error = null;
  let attempts = 0;
  for (let i = 0; i <= retries; i++) {
    attempts++;
    try {
      const res = await fetchImpl(webhook.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Ringline-Webhooks/1.0",
          "X-Ringline-Event": event.type,
          "X-Ringline-Delivery": event.id,
          "X-Ringline-Signature": signWebhook(webhook.secret, rawBody),
        },
        body: rawBody,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      httpStatus = res.status;
      if (res.status >= 200 && res.status < 300) {
        status = "ok";
        error = null;
        break;
      }
      error = `HTTP ${res.status}`;
    } catch (e) {
      httpStatus = null;
      error = e?.name === "TimeoutError" || e?.name === "AbortError" ? "timeout" : "network error";
    }
    if (i < retries && retryDelayMs > 0) await sleep(retryDelayMs);
  }
  const delivery = {
    id: `dlv-${++db.seq.delivery}`,
    webhookId: webhook.id,
    eventId: event.id,
    event: event.type,
    url: webhook.url,
    status,
    httpStatus,
    error,
    attempts,
    ms: Date.now() - started,
    at: new Date().toISOString(),
  };
  db.deliveries.unshift(delivery);
  if (db.deliveries.length > 100) db.deliveries.length = 100;
  return delivery;
}

// Save an event and send it to every webhook that listens for this type.
// Returns the deliveries (empty when no webhook listens).
export async function emitEvent(db, type, data, opts = {}) {
  const event = {
    id: `evt-${++db.seq.event}`,
    type,
    createdAt: new Date().toISOString(),
    data: data || {},
  };
  db.events.push(event);
  if (db.events.length > 200) db.events.shift();
  const hooks = db.webhooks.filter((w) => w.active && (w.events.includes("*") || w.events.includes(type)));
  const deliveries = [];
  for (const hook of hooks) {
    deliveries.push(await deliverWebhook(db, hook, event, opts));
  }
  return { event, deliveries };
}
