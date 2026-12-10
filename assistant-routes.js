const google = require("./lib/google");
const dropbox = require("./lib/dropbox");
const { applyPrompt } = require("./lib/prompt");
const db = require("./db");

const NOTE_KINDS = new Set(["voice", "open_issues", "preferences", "persona"]);
const STAFF = new Set(["admin", "manager", "leasing", "accounting", "maintenance"]);
const OPS_KINDS = new Set(["dispatch", "follow_up", "payment", "estimate"]);

function register(app, { route, staffOnly, readCookie, sessionCookie, str, required }) {
  app.get("/api/auth/google/start", route((req, res) => {
    const purpose = str(req.query.purpose) === "connect" ? "connect" : "login";
    const back = purpose === "connect" ? "/#/assistant" : "/";
    if (!google.configured()) {
      redirect(res, `${back}?google=config`);
      return;
    }
    if (purpose === "connect" && !req.user) {
      redirect(res, "/?google=failed");
      return;
    }
    const nonce = require("crypto").randomBytes(16).toString("hex");
    const state = google.signState({ nonce, purpose, userId: req.user ? req.user.id : 0 });
    res.setHeader("Set-Cookie", `gstate=${nonce}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`);
    redirect(res, google.authUrl({ redirect: google.redirectUri(req), state }));
  }));

  app.get("/api/auth/google/callback", route(async (req, res) => {
    const fail = (code) => redirect(res, `/?google=${code}`, clearStateCookie());
    if (req.query.error) {
      fail(req.query.error === "access_denied" ? "denied" : "failed");
      return;
    }
    const state = google.readState(req.query.state);
    const nonce = readCookie(req, "gstate");
    if (!state || !nonce || state.nonce !== nonce) {
      fail("failed");
      return;
    }
    if (!google.configured()) {
      fail("config");
      return;
    }
    let tokens;
    try {
      tokens = await google.exchangeCode(String(req.query.code || ""), google.redirectUri(req));
    } catch {
      fail("failed");
      return;
    }
    if (!tokens.refresh_token && state.purpose === "login") {
      fail("failed");
      return;
    }
    let profile;
    try {
      profile = await google.userInfo(tokens.access_token);
    } catch {
      fail("failed");
      return;
    }
    const email = str(profile.email).toLowerCase();
    if (!email) {
      fail("failed");
      return;
    }
    try {
    if (state.purpose === "connect") {
      if (!req.user || req.user.id !== Number(state.userId)) {
        fail("failed");
        return;
      }
      if (email !== String(req.user.email || "").toLowerCase()) {
        redirect(res, "/#/assistant?google=mismatch", clearStateCookie());
        return;
      }
      saveLink(req.user.id, email, tokens);
      db.audit(req.user.id, "assistant.google_connected", "user", req.user.id, email);
      redirect(res, "/#/assistant?google=connected", clearStateCookie());
      return;
    }
    const user = db.one("SELECT * FROM users WHERE email = ? AND active = 1", email);
    if (!user || !STAFF.has(user.role)) {
      fail("not-staff");
      return;
    }
    saveLink(user.id, email, tokens);
    db.audit(user.id, "user.login", "user", user.id, "gmail");
    redirect(res, "/#/assistant", [sessionCookie(user.id), clearStateCookie()]);
    } catch {
      fail("failed");
    }
  }));

  app.get("/api/assistant", route((req, res) => {
    staffOnly(req);
    const notes = Object.fromEntries(
      db.all("SELECT kind, body, updated_at FROM assistant_notes WHERE user_id = ?", req.user.id).map((row) => [row.kind, row])
    );
    const link = db.one(
      "SELECT google_email, connected_at, watch_started_at FROM google_links WHERE user_id = ?",
      req.user.id
    );
    let mail = [];
    if (notes.mail_context?.body) {
      try {
        mail = JSON.parse(notes.mail_context.body);
      } catch {
        mail = [];
      }
    }
    res.json({
      account: { name: req.user.name, email: req.user.email },
      google: {
        configured: google.configured(),
        connected: Boolean(link),
        email: link?.google_email || "",
        connectedAt: link?.connected_at || "",
        watchStartedAt: link?.watch_started_at || "",
        redirectUri: google.redirectUri(req),
      },
      notes: {
        voice: notes.voice?.body || "",
        openIssues: notes.open_issues?.body || "",
        preferences: notes.preferences?.body || "",
        persona: notes.persona?.body || "",
      },
      messages: db.all(
        "SELECT role, body, created_at FROM assistant_messages WHERE user_id = ? ORDER BY id DESC LIMIT 40",
        req.user.id
      ).reverse(),
      dropbox: dropboxStatus(req),
      mail,
      properties: db.all("SELECT id, name, address, city, state FROM properties ORDER BY name"),
      vendors: db.all("SELECT id, name, trade, phone, email FROM vendors ORDER BY name"),
      workOrders: db.all(
        `SELECT w.id, w.title, w.status, w.scheduled_at, p.name AS property, v.name AS vendor
         FROM work_orders w
         LEFT JOIN properties p ON p.id = w.property_id
         LEFT JOIN vendors v ON v.id = w.vendor_id
         WHERE w.status NOT IN ('completed', 'closed', 'canceled', 'cancelled')
         ORDER BY w.id DESC LIMIT 12`
      ),
    });
  }));

  app.put("/api/assistant/notes", route((req, res) => {
    staffOnly(req);
    const kind = str(req.body.kind);
    if (!NOTE_KINDS.has(kind)) throw db.fail(400, "That note cannot be saved");
    const body = String(req.body.body || "").slice(0, 4000);
    saveNote(req.user.id, kind, body);
    res.json({ ok: true });
  }));

  app.post("/api/assistant/learn", route(async (req, res) => {
    staffOnly(req);
    const access = await accessFor(req.user.id);
    const inbox = await google.listMail(
      access,
      "in:inbox -in:spam -category:promotions -category:social -category:forums newer_than:60d",
      12
    );
    const sent = await google.listMail(access, "in:sent newer_than:120d", 12);
    const mail = { readAt: db.nowStamp(), inbox, sent };
    saveNote(req.user.id, "mail_context", JSON.stringify(mail));
    const voice = db.one("SELECT body FROM assistant_notes WHERE user_id = ? AND kind = 'voice'", req.user.id);
    let voiceSaved = false;
    if (!voice || !String(voice.body).trim()) {
      const sample = sent.map((row) => row.snippet).filter(Boolean).slice(0, 5).join("\n\n").slice(0, 1200);
      if (sample) {
        saveNote(req.user.id, "voice", sample);
        voiceSaved = true;
      }
    }
    db.audit(req.user.id, "assistant.learn", "user", req.user.id, `${inbox.length} inbox, ${sent.length} sent`);
    res.json({ ok: true, inbox: inbox.length, sent: sent.length, voiceSaved });
  }));

  app.post("/api/assistant/draft", route(async (req, res) => {
    staffOnly(req);
    const to = required(req.body.to, "To");
    const subject = required(req.body.subject, "Subject");
    const body = required(req.body.body, "Message");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || /[\r\n]/.test(to)) throw db.fail(400, "Enter one email address");
    const access = await accessFor(req.user.id);
    const link = db.one("SELECT google_email FROM google_links WHERE user_id = ?", req.user.id);
    const raw = google.buildDraftRaw({ from: link.google_email, to, subject, body });
    const created = await google.createDraft(access, raw);
    db.audit(req.user.id, "assistant.draft", "user", req.user.id, subject.slice(0, 120));
    res.json({ created: true, draftId: created.id || "", sent: false });
  }));

  app.post("/api/assistant/event", route(async (req, res) => {
    staffOnly(req);
    const kind = str(req.body.kind);
    const date = str(req.body.date);
    const time = str(req.body.time);
    if (!OPS_KINDS.has(kind)) throw db.fail(400, "Choose a visit type");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw db.fail(400, "Enter a date and time");
    const property = required(req.body.property, "Property");
    const vendor = required(req.body.vendor, "Vendor");
    const access = await accessFor(req.user.id);
    const event = google.buildOpsEvent({
      property,
      vendor,
      kind,
      date,
      time,
      summary: str(req.body.summary),
    });
    const created = await google.createEvent(access, event);
    db.audit(req.user.id, "assistant.event", "user", req.user.id, event.summary);
    res.json({ created: true, eventId: created.id || "", guests: 0 });
  }));

  app.post("/api/assistant/disconnect", route((req, res) => {
    staffOnly(req);
    db.run("DELETE FROM google_links WHERE user_id = ?", req.user.id);
    db.audit(req.user.id, "assistant.google_disconnected", "user", req.user.id, "");
    res.json({ ok: true });
  }));

  app.post("/api/assistant/prompt", route(async (req, res) => {
    staffOnly(req);
    const text = String(req.body.text || "").replace(/\s+/g, " ").trim().slice(0, 2000);
    if (!text) throw db.fail(400, "Type what you want your assistant to learn or correct");
    const personaRow = db.one("SELECT body FROM assistant_notes WHERE user_id = ? AND kind = 'persona'", req.user.id);
    const vendors = db.all("SELECT id, name FROM vendors");
    const result = applyPrompt(text, { persona: personaRow?.body || "", vendors });
    let reply = result.reply;
    if (result.scope === "mail") reply = await learnForPrompt(req.user.id);
    if (result.vendor) {
      db.add("vendors", {
        name: result.vendor.name,
        trade: result.vendor.trade,
        email: result.vendor.email,
        phone: result.vendor.phone,
        address: "",
        insurance_carrier: "",
        insurance_expires: "",
        license_number: "",
        license_expires: "",
        notes: "Added from an assistant prompt. Shared by every Sunseeker login.",
      });
      db.audit(req.user.id, "assistant.vendor_added", "vendor", null, result.vendor.name);
    } else if (result.scope === "personal") {
      saveNote(req.user.id, "persona", result.persona);
    }
    recordTurn(req.user.id, text, reply);
    db.audit(req.user.id, "assistant.prompt", "user", req.user.id, result.scope);
    res.json({ reply, sent: false, scope: result.scope });
  }));

  app.get("/api/auth/dropbox/start", route((req, res) => {
    if (!req.user || !STAFF.has(req.user.role)) {
      redirect(res, "/?dropbox=signin");
      return;
    }
    if (!dropbox.configured()) {
      redirect(res, "/#/assistant?dropbox=config");
      return;
    }
    const nonce = require("crypto").randomBytes(16).toString("hex");
    const state = google.signState({ nonce, purpose: "dropbox", userId: req.user.id });
    res.setHeader("Set-Cookie", `dstate=${nonce}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`);
    redirect(res, dropbox.authUrl({ redirect: dropbox.redirectUri(req), state }));
  }));

  app.get("/api/auth/dropbox/callback", route(async (req, res) => {
    const fail = (code) => redirect(res, `/#/assistant?dropbox=${code}`, "dstate=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    if (req.query.error) {
      fail("denied");
      return;
    }
    const state = google.readState(req.query.state);
    const nonce = readCookie(req, "dstate");
    if (!req.user || !state || state.purpose !== "dropbox" || state.nonce !== nonce || req.user.id !== Number(state.userId)) {
      fail("failed");
      return;
    }
    try {
      const tokens = await dropbox.exchangeCode(String(req.query.code || ""), dropbox.redirectUri(req));
      const profile = await dropbox.account(tokens.access_token);
      saveDropbox(req.user.id, profile.email || "", tokens);
      db.audit(req.user.id, "assistant.dropbox_connected", "user", req.user.id, profile.email || "");
      redirect(res, "/#/assistant?dropbox=connected", "dstate=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    } catch {
      fail("failed");
    }
  }));

  app.post("/api/assistant/dropbox/disconnect", route((req, res) => {
    staffOnly(req);
    db.run("DELETE FROM dropbox_links WHERE user_id = ?", req.user.id);
    res.json({ ok: true });
  }));
}

