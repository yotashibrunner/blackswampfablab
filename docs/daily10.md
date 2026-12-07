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
- No trademarks: no team names, logos, characters or brand names.
- Parked, do not build: lithophanes, light boxes, QR signs, cookie cutters, camping gimmicks, anything with assembly.

## Backlog (top = next)
- [ ] Coach gift plaque (name, team, season) + stand
- [ ] Teacher pencil ornament / magnet (name)
- [ ] Nurse / medical badge reel topper variants (listing on badge_buddy)
- [ ] Dog leash / pet name wall sign (name + paw)
- [ ] Pet bowl name plaque (adhesive)
- [ ] Graduation cake topper ("Congrats" + year), listing on cake_topper
- [ ] Gender reveal / baby shower cake topper, listing on cake_topper
- [ ] Bachelorette "Last Rodeo"-style topper, listing on cake_topper
- [ ] Anniversary sign (names + years)
- [ ] Wedding hashtag sign + stand
- [ ] Wedding sign "Unplugged ceremony" / "Cards & gifts" (fixed text + names)
- [ ] Bridesmaid / groomsman name keychain set (listing on name_keychain)
- [ ] Hunting / fishing camp sign, plate style (garage_sign listing)
- [ ] Man cave / bar sign, plate style (garage_sign listing)
- [ ] Vanity plate keychain for car clubs (plate listing, keychain size)
- [ ] Locker name tag / magnet (name + number)
- [ ] Hockey / baseball / soccer specific jersey listings (jersey)
- [ ] Senior night 2027 ornament / plaque
- [ ] Cheer / dance bag tag (luggage_tag listing)
- [ ] Golf bag tag (name + club)
- [ ] Office door name sign (name + title, adhesive)
- [ ] Classroom welcome sign (teacher name + grade)
- [ ] Mailbox / house number plaque (numbers + street)
- [ ] Wi-Fi password sign — NO (QR parked); a plain-text Wi-Fi sign is fine
- [ ] Kitchen sign "Est." variant for grandparents ("Grandma's Kitchen")
- [ ] Grandparent keychain ("Papa", "Nana" + kids' names)
- [ ] Memorial ornament (name + years, no photo)
- [ ] Baby's first Christmas ornament — seasonal, queue for Oct 2027
- [ ] Easter basket name tag — queue for Feb 2027
- [ ] Valentine couples sign — queue for Jan 2027
- [ ] Mother's / Father's Day keychains — queue for Mar/Apr 2027
- [ ] Bookplate / "From the library of" plaque
- [ ] Gamer tag desk sign (neon style)
- [ ] Streamer / podcast desk sign
- [ ] Business name desk sign (logo-free, text only)
- [ ] Tool label tags for workshops (name tags set)
- [ ] Toolbox drawer labels (cable_labels-style set)
- [ ] Spice jar labels (set) — tie-in with Black Swamp Garlic
- [ ] Pantry / bin labels (set)
- [ ] Kids' growth-chart marker? (skip if assembly)

## Done
- 2026-12-07: table numbers, place cards, reserved sign, Mr & Mrs topper, birthday topper, EST family sign, baby birth stats, garage sign, jersey ornament, luggage tag
