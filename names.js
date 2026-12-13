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
  // Buying on this site (phase 2). Off until a real purchase has gone through end to end; ?buy=1 turns it on to test.
  const BUY_ON_SITE = new URLSearchParams(location.search).get('buy') === '1';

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
  const sameOutpoint = (a, b) =>
    !!a && !!b && String(a).replace('_', '.').toLowerCase() === String(b).replace('_', '.').toLowerCase();
  /** True when the listed coin is the registered name (its origin is the name's registered origin). */
  const isRealListing = async (l) => {
    try {
      const o = await getJson(API.origin + encodeURIComponent(l.name));
      return !!(o && sameOutpoint(l.origin, o.outpoint));
    } catch {
      return false;
    }
  };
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
        return { name: clean(l.name), price: Number(l.price), type: l.content_type, outpoint: r && r.outpoint, origin: l.origin };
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
    // Only a listing of THE registered name counts: many market "op-ns" coins carry a name's text but aren't it.
    const exact = (await listingsFor(name))
      .filter((l) => l.name === name && sameOutpoint(l.origin, origin.outpoint))
      .sort((a, b) => a.price - b.price)[0];
    return exact ? { status: 'listed', name, price: exact.price, outpoint: exact.outpoint } : { status: 'taken', name };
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
      c.append(
        el('p', 'res-price', priceText(r.price)),
        el('p', 'res-line', 'Listed on the open market. You pay the seller directly, on chain, and approve it in your wallet.'),
      );
      const a = el('div', 'ctas');
      if (BUY_ON_SITE && r.outpoint) {
        const b = el('button', 'btn gold', 'Buy now');
        b.type = 'button';
        const st = el('p', 'res-status');
        st.setAttribute('aria-live', 'polite');
        b.addEventListener('pointerenter', () => loadBuy().catch(() => undefined), { once: true });
        b.addEventListener('click', () => buyFlow(r, c, b, st));
        a.append(b, link('btn ghost', walletUrl(r.name), 'Buy in bWalletX'));
        c.append(a, st);
      } else {
        a.append(link('btn gold', walletUrl(r.name), 'Buy in bWalletX'), link('btn ghost', 'https://bwalletx.com/get?from=bnamesx', 'Get bWalletX'));
        c.append(a);
      }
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

  // ---------- buy on this site (phase 2) ----------
  // The buy module (/vendor/names-buy.js, built from /buy) checks the listing exactly as bWalletX's Name Store does,
  // then hands the purchase to the connected wallet, which shows its own sheet. It loads only when Buy is near.
  let buyLoading = null;
  const loadBuy = () =>
    window.bNamesBuy
      ? Promise.resolve(window.bNamesBuy)
      : (buyLoading ??= new Promise((res, rej) => {
          const s = document.createElement('script');
          s.src = '/vendor/names-buy.js?v=2';
          s.onload = () => (window.bNamesBuy ? res(window.bNamesBuy) : rej(new Error('load')));
          s.onerror = () => {
            buyLoading = null;
            rej(new Error('load'));
          };
          document.head.append(s);
        }));

  const STEP_TEXT = { checking: 'Checking the listing…', approve: 'Approve the purchase in bWalletX…' };
  const cancelled = (e) => /cancel|denied|deny|reject|declin|user/i.test(String((e && e.message) || ''));

  const buyFlow = async (r, c, b, st) => {
    b.disabled = true;
    b.textContent = 'Opening your wallet…';
    st.className = 'res-status';
    st.textContent = '';
    try {
      const [B, wallet] = await Promise.all([loadBuy(), window.bwxGetWallet ? window.bwxGetWallet() : null]);
      if (!wallet) {
        st.textContent = 'Connect bWalletX to buy here, or buy it in bWalletX.';
        return;
      }
      b.textContent = 'Buying…';
      const txid = await B.buyName(wallet, r.outpoint, r.name, r.price, (s) => {
        if (STEP_TEXT[s]) st.textContent = STEP_TEXT[s];
      });
      c.replaceChildren();
      c.className = 'res free';
      head(c, r.name, 'Yours', 'live');
      c.append(el('p', 'res-line', `bWalletX now holds ${r.name}. It can take a minute to show in your Names.`));
      const a = el('div', 'ctas');
      a.append(
        link('btn gold', 'https://web.bwalletx.com/names', 'Open your Names'),
        link('btn ghost', `https://whatsonchain.com/tx/${encodeURIComponent(txid)}`, 'See the transaction'),
      );
      c.append(a);
      return;
    } catch (e) {
      st.className = 'res-status err';
      if (e && e.message === 'load') st.textContent = 'Couldn’t load the buy step. Check your connection and try again.';
      else if (e && e.fromWallet && cancelled(e)) st.textContent = 'Cancelled in bWalletX. Nothing was spent.';
      else st.textContent = String((e && e.message) || 'The purchase didn’t go through. Nothing was spent.');
    } finally {
      if (b.isConnected) {
        b.disabled = false;
        b.textContent = 'Buy now';
      }
    }
  };

  // ---------- your names (connected wallet) ----------
  const mine = $('#mine');
  const mineList = $('#mine-list');
  const mineBtn = $('#mine-btn');
  const showMine = (on) => {
    if (mine) mine.hidden = !on;
    if (!on && mineList) mineList.replaceChildren();
  };
  if (mine && mineBtn && mineList) {
    // Asking the wallet for its names can raise a permission sheet, so it waits for a click.
    mineBtn.addEventListener('click', async () => {
      const w = window.bwxWallet || (window.bwxGetWallet && (await window.bwxGetWallet()));
      if (!w) return;
      mineBtn.disabled = true;
      mineList.replaceChildren(el('p', 'res-wait', 'Asking bWalletX…'));
      try {
        const r = await w.listOutputs({ basket: 'opns', includeTags: true, includeCustomInstructions: true, limit: 1000 });
        const names = new Map();
        for (const o of (r && r.outputs) || []) {
          let n = ((o.tags || []).find((t) => t.startsWith('name:')) || '').slice(5);
          if (!n && o.customInstructions) {
            try {
              n = JSON.parse(o.customInstructions).name || '';
            } catch {}
          }
          n = clean(n);
          if (!NAME_RE.test(n)) continue;
          names.set(n, names.get(n) || (o.tags || []).some((t) => t.startsWith('ordlock')));
        }
        mineList.replaceChildren();
        if (!names.size) {
          mineList.append(el('p', 'res-wait', 'No names in this wallet yet. Search for one above.'));
          return;
        }
        const wrap = el('div', 'chips');
        for (const [n, listed] of [...names].sort((x, y) => x[0].localeCompare(y[0]))) {
          const chip = link('chip', 'https://web.bwalletx.com/names', listed ? `${n} · for sale` : n);
          wrap.append(chip);
        }
        mineList.append(el('p', 'sugg-h', `${names.size} name${names.size === 1 ? '' : 's'}`), wrap);
      } catch (e) {
        mineList.replaceChildren(
          el('p', 'res-wait', cancelled(e) ? 'Cancelled in bWalletX.' : 'bWalletX didn’t share your names. Open them in bWalletX instead.'),
        );
      } finally {
        mineBtn.disabled = false;
      }
    });
    document.addEventListener('bwalletx:connected', () => showMine(true));
    document.addEventListener('bwalletx:disconnected', () => showMine(false));
    if (window.bwxWallet) showMine(true);
  }

  // ---------- recently listed ----------
  const rail = $('#forsale');
  if (rail) {
    Promise.all([listingsFor('', 200), rateReady, premiumReady])
      .then(async ([rows]) => {
        const seen = new Set();
        const cands = rows.filter((l) => NAME_RE.test(l.name) && !seen.has(l.name) && seen.add(l.name));
        // Show only registered names: check origins a few at a time, stop at 12.
        const items = [];
        for (let i = 0; i < cands.length && items.length < 12 && i < 120; i += 8) {
          const batch = cands.slice(i, i + 8);
          const ok = await Promise.all(batch.map(isRealListing));
          batch.forEach((l, k) => ok[k] && items.length < 12 && items.push(l));
        }
        if (!items.length) {
          rail.replaceChildren(el('p', 'res-wait', 'No registered names are listed right now. Search for a name above.'));
          return;
        }
        rail.replaceChildren();
        for (const l of items) {
          const a = link('sale', `/?q=${encodeURIComponent(l.name)}#find`);
          a.addEventListener('click', (ev) => {
            ev.preventDefault();
            search(l.name);
            $('#find').scrollIntoView({ behavior: 'smooth', block: 'start' });
          });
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
