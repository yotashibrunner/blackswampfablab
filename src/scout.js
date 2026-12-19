// Black Swamp Scout: featured mesh radio. Sold on Etsy for now, so it lives here rather than as a site product.
// Prices, colors and Etsy links are editable in Admin > Settings; photos are uploaded in Admin > Photos.
const { getSetting } = require('./db');

const ETSY_SHOP = 'https://www.etsy.com/shop/BlackSwampFabLab';
const ETSY_SEARCH = `${ETSY_SHOP}?search_query=black+swamp+scout`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = u => (/^https:\/\//i.test(String(u || '').trim()) ? String(u).trim() : ETSY_SEARCH);

const SWATCH = { black: '#1E2422', green: '#3D6B4A', orange: '#E8742A', white: '#F4F4F0', red: '#B3322A', blue: '#2F5D8A', gray: '#8A8F8A', grey: '#8A8F8A', tan: '#CDBA8E' };

function data() {
  const colors = String(getSetting('scout_colors') || 'Black, Green, Orange, White').split(',').map(s => s.trim()).filter(Boolean);
  const price = k => { const n = parseFloat(getSetting(k)); return Number.isFinite(n) && n > 0 ? n : null; };
  return {
    colors,
    tiers: [
      { key: 'built', name: 'Built and flashed', price: price('scout_price_built'), colors: true, url: safeUrl(getSetting('scout_etsy_built')),
        what: 'Assembled, flashed with Meshtastic and tested. Charge it, pair it, and it joins your mesh.' },
      { key: 'kit', name: 'Case kit', price: price('scout_price_kit'), colors: true, url: safeUrl(getSetting('scout_etsy_kit')),
        what: 'The sealed Scout case, printed in your color, for your own build.' },
      { key: 'stl', name: 'STL files', price: price('scout_price_stl'), colors: false, url: safeUrl(getSetting('scout_etsy_stl')),
        what: 'Print the case yourself. Instant download on Etsy.' },
    ],
  };
}

// photo(key, alt, opts) is views.photo: an uploaded site photo or a labeled placeholder.
function block(photo, { id = 'scout', moreLink = true, boxed = false } = {}) {
  const d = data();
  const fmt = n => (n == null ? '' : '$' + (Number.isInteger(n) ? n : n.toFixed(2)));
  const swatches = d.colors.map(c => `<li><i style="background:${SWATCH[c.toLowerCase()] || '#999'}"></i>${esc(c)}</li>`).join('');
  return `<section class="scout${boxed ? ' boxed' : ''}" id="${esc(id)}" aria-labelledby="${esc(id)}-h">
<style>
.scout{background:#16211B;color:#EEF2EC;padding:clamp(56px,8vw,112px) 0;font-family:'Archivo','Helvetica Neue',Arial,sans-serif}
.scout.boxed{border-radius:18px;margin:8px 0 32px;padding:clamp(28px,5vw,64px) 0}
.scout.boxed .sw{padding:0 clamp(18px,3.5vw,48px)}
.scout .sw{max-width:1240px;margin:0 auto;padding:0 clamp(20px,4vw,40px);display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.05fr);gap:clamp(28px,5vw,72px);align-items:start}
@media (max-width:900px){.scout .sw{grid-template-columns:minmax(0,1fr)}}
.scout *{box-sizing:border-box}
.scout-media{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;min-width:0}
.scout-media>*:first-child{grid-column:1/-1}
.scout-media img,.scout-media .ph{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:14px;display:block}
.scout-media .ph{background:#22302A;color:#9FB2A6;display:flex;align-items:flex-end;padding:14px 16px;box-sizing:border-box}
.scout-media .ph span{color:#9FB2A6;font-size:14px}
.scout .tag{display:inline-block;background:#E8742A;color:#16211B;font-weight:800;font-size:14px;padding:6px 12px;border-radius:999px;margin-bottom:18px}
.scout h2{margin:0;font-size:clamp(48px,7vw,96px);line-height:.9;font-weight:900;font-stretch:72%;text-transform:uppercase;letter-spacing:-.01em;color:#EEF2EC}
.scout .lead{margin:18px 0 0;max-width:46ch;font-size:clamp(17px,1.4vw,20px);line-height:1.5;color:#B9C7BE}
.scout .feat{list-style:none;padding:0;margin:22px 0 0;display:grid;gap:8px;font-weight:600}
.scout .feat li{padding-left:22px;position:relative}
.scout .feat li::before{content:"";position:absolute;left:0;top:.45em;width:10px;height:10px;border-radius:2px;background:#E8742A}
.scout .tiers{list-style:none;padding:0;margin:30px 0 0;border-top:2px solid #EEF2EC}
.scout .tier{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 20px;align-items:center;padding:18px 0;border-bottom:1px solid #33463B}
.scout .tier b{font-size:22px;font-weight:800;font-stretch:85%}
.scout .tier p{margin:4px 0 0;color:#B9C7BE;font-size:16px;line-height:1.45}
.scout .buy{display:flex;align-items:center;gap:14px;justify-self:end}
.scout .price{font-size:clamp(26px,2.6vw,34px);font-weight:900;font-stretch:75%;color:#EEF2EC;white-space:nowrap}
.scout .btn-etsy{display:inline-flex;align-items:center;min-height:44px;padding:0 18px;border-radius:999px;background:#E8742A;color:#16211B;font-weight:800;font-size:15px;text-decoration:none;white-space:nowrap}
.scout .btn-etsy:hover{background:#F08A45}
.scout .btn-etsy:focus-visible,.scout a:focus-visible{outline:2px solid #E8742A;outline-offset:3px}
.scout .colors{list-style:none;padding:0;margin:8px 0 0;display:flex;flex-wrap:wrap;gap:6px 14px;font-size:14px;color:#B9C7BE}
.scout .colors li{display:inline-flex;align-items:center;gap:6px}
.scout .colors i{width:14px;height:14px;border-radius:50%;box-shadow:inset 0 0 0 1px rgba(255,255,255,.35)}
.scout .more{display:inline-block;margin-top:24px;color:#E8742A;font-weight:700}
@media (max-width:520px){.scout .tier{grid-template-columns:minmax(0,1fr)}.scout .buy{justify-self:start}}
</style>
<div class="sw">
  <div class="scout-media">
    ${photo('scout', 'The Black Swamp Scout Meshtastic handheld', { sizes: '(max-width:900px) 100vw, 48vw' })}
    ${photo('scout_colors', 'Black Swamp Scout cases in black, green, orange and white', { sizes: '(max-width:900px) 50vw, 24vw' })}
    ${photo('scout_mount', 'The Scout held on by its magnet mount', { sizes: '(max-width:900px) 50vw, 24vw' })}
  </div>
  <div>
    <p class="tag">New: mesh radio</p>
    <h2 id="${esc(id)}-h">Black Swamp Scout</h2>
    <p class="lead">A sealed Meshtastic handheld for texting your group when there's no cell service. Pairs with the Meshtastic app on your phone and talks to every Meshtastic radio in range.</p>
    <ul class="feat"><li>Sealed, weather-resistant case</li><li>Magnet mount for a truck, toolbox or rack</li><li>Flat back, no belt clip in the way</li></ul>
    <ol class="tiers">${d.tiers.map(t => `<li class="tier"><div><b>${esc(t.name)}</b><p>${esc(t.what)}</p>${t.colors ? `<ul class="colors" aria-label="Case colors">${swatches}</ul>` : ''}</div>
      <div class="buy">${t.price != null ? `<span class="price">${fmt(t.price)}</span>` : ''}<a class="btn-etsy" href="${esc(t.url)}" target="_blank" rel="noopener">Buy on Etsy<span class="sr-only" style="position:absolute;left:-9999px"> (${esc(t.name)})</span></a></div></li>`).join('')}</ol>
    ${moreLink ? `<a class="more" href="/shop?c=mesh">All mesh radios</a>` : ''}
  </div>
</div>
</section>`;
}

module.exports = { block, data, ETSY_SEARCH };
