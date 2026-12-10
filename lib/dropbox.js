const google = require("./google");

const TOKEN_URL = "https://api.dropboxapi.com/oauth2/token";
const ACCOUNT_URL = "https://api.dropboxapi.com/2/users/get_current_account";

function configured() {
  return Boolean(process.env.DROPBOX_APP_KEY && process.env.DROPBOX_APP_SECRET);
}

function redirectUri(req) {
  if (process.env.DROPBOX_REDIRECT_URI) return process.env.DROPBOX_REDIRECT_URI;
  return google.redirectUri(req).replace("/api/auth/google/callback", "/api/auth/dropbox/callback");
}

function authUrl({ redirect, state }) {
  const url = new URL("https://www.dropbox.com/oauth2/authorize");
  url.searchParams.set("client_id", process.env.DROPBOX_APP_KEY || "");
  url.searchParams.set("redirect_uri", redirect);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("token_access_type", "offline");
  url.searchParams.set("state", state);
  return url.toString();
}

async function exchangeCode(code, redirect) {
  const body = new URLSearchParams({
    code,
    grant_type: "authorization_code",
    redirect_uri: redirect,
    client_id: process.env.DROPBOX_APP_KEY || "",
    client_secret: process.env.DROPBOX_APP_SECRET || "",
  });
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error("Dropbox did not accept that connection."), { status: 502 });
  }
  return data;
}

async function account(accessToken) {
  const response = await fetch(ACCOUNT_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error("Dropbox did not confirm that account."), { status: 502 });
  }
  return data;
}

module.exports = { configured, redirectUri, authUrl, exchangeCode, account };
