# Daily 10 — personalized print products

The goal is 10 new Etsy listings a day (sized for 2 printers; go to 20/day once Eric says printer #3 is running): simple, one-piece, 2-color products the buyer personalizes, built by the generator (src/templates.js). No assembly and no photo-based items.

## Nightly run
1. Check last night's folder (`Desktop\DAILY 10\<date>\photos\`). For each SKU that has photos, fill in an Etsy draft: copy the closest existing listing, then set the title, description, tags, price, personalization, SKU and photos. Leave it as a **draft**; Eric bulk-publishes.
2. Refill the backlog with your own ideas. Keep at least 30 items in it, and come up with new ones every night:
   - Research what's selling now: web search for Etsy bestsellers and trending personalized gifts, and look at upcoming holidays and events 6–10 weeks out (graduations, sports seasons, weddings, teacher appreciation, Mother's/Father's Day, back to school).
   - Check our own Etsy stats (listing views, favorites and sales in the shop manager). Anything with sales or high favorites gets 2–3 spin-off niche listings, e.g. a new sport, profession or occasion on the same template.
   - Look at what Eric's crowd buys: car guys, trades, outdoors, Toledo/Ohio local pride, sports teams' colors (no team names or logos; trademarks are off limits).
   - Every idea must pass the rules below. Add each with a one-line why (trend, holiday, spin-off of a seller).
   Then pick the 10 best from the backlog: highest demand first, not just top-of-list. Reuse an existing template with a niche listing where that works, otherwise add a template.
3. Render previews and check them. Fix any text that overflows, any bad separators or slivers.
4. Build ONE test plate for the whole batch on the H2S: `makeBatch(entries, 320, 4, true, { colorSlots: true })`. It must come back as `plates: 1`. Pick colorways so the whole batch uses 4 filaments or fewer (one AMS, e.g. White, Black, Red, Gold). The test print can use a different colorway than the listing default. If the 10 don't fit on one plate, use the small size of the biggest items, and only then drop an item. Name it `PLATE_<date>_all.zip` and list the AMS slot -> color map in LISTINGS.md.
5. Write LISTINGS.md (title, price, 13 tags of 20 characters or less, lowercase personalization prompt).
6. Commit the templates, deploy, and write the files to `Desktop\DAILY 10\<tomorrow>\`.
7. Move the items to Done below and message Eric with a short summary.

## Rules
- Simple, flat and dummy-proof: 1 to 4 text fields, 1 or 2 sizes, a handful of color pairs.
- One plate per night on the H2S (Eric, 12-09: multiple plates take too much time). Test pieces use the smallest sensible size.
- Filament: there is NO yellow, only gold (#c9a23f). Never pick a Yellow colorway for a test plate, and new templates use Gold instead of Yellow. The Yellow options on older listings are made-to-order only.
- UNIQUENESS IS THE PRIORITY. At least 6 of every 10 must be original: a shape, mechanism or design nobody else on Etsy sells, not text on a rectangle.
- Every item, generic ones included, needs a stated edge over the competition. Write it in LISTINGS.md as an 'Edge:' line. Examples: inlaid 2-color face (no peeling paint), real plate styling, a niche nobody serves, a clever function (hook, clip, stand, magnet slot), sets, or faster shipping.
- Before building, search Etsy for the idea. If it's saturated and we have no clear edge, skip it or find the twist that makes ours different.
- Tag each idea in the backlog as [unique] or [twist].
- Evergreen first. Seasonal items only 6 or more weeks ahead of the date.
- Every new template gets a packList entry in src/templates.js (hardware we ship with it: key ring, cord, adhesive strips, magnets, screws, strap), or nothing if it needs nothing. Every listing description has an "Includes:" line saying exactly what comes in the package and what is not included.
- No trademarks: no team names, logos, characters or brand names.
- Parked, do not build: lithophanes, light boxes, QR signs, cookie cutters, camping gimmicks, anything with assembly.

## Backlog (top = next)
- [ ] Nurse / medical badge buddy variants (listing on badge_buddy): RT done 12-07, NICU done 12-08, pharm tech done 12-09, CNA done 12-10, rad tech done 12-11; next surgical tech, sonographer
- [ ] Dog leash / pet name wall sign (name + paw). Note: flat in-plane hooks can't hold a leash against the wall; needs a standoff design or skip
- [ ] Gender reveal / baby shower cake topper, listing on cake_topper
- [ ] Bachelorette "Last Rodeo"-style topper, listing on cake_topper
- [ ] Anniversary sign (names + years)
- [ ] Wedding hashtag sign + stand
- [ ] Wedding sign "Unplugged ceremony" / "Cards & gifts" (fixed text + names)
- [ ] Fishing camp / lake house sign, plate style (garage_sign listing; deer camp done 12-11)
- [ ] Man cave / bar sign, plate style (garage_sign listing)
- [ ] Locker name tag / magnet (name + number)
- [ ] Hockey / baseball / soccer specific jersey listings (jersey)
- [ ] Senior night 2027 ornament / plaque
- [ ] Classroom welcome sign (teacher name + grade)
- [ ] Wi-Fi password sign — NO (QR parked); a plain-text Wi-Fi sign is fine
- [ ] Kitchen sign "Est." variant for grandparents ("Grandma's Kitchen")
- [ ] Memorial ornament (name + years, no photo)
- [ ] Baby's first Christmas ornament — seasonal, queue for Oct 2027
- [ ] Easter basket name tag — queue for Feb 2027
- [ ] Mother's / Father's Day keychains — queue for Mar/Apr 2027
- [ ] Gamer tag desk sign (neon style)
- [ ] Streamer / podcast desk sign
- [ ] Business name desk sign (logo-free, text only)
- [ ] Tool label tags for workshops (name tags set)
- [ ] Toolbox drawer labels (cable_labels-style set)
- [ ] Spice jar labels (set) — tie-in with Black Swamp Garlic
- [ ] Pantry / bin labels (set)
- [ ] Kids' growth-chart marker? (skip if assembly)
- [ ] [twist] Love lock ornaments as wedding favors in bulk (love_lock orn size, wedding season 2027)
- [ ] [twist] Classroom library open-book sign: "Mrs. Carter's Library" (book_sign, teacher appreciation May 2027)
- [ ] [twist] Wrench sign "Papa's Garage" Father's Day listing (wrench, queue Apr 2027)
- [ ] [twist] Locker magnet team packs for spring sports (locker, queue Feb 2027: softball, baseball, track)
- [ ] [twist] Whistle ornament for gym / PE teachers (whistle, teacher appreciation May 2027)
- [ ] [twist] Bubble level desk sign "Dad's Workshop" Father's Day listing (level template desk size exists since 12-10; queue Apr 2027)
- [ ] [twist] Hard hat apprenticeship graduation magnets, bulk for union locals (hard_hat, apprentice grads May-Jun 2027)
- [ ] [twist] Bowling pin team sets for league banquets, qty pricing (bowling_pin, banquet season Apr-May 2027)
- [ ] [twist] Hockey stick team packs for end-of-season banquets, qty pricing (hockey_stick, list by early Mar 2027)
- [ ] [twist] Crankbait lure "Gone Fishing" Father's Day listing (lure, queue Apr 2027)
- [ ] [twist] Tooth ornament / magnet for pediatric dental offices, bulk give-aways (tooth_badge spin-off, new size)
- [ ] [twist] Gridfinity label packs by theme: electronics, sewing, fishing tackle (grid_labels listings, if GRIDLBL gets views)
- [ ] [twist] Piston "Car club / cruise night" dash plaque, bulk for car shows (piston, car show season May 2027)
- [ ] [unique] Lineman utility pole keychain (pole + crossarm + insulators, name on the pole; Lineman Appreciation Day Apr 18, list by early Mar 2027)
- [ ] [unique] Tire keychain with name on the sidewall, raised white letters (car guys; shift knob / piston spin-off)
- [ ] [unique] Drumstick pair keychain with name (drummers, band directors; no one sells a printed 2-color pair)
- [ ] [twist] Fire hydrant bulk packs for fire academy graduations, qty pricing (hydrant, if BSFL-HYDRANT gets views)
- [ ] [twist] Shotgun shell groomsman / hunting party sets, qty pricing (shotgun_shell; wedding season 2027)
- [ ] [twist] Grill spatula "Pitmaster" magnets for BBQ competition teams + Father's Day listing (spatula, queue Apr 2027)
- [ ] [twist] Cornhole league trophy packs, qty pricing (cornhole; league season Apr-Sep 2027)

## Done
- 2026-12-11 (for 12-12): ratchet keychain with 10MM head (BSFL-RATCHET) [unique], shift knob gear-pattern keychain (BSFL-SHIFT, 4/5/6-speed option) [unique], shotgun shell keychain, key ring through the primer (BSFL-SHELL) [unique], fire hydrant keychain (BSFL-HYDRANT) [unique], cornhole board keychain, board hole = key ring hole (BSFL-CORNHOLE) [unique], grill spatula magnet / keychain (BSFL-GRILL) [unique], lacrosse stick keychain / bag tag (BSFL-LAX) [unique], rad tech badge buddy (BSFL-RADTECH), cheer bag tag (BSFL-CHEER, luggage_tag), deer camp plate sign (BSFL-HUNTCAMP, garage_sign). Plate: 1 plate, 11 pieces (incl. stand), ~129 g, AMS 1 Black / 2 Gold / 3 White / 4 Red. Drafts: none (no photos in DAILY 10\2026-12-11\photos yet). Etsy stats not checked this run. Pickleball skipped (parked 12-06). Files in DAILY 10\2026-12-12.
- 2026-12-11: DAILY 10 PAUSED (scheduled task disabled): H2S broken, waiting on parts. X1C only until it's back. Made X1C_PLATE_2026-12-12_all.zip (1 plate, 120 g; spatula test at keychain size to fit). Re-enable the nightly task when the H2S is fixed and switch step 4 back to 320.
- 2026-12-10 listed from photos (9): piston, first car spark plug (BSFL-FIRSTCAR), groomsman (BSFL-GROOM), CNA (BSFL-CNA), tooth badge (BSFL-TOOTH), lure, hockey stick, bubble level (keychain / desk sign $22.99), rolling pin (magnet / wall sign $26.99). 73 active. Etsy: personalization instructions allow max 1 capital letter (use 'e.g. name / line'); add variation options by clicking the field + the Add button (Return and JS adds don't stick), add before deleting.
- 2026-12-10: Gridfinity bin labels pulled (hidden, not listed): label shelves differ between bin designs. Don't suggest standalone Gridfinity labels again.
- 2026-12-10 (for 12-11): piston keychain [unique], bubble level keychain / desk sign [unique], tooth badge buddy (BSFL-TOOTH) [unique], crankbait lure keychain [unique], rolling pin kitchen magnet / sign [unique], hockey stick keychain [unique], Gridfinity bin labels set (BSFL-GRIDLBL, inlaid) [twist], groomsman name keychain (BSFL-GROOM), CNA badge buddy (BSFL-CNA), First Car 2027 spark plug ornament (BSFL-FIRSTCAR). Plate: 1 plate, 10 pieces, ~71 g, AMS 1 Black / 2 Gold / 3 White / 4 Red. Drafts: none (no new photo folders). Eric granted the Desktop DAILY 10 folder later that night; files written to DAILY 10\2026-12-11. Future runs write there directly.
- 2026-12-09 listed from photos (14): paint palette, hard hat, tape measure, spark plug, bowling pin, bobber, pharm tech (BSFL-PHARM), grad topper (BSFL-GRAD), birthday topper (BSFL-TOPPER-BDAY), bridesmaid (BSFL-BRIDAL), Valentine love lock keychain (BSFL-VLOCK), EST sign, table numbers, place cards. Table numbers and place cards with qty > 1: buyer messages the list; check before printing (system prints the same text qty times). Etsy tags max 20 chars.
- 2026-12-09 (for 12-10): bowling pin keychain [unique], spark plug keychain [unique], art teacher paint palette magnet [unique], tape measure keychain / toolbox magnet [unique], hard hat magnet [unique], fishing bobber keychain [unique], pharmacy tech badge buddy (BSFL-PHARM), graduation 2027 cake topper (BSFL-GRAD), bridesmaid name keychain (BSFL-BRIDAL), Valentine love lock keychain (BSFL-VLOCK, new love_lock key size). Plates: 6 sets, ~118 g. Etsy stats (30 days): 70 visits, 2 orders (license plate ornament $15.29, name ornament $12.99); Gridfinity 3x2 bin most viewed (35); cable labels 1 favorite. Drafts: none; the Desktop DAILY 10 folder is still not connected to this task (access prompt left pending on the PC), so photos couldn't be read and the files weren't written to Desktop.
- 2026-12-08 listed from photos: reserved, baby stats, family plate (BSFL-FAMPLATE), wrench, locker, cat bin, NICU (BSFL-NICU), ball marker (set of 2), car club keychain (BSFL-CARCLUB). Etsy titles: max 3 all-caps words, 140 chars; option names max 20 chars.
- 2026-12-08 (for 12-09): whistle keychain/ornament [unique], golf ball marker coin, inlaid flush [unique], fish cat bin label [unique], teacher crayon magnet [unique], wrench keychain / garage sign [unique], sports locker magnet [unique], NICU badge buddy, coach mini clipboard team set (coach_clipboard mini), family EST plate sign (garage_sign, added Black / Gold), car club plate keychain (plate). Etsy stats: the license plate ornament is the only sale this month, so 2 plate spin-offs. Drafts: none; the Desktop DAILY 10 folder was not connected (access prompt left pending on the PC), so photos couldn't be read and the files weren't written to Desktop.
- 2026-12-07 (for 12-08): coach clipboard plaque [unique], open book library sign [unique], love lock sign/ornament [unique], pet food bin bone label [unique], golf ball bag tag [unique], teacher pencil magnet [unique], office door sign (desk_plate door size), Papa keychain with grandkids (name_keychain sub line), RRT badge buddy, house number plate sign. Drafts: none; the Desktop folder was not connected to this run, so last night's photos could not be read and the files were not written to Desktop.
- 2026-12-07: table numbers, place cards, reserved sign, Mr & Mrs topper, birthday topper, EST family sign, baby birth stats, garage sign, jersey ornament, luggage tag

## 2026-12-12 plate (X1C) — listed 2026-12-11
Live: lacrosse (BSFL-LAX), cornhole (BSFL-CORNHOLE), ratchet (BSFL-RATCHET), hydrant (BSFL-HYDRANT), shotgun shell (BSFL-SHELL) — all $16.99 ornament / $14.99 keychain;
grill spatula (BSFL-GRILL) $17.99 magnet / $14.99 keychain; cheer bag tag (BSFL-CHEER) $15.99; deer camp sign (BSFL-HUNTCAMP) $21.99 desk / $29.99 9x4.5 / $37.99 12x6.
Not listed yet: rad tech badge + shift knob (bad prints, reprinting on X1C hall kit plate 3), coach clipboard (needs photo).
2026-12-13: CLEAN SLATE. Dropped unprinted items: rad tech badge reprint, shift knob reprint, coach clipboard (BSFL-COACH) - not listing them. Queue = banquet kit (white/gold) + open orders only. Next: higher-quality products.
