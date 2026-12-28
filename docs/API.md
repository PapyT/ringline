# Ringline API and webhooks

This guide is for developers who connect Ringline to a CRM or another app.

Base URL (demo): `https://ringline-spq9.onrender.com`

Everything below works on the live demo. In this demo the data lives in memory for one visitor's session, so it resets when the server restarts. Keys and webhooks also reset then.

---

## 1. Set it up (from the Ringline page)

1. Open the Ringline demo, make a business, and pick a number.
2. In the **Connect your CRM** card, click **Create API key**. Copy the key now: Ringline shows it once. It starts with `rl_`.
3. To get events, add a **webhook URL**. Copy the signing secret now: Ringline shows it once. It starts with `whsec_`.

You can also do this with the page's session header (`x-ringline-session`):

| Method and path | Body | What it does |
|---|---|---|
| `POST /api/keys` | `{ "label": "HubSpot" }` | Make a key. Returns the key once and a key id |
| `GET /api/keys` | — | List keys (no secret). Up to 5 keys |
| `DELETE /api/keys/:id` | — | Revoke a key |
| `POST /api/webhooks` | `{ "url": "https://…", "events": ["*"] }` | Add a webhook. Returns the signing secret once. Up to 10 webhooks |
| `GET /api/webhooks` | — | List webhooks and recent deliveries |
| `POST /api/webhooks/:id/test` | `{}` | Send a `webhook.test` event and return the delivery result |
| `DELETE /api/webhooks/:id` | — | Delete a webhook |

---

## 2. API keys

Send the key in a header on every API call:

```
Authorization: Bearer rl_…
```

`X-API-Key: rl_…` also works.

- A missing or wrong key gets `401` with `{ "error": "…" }`.
- The limit is **120 requests a minute per key**. Over the limit gets `429` and a `Retry-After: 60` header.
- Keys belong to one demo (one business). A key cannot see another business's data.

---

## 3. API endpoints (CRM → Ringline)

All paths start with `/api/v1`. All replies are JSON.

| Method and path | What it does |
|---|---|
| `GET /api/v1/me` | Business, number and agent name for this key |
| `GET /api/v1/contacts?limit=50` | List contacts (newest first, max 100) |
| `POST /api/v1/contacts` | Add a contact, or update the one with the same phone (or email). `201` new, `200` updated |
| `GET /api/v1/contacts/:id` | One contact |
| `PATCH /api/v1/contacts/:id` | Change name, phone, email, tags or notes |
| `GET /api/v1/bookings?from=&to=&status=` | List bookings. `from` and `to` are dates like `2026-12-29` |
| `POST /api/v1/bookings` | Book a time from the CRM (same rules as the agent) |
| `GET /api/v1/bookings/:id` | One booking |
| `PATCH /api/v1/bookings/:id` | Cancel: body `{ "status": "cancelled" }` |
| `GET /api/v1/calls?limit=20` | Call list with summary, booking and message |
| `GET /api/v1/calls/:id` | One call with the full transcript and tool calls |
| `GET /api/v1/messages?limit=50` | Callback messages taken by the agent |

### Contacts

```bash
curl -X POST https://ringline-spq9.onrender.com/api/v1/contacts \
  -H "Authorization: Bearer rl_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"Sam Lee","phone":"732-555-0101","email":"sam@example.com","source":"hubspot","tags":["vip"],"notes":"Wants colour next time."}'
```

Reply:

```json
{
  "contact": {
    "id": "ct-1",
    "name": "Sam Lee",
    "phone": "+17325550101",
    "email": "sam@example.com",
    "tags": ["vip"],
    "notes": "Wants colour next time.",
    "source": "hubspot",
    "createdAt": "2026-12-28T10:00:00.000Z",
    "updatedAt": "2026-12-28T10:00:00.000Z"
  },
  "created": true
}
```

- Phone numbers become one standard format (E.164, for example `+17325550101`).
- A second `POST` with the same phone (or the same email) updates the same contact and returns `created: false`.
- A bad phone or email gets `400`.

### Bookings

```bash
curl -X POST https://ringline-spq9.onrender.com/api/v1/bookings \
  -H "Authorization: Bearer rl_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"service":"Haircut","start":"2026-12-29T14:00:00-05:00","name":"Sam Lee","phone":"732-555-0101","source":"hubspot"}'
```

- `service` must match a service name from the business form (any letter case).
- `start` is an ISO date and time. Add a time zone so the time is not a guess.
- The booking must be on a working day, inside opening hours, fit before closing, be in the future, and not overlap another booking. A clash gets `409`.
- The booking shows up on the Ringline calendar at once.

### Calls and messages

A call list item looks like this:

```json
{
  "id": "call-1",
  "status": "ended",
  "from": "+1 (201) 555-0188",
  "to": "+1 (201) 555-0142",
  "startedAt": "2026-12-28T10:00:00.000Z",
  "endedAt": "2026-12-28T10:01:10.000Z",
  "summary": "Appointment booked: Haircut for Sam, Tue 29 Dec at 2:00 PM.",
  "booking": { "service": "Haircut", "price": 35, "start": "2026-12-29T19:00:00.000Z", "name": "Sam" },
  "message": null,
  "transferred": false
}
```

