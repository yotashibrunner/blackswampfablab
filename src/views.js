const { getSetting, getCategories } = require('./db');

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = c => '$' + (Number(c || 0) / 100).toFixed(2);
const nl2br = s => esc(s).replace(/\n/g, '<br>');

const REQUEST_TYPES = {
  custom_print: '3D printing (file or idea)',
  scan: '3D scanning',
  design: 'Reverse engineering / CAD',
  part_request: 'Part reproduction',
  organizer: 'Gridfinity layout',
};
const REQUEST_STATUS = {
  new: 'Received', reviewing: 'Reviewing', quoted: 'Quote ready', accepted: 'Accepted', paid: 'Paid, in queue',
  in_progress: 'In progress', done: 'Complete', declined: 'Declined',
};
const ORDER_STATUS = { pending: 'Awaiting payment', paid: 'Paid', printing: 'Printing', shipped: 'Shipped', complete: 'Complete', cancelled: 'Cancelled' };

// ---------- brand bits ----------
// Simple geometric mark: spare tire ring with a forward slash.
const mark = (size = 28) => `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true">
  <circle cx="16" cy="16" r="13" fill="none" stroke="currentColor" stroke-width="3.2"/>
  <circle cx="16" cy="16" r="5.5" fill="none" stroke="currentColor" stroke-width="2.2" opacity=".55"/>
  <path d="M21 4.5 L11 27.5" stroke="var(--amber)" stroke-width="3.2" stroke-linecap="round"/></svg>`;

const ICONS = {
  print: '<path d="M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6z"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M12 18v-6M9 15l3 3 3-3"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
  wrench: '<path d="M14.7 6.3a4 4 0 0 0 5 5L22 14l-8 8-2.3-2.3a4 4 0 0 0-5-5L2 10l8-8z" transform="scale(.9) translate(1 1)"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  grid: '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/>',
  car: '<path d="M5 17h14M3 13l2-6h14l2 6v5h-3M3 13v5h3M3 13h18"/><circle cx="7.5" cy="17.5" r="1.8"/><circle cx="16.5" cy="17.5" r="1.8"/>',
  box: '<path d="M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8"/>',
};
const icon = (n, s = 22) => `<svg class="ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n] || ''}</svg>`;

const img = (name, alt, { sizes = '100vw', cls = '', eager = false, widths = [900, 1600] } = {}) =>
  `<img class="${cls}" src="/static/img/${name}-${widths[widths.length - 1]}.webp" srcset="${widths.map(w => `/static/img/${name}-${w}.webp ${w}w`).join(', ')}" sizes="${sizes}" alt="${esc(alt)}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">`;

const navLabel = l => l.replace(/\s*\(.*\)\s*/, '').trim();
const years = l => (l.match(/\((.*)\)/) || [])[1] || '';
const partNo = p => `BS-${String(p.id).padStart(4, '0')}`;

