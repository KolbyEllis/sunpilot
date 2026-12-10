import { api } from "./api.js";
import { badge, esc, page, setActions, toast } from "./ui.js";

function lines(rows, render) {
  if (!rows.length) return `<p class="muted">None yet.</p>`;
  return rows.map(render).join("");
}

function connectRow(name, detail, action) {
  return `<div class="connect-row"><div><strong>${esc(name)}</strong><div class="muted">${detail}</div></div><div>${action}</div></div>`;
}

export async function assistantPage(outlet, query) {
  const data = await api.get("/api/assistant");
  const google = data.google;
  const box = data.dropbox || {};
  const thread = (data.messages || []).map((message) => `<div class="bubble ${message.role === "user" ? "mine" : ""}"><small>${message.role === "user" ? "You" : "Your assistant"}</small><span>${esc(message.body)}</span></div>`).join("")
    || `<p class="muted">Nothing sent yet. Try “Keep my replies to two sentences and always name the house.”</p>`;
  const persona = String(data.notes.persona || "").split("\n").filter(Boolean);
  const gmailButton = google.connected
    ? `<button class="btn btn-ghost" data-action="disconnect">Disconnect</button>`
    : (google.configured ? `<a class="btn btn-primary" href="/api/auth/google/start?purpose=connect">Connect</a>` : `<span class="muted">Setup needed</span>`);
  const dropboxButton = box.connected
    ? `<button class="btn btn-ghost" data-action="disconnect-dropbox">Disconnect</button>`
    : `<a class="btn btn-primary" href="/api/auth/dropbox/start">Connect</a>`;
  const googleSetup = google.configured ? "" : `<details><summary>How to turn on Gmail and Calendar</summary><ol class="setup-steps"><li>In Google Cloud, turn on the Gmail API and the Google Calendar API.</li><li>Create an OAuth client of type Web application.</li><li>Add this redirect URI: <code>${esc(google.redirectUri)}</code></li><li>Set <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> on this server, then restart.</li></ol><p class="field-note">The consent screen may mention sending mail. This assistant still only saves drafts.</p></details>`;
  const dropboxSetup = box.configured ? "" : `<p class="field-note">Dropbox connects after <code>DROPBOX_APP_KEY</code> and <code>DROPBOX_APP_SECRET</code> are set. Redirect URI: <code>${esc(box.redirectUri || "")}</code></p>`;
  const prompt = `<div class="card"><h2>Tell your assistant</h2><p class="field-note">Send teaches ${esc(data.account.name)}'s assistant only. It does not email anyone. A vendor you add here goes on the shared Sunseeker list.</p><form class="prompt-row" data-action="prompt"><textarea name="text" rows="3" required placeholder="Learn this, or correct how you work."></textarea><button class="btn btn-primary" type="submit">Send</button></form><div class="thread">${thread}</div><h3>What this assistant follows</h3>${lines(persona, (line) => `<p>${esc(line)}</p>`)}</div>`;
  const connections = `<div class="card"><h2>Connections</h2><p class="field-note">Each login connects its own accounts.</p>${connectRow("Gmail", google.connected ? `Connected as ${esc(google.email)}` : "Not connected", gmailButton)}${connectRow("Google Calendar", google.connected ? "Connected with Gmail. Events stay private, with no guests." : "Uses the same Google connection as Gmail.", "")}${connectRow("Dropbox", box.connected ? `Connected as ${esc(box.email)}` : "Not connected", dropboxButton)}${googleSetup}${dropboxSetup}</div>`;
  const vendors = `<div class="card"><h2>Sunseeker vendor list</h2><p class="field-note">One list for every property manager. Say “add vendor Ridge Roofing, roofing, 480-555-0140” in the prompt.</p>${lines(data.vendors, (row) => `<p>${esc(row.name)} · ${esc(row.trade || "Vendor")} · ${esc(row.phone || row.email || "")}</p>`)}</div>`;
  const company = `<div class="card"><h2>Houses and open work</h2>${lines(data.properties, (row) => `<p>${esc(row.name)} · ${esc(row.address)}, ${esc(row.city)}</p>`)}<h3>Open work</h3>${lines(data.workOrders, (row) => `<p>${esc(row.title)} · ${esc(row.property || "")} · ${esc(row.vendor || "Unassigned")} ${badge(row.status)}</p>`)}</div>`;
  const draft = google.connected
    ? `<div class="card"><h2>Save a draft</h2><p class="field-note">Creates a draft in ${esc(google.email)}. It does not send.</p><form class="stack" data-action="draft"><label>To<input name="to" type="email" required/></label><label>Subject<input name="subject" required/></label><label>Message<textarea name="body" rows="5" required></textarea></label><button class="btn btn-primary" type="submit">Save draft in Gmail</button></form></div><div class="card"><h2>Log a visit</h2><form class="stack" data-action="event"><label>Property<input name="property" required/></label><label>Vendor<input name="vendor" required/></label><label>Type<select name="kind"><option value="dispatch">Dispatch</option><option value="follow_up">Follow-up</option><option value="payment">Payment</option><option value="estimate">Estimate</option></select></label><label>Date<input name="date" type="date" required/></label><label>Time<input name="time" type="time" required/></label><label>Note<textarea name="summary" rows="3"></textarea></label><button class="btn btn-primary" type="submit">Add to my calendar</button></form></div>`
    : "";
  outlet.innerHTML = page(
    "Assistant",
    "",
    `<div class="assistant-grid">${prompt}${connections}${vendors}${company}${draft}</div>`,
    `${data.account.name}'s assistant. Another property manager login has its own.`
  );
  const flag = query.get("google");
  const dropboxFlag = query.get("dropbox");
  if (flag === "connected") toast("Gmail and Calendar are connected on this account.");
  if (flag === "mismatch") toast("That Gmail does not match this SunPilot login.", "error");
  if (dropboxFlag === "connected") toast("Dropbox is connected on this account.");
  if (dropboxFlag === "config") toast("Dropbox needs an app key on this server first.", "error");
  if (dropboxFlag === "failed" || dropboxFlag === "denied") toast("Dropbox did not connect.", "error");
  if (flag || dropboxFlag) history.replaceState(null, "", `${location.pathname}#/assistant`);
  setActions({
    prompt: async (form) => {
      const text = new FormData(form).get("text");
      const result = await api.post("/api/assistant/prompt", { text });
      if (result.sent) throw new Error("That was not sent to anyone.");
      toast(result.reply);
      form.reset();
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    },
    disconnect: async () => {
      await api.post("/api/assistant/disconnect");
      toast("Gmail and Calendar disconnected from this account");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    },
    "disconnect-dropbox": async () => {
      await api.post("/api/assistant/dropbox/disconnect");
      toast("Dropbox disconnected from this account");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    },
    draft: async (form) => {
      const result = await api.post("/api/assistant/draft", Object.fromEntries(new FormData(form)));
      if (result.sent) throw new Error("The draft was not saved, because sending is blocked.");
      toast("Draft saved in Gmail. It was not sent.");
      form.reset();
    },
    event: async (form) => {
      await api.post("/api/assistant/event", Object.fromEntries(new FormData(form)));
      toast("Private calendar event added. No one was invited.");
      form.reset();
    },
  });
}
