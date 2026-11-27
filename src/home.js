// Black Swamp Fab Lab homepage. The headline "prints" itself layer by layer.
// Self-contained page with its own styles; the rest of the store keeps using views.layout.
const { getSetting } = require('./db');
const { esc, money } = require('./views');

const BRING = [
  ['Discontinued car parts', 'Trim, clips, bezels, vent tabs and covers the dealer stopped selling years ago.'],
  ['Broken household parts', 'Appliance knobs, dryer and dishwasher clips, shelf brackets and battery covers.'],
  ['Shop and machine parts', 'Guards, jigs, fixtures, spacers and brackets for equipment and tools.'],
  ['Your own file or idea', 'An STL, STEP or 3MF, or just a sketch with measurements. Prototypes and short runs.'],
  ['Drawer organizers', 'Gridfinity baseplates and bins cut to fit your toolbox or kitchen drawer.'],
  ['Parts to scan', 'A scan of the part as a clean mesh, ready for CAD, a machine shop or your own printer.'],
];

const STEPS = [
  ['Send it', 'Upload photos, a file or measurements, or drop the part off in Toledo. Broken pieces are fine.'],
  ['We scan and model it', 'The part is scanned and rebuilt in CAD, with the worn or broken areas fixed.'],
  ['We print and ship it', 'Printed in a material that suits the job, checked for fit, then shipped or picked up.'],
];

function priceOf(p) {
  if (p.physical_enabled && p.pricing_mode === 'sqft') return `${money(p.sqft_price)}/sq ft`;
  return money(p.physical_enabled ? p.physical_price : p.digital_price);
}

