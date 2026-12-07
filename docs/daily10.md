# Daily 10 — personalized print products

The goal is 10 new Etsy listings a day: simple, one-piece, 2-color products the buyer personalizes, built by the generator (src/templates.js). No assembly and no photo-based items.

## Nightly run
1. Check last night's folder (`Desktop\DAILY 10\<date>\photos\`). For each SKU that has photos, fill in an Etsy draft: copy the closest existing listing, then set the title, description, tags, price, personalization, SKU and photos. Leave it as a **draft**; Eric bulk-publishes.
2. Pick the next 10 from the backlog below. Reuse an existing template with a niche listing where that works, otherwise add a template.
3. Render previews and check them. Fix any text that overflows, any bad separators or slivers.
4. Build the test plates with makeBatch at bed 320 (H2S), grouped by color pair.
5. Write LISTINGS.md (title, price, 13 tags of 20 characters or less, lowercase personalization prompt).
6. Commit the templates, deploy, and write the files to `Desktop\DAILY 10\<tomorrow>\`.
7. Move the items to Done below and message Eric with a short summary.

## Rules
- Simple, flat and dummy-proof: 1 to 4 text fields, 1 or 2 sizes, a handful of color pairs.
- Evergreen first. Seasonal items only 6 or more weeks ahead of the date.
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
