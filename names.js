/*
 * bNamesX name search (13 Dec 2026). Same sources and prices as the Name Store in bWalletX
 * (bwalletX src/mobile/names/store/tiers.ts + names.ts), read straight from public indexes:
 *  - api.1sat.app OpNS origin: is the name registered?
 *  - api.1sat.app market listings (q= is a prefix search, so we match the name exactly): is it for sale?
 *  - whatsonchain exchange rate: BSV in dollars.
 * Buying and claiming happen in bWalletX (web.bwalletx.com/names?q=…), which holds the keys. Nothing here signs or pays.
 * All API text goes into the page with textContent, never as HTML.
 */
(() => {
  'use strict';

  const API = {
    origin: 'https://api.1sat.app/1sat/opns/origin/',
    market: 'https://api.1sat.app/1sat/market/listings?status=active&type=application/op-ns',
    rate: 'https://api.whatsonchain.com/v1/bsv/main/exchangerate',
  };
  const NAME_RE = /^[a-z0-9-]{1,64}$/;
  // Owner-approved tiers (13 Oct, raised 22 Oct 2026). Keep in step with bwalletX tiers.ts.
  const TIERS = [
    { min: 5, usd: 10, label: '5+ characters' },
    { min: 4, usd: 50, label: '4 characters' },
    { min: 3, usd: 100, label: '3 characters' },
    { min: 1, usd: 500, label: '1–2 characters' },
  ];
  const OFFER_EMAIL = 'support@bwalletx.com';

  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const link = (cls, href, text) => {
    const a = el('a', cls, text);
    a.href = href;
    return a;
  };

  const clean = (s) =>
    String(s || '')
      .trim()
      .toLowerCase()
      .replace(/^[@$]+/, '')
      .replace(/@.*$/, '');
  const walletUrl = (n) => `https://web.bwalletx.com/names?q=${encodeURIComponent(n)}`;
  const offerUrl = (n) =>
    `mailto:${OFFER_EMAIL}?subject=${encodeURIComponent(`Offer for the name ${n}`)}&body=${encodeURIComponent(
      `Hi, I'd like to make an offer for "${n}".\n\nMy offer: $\nMy $handle or paymail: `,
    )}`;
  const tierFor = (n) => TIERS.find((t) => n.length >= t.min) || TIERS[TIERS.length - 1];

  let premium = new Set();
  const premiumReady = fetch('/data/premium-names.json')
    .then((r) => (r.ok ? r.json() : []))
    .then((list) => {
      premium = new Set(list);
    })
    .catch(() => undefined);
  const isPremium = (n) => premium.has(n);

  let rate = 0;
  const rateReady = fetch(API.rate)
    .then((r) => r.json())
    .then((j) => {
      rate = Number(j && j.rate) || 0;
    })
    .catch(() => undefined);

  const bsv = (sats) => {
    const v = sats / 1e8;
    return `${v >= 1 ? v.toFixed(2) : v >= 0.01 ? v.toFixed(3) : v.toFixed(6)} BSV`;
  };
  const usd = (n) => `$${n >= 100 ? Math.round(n).toLocaleString('en-US') : n.toFixed(2)}`;
  const priceText = (sats) => (rate ? `${usd((sats / 1e8) * rate)} · ${bsv(sats)}` : bsv(sats));

  const getJson = async (url) => {
    const r = await fetch(url);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };

  /** Listings whose name starts with q (the API's q= is a prefix search). */
  const listingsFor = async (q, limit = 50) => {
    const rows = (await getJson(`${API.market}&limit=${limit}${q ? `&q=${encodeURIComponent(q)}` : ''}`)) || [];
    return rows
      .map((r) => {
        const l = (r && r.data && r.data.ordlock) || {};
        return { name: clean(l.name), price: Number(l.price), type: l.content_type };
      })
      .filter((l) => l.name && l.price > 0 && (!l.type || l.type === 'application/op-ns'));
  };

  /** free | listed | taken | premium | invalid, from the same checks the wallet makes. */
  const check = async (raw) => {
    const name = clean(raw);
    if (!NAME_RE.test(name)) return { status: 'invalid', name };
    await premiumReady;
    const origin = await getJson(API.origin + encodeURIComponent(name));
    const registered = !!(origin && origin.outpoint);
    if (isPremium(name)) return { status: 'premium', name, registered };
    if (!registered) return { status: 'free', name, tier: tierFor(name) };
    const exact = (await listingsFor(name)).filter((l) => l.name === name).sort((a, b) => a.price - b.price)[0];
    return exact ? { status: 'listed', name, price: exact.price } : { status: 'taken', name };
  };

  const suggestionsFor = (n) => {
    const base = n.replace(/-+$/, '').slice(0, 58);
    return [...new Set([`${base}x`, `the${base}`, `${base}hq`, `my${base}`, `${base}-btc`, `get${base}`])].filter(
      (s) => NAME_RE.test(s) && s !== n,
    );
  };

  // ---------- render ----------
  const out = $('#result');
  let seq = 0;

  const card = (state) => {
    const c = el('div', `res ${state}`);
    return c;
  };

  const head = (c, name, tagText, tagCls) => {
    const h = el('div', 'res-head');
    h.append(el('span', 'res-name', name), el('span', `pill ${tagCls}`, tagText));
    c.append(h);
  };

  const render = (r) => {
    out.replaceChildren();
    if (r.status === 'invalid') {
      const c = card('invalid');
      c.append(el('p', 'res-line', 'Names use letters a–z, numbers 0–9 and hyphens only, up to 64 characters.'));
      out.append(c);
      return;
    }
    if (r.status === 'free') {
      const c = card('free');
      head(c, r.name, 'Free to claim', 'live');
      c.append(
        el('p', 'res-price', usd(r.tier.usd)),
        el('p', 'res-line', `${r.tier.label}. Your bWalletX makes the name for you on chain, then pays the price.`),
      );
      const a = el('div', 'ctas');
      a.append(link('btn gold', walletUrl(r.name), 'Claim it in bWalletX'), link('btn ghost', 'https://bwalletx.com/get?from=bnamesx', 'Get bWalletX'));
      c.append(a);
      out.append(c);
      return;
    }
    if (r.status === 'listed') {
      const c = card('listed');
      head(c, r.name, 'For sale', 'gold');
      c.append(el('p', 'res-price', priceText(r.price)), el('p', 'res-line', 'Listed on the open market. You pay the seller directly, on chain.'));
      const a = el('div', 'ctas');
      a.append(link('btn gold', walletUrl(r.name), 'Buy in bWalletX'), link('btn ghost', 'https://bwalletx.com/get?from=bnamesx', 'Get bWalletX'));
      c.append(a);
      out.append(c);
      return;
    }
    if (r.status === 'premium') {
      const c = card('premium');
      head(c, r.name, 'Kept back', 'soon');
      c.append(el('p', 'res-line', 'This name is on our reserved list. It isn’t sold at a tier price, but you can make an offer.'));
      const a = el('div', 'ctas');
      a.append(link('btn gold', offerUrl(r.name), 'Make an offer'));
      c.append(a);
      out.append(c);
      return;
    }
    // taken
    const c = card('taken');
    head(c, r.name, 'Taken', 'soon');
    c.append(el('p', 'res-line', 'Someone already holds this name, and it isn’t for sale right now.'));
    const sugg = el('div', 'sugg');
    sugg.append(el('p', 'sugg-h', 'Checking similar names…'));
    c.append(sugg);
    out.append(c);
    const my = seq;
    Promise.all(
      suggestionsFor(r.name).map((s) =>
        getJson(API.origin + encodeURIComponent(s))
          .then((o) => (o && o.outpoint ? null : s))
          .catch(() => null),
      ),
    ).then((free) => {
      if (my !== seq) return;
      const names = free.filter((s) => s && !isPremium(s)).slice(0, 4);
      sugg.replaceChildren();
      if (!names.length) return;
      sugg.append(el('p', 'sugg-h', 'Free to claim'));
      const row = el('div', 'chips');
      for (const s of names) {
        const b = link('chip', `/?q=${encodeURIComponent(s)}`, `${s} · ${usd(tierFor(s).usd)}`);
        b.addEventListener('click', (e) => {
          e.preventDefault();
          search(s);
        });
        row.append(b);
      }
      sugg.append(row);
    });
  };

  const search = async (raw) => {
    const name = clean(raw);
    if (!name) return;
    const input = $('#q');
    if (input.value !== name) input.value = name;
    const url = new URL(location.href);
    url.searchParams.set('q', name);
    history.replaceState(null, '', url.pathname + url.search + '#find');
    const my = ++seq;
    out.replaceChildren(el('p', 'res-wait', `Checking ${name}…`));
    try {
      const r = await check(name);
      await rateReady;
      if (my === seq) render(r);
    } catch {
      if (my !== seq) return;
      out.replaceChildren(
        el('p', 'res-wait', 'Couldn’t reach the name index just now. Try again in a moment, or search in bWalletX.'),
      );
    }
  };

  $('#find-form').addEventListener('submit', (e) => {
    e.preventDefault();
    search($('#q').value);
  });

  // ---------- price list (live dollar → BSV) ----------
  rateReady.then(() => {
    for (const row of document.querySelectorAll('[data-tier-usd]')) {
      const d = Number(row.getAttribute('data-tier-usd'));
      const b = row.querySelector('.bsv');
      if (b && rate) b.textContent = `≈ ${bsv(Math.round((d / rate) * 1e8))} today`;
    }
  });

  // ---------- recently listed ----------
  const rail = $('#forsale');
  if (rail) {
    Promise.all([listingsFor('', 24), rateReady, premiumReady])
      .then(([rows]) => {
        const seen = new Set();
        const items = rows.filter((l) => NAME_RE.test(l.name) && !seen.has(l.name) && seen.add(l.name)).slice(0, 12);
        if (!items.length) throw new Error('none');
        rail.replaceChildren();
        for (const l of items) {
          const a = link('sale', walletUrl(l.name));
          a.append(el('span', 'sale-name', l.name), el('span', 'sale-price', priceText(l.price)));
          rail.append(a);
        }
      })
      .catch(() => {
        rail.replaceChildren(el('p', 'res-wait', 'The market list isn’t loading right now. Search for a name above.'));
      });
  }

  const q = new URLSearchParams(location.search).get('q');
  if (q) search(q);
})();