function home(products) {
  const name = getSetting('store_name') || 'Black Swamp Fab Lab';
  const phone = getSetting('contact_phone') || '';
  const tel = phone.replace(/[^\d+]/g, '');
  const mail = getSetting('contact_email') || '';
  const ann = getSetting('announcement');
  const base = (process.env.BASE_URL || '').replace(/\/$/, '');
  const list = products.slice(0, 6);

  const partsList = list.length
    ? `<ul class="plist">${list.map(p => `<li><a href="/p/${esc(p.slug)}">
        <span class="pimg">${p.images[0] ? `<img src="${esc(p.images[0])}" alt="" loading="lazy">` : '<i></i>'}</span>
        <span class="ptxt"><b>${esc(p.title)}</b><small>${esc(p.fitment || '')}</small></span>
        <span class="pprice">${priceOf(p)}</span></a></li>`).join('')}</ul>`
    : `<ul class="plist">${['Gridfinity bins in four rim colors', 'Custom-fit Gridfinity drawers', 'Replacement parts for 96–00 Toyota RAV4s', 'Printable STL files']
        .map(t => `<li><a href="/shop"><span class="pimg"><i></i></span><span class="ptxt"><b>${t}</b></span><span class="pprice">Shop</span></a></li>`).join('')}</ul>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(name)}: 3D scanning and printing in Toledo, Ohio</title>
<meta name="description" content="${esc(getSetting('intro'))}">
<meta name="theme-color" content="#2E4A3B">
<meta property="og:title" content="${esc(name)}"><meta property="og:description" content="${esc(getSetting('intro'))}">
<meta property="og:image" content="${base}/static/brand/og.png"><meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,400..900&display=swap" rel="stylesheet">
<script src="/static/cart.js"></script>
<style>
:root{--paper:#F2F4F0;--ink:#1E2A24;--mute:#5D6A63;--marsh:#2E4A3B;--marsh-deep:#1B2E24;--moss:#DCE3D9;--rule:#CBD3C8;--amber:#E8742A;
  --f:'Archivo','Helvetica Neue',Arial,sans-serif}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:var(--paper);color:var(--ink);font:400 18px/1.55 var(--f);-webkit-font-smoothing:antialiased}
img{max-width:100%;display:block}a{color:inherit}
h1,h2,h3{margin:0;font-weight:800;line-height:.95;letter-spacing:-.01em}
h2{font-size:clamp(44px,7vw,96px);font-stretch:75%;text-transform:uppercase}
h3{font-size:24px;font-stretch:85%}
p{margin:0}
.wrap{max-width:1240px;margin:0 auto;padding:0 clamp(20px,4vw,40px)}
:focus-visible{outline:2px solid var(--amber);outline-offset:3px}
.skip{position:absolute;left:-9999px}.skip:focus{left:8px;top:8px;background:#fff;padding:8px 12px;z-index:99}
.announce{background:var(--amber);color:var(--marsh-deep);text-align:center;font-weight:700;font-size:15px;padding:8px 16px}

.btn{display:inline-flex;align-items:center;gap:8px;padding:14px 24px;border-radius:999px;border:2px solid currentColor;
  font:700 17px/1 var(--f);text-decoration:none;transition:transform .15s,background .15s}
.btn:hover{transform:translateY(-2px)}
.btn.hot{background:var(--amber);border-color:var(--amber);color:var(--marsh-deep)}

/* header */
#top{position:sticky;top:0;z-index:20;background:var(--marsh);color:var(--paper);transition:box-shadow .2s}
#top.solid{box-shadow:0 2px 0 var(--marsh-deep)}
.nav{display:flex;align-items:center;justify-content:space-between;gap:20px;height:68px}
.logo img{height:36px;width:auto}
nav{display:flex;align-items:center;gap:clamp(14px,2.4vw,28px)}
nav a{text-decoration:none;font-weight:600;font-size:16px}
nav a:hover{color:var(--amber)}
nav .btn{padding:10px 18px;font-size:15px}
#cart-count{display:inline-block;min-width:20px;margin-left:3px;padding:0 6px;border-radius:10px;background:var(--marsh-deep);font-size:13px;text-align:center}
nav a{white-space:nowrap}
@media (max-width:720px){nav .opt{display:none}nav{gap:14px}.logo img{height:30px}nav .btn{padding:9px 14px;font-size:14px}}
.bring{grid-template-columns:repeat(auto-fill,minmax(min(300px,100%),1fr))}

/* hero */
.hero{background:var(--marsh);color:var(--paper);padding:clamp(40px,7vw,90px) 0 0;position:relative;overflow:hidden}
.bed{position:absolute;inset:auto 0 0 0;height:14px;background:var(--marsh-deep)}
.hero .wrap{position:relative}
.ask{font-size:clamp(22px,2.6vw,34px);font-weight:700;font-stretch:75%;max-width:20ch;line-height:1.05}
.print{position:relative;margin:18px 0 14px}
.print h1{font-size:clamp(76px,16vw,272px);text-transform:uppercase;font-stretch:72%;font-weight:900;color:transparent;line-height:.84;
  background:repeating-linear-gradient(to bottom,var(--paper) 0 .052em,transparent .052em .066em);-webkit-background-clip:text;background-clip:text}
.print h1 span{display:block}
.print h1 .hot{background:repeating-linear-gradient(to bottom,var(--amber) 0 .052em,transparent .052em .066em);-webkit-background-clip:text;background-clip:text;color:transparent}
.nozzle{position:absolute;left:0;right:0;height:0;bottom:100%;pointer-events:none}
.nozzle i{position:absolute;bottom:0;right:0;width:clamp(26px,3vw,44px);height:clamp(34px,4vw,58px);background:var(--amber);
  clip-path:polygon(0 0,100% 0,100% 62%,62% 100%,38% 100%,0 62%);opacity:0}
.nozzle i::after{content:"";position:absolute;left:50%;bottom:-6px;width:6px;height:6px;margin-left:-3px;border-radius:50%;background:#FFD2A8;box-shadow:0 0 18px 6px rgba(232,116,42,.55)}
.hero-foot{display:flex;flex-wrap:wrap;align-items:end;justify-content:space-between;gap:24px 48px;padding:12px 0 60px}
.hero-foot p{max-width:42ch;font-size:clamp(17px,1.5vw,20px);color:#DCE6DF}
.acts{display:flex;flex-wrap:wrap;gap:12px}
@media (prefers-reduced-motion:no-preference){
  .print h1{animation:build 3.2s steps(24,end) .3s both}
  .nozzle{animation:rise 3.2s steps(24,end) .3s both}
  .nozzle i{opacity:1;animation:sweep .26s ease-in-out .3s 12 alternate both,park .6s ease-out 3.6s both}
  @keyframes build{from{clip-path:inset(100% 0 0 0)}to{clip-path:inset(0 0 0 0)}}
  @keyframes rise{from{bottom:0}to{bottom:100%}}
  @keyframes sweep{from{left:0}to{left:calc(100% - 44px)}}
  @keyframes park{to{left:calc(100% - 44px);transform:translateY(-40%);opacity:0}}
}

/* sections */
section.s{padding:clamp(64px,9vw,120px) 0}
.lead{max-width:52ch;margin-top:18px;color:var(--mute);font-size:clamp(17px,1.4vw,20px)}
.bring{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:2px;margin-top:48px;background:var(--rule);border:2px solid var(--rule);border-radius:18px;overflow:hidden}
.bring div{background:var(--paper);padding:28px 26px 30px}
.bring b{display:block;font-size:13px;font-weight:800;letter-spacing:.12em;color:var(--amber);margin-bottom:14px}
.bring p{color:var(--mute);margin-top:10px}

.how{background:var(--moss)}
.steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:clamp(20px,3vw,40px);margin-top:48px;counter-reset:s}
.steps li{list-style:none;border-top:4px solid var(--marsh);padding-top:20px}
.steps li::before{counter-increment:s;content:"0" counter(s);display:block;font-size:clamp(56px,6vw,84px);font-weight:900;font-stretch:72%;line-height:1;color:var(--marsh);margin-bottom:12px}
.steps p{color:var(--ink);margin-top:10px;opacity:.8}
.steps{padding:0}
.how .note{margin-top:40px;font-weight:600}

.parts{background:var(--marsh-deep);color:var(--paper)}
.parts .lead{color:#B9C7BE}
.plist{list-style:none;padding:0;margin:44px 0 0;border-top:1px solid #3A5446}
.plist a{display:grid;grid-template-columns:64px 1fr auto;align-items:center;gap:18px;padding:16px 0;border-bottom:1px solid #3A5446;text-decoration:none}
.plist a:hover b{color:var(--amber)}
.pimg{width:64px;height:64px;border-radius:10px;overflow:hidden;background:#2A4135}
.pimg img{width:100%;height:100%;object-fit:cover}
.pimg i{display:block;width:100%;height:100%;background:repeating-linear-gradient(to bottom,#3A5446 0 3px,transparent 3px 6px)}
.ptxt b{display:block;font-size:19px;font-weight:700}
.ptxt small{color:#9FB2A6;font-size:15px}
.pprice{font-weight:800;font-size:19px}
.more{display:inline-block;margin-top:28px;font-weight:700;color:var(--amber)}

.quote{background:var(--amber);color:var(--marsh-deep)}
.qgrid{display:grid;grid-template-columns:1.2fr 1fr;gap:clamp(28px,5vw,64px);align-items:start}
@media (max-width:860px){.qgrid{grid-template-columns:1fr}}
.quote .lead{color:var(--marsh-deep);opacity:.85}
.quote .acts{margin-top:28px}
.quote .btn{color:var(--marsh-deep)}
.quote .btn.dark{background:var(--marsh-deep);border-color:var(--marsh-deep);color:var(--paper)}
.qcard{background:var(--paper);color:var(--ink);border-radius:18px;padding:clamp(22px,3vw,34px);display:grid;gap:12px}
.qcard h3{font-size:30px}
.qcard dl{margin:6px 0 0;display:grid;gap:10px}
.qcard dt{font-size:13px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--mute)}
.qcard dd{margin:2px 0 0;font-weight:600}

footer{background:var(--marsh-deep);color:#B9C7BE;padding:48px 0;font-size:15px}
.fgrid{display:flex;flex-wrap:wrap;justify-content:space-between;gap:28px}
footer img{height:44px;width:auto;margin-bottom:12px}
footer nav{flex-wrap:wrap;gap:18px}
footer nav a{font-weight:500;color:var(--paper)}
.legal{margin-top:28px;font-size:13px;opacity:.75}
</style></head><body>
<a class="skip" href="#main">Skip to content</a>
${ann ? `<div class="announce">${esc(ann)}</div>` : ''}
<header id="top"><div class="wrap nav">
  <a class="logo" href="/" aria-label="${esc(name)}, home"><img src="/static/brand/bsfl-logo-horizontal-reverse.svg" alt="${esc(name)}" width="154" height="36"></a>
  <nav aria-label="Main"><a class="opt" href="#how">How it works</a><a class="opt" href="/gridfinity">Gridfinity</a><a href="/shop">Shop</a>
    <a href="/cart">Cart<span id="cart-count">0</span></a><a class="btn hot" href="/request">Get a quote</a></nav>
</div></header>

<main id="main">
<section class="hero">
  <div class="wrap">
    <p class="ask">Broken, discontinued, or never made in the first place?</p>
    <div class="print"><h1><span>We'll</span><span class="hot">print it.</span></h1><div class="nozzle"><i></i></div></div>
    <div class="hero-foot">
      <p>3D scanning, reverse engineering and printing in Toledo, Ohio. Bring the part, a photo or an idea, and we'll make you a new one.</p>
      <div class="acts"><a class="btn hot" href="/request">Upload photos for a quote</a><a class="btn" href="/shop">Shop ready-made parts</a></div>
    </div>
  </div>
  <div class="bed"></div>
</section>

<section class="s" id="bring"><div class="wrap">
  <h2>What people bring us</h2>
  <p class="lead">If it's plastic and it broke, we can probably make it. Most jobs start with a couple of photos and a measurement.</p>
  <div class="bring">${BRING.map(([t, d], i) => `<div><b>${String(i + 1).padStart(2, '0')}</b><h3>${t}</h3><p>${d}</p></div>`).join('')}</div>
</div></section>

<section class="s how" id="how"><div class="wrap">
  <h2>How it works</h2>
  <ol class="steps">${STEPS.map(([t, d]) => `<li><h3>${t}</h3><p>${d}</p></li>`).join('')}</ol>
  <p class="note">Quotes are free and usually back within two business days. Nothing is charged until you approve.</p>
</div></section>

<section class="s parts" id="parts"><div class="wrap">
  <h2>Ready-made parts</h2>
  <p class="lead">Parts we've already scanned and dialed in, printed to order and shipped anywhere in the US.</p>
  ${partsList}
  <a class="more" href="/shop">See everything in the shop →</a>
</div></section>

<section class="s quote" id="quote"><div class="wrap qgrid">
  <div>
    <h2>Got a part?</h2>
    <p class="lead">Send photos of the part from a few angles, what it fits, and how many you need. Scanning, reverse engineering, custom prints, Gridfinity layouts and CAD work.</p>
    <div class="acts"><a class="btn dark" href="/request">Request a quote</a>${tel ? `<a class="btn" href="sms:${esc(tel)}">Text ${esc(phone)}</a>` : ''}</div>
  </div>
  <div class="qcard">
    <h3>Good to know</h3>
    <dl>
      <div><dt>Materials</dt><dd>PLA, PETG, ASA, TPU, nylon and carbon-fiber nylon</dd></div>
      <div><dt>Files we take</dt><dd>STL, STEP, 3MF, OBJ, or photos and measurements</dd></div>
      <div><dt>Delivery</dt><dd>Shipped anywhere in the US, or pickup in ${esc(getSetting('local_pickup') || 'Toledo, OH')}</dd></div>
    </dl>
  </div>
</div></section>
</main>

<footer><div class="wrap">
  <div class="fgrid">
    <div><img src="/static/brand/bsfl-logo-horizontal-reverse.svg" alt="${esc(name)}" width="188" height="44">
      <p>3D scanning and printing in Toledo, Ohio.</p>
      ${phone ? `<p><a href="tel:${esc(tel)}">${esc(phone)}</a></p>` : ''}${mail ? `<p><a href="mailto:${esc(mail)}">${esc(mail)}</a></p>` : ''}</div>
    <nav aria-label="Footer"><a href="/shop">Shop</a><a href="/gridfinity">Gridfinity</a><a href="/request">Get a quote</a><a href="/shop?type=stl">Printable files</a></nav>
  </div>
  <p class="legal">© ${new Date().getFullYear()} ${esc(name)}. Brand and model names describe fitment only. Replacement parts are aftermarket and not made by the original manufacturer.</p>
</div></footer>
<script>{const t=document.getElementById('top'),h=document.querySelector('.hero');new IntersectionObserver(([e])=>t.classList.toggle('solid',!e.isIntersecting),{rootMargin:'-68px 0px 0px 0px'}).observe(h);}</script>
</body></html>`;
}

module.exports = { home };