function layout(title, body, { admin = false, bare = false, desc = '', image = '', url = '', jsonld = null } = {}) {
  const name = getSetting('store_name');
  const ann = getSetting('announcement');
  const cats = getCategories();
  const contact = getSetting('contact_email');
  const base = (process.env.BASE_URL || '').replace(/\/$/, '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title ? `${title} | ${name}` : `${name}: ${getSetting('tagline')}`)}</title>
<meta name="description" content="${esc(desc || getSetting('intro'))}">${url ? `<link rel="canonical" href="${esc(url)}"><meta property="og:url" content="${esc(url)}">` : ''}
<meta name="google-site-verification" content="hpLJDhOUlrcbwiLzObMP2ofXn50IpXzbI9oG2h7oQ_k">
<meta name="theme-color" content="#2E4A3B">
<meta property="og:title" content="${esc(title || name)}"><meta property="og:description" content="${esc(desc || getSetting('intro'))}"><meta property="og:site_name" content="${esc(name)}"><meta property="og:type" content="${jsonld ? 'product' : 'website'}">
<meta property="og:image" content="${esc(image ? (image.startsWith('http') ? image : base + image) : base + '/static/brand/og.png')}"><meta name="twitter:card" content="summary_large_image">
${jsonld ? `<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, '\\u003c')}</script>` : ''}
<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,400..900&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/static/style.css">
${admin ? '' : '<script src="/static/cart.js"></script>'}
</head><body class="${admin ? 'admin' : ''}">
<a class="skip" href="#main">Skip to content</a>
${ann && !admin ? `<div class="announce">${esc(ann)}</div>` : ''}
<header class="top"><div class="wrap nav">
  <a class="logo" href="${admin ? '/admin' : '/'}" aria-label="${esc(name)}, home"><img src="/static/brand/bsfl-logo-horizontal-${admin ? 'nosub' : 'reverse'}.svg" alt="${esc(name)}" width="176" height="41">${admin ? '<span class="admin-tag">Admin</span>' : ''}</a>
  <nav aria-label="Main">${admin ? `
    <a href="/admin/today"><b>Today</b></a><a href="/admin/books">Books</a><a href="/admin/orders">Orders</a><a href="/admin/requests">Requests</a><a href="/admin/products">Products</a><a href="/admin/jobs">Print queue</a><a href="/admin/make">Make files</a><a href="/admin/photos">Photos</a><a href="/admin/settings">Settings</a><a href="/" target="_blank">View site</a>
  ` : `
    <a class="hide-sm" href="/shop?c=mesh">Mesh radios</a><a class="hide-sm" href="/request?type=part_request">Custom parts</a><a class="hide-sm" href="/gridfinity">Gridfinity</a><a href="/shop"><b>Shop</b></a>
    <a href="/cart" class="cart-link">Cart <span id="cart-count">0</span></a>
    <a class="btn small-btn" href="/request">Get a quote</a>`}
  </nav>
</div></header>
<main id="main"${bare ? '' : ' class="wrap page"'}>${body}</main>
${admin ? '' : `<footer class="foot"><div class="wrap foot-grid">
  <div class="foot-brand"><img src="/static/brand/bsfl-logo-horizontal-reverse.svg" alt="${esc(name)}" width="260" height="61">
    <p>3D scanning, reverse engineering and printing in Toledo, Ohio.</p>
    ${contact ? `<p><a href="mailto:${esc(contact)}">${esc(contact)}</a></p>` : ''}</div>
  <div><h2>Services</h2><a href="/request?type=scan">3D scanning</a><a href="/request?type=custom_print">3D printing</a><a href="/request?type=design">Reverse engineering</a><a href="/request?type=part_request">Part reproduction</a></div>
  <div><h2>Gridfinity</h2><a href="/gridfinity#bins">Bins</a><a href="/gridfinity#drawer">Custom drawer</a></div>
  <div><h2>New parts</h2><a href="/club">Get first dibs (email)</a></div>
</div><div class="wrap legal"><span>© ${new Date().getFullYear()} ${esc(name)}</span><span>Brand and model names describe fitment only. Replacement parts are aftermarket and not made by the original manufacturer.</span></div></footer>`}
</body></html>`;
}

function productCard(p) {
  const cat = getCategories().find(c => c.key === p.category);
  let price;
  if (p.physical_enabled && p.pricing_mode === 'sqft') price = `${money(p.sqft_price)} per sq ft`;
  else if (p.physical_enabled) price = money(p.physical_price);
  else price = money(p.digital_price);
  const extra = p.physical_enabled && p.pricing_mode !== 'sqft' && p.digital_enabled ? `File ${money(p.digital_price)}` : (!p.physical_enabled ? 'Printable file' : '');
  return `<a class="card" href="/p/${esc(p.slug)}">
    <div class="thumb">${p.images[0] ? `<img src="${esc(p.images[0])}" alt="" loading="lazy">` : '<div class="noimg">Photo coming</div>'}</div>
    <h3>${esc(p.title)}</h3>
    <p class="card-sub">${esc(p.fitment || (cat ? navLabel(cat.label) : ''))}</p>
    <p class="card-price">${price}${extra ? `<span>${extra}</span>` : ''}</p>
  </a>`;
}

const photos = require('./photos');

// A site photo, or a quiet placeholder naming the shot until it's uploaded in Admin > Photos.
function photo(key, alt, { cls = '', sizes = '100vw', eager = false } = {}) {
  const base = photos.get(key);
  const slot = photos.byKey[key] || { label: key };
  if (base) return `<img class="${cls}" src="${base}-2400.webp" srcset="${base}-1200.webp 1200w, ${base}-2400.webp 2400w" sizes="${sizes}" alt="${esc(alt)}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">`;
  return `<div class="ph ${cls}" role="img" aria-label="${esc(alt)}"><span>Photo to add: ${esc(slot.label)}</span></div>`;
}

const SERVICES = [
  ['scan', 'hero', '3D scanning', 'We scan parts, brackets, castings and assemblies with a structured-light scanner and deliver a cleaned mesh, or keep going and build a CAD model from it.'],
  ['design', 'calipers', 'Reverse engineering and CAD', 'Worn, broken or undocumented parts get measured or scanned and rebuilt as editable CAD, ready to print or send to a machine shop.'],
  ['custom_print', 'printer', '3D printing', 'Send an STL, STEP or 3MF file and we print it: prototypes, one-offs and short runs in PETG, ASA, TPU, nylon or PLA.'],
  ['part_request', 'before_after', 'Replacement parts', 'When a plastic part on a machine, appliance, vehicle or tool isn\'t made anymore, we reproduce it from the original, photos or measurements.'],
];

function home(products) {
  const intro = getSetting('intro');
  return layout('', `
  <section class="wrap hero">
    <div class="hero-head">
      <h1>${esc(getSetting('tagline'))}</h1>
      <div class="hero-side">
        <p>${nl2br(intro)}</p>
        <p><a class="btn" href="/request">Get a quote</a><a class="text-link" href="#work">See recent work</a></p>
      </div>
    </div>
    <div class="process">
      <figure>${photo('scan_mesh', 'A part captured as a 3D scan', { sizes: '(max-width:800px) 100vw, 33vw', eager: true })}
        <figcaption><b>Scan</b>The original part's exact shape is captured.</figcaption></figure>
      <figure>${photo('scan_cad', 'The same part rebuilt as a CAD model', { sizes: '(max-width:800px) 100vw, 33vw', eager: true })}
        <figcaption><b>Model</b>Worn and broken areas are rebuilt in CAD.</figcaption></figure>
      <figure>${photo('scan_part', 'The finished printed part', { sizes: '(max-width:800px) 100vw, 33vw', eager: true })}
        <figcaption><b>Print</b>Printed in a material that suits the job, then checked for fit.</figcaption></figure>
    </div>
  </section>

  <section class="wrap split" id="services">
    <div class="split-head">
      <h2>Services</h2>
      <p>Most jobs start with a few photos and a measurement or two. Tell us what the part does and we'll quote it, usually within two business days.</p>
      <p><a class="btn" href="/request">Get a quote</a></p>
    </div>
    <div class="svc-list">
      ${SERVICES.map(([type, shot, t, d]) => `<a class="svc" href="/request?type=${type}">
        <div class="svc-text"><h3>${t}</h3><p>${d}</p></div>
        <div class="svc-img">${photo(shot, '', { sizes: '200px' })}</div></a>`).join('')}
      <dl class="facts">
        <div><dt>Materials</dt><dd>PLA, PETG, ASA, TPU, nylon, carbon-fiber nylon</dd></div>
        <div><dt>Files we take</dt><dd>STL, STEP, 3MF, OBJ, F3D, or photos and measurements</dd></div>
        <div><dt>Quantities</dt><dd>A single part or a short run</dd></div>
        <div><dt>Delivery</dt><dd>Shipped anywhere in the US, or pickup in Toledo</dd></div>
      </dl>
    </div>
  </section>

  <section class="wrap" id="work">
    <h2 class="sec-title">Recent work</h2>
    <div class="work">
      <figure class="w-a">${photo('before_after', 'A broken original part next to its printed replacement', { sizes: '(max-width:800px) 100vw, 60vw' })}<figcaption>A discontinued part, reproduced from the broken original.</figcaption></figure>
      <figure class="w-b">${photo('installed', 'A printed part installed and in use', { sizes: '(max-width:800px) 100vw, 40vw' })}<figcaption>Installed and back in service.</figcaption></figure>
      <figure class="w-c">${photo('gridfinity', 'A tool drawer organized with Gridfinity bins', { sizes: '(max-width:800px) 100vw, 40vw' })}<figcaption>A tool drawer laid out with Gridfinity bins cut to fit.</figcaption></figure>
      <figure class="w-d">${photo('detail', 'Close-up of a printed part', { sizes: '(max-width:800px) 50vw, 30vw' })}<figcaption>Layer detail on a finished part.</figcaption></figure>
      <figure class="w-e">${photo('flatlay', 'A spread of finished printed parts', { sizes: '(max-width:800px) 100vw, 30vw' })}<figcaption>A week of finished orders.</figcaption></figure>
    </div>
  </section>

  ${products.length ? `<section class="wrap" id="shop">
    <div class="sec-row"><h2 class="sec-title">From the shop</h2><a class="text-link" href="/shop">All products</a></div>
    <p class="sec-lead">Printed parts, Gridfinity organizers and printable files, made to order.</p>
    <div class="grid">${products.slice(0, 4).map(productCard).join('')}</div>
  </section>` : ''}

  <section class="wrap about" id="about">
    <div class="about-img">${photo('shop', 'The Black Swamp Fab Lab workshop', { sizes: '(max-width:800px) 100vw, 50vw' })}</div>
    <div class="about-text">
      <h2>About the shop</h2>
      <p>${nl2br(getSetting('about'))}</p>
      <dl class="contact">
        <div><dt>Where</dt><dd>${esc(getSetting('local_pickup') || 'Toledo, Ohio')}. Drop-off and pickup by appointment.</dd></div>
        <div><dt>Quotes</dt><dd>Free, usually back within two business days.</dd></div>
        ${getSetting('contact_email') ? `<div><dt>Email</dt><dd><a href="mailto:${esc(getSetting('contact_email'))}">${esc(getSetting('contact_email'))}</a></dd></div>` : ''}
      </dl>
      <p><a class="btn" href="/request">Get a quote</a></p>
    </div>
  </section>`, { bare: true });
}


function shop(products, { c, type, q }) {
  const cats = getCategories();
  const cur = cats.find(x => x.key === c);
  const tab = (href, label, on) => `<a class="${on ? 'on' : ''}" href="${href}">${esc(label)}</a>`;
  return layout(cur ? cur.label : 'Shop', `
  <div class="page-head"><h1>${esc(cur ? cur.label : type === 'stl' ? 'STL downloads' : 'Parts catalog')}</h1></div>
  ${!c && !type && !q ? `<div class="gf-promo"><a href="/shop?c=mesh"><b>Mesh radios</b><span>Black Swamp Scout Meshtastic handheld: built, case kit or STL</span></a><a href="/request?type=part_request"><b>Custom parts</b><span>Broken, discontinued or one-off. Free quote</span></a><a href="/gridfinity#bins"><b>Gridfinity bins</b><span>Any size, four rim colors, sold individually</span></a><a href="/gridfinity#drawer"><b>Custom drawer</b><span>Enter your drawer size, see the grid and price</span></a></div>` : ''}
  <div class="filters"><div class="chips">${tab('/shop', 'All', !c && !type)}${cats.map(x => tab(`/shop?c=${x.key}`, navLabel(x.label), c === x.key)).join('')}</div>
  <form action="/shop" class="search"><input name="q" value="${esc(q || '')}" placeholder="Search by part, year or OEM #"></form></div>
  ${c === 'mesh' && !products.length ? '' : `<p class="count muted small">${products.length} item${products.length === 1 ? '' : 's'}</p>`}
  ${c === 'mesh' ? require('./scout').block(photo, { id: 'scout', moreLink: false, boxed: true }) : ''}
  ${products.length ? `<div class="grid">${products.map(productCard).join('')}</div>` : c === 'mesh' ? `<div class="empty"><p>Solar relays and more mesh gear are on the way. Get one email when they launch.</p><a class="btn" href="/club?i=mesh&amp;src=mesh">Tell me when</a></div>` : `<div class="empty"><p>Nothing here yet.</p><a class="btn" href="/request?type=part_request">Request it</a></div>`}`);
}

function productSeo(p) {
  const base = (process.env.BASE_URL || '').replace(/\/$/, '');
  const store = getSetting('store_name') || 'Black Swamp Fab Lab';
  const url = `${base}/p/${p.slug}`, abs = i => (i && !i.startsWith('http') ? base + i : i);
  const plain = String(p.description || '').replace(/[#*_>`\[\]]/g, '').replace(/\s+/g, ' ').trim();
  const desc = (p.fitment ? `Fits ${p.fitment}. ` : '') + plain;
  const price = p.physical_enabled ? p.physical_price : p.digital_price;
  const jsonld = { '@context': 'https://schema.org', '@type': 'Product', name: p.title, sku: partNo(p), mpn: partNo(p), url,
    image: p.images.map(abs), description: desc.slice(0, 4900), brand: { '@type': 'Brand', name: store },
    offers: { '@type': 'Offer', url, priceCurrency: 'USD', price: ((price || 0) / 100).toFixed(2), itemCondition: 'https://schema.org/NewCondition',
      availability: p.stock != null && p.stock <= 0 ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock',
      seller: { '@type': 'Organization', name: store } } };
  return { desc: desc.slice(0, 300), image: p.images[0] || '', url, jsonld };
}

