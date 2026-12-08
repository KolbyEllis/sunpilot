import { api } from "./api.js";
import { badge, esc, page, setActions, toast } from "./ui.js";

function lines(rows, render) {
  if (!rows.length) return `<p class="muted">None yet.</p>`;
  return rows.map(render).join("");
}

export async function assistantPage(outlet, query) {
  const flag = query.get("google");
  const data = await api.get("/api/assistant");
  const google = data.google;
  const setup = google.configured
    ? ""
    : `<div class="card"><h2>Connect Gmail</h2><p>Property managers sign in with their own Gmail. SunPilot needs a Google sign-in client before that button works. This server does not have one yet.</p><ol class="setup-steps"><li>In Google Cloud, create a project and turn on the Gmail API and the Google Calendar API.</li><li>Create an OAuth client of type Web application.</li><li>Add this redirect URI: <code>${esc(google.redirectUri)}</code></li><li>On the server that runs SunPilot, set <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code>, then restart.</li><li>Come back to the property manager sign-in and choose Continue with Gmail.</li></ol><p class="field-note">Google's consent screen may mention sending mail, because drafts live in the same permission. This tab never sends, replies, or forwards. A draft waits in Gmail until that person sends it. Calendar events are private, with no guests and no email to the vendor.</p></div>`;
  const connection = google.connected
    ? `<div class="card"><h2>This account's Gmail</h2><p>Connected as ${esc(google.email)}. Notes below belong to ${esc(data.account.name)} only.</p><p class="field-note">Watching mail that arrives after ${esc(google.watchStartedAt || "now")}.</p><div class="page-actions"><button class="btn btn-primary" data-action="learn">Read Inbox and Sent for context</button><button class="btn btn-ghost" data-action="disconnect">Disconnect</button></div></div>`
    : `<div class="card"><h2>This account's Gmail</h2><p>${google.configured ? `Connect ${esc(data.account.email)} to read mail, save drafts, and log visits on that person's calendar.` : "After the Google client is set, each property manager connects their own Gmail here."}</p>${google.configured ? `<a class="btn btn-primary" href="/api/auth/google/start?purpose=connect">Connect this Gmail</a>` : ""}</div>`;
  const mail = data.mail && data.mail.inbox ? data.mail : { inbox: [], sent: [] };
  const mailCard = `<div class="card"><h2>Mail context</h2><p class="field-note">${mail.readAt ? `Last read ${esc(mail.readAt)}. A later read does not replace the writing sample once you have saved one.` : "Nothing has been read into this account yet."}</p><h3>Inbox</h3>${lines(mail.inbox || [], (row) => `<p><strong>${esc(row.subject || "(no subject)")}</strong><br><span class="muted">${esc(row.from)} · ${esc(row.date)}</span><br>${esc(row.snippet)}</p>`)}<h3>Sent</h3>${lines(mail.sent || [], (row) => `<p><strong>${esc(row.subject || "(no subject)")}</strong><br><span class="muted">${esc(row.to)} · ${esc(row.date)}</span><br>${esc(row.snippet)}</p>`)}</div>`;
  const notes = `<div class="card"><h2>How you write</h2><form class="stack" data-action="save-voice"><label>Writing sample<textarea name="body" rows="5">${esc(data.notes.voice)}</textarea></label><button class="btn btn-primary" type="submit">Save writing sample</button></form></div><div class="card"><h2>Open issues</h2><form class="stack" data-action="save-issues"><label>What is still unfinished<textarea name="body" rows="5">${esc(data.notes.openIssues)}</textarea></label><button class="btn btn-primary" type="submit">Save open issues</button></form></div><div class="card"><h2>Your tweaks</h2><form class="stack" data-action="save-preferences"><label>How this account should handle mail<textarea name="body" rows="4" placeholder="Example: short replies, no exclamation points, mention the house address.">${esc(data.notes.preferences)}</textarea></label><button class="btn btn-primary" type="submit">Save tweaks</button></form></div>`;
  const company = `<div class="card"><h2>Company record</h2><p class="field-note">Houses, vendors, and open work are shared. A coworker's private notes are not.</p><h3>Properties</h3>${lines(data.properties, (row) => `<p>${esc(row.name)} · ${esc(row.address)}, ${esc(row.city)} ${esc(row.state)}</p>`)}<h3>Vendors</h3>${lines(data.vendors, (row) => `<p>${esc(row.name)} · ${esc(row.trade || "Vendor")} · ${esc(row.phone || row.email || "")}</p>`)}<h3>Open work</h3>${lines(data.workOrders, (row) => `<p>${esc(row.title)} · ${esc(row.property || "")} · ${esc(row.vendor || "Unassigned")} ${badge(row.status)}</p>`)}</div>`;
  const draft = google.connected
    ? `<div class="card"><h2>Save a draft</h2><p class="field-note">This creates a draft in ${esc(google.email)}. It does not send.</p><form class="stack" data-action="draft"><label>To<input name="to" type="email" required/></label><label>Subject<input name="subject" required/></label><label>Message<textarea name="body" rows="6" required></textarea></label><button class="btn btn-primary" type="submit">Save draft in Gmail</button></form></div><div class="card"><h2>Log a visit</h2><p class="field-note">One private event on this person's calendar. No guests, and the vendor is not emailed.</p><form class="stack" data-action="event"><label>Property<input name="property" required/></label><label>Vendor<input name="vendor" required/></label><label>Type<select name="kind"><option value="dispatch">Dispatch</option><option value="follow_up">Follow-up</option><option value="payment">Payment</option><option value="estimate">Estimate</option></select></label><label>Date<input name="date" type="date" required/></label><label>Time<input name="time" type="time" required/></label><label>Note<textarea name="summary" rows="3"></textarea></label><button class="btn btn-primary" type="submit">Add to my calendar</button></form></div>`
    : `<div class="card"><h2>Drafts and calendar</h2><p>Connect this account's Gmail to save drafts and log visits. Until then, nothing is written to Google.</p></div>`;
  outlet.innerHTML = page(
    "Assistant",
    "",
    `${setup}<div class="assistant-grid">${connection}${notes}${mailCard}${company}${draft}</div>`,
    `Signed in as ${data.account.name}. This assistant is separate from every other property manager login.`
  );
  if (flag === "connected") toast("Gmail and Calendar are connected on this account.");
  if (flag === "mismatch") toast("That Gmail does not match this SunPilot login.", "error");
  if (flag) history.replaceState(null, "", `${location.pathname}#/assistant`);
  setActions({
    "save-voice": (form) => saveNote("voice", form, "Writing sample saved"),
    "save-issues": (form) => saveNote("open_issues", form, "Open issues saved"),
    "save-preferences": (form) => saveNote("preferences", form, "Tweaks saved"),
    learn: async () => {
      const result = await api.post("/api/assistant/learn");
      toast(`Read ${result.inbox} inbox messages and ${result.sent} sent messages.`);
      location.hash = "#/assistant";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    },
    disconnect: async () => {
      await api.post("/api/assistant/disconnect");
      toast("Gmail disconnected from this account");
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

async function saveNote(kind, form, message) {
  const body = new FormData(form).get("body");
  await api.put("/api/assistant/notes", { kind, body });
  toast(message);
}
