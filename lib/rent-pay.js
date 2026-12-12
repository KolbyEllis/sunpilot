const crypto = require("crypto");
const db = require("../db");

const METHODS = new Set(["ACH", "Card", "Check"]);

function status() {
  const missing = [];
  if (!process.env.STRIPE_SECRET_KEY) missing.push("STRIPE_SECRET_KEY");
  if (!process.env.STRIPE_WEBHOOK_SECRET) missing.push("STRIPE_WEBHOOK_SECRET");
  return {
    connected: Boolean(process.env.STRIPE_SECRET_KEY),
    webhook: Boolean(process.env.STRIPE_WEBHOOK_SECRET),
    missing,
    name: process.env.STRIPE_SECRET_KEY ? "stripe" : "",
  };
}

function origin(req) {
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost:3000").split(",")[0].trim();
  if (!/^[A-Za-z0-9.-]+(?::\d+)?$/.test(host)) {
    throw db.fail(400, "That return address is not allowed");
  }
  const forwarded = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const proto = forwarded || (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
  return `${proto}://${host}`;
}

function checkoutUrl(value) {
  try {
    const url = new URL(String(value || ""));
    const allowed = url.protocol === "https:" && (url.hostname === "checkout.stripe.com" || url.hostname === "pay.stripe.com");
    return allowed ? url.toString() : null;
  } catch {
    return null;
  }
}

function present(row) {
  return {
    id: row.id,
    status: row.status,
    amountCents: row.amount_cents,
    method: row.method,
    settled: row.status === "settled",
    checkoutUrl: row.status === "pending" ? checkoutUrl(row.checkout_url) : null,
    balanceUnchanged: row.status !== "settled",
    createdAt: row.created_at,
  };
}

function list(leaseId) {
  return db.all(
    "SELECT id, amount_cents, method, status, created_at, settled_at FROM rent_payments WHERE lease_id = ? ORDER BY id DESC LIMIT 20",
    leaseId
  );
}

async function start({ req, user, lease, amountCents, method, idempotencyKey, balance }) {
  if (!METHODS.has(method)) throw db.fail(400, "Choose ACH, card, or check");
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw db.fail(400, "Enter an amount greater than zero");
  if (amountCents > balance) throw db.fail(400, "That payment is more than the open balance");
  const key = String(idempotencyKey || "").trim().slice(0, 80);
  if (key && !/^[A-Za-z0-9_-]+$/.test(key)) throw db.fail(400, "That payment key is not valid");
  if (key) {
    const existing = db.one("SELECT * FROM rent_payments WHERE user_id = ? AND idempotency_key = ?", user.id, key);
    if (existing) {
      if (existing.lease_id !== lease.id) throw db.fail(409, "That payment was already started");
      return present(existing);
    }
  }
  const useProcessor = status().connected && method !== "Check";
  const id = db.add("rent_payments", {
    lease_id: lease.id,
    tenant_id: user.tenant_id,
    user_id: user.id,
    amount_cents: amountCents,
    method,
    status: useProcessor ? "pending" : "awaiting_processor",
    provider: useProcessor ? "stripe" : "",
    provider_ref: "",
    checkout_url: "",
    payment_id: null,
    idempotency_key: key || null,
    created_at: db.nowStamp(),
    settled_at: "",
  });
  if (!useProcessor) {
    db.notifyStaff(
      "Rent payment request",
      `${user.name} asked to pay. No card or bank processor is connected, so the balance is unchanged.`,
      "#/portal/pay"
    );
    return present(db.one("SELECT * FROM rent_payments WHERE id = ?", id));
  }
  try {
    const session = await checkoutSession({ id, amountCents, lease, req });
    db.run("UPDATE rent_payments SET provider_ref = ?, checkout_url = ? WHERE id = ?", session.id || "", session.url || "", id);
    return present(db.one("SELECT * FROM rent_payments WHERE id = ?", id));
  } catch (error) {
    db.run("UPDATE rent_payments SET status = 'failed' WHERE id = ?", id);
    throw error;
  }
}

async function checkoutSession({ id, amountCents, lease, req }) {
  const base = origin(req);
  const body = new URLSearchParams();
  body.set("mode", "payment");
  body.set("success_url", `${base}/#/portal/pay`);
  body.set("cancel_url", `${base}/#/portal/pay`);
  body.set("client_reference_id", String(id));
  body.set("metadata[rent_payment_id]", String(id));
  body.set("line_items[0][quantity]", "1");
  body.set("line_items[0][price_data][currency]", "usd");
  body.set("line_items[0][price_data][unit_amount]", String(amountCents));
  body.set("line_items[0][price_data][product_data][name]", `Rent — ${lease.property_name || "Sunseeker"}`.slice(0, 120));
  body.append("payment_method_types[]", "card");
  body.append("payment_method_types[]", "us_bank_account");
  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.url) {
    throw db.fail(502, "The payment checkout did not start.");
  }
  return data;
}

function verifyStripe(raw, header) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET || "";
  if (!secret || !raw || !header) return false;
  const parts = Object.fromEntries(String(header).split(",").map((part) => {
    const index = part.indexOf("=");
    return [part.slice(0, index), part.slice(index + 1)];
  }));
  const timestamp = parts.t;
  const signature = parts.v1;
  if (!timestamp || !signature) return false;
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > 5 * 60) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
  const left = Buffer.from(expected);
  const right = Buffer.from(signature);
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function handleStripeEvent(event) {
  if (!event || event.type !== "checkout.session.completed") return { ignored: true };
  const session = event.data && event.data.object ? event.data.object : {};
  if (session.payment_status && session.payment_status !== "paid") return { ignored: true };
  const id = Number(session.metadata && session.metadata.rent_payment_id || session.client_reference_id);
  if (!Number.isInteger(id) || id <= 0) return { ignored: true };
  return settle(id, session);
}

function settle(id, session) {
  const row = db.one("SELECT * FROM rent_payments WHERE id = ?", id);
  if (!row) return { ignored: true };
  if (row.status === "settled") return { settled: true, already: true, paymentId: row.payment_id };
  if (Number(session.amount_total) !== Number(row.amount_cents)) {
    db.run("UPDATE rent_payments SET status = 'failed' WHERE id = ? AND status = 'pending'", id);
    return { settled: false };
  }
  const claim = db.run("UPDATE rent_payments SET status = 'settling' WHERE id = ? AND status = 'pending'", id);
  if (!claim.changes) {
    const current = db.one("SELECT status, payment_id FROM rent_payments WHERE id = ?", id);
    return { settled: current && current.status === "settled", already: true, paymentId: current && current.payment_id };
  }
  try {
    const result = db.applyPayment({
      leaseId: row.lease_id,
      amountCents: row.amount_cents,
      method: row.method,
      reference: `Stripe ${session.id || row.provider_ref || ""}`.trim(),
      userId: row.user_id,
    });
    db.run(
      "UPDATE rent_payments SET status = 'settled', payment_id = ?, provider_ref = ?, settled_at = ? WHERE id = ?",
      result.paymentId,
      session.id || row.provider_ref || "",
      db.nowStamp(),
      id
    );
    db.notifyStaff("Rent payment settled", "A resident payment cleared and was posted to the ledger.", "#/accounting/payments");
    return { settled: true, paymentId: result.paymentId, balance: result.balance };
  } catch (error) {
    db.run("UPDATE rent_payments SET status = 'pending' WHERE id = ? AND status = 'settling'", id);
    throw error;
  }
}

module.exports = { status, list, start, verifyStripe, handleStripeEvent };
