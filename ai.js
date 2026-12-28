// Optional AI answers for questions the rule engine cannot answer.
// Off by default: with no key, no network call is made and the demo stays rule based.
// Works with any OpenAI-compatible chat API (Google Gemini free tier by default;
// Groq, OpenRouter and others work through AI_BASE_URL and AI_MODEL).

const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
const DEFAULT_MODEL = "gemini-3.8-flash";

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
  return {
    key,
    baseUrl: String(env.AI_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, ""),
    model: String(env.AI_MODEL || DEFAULT_MODEL).trim(),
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

// Returns a short reply, or null when the AI is off, slow, or fails.
// The caller keeps the rule-based reply when this returns null.
export async function answerWithAi({ prompt, call, text, config, fetchImpl = globalThis.fetch, timeoutMs = 9000 }) {
  if (!config?.key) return null;
  let res;
  try {
    res = await fetchImpl(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        messages: buildAiMessages(prompt, call, text),
        temperature: 0.3,
        max_tokens: 160,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return null;
  }
  if (!res?.ok) return null;
  let data;
  try {
    data = await res.json();
  } catch {
    return null;
  }
  const reply = String(data?.choices?.[0]?.message?.content || "")
    .replace(/\s+/g, " ")
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .trim()
    .slice(0, 500);
  return reply || null;
}
