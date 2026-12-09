// Ticket planner: the "Ticket planner" tab of an event page whose event has
// side events (events/side/<slug>.toml). build.py inlines this file and the
// side-event data into the page; template.html calls window.Planner.
//
// A plan is a list of items (side events, main events, on-demand runs and
// custom blocks) with a win rate. Each item counts in both scenarios ("I make
// Day 2" / "I don't") or in only one, so a player can plan backups for the day
// a main event would otherwise take. Plans live in the URL (#tab=plan&s=…) and
// in localStorage, and export to Google Sheets as rows with live formulas.
(() => {
const SIDE = JSON.parse(document.getElementById('side-data').textContent);
const SLUG = SIDE.slug;
const EV = Object.fromEntries(SIDE.side.map(e => [e.id, e]));
const DAYS = ['fri', 'sat', 'sun'];
const DAY_LABEL = Object.fromEntries(DAYS.map(d => [d, new Date(SIDE.dates[d] + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })]));
const DAY_SHORT = { fri: 'Fri', sat: 'Sat', sun: 'Sun', od: 'On demand' };
const BADGES = SIDE.badge || [];
const T0 = 8 * 60, T1 = 23 * 60;  // timeline range, minutes after midnight

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const t2m = t => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
const m2t = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.round(m % 60)).padStart(2, '0')}`;
const clock = m => { const h = Math.floor(m / 60) % 24, mm = Math.round(m % 60); return `${h % 12 || 12}${mm ? ':' + String(mm).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`; };
const n0 = x => Math.round(x).toLocaleString();
const money = x => '$' + (Math.round(x * 100) / 100).toLocaleString(undefined, { minimumFractionDigits: x % 1 ? 2 : 0, maximumFractionDigits: 2 });
const hrs = h => { const m = Math.round(h * 60); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ' ' + (m % 60) + 'm' : ''}`; };

// ---- state ------------------------------------------------------------------
const blank = () => ({ p: 50, sc: 'n', badge: BADGES[0]?.id || '', items: [] });
let st = blank();

// Share code: base64url of a compact JSON array. Items are arrays with
// trailing defaults dropped, so a typical weekend is a couple hundred chars.
function encode(s) {
  const items = s.items.map(it => {
    const a = [it.id, it.w ?? '', it.when || 'a', it.day || '', it.t || '', it.n || 1, it.pl ?? -1];
    if (it.id === 'c') a.push(it.name || '', it.hours || 0, it.cost || 0, it.tix || 0);
    const dflt = [null, '', 'a', '', '', 1, -1];
    if (it.id !== 'c') while (a.length > 1 && a[a.length - 1] === dflt[a.length - 1]) a.pop();
    return a;
  });
  const json = JSON.stringify([1, s.p, s.sc, s.badge, items]);
  return btoa(String.fromCharCode(...new TextEncoder().encode(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function decode(code) {
  try {
    const bin = atob(code.replace(/-/g, '+').replace(/_/g, '/'));
    const [v, p, sc, badge, items] = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))));
    if (v !== 1) return null;
    return {
      p: Math.max(0, Math.min(100, +p || 0)), sc: sc === 'y' ? 'y' : 'n', badge: BADGES.some(b => b.id === badge) ? badge : '',
      items: items.filter(a => a[0] === 'c' || EV[a[0]]).map(a => ({
        id: a[0], w: a[1] === '' || a[1] == null ? null : +a[1], when: ['a', 'y', 'n'].includes(a[2]) ? a[2] : 'a',
        day: a[3] || '', t: a[4] || '', n: Math.max(1, +a[5] || 1), pl: a[6] == null ? -1 : +a[6],
        ...(a[0] === 'c' ? { name: String(a[7] || 'Custom'), hours: +a[8] || 0, cost: +a[9] || 0, tix: +a[10] || 0 } : {}),
      })),
    };
  } catch { return null; }
}
const KEY = `planner:${SLUG}`;
const save = () => { try { localStorage.setItem(KEY, encode(st)); } catch {} };
let lastCode = '';
function fromHash(code) {
  if (code && code !== lastCode) { const s = decode(code); if (s) { st = s; lastCode = code; save(); } }
}
(() => {  // first load: the URL wins, then this browser's last plan
  const h = new URLSearchParams(location.hash.slice(1)).get('s');
  if (h) return fromHash(h);
  try { const s = decode(localStorage.getItem(KEY) || ''); if (s) st = s; } catch {}
})();

// ---- maths ------------------------------------------------------------------
const perPlayer = e => e.cost / (e.team || 1);
const hasPay = e => !!(e.part || e.win || e.loss);
// Expected wins, losses and rounds played at win rate q, or for a set record.
function record(e, q, w) {
  const R = e.rounds || 1;
  if (!e.win && !e.loss) return { W: 0, L: 0, played: R };
  if (e.elim) {
    if (w != null) return { W: w, L: w < R ? 1 : 0, played: Math.min(R, w + 1) };
    let W = 0, played = 0;
    for (let i = 1; i <= R; i++) { W += q ** i; played += q ** (i - 1); }
    return { W, L: 1 - q ** R, played };
  }
  if (w != null) return { W: w, L: R - w, played: R };
  return { W: R * q, L: R * (1 - q), played: R };
}
function runOf(e, q, w) {
  const r = record(e, q, w);
  const tix = (e.part || 0) + r.W * (e.win || 0) + r.L * (e.loss || 0);
  const setup = e.setup || 0;
  const hours = e.elim ? setup + (e.hours - setup) * r.played / (e.rounds || 1) : e.hours;
  return { ...r, tix, hours };
}
const advancing = it => !!EV[it.id]?.day2;
const scenarioMatters = () => st.items.some(advancing);
const active = (it, sc) => !scenarioMatters() || advancing(it) || it.when === 'a' || it.when === sc;

