// Black Swamp Fab Lab homepage. The headline "prints" itself layer by layer.
// Self-contained page with its own styles; the rest of the store keeps using views.layout.
const { getSetting } = require('./db');
const { esc, money, photo } = require('./views');
const scout = require('./scout');

const gifts = require('./gifts');
const ETSY_SHOP = gifts.ETSY_SHOP;
const BIN_PHOTOS = [['gf-bin-1x1', '1×1'], ['gf-bin-1x2', '1×2'], ['gf-bin-2x2', '2×2'], ['gf-bin-1x3', '1×3'], ['gf-bin-2x3', '2×3']];

const pic = (name, alt, sizes = '(max-width:800px) 100vw, 50vw', eager = false) =>
  `<img src="/static/img/${name}-1600.webp" srcset="/static/img/${name}-800.webp 800w, /static/img/${name}-1600.webp 1600w" sizes="${sizes}" alt="${alt}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">`;


function home(products) {
  const name = getSetting('store_name') || 'Black Swamp Fab Lab';
  const phone = getSetting('contact_phone') || '';
  const tel = phone.replace(/[^\d+]/g, '');
  const mail = getSetting('contact_email') || '';
  const ann = getSetting('announcement');
  const base = (process.env.BASE_URL || '').replace(/\/$/, '');
  const binFrom = Math.min(...String(getSetting('bin_prices') || '').split('\n').map(l => parseFloat(l.split('|')[1])).filter(n => n > 0));
  const drawerRate = parseFloat(getSetting('drawer_rate_full')) || 0;
  const sd = scout.data(), built = sd.tiers.find(t => t.key === 'built');
  const avail = sd.tiers.filter(t => t.url && t.price != null).map(t => t.price);
  const meshFrom = avail.length ? '$' + Math.min(...avail) : 'Shop now';
  const store = (products || []).filter(p => p.images && p.images[0]).slice(0, 8);
  const TICK = ['New: Black Swamp Scout mesh radio', 'Printed in Toledo, Ohio', 'Gifts ship in 1 to 3 business days', 'Custom sizes and colors on request', 'Free quotes on parts and scanning'];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(name)}: mesh radios, personalized gifts, Gridfinity and 3D printing</title>
<meta name="description" content="${esc(getSetting('intro'))}">
<meta name="google-site-verification" content="hpLJDhOUlrcbwiLzObMP2ofXn50IpXzbI9oG2h7oQ_k">${base ? `<link rel="canonical" href="${base}/">` : ''}
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'LocalBusiness', name: name, url: base + '/', image: base + '/static/brand/og.png',
  description: String(getSetting('intro') || ''), email: mail || undefined, areaServed: 'Toledo, Ohio',
  address: { '@type': 'PostalAddress', addressLocality: 'Toledo', addressRegion: 'OH', addressCountry: 'US' },
  sameAs: ['https://www.etsy.com/shop/BlackSwampFabLab'] }).replace(/</g, '\\u003c')}</script>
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


