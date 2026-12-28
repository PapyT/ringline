// Optional AI answers for questions the rule engine cannot answer.
// Off by default: with no key, no network call is made and the demo stays rule based.
// Works with any OpenAI-compatible chat API (Google Gemini free tier by default;
// Groq, BazaarLink and others work through AI_BASE_URL and AI_MODEL).
// AI_MODEL can hold several models, separated by commas. Ringline tries them in
// order and moves to the next one when a model fails, is slow, or hits its limit.

const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
const DEFAULT_MODEL = "gemini-3.8-flash";
export const MAX_MODELS = 20;

export const AI_RULES = [
  "You are on a live phone call. Answer in 1 or 2 short sentences, in plain spoken English.",
  "Use only the BUSINESS PROFILE facts above. Never invent prices, hours, services or times.",
  "If the profile does not have the answer, say you are not sure and offer to take a message.",
  "Do not book, change or confirm appointments. The phone system handles bookings.",
  "No medical or legal advice. No payments by phone.",
];

export function aiConfig(env = process.env) {
  const key = String(env.AI_API_KEY || "").trim();
  if (!key) return null;
  const models = [...new Set(
    String(env.AI_MODEL || DEFAULT_MODEL)
      .split(",")
      .map((m) => m.trim())
      .filter(Boolean)
  )].slice(0, MAX_MODELS);
  return {
    key,
    baseUrl: String(env.AI_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, ""),
    models,
  };
}

// System prompt = the Ringline prompt built from the form + short call rules.
// History = the last few turns of the call, without the greeting.
export function buildAiMessages(prompt, call, text) {
  const system = [prompt, "", "HOW TO ANSWER THIS QUESTION", ...AI_RULES.map((r) => `- ${r}`)].join("\n");
  const turns = [...(call.turns || [])];
  const last = turns[turns.length - 1];
  if (!last || last.role !== "caller" || last.text !== text) {
    turns.push({ role: "caller", text });
  }
  const skipGreeting = turns.length > 1 && turns[0].role === "agent";
  const recent = (skipGreeting ? turns.slice(1) : turns).slice(-11);
  const messages = [{ role: "system", content: system }];
  for (const t of recent) {
    messages.push({
      role: t.role === "agent" ? "assistant" : "user",
      content: String(t.text || "").slice(0, 600),
    });
  }
  return messages;
}

async function askModel(config, model, messages, fetchImpl, timeoutMs) {
  const isTimeout = (e) => {
    const name = String(e?.name || "");
    return name === "TimeoutError" || name === "AbortError";
  };
  // max_tokens is a ceiling, not a spend. Reasoning models count their thinking
  // against it, so a small number gives an empty reply (finish_reason "length").
  const body = {
    model,
    messages,
    temperature: 0.3,
    max_tokens: 500,
  };
  // OpenRouter: turn thinking off (a phone reply is 1 or 2 short lines) and keep
  // any thinking out of the reply text. Models that need thinking fail and are skipped.
  if (/openrouter\.ai/.test(config.baseUrl)) body.reasoning = { effort: "none", exclude: true };
  let res;
  try {
    res = await fetchImpl(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    return { reply: null, reason: isTimeout(e) ? "timeout" : "network error" };
  }
  if (!res?.ok) return { reply: null, reason: `HTTP ${res?.status || "error"}` };
  let data;
  try {
    data = await res.json();
  } catch (e) {
    return { reply: null, reason: isTimeout(e) ? "timeout" : "bad JSON" };
  }
  const reply = String(data?.choices?.[0]?.message?.content || "")
    .replace(/\s+/g, " ")
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .trim()
    .slice(0, 500);
  return reply ? { reply, reason: "ok" } : { reply: null, reason: "empty reply" };
}

// Returns a short reply, or null when the AI is off, slow, or fails on every model.
// Models are tried in order. Each model gets its own short time slice, so one
// slow or dead model cannot use up the whole wait; the next model gets a turn.
// Pass an array as diag to collect what happened for each model (for the call log).
export async function answerWithAi({
  prompt,
  call,
  text,
  config,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
  perModelTimeoutMs = 6000,
  diag = null,
}) {
  if (!config?.key) return null;
  const models = Array.isArray(config.models) ? config.models : config.model ? [config.model] : [];
  if (!models.length) return null;
  const messages = buildAiMessages(prompt, call, text);
  const deadline = Date.now() + timeoutMs;
  for (const model of models) {
    const left = deadline - Date.now();
    if (left < 1500) break;
    const attemptMs = Math.min(left, perModelTimeoutMs);
    const started = Date.now();
    const { reply, reason } = await askModel(config, model, messages, fetchImpl, attemptMs);
    if (Array.isArray(diag)) diag.push({ model, ms: Date.now() - started, result: reason });
    if (reply) return reply;
  }
  return null;
}