function product(p) {
  const cats = getCategories();
  const cat = cats.find(c => c.key === p.category);
  const both = p.physical_enabled && p.digital_enabled;
  const outOfStock = p.stock != null && p.stock <= 0;
  return layout(p.title, `
  <p class="crumbs"><a href="/shop">Catalog</a>${cat ? ` / <a href="/shop?c=${esc(cat.key)}">${esc(navLabel(cat.label))}</a>` : ''}</p>
  <div class="pdp">
    <div class="gallery">${p.images.length ? `<img id="main-img" src="${esc(p.images[0])}" alt="${esc(p.title)}">
      ${p.images.length > 1 ? `<div class="thumbs">${p.images.map(i => `<img src="${esc(i)}" alt="" onclick="document.getElementById('main-img').src=this.src">`).join('')}</div>` : ''}` : '<div class="noimg big">Photo coming</div>'}</div>
    <div class="buy" id="buybox" data-id="${p.id}" data-mode="${esc(p.pricing_mode)}" data-phys="${p.physical_price}" data-sqft="${p.sqft_price}" data-min="${p.min_price}" data-dig="${p.digital_price}">
      <h1>${esc(p.title)}</h1>
      <div class="specs">
        <div><span>Part no.</span><b>${partNo(p)}</b></div>
        ${p.oem_part ? `<div><span>OEM ref</span><b>${esc(p.oem_part)}</b></div>` : ''}
        ${p.fitment ? `<div class="wide"><span>Fits</span><b>${esc(p.fitment)}</b></div>` : ''}
      </div>
      <div class="price big" id="price"></div>
      ${both ? `<div class="variant">
        <label><input type="radio" name="variant" value="physical" checked ${outOfStock ? 'disabled' : ''}> Printed part</label>
        <label><input type="radio" name="variant" value="digital" ${outOfStock ? 'checked' : ''}> STL file</label></div>`
      : `<input type="hidden" name="variant" value="${p.physical_enabled ? 'physical' : 'digital'}">`}
      <div class="phys-opts" ${!p.physical_enabled ? 'hidden' : ''}>
        ${p.pricing_mode === 'sqft' ? `<div class="dims"><label>Drawer width (in)<input type="number" id="w" min="1" max="72" step="0.25" placeholder="16"></label>
          <label>Drawer depth (in)<input type="number" id="d" min="1" max="72" step="0.25" placeholder="20"></label></div>
          <p class="small muted">Measure the inside of the drawer. ${money(p.sqft_price)}/sq ft${p.min_price ? `, ${money(p.min_price)} minimum` : ''}.</p>` : ''}
        <div class="row-opts">
        ${p.colors.length ? `<label>Color<select id="color">${p.colors.map(c => `<option>${esc(c)}</option>`).join('')}</select></label>` : ''}
        ${p.pricing_mode !== 'sqft' ? `<label class="qty-l">Qty<input type="number" id="qty" value="1" min="1" max="${p.stock != null ? Math.max(p.stock, 1) : 50}"></label>` : ''}
        </div>
        <label>Notes <span class="muted">(optional)</span><input id="notes" maxlength="200" placeholder="Special instructions"></label>
        <p class="small muted">${outOfStock ? '<b>Out of stock.</b> The file is still available.' : p.stock != null ? `${p.stock} in stock` : 'Printed to order'}${p.lead_time ? ` · ships in ${esc(p.lead_time)}` : ''}</p>
      </div>
      <div class="dig-opts" ${p.physical_enabled ? 'hidden' : ''}><p class="small muted">Instant download after checkout${p.stl_name ? ` · <code>${esc(p.stl_name)}</code>` : ''}. Personal use only.</p></div>
      <button class="btn full" id="add">Add to cart</button>
      <p id="added" class="ok" hidden>Added. <a href="/cart">Go to cart</a></p>
      <div class="desc">${nl2br(p.description)}</div>
      ${p.fitment ? `<p class="small muted">Not sure it fits? <a href="/request?type=part_request&title=${encodeURIComponent('Fitment question: ' + p.title)}">Ask before you buy</a>.</p>` : ''}
    </div>
  </div>
  <script>window.PRODUCT=${JSON.stringify({ id: p.id, physical: !!p.physical_enabled, digital: !!p.digital_enabled, out: outOfStock }).replace(/</g, '\\u003c')}</script>
  <script src="/static/product.js"></script>`, productSeo(p));
}

