import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAgentConfig,
  dayKey,
  handleMessage,
  parseDay,
  parseTime,
  slotsForDay,
  summarizeCall,
} from "../agent.js";

// Monday 28 Dec 2026, 10:00 local time.
const MON = new Date(2026, 11, 28, 10, 0, 0);

function makeBusiness(over = {}) {
  return {
    id: "biz-1",
    name: "Bloom Studio",
    type: "Hair salon",
    address: "14 George Street, New Brunswick, NJ",
    open: "09:00",
    close: "18:00",
    days: [1, 2, 3, 4, 5, 6],
    services: [
      { name: "Haircut", price: 35, minutes: 30 },
      { name: "Hair colour", price: 95, minutes: 90 },
      { name: "Beard trim", price: 15, minutes: 15 },
    ],
    faqs: [
      { q: "Do you take walk-ins?", a: "Yes, when we have a free chair." },
      { q: "Is there parking?", a: "Yes, free parking behind the shop." },
    ],
    transferPhone: "+17325550120",
    aiDisclosure: true,
    recordingLine: true,
    ...over,
  };
}

function session(business, now, bookings = []) {
  const call = {
    id: "call-1",
    businessId: business.id,
    to: "+1 (201) 555-0142",
    from: "+1 (201) 555-0188",
    status: "active",
    turns: [],
    toolCalls: [],
    stage: "idle",
    pending: null,
    collected: {},
    booking: null,
    message: null,
    transferred: false,
    summary: "",
  };
  let seq = 0;
  const say = (text) =>
    handleMessage(call, text, {
      business,
      bookings,
      now,
      nextBookingId: () => ++seq,
    });
  return { call, say, bookings };
}

test("agent config greets with the name and legal lines, and the prompt lists prices", () => {
  const agent = buildAgentConfig(makeBusiness());
  assert.match(agent.greeting, /Bloom Studio/);
  assert.match(agent.greeting, /AI assistant/);
  assert.match(agent.greeting, /recorded/);
  assert.match(agent.prompt, /Haircut: \$35/);
  assert.match(agent.prompt, /09:00|9:00 AM/);
  assert.ok(agent.tools.some((t) => t.name === "book_slot"));
});

test("legal lines can be turned off in the form", () => {
  const agent = buildAgentConfig(makeBusiness({ aiDisclosure: false, recordingLine: false }));
  assert.equal(/AI assistant/.test(agent.greeting), false);
  assert.equal(/recorded/.test(agent.greeting), false);
  assert.match(agent.greeting, /Bloom Studio/);
});

test("slots: closed days, past times and booked slots are not offered", () => {
  const b = makeBusiness();
  const sun = new Date(2026, 11, 27); // Sunday
  assert.equal(slotsForDay(b, [], sun, 30, MON).length, 0);

  const tue = new Date(2026, 11, 29);
  assert.equal(slotsForDay(b, [], tue, 30, MON).length, 18); // 09:00 to 17:30

  const bookings = [
    {
      id: "bk-x",
      businessId: "biz-1",
      start: new Date(2026, 11, 29, 14, 0).toISOString(),
      end: new Date(2026, 11, 29, 14, 30).toISOString(),
    },
  ];
  const open = slotsForDay(b, bookings, tue, 30, MON).map((d) => d.getHours() * 60 + d.getMinutes());
  assert.equal(open.length, 17);
  assert.equal(open.includes(14 * 60), false);

  // Today at 10:00: slots before 10:15 are gone.
  const today = slotsForDay(b, [], new Date(2026, 11, 28), 30, MON);
  assert.equal(today[0].getHours() * 60 + today[0].getMinutes(), 10 * 60 + 30);
});

test("time and day words parse in plain English", () => {
  assert.equal(parseTime("2pm"), 14 * 60);
  assert.equal(parseTime("at 2"), 14 * 60);
  assert.equal(parseTime("11:30 am"), 11 * 60 + 30);
  assert.equal(parseTime("morning"), 9 * 60);
  assert.equal(dayKey(parseDay("tomorrow", MON)), "2026-12-29");
  assert.equal(dayKey(parseDay("today", MON)), "2026-12-28");
  assert.equal(dayKey(parseDay("sunday", MON)), "2027-01-03");
});