function dropboxStatus(req) {
  const link = db.one("SELECT dropbox_email, connected_at FROM dropbox_links WHERE user_id = ?", req.user.id);
  return {
    configured: dropbox.configured(),
    connected: Boolean(link),
    email: link?.dropbox_email || "",
    connectedAt: link?.connected_at || "",
    redirectUri: dropbox.redirectUri(req),
  };
}

async function learnForPrompt(userId) {
  try {
    const access = await accessFor(userId);
    const inbox = await google.listMail(
      access,
      "in:inbox -in:spam -category:promotions -category:social -category:forums newer_than:60d",
      12
    );
    const sent = await google.listMail(access, "in:sent newer_than:120d", 12);
    saveNote(userId, "mail_context", JSON.stringify({ readAt: db.nowStamp(), inbox, sent }));
    const voice = db.one("SELECT body FROM assistant_notes WHERE user_id = ? AND kind = 'voice'", userId);
    if (!voice || !String(voice.body).trim()) {
      const sample = sent.map((row) => row.snippet).filter(Boolean).slice(0, 5).join("\n\n").slice(0, 1200);
      if (sample) saveNote(userId, "voice", sample);
    }
    return `I read ${inbox.length} inbox messages and ${sent.length} sent messages into your assistant only.`;
  } catch (error) {
    if (error.status === 400) return error.message;
    return "I couldn't read mail on this account.";
  }
}