// One item in one scenario: cost, tix (expected, floor, ceiling), hours and blocks.
function calc(it, sc) {
  const q = st.p / 100;
  if (it.id === 'c') {
    const start = t2m(it.t || '12:00');
    return { name: it.name || 'Custom', cost: +it.cost || 0, tix: +it.tix || 0, lo: +it.tix || 0, hi: +it.tix || 0, hours: +it.hours || 0, packs: 0,
      blocks: [{ day: it.day || 'sat', s: start, e: start + (+it.hours || 0) * 60, label: it.name || 'Custom' }], extra: [] };
  }
  const e = EV[it.id], n = e.day === 'od' ? Math.max(1, it.n || 1) : 1;
  const run = runOf(e, q, it.w), lo = runOf(e, 0, null), hi = runOf(e, 1, null);
  const out = { name: e.name, e, cost: perPlayer(e) * n, tix: run.tix * n, lo: lo.tix * n, hi: hi.tix * n, hours: run.hours * n, packs: (e.packs || 0) * n, blocks: [], extra: [] };
  const day = e.day === 'od' ? (it.day || 'sat') : e.day;
  const start = t2m(e.day === 'od' ? (it.t || odHours(e, day)[0]) : e.time);
  out.blocks.push({ day, s: start, e: start + run.hours * n * 60, label: e.name + (n > 1 ? ` ×${n}` : '') });
  if (e.day2 && sc === 'y') {
    const s2 = t2m(e.day2.time);
    out.blocks.push({ day: e.day2.day, s: s2, e: s2 + e.day2.hours * 60, label: `${e.name}: ${e.day2.label || 'Day 2'}`, d2: true });
    out.hours += e.day2.hours;
    const bonus = (e.day2_tix || 0) + (e.place && it.pl >= 0 && e.place[it.pl] ? e.place[it.pl][1] : 0);
    out.tix += bonus; out.lo += bonus; out.hi += bonus;
    if (e.day2_tix) out.extra.push(`+${n0(e.day2_tix)} for ${e.day2.label || 'Day 2'}`);
    if (e.place && it.pl >= 0 && e.place[it.pl]) out.extra.push(`+${n0(e.place[it.pl][1])} for ${e.place[it.pl][0]}`);
  }
  return out;
}
const odHours = (e, day) => ((SIDE.on_demand || {})[e.window || 'quick'] || {})[day] || ['10:00', '17:00'];

function plan(sc) {
  const rows = st.items.map((it, i) => ({ it, i, on: active(it, sc), ...calc(it, sc) }));
  const on = rows.filter(r => r.on);
  const badge = BADGES.find(b => b.id === st.badge);
  // Overlaps between this scenario's blocks.
  const blocks = on.flatMap(r => r.blocks.map(b => ({ ...b, r })));
  for (const r of rows) r.clash = [];
  for (let a = 0; a < blocks.length; a++) for (let b = a + 1; b < blocks.length; b++) {
    const x = blocks[a], y = blocks[b];
    if (x.r !== y.r && x.day === y.day && x.s < y.e && y.s < x.e) { x.r.clash.push(y.label); y.r.clash.push(x.label); }
  }
  for (const r of on) {
    const e = r.e;
    if (e?.day === 'od') {
      const [o, c] = odHours(e, r.blocks[0].day).map(t2m);
      if (r.blocks[0].s < o || r.blocks[0].e > c) r.outside = `On Demand for this event runs ${clock(o)}–${clock(c)} on ${DAY_SHORT[r.blocks[0].day]}`;
    }
  }
  const sum = k => on.reduce((a, r) => a + r[k], 0);
  const tot = { cost: sum('cost') + (badge?.cost || 0), tix: sum('tix') + (badge?.tix || 0), lo: sum('lo') + (badge?.tix || 0),
    hi: sum('hi') + (badge?.tix || 0), hours: sum('hours'), packs: sum('packs'), n: on.length };
  return { rows, on, blocks, tot, badge };
}