`GET /api/v1/calls/:id` adds `turns` (every line of the call), `toolCalls` (each action the agent took) and `aiTry` (which AI model answered an open question, if a key is set).

---

## 4. Webhooks (Ringline → your CRM)

When something happens, Ringline sends a `POST` with a JSON body to each webhook URL that listens for that event.

### Events

| Event | When it fires | Main data |
|---|---|---|
| `call.started` | A call begins | `callId`, `from`, `to`, `startedAt` |
| `call.ended` | A call ends | `callId`, `summary`, `booking`, `message`, `transferred`, `endedAt` |
| `booking.created` | The agent or the API books a time | `booking`, `source` (`call` or `api`) |
| `booking.cancelled` | A booking is cancelled through the API | `booking` |
| `message.taken` | The agent saves a callback message | `callId`, `message` (`name`, `phone`, `reason`), `at` |
| `contact.created` | A new contact comes in through the API | `contact`, `source` |
| `contact.updated` | A contact changes through the API | `contact`, `source` |
| `webhook.test` | You click **Send test** | `message`, `business` |

Use `"events": ["*"]` to get all of them, or a list such as `["booking.created", "call.ended"]`.

### Body and headers

```http
POST /hooks/ringline HTTP/1.1
Content-Type: application/json
User-Agent: Ringline-Webhooks/1.0
X-Ringline-Event: booking.created
X-Ringline-Delivery: evt-4
X-Ringline-Signature: sha256=6f1c…
```

```json
{
  "id": "evt-4",
  "type": "booking.created",
  "createdAt": "2026-12-28T10:00:00.000Z",
  "data": {
    "booking": {
      "id": "bk-1",
      "service": "Haircut",
      "price": 35,
      "minutes": 30,
      "start": "2026-12-28T19:00:00.000Z",
      "end": "2026-12-28T19:30:00.000Z",
      "day": "2026-12-28",
      "timeLabel": "2:00 PM – 2:30 PM",
      "callerName": "Sam Lee",
      "callerPhone": "+17325550101"
    },
    "source": "call"
  }
}
```

### Check the signature

The signature is an HMAC-SHA256 of the **exact request body**, in the `sha256=<hex>` form, using your webhook's signing secret (`whsec_…`).

```js
import crypto from "node:crypto";

// Use the raw body text, before JSON.parse.
function verify(secret, rawBody, signatureHeader) {
  const want = "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(want);
  const b = Buffer.from(String(signatureHeader || ""));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

app.post("/hooks/ringline", express.raw({ type: "application/json" }), (req, res) => {
  const raw = req.body.toString("utf8");
  if (!verify(process.env.RINGLINE_WEBHOOK_SECRET, raw, req.get("x-ringline-signature"))) {
    return res.sendStatus(401);
  }
  const event = JSON.parse(raw);
  // handle event.type: booking.created, call.ended, …
  res.sendStatus(200);
});
```

### Replies, retries and limits

- Reply `2xx` within **5 seconds** to mark the delivery as done.
- Any other reply (or a network error or timeout) is **tried once more** after 300 ms. If it still fails, the delivery is saved as `failed`.
- Recent deliveries (event, URL, status, HTTP code, error, attempts, time) are kept on the demo and shown in the page and in `GET /api/webhooks`.
- Webhooks go only to public `http(s)` addresses. Local and private addresses (`localhost`, `127.x`, `10.x`, `192.168.x`, and so on) are blocked. For a local test, set `WEBHOOK_ALLOW_PRIVATE=true` on your own server.
- Use an HTTPS URL in production. Do not put secrets in the URL.

---

## 5. Example: a small CRM sync (Node)

```js
const BASE = "https://ringline-spq9.onrender.com";
const KEY = process.env.RINGLINE_API_KEY;
const H = { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };

// 1. Push a new lead into Ringline.
await fetch(`${BASE}/api/v1/contacts`, {
  method: "POST",
  headers: H,
  body: JSON.stringify({ name: "Sam Lee", phone: "732-555-0101", source: "my-crm" }),
});

// 2. Pull today's bookings.
const { bookings } = await (await fetch(`${BASE}/api/v1/bookings?from=2026-12-28&to=2026-12-28`, { headers: H })).json();
console.log(bookings);
```

---

## 6. Errors

Errors return JSON:

```json
{ "error": "That time overlaps another booking." }
```

| Status | Meaning |
|---|---|
| `400` | Bad input (missing field, bad phone, closed day, outside hours, past time) |
| `401` | Missing or wrong API key |
| `404` | Not found |
| `409` | Conflict (the slot is taken, the key or webhook limit is reached) |
| `429` | Too many requests (120 a minute per key) |

---

## 7. Demo limits (be honest with partners)

- The demo has no accounts or database. Data, keys and webhooks live in memory for one visitor's session and reset when the server restarts.
- API keys can only reach the demo that made them. They are not for production yet.
- The next step for real use is sign-in, a database and durable keys. The API paths and event names stay the same.