.kicker{font-size:13px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--amber);margin-bottom:14px}
.btn.dark{background:var(--marsh-deep);border-color:var(--marsh-deep);color:var(--paper)}
.btn.line{color:var(--ink)}
figure{margin:0}
figure img,figure video{width:100%;height:100%;object-fit:cover;border-radius:14px;display:block}
figcaption{font-size:14px;color:var(--mute);margin-top:10px}
figcaption b{color:var(--amber);margin-right:6px}
.scan{background:var(--paper)}
.scan-grid{display:grid;grid-template-columns:1.1fr 1fr;gap:clamp(28px,5vw,64px);align-items:center}
@media (max-width:900px){.scan-grid{grid-template-columns:1fr}}
.scan .acts{margin-top:28px}
.deliver{margin:32px 0 0;display:grid;gap:0;border-top:2px solid var(--ink)}
.deliver div{display:grid;grid-template-columns:140px 1fr;gap:16px;padding:14px 0;border-bottom:1px solid var(--rule)}
.deliver dt{font-weight:800}.deliver dd{margin:0;color:var(--mute)}
.scan-media{display:grid;grid-template-columns:1.2fr 1fr;gap:14px;align-items:end}
.scan-media .vid video{aspect-ratio:9/16;background:#cfd6d2}
.scan-media figure:last-child img{aspect-ratio:4/5}
.uses{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:clamp(18px,3vw,36px);margin-top:clamp(48px,6vw,80px)}
.uses div{border-top:4px solid var(--amber);padding-top:16px}
.uses p{color:var(--mute);margin-top:8px}
.work{background:var(--moss)}
.steps-photo{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:44px}
.steps-photo img{aspect-ratio:4/3}
.work-pair{display:grid;grid-template-columns:1.4fr 1fr;gap:16px;margin-top:16px}
.work-pair img{aspect-ratio:4/3}
.work-pair figure:last-child img{aspect-ratio:auto;max-height:100%}
@media (max-width:800px){.steps-photo,.work-pair{grid-template-columns:1fr}}
.gf-grid{display:grid;grid-template-columns:1.1fr 1fr;gap:clamp(28px,5vw,64px);align-items:center}
@media (max-width:860px){.gf-grid{grid-template-columns:1fr}}
.gf-hero img{aspect-ratio:3/4}
.gf-facts{list-style:none;padding:0;margin:28px 0;display:grid;gap:14px}
.gf-facts li{display:grid;gap:2px;color:#B9C7BE;font-size:16px}
.gf-facts b{color:var(--paper);font-size:19px}
.parts .acts{margin-top:8px}
.parts .btn:not(.hot){color:var(--paper)}
.gifts .acts{margin-top:36px}
.gift-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin-top:40px}
.gift-grid a{text-decoration:none;color:var(--ink)}
.gift-grid img{aspect-ratio:1/1;border-radius:6px;transition:transform .2s}
.gift-grid a:hover img{transform:translateY(-3px)}
.gift-grid figcaption{margin-top:10px;display:grid;gap:2px}
.gift-grid figcaption span{color:var(--mute);font-size:14px}
@media(max-width:800px){.gift-grid{grid-template-columns:repeat(2,1fr)}}
.bins{display:grid;grid-template-columns:repeat(5,1fr);gap:14px;margin-top:40px}
.bins a{text-decoration:none}
.bins img{aspect-ratio:1/1}
.bins figcaption{color:var(--paper);font-weight:700}
@media (max-width:800px){.bins{grid-template-columns:repeat(2,1fr)}}
footer{background:var(--marsh-deep);color:#B9C7BE;padding:48px 0;font-size:15px}
.fgrid{display:flex;flex-wrap:wrap;justify-content:space-between;gap:28px}
footer img{height:44px;width:auto;margin-bottom:12px}
footer nav{flex-wrap:wrap;gap:18px}
footer nav a{font-weight:500;color:var(--paper)}
.legal{margin-top:28px;font-size:13px;opacity:.75}

/* ---- shop-first additions ---- */
.cats{display:none}
@media (max-width:720px){.cats{display:flex;gap:8px;overflow-x:auto;padding:0 20px 12px;scrollbar-width:none}.cats::-webkit-scrollbar{display:none}
.cats a{flex:none;text-decoration:none;font-weight:700;font-size:15px;padding:8px 14px;border-radius:999px;background:var(--marsh-deep);color:var(--paper)}}
.hero{background:var(--marsh-deep);padding:clamp(28px,4vw,56px) 0 0}
.hgrid{display:grid;grid-template-columns:1.05fr 1fr;gap:clamp(24px,4vw,56px);align-items:end}
.htext{padding-bottom:clamp(28px,4vw,56px)}
@media (max-width:900px){.hgrid{grid-template-columns:1fr}}
.pill{display:inline-block;background:var(--amber);color:var(--marsh-deep);font-weight:800;font-size:14px;padding:6px 12px;border-radius:999px}
.hero .print{margin:16px 0 10px}
.hero .print h1{font-size:clamp(56px,7.4vw,116px)}
.hero .sub{font-size:clamp(18px,1.6vw,22px);color:#DCE6DF;max-width:34ch}
.htiers{display:flex;flex-wrap:wrap;gap:10px;margin:22px 0 26px;padding:0;list-style:none}
.htiers li{border:2px solid #3A5446;border-radius:12px;padding:10px 14px;display:grid;gap:0;flex:0 1 150px;min-width:0}
@media (max-width:520px){.htiers{flex-wrap:nowrap;gap:8px}.htiers li{flex:1;padding:8px 10px}.htiers b{font-size:23px}.htiers span{font-size:12px}}
.htiers b{font-size:28px;font-weight:900;font-stretch:80%;line-height:1.05;color:var(--paper)}
.htiers span{font-size:14px;color:#9FB2A6}
.htiers li:first-child{border-color:var(--amber)}.htiers li:first-child b{color:var(--amber)}
.hshot{position:relative;align-self:end}
.hshot img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:22px 22px 0 0}
@media (max-width:900px){.hshot img{aspect-ratio:4/3}}
.sticker{position:absolute;left:-14px;top:22px;transform:rotate(-8deg);background:var(--amber);color:var(--marsh-deep);border-radius:50%;width:clamp(104px,11vw,140px);aspect-ratio:1;
  display:grid;place-content:center;text-align:center;font-weight:900;font-stretch:80%;line-height:.95;box-shadow:0 10px 30px rgba(0,0,0,.35)}
.sticker b{font-size:clamp(34px,3.6vw,46px)}.sticker small{font-size:14px;font-weight:700}
@media (max-width:900px){.sticker{left:10px}}
.ticker{background:var(--amber);color:var(--marsh-deep);overflow:hidden;white-space:nowrap;font-weight:800;font-size:17px;border-block:2px solid var(--marsh-deep)}
.ticker div{display:inline-flex;gap:44px;padding:12px 22px}
.ticker span::before{content:"";display:inline-block;width:9px;height:9px;background:var(--marsh-deep);transform:rotate(45deg);margin-right:14px;vertical-align:2px}
@media (prefers-reduced-motion:no-preference){.ticker div{animation:tick 38s linear infinite}@keyframes tick{to{transform:translateX(-50%)}}}
.depts{padding:clamp(40px,6vw,72px) 0}
.dgrid{display:grid;grid-template-columns:repeat(4,1fr);gap:14px}
@media (max-width:980px){.dgrid{grid-template-columns:repeat(2,1fr)}}
.dept{position:relative;display:block;border-radius:18px;overflow:hidden;aspect-ratio:3/4;text-decoration:none;color:var(--paper);background:var(--marsh)}
.dept img{width:100%;height:100%;object-fit:cover;transition:transform .4s}
.dept:hover img{transform:scale(1.06)}
.dept div{position:absolute;inset:auto 0 0 0;padding:60px 18px 18px;background:linear-gradient(to top,rgba(14,24,18,.92) 30%,rgba(14,24,18,0))}
.dept h3{font-size:clamp(24px,2.4vw,32px);font-stretch:78%;text-transform:uppercase}
.dept p{font-size:15px;color:#DCE6DF;margin-top:4px}
.dept em{display:inline-block;margin-top:10px;font-style:normal;font-weight:800;background:var(--amber);color:var(--marsh-deep);padding:7px 14px;border-radius:999px;font-size:15px}
.shelf-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:end;gap:16px 32px}
.shelf-head h2{font-size:clamp(40px,5.6vw,76px)}
.shelf-head .lead{margin-top:10px}
.ggrid{display:grid;grid-template-columns:repeat(4,1fr);gap:18px;margin-top:34px}
@media(max-width:800px){.ggrid{grid-template-columns:repeat(2,1fr);gap:12px}}
.gcard{display:grid;gap:3px;text-decoration:none;color:var(--ink);align-content:start}
.gcard img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:12px;transition:transform .2s}
.gcard:hover img{transform:translateY(-4px)}
.gcard b{font-size:18px;margin-top:8px;line-height:1.2}.gcard span{color:var(--mute);font-size:14px;line-height:1.35}
.gcard em{font-style:normal;font-weight:800;color:#C85E1C;font-size:14px;margin-top:4px}
.gifts{padding:clamp(56px,7vw,96px) 0}
.store{background:var(--moss)}
.pgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(230px,45%),1fr));gap:18px;margin-top:34px}
.pcard{display:grid;gap:4px;text-decoration:none;color:var(--ink);background:var(--paper);border-radius:14px;padding:12px 12px 16px}
.pcard .im{aspect-ratio:1;border-radius:10px;overflow:hidden;background:var(--rule)}
.pcard .im img{width:100%;height:100%;object-fit:cover;transition:transform .3s}.pcard:hover .im img{transform:scale(1.05)}
.pcard b{margin-top:8px;font-size:17px;line-height:1.25}.pcard span{font-weight:900;font-size:22px;font-stretch:85%;color:var(--marsh)}

@media (max-width:520px){.dgrid{gap:10px}.dept{aspect-ratio:4/5}.dept div{padding:40px 12px 12px}.dept h3{font-size:20px;overflow-wrap:anywhere}.dept p{font-size:13px}.dept em{font-size:13px;padding:6px 11px}}
</style></head><body>
<a class="skip" href="#main">Skip to content</a>
${ann ? `<div class="announce">${esc(ann)}</div>` : ''}
<header id="top"><div class="wrap nav">
  <a class="logo" href="/" aria-label="${esc(name)}, home"><img src="/static/brand/bsfl-logo-horizontal-reverse.svg" alt="${esc(name)}" width="154" height="36"></a>
  <nav aria-label="Main"><a class="opt" href="/shop?c=mesh">Mesh radios</a><a class="opt" href="/gifts">Gifts</a><a class="opt" href="/gridfinity">Gridfinity</a><a class="opt" href="#scanning">3D scanning</a>
    <a href="/cart">Cart<span id="cart-count">0</span></a><a class="btn hot" href="#shop">Shop</a></nav>
</div>
<nav class="cats" aria-label="Departments"><a href="/shop?c=mesh">Mesh radios</a><a href="/gifts">Gifts</a><a href="/gridfinity">Gridfinity</a><a href="#scanning">3D scanning</a><a href="/request">Get a quote</a></nav></header>

<main id="main">
<section class="hero">
  <div class="wrap hgrid">
    <div class="htext">
      <span class="pill">New: mesh radio</span>
      <div class="print"><h1><span>Black Swamp</span><span class="hot">Scout</span></h1><div class="nozzle"><i></i></div></div>
      <p class="sub">A sealed Meshtastic handheld. Text your crew from the woods, the lake or the job site with no cell service.</p>
      <ul class="htiers">${sd.tiers.map(t => `<li><b>${t.price != null ? '$' + t.price : ''}</b><span>${esc(t.name)}${t.url ? '' : ' (soon)'}</span></li>`).join('')}</ul>
      <div class="acts">${built && built.url ? `<a class="btn hot" href="${esc(built.url)}" target="_blank" rel="noopener">Buy the Scout</a>` : ''}<a class="btn" href="#scout">See photos and options</a></div>
    </div>
    <div class="hshot">${pic('scout-front', 'The Black Swamp Scout handheld with its screen on', '(max-width:900px) 100vw, 48vw', true)}
      ${built && built.price != null ? `<div class="sticker" aria-hidden="true"><b>$${built.price}</b><small>ready<br>to use</small></div>` : ''}</div>
  </div>
</section>
<div class="ticker" aria-hidden="true"><div>${[0, 1].map(() => TICK.map(t => `<span>${t}</span>`).join('')).join('')}</div></div>

<section class="depts" id="shop" aria-label="Shop by department"><div class="wrap dgrid">
  <a class="dept" href="/shop?c=mesh">${pic('scout-back', 'Back of the Scout with the cattail logo', '(max-width:980px) 50vw, 25vw')}<div><h3>Mesh radios</h3><p>Scout handheld, case kits and files</p><em>From ${meshFrom}</em></div></a>
  <a class="dept" href="/gifts">${pic('gift-plate', 'Custom license plate ornament', '(max-width:980px) 50vw, 25vw')}<div><h3>Personalized gifts</h3><p>Ornaments, keychains, signs, toppers</p><em>From ${gifts.FROM}</em></div></a>
  <a class="dept" href="/gridfinity">${pic('gf-drawer', 'A drawer of Gridfinity bins', '(max-width:980px) 50vw, 25vw')}<div><h3>Gridfinity</h3><p>Bins and drawers cut to fit</p><em>${Number.isFinite(binFrom) ? 'From ' + money(Math.round(binFrom * 100)) : 'Shop bins'}</em></div></a>
  <a class="dept" href="/request?type=scan">${pic('installed', 'A printed gauge pod installed in a truck', '(max-width:980px) 50vw, 25vw')}<div><h3>Parts and scanning</h3><p>Broken or discontinued? We make it.</p><em>Free quote</em></div></a>
</div></section>

<section class="gifts" id="gifts"><div class="wrap">
  <div class="shelf-head"><div><h2>Gifts with a name</h2><p class="lead">Two-color prints with the name built into the piece. Personalize on Etsy and it ships from Toledo in 1 to 3 business days.</p></div>
    <a class="btn hot" href="/gifts">See all gifts</a></div>
  <div class="ggrid">${gifts.GIFTS.slice(0, 8).map(gifts.card).join('')}</div>
</div></section>

${store.length ? `<section class="s store" id="store"><div class="wrap">
  <div class="shelf-head"><div><h2>In the shop</h2><p class="lead">Order here, printed in Toledo and shipped to you.</p></div><a class="btn line" href="/shop">Browse the shop</a></div>
  <div class="pgrid">${store.map(p => `<a class="pcard" href="/p/${esc(p.slug)}"><div class="im">${p.images[0] ? `<img src="${esc(p.images[0])}" alt="" loading="lazy">` : ''}</div><b>${esc(p.title)}</b><span>${p.physical_enabled && p.pricing_mode === 'sqft' ? money(p.sqft_price) + '/sq ft' : money(p.physical_enabled ? p.physical_price : p.digital_price)}</span></a>`).join('')}</div>
</div></section>` : ''}

${scout.block(photo)}




<section class="s parts" id="gridfinity"><div class="wrap gf-grid">
  <div>
    <p class="kicker">In the shop</p>
    <h2>Gridfinity drawers</h2>
    <p class="lead">Baseplates cut to fit your drawer, and bins in any size with a colored rim. Everything sits on the standard 42 mm grid, so you can rearrange it anytime.</p>
    <ul class="gf-facts">
      ${Number.isFinite(binFrom) ? `<li><b>Bins from ${money(Math.round(binFrom * 100))}</b>Six sizes, four rim colors</li>` : ''}
      ${drawerRate ? `<li><b>Custom drawers ${money(Math.round(drawerRate * 100))}/sq ft</b>Enter your drawer size and see the layout and price</li>` : ''}
      <li><b>Made to fit</b>Leftover space filled with a solid border so nothing slides</li>
    </ul>
    <div class="acts"><a class="btn hot" href="/gridfinity#drawer">Build a drawer</a><a class="btn" href="/gridfinity#bins">Shop bins</a></div>
  </div>
  <figure class="gf-hero">${pic('gf-drawer', 'A tool drawer filled with black Gridfinity bins with red rims', '(max-width:860px) 100vw, 45vw')}</figure>
</div>
<div class="wrap bins">${BIN_PHOTOS.map(([n, l]) => `<a href="/gridfinity#bins"><figure>${pic(n, `${l} Gridfinity bin with a red rim`, '(max-width:800px) 50vw, 20vw')}<figcaption>${l}</figcaption></figure></a>`).join('')}</div>
</section>


<section class="s scan" id="scanning"><div class="wrap scan-grid">
  <div class="scan-text">
    <p class="kicker">3D scanning service</p>
    <h2>Scan it.<br>Model it.<br>Make it.</h2>
    <p class="lead">Our structured-light scanner captures parts down to fine detail, including curves and compound angles that calipers can't measure. Every scan is cleaned up and aligned before it leaves the shop.</p>
    <dl class="deliver">
      <div><dt>Scan file</dt><dd>Cleaned, aligned STL mesh, ready for CAD or printing</dd></div>
      <div><dt>CAD model</dt><dd>Rebuilt as editable geometry, with worn or broken areas restored</dd></div>
      <div><dt>Finished part</dt><dd>Printed in PETG, ASA, nylon or TPU and checked for fit</dd></div>
    </dl>
    <div class="acts"><a class="btn dark" href="/request?type=scan">Book a scan</a><a class="btn line" href="/request?type=design">Reverse engineering quote</a></div>
  </div>
  <div class="scan-media">
    <figure class="vid"><video src="/static/img/scan-turntable.mp4" poster="/static/img/scan-turntable.jpg" autoplay muted loop playsinline preload="metadata" aria-label="A part rotating as a fresh 3D scan on screen"></video><figcaption>A steering column shroud, straight off the scanner</figcaption></figure>
    <figure>${pic('scan-mesh-detail', 'Close-up of a scanned part mesh showing clips and ribs', '(max-width:800px) 50vw, 25vw')}<figcaption>Clips, ribs and mounting tabs captured</figcaption></figure>
  </div>
</div>
</section>

<section class="s work" id="work"><div class="wrap">
  <h2>From scan to part</h2>
  <p class="lead">Real jobs from the shop. Each part was scanned, modeled to fit the original mounting points, printed, and test-fitted before it shipped.</p>
  <div class="steps-photo">
    <figure>${pic('scan-mesh', 'Scanned trim panel in CAD software', '(max-width:800px) 100vw, 33vw')}<figcaption><b>01</b> Scan of an interior trim panel</figcaption></figure>
    <figure>${pic('print-bed', 'The finished print on the printer bed', '(max-width:800px) 100vw, 33vw')}<figcaption><b>02</b> A column shroud with gauge pods, printed</figcaption></figure>
    <figure>${pic('fit-check', 'The printed part test-fitted against the original', '(max-width:800px) 100vw, 33vw')}<figcaption><b>03</b> Test-fit against the original</figcaption></figure>
  </div>
  <div class="work-pair">
    <figure>${pic('installed', 'The printed gauge pod installed with a gauge fitted')}<figcaption>The gauge pod shroud, installed and in use</figcaption></figure>
    <figure>${pic('pods', 'A pair of printed trim panels with speaker pods built in')}<figcaption>Trim panels with speaker pods, designed from scans of the originals</figcaption></figure>
  </div>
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
      <p>3D scanning, reverse engineering and printing in Toledo, Ohio.</p>
      ${phone ? `<p><a href="tel:${esc(tel)}">${esc(phone)}</a></p>` : ''}${mail ? `<p><a href="mailto:${esc(mail)}">${esc(mail)}</a></p>` : ''}</div>
    <nav aria-label="Footer"><a href="/shop">Shop</a><a href="/shop?c=mesh">Mesh radios</a><a href="/request?type=scan">3D scanning</a><a href="/request?type=design">Reverse engineering</a><a href="/request?type=custom_print">3D printing</a><a href="/gridfinity">Gridfinity</a><a href="/gifts">Gifts</a><a href="/request">Get a quote</a></nav>
  </div>
  <p class="legal">© ${new Date().getFullYear()} ${esc(name)}. Brand and model names describe fitment only. Replacement parts are aftermarket and not made by the original manufacturer.</p>
</div></footer>
<script>{const t=document.getElementById('top'),h=document.querySelector('.hero');new IntersectionObserver(([e])=>t.classList.toggle('solid',!e.isIntersecting),{rootMargin:'-68px 0px 0px 0px'}).observe(h);}</script>
</body></html>`;
}

module.exports = { home };