// ---- views ------------------------------------------------------------------
const recLabel = (e, w) => {
  const R = e.rounds || 1;
  if (e.elim) return w >= R ? `${R}-0 (win it all)` : `${w}-1 (out in round ${w + 1})`;
  return `${w}-${R - w}`;
};
function recordSelect(it, e, i) {
  if (!e || !(e.win || e.loss)) return '';
  const R = e.rounds || 1;
  const opts = [`<option value="">Expected at ${st.p}%</option>`];
  for (let w = 0; w <= R; w++) opts.push(`<option value="${w}"${it.w === w ? ' selected' : ''}>${recLabel(e, w)}</option>`);
  return `<label class="pl-f">Record <select data-pk="w" data-i="${i}">${opts.join('')}</select></label>`;
}
function whenSelect(it, i) {
  if (!scenarioMatters() || advancing(it)) return '';
  const o = [['a', 'Both scenarios'], ['y', 'Only if I advance'], ['n', 'Only if I don\'t advance']];
  return `<label class="pl-f">Counts <select data-pk="when" data-i="${i}">${o.map(([v, l]) => `<option value="${v}"${it.when === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`;
}
const daySelect = (it, i, withOd) => `<select data-pk="day" data-i="${i}">${DAYS.map(d => `<option value="${d}"${(it.day || 'sat') === d ? ' selected' : ''}>${DAY_SHORT[d]}</option>`).join('')}</select>`;

function rowHTML(r) {
  const { it, i, e } = r;
  const b = r.blocks[0];
  const when = `${DAY_SHORT[b.day]} ${clock(b.s)}–${clock(b.e)}`;
  const tags = [];
  if (e?.kind === 'main') tags.push('<span class="pl-tag main">Main</span>');
  if (e?.day === 'od') tags.push('<span class="pl-tag od">On demand</span>');
  if (e?.team) tags.push(`<span class="pl-tag">Team of ${e.team}</span>`);
  if (it.id === 'c') tags.push('<span class="pl-tag">Custom</span>');
  if (scenarioMatters() && !advancing(it) && it.when !== 'a') tags.push(`<span class="pl-tag sc">${it.when === 'y' ? 'If I advance' : 'Backup'}</span>`);
  const ctrls = [];
  if (it.id === 'c') {
    ctrls.push(`<label class="pl-f pl-grow">Name <input data-pk="name" data-i="${i}" value="${esc(it.name)}"></label>`,
      `<label class="pl-f">Day ${daySelect(it, i)}</label>`,
      `<label class="pl-f">Start <input type="time" data-pk="t" data-i="${i}" value="${esc(it.t || '12:00')}"></label>`,
      `<label class="pl-f">Hours <input type="number" min="0" step="0.25" data-pk="hours" data-i="${i}" value="${+it.hours || 0}"></label>`,
      `<label class="pl-f">Cost $ <input type="number" min="0" step="1" data-pk="cost" data-i="${i}" value="${+it.cost || 0}"></label>`,
      `<label class="pl-f">Prize Tix <input type="number" step="100" data-pk="tix" data-i="${i}" value="${+it.tix || 0}"></label>`);
  } else {
    if (e.day === 'od') {
      const [o] = odHours(e, it.day || 'sat');
      ctrls.push(`<label class="pl-f">Day ${daySelect(it, i)}</label>`,
        `<label class="pl-f">Start <input type="time" step="900" data-pk="t" data-i="${i}" value="${esc(it.t || o)}"></label>`,
        `<label class="pl-f">Runs <input type="number" min="1" max="30" data-pk="n" data-i="${i}" value="${it.n || 1}"></label>`);
    }
    ctrls.push(recordSelect(it, e, i));
    if (e.place && st.sc === 'y') ctrls.push(`<label class="pl-f">Top 8 finish <select data-pk="pl" data-i="${i}"><option value="-1">Not counted</option>${e.place.map(([l, t], k) => `<option value="${k}"${it.pl === k ? ' selected' : ''}>${esc(l)} (+${n0(t)})</option>`).join('')}</select></label>`);
  }
  ctrls.push(whenSelect(it, i));
  const notes = [...(e?.prizes || []), ...r.extra];
  const warn = [r.clash.length ? `Overlaps ${[...new Set(r.clash)].map(esc).join(', ')}` : '', r.outside ? esc(r.outside) : ''].filter(Boolean);
  const hub = e && 'playhub' in e ? (e.playhub ? `<a href="${esc(e.playhub)}" target="_blank" rel="noopener">Play Hub ↗</a>` : '<span class="pl-muted">Play Hub link coming</span>') : '';
  return `<div class="pl-row${r.on ? '' : ' off'}${warn.length && r.on ? ' warn' : ''}">
    <div class="pl-head">
      <div class="pl-name"><b>${esc(r.name)}</b> ${tags.join(' ')}<div class="pl-when">${when}${r.blocks[1] ? ` · ${esc(r.blocks[1].label.split(': ').pop())} ${DAY_SHORT[r.blocks[1].day]} ${clock(r.blocks[1].s)}` : ''}${hub ? ' · ' + hub : ''}</div></div>
      <div class="pl-nums"><span><small>Cost</small>${money(r.cost)}</span><span><small>Prize Tix</small>${n0(r.tix)}</span>
        <span><small>Tix/$</small>${r.cost ? n0(r.tix / r.cost) : '–'}</span><span><small>Tix/hr</small>${r.hours && r.tix ? n0(r.tix / r.hours) : '–'}</span></div>
      <button class="pl-x" data-pa="rm" data-i="${i}" aria-label="Remove ${esc(r.name)}">×</button>
    </div>
    <div class="pl-ctrls">${ctrls.join('')}</div>
    ${notes.length ? `<div class="pl-note">${notes.map(esc).join(' · ')}</div>` : ''}
    ${r.on && warn.length ? `<div class="pl-warn">⚠ ${warn.join(' · ')}</div>` : ''}
    ${!r.on ? `<div class="pl-note">Not in this scenario.</div>` : ''}
  </div>`;
}

function timeline(P) {
  const pct = m => ((Math.max(T0, Math.min(T1, m)) - T0) / (T1 - T0) * 100).toFixed(2);
  const ticks = []; for (let h = T0 / 60; h <= T1 / 60; h += 2) ticks.push(`<span style="left:${pct(h * 60)}%">${clock(h * 60).replace(':00', '')}</span>`);
  const rows = DAYS.map(d => {
    const bs = P.blocks.filter(b => b.day === d).sort((a, b) => a.s - b.s);
    const lanes = [];
    for (const b of bs) { let l = lanes.findIndex(end => end <= b.s); if (l < 0) { l = lanes.length; lanes.push(0); } lanes[l] = b.e; b.lane = l; }
    const nl = Math.max(1, lanes.length);
    const q = SIDE.on_demand?.quick?.[d];
    const od = q ? `<div class="pl-odband" style="left:${pct(t2m(q[0]))}%;width:${pct(t2m(q[1])) - pct(t2m(q[0]))}%" title="On Demand hours (Pack Rush, Coconut)"></div>` : '';
    return `<div class="pl-day"><div class="pl-dl">${esc(DAY_LABEL[d])}</div><div class="pl-track" style="height:${nl * 30 + 6}px">${od}${bs.map(b => {
      const k = b.r.e?.kind === 'main' ? 'main' : b.r.e?.day === 'od' ? 'od' : b.r.it.id === 'c' ? 'custom' : /Limited/.test(b.r.e?.format) ? 'lim' : 'con';
      return `<div class="pl-blk ${k}${b.r.clash.length ? ' clash' : ''}" style="left:${pct(b.s)}%;width:calc(${pct(b.e) - pct(b.s)}% - 2px);top:${b.lane * 30 + 3}px" title="${esc(b.label)} · ${clock(b.s)}–${clock(b.e)}">${esc(b.label)}</div>`;
    }).join('')}</div></div>`;
  }).join('');
  return `<div class="card pl-tl"><div class="pl-scroll"><div class="pl-tlin"><div class="pl-ticks">${ticks.join('')}</div>${rows}</div></div>
    <p class="note" style="margin:8px 12px 10px">Shaded: On Demand hours. Red outline: overlapping events. Lengths are expected times; single-elimination events end early when you lose.</p></div>`;
}

function stat(l, v, s) { return `<div class="stat"><div class="l">${l}</div><div class="v">${v}</div>${s ? `<div class="pl-muted" style="font-size:.75rem">${s}</div>` : ''}</div>`; }
function summary(P) {
  const t = P.tot;
  return `<div class="stats pl-stats">
    ${stat('Prize Tix', n0(t.tix), `floor ${n0(t.lo)} · max ${n0(t.hi)}`)}
    ${stat('Cost', money(t.cost), P.badge ? `incl. ${esc(P.badge.name.toLowerCase())}` : '')}
    ${stat('Tix per $', t.cost ? n0(t.tix / t.cost) : '–')}
    ${stat('Hours playing', hrs(t.hours), t.hours ? `${n0(t.tix / t.hours)} tix/hr` : '')}
    ${stat('Packs opened', n0(t.packs), 'in event entries')}
    ${stat('Prize wall', `≈ ${n0(t.tix / 600)} packs`, 'at 600 tix a Hyperia City pack')}
  </div>`;
}

// The event browser: every event with its value at the current win rate.
const ui = { day: 'all', fmt: 'all', sort: 'time', fits: false, open: true };
function browser(P) {
  const q = st.p / 100;
  const busy = P.blocks;
  let list = SIDE.side.map(e => {
    const run = runOf(e, q, null), lo = runOf(e, 0, null), hi = runOf(e, 1, null);
    const day = e.day, s = e.day === 'od' ? null : t2m(e.time), end = s == null ? null : s + run.hours * 60;
    const fits = s == null || !busy.some(b => b.day === day && b.s < end && s < b.e);
    const cost = perPlayer(e);
    return { e, run, lo, hi, cost, s, end, fits, tpd: cost ? run.tix / cost : 0, tph: run.hours ? run.tix / run.hours : 0 };
  });
  const added = new Set(st.items.map(it => it.id));
  list = list.filter(x => (ui.day === 'all' || (ui.day === 'main' ? x.e.kind === 'main' : x.e.day === ui.day && x.e.kind !== 'main'))
    && (ui.fmt === 'all' || (ui.fmt === 'team' ? x.e.team : (x.e.format || '').includes(ui.fmt)))
    && (!ui.fits || x.fits));
  const order = { time: (a, b) => (DAYS.concat('od').indexOf(a.e.day) - DAYS.concat('od').indexOf(b.e.day)) || (a.s ?? 0) - (b.s ?? 0),
    tpd: (a, b) => b.tpd - a.tpd, tph: (a, b) => b.tph - a.tph, tix: (a, b) => b.run.tix - a.run.tix, cost: (a, b) => a.cost - b.cost };
  list.sort(order[ui.sort] || order.time);
  const sel = (k, opts) => `<select data-pu="${k}">${opts.map(([v, l]) => `<option value="${v}"${ui[k] === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
  const rows = list.map(x => {
    const e = x.e, pay = [e.part ? `${n0(e.part)} to play` : '', e.win ? `${n0(e.win)}/win` : '', e.loss ? `${n0(e.loss)}/loss` : '', e.day2_tix ? `${n0(e.day2_tix)} for Day 2` : ''].filter(Boolean).join(' · ') || '—';
    const when = e.day === 'od' ? 'On demand' : `${DAY_SHORT[e.day]} ${clock(x.s)}`;
    return `<tr class="${x.fits ? '' : 'pl-busy'}">
      <td>${when}${e.day !== 'od' ? `<br><small class="pl-muted">to ~${clock(x.end)}</small>` : ''}</td>
      <td class="pl-wrap"><b>${esc(e.name)}</b><br><small class="pl-muted">${esc([e.format, e.rounds ? `${e.rounds} ${e.elim ? 'single-elim ' : ''}rd${e.rounds > 1 ? 's' : ''}${e.bo ? ' Bo' + e.bo : ''}` : '', e.team ? `team of ${e.team}` : '', e.packs ? `${e.packs} packs` : ''].filter(Boolean).join(' · '))}</small></td>
      <td class="num">${e.kind === 'main' ? '<small class="pl-muted">badge</small>' : money(x.cost)}${e.team ? `<br><small class="pl-muted">${money(e.cost)}/team</small>` : ''}</td>
      <td class="pl-wrap"><small>${pay}</small></td>
      <td class="num">${n0(x.run.tix)}<br><small class="pl-muted">${n0(x.lo.tix)}–${n0(x.hi.tix)}</small></td>
      <td class="num">${x.cost ? n0(x.tpd) : '–'}</td>
      <td class="num">${x.tph ? n0(x.tph) : '–'}</td>
      <td><button class="pl-add" data-pa="add" data-id="${e.id}">${added.has(e.id) && e.day !== 'od' ? 'Added' : '+ Add'}</button></td></tr>`;
  }).join('');
  return `<div class="pl-filters">
      <label class="pl-f">Day ${sel('day', [['all', 'All'], ['main', 'Main events'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday'], ['od', 'On demand']])}</label>
      <label class="pl-f">Format ${sel('fmt', [['all', 'All'], ['Constructed', 'Constructed'], ['Limited', 'Limited'], ['team', 'Team'], ['Coconut', 'Coconut']])}</label>
      <label class="pl-f">Sort ${sel('sort', [['time', 'Start time'], ['tpd', 'Tix per $'], ['tph', 'Tix per hour'], ['tix', 'Most tix'], ['cost', 'Cheapest']])}</label>
      <label class="pl-chk"><input type="checkbox" data-pu="fits"${ui.fits ? ' checked' : ''}> Only events that fit around my plan${scenarioMatters() ? ` (${st.sc === 'y' ? 'if I advance' : 'if I don\'t advance'})` : ''}</label>
    </div>
    <p class="note">Prize Tix are expected values at a ${st.p}% win rate, with the 0-win floor and undefeated ceiling underneath. Team entries are split per player; prizes are per player.</p>
    <div class="card scroll"><table class="pl-table"><thead><tr><th>When</th><th>Event</th><th class="num">Cost</th><th>Payout</th><th class="num">Tix</th><th class="num">Tix/$</th><th class="num">Tix/hr</th><th></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="8" class="empty">No events match.</td></tr>'}</tbody></table></div>`;
}

function view() {
  const P = plan(st.sc), other = scenarioMatters() ? plan(st.sc === 'y' ? 'n' : 'y') : null;
  const scen = scenarioMatters() ? `<div class="pl-scen" role="group" aria-label="Scenario">
      <button class="pill" data-pa="sc" data-v="y" aria-pressed="${st.sc === 'y'}">If I make Day 2 / top cut</button>
      <button class="pill" data-pa="sc" data-v="n" aria-pressed="${st.sc === 'n'}">If I don't</button>
      <span class="pl-muted" style="font-size:.84rem">Other scenario: ${n0(other.tot.tix)} tix for ${money(other.tot.cost)}</span></div>` : '';
  const sorted = P.rows.slice().sort((a, b) => (DAYS.indexOf(a.blocks[0].day) - DAYS.indexOf(b.blocks[0].day)) || a.blocks[0].s - b.blocks[0].s);
  const code = encode(st);
  const link = `${location.origin}${location.pathname}#tab=plan&s=${code}`;
  return `<div class="planner">
  <p class="note pl-intro">Build your DLC weekend and see what it pays in Prize Tix. Add your main event, then pick backups for the day you'd lose if you don't make Day 2. Plans save in this browser; share or bookmark the link to rebuild one anywhere.</p>
  <div class="card pad pl-top">
    <label class="pl-f">Win rate <input type="range" min="0" max="100" step="5" value="${st.p}" data-pk="p" aria-label="Win rate"> <b id="pl-p">${st.p}%</b></label>
    <label class="pl-f">Badge <select data-pk="badge"><option value="">Not counted</option>${BADGES.map(b => `<option value="${b.id}"${st.badge === b.id ? ' selected' : ''}>${esc(b.name)} (${money(b.cost)}${b.tix ? `, ${n0(b.tix)} tix` : ''})</option>`).join('')}</select></label>
    ${scen}
  </div>
  ${summary(P)}
  ${st.items.length ? timeline(P) : ''}
  <h3 class="pl-h">My schedule</h3>
  ${sorted.length ? sorted.map(rowHTML).join('') : '<div class="card"><p class="empty">Nothing yet. Add events from the list below: your main event first, then side events and On Demand runs.</p></div>'}
  <div class="pl-actions">
    <button class="pill" data-pa="custom">+ Custom block</button>
    <button class="pill" data-pa="sheet">Copy for Google Sheets</button>
    <button class="pill" data-pa="csv">Download CSV</button>
    <a class="pill" href="https://sheets.new" target="_blank" rel="noopener">New Google Sheet ↗</a>
    ${st.items.length ? '<button class="pill" data-pa="clear">Clear plan</button>' : ''}
    <span class="pl-muted" id="pl-msg" role="status"></span>
  </div>
  <div class="pl-share"><label class="pl-f pl-grow">Link to this plan <input readonly value="${esc(link)}" id="pl-link"></label><button class="pill" data-pa="copy">Copy link</button></div>
  <h3 class="pl-h">Events</h3>
  ${browser(P)}
  <details class="card pad pl-more"><summary>Prize wall</summary>
    <table class="pl-table"><tbody>${(SIDE.prize_wall || []).map(([n, t]) => `<tr><td>${esc(n)}</td><td class="num">${n0(t)}</td></tr>`).join('')}</tbody></table>
    <p class="note">Prize Tix are valid at this event only. Trading tix is allowed; buying and selling is not.</p></details>
  <details class="card pad pl-more"><summary>Sources and assumptions</summary><ul class="note">
    <li>Side events and payouts: <a href="${esc(SIDE.source)}" target="_blank" rel="noopener">Pastimes side event schedule</a>, checked ${esc(SIDE.checked)}. Main events, badges, On Demand hours and the prize wall: <a href="${esc(SIDE.main_page)}" target="_blank" rel="noopener">Pastimes event page</a>.</li>
    <li>Lengths are the middle of Pastimes' listed duration. Main event lengths are estimates (about 80 minutes a round with breaks).</li>
    <li>Expected Prize Tix assume the same win rate every round. Single-elimination events stop at your first loss, so they pay and last less on average.</li>
    <li>Main events pay Prize Tix only for making Day 2 (10,000 and a playmat). Youth divisions pay per round; their round count depends on enrollment (6 assumed).</li>
    <li>"Make Day 2 / top cut" applies to every main event, youth division and CCQ in your plan at once.</li>
    <li>Coconut pods pay 1,200 Prize Tix to each player; Pastimes lists them as an hour, but fast pods finish sooner. Shorten a run with a custom block if yours are quicker.</li>
    <li>Schedule, prizes and On Demand availability can change, and On Demand may pause for scheduled events.</li></ul></details>
</div>`;
}

// ---- export -----------------------------------------------------------------
function sheetRows() {
  const P = plan(st.sc);
  const head = ['Day', 'Start', 'End', 'Event', 'Runs', 'Cost per run', 'Rounds', 'Wins per run', 'Losses per run', 'Participation', 'Per win', 'Per loss', 'Bonus tix', 'Prize Tix', 'Cost', 'Hours', 'Tix per $', 'Tix per hour', 'Notes'];
  const out = [head];
  const q = st.p / 100;
  const rows = P.on.slice().sort((a, b) => (DAYS.indexOf(a.blocks[0].day) - DAYS.indexOf(b.blocks[0].day)) || a.blocks[0].s - b.blocks[0].s);
  const add = (cells) => { const r = out.length + 1; out.push(cells.map(c => typeof c === 'function' ? c(r) : c)); };
  const f = { tix: r => `=E${r}*(J${r}+H${r}*K${r}+I${r}*L${r})+M${r}`, cost: r => `=E${r}*F${r}`, tpd: r => `=IF(O${r}>0,N${r}/O${r},"")`, tph: r => `=IF(P${r}>0,N${r}/P${r},"")` };
  if (P.badge) add(['', '', '', P.badge.name, 1, P.badge.cost, 0, 0, 0, P.badge.tix, 0, 0, 0, f.tix, f.cost, 0, f.tpd, '', P.badge.note || '']);
  for (const r of rows) {
    const b = r.blocks[0];
    if (r.it.id === 'c') { add([DAY_SHORT[b.day], clock(b.s), clock(b.e), r.name, 1, r.cost, 0, 0, 0, r.tix, 0, 0, 0, f.tix, f.cost, r.hours, f.tpd, f.tph, 'Custom']); continue; }
    const e = r.e, n = e.day === 'od' ? Math.max(1, r.it.n || 1) : 1, run = runOf(e, q, r.it.w);
    const bonus = r.tix - run.tix * n;
    const rec = r.it.w != null ? recLabel(e, r.it.w) : `expected at ${st.p}%`;
    add([DAY_SHORT[b.day], clock(b.s), clock(b.e), e.name, n, +perPlayer(e).toFixed(2), e.rounds || 1, +run.W.toFixed(3), +run.L.toFixed(3), e.part || 0, e.win || 0, e.loss || 0, bonus, f.tix, f.cost, +(r.hours).toFixed(2), f.tpd, f.tph,
      [rec, ...r.extra, ...(e.prizes || [])].join('; ')]);
    for (const b2 of r.blocks.slice(1)) add([DAY_SHORT[b2.day], clock(b2.s), clock(b2.e), b2.label, 0, 0, 0, 0, 0, 0, 0, 0, 0, '', '', '', '', '', 'Hours counted on the row above']);
  }
  const last = out.length;
  add(['', '', '', `Total (${scenarioMatters() ? (st.sc === 'y' ? 'if I make Day 2' : 'if I don\'t make Day 2') + ', ' : ''}${st.p}% win rate)`, '', '', '', '', '', '', '', '', '',
    `=SUM(N2:N${last})`, `=SUM(O2:O${last})`, `=SUM(P2:P${last})`, r => `=IF(O${r}>0,N${r}/O${r},"")`, r => `=IF(P${r}>0,N${r}/P${r},"")`, `Plan: ${location.origin}${location.pathname}#tab=plan&s=${encode(st)}`]);
  return out;
}
const tsv = rows => rows.map(r => r.map(c => String(c).replace(/[\t\n]/g, ' ')).join('\t')).join('\n');
const csv = rows => rows.map(r => r.map(c => { const s = String(c); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n');
async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); say(msg); }
  catch { say('Couldn\'t copy automatically. Select the text and copy it.'); }
}
const say = m => { const el = document.getElementById('pl-msg'); if (el) { el.textContent = m; clearTimeout(say.t); say.t = setTimeout(() => { el.textContent = ''; }, 6000); } };

// ---- events -----------------------------------------------------------------
const changed = () => { save(); lastCode = encode(st); Planner.onChange?.(); };
function addEvent(id) {
  const e = EV[id];
  const it = { id, w: null, when: 'a', day: '', t: '', n: 1, pl: -1 };
  if (e.day === 'od') {
    // The first day it would fit, starting from Friday, at that day's opening.
    const P = plan(st.sc);
    it.day = DAYS.find(d => !P.blocks.some(b => b.day === d && b.s < 17 * 60 && b.e > 12 * 60)) || 'sat';
    it.t = odHours(e, it.day)[0];
  }
  if (st.items.some(advancing) && !e.day2) {
    // Anything during a Day 2 is a backup for not advancing.
    const day = e.day === 'od' ? it.day : e.day, s = t2m(e.day === 'od' ? it.t : e.time), end = s + e.hours * 60;
    const d2 = plan('y').blocks.filter(b => b.d2);
    if (d2.some(b => b.day === day && b.s < end && s < b.e)) it.when = 'n';
  }
  st.items.push(it);
  if (e.day2 && st.items.filter(advancing).length === 1) st.sc = 'n';
  changed();
  say(`Added ${e.name}${it.when === 'n' ? ' as a backup if you don\'t advance' : ''}.`);
}
document.addEventListener('click', ev => {
  const t = ev.target.closest('.planner [data-pa]');
  if (!t) return;
  const a = t.dataset.pa, i = +t.dataset.i;
  if (a === 'add') return addEvent(t.dataset.id);
  if (a === 'rm') { st.items.splice(i, 1); return changed(); }
  if (a === 'sc') { st.sc = t.dataset.v; return changed(); }
  if (a === 'custom') { st.items.push({ id: 'c', name: 'Custom', day: 'sat', t: '12:00', hours: 1, cost: 0, tix: 0, when: 'a', n: 1, pl: -1, w: null }); return changed(); }
  if (a === 'clear') { if (confirm('Clear this plan?')) { st = { ...blank(), badge: st.badge, p: st.p }; changed(); } return; }
  if (a === 'copy') return copy(document.getElementById('pl-link').value, 'Link copied.');
  if (a === 'sheet') return copy(tsv(sheetRows()), 'Copied. Paste into cell A1 of a Google Sheet; totals and ratios are live formulas.');
  if (a === 'csv') {
    const url = URL.createObjectURL(new Blob([csv(sheetRows())], { type: 'text/csv' }));
    const l = Object.assign(document.createElement('a'), { href: url, download: `${SLUG}-plan.csv` });
    document.body.append(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
});
document.addEventListener('input', ev => {
  const t = ev.target;
  if (t.closest?.('.planner') && t.dataset.pk === 'p') { const b = document.getElementById('pl-p'); if (b) b.textContent = t.value + '%'; }
});
document.addEventListener('change', ev => {
  const t = ev.target;
  if (!t.closest?.('.planner')) return;
  if (t.dataset.pu) { ui[t.dataset.pu] = t.type === 'checkbox' ? t.checked : t.value; return Planner.onChange?.(); }
  const k = t.dataset.pk; if (!k) return;
  if (k === 'p') st.p = +t.value;
  else if (k === 'badge') st.badge = t.value;
  else {
    const it = st.items[+t.dataset.i]; if (!it) return;
    const v = t.value;
    if (k === 'w') it.w = v === '' ? null : +v;
    else if (k === 'pl' || k === 'n' || k === 'hours' || k === 'cost' || k === 'tix') it[k] = k === 'n' ? Math.max(1, +v || 1) : +v || 0;
    else it[k] = v;
  }
  changed();
});

const Planner = window.Planner = { view, fromHash, code: () => encode(st), onChange: null };
document.head.append(Object.assign(document.createElement('style'), { textContent: `
.planner .pl-top { display: flex; flex-wrap: wrap; gap: 10px 22px; align-items: center; }
.planner .pl-f { display: inline-flex; align-items: center; gap: 6px; font-size: .84rem; color: var(--muted); font-weight: 600; }
.planner .pl-f select, .planner .pl-f input:not([type=range]) { font: inherit; font-weight: 500; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 4px 8px; max-width: 100%; }
.planner .pl-f input[type=number] { width: 84px; }
.planner .pl-grow { flex: 1 1 220px; } .planner .pl-grow input { flex: 1; min-width: 0; }
.planner .pl-chk { font-size: .84rem; display: inline-flex; gap: 6px; align-items: center; }
.planner .pl-scen { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; }
.planner .pl-h { font-size: .8rem; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); margin: 22px 0 8px; }
.planner .pl-muted { color: var(--muted); }
.planner .pl-row { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 10px 12px; margin: 0 0 8px; box-shadow: var(--shadow); }
.planner .pl-row.off { opacity: .55; }
.planner .pl-row.warn { border-color: var(--loss); }
.planner .pl-head { display: flex; gap: 10px; align-items: flex-start; flex-wrap: wrap; }
.planner .pl-name { flex: 1 1 260px; min-width: 0; }
.planner .pl-when { font-size: .84rem; color: var(--muted); }
.planner .pl-nums { display: flex; gap: 14px; font-variant-numeric: tabular-nums; font-weight: 700; }
.planner .pl-nums span { display: flex; flex-direction: column; align-items: flex-end; }
.planner .pl-nums small { font-size: .68rem; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-weight: 600; }
.planner .pl-x { border: 1px solid var(--border); background: var(--surface); color: var(--muted); border-radius: 8px; width: 30px; height: 30px; cursor: pointer; font-size: 1rem; }
.planner .pl-ctrls { display: flex; flex-wrap: wrap; gap: 8px 14px; margin-top: 8px; }
.planner .pl-ctrls:empty { display: none; }
.planner .pl-note { font-size: .8rem; color: var(--muted); margin-top: 6px; }
.planner .pl-warn { font-size: .82rem; color: var(--loss); margin-top: 6px; font-weight: 600; }
.planner .pl-tag { display: inline-block; font-size: .66rem; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; border-radius: 4px; padding: 1px 6px; background: var(--surface-2); color: var(--muted); vertical-align: middle; }
.planner .pl-tag.main { background: var(--accent-soft); color: var(--accent); }
.planner .pl-tag.od { background: var(--gold-soft); color: var(--gold); }
.planner .pl-tag.sc { background: var(--hit); color: var(--text); }
.planner .pl-actions, .planner .pl-share { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 10px 0; }
.planner a.pill { text-decoration: none; color: var(--text); }
.planner .pl-share input { font-size: .8rem; }
.planner .pl-filters { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; margin-bottom: 8px; }
.planner .pl-table td.pl-wrap { white-space: normal; min-width: 160px; }
.planner .pl-table td { vertical-align: top; }
.planner .pl-table .num { text-align: right; font-variant-numeric: tabular-nums; }
.planner tr.pl-busy td { opacity: .5; }
.planner .pl-add { border: 1px solid var(--accent); color: var(--accent); background: var(--surface); border-radius: 8px; padding: 3px 10px; cursor: pointer; font-weight: 600; white-space: nowrap; }
.planner .pl-more { margin-top: 12px; } .planner .pl-more summary { cursor: pointer; font-weight: 600; }
.planner .pl-more ul { padding-left: 18px; }
.planner .pl-tl { margin-bottom: 4px; }
.planner .pl-scroll { overflow-x: auto; }
.planner .pl-tlin { min-width: 720px; padding: 10px 12px 0; }
.planner .pl-ticks { position: relative; height: 18px; margin-left: 92px; font-size: .7rem; color: var(--muted); }
.planner .pl-ticks span { position: absolute; transform: translateX(-50%); }
.planner .pl-day { display: flex; align-items: flex-start; border-top: 1px solid var(--border); padding: 6px 0; }
.planner .pl-dl { width: 92px; flex: none; font-size: .8rem; font-weight: 600; padding-top: 6px; }
.planner .pl-track { position: relative; flex: 1; }
.planner .pl-odband { position: absolute; top: 0; bottom: 0; background: var(--gold-soft); opacity: .7; border-radius: 6px; }
.planner .pl-blk { position: absolute; height: 26px; border-radius: 6px; padding: 3px 7px; font-size: .74rem; font-weight: 600; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: #fff; background: #4d7bc4; }
.planner .pl-blk.main { background: var(--accent); color: var(--surface); }
.planner .pl-blk.lim { background: #2f8c6b; }
.planner .pl-blk.od { background: var(--gold); color: var(--surface); }
.planner .pl-blk.custom { background: var(--muted); color: var(--surface); }
.planner .pl-blk.clash { outline: 2px solid var(--loss); outline-offset: 1px; }
.planner .pl-stats .v { font-variant-numeric: tabular-nums; }
@media (max-width: 600px) { .planner .pl-nums { width: 100%; justify-content: space-between; } }
` }));
})();