function recordTurn(userId, text, reply) {
  const at = db.nowStamp();
  db.add("assistant_messages", { user_id: userId, role: "user", body: text, created_at: at });
  db.add("assistant_messages", { user_id: userId, role: "assistant", body: reply, created_at: at });
}

function saveDropbox(userId, email, tokens) {
  const expires = new Date(Date.now() + Number(tokens.expires_in || 0) * 1000).toISOString();
  const current = db.one("SELECT refresh_token FROM dropbox_links WHERE user_id = ?", userId);
  const refresh = tokens.refresh_token ? google.seal(tokens.refresh_token) : current?.refresh_token || "";
  const row = {
    dropbox_email: email,
    refresh_token: refresh,
    access_token: google.seal(tokens.access_token || ""),
    access_expires: expires,
    connected_at: db.nowStamp(),
  };
  if (current) {
    db.run(
      "UPDATE dropbox_links SET dropbox_email = ?, refresh_token = ?, access_token = ?, access_expires = ?, connected_at = ? WHERE user_id = ?",
      row.dropbox_email, row.refresh_token, row.access_token, row.access_expires, row.connected_at, userId
    );
    return;
  }
  db.add("dropbox_links", { user_id: userId, ...row });
}

function saveNote(userId, kind, body) {
  const existing = db.one("SELECT id FROM assistant_notes WHERE user_id = ? AND kind = ?", userId, kind);
  if (existing) {
    db.run("UPDATE assistant_notes SET body = ?, updated_at = ? WHERE id = ?", body, db.nowStamp(), existing.id);
    return;
  }
  db.add("assistant_notes", { user_id: userId, kind, body, updated_at: db.nowStamp() });
}