function cart() {
  return layout('Cart', `<div class="page-head"><h1>Cart</h1></div>
  <div id="cart-root"><p class="muted">Loading…</p></div>
  <script src="/static/cart-page.js"></script>`);
}

function orderPage(o, downloads, flash) {
  const lines = JSON.parse(o.items);
  const addr = o.shipping_address ? JSON.parse(o.shipping_address) : null;
  return layout(`Order ${o.number}`, `
  ${flash ? `<div class="notice">${flash}</div>` : ''}
  <h1 class="page">Order ${esc(o.number)}</h1>
  <p class="status s-${esc(o.status)}">${esc(ORDER_STATUS[o.status] || o.status)}</p>
  ${o.tracking ? `<p>Tracking (${esc(o.carrier || 'carrier')}): <b>${esc(o.tracking)}</b></p>` : ''}
  ${downloads.length ? `<div class="downloads"><h2>Your files</h2>${downloads.map(d => `<a class="btn" href="/download/${d.token}">⬇ ${esc(d.file_name)}</a> <span class="small muted">${d.max_count - d.count} downloads left · expires ${new Date(d.expires_at).toLocaleDateString()}</span><br>`).join('')}</div>` : ''}
  <table class="tbl">${lines.map(l => `<tr><td>${esc(l.title)}${l.variant === 'digital' ? ' <span class="pill">STL</span>' : ''}<br><span class="small muted">${esc(l.desc || '')}</span></td><td>× ${l.qty}</td><td class="r">${money(l.unit * l.qty)}</td></tr>`).join('')}
  <tr><td colspan="2">Shipping</td><td class="r">${money(o.shipping)}</td></tr><tr class="tot"><td colspan="2">Total</td><td class="r">${money(o.total)}</td></tr></table>
  ${addr?.address ? `<p class="small">Shipping to: ${esc(addr.name)}, ${esc(addr.address.line1)} ${esc(addr.address.line2 || '')}, ${esc(addr.address.city)}, ${esc(addr.address.state)} ${esc(addr.address.postal_code)}</p>` : ''}
  <p class="small muted">Bookmark this page. It's your order receipt${o.email ? ` (also emailed to ${esc(o.email)})` : ''}.</p>`);
}

