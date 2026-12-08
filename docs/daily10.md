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
4. Build the test plates with makeBatch at bed 320 (H2S), grouped by color pair.
5. Write LISTINGS.md (title, price, 13 tags of 20 characters or less, lowercase personalization prompt).
6. Commit the templates, deploy, and write the files to `Desktop\DAILY 10\<tomorrow>\`.
7. Move the items to Done below and message Eric with a short summary.

## Rules
- Simple, flat and dummy-proof: 1 to 4 text fields, 1 or 2 sizes, a handful of color pairs.
- UNIQUENESS IS THE PRIORITY. At least 6 of every 10 must be original: a shape, mechanism or design nobody else on Etsy sells, not text on a rectangle.
- Every item, generic ones included, needs a stated edge over the competition. Write it in LISTINGS.md as an 'Edge:' line. Examples: inlaid 2-color face (no peeling paint), real plate styling, a niche nobody serves, a clever function (hook, clip, stand, magnet slot), sets, or faster shipping.
- Before building, search Etsy for the idea. If it's saturated and we have no clear edge, skip it or find the twist that makes ours different.
- Tag each idea in the backlog as [unique] or [twist].
- Evergreen first. Seasonal items only 6 or more weeks ahead of the date.
- Every new template gets a packList entry in src/templates.js (hardware we ship with it: key ring, cord, adhesive strips, magnets, screws, strap), or nothing if it needs nothing. Every listing description has an "Includes:" line saying exactly what comes in the package and what is not included.
- No trademarks: no team names, logos, characters or brand names.
- Parked, do not build: lithophanes, light boxes, QR signs, cookie cutters, camping gimmicks, anything with assembly.

## Backlog (top = next)
- [ ] Nurse / medical badge buddy variants (listing on badge_buddy): RT done 12-07, NICU done 12-08; next CNA, pharmacy tech, rad tech
- [ ] Dog leash / pet name wall sign (name + paw). Note: flat in-plane hooks can't hold a leash against the wall; needs a standoff design or skip
- [ ] Graduation cake topper ("Congrats" + year), listing on cake_topper
- [ ] Gender reveal / baby shower cake topper, listing on cake_topper
- [ ] Bachelorette "Last Rodeo"-style topper, listing on cake_topper
- [ ] Anniversary sign (names + years)
- [ ] Wedding hashtag sign + stand
- [ ] Wedding sign "Unplugged ceremony" / "Cards & gifts" (fixed text + names)
- [ ] Bridesmaid / groomsman name keychain set (listing on name_keychain)
- [ ] Hunting / fishing camp sign, plate style (garage_sign listing)
- [ ] Man cave / bar sign, plate style (garage_sign listing)
- [ ] Locker name tag / magnet (name + number)
- [ ] Hockey / baseball / soccer specific jersey listings (jersey)
- [ ] Senior night 2027 ornament / plaque
- [ ] Cheer / dance bag tag (luggage_tag listing)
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
- [ ] [unique] Bowling pin keychain / ornament with name + average (Toledo bowling leagues, league banquet gifts)
- [ ] [unique] Spark plug keychain with name (wrench spin-off, car guy crowd)
- [ ] [unique] Art teacher paint palette magnet, paint blobs in 2nd color (crayon/pencil spin-off)
- [ ] [twist] Wrench sign "Papa's Garage" Father's Day listing (wrench, queue Apr 2027)
- [ ] [twist] Locker magnet team packs for spring sports (locker, queue Feb 2027: softball, baseball, track)
- [ ] [twist] Whistle ornament for gym / PE teachers (whistle, teacher appreciation May 2027)

## Done
- 2026-12-08 listed from photos: reserved, baby stats, family plate (BSFL-FAMPLATE), wrench, locker, cat bin, NICU (BSFL-NICU), ball marker (set of 2), car club keychain (BSFL-CARCLUB). Etsy titles: max 3 all-caps words, 140 chars; option names max 20 chars.
- 2026-12-08 (for 12-09): whistle keychain/ornament [unique], golf ball marker coin, inlaid flush [unique], fish cat bin label [unique], teacher crayon magnet [unique], wrench keychain / garage sign [unique], sports locker magnet [unique], NICU badge buddy, coach mini clipboard team set (coach_clipboard mini), family EST plate sign (garage_sign, added Black / Gold), car club plate keychain (plate). Etsy stats: the license plate ornament is the only sale this month, so 2 plate spin-offs. Drafts: none; the Desktop DAILY 10 folder was not connected (access prompt left pending on the PC), so photos couldn't be read and the files weren't written to Desktop.
- 2026-12-07 (for 12-08): coach clipboard plaque [unique], open book library sign [unique], love lock sign/ornament [unique], pet food bin bone label [unique], golf ball bag tag [unique], teacher pencil magnet [unique], office door sign (desk_plate door size), Papa keychain with grandkids (name_keychain sub line), RRT badge buddy, house number plate sign. Drafts: none; the Desktop folder was not connected to this run, so last night's photos could not be read and the files were not written to Desktop.
- 2026-12-07: table numbers, place cards, reserved sign, Mr & Mrs topper, birthday topper, EST family sign, baby birth stats, garage sign, jersey ornament, luggage tag
