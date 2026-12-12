import { api } from "./api.js";
import { badge, empty, esc, fmtDate, labelize, money, page, setActions, toast, todayInput } from "./ui.js";

const methods = [
  { value: "ACH", label: "Bank account (ACH)" },
  { value: "Card", label: "Card" },
  { value: "Check", label: "Check" },
];

function section(title, id) {
  return `<h2 class="phone-section" ${id ? `id="${esc(id)}"` : ""}>${esc(title)}</h2>`;
}

function showResult() {
  document.getElementById("phone-result")?.scrollIntoView({ block: "start" });
}

function card(body, go) {
  if (go) return `<button class="phone-card" data-go="${esc(go)}">${body}</button>`;
  return `<article class="card">${body}</article>`;
}

function paySetup(processor) {
  const missing = Array.isArray(processor.missing) ? processor.missing : [];
  if (!processor.connected) {
    const keys = missing.length ? missing.join(" and ") : "STRIPE_SECRET_KEY";
    return `<div class="setup-state" role="status"><strong>Checkout is not connected</strong><p>Card and bank checkout is not set up on this host. Saving a request tells Sunseeker you want to pay. It does not take money and does not change the balance.</p><p>The balance changes only after a verified Stripe webhook. Missing ${esc(keys)}.</p></div>`;
  }
  if (!processor.webhook) {
    return `<div class="setup-state setup-warn" role="status"><strong>Waiting on the payment webhook</strong><p>Checkout can open, but STRIPE_WEBHOOK_SECRET is not set. The balance stays the same until a verified Stripe notice posts the payment.</p></div>`;
  }
  return `<div class="setup-state setup-ready" role="status"><strong>Secure checkout is ready</strong><p>Continue opens a card or bank checkout. The balance changes only after Stripe confirms the payment.</p></div>`;
}

export async function showDocument(outlet, id) {
  const document = await api.get(`/api/documents/${id}`);
  outlet.innerHTML = `<article class="paper"><div class="page-actions"><button class="btn btn-ghost" data-action="print">Print</button></div><h1>${esc(document.name)}</h1><p class="muted">${esc(labelize(document.category))} · ${fmtDate(document.created_at)}</p><pre class="doc">${esc(document.content || "This record has no text body.")}</pre></article>`;
  setActions({ print: () => window.print() });
}

export async function showStatement(outlet, id) {
  const { statement, company } = await api.get(`/api/statements/${id}`);
  const detail = statement.detail || {};
  const row = (label, amount, strong = false) => `<tr class="${strong ? "total-row" : ""}"><td>${esc(label)}</td><td>${money(amount)}</td></tr>`;
  const lines = (items) => (items || []).map((item) => row(item.description || "Item", item.amount)).join("");
  outlet.innerHTML = page("Owner statement", `<button class="btn btn-ghost" data-action="print">Print</button>`, `<article class="paper"><header><div><strong>${esc(company.name)}</strong><div class="muted">${esc([company.address, company.city, company.state].filter(Boolean).join(", "))}</div><div class="muted">${esc(company.phone || "")}</div></div><div><strong>Owner statement</strong><div class="muted">Cash basis</div></div></header><h1>${esc(statement.property)}</h1><p class="muted">${esc(statement.address || "")} ${esc(statement.city || "")}</p><p class="muted">${esc(statement.owner)} · ${fmtDate(statement.period_start)} – ${fmtDate(statement.period_end)} · ${esc(detail.ownershipPercent || 100)}% ownership</p><table class="statement-table">${row("Beginning balance", statement.beginning_cents)}${lines(detail.income)}${row("Income", statement.income_cents, true)}${lines(detail.expenses)}${row("Operating expenses", statement.expense_cents, true)}${row("Management fee", statement.management_fee_cents)}${lines(detail.contributions)}${row("Owner contributions", statement.contribution_cents)}${lines(detail.distributions)}${row("Owner distributions", statement.distribution_cents)}${row("Ending balance", statement.ending_balance_cents, true)}</table></article>`);
  setActions({ print: () => window.print() });
}

