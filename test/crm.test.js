import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  WEBHOOK_EVENTS,
  addWebhook,
  bookFromApi,
  checkWebhookUrl,
  deliverWebhook,
  emitEvent,
  hashKey,
  newApiKey,
  publicKey,
  publicWebhook,
  signWebhook,
  upsertContact,
} from "../crm.js";

// Monday 28 Dec 2026, 10:00 local time.
const MON = new Date(2026, 11, 28, 10, 0, 0);

function makeDb() {
  return {
    business: {
      id: "biz-1",
      name: "Bloom Studio",
      type: "Hair salon",
      open: "09:00",
      close: "18:00",
      days: [1, 2, 3, 4, 5, 6],
      services: [
        { name: "Haircut", price: 35, minutes: 30 },
        { name: "Hair colour", price: 95, minutes: 90 },
      ],
    },
    bookings: [],
    contacts: [],
    webhooks: [],
    deliveries: [],
    events: [],
    seq: { booking: 0, contact: 0, webhook: 0, delivery: 0, event: 0 },
  };
}

test("API keys start with rl_, are stored as a hash, and the public view hides the secret", () => {
  const { key, record } = newApiKey("HubSpot");
  assert.match(key, /^rl_[0-9a-f]{48}$/);
  assert.equal(record.hash, hashKey(key));
  assert.equal(record.label, "HubSpot");
  assert.equal(record.hint, key.slice(-4));
  const pub = publicKey(record);
  assert.equal(JSON.stringify(pub).includes(key), false);
  assert.equal(JSON.stringify(pub).includes(record.hash), false);
});

test("contacts: create, then update by phone, and bad input is refused", () => {
  const db = makeDb();
  const first = upsertContact(db, { name: "Sam Lee", phone: "732-555-0101", email: "Sam@Example.com", source: "hubspot" }, MON);
  assert.equal(first.created, true);
  assert.equal(first.contact.id, "ct-1");
  assert.equal(first.contact.phone, "+17325550101");
  assert.equal(first.contact.email, "sam@example.com");

  const again = upsertContact(db, { phone: "+1 (732) 555-0101", notes: "Wants colour next time", tags: ["vip", "vip"] }, MON);
  assert.equal(again.created, false);
  assert.equal(again.contact.id, "ct-1");
  assert.equal(again.contact.name, "Sam Lee");
  assert.equal(again.contact.notes, "Wants colour next time");
  assert.deepEqual(again.contact.tags, ["vip"]);
  assert.equal(db.contacts.length, 1);

  assert.equal(upsertContact(db, { phone: "123" }, MON).status, 400);
  assert.equal(upsertContact(db, { email: "not-an-email" }, MON).status, 400);
  assert.equal(upsertContact(db, {}, MON).status, 400);
});

test("booking from the API: saved when it fits, refused on clash, closed day, late hour or past", () => {
  const db = makeDb();
  const start = new Date(2026, 11, 29, 14, 0).toISOString(); // Tuesday 2pm
  const ok = bookFromApi(db, { service: "haircut", start, name: "Sam", phone: "732-555-0101" }, MON);
  assert.equal(ok.error, undefined);
  assert.equal(ok.booking.id, "bk-1");
  assert.equal(ok.booking.price, 35);
  assert.equal(ok.booking.source, "api");
  assert.equal(db.bookings.length, 1);

  const clash = bookFromApi(db, { service: "Haircut", start: new Date(2026, 11, 29, 14, 15).toISOString(), name: "Jo" }, MON);
  assert.equal(clash.status, 409);

  const sunday = bookFromApi(db, { service: "Haircut", start: new Date(2026, 11, 27, 14, 0).toISOString(), name: "Jo" }, MON);
  assert.equal(sunday.status, 400);

  const late = bookFromApi(db, { service: "Hair colour", start: new Date(2026, 11, 29, 17, 0).toISOString(), name: "Jo" }, MON);
  assert.equal(late.status, 400);

  const past = bookFromApi(db, { service: "Haircut", start: new Date(2026, 11, 28, 9, 0).toISOString(), name: "Jo" }, MON);
  assert.equal(past.status, 400);

  assert.equal(bookFromApi(db, { service: "Massage", start, name: "Jo" }, MON).status, 400);
  assert.equal(bookFromApi(db, { service: "Haircut", start: "soon", name: "Jo" }, MON).status, 400);
});

test("webhook URLs must be public http(s) addresses", () => {
  assert.equal(checkWebhookUrl("https://crm.example.com/hooks/ringline"), null);
  assert.equal(checkWebhookUrl("http://hooks.example.org/in"), null);
  assert.match(checkWebhookUrl("http://localhost:3000/hook"), /public address/);
  assert.match(checkWebhookUrl("http://127.0.0.1/hook"), /public address/);
  assert.match(checkWebhookUrl("http://192.168.1.5/hook"), /public address/);
  assert.match(checkWebhookUrl("ftp://example.com/hook"), /http/);
  assert.match(checkWebhookUrl("not a url"), /full webhook URL/);
});

