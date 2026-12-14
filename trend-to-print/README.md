# Trend-to-Print · Phase 1

Black Swamp Fab Lab's profit engine and print-farm brain. Phase 1 of the Trend-to-Print execution plan:

| Plan item | Where it lives |
|---|---|
| Postgres schema (skus, orders, print_jobs, printers, filament + every later-phase table) | `db/migrations/001_schema.sql` |
| `profit_per_print_hour` view (per SKU + per product) | `db/migrations/002_views.sql` |
| Etsy import: listings, 90 days of orders, payment-ledger fees | `src/etsy/` |
| True profit per SKU (Etsy transaction/processing/listing/offsite-ad fees, label cost, filament, electricity, packaging, hardware) | views + `src/profit/fees.js` |
| 4-tier print queue, color batching, overnight long prints, plate packing, filament reorder | `src/queue/` |
| Listing audit: rank by views and conversion, fix or kill the bottom third | `src/audit/listings.js` |
| 10 evergreen products + restock levels from sales velocity | `pickEvergreen`, `restockTargets` |
| Telegram brief + alerts through the existing BSFB bot | `src/notify/`, `src/reports/` |
| Dashboard PWA | `public/index.html` |

**Phase 1 done-when:** every SKU shows profit per print hour (Profit tab), and the queue tells each printer what to run next (Queue tab / `/next` / 7am brief).

## Setup (site mode, about 5 minutes)

blackswampfablab.com already has the Etsy connection and the Telegram bot, so Trend-to-Print borrows both. No new Etsy app and no second Etsy login. The site exposes `GET /ops/etsy-token` (requests signed with the Etsy shared secret both services already have), keeps refreshing the token itself, and never hands out the shared secret.