export async function renderPortal(outlet, parts, user) {
  const pageName = parts[1] || "home";
  if (user.role === "owner") return ownerPortal(outlet, pageName);
  if (user.role === "vendor") return vendorPortal(outlet, pageName, parts[2]);
  return tenantPortal(outlet, pageName);
}

async function tenantPortal(outlet, pageName) {
  const data = await api.get("/api/portal/tenant");
  const refresh = () => tenantPortal(outlet, pageName);
  if (!data.lease) {
    outlet.innerHTML = page("Resident portal", "", empty("No lease is linked to this login yet."));
    setActions({});
    return;
  }
  if (pageName === "pay") {
    const processor = data.processor || { connected: false };
    const requests = data.paymentRequests || [];
    const requestCards = requests.length
      ? requests.map((row) => card(`<div class="phone-line"><strong>${money(row.amount_cents)}</strong>${badge(row.status)}</div><p class="muted">${fmtDate(row.created_at)} · ${esc(row.method)}</p>`)).join("")
      : `<p class="muted">No payment requests yet.</p>`;
    const chargeCards = data.charges.map((charge) => card(`<div class="phone-line"><strong>${esc(charge.description)}</strong>${badge(charge.status)}</div><p class="muted">${fmtDate(charge.due_date)} · due ${money(charge.amount_cents)} · paid ${money(charge.paid_cents)}</p>`)).join("");
    outlet.innerHTML = page("Pay rent", "", `${paySetup(processor)}${card(`<p class="muted">Amount due</p><div class="balance">${money(data.balance)}</div><p class="muted">${esc(data.lease.property_name)} · Unit ${esc(data.lease.unit_name)}</p>${data.plan ? `<p>Payment plan: ${money(data.plan.installment_cents)} ${esc(data.plan.frequency)}, ${money(data.plan.remaining_cents)} remaining.</p>` : ""}`)}<form class="card stack" data-action="pay"><label>Amount<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" value="${(data.balance / 100).toFixed(2)}" required/></label><label>Method<select name="method">${methods.map((method) => `<option value="${method.value}">${esc(method.label)}</option>`).join("")}</select></label><button class="btn btn-primary" type="submit" ${data.balance <= 0 ? "disabled" : ""}>${processor.connected ? "Continue to pay" : "Save payment request"}</button></form>${section("Payment requests", "phone-result")}${requestCards}${section("Charges")}${chargeCards}${card(`<h2>Autopay</h2><form class="stack" data-action="autopay"><label class="check"><input type="checkbox" name="enabled" ${data.lease.autopay ? "checked" : ""}/> Pay the full open balance automatically</label><label>Method<select name="method"><option ${data.lease.autopay_method === "Card" ? "selected" : ""}>Card</option><option ${data.lease.autopay_method !== "Card" ? "selected" : ""}>ACH</option></select></label><p class="field-note">Autopay is saved on this lease. It charges a card or bank only after checkout is connected.</p><button class="btn btn-ghost" type="submit">Save autopay</button></form>`)}`);
  } else if (pageName === "maintenance") {
    const orders = data.workOrders.length
      ? data.workOrders.map((order) => card(`<div class="phone-line"><strong>${esc(order.title)}</strong>${badge(order.status)}</div><p class="muted">${esc(order.category || "Repair")} · ${fmtDate(order.created_at)}</p>${order.photo_url ? `<img class="photo" src="${esc(order.photo_url)}" alt=""/>` : ""}`)).join("")
      : empty("No requests yet.");
    outlet.innerHTML = page("Maintenance", "", `<form class="card stack" data-action="request"><label>What needs attention<input name="title" required/></label><label>Category<select name="category">${["Plumbing", "HVAC", "Appliance", "Electrical", "Pest", "Other"].map((item) => `<option>${esc(item)}</option>`).join("")}</select></label><label>Priority<select name="priority"><option value="low">Low</option><option value="normal" selected>Normal</option><option value="urgent">Urgent</option></select></label><label>Details<textarea name="description"></textarea></label><label>Photo<input type="file" accept="image/*"/></label><button class="btn btn-primary" type="submit">Submit request</button></form>${section("Your requests", "phone-result")}${orders}`);
  } else if (pageName === "documents") {
    const docs = data.documents.length
      ? data.documents.map((doc) => card(`<strong>${esc(doc.name)}</strong><p class="muted">${esc(labelize(doc.category))} · ${fmtDate(doc.created_at)}</p>`, `#/documents/${doc.id}`)).join("")
      : empty("No lease documents yet.");
    outlet.innerHTML = page("Documents", "", docs);
  } else if (pageName === "messages") {
    const thread = [...data.messages].reverse();
    outlet.innerHTML = page("Texts", "", `<div class="thread">${thread.map((message) => `<article class="bubble ${message.subject === "Text from resident" ? "mine" : ""}"><p>${esc(message.body)}</p><small>${esc(message.channel === "sms" || message.channel === "text" ? "Text" : labelize(message.channel))} · ${fmtDate(message.created_at)}</small></article>`).join("") || empty("Texts with Sunseeker show up here.")}</div><form class="card stack" data-action="reply"><label>Reply<textarea name="body" required placeholder="Send a text to the office"></textarea></label><button class="btn btn-primary" type="submit">Send text</button></form>`);
  } else {
    const repairs = data.workOrders.length
      ? data.workOrders.slice(0, 5).map((order) => `<p class="phone-line"><span>${esc(order.title)}</span>${badge(order.status)}</p>`).join("")
      : `<p class="muted">No open requests.</p>`;
    outlet.innerHTML = page(`Hello, ${data.tenant.first_name}`, "", `${card(`<p class="muted">Balance due</p><div class="balance">${money(data.balance)}</div><p>${esc(data.lease.property_name)} · Unit ${esc(data.lease.unit_name)}</p><button class="btn btn-primary" data-go="#/portal/pay">${data.balance > 0 ? "Pay rent" : "Payment history"}</button>`)}${card(`<p>Rent ${money(data.lease.rent_cents)} · due through ${fmtDate(data.lease.end_date)}</p><p class="badge-row">${badge(data.lease.status)} ${data.lease.autopay ? badge("autopay") : ""}</p>`)}${card(`<h2>Open repairs</h2>${repairs}<button class="btn btn-ghost" data-go="#/portal/maintenance">New request</button>`)}${card(`<h2>Keep SunPilot on your phone</h2><p>Add it to your Home Screen. Residents, owners, and vendors use this same app.</p><p class="muted">On iPhone: Share, then Add to Home Screen.</p><button class="btn btn-ghost" data-action="install">Install app</button>`)}`);
  }
  setActions({
    pay: async (form) => {
      const body = Object.fromEntries(new FormData(form));
      body.idempotencyKey = `pay-${Date.now()}`;
      const result = await api.post("/api/portal/tenant/payments", body);
      if (result.checkoutUrl) {
        location.href = result.checkoutUrl;
        return;
      }
      toast(result.settled ? "That payment already cleared." : "Payment request saved. The balance is unchanged.");
      await refresh();
      showResult();
    },
    autopay: async (form) => {
      const body = Object.fromEntries(new FormData(form));
      await api.post("/api/portal/tenant/autopay", { enabled: Boolean(body.enabled), method: body.method });
      toast("Autopay saved");
      await refresh();
    },
    reply: async (form) => {
      const body = Object.fromEntries(new FormData(form));
      await api.post("/api/portal/tenant/messages", body);
      toast("Text sent");
      form.reset();
      await refresh();
    },
    install: async () => {
      if (window.sunpilotInstall) {
        window.sunpilotInstall.prompt();
        return;
      }
      toast("On iPhone, use Share and then Add to Home Screen.");
    },
    request: async (form) => {
      const body = Object.fromEntries(new FormData(form));
      const file = form.querySelector('input[type="file"]')?.files?.[0];
      if (file) {
        body.photoDataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error("Could not read that photo"));
          reader.readAsDataURL(file);
        });
      }
      await api.post("/api/portal/tenant/work-orders", body);
      toast("Request sent to SunSeeker");
      form.reset();
      await refresh();
      showResult();
    },
  });
}

