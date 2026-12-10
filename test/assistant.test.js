const { test } = require("node:test");
const assert = require("node:assert/strict");
const google = require("../lib/google");
const { applyPrompt } = require("../lib/prompt");
const db = require("../db");
const { app } = require("../server");

test("calendar events stay private and have no guests", () => {
  const event = google.buildOpsEvent({
    property: "Palm Lane\nHouse",
    vendor: "Desert Air",
    kind: "dispatch",
    date: "2026-12-08",
    time: "09:00",
    summary: "Filter change",
  });
  assert.equal(event.start.timeZone, "America/Phoenix");
  assert.equal(event.visibility, "private");
  assert.equal("attendees" in event, false);
  assert.equal(event.summary.includes("\n"), false);
  assert.equal(google.EVENT_URL.includes("sendUpdates=none"), true);
  assert.throws(() => google.assertGoogleUrl("https://gmail.googleapis.com/gmail/v1/users/me/messages/send"));
});

test("drafts are a Gmail draft body and cannot smuggle headers", () => {
  const raw = google.buildDraftRaw({
    from: "kolby@sunseekerrentals.com",
    to: "vendor@desertair.example\r\nBcc: other@example.com",
    subject: "Filter",
    body: "Please come by Palm Lane.",
  });
  const text = Buffer.from(raw, "base64url").toString("utf8");
  assert.equal(text.includes("Bcc:"), false);
  assert.match(text, /^From: /);
  assert.equal(text.includes("\nBcc"), false);
});

test("a prompt stays on that assistant unless it adds a shared vendor", () => {
  const personal = applyPrompt("Keep my replies to two sentences.", { persona: "", vendors: [] });
  assert.equal(personal.scope, "personal");
  assert.equal(personal.vendor, null);
  assert.match(personal.persona, /two sentences/);
  const shared = applyPrompt("add vendor Ridge Roofing Test, roofing, 480-555-0199", { persona: personal.persona, vendors: [] });
  assert.equal(shared.scope, "vendors");
  assert.equal(shared.vendor.name, "Ridge Roofing Test");
  assert.equal(shared.persona, personal.persona);
  const blocked = applyPrompt("email jordan@sunseekerrentals.com that rent is late", { persona: "", vendors: [] });
  assert.equal(blocked.scope, "blocked");
  assert.match(blocked.reply, /did not send/);
});

test("notes stay on the signed-in property manager", async () => {
  const server = app.listen(0);
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const kolby = await login(base, "kolby@sunseekerrentals.com", "staff");
    const leah = await login(base, "leasing@sunseekerrentals.com", "staff");
    const resident = await login(base, "jordan@sunseekerrentals.com", "tenant");

    const denied = await fetch(`${base}/api/assistant`);
    assert.equal(denied.status, 401);

    const residentView = await fetch(`${base}/api/assistant`, { headers: { cookie: resident.cookie } });
    assert.equal(residentView.status, 403);

    await fetch(`${base}/api/assistant/notes`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: kolby.cookie },
      body: JSON.stringify({ kind: "voice", body: "Kolby keeps it short." }),
    });
    const kolbyPage = await (await fetch(`${base}/api/assistant`, { headers: { cookie: kolby.cookie } })).json();
    const leahPage = await (await fetch(`${base}/api/assistant`, { headers: { cookie: leah.cookie } })).json();
    assert.equal(kolbyPage.notes.voice, "Kolby keeps it short.");
    assert.equal(leahPage.notes.voice, "");
    assert.equal(JSON.stringify(kolbyPage).includes("refresh_token"), false);
    assert.equal(kolbyPage.google.connected, false);

    const draft = await fetch(`${base}/api/assistant/draft`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: kolby.cookie },
      body: JSON.stringify({ to: "vendor@desertair.example", subject: "Hi", body: "Hello" }),
    });
    const draftBody = await draft.json();
    assert.equal(draft.status, 400);
    assert.equal(draftBody.sent, undefined);

    const missing = await fetch(`${base}/api/assistant/send`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: kolby.cookie },
      body: "{}",
    });
    assert.equal(missing.status, 404);

    const start = await fetch(`${base}/api/auth/google/start?purpose=login`, { redirect: "manual" });
    assert.equal(start.status, 302);
    assert.match(start.headers.get("location"), /google=config/);

    const prompt = await fetch(`${base}/api/assistant/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: kolby.cookie },
      body: JSON.stringify({ text: "Keep my replies to two sentences." }),
    });
    const promptBody = await prompt.json();
    assert.equal(prompt.status, 200);
    assert.equal(promptBody.sent, false);
    assert.equal(promptBody.scope, "personal");
    const leahAfter = await (await fetch(`${base}/api/assistant`, { headers: { cookie: leah.cookie } })).json();
    assert.equal(leahAfter.notes.persona || "", "");
    assert.equal((leahAfter.messages || []).some((row) => String(row.body).includes("two sentences")), false);

    const vendorPrompt = await fetch(`${base}/api/assistant/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: kolby.cookie },
      body: JSON.stringify({ text: "add vendor Ridge Roofing Test, roofing, 480-555-0199" }),
    });
    assert.equal((await vendorPrompt.json()).scope, "vendors");
    const shared = await (await fetch(`${base}/api/assistant`, { headers: { cookie: leah.cookie } })).json();
    assert.equal(shared.vendors.some((row) => row.name === "Ridge Roofing Test"), true);

    await fetch(`${base}/api/assistant/notes`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: kolby.cookie },
      body: JSON.stringify({ kind: "voice", body: "" }),
    });
  } finally {
    db.run("DELETE FROM vendors WHERE name = ?", "Ridge Roofing Test");
    db.run("DELETE FROM assistant_notes WHERE kind = 'persona'");
    db.run("DELETE FROM assistant_messages WHERE body LIKE ?", "%two sentences%");
    db.run("DELETE FROM assistant_messages WHERE body LIKE ?", "%Ridge Roofing Test%");
    await new Promise((resolve) => server.close(resolve));
  }
});

async function login(base, email, portal) {
  const response = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "sunseeker", portal }),
  });
  assert.equal(response.status, 200);
  const cookies = response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
  return { cookie: cookies };
}