1. **Merge the PR** that adds this folder and the site endpoint. The site redeploys as usual.
2. **Reconnect Etsy once on the site** (Admin → Print jobs → "Reconnect to add listing access"). That adds `listings_r` so variants, views and inactive listings import. Until then, active listings still import.
3. **Railway → same project → New → GitHub Repo → blackswampfablab**, then Settings → **Root Directory `/trend-to-print`**. Add a **Postgres** service. Paste the variables from `.env.example` into the Raw Editor (they're reference variables; rename `blackswampfablab` if your site service has another name). Generate a domain.
4. Open the domain (log in with the site's admin password). The first import runs within 30 minutes, or click **Import**.
5. **Print data:** drop Bambu `.gcode.3mf` sliced files on the Profit tab (matched by file name; one file covers every color variant of a product), or bulk-load a CSV with `node src/cli.js sku:csv file.csv`.

The site still pings each new Etsy order and builds the personalized-template files; Trend-to-Print doesn't duplicate those pings. It adds profit per print hour, the farm queue, restock, filament, the audit and the 7 am / 8:30 pm briefs.

Standalone mode (own Etsy app/OAuth) still works: leave `SITE_URL` unset and see `.env.example`.

## Daily rhythm (matches the plan)

| When | What happens |
|---|---|
| Every 30 min | New Etsy orders pulled; paid orders become tier-1 jobs (or ship from shelf stock); Telegram ping |
| 2:00 | Full import: listings, view snapshots, 90-day orders, ledger fee reconciliation |
| 7:00 | Morning brief on Telegram: profit/print-hour, open orders, per-printer plan, filament, worst listings. Idle printers get their next job assigned |
| 20:30 | Evening load: what goes on each printer overnight |
| Any time | Filament alert when a color will run out before its queued jobs |

Telegram commands: `/queue /next /start <job> <printer> /done <job> [min] [g] /fail <job> /add <sku> <qty> [tier] /profit /filament /audit /import`.
The bot token can only have one poller, and the site already polls it, so leave `TELEGRAM_POLL` unset: alerts still send, and you use the dashboard buttons (or relay messages from the BSFB bot to `POST /telegram/command` with header `x-relay-secret: <DASHBOARD_PASSWORD>` and body `{"text":"/queue"}`). If nothing else polls it, set `TELEGRAM_POLL=true`.

## How the numbers work

**Profit per print hour** = (net revenue − filament − electricity − packaging − hardware) ÷ print hours, trailing 90 days.
- Net revenue per order line = item + shipping charged − discount − Etsy fees − label cost.
- Fees come from the Etsy **payment ledger** when Etsy references the receipt/transaction (`fee_source = 'ledger'`, includes offsite ads and labels bought on Etsy). Otherwise they're estimated from published US rates: 6.5% transaction on item + shipping, 3% + $0.25 processing on the order total incl. tax, $0.20 listing renewal per unit sold. All rates are editable in Settings.
- Label cost is assumed equal to shipping charged unless the ledger shows the real label.
- Filament = grams × waste factor (1.10) × $/g from your spools. Electricity = print hours × average farm watts × $/kWh (default $0.16).
- SKUs with fewer than 3 sales show **expected** profit per print hour at list price, so new listings are ranked too.

**Queue rules:** tier 1 paid orders (oldest first, and anything older than 48h ignores color batching) → tier 2 restock (top 20 sellers, 3–10 units from 30/90-day velocity) → tier 3 launches → tier 4 filler (evergreen, only when the farm would sit below 75%). The planner minimizes idle printer time: a print that ends overnight leaves the printer waiting for morning, so long prints land in the evening load and short ones run while you're there. Stockable parts on paid orders get topped up to a full plate; extras go to the shelf. Personalized/custom listings are detected as made-to-order and are never restocked. Jobs that would run a color dry are blocked and flagged.

**Listing audit:** score = 40% traffic (views/day), 35% conversion, 25% profit per print hour. Bottom third = FIX; KILL if no sales in 90 days on low traffic. Etsy only exposes lifetime views, so the system snapshots them daily; until 30 days of snapshots exist, the 90-day window is estimated from lifetime views ÷ listing age. Nothing is changed on Etsy: Phase 1 is read-only.

## Guardrails

- Etsy access is read-only in Phase 1 (least privilege). Phase 4 adds `listings_w` on purpose.
- Every automated and manual action goes to `action_log` (Log tab). `kill_switch` setting is reserved for outbound actions added in later phases.
- Dashboard behind HTTP basic auth (`DASHBOARD_PASSWORD`). Secrets only in env vars.

## CLI

```
node src/cli.js migrate | farm:load | import [--days 90] | profit | profit:csv | queue [--commit]
                restock | audit [--csv] | filament | evergreen:pick [10] | digest [--send]
                slicer <files…> [--sku CODE] | slicer:watch <folder> | sku:csv <file>
                set <key> <json> | settings | cmd "/queue" | demo | demo:clear
```

## Tests

`npm test` runs unit tests (fee math, scheduler rules, copy rules, A/B winner, grades, moves, learning). `ALLOW_WIPE=1 node --env-file=.env test/integration.mjs` runs the end-to-end check against a mock Etsy API and real Postgres (OAuth/PKCE, token refresh, `keystring:secret` header, pagination past 100, ledger reconciliation, retired-listing stubs, idempotent re-import, slicer parsing, CSV, job lifecycle, filament, learning). **It wipes business tables, so point it at a scratch database.**

## Phase 2: signal engine

**Done when:** a daily Telegram digest delivers 5–10 scored opportunities with pain-point quotes.

| Plan item | Where | Runs |
|---|---|---|
| Google Trends, Amazon Movers, MakerWorld, Thingiverse scouts | `trend-radar` repo (already built) | PC, daily (home IP: these block cloud servers) |
| Release calendar | `trend-radar` launch radar | PC, weekly scan |
| Reddit pain miner | `trend-radar/src/sources/reddit.js` | PC, daily |
| Search-gap finder (buyer favorites vs. how crowded and how weak Etsy's results are) | `src/signals/etsy.js` `searchGap` | hub, per opportunity |
| Pain miner over 1–3★ reviews | `reviewPains` (top Etsy results per keyword) | hub |
| Competitor watch: daily sales velocity, new listings, price moves, favorite surges | `watchCompetitors` | hub, 3:00 |
| Custom request logging + clustering (site request form, no personal data) | `src/signals/requests.js` + site `/ops/requests` | hub, 3:00 |
| Scorer → go / watch / kill | `src/opps/index.js`: local LLM on the PC, else Claude (`ANTHROPIC_API_KEY`), else rule-based | PC after the radar run; hub covers anything unscored |
| IP validator (licensed characters/teams/celebrities = auto-kill; brands only as "fits …") | `src/signals/text.js` `ipRisk` | runs after every model score |
| Cards with one-tap Go / Watch / Kill | `sendDigest`; signed links `/d/:id/:verdict` | after the PC radar reports in; fallback 9:00 |

**Morning flow:** the PC radar (7:17) collects signals and Reddit pains, then sends them to the hub (`POST /api/ingest/radar?enrich=1`). The hub checks each keyword on Etsy (gap + 1–3★ reviews), matches custom-request clusters and our own sales, and hands back scoring prompts. The PC scores them with its local model (any OpenAI-compatible server: Ollama, LM Studio, llama.cpp; it picks the largest general model it finds), posts the scores back, then calls `done`, which sends the cards. **Go** creates a design brief (Phase 3 input). **Kill** drops it. **Watch** keeps it in the pool.

**Auth without new secrets:** the PC proves itself with HMAC(Telegram bot token, 'ttp-ingest-v1'). Both sides already have the token. Card buttons are per-action signed links, so tapping one never needs the dashboard password.

**Dashboard → Opportunities:** ranked list, pain quotes, signals, Etsy top results, decisions; add competitor shops; request clusters; "Check it" scores any keyword on demand; "Run scouts now"; "Send cards".

Not covered: **eBay sold data** (eBay's sold-items API is closed to new apps; the radar still counts active eBay listings) and **Printables** (no public API; MakerWorld and Thingiverse cover maker velocity).

Tests: `node --test test/*.test.js` (IP validator, clustering, heuristic, cards) and `ALLOW_WIPE=1 node test/phase2.mjs` (real server + mock Etsy, site, Telegram and local LLM; `RADAR_DIR=../trend-radar` drives it with the radar's own hand-off code).

## Phase 3: product machine

**Done when:** an approved opportunity becomes a printed, photographed product within 48 hours.

| Plan item | Where |
|---|---|
| Brief writer turns each GO into a design spec | GO creates a brief (48h clock starts). The PC radar's brief writer (Claude) writes the spec, with the buyer complaints and target price from the opportunity; `trend-radar/src/briefs.js` |
| 3–5 parametric base designs that generate variants | `trend-radar/scad/bases/`: Gridfinity bin (house style: flush rim, scoop), 1" ball mount (screw or tape), cupholder insert, wall/pegboard holder, lid box. The designer starts from a base when the product fits. `node src/variant.js gridfinity_bin w=2 d=1 h_units=6` makes a variant with no AI |
| Scan library: the 20 most-requested vehicles, tools and devices | Pipeline tab → Scan library. Demand comes from custom requests, opportunities and briefs. Your gen-1 RAV4s are pinned. Track status and file paths |
| Photo station: fixed setup + shot list, under 10 minutes | Pipeline tab → Photo station guide. Each product gets its own 7-shot list (hero, front/side, in use on the thing it fits, scale, detail, variants, what's in the box) |

**Flow:** GO tap → brief (clock starts) → PC radar designs it (every 2h from 8am to 10pm, plus the 7:17 run) → STL, SCAD and preview uploaded → Telegram photo card with STL download → product + `PROTO-<id>` SKU + tier-3 job for 2 prototypes in the queue → job Done (or tap "Printed") → Telegram shot list → tick it off or tap "Photographed" → ready to list (Phase 4). A product within 12h of its 48h deadline gets one Telegram nudge per stage. If the designer rejects a GO (economics, not printable), the reason shows on the Pipeline tab with "Try again".

Tests: `node --test test/*.test.js` and `ALLOW_WIPE=1 node test/phase3.mjs` (`RADAR_DIR=../trend-radar` also runs the radar's own brief worker; `STL=...` uploads a real part).

## Phase 4: launch & traffic (Etsy)

| Plan item | Where |
|---|---|
| Listing writer: title, 13 tags, description, video scripts, captions | When a product is photographed, the PC radar's writer (`trend-radar/src/listings.js`, Claude, local `gpt-oss:20b` as fallback) gets the brief, buyer complaints, competitor titles, your best listings and candidate Etsy categories. The hub checks the copy (title ≤140 and not all caps, no "best"/"free shipping", 13 unique tags ≤20 chars, protected names, price, category) and sends it back for another pass if anything fails |
| Approve-to-publish | Copy that passes becomes an Etsy **draft** with your photos, your usual shipping profile, return policy and made-to-order processing. Telegram sends the hero photo with **Publish / Edit / Discard**. Nothing goes live until you tap Publish (Etsy charges $0.20 then). Edit on the Pipeline tab; changes go to the Etsy draft too |
| On publish | Listing imported and linked to the product, print time/grams/filament carried from the prototype SKU, prototype SKU retired, brief marked listed. Telegram sends the launch kit: video scripts, TikTok/Instagram/Pinterest captions |
| Photo A/B | Starts automatically: first photo rotates weekly for 4 weeks; winner by orders per view (2+ orders) else views per day, then stays first |
| Price tests | After 21 days with 150+ views and under 1% conversion, Telegram proposes a -10% price test. Applied only when you tap Approve |
| Thank-you insert cards | Pipeline tab → Insert cards: 10 business cards per letter sheet with a QR to the Etsy review page |

**One-time:** open the site admin and tap "Reconnect to let Trend-to-Print create listing drafts" (adds Etsy's `listings_w` permission).

Tests: `node --test test/*.test.js` and `ALLOW_WIPE=1 node test/phase4.mjs` (`RADAR_DIR=../trend-radar` runs the radar's writer against a mock local LLM).

## Phase 5a: analyst, exits, post-mortems

| What | How |
|---|---|
| Daily analyst report | 7:00 after the morning brief (or `/report` in Telegram, or Analyst tab → Send report): yesterday's orders and net, 7-day net vs the week before, listing grades, top earners, and **3 moves today** ranked by value (publish waiting drafts, hit the 48h clock, make variants of winners, decide GO ideas, fix fading listings, answer exit reviews) |
| Grades | Analyst tab. `launching` (< `judge_days`), `winner` (3+ sold in 30d at ≥ `min_pph`), `fading` (views halved week over week, ≤1 sale), `low $/hr`, `dead` (no sales in 60d after `exit_days`), `steady`. Products marked evergreen are never called dead |
| Exit manager | 5:00 daily, at most 2 new cards. **Retire** deactivates on Etsy (reactivate anytime; stops restocks), **Discount** −15% to a .99 price, **Redesign** opens a new 48h brief with the buyer complaints for the PC designer, **Keep** snoozes 60 days. Nothing happens without your tap |
| Post-mortems | 30 and 90 days after each launch: predicted (score, signals, price) vs actual (sold, net, views, conversion, $/print hr), plus a one-line lesson when an LLM is available. Sent to Telegram, shown on the Analyst tab |
| Learning | Post-mortems set per-signal weights (0.6–1.6) used by the rule-based scorer; the LLM scorer gets the track record in its prompt; the PC radar pulls the same results (`/api/ingest/outcomes`) into its own learner, no CSV typing |
| Kill switch | `/stop` in Telegram (or Settings) blocks every write to Etsy: drafts, publish, price changes, retire. Blocked attempts are logged. `/resume` turns it off. A red pill shows in the dashboard header while it's on |

Tests: `node --test test/*.test.js` and `ALLOW_WIPE=1 node test/phase5.mjs` (`RADAR_DIR=../trend-radar` also checks the radar's learner on the outcomes feed).

## Material + time estimates (no slicing, no moving files)

- **PC finds models where they are.** Every 2 hours the radar walks Documents, Downloads, Desktop (OneDrive too), Shining3D and its own prints folder (override with `MODEL_DIRS=C:\path1;D:\path2`), measures each new/changed `.stl` / `.3mf` / `.gcode.3mf` (volume, surface area, size) and sends only the numbers. Files never leave the PC. 300 files per run, unchanged files skipped.
- **SKUs filled automatically.** Files are matched to SKUs by name (same matcher as sliced uploads). Sliced `.gcode.3mf` files give Bambu's exact time and grams (and parts per plate); plain STLs get an estimate. Hand-typed or sliced numbers are never overwritten by an estimate.
- **Accuracy.** Grams: shell + 15% infill model, ~5% average error against a real slicer on 14 test parts (thin-walled bins ~20% high). Time: rough (±40%) until the PC has seen 3 sliced files, then scaled to your printers from Bambu's own predictions (shown as "calibrated").
- **Designs from briefs** get their prototype SKU measured from the generated STL instead of the designer's guess.
- **Profit tab:** drop any STL/3MF for an instant estimate with filament cost; "Models on your PC" lists what was found, the numbers, and the matched SKU.

Tests: `node --test test/*.test.js`, `ALLOW_WIPE=1 RADAR_DIR=../trend-radar node test/estimates.mjs`.

## Phase 5b: STL downloads

- **Offer.** 5:00 daily (or Analyst tab → Find one now): one product that sold 3+ printed (`digital_min_sales`) and whose file is known, from its brief or from a file the PC found, gets a Telegram card with the file path and a price (~30% of printed, $3.99–$12.99). Approve only your own designs.
- **Approve** → the STL goes on the site as a download (existing product matched by title, else a new download-only product with the Etsy photos) and an Etsy **digital draft** is made (same category, photos copied, the file attached, copy with your real print settings and a personal-use license). If the file is on the PC, the PC uploads just that file on its next run (≤2h, max 20 MB).
- **Publish** → live on Etsy (second tap, $0.20). Download SKUs are marked digital: their sales never create print jobs or restocks.
- Kill switch blocks the whole thing (site and Etsy). Settings: `digital_offers`, `digital_min_sales`, `digital_price_pct`.

Tests: `ALLOW_WIPE=1 RADAR_DIR=../trend-radar node test/digital.mjs` (boots the real site on a temp data dir).

## Phase 5b: buyer email list

- **Signup** on the site at `/club`: email + interests (RAV4, Toyota, Gridfinity, MOLLE, mesh, STL). Double opt-in, honeypot + rate limit, one-click unsubscribe (link + `List-Unsubscribe` header). Linked from the site footer, every order email, and a second QR on the thank-you cards ("New parts first").
- **Launch emails.** When a listing goes live (Phase 4 publish or an STL publish) and the list has people on it, a short email is drafted (photo, one line, price, link) for the matching interest group (or everyone) and Telegram asks **Send to N / Skip**. Nothing is emailed without the tap; the kill switch blocks it.
- Every email carries the return address from site settings and the unsubscribe link. The site refuses to send without them or without `RESEND_API_KEY`.

Tests: `ALLOW_WIPE=1 node test/club.mjs` (real site + mock Resend).
