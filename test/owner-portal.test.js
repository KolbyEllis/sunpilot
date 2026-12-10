const { test } = require("node:test");
const assert = require("node:assert/strict");
const db = require("../db");
const { app } = require("../server");

test("each owner portal shows only that owner's houses", async () => {
  const james = db.one("SELECT id FROM owners WHERE email = ?", "james.okonkwo@example.com");
  if (!db.one("SELECT id FROM users WHERE email = ?", "james.okonkwo@example.com")) {
    db.createUser({
      email: "james.okonkwo@example.com",
      password: "sunseeker",
      name: "James Okonkwo",
      role: "owner",
      ownerId: james.id,
    });
  }
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const maria = await login(base, "maria@sunseekerrentals.com", "owner");
    const jamesLogin = await login(base, "james.okonkwo@example.com", "owner");
    const jordan = await login(base, "jordan@sunseekerrentals.com", "tenant");
    const mariaPortal = await getJson(base, "/api/portal/owner", maria.cookie);
    const jamesPortal = await getJson(base, "/api/portal/owner", jamesLogin.cookie);
    const mariaNames = mariaPortal.body.properties.map((property) => property.name);
    const jamesNames = jamesPortal.body.properties.map((property) => property.name);
    assert.equal(mariaNames.includes("Palm Lane House"), true);
    assert.equal(mariaNames.includes("12th Street Fourplex"), false);
    assert.equal(jamesNames.includes("12th Street Fourplex"), true);
    assert.equal(jamesNames.includes("Palm Lane House"), false);
    assert.equal(mariaPortal.body.statements.some((row) => row.property === "12th Street Fourplex"), false);
    assert.equal(jamesPortal.body.statements.some((row) => row.property === "Palm Lane House"), false);

    const request = await fetch(`${base}/api/portal/tenant/payments`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: jordan.cookie },
      body: JSON.stringify({ amount: "1.00", method: "ACH", idempotencyKey: "owner-portal-rent" }),
    });
    assert.equal(request.status, 200);
    const mariaAfter = await getJson(base, "/api/portal/owner", maria.cookie);
    const jamesAfter = await getJson(base, "/api/portal/owner", jamesLogin.cookie);
    assert.equal(mariaAfter.body.rentRequests.some((row) => row.property === "Palm Lane House"), true);
    assert.equal(jamesAfter.body.rentRequests.some((row) => row.property === "Palm Lane House"), false);

    const tenantAsOwner = await getJson(base, "/api/portal/tenant", maria.cookie);
    const ownerAsTenant = await getJson(base, "/api/portal/owner", jordan.cookie);
    assert.equal(tenantAsOwner.status, 403);
    assert.equal(ownerAsTenant.status, 403);

    const palm = mariaPortal.body.properties.find((property) => property.name === "Palm Lane House");
    const wrongFunds = await fetch(`${base}/api/portal/owner/contributions`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: jamesLogin.cookie },
      body: JSON.stringify({ propertyId: palm.id, amount: "10.00", method: "ACH", memo: "Not my house" }),
    });
    assert.equal(wrongFunds.status, 403);
  } finally {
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
  return { cookie: response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ") };
}

async function getJson(base, path, cookie) {
  const response = await fetch(`${base}${path}`, { headers: { cookie } });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : {} };
}
