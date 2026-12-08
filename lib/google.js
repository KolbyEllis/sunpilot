const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/calendar.events",
].join(" ");

const GMAIL_ORIGIN = "https://gmail.googleapis.com/gmail/v1/users/me/";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";
const EVENT_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=none";

function configured() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

function clientId() {
  return process.env.GOOGLE_CLIENT_ID || "";
}

function clientSecret() {
  return process.env.GOOGLE_CLIENT_SECRET || "";
}

function redirectUri(req) {
  if (process.env.GOOGLE_REDIRECT_URI) return process.env.GOOGLE_REDIRECT_URI;
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost:3000").split(",")[0].trim();
  const forwarded = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const proto = forwarded || (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
  return `${proto}://${host}/api/auth/google/callback`;
}

function dataDir() {
  if (process.env.AWS_LAMBDA_FUNCTION_NAME) return path.join("/tmp", "sunpilot-data");
  return path.join(__dirname, "..", "data");
}

function secret() {
  if (process.env.GOOGLE_TOKEN_KEY) return process.env.GOOGLE_TOKEN_KEY;
  const file = path.join(dataDir(), "google.key");
  fs.mkdirSync(dataDir(), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
  return fs.readFileSync(file, "utf8").trim();
}

function key32() {
  return crypto.createHash("sha256").update(secret()).digest();
}

function seal(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key32(), iv);
  const enc = Buffer.concat([cipher.update(String(text), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64url");
}

function unseal(payload) {
  const raw = Buffer.from(String(payload || ""), "base64url");
  if (raw.length < 29) throw Object.assign(new Error("Reconnect Gmail. The saved connection could not be read."), { status: 400 });
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const enc = raw.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key32(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}

function signState(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, iat: Date.now() })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

function readState(state) {
  const [body, sig] = String(state || "").split(".");
  if (!body || !sig) return null;
  const expected = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return null;
  let data;
  try {
    data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!data || typeof data.iat !== "number" || Date.now() - data.iat > 10 * 60 * 1000) return null;
  return data;
}

function authUrl({ redirect, state }) {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", clientId());
  url.searchParams.set("redirect_uri", redirect);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", SCOPES);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  return url.toString();
}

function assertGoogleUrl(url) {
  const allowed = url.startsWith(GMAIL_ORIGIN) || url === TOKEN_URL || url === USERINFO_URL || url === EVENT_URL;
  if (!allowed || /\/(send|forward|reply)(\?|$)/.test(url)) {
    throw Object.assign(new Error("That Google action is blocked."), { status: 400 });
  }
}

async function googleFetch(url, options = {}) {
  assertGoogleUrl(url);
  const response = await fetch(url, options);
  const text = await response.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }
  }
  if (!response.ok) {
    const message = data.error?.message || data.error_description || "Google did not accept that request.";
    throw Object.assign(new Error(message), { status: response.status === 401 ? 401 : 502 });
  }
  return data;
}

async function exchangeCode(code, redirect) {
  const body = new URLSearchParams({
    code,
    client_id: clientId(),
    client_secret: clientSecret(),
    redirect_uri: redirect,
    grant_type: "authorization_code",
  });
  return googleFetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
}

async function userInfo(accessToken) {
  return googleFetch(USERINFO_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
}

async function refreshAccess(refreshToken) {
  const body = new URLSearchParams({
    client_id: clientId(),
    client_secret: clientSecret(),
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  return googleFetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
}

function headerValue(value, max = 500) {
  return String(value || "").replace(/[\r\n]+/g, " ").trim().slice(0, max);
}

function emailHeader(value) {
  const match = headerValue(value, 200).match(/^[^\s@]+@[^\s@]+\.[^\s@]+/);
  return match ? match[0] : "";
}

function buildDraftRaw({ from, to, subject, body }) {
  const text = [
    `From: ${emailHeader(from)}`,
    `To: ${emailHeader(to)}`,
    `Subject: ${headerValue(subject, 200)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    String(body || "").replace(/\r\n/g, "\n").replace(/\n/g, "\r\n").slice(0, 8000),
  ].join("\r\n");
  return Buffer.from(text, "utf8").toString("base64url");
}

function shiftMinutes(date, time, minutes) {
  const [hour, minute] = time.split(":").map(Number);
  const total = hour * 60 + minute + minutes;
  const dayShift = Math.floor(total / 1440);
  const mins = ((total % 1440) + 1440) % 1440;
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + dayShift));
  const hh = String(Math.floor(mins / 60)).padStart(2, "0");
  const mm = String(mins % 60).padStart(2, "0");
  return { date: next.toISOString().slice(0, 10), time: `${hh}:${mm}` };
}

const KIND_LABEL = {
  dispatch: "Dispatch",
  follow_up: "Follow-up",
  payment: "Payment",
  estimate: "Estimate",
};

function buildOpsEvent({ property, vendor, kind, date, time, summary }) {
  const end = shiftMinutes(date, time, 30);
  return {
    summary: headerValue(`${KIND_LABEL[kind]} · ${property} · ${vendor}`, 180),
    description: String(summary || "").slice(0, 2000),
    start: { dateTime: `${date}T${time}:00`, timeZone: "America/Phoenix" },
    end: { dateTime: `${end.date}T${end.time}:00`, timeZone: "America/Phoenix" },
    transparency: "transparent",
    visibility: "private",
    reminders: { useDefault: false },
  };
}

function messageId(value) {
  const id = String(value || "");
  if (!/^[A-Za-z0-9]+$/.test(id)) throw Object.assign(new Error("That message could not be read."), { status: 400 });
  return id;
}

async function listMail(accessToken, query, max = 12) {
  const url = new URL(`${GMAIL_ORIGIN}messages`);
  url.searchParams.set("q", query);
  url.searchParams.set("maxResults", String(max));
  const listed = await googleFetch(url.toString(), { headers: { Authorization: `Bearer ${accessToken}` } });
  const rows = [];
  for (const item of (listed.messages || []).slice(0, max)) {
    const id = messageId(item.id);
    const full = await googleFetch(
      `${GMAIL_ORIGIN}messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    const headers = Object.fromEntries((full.payload?.headers || []).map((header) => [header.name.toLowerCase(), header.value]));
    rows.push({
      from: headerValue(headers.from, 180),
      to: headerValue(headers.to, 180),
      subject: headerValue(headers.subject, 180),
      date: headerValue(headers.date, 80),
      snippet: headerValue(full.snippet, 240),
    });
  }
  return rows;
}

async function createDraft(accessToken, raw) {
  return googleFetch(`${GMAIL_ORIGIN}drafts`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ message: { raw } }),
  });
}

async function createEvent(accessToken, event) {
  const payload = { ...event };
  delete payload.attendees;
  delete payload.attendeeEmails;
  return googleFetch(EVENT_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

module.exports = {
  SCOPES,
  EVENT_URL,
  configured,
  redirectUri,
  seal,
  unseal,
  signState,
  readState,
  authUrl,
  exchangeCode,
  userInfo,
  refreshAccess,
  buildDraftRaw,
  buildOpsEvent,
  listMail,
  createDraft,
  createEvent,
  assertGoogleUrl,
};