function saveLink(userId, email, tokens) {
  const expires = new Date(Date.now() + Number(tokens.expires_in || 0) * 1000).toISOString();
  const current = db.one("SELECT refresh_token, watch_started_at FROM google_links WHERE user_id = ?", userId);
  const refresh = tokens.refresh_token ? google.seal(tokens.refresh_token) : current?.refresh_token;
  if (!refresh) throw db.fail(400, "Google did not return a connection. Try again.");
  const row = {
    google_email: email,
    refresh_token: refresh,
    access_token: google.seal(tokens.access_token || ""),
    access_expires: expires,
    watch_started_at: current?.watch_started_at || db.nowStamp(),
    connected_at: db.nowStamp(),
  };
  if (current) {
    db.run(
      `UPDATE google_links SET google_email = ?, refresh_token = ?, access_token = ?, access_expires = ?, watch_started_at = ?, connected_at = ? WHERE user_id = ?`,
      row.google_email,
      row.refresh_token,
      row.access_token,
      row.access_expires,
      row.watch_started_at,
      row.connected_at,
      userId
    );
    return;
  }
  db.add("google_links", { user_id: userId, ...row });
}

async function accessFor(userId) {
  const link = db.one("SELECT * FROM google_links WHERE user_id = ?", userId);
  if (!link) throw db.fail(400, "Connect Gmail on this account first. Drafts are saved in that mailbox and nothing is sent.");
  if (!google.configured()) throw db.fail(400, "Gmail is not configured on this server yet.");
  const stillValid = link.access_expires && new Date(link.access_expires).getTime() - Date.now() > 60 * 1000 && link.access_token;
  if (stillValid) return google.unseal(link.access_token);
  const refreshed = await google.refreshAccess(google.unseal(link.refresh_token));
  const expires = new Date(Date.now() + Number(refreshed.expires_in || 0) * 1000).toISOString();
  db.run(
    "UPDATE google_links SET access_token = ?, access_expires = ? WHERE user_id = ?",
    google.seal(refreshed.access_token),
    expires,
    userId
  );
  return refreshed.access_token;
}

function clearStateCookie() {
  return "gstate=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0";
}

function redirect(res, location, cookies) {
  if (cookies) res.setHeader("Set-Cookie", cookies);
  res.statusCode = 302;
  res.setHeader("Location", location);
  res.end();
}

module.exports = { register, saveNote };