test("full booking: caller books a haircut tomorrow at 2pm", () => {
  const b = makeBusiness();
  const { call, say, bookings } = session(b, MON);

  const firstOut = say("Hi, I want to book a haircut tomorrow at 2pm");
  assert.equal(call.stage, "booking_name");
  assert.equal(bookings.length, 0);
  assert.match(firstOut.reply, /Tue 29 Dec at 2:00 PM/);
  assert.match(firstOut.reply, /name/);

  const out = say("Sam");
  assert.equal(call.stage, "idle");
  assert.equal(bookings.length, 1);
  const bk = bookings[0];
  assert.equal(bk.service, "Haircut");
  assert.equal(bk.price, 35);
  assert.equal(bk.callerName, "Sam");
  const start = new Date(bk.start);
  assert.equal(dayKey(start), "2026-12-29");
  assert.equal(start.getHours(), 14);
  assert.equal(start.getMinutes(), 0);
  assert.match(out.reply, /^Booked! Haircut for Sam on Tue 29 Dec at 2:00 PM/);

  const names = [...firstOut.toolCalls, ...out.toolCalls].map((t) => t.name);
  assert.ok(names.includes("check_slots"));
  assert.ok(names.includes("book_slot"));

  assert.match(summarizeCall(call), /Appointment booked: Haircut for Sam, Tue 29 Dec at 2:00 PM/);
});

test("double booking is blocked: a taken time is never offered again", () => {
  const b = makeBusiness();
  const first = session(b, MON);
  first.say("book a haircut tomorrow at 2pm");
  first.say("Sam");
  assert.equal(first.bookings.length, 1);

  const second = session(b, MON, first.bookings);
  const out = second.say("I want a haircut tomorrow at 2pm");
  assert.equal(second.call.stage, "booking_slot");
  assert.match(out.reply, /not open/);
  const offered = second.call.pending.slots.map((s) => {
    const d = new Date(s);
    return `${dayKey(d)} ${d.getHours()}:${d.getMinutes()}`;
  });
  assert.equal(offered.includes("2026-12-29 14:0"), false);
  assert.equal(offered.length, 3);

  const pick = second.say("1");
  assert.equal(second.call.stage, "booking_name");
  assert.match(pick.reply, /works/);
  second.say("Jo");
  assert.equal(second.bookings.length, 2);
  assert.equal(second.bookings[0].start, first.bookings[0].start);
  assert.notEqual(second.bookings[1].start, second.bookings[0].start);
});

test("service is asked when the caller does not say which one", () => {
  const b = makeBusiness();
  const { call, say } = session(b, MON);
  let out = say("I want to book an appointment");
  assert.equal(call.stage, "booking_service");
  assert.match(out.reply, /Which service/);
  out = say("hair colour");
  assert.equal(call.stage, "booking_slot");
  assert.ok(out.toolCalls.some((t) => t.name === "check_slots"));
});

test("price, hours and FAQ answers come from the business profile", () => {
  const b = makeBusiness();
  const { say } = session(b, MON);
  assert.match(say("How much is a haircut?").reply, /\$35/);
  assert.match(say("What time do you close?").reply, /9:00 AM to 6:00 PM/);
  assert.match(say("Are you open on Sunday?").reply, /closed/);
  assert.match(say("Is there parking?").reply, /free parking behind the shop/);
  assert.match(say("Do you take walk-ins?").reply, /free chair/);
});

test("talk to a person transfers the call", () => {
  const b = makeBusiness();
  const { call, say } = session(b, MON);
  const out = say("Can I talk to a person?");
  assert.equal(call.transferred, true);
  assert.ok(out.toolCalls.some((t) => t.name === "transfer_call"));
  assert.match(out.reply, /\+1 \(732\) 555-0120/);
  assert.match(summarizeCall(call), /transferred/);
});

test("with no transfer number the agent takes a message", () => {
  const b = makeBusiness({ transferPhone: null });
  const { call, say } = session(b, MON);
  say("Can I talk to a person?");
  assert.equal(call.stage, "message_name");
  say("Jo");
  assert.equal(call.stage, "message_phone");
  say("732 555 0101");
  assert.equal(call.stage, "idle");
  assert.equal(call.message.phone, "+17325550101");
  assert.match(summarizeCall(call), /call back on \+1 \(732\) 555-0101/);
});

test("an unknown question falls back to a message, then a calendar has no fake booking", () => {
  const b = makeBusiness();
  const { call, say, bookings } = session(b, MON);
  let out = say("Do you do wedding parties?");
  assert.equal(call.stage, "message_name");
  assert.match(out.reply, /What is your name/);
  say("Jo");
  out = say("732-555-0101");
  assert.equal(call.stage, "idle");
  assert.equal(bookings.length, 0);
  assert.ok(out.toolCalls.some((t) => t.name === "take_message"));
  assert.match(summarizeCall(call), /Took a message for Jo/);
});
