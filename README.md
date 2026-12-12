# SunPilot

Property management for Sunseeker Rentals.

Styles are written in SCSS under `styles/`. `npm start` compiles them to `public/styles.css`.

```powershell
npm install
npm start
```

To recompile while the server is already running: `npm run styles`. `npm run styles:watch` recompiles on each save.

Open http://localhost:3000

Sample password for every account: `sunseeker`

- Property manager: kolby@sunseekerrentals.com
- Resident: jordan@sunseekerrentals.com
- Owner: maria@sunseekerrentals.com
- Vendor: vendor@desertair.example

Residents, owners, and vendors open the same site on a phone. The layout is a phone app with bottom tabs, and it uses these logins and the same books as the property-manager site. Add it to a phone Home Screen from the browser. An App Store build can go out through TestFlight later from this same app.

- Jordan pays rent and submits work orders. If `STRIPE_SECRET_KEY` or `STRIPE_WEBHOOK_SECRET` is missing, Pay shows that setup state. A request does not change the balance until a verified Stripe webhook.
- Maria reviews statements and sends money. That still posts to the property trust immediately.
- Alex at Desert Air signs in to the vendor portal for assigned jobs, invoices, and license details.

The property-manager site stays the wide layout.
