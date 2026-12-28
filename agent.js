// Ringline agent engine (demo).
// Rule based on purpose: the demo runs with no API keys and no cost.
// In live mode the same agent config (greeting, prompts, tools, rules) is sent
// to a voice platform such as Retell AI or Vapi.

export const DAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export const TOOLS = [
  { name: "check_slots", what: "Look for open times on the built-in calendar." },
  { name: "book_slot", what: "Book an open time for a service." },
  { name: "take_message", what: "Save the caller's name and number for a callback." },
  { name: "transfer_call", what: "Send the caller to the owner's phone." },
];

export const RULES = [
  { id: "use-tools", text: "Bookings and callbacks only happen through tools. Never make up an open time." },
  { id: "no-new-facts", text: "Prices, hours and answers come only from the business profile." },
  { id: "say-ai", text: "Say that this is an AI assistant at the start of the call." },
  { id: "say-recording", text: "Say that the call is recorded at the start of the call." },
  { id: "handover", text: "If the caller asks for a person, transfer the call." },
  { id: "limits", text: "No medical or legal advice, and no payments by phone." },
];

// ---------- small date and phone helpers ----------

export function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

export function dayKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function fmtDay(d) {
  return `${DAYS_SHORT[d.getDay()]} ${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
}

export function fmtTime(mins) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const ampm = h >= 12 ? "PM" : "AM";
  const h12 = ((h + 11) % 12) + 1;
  return `${h12}:${String(m).padStart(2, "0")} ${ampm}`;
}

export function parseHm(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || ""));
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

export function fmtPhone(e164) {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(String(e164 || ""));
  return m ? `+1 (${m[1]}) ${m[2]}-${m[3]}` : String(e164 || "");
}

export function normalizePhone(text) {
  const d = String(text || "").replace(/\D/g, "");
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d[0] === "1") return `+${d}`;
  if (d.length >= 11) return `+${d.slice(0, 11)}`;
  return null;
}

// ---------- agent config built from the business form ----------

export function buildGreeting(business) {
  const parts = [`Thanks for calling ${business.name}.`];
  parts.push(business.aiDisclosure ? "This is Ava, an AI assistant." : "This is Ava.");
  if (business.recordingLine) parts.push("This call is recorded so we can help you better.");
  parts.push("How can I help you today?");
  return parts.join(" ");
}

export function buildPrompt(business) {
  const services = business.services.length
    ? business.services.map((s) => `- ${s.name}: $${s.price}, about ${s.minutes} min`).join("\n")
    : "- (none listed)";
  const faqs = business.faqs.length
    ? business.faqs.map((f) => `- Q: ${f.q}\n  A: ${f.a}`).join("\n")
    : "- (none)";
  const days = business.days.map((d) => DAYS_SHORT[d]).join(", ");
  const open = fmtTime(parseHm(business.open));
  const close = fmtTime(parseHm(business.close));
  return [
    `You are Ava, the phone assistant for ${business.name}${business.type ? ` (${business.type})` : ""}.`,
    `At the start of every call: say the business name${business.aiDisclosure ? ", say you are an AI assistant" : ""}${business.recordingLine ? ", and say the call is recorded" : ""}.`,
    "",
    "BUSINESS PROFILE",
    `- Hours: ${open} to ${close} on ${days}`,
    business.address ? `- Address: ${business.address}` : null,
    "- Services:",
    services,
    "- Questions and answers:",
    faqs,
    business.transferPhone
      ? `- To reach a person, transfer to ${fmtPhone(business.transferPhone)}.`
      : "- No transfer number is set. Take a message instead.",
    "",
    "RULES",
    ...RULES.map((r) => `- ${r.text}`),
    "",
    "TOOLS: check_slots, book_slot, take_message, transfer_call.",
    "Use check_slots before you offer a time. Use book_slot only after the caller picks a time and gives a name.",
  ]
    .filter((line) => line !== null)
    .join("\n");
}

export function buildAgentConfig(business) {
  return {
    assistantName: "Ava",
    greeting: buildGreeting(business),
    tools: TOOLS,
    rules: RULES,
    prompt: buildPrompt(business),
  };
}

// ---------- calendar: open slots and bookings ----------

export function slotsForDay(business, bookings, day, duration, now) {
  const open = parseHm(business.open);
  const close = parseHm(business.close);
  if (open == null || close == null) return [];
  const d0 = startOfDay(day);
  if (!business.days.includes(d0.getDay())) return [];
  const minStart = now.getTime() + 15 * 60000;
  const out = [];
  for (let m = open; m + duration <= close; m += 30) {
    const s = new Date(d0);
    s.setHours(Math.floor(m / 60), m % 60, 0, 0);
    if (s.getTime() < minStart) continue;
    const e = new Date(s.getTime() + duration * 60000);
    const clash = bookings.some(
      (b) => b.businessId === business.id && s < new Date(b.end) && new Date(b.start) < e
    );
    if (!clash) out.push(s);
  }
  return out;
}

export function nextSlots(business, bookings, duration, now, limit = 3) {
  const out = [];
  for (let i = 0; i < 14 && out.length < limit; i++) {
    const day = addDays(startOfDay(now), i);
    out.push(...slotsForDay(business, bookings, day, duration, now));
  }
  return out.slice(0, limit);
}

// ---------- language helpers ----------

export function parseDay(text, now) {
  const t = text.toLowerCase();
  if (/\b(today|tonight)\b/.test(t)) return startOfDay(now);
  if (/\btomorrow\b/.test(t)) return addDays(startOfDay(now), 1);
  for (let i = 0; i < 7; i++) {
    const name = WEEKDAYS[i];
    const re = new RegExp(`\\b(${name}|${name.slice(0, 3)})\\b`);
    if (re.test(t)) {
      const offset = (i - now.getDay() + 7) % 7;
      return addDays(startOfDay(now), offset);
    }
  }
  return null;
}

export function parseTime(text, openMin = 9 * 60, closeMin = 18 * 60) {
  const t = String(text || "").toLowerCase();
  let m = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)\b/.exec(t);
  if (m) {
    let h = Number(m[1]);
    const mi = m[2] ? Number(m[2]) : 0;
    if (h < 1 || h > 12 || mi > 59) return null;
    if (m[3].startsWith("p") && h !== 12) h += 12;
    if (m[3].startsWith("a") && h === 12) h = 0;
    return h * 60 + mi;
  }
  m = /\bat\s+(\d{1,2})(?::(\d{2}))?\b/.exec(t);
  if (m) {
    let h = Number(m[1]);
    const mi = m[2] ? Number(m[2]) : 0;
    if (h > 23 || mi > 59) return null;
    if (h < 8) h += 12; // "at 2" inside business hours means 2 PM
    return h * 60 + mi;
  }
  m = /\b(\d{1,2}):(\d{2})\b/.exec(t);
  if (m) {
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (h > 23 || mi > 59) return null;
    return h * 60 + mi;
  }
  if (/\bmorning\b/.test(t)) return openMin;
  if (/\bafternoon\b/.test(t)) return Math.max(openMin, 13 * 60);
  if (/\bevening\b/.test(t)) return Math.max(openMin, closeMin - 120);
  return null;
}

const NAME_BLOCK = new Set([
  "looking", "calling", "interested", "here", "trying", "wondering", "thinking",
  "just", "not", "from", "with", "for", "the", "a", "an", "in", "on", "sorry",
]);

export function extractName(text) {
  let s = String(text || "").trim().replace(/^(no|yes|yeah|yep|sure|ok|okay|well|oh)[,\s]+/i, "");
  const m = /(?:my name is|name is|i am|i'm|it's|this is)\s+([a-z][a-z'-]{1,24})/i.exec(s);
  if (m && !NAME_BLOCK.has(m[1].toLowerCase())) s = m[1];
  const words = s
    .replace(/[^a-zA-Z' -]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .filter((w) => !["my", "name", "is", "i", "am", "im", "it", "its", "this", "the", "a", "an", "please", "thanks"].includes(w.toLowerCase()))
    .slice(0, 3);
  if (!words.length) return null;
  return words
    .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase())
    .join(" ")
    .slice(0, 40);
}

const FAQ_STOP = new Set([
  "what", "when", "where", "does", "your", "with", "this", "that", "have", "much",
  "cost", "about", "there", "they", "them", "from", "will", "would", "could", "should",
  "open", "close", "today", "tomorrow", "please", "hello", "thank", "thanks", "take",
]);

function findService(business, text) {
  const t = text.toLowerCase();
  // 1. A full service name in the text wins: "hair colour" beats "haircut".
  let best = null;
  for (const s of business.services) {
    const name = s.name.toLowerCase();
    if (t.includes(name) && (!best || name.length > best.name.length)) best = s;
  }
  if (best) return best;
  // 2. Otherwise use the longest single word: "haircut" beats the word "hair".
  let bestWord = 0;
  for (const s of business.services) {
    const words = s.name.toLowerCase().split(/\s+/).filter((w) => w.length >= 3);
    for (const w of words) {
      if (t.includes(w) && w.length > bestWord) {
        best = s;
        bestWord = w.length;
      }
    }
  }
  return best;
}

function findFaq(business, text) {
  const keys = (text.toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => !FAQ_STOP.has(w));
  if (!keys.length) return null;
  let best = null;
  let bestScore = 0;
  for (const f of business.faqs) {
    const qw = (f.q.toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => !FAQ_STOP.has(w));
    const score = qw.filter((w) => keys.includes(w)).length;
    if (score > bestScore) {
      best = f;
      bestScore = score;
    }
  }
  return best;
}

// ---------- the conversation ----------
// call: the call record (mutated). ctx: { business, bookings, now, nextBookingId }.
// Returns { reply, toolCalls } where toolCalls are the calls made in this turn.

export function handleMessage(call, text, ctx) {
  const { business, bookings, now } = ctx;
  const t = String(text || "").toLowerCase().trim();
  const toolCalls = [];
  const finish = (reply) => ({ reply, toolCalls });
  const callTool = (name, args, result) => toolCalls.push({ name, args, result, at: now.toISOString() });

  const openMin = parseHm(business.open);
  const closeMin = parseHm(business.close);
  const minutesOf = (d) => d.getHours() * 60 + d.getMinutes();

  const book = (service, start) => {
    const end = new Date(start.getTime() + service.minutes * 60000);
    const clash = bookings.some(
      (b) => b.businessId === business.id && start < new Date(b.end) && new Date(b.start) < end
    );
    if (clash) return null;
    const booking = {
      id: `bk-${ctx.nextBookingId()}`,
      businessId: business.id,
      service: service.name,
      price: service.price,
      minutes: service.minutes,
      start: start.toISOString(),
      end: end.toISOString(),
      day: dayKey(start),
      timeLabel: `${fmtTime(start.getHours() * 60 + start.getMinutes())} – ${fmtTime(end.getHours() * 60 + end.getMinutes())}`,
      callerName: call.collected.name || "Caller",
      callerPhone: call.collected.phone || call.from,
      callId: call.id,
      createdAt: now.toISOString(),
    };
    bookings.push(booking);
    call.booking = {
      service: booking.service,
      price: booking.price,
      start: booking.start,
      name: booking.callerName,
    };
    callTool(
      "book_slot",
      { service: service.name, start: `${fmtDay(start)} ${fmtTime(minutesOf(start))}`, name: booking.callerName },
      `booked ${booking.id}: ${fmtDay(start)} at ${fmtTime(minutesOf(start))}`
    );
    call.stage = "idle";
    call.pending = null;
    return booking;
  };

  const slotList = (slots) =>
    slots.map((s, i) => `${i + 1}) ${fmtDay(s)} at ${fmtTime(minutesOf(s))}`).join(", ");

  const offer = (service, slots, prefix = "") => {
    call.pending = {
      purpose: "book",
      service,
      slots: slots.map((s) => s.toISOString()),
      labels: slots.map((s) => `${fmtDay(s)} at ${fmtTime(minutesOf(s))}`),
    };
    call.stage = "booking_slot";
    callTool(
      "check_slots",
      { service: service.name, day: fmtDay(slots[0]) },
      `${slots.length} open: ${slots.map((s) => fmtTime(minutesOf(s))).join(", ")}`
    );
    return `${prefix ? prefix + " " : ""}I have these open times: ${slotList(slots)}. Which one works for you?`;
  };

  const pickSlotThenBook = (service, start) => {
    if (!call.collected.name) {
      call.pending = { purpose: "book", service, start: start.toISOString() };
      call.stage = "booking_name";
      return `${fmtDay(start)} at ${fmtTime(minutesOf(start))} works. Can I have the name for the booking?`;
    }
    const booking = book(service, start);
    if (!booking) {
      let alts = slotsForDay(business, bookings, startOfDay(start), service.minutes, now);
      if (!alts.length) alts = nextSlots(business, bookings, service.minutes, now, 3);
      return offer(service, alts.slice(0, 3), "Sorry, that time was just taken.");
    }
    return `Booked! ${booking.service} for ${booking.callerName} on ${fmtDay(start)} at ${fmtTime(minutesOf(start))}. The price is $${booking.price}. See you then.`;
  };

  const offerTimesFor = (service) => {
    const day = parseDay(t, now);
    const time = parseTime(t, openMin, closeMin);
    if (day) {
      const all = slotsForDay(business, bookings, day, service.minutes, now);
      if (time != null) {
        const exact = all.find((s) => minutesOf(s) === time);
        if (exact) {
          callTool("check_slots", { service: service.name, day: fmtDay(exact) }, `open: ${fmtTime(minutesOf(exact))}`);
          return pickSlotThenBook(service, exact);
        }
        const nextThree = nextSlots(business, bookings, service.minutes, now, 3);
        return offer(service, all.length ? all.slice(0, 3) : nextThree, `Sorry, ${fmtTime(time)} is not open on ${fmtDay(day)}.`);
      }
      if (all.length) return offer(service, all.slice(0, 3));
      return offer(service, nextSlots(business, bookings, service.minutes, now, 3), `Sorry, we have no open time on ${fmtDay(day)}.`);
    }
    return offer(service, nextSlots(business, bookings, service.minutes, now, 3));
  };

  const startBooking = (service) => {
    call.pending = null;
    if (!service) {
      if (business.services.length === 1) {
        service = business.services[0];
      } else {
        const list = business.services.map((s, i) => `${i + 1}) ${s.name} ($${s.price})`).join(", ");
        call.stage = "booking_service";
        return `I can book that. Which service do you need? ${list}.`;
      }
    }
    return offerTimesFor(service);
  };

  const startMessage = (reason, intro) => {
    call.messageReason = reason;
    if (call.collected.name) {
      call.stage = "message_phone";
      return `${intro} What is the best phone number to call you back?`;
    }
    call.stage = "message_name";
    return `${intro} What is your name?`;
  };

  // ----- answers that depend on what we asked last -----

  if (call.stage === "booking_service") {
    let service = findService(business, text);
    if (!service) {
      const idx = /^\s*(\d)\s*$/.exec(t);
      if (idx) service = business.services[Number(idx[1]) - 1] || null;
    }
    if (!service) {
      const list = business.services.map((s, i) => `${i + 1}) ${s.name} ($${s.price})`).join(", ");
      return finish(`Sorry, I did not get that. Which service do you need? ${list}.`);
    }
    return finish(startBooking(service));
  }

  if (call.stage === "booking_slot" && call.pending?.purpose === "book") {
    const service = call.pending.service;
    const slots = (call.pending.slots || []).map((s) => new Date(s));
    let pick = null;
    const word = /\b(first|second|third)\b/.exec(t);
    const num = /^\s*(\d)\s*$/.exec(t) || /\b(?:number|option|the)\s+(\d)\b/.exec(t);
    if (num) {
      const idx = Number(num[1]) - 1;
      if (idx >= 0 && idx < slots.length) pick = slots[idx];
    } else if (word) {
      const idx = ["first", "second", "third"].indexOf(word[1]);
      if (idx >= 0 && idx < slots.length) pick = slots[idx];
    }
    if (!pick) {
      const time = parseTime(t, openMin, closeMin);
      const day = parseDay(t, now);
      if (time != null) {
        pick = slots.find((s) => minutesOf(s) === time && (!day || dayKey(s) === dayKey(day))) || null;
        if (!pick) return finish(offer(service, slots, `Sorry, ${fmtTime(time)} is not open.`));
      } else if (day) {
        const all = slotsForDay(business, bookings, day, service.minutes, now);
        if (all.length) return finish(offer(service, all.slice(0, 3)));
        return finish(offer(service, nextSlots(business, bookings, service.minutes, now, 3), `Sorry, we have no open time on ${fmtDay(day)}.`));
      } else if (/\b(any|whatever|you pick|next|sure|yes|ok|okay)\b/.test(t)) {
        pick = slots[0];
      }
    }
    if (pick) return finish(pickSlotThenBook(service, pick));
    return finish(`Sorry, I did not catch that. Which time works for you? ${slotList(slots)}.`);
  }

  if (call.stage === "booking_name" && call.pending?.purpose === "book") {
    const { service, start } = call.pending;
    const name = extractName(text);
    if (!name) return finish("Sorry, I did not catch the name. What name should I put on the booking?");
    call.collected.name = name;
    const when = new Date(start);
    const booking = book(service, when);
    if (!booking) {
      const alts = nextSlots(business, bookings, service.minutes, now, 3);
      return finish(offer(service, alts, "Sorry, that time was just taken."));
    }
    return finish(`Booked! ${booking.service} for ${booking.callerName} on ${fmtDay(when)} at ${fmtTime(minutesOf(when))}. The price is $${booking.price}. See you then.`);
  }

  if (call.stage === "message_name") {
    const name = extractName(text);
    if (!name) return finish("What name should I put on the message?");
    call.collected.name = name;
    call.stage = "message_phone";
    return finish(`Thanks, ${name}. What is the best phone number to call you back?`);
  }

  if (call.stage === "message_phone") {
    const phone = normalizePhone(text);
    if (!phone) return finish("That number does not look right. Please say the phone number again.");
    call.collected.phone = phone;
    const reason = call.messageReason || "callback";
    call.message = { name: call.collected.name || "Caller", phone, reason };
    callTool("take_message", { name: call.message.name, phone: fmtPhone(phone), reason }, "saved");
    call.stage = "idle";
    return finish(`Thanks, ${call.collected.name || "there"}. I have your number ${fmtPhone(phone)} and the team will call you back.`);
  }

  // ----- general understanding -----

  const intro = /(?:my name is|this is|i am|i'm|it's)\s+([a-z][a-z'-]{1,24})/i.exec(text);
  if (intro && !NAME_BLOCK.has(intro[1].toLowerCase()) && !call.collected.name) {
    call.collected.name = intro[1][0].toUpperCase() + intro[1].slice(1).toLowerCase();
  }

  if (/\b(cancel|reschedule|move my|change my)\b/.test(t)) {
    return finish(startMessage("cancel or change a booking", "I cannot change bookings yet. I can take a message and the team will call you back."));
  }

  if (/\b(human|real person|a person|someone|speak to|talk to|transfer|manager|receptionist)\b/.test(t)) {
    if (business.transferPhone) {
      call.transferred = true;
      call.stage = "idle";
      call.pending = null;
      callTool("transfer_call", { to: fmtPhone(business.transferPhone) }, "transferring");
      return finish(`Of course. I am putting you through to a person at ${fmtPhone(business.transferPhone)} now.`);
    }
    return finish(startMessage("asked for a person", "I do not have a person to transfer you to right now. I can take a message."));
  }

  const serviceInText = findService(business, text);

  if (/\b(price|prices|cost|costs|how much|fee|fees|charge|charges|rate|rates)\b/.test(t)) {
    if (serviceInText) {
      return finish(`${serviceInText.name} is $${serviceInText.price}. It takes about ${serviceInText.minutes} minutes. Would you like to book it?`);
    }
    return finish(`Here are our prices: ${business.services.map((s) => `${s.name} $${s.price}`).join(", ")}. Would you like to book one?`);
  }

  const strongBook = /\b(book|booking|bookings|appointment|appointments|schedul\w*|slot|slots|reserve)\b/.test(t);
  const weakBook = /\b(availab\w*|come in|get a|get an|need a|need an|want a|want an|like a|like an|looking for|open time|free time)\b/.test(t);
  if (strongBook || (serviceInText && (parseDay(t, now) || parseTime(t, openMin, closeMin) != null)) || weakBook) {
    return finish(startBooking(serviceInText));
  }

  if (/\b(hours|open|close|closing|closed|opening)\b/.test(t)) {
    const day = parseDay(t, now);
    const days = business.days.map((d) => DAYS_SHORT[d]).join(", ");
    if (day) {
      const isOpen = business.days.includes(day.getDay());
      return finish(
        isOpen
          ? `Yes, we are open on ${fmtDay(day)} from ${fmtTime(openMin)} to ${fmtTime(closeMin)}.`
          : `Sorry, we are closed on ${fmtDay(day)}. We are open ${days}.`
      );
    }
    return finish(`We are open ${fmtTime(openMin)} to ${fmtTime(closeMin)} on ${days}.`);
  }

  if (/\b(address|where are you|located|location|where is|find you|parking)\b/.test(t)) {
    const faq = findFaq(business, text);
    if (faq) return finish(`${faq.a} Is there anything else I can help with?`);
    if (business.address) return finish(`We are at ${business.address}. Is there anything else I can help with?`);
  }

  const faq = findFaq(business, text);
  if (faq) return finish(`${faq.a} Is there anything else I can help with?`);

  if (/^(hi|hello|hey|hiya|good (morning|afternoon|evening))\b/.test(t)) {
    const lead = call.collected.name ? `${call.collected.name}, how` : "How";
    return finish(`Hello! ${lead} can I help? I can book a service, share prices or hours, or take a message.`);
  }

  if (/\b(thanks|thank you|that's all|that is all|nothing else|bye|goodbye|that's it)\b/.test(t)) {
    return finish(`You're welcome${call.collected.name ? ", " + call.collected.name : ""}. Goodbye!`);
  }

  // fallback: true tells the server that an AI model may answer this question instead.
  return {
    ...finish(startMessage("question the agent could not answer", "I'm not sure about that one. I can take a message and the team will call you back.")),
    fallback: true,
  };
}

export function summarizeCall(call) {
  if (call.booking) {
    const s = new Date(call.booking.start);
    return `Appointment booked: ${call.booking.service} for ${call.booking.name}, ${fmtDay(s)} at ${fmtTime(s.getHours() * 60 + s.getMinutes())}.`;
  }
  if (call.message) {
    return `No booking. Took a message for ${call.message.name}, call back on ${fmtPhone(call.message.phone)}.`;
  }
  if (call.transferred) return "No booking. The caller asked for a person and the call was transferred.";
  return "No booking and no message taken.";
}
