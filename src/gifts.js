// Personalized gifts sold on Etsy: [photo key, listing id, title, detail]. Photos live in public/img/gift-<key>-800/1600.webp.
const ETSY_SHOP = 'https://www.etsy.com/shop/BlackSwampFabLab';
const FROM = '$12.99'; // lowest gift price on Etsy; update here if it changes
const GIFTS = [
  ['plate', '4627061139', 'License plate ornament', 'Any plate text, ornament or keychain'],
  ['xmas_ornament', '4628732063', 'Christmas name ornament', 'Bauble, tree, star or stocking'],
  ['litho', '4630235555', 'Photo lithophane light', 'Your photo glows in a USB light box'],
  ['light_box', '4630233679', 'LED name light', 'Glowing name, icon and font choice'],
  ['badge_buddy', '4628643194', 'Badge buddy', 'For nurses, teachers and staff'],
  ['pet_tag', '4629230923', 'Pet ID tag', 'Name and phone, bone, round or heart'],
  ['couples_keychain', '4629239621', 'Couples keychains', 'Split heart, a name on each half'],
  ['neon_keychain', '4629466840', '80s neon keychain', 'Any name or gamer tag, 3 colors'],
  ['gi_ornament', '4628720663', 'Martial arts gi ornament', 'Name plus their belt color'],
  ['bag_charm', '4628640866', 'Sports bag charm', 'Name and jersey number'],
  ['name_keychain', '4629232789', 'Name keychain', 'Any name, script or serif'],
  ['desk_plate', '4629233991', 'Desk name plate', 'Name and title, with stand'],
  ['cake_topper', '4629238409', 'Custom cake topper', "New Year's, birthdays, weddings"],
  ['favor_heart', '4629240763', 'Heart keychain', 'Both names and your date'],
  ['door_sign', '4629419950', 'Kids door sign', 'Name plus an icon, 8" or 11"'],
  ['plant_markers', '4629411519', 'Plant markers', 'Herbs, veggies, flowers, sets of 5 or 10'],
  ['bookmark', '4629310927', 'Bookmark', 'Name, a short line and an icon'],
  ['gamer_hook', '4629481098', 'Gamer headset hook', 'Under-desk headset or controller hook'],
  ['phone_stand', '4630162520', 'Phone stand', 'Name on the front, slots together'],
  ['cable_labels', '4630164308', 'Cable labels', 'Snap-on cord tags, your words'],
  ['wine_charms', '4630155895', 'Wine charms', 'A name on every glass'],
  ['teacher_apple', '4630167352', 'Teacher apple', 'Ornament, magnet or keychain'],
  ['qr_sign', '4630231199', 'QR code sign', 'Reviews, Wi-Fi, Venmo, menus'],
];
const pic = (name, alt, sizes) =>
  `<img src="/static/img/${name}-800.webp" srcset="/static/img/${name}-800.webp 800w, /static/img/${name}-1600.webp 1600w" sizes="${sizes}" alt="${alt}" loading="lazy" decoding="async">`;
const card = ([k, id, t, d]) => `<a class="gcard" href="https://www.etsy.com/listing/${id}" target="_blank" rel="noopener">${pic('gift-' + k, t, '(max-width:800px) 50vw, 22vw')}<b>${t}</b><span>${d}</span><em>Personalize on Etsy</em></a>`;

// Full gift page inside the store layout.
function page(layout) {
  return layout('Personalized gifts', `
<style>
.gpage-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:end;gap:16px;margin:8px 0 24px}
.gpage-head p{color:var(--muted);max-width:56ch}
.ggrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(220px,45%),1fr));gap:18px}
.gcard{display:grid;gap:4px;text-decoration:none;color:var(--ink)}
.gcard img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:10px;transition:transform .2s}
.gcard:hover img{transform:translateY(-3px)}
.gcard b{font-size:17px;margin-top:6px}.gcard span{color:var(--muted);font-size:14px}
.gcard em{font-style:normal;font-weight:700;color:#C85E1C;font-size:14px}
</style>
<div class="page-head gpage-head"><div><h1>Personalized gifts</h1><p>Two-color prints with the name built into the piece, from ${FROM}. Pick a design, type the name on Etsy, and it ships from Toledo in 1 to 3 business days.</p></div>
<a class="btn" href="${ETSY_SHOP}" target="_blank" rel="noopener">See all designs on Etsy</a></div>
<div class="ggrid">${GIFTS.map(card).join('')}</div>`);
}

module.exports = { ETSY_SHOP, FROM, GIFTS, card, page };