async function ownerPortal(outlet, pageName) {
  const data = await api.get("/api/portal/owner");
  const refresh = () => ownerPortal(outlet, pageName);
  const propertyOptions = data.properties.map((property) => `<option value="${property.id}">${esc(property.name)} (${property.percent}%)</option>`).join("");
  if (pageName === "statements") {
    const rows = data.statements.length
      ? data.statements.map((statement) => card(`<strong>${esc(statement.property)}</strong><p class="muted">${fmtDate(statement.period_start)} – ${fmtDate(statement.period_end)}</p><p class="phone-line"><span>Ending balance</span><strong>${money(statement.ending_balance_cents)}</strong></p>`, `#/statements/${statement.id}`)).join("")
      : empty("No statements yet.");
    outlet.innerHTML = page("Statements", "", rows);
  } else if (pageName === "funds") {
    const history = data.contributions.length
      ? data.contributions.map((item) => card(`<div class="phone-line"><strong>${money(item.amount_cents)}</strong><span class="muted">${fmtDate(item.contributed_at)}</span></div><p>${esc(data.properties.find((property) => property.id === item.property_id)?.name || "")}</p><p class="muted">${esc(item.memo)}</p>`)).join("")
      : `<p class="muted">No money sent yet.</p>`;
    outlet.innerHTML = page("Send money", "", `${card(`<p class="lede">Send money into a property for repairs, reserves, or a shortage. It posts to that property's trust cash right away.</p><form class="stack" data-action="funds"><label>Property<select name="propertyId" required>${propertyOptions}</select></label><label>Amount<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required/></label><label>Method<select name="method">${methods.map((method) => `<option value="${method.value}">${esc(method.label)}</option>`).join("")}</select></label><label>Memo<input name="memo" value="Owner funds"/></label><button class="btn btn-primary" type="submit">Send money</button></form>`)}${section("Sent", "phone-result")}${history}`);
  } else if (pageName === "approvals") {
    const rows = data.approvals.length
      ? data.approvals.map((item) => card(`<div class="phone-line"><strong>${esc(item.property || "")}</strong>${badge(item.status)}</div><p>${esc(item.notes || item.kind)}</p><p>${money(item.amount_cents)}</p>${item.status === "pending" ? `<div class="phone-actions"><button class="btn btn-primary" data-action="decide" data-id="${item.id}" data-status="approved">Approve</button><button class="btn btn-ghost" data-action="decide" data-id="${item.id}" data-status="denied">Deny</button></div>` : ""}`)).join("")
      : empty("No approvals are waiting.");
    outlet.innerHTML = page("Approvals", "", rows);
  } else if (pageName === "documents") {
    const docs = data.documents.length
      ? data.documents.map((doc) => card(`<strong>${esc(doc.name)}</strong><p class="muted">${fmtDate(doc.created_at)}</p>`, `#/documents/${doc.id}`)).join("")
      : empty("No documents yet.");
    outlet.innerHTML = page("Documents", "", docs);
  } else {
    const occupied = Object.fromEntries(data.occupancy.map((row) => [row.property_id, row]));
    const open = Object.fromEntries((data.openBalances || []).map((row) => [row.property_id, row.open_cents]));
    const first = data.owner.name.split(" ")[0];
    const properties = data.properties.map((property) => card(`<h2>${esc(property.name)}</h2><p class="muted">${esc(property.address)}</p><p>${property.percent}% ownership</p><p>${occupied[property.id] ? `${occupied[property.id].occupied} of ${occupied[property.id].units} units occupied` : ""}</p><p>Open rent ${money(open[property.id] || 0)}</p>`)).join("") || card(`<p class="muted">No properties are on this owner login yet.</p>`);
    const statements = data.statements.slice(0, 4).map((statement) => card(`<strong>${esc(statement.property)}</strong><p class="muted">${fmtDate(statement.period_end)}</p><p>${money(statement.ending_balance_cents)}</p>`, `#/statements/${statement.id}`)).join("") || `<p class="muted">No statements yet.</p>`;
    const collected = (data.collections || []).slice(0, 8).map((item) => `<p>${fmtDate(item.paid_at)} · ${esc(item.property)} · ${esc(`${item.first_name || ""} ${item.last_name || ""}`.trim())} · ${money(item.amount_cents)}</p>`).join("") || `<p class="muted">No rent has been posted on your houses yet.</p>`;
    const requests = (data.rentRequests || []).slice(0, 8).map((item) => `<p class="phone-line"><span>${fmtDate(item.created_at)} · ${esc(item.property)} · ${money(item.amount_cents)}</span>${badge(item.status)}</p>`).join("") || `<p class="muted">No payment requests on your houses.</p>`;
    const work = data.workOrders.slice(0, 6).map((order) => `<p class="phone-line"><span>${esc(order.property)} · ${esc(order.title)}</span>${badge(order.status)}</p>`).join("") || `<p class="muted">No work orders.</p>`;
    outlet.innerHTML = page(`Hello, ${first}`, "", `<p class="field-note">This is your owner portal. You only see houses you own.</p>${properties}${card(`<h2>Send money</h2><p>Add funds for repairs, reserves, or a shortage. It posts to trust cash immediately.</p><button class="btn btn-primary" data-go="#/portal/funds">Send money</button>`)}${section("Latest statements")}${statements}${card(`<h2>Rent collected</h2>${collected}`)}${card(`<h2>Resident payment requests</h2>${requests}`)}${card(`<h2>Work on your properties</h2>${work}`)}${card(`<h2>Keep this portal on your phone</h2><p>Add SunPilot to your Home Screen, then sign in as an owner.</p><button class="btn btn-ghost" data-action="install">Install app</button>`)}`);
  }
  setActions({
    funds: async (form) => {
      await api.post("/api/portal/owner/contributions", Object.fromEntries(new FormData(form)));
      toast("Funds posted to the property trust");
      await refresh();
      showResult();
    },
    decide: async (el) => {
      await api.post(`/api/approvals/${el.dataset.id}/decide`, { status: el.dataset.status });
      toast(el.dataset.status === "approved" ? "Approved" : "Denied");
      await refresh();
    },
    install: async () => {
      if (window.sunpilotInstall) {
        window.sunpilotInstall.prompt();
        return;
      }
      toast("On iPhone, use Share and then Add to Home Screen.");
    },
  });
}

async function vendorPortal(outlet, pageName, workOrderId) {
  const data = await api.get("/api/portal/vendor");
  const refresh = () => vendorPortal(outlet, pageName, workOrderId);
  if (workOrderId) {
    const order = data.workOrders.find((item) => String(item.id) === String(workOrderId));
    if (!order) {
      outlet.innerHTML = page("Work order", `<button class="btn btn-ghost" data-go="#/portal">All jobs</button>`, empty("That work order is not assigned to you."));
      setActions({});
      return;
    }
    outlet.innerHTML = page(order.title, `<button class="btn btn-ghost" data-go="#/portal">All jobs</button>`, `${card(`<p>${esc(order.property || "")} ${esc(order.unit || "")}</p><p class="muted">${esc(order.address || "")}</p><p class="badge-row">${badge(order.status)} ${badge(order.priority)}</p><p>${esc(order.description || "")}</p>${order.photo_url ? `<img class="photo" alt="Request photo" src="${esc(order.photo_url)}"/>` : ""}<p>Estimate ${money(order.estimate_cents)}</p>`)}<form class="card stack" data-action="update"><label>Status<select name="status">${["new", "assigned", "scheduled", "in_progress", "pending_approval", "completed"].map((status) => `<option value="${status}" ${order.status === status ? "selected" : ""}>${esc(labelize(status))}</option>`).join("")}</select></label><label>Scheduled<input name="scheduledAt" value="${esc(order.scheduled_at || "")}" placeholder="YYYY-MM-DD HH:MM"/></label><label>Estimate<input name="estimate" type="number" inputmode="decimal" step="0.01" value="${order.estimate_cents ? (order.estimate_cents / 100).toFixed(2) : ""}"/></label><label>Note to the office<textarea name="note"></textarea></label><button class="btn btn-primary" type="submit">Update work order</button></form>`);
    setActions({
      update: async (form) => {
        await api.patch(`/api/portal/vendor/work-orders/${order.id}`, Object.fromEntries(new FormData(form)));
        toast("Update sent");
        await refresh();
      },
    });
    return;
  }
  const properties = [];
  for (const order of data.workOrders) {
    if (order.property_id && !properties.some((property) => property.id === order.property_id)) properties.push({ id: order.property_id, name: order.property });
  }
  if (pageName === "invoices") {
    const form = properties.length
      ? `<form class="card stack" data-action="invoice"><label>Property<select name="propertyId">${properties.map((property) => `<option value="${property.id}">${esc(property.name)}</option>`).join("")}</select></label><label>Amount<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required/></label><label>Memo<input name="memo" required/></label><label>Due date<input name="dueDate" type="date" value="${todayInput()}"/></label><button class="btn btn-primary" type="submit">Submit invoice</button></form>`
      : empty("Invoices open after a work order is assigned on a property.");
    const bills = data.bills.length
      ? data.bills.map((bill) => card(`<div class="phone-line"><strong>${esc(bill.memo)}</strong>${badge(bill.status)}</div><p class="muted">${money(bill.amount_cents)} · due ${fmtDate(bill.due_date)}</p>`)).join("")
      : `<p class="muted">No invoices yet.</p>`;
    outlet.innerHTML = page("Invoices", "", `${form}${section("Submitted")}${bills}`);
  } else if (pageName === "profile") {
    const vendor = data.vendor;
    outlet.innerHTML = page("Insurance and license", "", `<form class="card stack" data-action="profile"><label>Phone<input name="phone" value="${esc(vendor.phone || "")}"/></label><label>Insurance carrier<input name="insuranceCarrier" value="${esc(vendor.insurance_carrier || "")}"/></label><label>Insurance expires<input type="date" name="insuranceExpires" value="${esc(vendor.insurance_expires || "")}"/></label><label>License number<input name="licenseNumber" value="${esc(vendor.license_number || "")}"/></label><label>License expires<input type="date" name="licenseExpires" value="${esc(vendor.license_expires || "")}"/></label><button class="btn btn-primary" type="submit">Save</button></form>`);
  } else {
    const jobs = data.workOrders.length
      ? data.workOrders.map((order) => card(`<div class="phone-line"><strong>${esc(order.title)}</strong>${badge(order.status)}</div><p>${esc(order.property || "")}${order.unit ? ` · ${esc(order.unit)}` : ""}</p><p class="muted">${order.scheduled_at ? `Scheduled ${fmtDate(order.scheduled_at)}` : "Not scheduled"}</p>`, `#/portal/work/${order.id}`)).join("")
      : empty("No work orders are assigned to you yet.");
    outlet.innerHTML = page(data.vendor.name, "", `${card(`<p class="muted">${esc(data.vendor.trade || "Vendor")}</p><p>${data.workOrders.length} assigned ${data.workOrders.length === 1 ? "job" : "jobs"}</p>`)}${section("Jobs")}${jobs}`);
  }
  setActions({
    invoice: async (form) => {
      await api.post("/api/portal/vendor/invoices", Object.fromEntries(new FormData(form)));
      toast("Invoice submitted");
      await refresh();
    },
    profile: async (form) => {
      await api.patch("/api/portal/vendor", Object.fromEntries(new FormData(form)));
      toast("Profile saved");
    },
  });
}
