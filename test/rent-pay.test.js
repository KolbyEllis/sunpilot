const crypto = require("crypto");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const db = require("../db");
const { app } = require("../server");

test("a resident payment request does not change the balance until Stripe says it cleared", async () => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const previous = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  delete process.env.STRIPE_SECRET_KEY;
  try {
    const jordan = await login(base, "jordan@sunseekerrentals.com", "tenant");
    const before = await (await fetch(`${base}/api/portal/tenant`, { headers: { cookie: jordan.cookie } })).json();
    assert.ok(before.balance > 100);
    assert.equal(before.processor.connected, false);
    assert.equal(before.processor.webhook, true);
    assert.deepEqual(before.processor.missing, ["STRIPE_SECRET_KEY"]);

    const first = await postPay(base, jordan.cookie, { amount: "1.00", method: "ACH", idempotencyKey: "rent-test-key" });
    assert.equal(first.status, 200);
    assert.equal(first.body.settled, false);
    assert.equal(first.body.status, "awaiting_processor");
    assert.equal(first.body.checkoutUrl, null);

    const again = await postPay(base, jordan.cookie, { amount: "1.00", method: "ACH", idempotencyKey: "rent-test-key" });
    assert.equal(again.body.id, first.body.id);

    const afterRequest = await (await fetch(`${base}/api/portal/tenant`, { headers: { cookie: jordan.cookie } })).json();
    assert.equal(afterRequest.balance, before.balance);

    const tooMuch = await postPay(base, jordan.cookie, { amount: "999999.00", method: "Card", idempotencyKey: "too-much" });
    assert.equal(tooMuch.status, 400);

    const unsigned = await fetch(`${base}/api/payments/stripe/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "checkout.session.completed" }),
    });
    assert.equal(unsigned.status, 401);
    const still = await (await fetch(`${base}/api/portal/tenant`, { headers: { cookie: jordan.cookie } })).json();
    assert.equal(still.balance, before.balance);

    db.run("UPDATE rent_payments SET status = 'pending', provider = 'stripe' WHERE id = ?", first.body.id);
    const event = {
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_rent",
          payment_status: "paid",
          amount_total: 100,
          metadata: { rent_payment_id: String(first.body.id) },
          client_reference_id: String(first.body.id),
        },
      },
    };
    const raw = JSON.stringify(event);
    const signed = await fetch(`${base}/api/payments/stripe/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": sign(raw) },
      body: raw,
    });
    const settled = await signed.json();
    assert.equal(signed.status, 200);
    assert.equal(settled.settled, true);
    const paid = await (await fetch(`${base}/api/portal/tenant`, { headers: { cookie: jordan.cookie } })).json();
    assert.equal(paid.balance, before.balance - 100);

    const repeat = await fetch(`${base}/api/payments/stripe/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": sign(raw) },
      body: raw,
    });
    assert.equal((await repeat.json()).already, true);
    const once = await (await fetch(`${base}/api/portal/tenant`, { headers: { cookie: jordan.cookie } })).json();
    assert.equal(once.balance, before.balance - 100);
  } finally {
    if (previous === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = previous;
    await new Promise((resolve) => server.close(resolve));
  }
});

function sign(raw) {
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = crypto.createHmac("sha256", "whsec_test").update(`${timestamp}.${raw}`).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

async function login(base, email, portal) {
  const response = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "sunseeker", portal }),
  });
  assert.equal(response.status, 200);
  return { cookie: response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ") };
}

async function postPay(base, cookie, body) {
  const response = await fetch(`${base}/api/portal/tenant/payments`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : {} };
}
