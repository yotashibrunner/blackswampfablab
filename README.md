# Black Swamp Fab Lab — website & store

Storefront for 3D printed parts, STL downloads, Gridfinity organizers, and custom print jobs.
Node + Express + SQLite, Stripe Checkout, Resend email. No build step.

## What it does

**Shop**
- Each product can be sold as a **printed part**, an **STL download**, or both (customer toggles on the product page).
- **Fixed price** or **per-sq-ft** pricing (organizers: customer enters drawer W × D, price = $/sq ft with a minimum).
- Color options, stock count (blank = made to order), lead time, featured flag, categories (editable in Settings).
- Cart in localStorage; server re-prices everything at checkout so prices can't be tampered with.
- Flat-rate shipping + free-shipping threshold; digital-only orders skip shipping and address.

**STL delivery**
- Files stored privately in `DATA_DIR/files` (never publicly served).
- On payment: tokenized download links, shown on the order page and emailed. Default 5 downloads / 30 days.
- Admin can reset + extend a link from the order page.

**Custom jobs / requests** (`/request`)
- Types: custom print, part reproduction, custom Gridfinity layout, 3D scanning, design/CAD.
- Customer uploads photos/STL/STEP/3MF/PDF/zip (10 files, 100 MB each), vehicle, dimensions, material, color, qty, deadline, budget, ship/pickup.
- You quote in admin (price + shipping + lead time + message) → customer gets an email → "Approve & pay" goes to Stripe → becomes a normal order in the queue.
- Honeypot + rate limit on the form.

**Admin** (`/admin`)
- Dashboard: to-ship count, open requests, 30-day revenue.
- Orders: filter by status, mark printing/shipped/complete, tracking # (emails customer on ship), private notes.
- Requests: view uploads inline, send/revise quotes, status, notes.
- Products: create/edit, multi-photo upload, STL upload.
- Settings: store name, tagline, announcement bar, about, categories, shipping, download limits, setup checklist.

## Deploy on Railway

1. Push this folder to a GitHub repo, create a Railway service from it.
2. **Add a Volume** mounted at `/data` and set `DATA_DIR=/data` — database, photos, STLs and uploads all live there. Without a volume, everything is wiped on redeploy.
3. Set variables (see `.env.example`): `BASE_URL=https://blackswampfablab.com`, `ADMIN_PASSWORD`, `SESSION_SECRET` (`openssl rand -hex 32`), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and optionally `RESEND_API_KEY`, `EMAIL_FROM`, `ADMIN_EMAIL`.
4. Stripe Dashboard → Webhooks → add endpoint `https://blackswampfablab.com/webhook/stripe`, events `checkout.session.completed` and `checkout.session.async_payment_succeeded`. Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.
5. Railway → Settings → Networking → custom domain `blackswampfablab.com` (+ `www`), add the CNAME/ALIAS records at your registrar.
6. Resend: verify the `blackswampfablab.com` domain so `orders@blackswampfablab.com` can send.
7. Go to `/admin`, check the setup list on Settings, add products.

Test with `sk_test_` keys and card `4242 4242 4242 4242` first. The success page also confirms payment directly with Stripe, so orders still go through if the webhook is late.

## Local

```bash
cp .env.example .env   # fill in
npm install
npm run dev            # http://localhost:3000, admin at /admin
```
For webhooks locally: `stripe listen --forward-to localhost:3000/webhook/stripe`.

## Notes
- Sales tax isn't calculated. To turn on Stripe Tax, add `automatic_tax: { enabled: true }` in `src/commerce.js` → `stripeCheckout` after enabling it in Stripe.
- Backups: copy `/data` (or just `store.db` + `files/`) off the volume periodically.
- Files: `src/server.js` (storefront, checkout, downloads, requests), `src/admin.js`, `src/commerce.js` (pricing, Stripe, fulfillment), `src/views.js` (HTML), `src/email.js`, `public/` (CSS/JS).

## Gridfinity bins and custom drawers (/gridfinity)

- Single bins: sizes, prices and rim colors in Admin > Settings.
- Custom drawers use the same math as the Gridfinity Baseplate Builder (`public/baseplate-core.js`, shared by the page and the server): fit clearance comes off the drawer size, the largest 42 mm grid is fitted, leftover space becomes a solid border split evenly on both sides, and the plate is split on grid lines into tiles no bigger than the max tile size. Defaults: 250 mm tiles, 1 mm fit, open frame. Change them in Settings.
- Each drawer order line stores its spec. On the order page in Admin, "Download baseplate STLs (.zip)" builds the tile STLs (`baseplate_<size>_R#-C#_<cx>x<cy>.stl`, R1-C1 = front-left), README.txt and work_order.txt.

## Shipping labels (Shippo)
Set `SHIPPO_API_KEY` in Railway (`shippo_test_...` makes free fake labels; `shippo_live_...` buys real postage). Check the return address and default box in Admin > Settings.
On a paid order: Shipping label > Get rates > pick one > Buy label. Tracking is saved, the order is marked shipped, the customer gets the tracking email, and the 4x6 PDF label opens to print. One label per order; void labels in the Shippo dashboard.