function requestForm(prefill = {}, error = '') {
  const t = prefill.type || 'custom_print';
  return layout('Custom jobs & requests', `
  <h1 class="page">Get a quote</h1>
  <p class="lede">Scanning, printing, reverse engineering or part reproduction. Describe the job and attach anything that helps. Photos, sketches, STL/STEP files and measurements all help. You'll get a fixed quote by email, and nothing is charged until you approve it.</p>
  ${error ? `<div class="notice err">${esc(error)}</div>` : ''}
  <form class="form" method="post" action="/request" enctype="multipart/form-data">
    <label>What kind of job?<select name="type" id="rtype">${Object.entries(REQUEST_TYPES).map(([k, v]) => `<option value="${k}" ${k === t ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
    <label>Short title<input name="title" required maxlength="120" value="${esc(prefill.title)}" placeholder="e.g. Scan a throttle body bracket"></label>
    <label>Details<textarea name="details" required rows="6" maxlength="5000" placeholder="What it is, what it's for, size, how it's used, what broke, part # if you have one…">${esc(prefill.details)}</textarea></label>
    <div class="row3">
      <label>Vehicle / machine (if it's for one)<input name="vehicle" maxlength="120" value="${esc(prefill.vehicle)}" placeholder="Year, make, model"></label>
      <label>Dimensions<input name="dimensions" maxlength="200" value="${esc(prefill.dimensions)}" placeholder="L × W × H, or rough size"></label>
      <label>Quantity<input name="quantity" type="number" min="1" max="10000" value="${esc(prefill.quantity || 1)}"></label>
    </div>
    <div class="row3">
      <label>Material<select name="material">${['No preference', 'PLA', 'PETG', 'ABS/ASA (heat/UV)', 'TPU (flexible)', 'Nylon / CF', 'Not sure, recommend one'].map(m => `<option ${prefill.material === m ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
      <label>Color<input name="color" maxlength="60" value="${esc(prefill.color)}" placeholder="Black, match original…"></label>
      <label>Need it by<input name="deadline" type="date" value="${esc(prefill.deadline)}"></label>
    </div>
    <div class="row3">
      <label>Budget (optional)<input name="budget" maxlength="60" value="${esc(prefill.budget)}" placeholder="$"></label>
      <label>Delivery<select name="delivery"><option value="ship">Ship it</option><option value="pickup" ${prefill.delivery === 'pickup' ? 'selected' : ''}>Local pickup (${esc(getSetting('local_pickup'))})</option></select></label>
      <span></span>
    </div>
    <label>Files: photos, STL, STEP, 3MF, PDF or zip (up to 10, 100 MB each)<input type="file" name="files" multiple accept="image/*,.stl,.step,.stp,.3mf,.obj,.f3d,.pdf,.zip"></label>
    <div class="row3">
      <label>Name<input name="name" required maxlength="100" value="${esc(prefill.name)}"></label>
      <label>Email<input name="email" type="email" required maxlength="200" value="${esc(prefill.email)}"></label>
      <label>Phone (optional)<input name="phone" maxlength="40" value="${esc(prefill.phone)}"></label>
    </div>
    <input type="text" name="website" class="hp" tabindex="-1" autocomplete="off">
    <button class="btn">Send request</button>
  </form>`);
}

// Phone-first "broken part" page for walk-in flyers and cards (QR -> /fix)
function fixForm(prefill = {}, error = '', done = null) {
  const desc = 'Broken, cracked or discontinued plastic part? Send a photo. We 3D scan it and print a new one, often stronger than the original. Toledo / Perrysburg, Ohio.';
  if (done) return layout('Got it: Black Swamp Fab Lab', `
  <h1 class="page">Got it, thanks${done.name ? ', ' + esc(done.name.split(' ')[0]) : ''}.</h1>
  <p class="lede">We'll look at your photos and get back to you${done.phone ? ' by text' : ' by email'} within 1 business day, usually the same day. Request number <b>${esc(done.number)}</b>.</p>
  <p>Next step is usually dropping the part off (or mailing it) so we can scan it. You approve a fixed price before anything is made.</p>
  <p><a class="btn" href="/fix">Send another part</a></p>`, { desc });
  return layout('Broken part? Send a photo: Black Swamp Fab Lab', `
  <h1 class="page">Broken part? Send us a photo.</h1>
  <p class="lede">Cracked, worn out or no longer made: we 3D scan the part and print a new one, often in a tougher material than the original. Clips, knobs, brackets, covers, gears, guards, jigs.</p>
  <ol class="steps small"><li>Snap a photo of the part (and where it goes).</li><li>We reply with a ballpark price, usually same day.</li><li>Drop it off or mail it. You approve a fixed price before anything is made.</li></ol>
  ${error ? `<div class="notice err">${esc(error)}</div>` : ''}
  <form class="form" method="post" action="/fix" enctype="multipart/form-data">
    <label>Photos of the part<input type="file" name="photos" multiple accept="image/*" required></label>
    <label>What is it?<input name="part" maxlength="120" value="${esc(prefill.part)}" placeholder="e.g. dryer door latch, mixer guard, dash clip"></label>
    <label>Anything else? (optional)<textarea name="details" rows="3" maxlength="2000" placeholder="Machine or vehicle, how many you need, what broke…">${esc(prefill.details)}</textarea></label>
    <label>Your name<input name="name" required maxlength="100" value="${esc(prefill.name)}"></label>
    <label>Business (optional)<input name="business" maxlength="120" value="${esc(prefill.business)}"></label>
    <div class="row3">
      <label>Phone (we can text)<input name="phone" type="tel" maxlength="40" value="${esc(prefill.phone)}"></label>
      <label>or email<input name="email" type="email" maxlength="200" value="${esc(prefill.email)}"></label>
      <span></span>
    </div>
    <input type="text" name="website" class="hp" tabindex="-1" autocomplete="off">
    <button class="btn">Send photos</button>
  </form>`, { desc, url: '/fix' });
}

function requestStatus(r, flash) {
  const files = JSON.parse(r.files || '[]');
  const total = (r.quote_price || 0) + (r.quote_shipping || 0);
  return layout(`Request ${r.number}`, `
  ${flash ? `<div class="notice">${flash}</div>` : ''}
  <h1 class="page">${esc(r.title || 'Request')} <small class="muted">${esc(r.number)}</small></h1>
  <p class="status s-${esc(r.status)}">${esc(REQUEST_STATUS[r.status] || r.status)}</p>
  ${['quoted', 'accepted'].includes(r.status) ? `<div class="quote">
     <h2>Your quote: ${money(total)}</h2>
     ${r.quote_shipping ? `<p class="small">${money(r.quote_price)} + ${money(r.quote_shipping)} shipping</p>` : ''}
     ${r.quote_lead ? `<p>Lead time: <b>${esc(r.quote_lead)}</b></p>` : ''}
     ${r.quote_message ? `<p>${nl2br(r.quote_message)}</p>` : ''}
     <form method="post" action="/request/${r.id}/pay?k=${esc(r.access_key)}"><button class="btn">Approve &amp; pay ${money(total)}</button></form>
     <form method="post" action="/request/${r.id}/decline?k=${esc(r.access_key)}" onsubmit="return confirm('Decline this quote?')"><button class="linkbtn">No thanks, decline</button></form>
   </div>` : ''}
  ${['new', 'reviewing'].includes(r.status) ? '<p>Your request is being reviewed. You\'ll receive an email when the quote is ready.</p>' : ''}
  <dl class="kv">
    <dt>Type</dt><dd>${esc(REQUEST_TYPES[r.type] || r.type)}</dd>
    ${r.vehicle ? `<dt>Vehicle</dt><dd>${esc(r.vehicle)}</dd>` : ''}${r.dimensions ? `<dt>Dimensions</dt><dd>${esc(r.dimensions)}</dd>` : ''}
    <dt>Qty</dt><dd>${r.quantity}</dd><dt>Material</dt><dd>${esc(r.material || "—")}</dd>${r.color ? `<dt>Color</dt><dd>${esc(r.color)}</dd>` : ''}
    <dt>Details</dt><dd>${nl2br(r.details)}</dd>
    ${files.length ? `<dt>Files</dt><dd>${files.map(f => esc(f.name)).join(', ')}</dd>` : ''}
  </dl>
  <p class="small muted">Bookmark this page to check on your request.</p>`);
}

function message(title, html) {
  return layout(title, `<h1 class="page">${esc(title)}</h1><div class="lede">${html}</div>`);
}


// ---------- Gridfinity: single bins + custom drawers ----------
const SWATCH = { red: '#B8322A', blue: '#2F5DA8', gray: '#8C918D', grey: '#8C918D', white: '#F7F7F4', black: '#202322', orange: '#E8742A', green: '#2E4A3B', yellow: '#E6B422', tan: '#CDBA8E' };
const swatch = c => SWATCH[String(c).toLowerCase()] || '#8C918D';

function gridfinityPage(cfg) {
  const inch = mm => (mm / 25.4).toFixed(2).replace(/0$/, '');
  const fp = s => `${inch(s.w * 42 - 0.5)} x ${inch(s.d * 42 - 0.5)} in`;
  const client = { ...cfg, swatches: Object.fromEntries(cfg.colors.map(c => [c, swatch(c)])) };
  return layout('Gridfinity bins and custom drawers', `
  <div class="page-head gf-head">
    <h1>Gridfinity bins and drawers</h1>
    <p class="lede">Bins printed to order with your choice of rim color, and full drawer layouts cut to fit your drawer. Everything fits the standard 42 mm Gridfinity grid, so you can add and rearrange bins anytime.</p>
    <p class="gf-jump"><a href="#bins">Single bins</a><a href="#drawer">Custom drawer</a></p>
  </div>
  <div class="gf-photos">${[['gf-drawer', 'A full drawer of black bins with red rims'], ['gf-baseplate', 'A printed baseplate cut to fit a tool drawer'], ['gf-bin-2x2', 'A 2x2 bin on the baseplate'], ['gf-bin-1x3', 'A 1x3 bin on the baseplate']]
    .map(([n, a]) => `<img src="/static/img/${n}-800.webp" srcset="/static/img/${n}-800.webp 800w, /static/img/${n}-1600.webp 1600w" sizes="(max-width:800px) 50vw, 25vw" alt="${a}" loading="lazy" decoding="async">`).join('')}</div>

  <section class="gf-block" id="bins">
    <div class="gf-visual">
      <svg id="bin-svg" viewBox="0 0 300 300" role="img" aria-label="Top view of the selected bin"></svg>
      <p class="small muted">Top view, to scale. 6U tall (about 1.65 in), flush rim with no stacking lip.</p>
    </div>
    <form class="gf-form" id="bin-form" onsubmit="return false">
      <h2>Single bins</h2>
      <fieldset class="opt"><legend>Size (grid units)</legend>
        <div class="chips-row">${cfg.sizes.map((s, i) => `<label class="opt-chip"><input type="radio" name="size" value="${esc(s.size)}" ${i === 0 ? 'checked' : ''}><span><b>${esc(s.size)}</b><small>${fp(s)}</small><small>${money(s.price)}</small></span></label>`).join('')}</div></fieldset>
      <fieldset class="opt"><legend>Rim color</legend>
        <div class="chips-row">${cfg.colors.map((c, i) => `<label class="opt-sw"><input type="radio" name="color" value="${esc(c)}" ${i === 0 ? 'checked' : ''}><span><i style="background:${swatch(c)}"></i>${esc(c)}</span></label>`).join('')}</div></fieldset>
      <fieldset class="opt"><legend>Front</legend>
        <div class="chips-row">${cfg.styles.map((st, i) => `<label class="opt-chip"><input type="radio" name="style" value="${esc(st)}" ${i === 0 ? 'checked' : ''}><span><b>${esc(st)}</b><small>${i === 0 ? 'Curved inside front, parts slide out' : 'Straight walls, most space'}</small></span></label>`).join('')}</div></fieldset>
      <div class="gf-buy">
        <label>Quantity<input type="number" name="qty" value="1" min="1" max="200"></label>
        <div class="gf-total"><span>Total</span><b id="bin-total"></b></div>
      </div>
      <button class="btn full" id="bin-add" type="button">Add to cart</button>
      <p class="ok" id="bin-added" hidden>Added. <a href="/cart">Go to cart</a></p>
    </form>
  </section>

  <section class="gf-block gf-drawer" id="drawer">
    <form class="gf-form" id="drawer-form" onsubmit="return false">
      <h2>Custom drawer</h2>
      <p class="muted">Measure the inside of the drawer, wall to wall, at the narrowest point. We fit the largest grid that fits, fill the leftover space with a solid border so nothing slides, and split the baseplate into printer-sized tiles that sit edge to edge.</p>
      <div class="row3 dims3">
        <label>Width (in)<input type="number" name="w" min="3" max="72" step="0.01" placeholder="24" inputmode="decimal" required></label>
        <label>Depth (in)<input type="number" name="d" min="3" max="72" step="0.01" placeholder="15" inputmode="decimal" required></label>
        <label>Height (in)<input type="number" name="h" min="0.5" max="24" step="0.01" placeholder="3" inputmode="decimal" required></label>
      </div>
      <fieldset class="opt"><legend>What's included</legend>
        <div class="chips-row">
          <label class="opt-chip"><input type="radio" name="fill" value="full" checked><span><b>Baseplate + bins</b><small>${money(cfg.rateFull)} per sq ft</small></span></label>
          <label class="opt-chip"><input type="radio" name="fill" value="plate"><span><b>Baseplate only</b><small>${money(cfg.ratePlate)} per sq ft</small></span></label>
        </div></fieldset>
      ${cfg.rateMagnets ? `<label class="check"><input type="checkbox" name="magnets" value="1"> Magnets installed (+${money(cfg.rateMagnets)} per sq ft)</label>` : ''}
      <div class="bins-opts">
        <fieldset class="opt"><legend>Rim color</legend>
          <div class="chips-row">${cfg.colors.map((c, i) => `<label class="opt-sw"><input type="radio" name="color" value="${esc(c)}" ${i === 0 ? 'checked' : ''}><span><i style="background:${swatch(c)}"></i>${esc(c)}</span></label>`).join('')}</div></fieldset>
        <fieldset class="opt"><legend>Front</legend>
          <div class="chips-row">${cfg.styles.map((st, i) => `<label class="opt-chip"><input type="radio" name="style" value="${esc(st)}" ${i === 0 ? 'checked' : ''}><span><b>${esc(st)}</b></span></label>`).join('')}</div></fieldset>
        <label>What will you store in it? (optional)<input name="notes" maxlength="300" placeholder="Sockets and ratchets, screwdriver bits, electrical parts..."></label>
      </div>
      <div class="gf-buy">
        <label>Drawers<input type="number" name="qty" value="1" min="1" max="20"></label>
        <div class="gf-total"><span>Total</span><b id="drawer-total">-</b></div>
      </div>
      <p class="notice err" id="drawer-err" hidden></p>
      <button class="btn full" id="drawer-add" type="button" disabled>Add to cart</button>
      <p class="ok" id="drawer-added" hidden>Added. <a href="/cart">Go to cart</a></p>
      <p class="small muted">After you order, we send the bin layout for your OK before anything prints. Minimum order ${money(cfg.min)}.</p>
    </form>
    <div class="gf-visual">
      <svg id="drawer-svg" viewBox="0 0 400 300" role="img" aria-label="Preview of the drawer grid and baseplate tiles"></svg>
      <p class="small muted">Front of the drawer at the bottom. Outlined areas are the printed tiles; R1-C1 is the front-left corner.</p>
      <dl class="gf-sum" id="drawer-sum"><div><dt>Grid</dt><dd>Enter your drawer size</dd></div></dl>
      <table class="gf-tiles" id="drawer-tiles"></table>
    </div>
  </section>
  <script>window.GF=${JSON.stringify(client).replace(/</g, '\\u003c')}</script>
  <script src="/static/baseplate-core.js"></script>
  <script src="/static/gridfinity.js"></script>`);
}

module.exports = { fixForm, gridfinityPage, esc, money, nl2br, layout, home, shop, product, cart, orderPage, requestForm, requestStatus, message, REQUEST_TYPES, REQUEST_STATUS, ORDER_STATUS, photo };