test("adding a webhook returns the secret once; the public view hides it", () => {
  const db = makeDb();
  const out = addWebhook(db, { url: "https://crm.example.com/hooks/ringline" });
  assert.match(out.webhook.secret, /^whsec_[0-9a-f]{48}$/);
  assert.deepEqual(out.webhook.events, ["*"]);
  assert.equal(out.webhook.id, "wh-1");

  const one = addWebhook(db, { url: "https://crm.example.com/two", events: ["booking.created", "booking.created"] });
  assert.deepEqual(one.webhook.events, ["booking.created"]);

  assert.equal(addWebhook(db, { url: "https://crm.example.com/x", events: ["nope"] }).status, 400);
  assert.equal(addWebhook(db, { url: "http://10.0.0.8/x" }).status, 400);

  const pub = publicWebhook(out.webhook);
  assert.equal(JSON.stringify(pub).includes(out.webhook.secret), false);
  assert.match(pub.secretHint, /^whsec_…/);
});

test("the signature is an HMAC-SHA256 of the exact body", () => {
  const body = JSON.stringify({ id: "evt-1", type: "booking.created", data: { ok: true } });
  const expected = "sha256=" + crypto.createHmac("sha256", "whsec_test").update(body).digest("hex");
  assert.equal(signWebhook("whsec_test", body), expected);
});

test("an event is sent only to webhooks that listen for it, with a valid signature", async () => {
  const db = makeDb();
  addWebhook(db, { url: "https://all.example.com/hook" });
  addWebhook(db, { url: "https://events.example.com/hook", events: ["booking.created"] });
  addWebhook(db, { url: "https://calls.example.com/hook", events: ["call.ended"] });

  const seen = [];
  const fakeFetch = async (url, opts) => {
    seen.push({ url, opts, body: JSON.parse(opts.body) });
    return new Response("ok", { status: 200 });
  };
  const { event, deliveries } = await emitEvent(db, "booking.created", { booking: { id: "bk-1" } }, { fetchImpl: fakeFetch, retryDelayMs: 0 });

  assert.equal(event.id, "evt-1");
  assert.deepEqual(seen.map((s) => s.url), ["https://all.example.com/hook", "https://events.example.com/hook"]);
  assert.equal(deliveries.length, 2);
  assert.ok(deliveries.every((d) => d.status === "ok" && d.httpStatus === 200 && d.attempts === 1));
  assert.equal(db.deliveries.length, 2);

  const sent = seen[0];
  assert.equal(sent.body.type, "booking.created");
  assert.equal(sent.body.data.booking.id, "bk-1");
  assert.equal(sent.opts.headers["X-Ringline-Event"], "booking.created");
  assert.equal(sent.opts.headers["X-Ringline-Delivery"], "evt-1");
  const secret = db.webhooks[0].secret;
  assert.equal(
    sent.opts.headers["X-Ringline-Signature"],
    "sha256=" + crypto.createHmac("sha256", secret).update(JSON.stringify(event)).digest("hex")
  );
  assert.equal(db.events.length, 1);
});

test("a failed webhook is tried twice, then saved as failed; the next event still goes out", async () => {
  const db = makeDb();
  const { webhook } = addWebhook(db, { url: "https://down.example.com/hook" });
  let calls = 0;
  const fakeFetch = async () => {
    calls++;
    if (calls === 1) return new Response("boom", { status: 500 });
    if (calls === 2) throw new Error("connect failed");
    return new Response(null, { status: 204 });
  };

  const event = { id: "evt-1", type: "contact.created", createdAt: MON.toISOString(), data: {} };
  const first = await deliverWebhook(db, webhook, event, { fetchImpl: fakeFetch, retryDelayMs: 0 });
  assert.equal(calls, 2);
  assert.equal(first.status, "failed");
  assert.equal(first.httpStatus, null);
  assert.equal(first.error, "network error");
  assert.equal(first.attempts, 2);

  const second = await deliverWebhook(db, webhook, { ...event, id: "evt-2" }, { fetchImpl: fakeFetch, retryDelayMs: 0 });
  assert.equal(second.status, "ok");
  assert.equal(second.httpStatus, 204);
  assert.equal(db.deliveries.length, 2);
  assert.equal(db.deliveries[0].eventId, "evt-2");
});

test("the event list is the documented one", () => {
  assert.deepEqual(WEBHOOK_EVENTS, [
    "call.started",
    "call.ended",
    "booking.created",
    "booking.cancelled",
    "message.taken",
    "contact.created",
    "contact.updated",
  ]);
});
