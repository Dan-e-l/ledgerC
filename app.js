'use strict';

/* ============================================================
   Ledger: incoming payments in PHP with CHF conversion.
   All data is stored on this device only (localStorage).
   ============================================================ */

const STORE_KEY = 'ledgerC.v1';
const RATE_URL = 'https://api.frankfurter.app/latest?from=PHP&to=CHF';
const RATE_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/* ---------- storage ---------- */

function emptyState() {
  return { payments: [], received: {}, skipped: {}, rate: null };
}

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && Array.isArray(s.payments)) return Object.assign(emptyState(), s);
  } catch (e) { /* fall through */ }
  return emptyState();
}

let state = load();

function save() {
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
  updateBadge();
}

// Ask iOS to keep our storage (helps against eviction).
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

/* ---------- dates (local, as YYYY-MM-DD strings) ---------- */

const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const todayStr = () => ymd(new Date());
const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate();
const monthStart = (y, m) => ymd(new Date(y, m, 1));
const monthEnd = (y, m) => ymd(new Date(y, m, daysInMonth(y, m)));
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };

function fmtDay(s) {
  return parse(s).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}
function fmtLongDate(s) {
  return parse(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}
function fmtMonth(y, m) {
  return new Date(y, m, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
}

/* ---------- money ---------- */

const fmtPHP = v => '₱' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtCHF = v => v == null || isNaN(v) ? 'CHF –' :
  'CHF ' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const currentRate = () => state.rate ? state.rate.value : null;

/* ---------- occurrences ---------- */

const occKey = (id, date) => `${id}|${date}`;

// All due dates of payment p within [from, to] (inclusive).
function datesFor(p, from, to) {
  const out = [];
  const lo = p.start > from ? p.start : from;
  const hi = p.end && p.end < to ? p.end : to;
  if (lo > hi) return out;

  if (p.type === 'once') {
    if (p.start >= lo && p.start <= hi) out.push(p.start);
  } else if (p.type === 'weekly') {
    const diff = Math.round((parse(lo) - parse(p.start)) / 86400000);
    let d = addDays(p.start, Math.max(0, Math.ceil(diff / 7)) * 7);
    while (d <= hi) { out.push(d); d = addDays(d, 7); }
  } else if (p.type === 'monthly') {
    const day = parse(p.start).getDate();
    const a = parse(lo), b = parse(hi);
    for (let y = a.getFullYear(), m = a.getMonth(); y < b.getFullYear() || (y === b.getFullYear() && m <= b.getMonth()); m === 11 ? (y++, m = 0) : m++) {
      const d = ymd(new Date(y, m, Math.min(day, daysInMonth(y, m))));
      if (d >= lo && d <= hi) out.push(d);
    }
  }
  return out;
}

function occurrences(from, to) {
  const today = todayStr();
  const list = [];
  for (const p of state.payments) {
    for (const date of datesFor(p, from, to)) {
      const key = occKey(p.id, date);
      if (state.skipped[key]) continue;
      const rec = state.received[key] || null;
      list.push({
        key, date, p, rec,
        late: !rec && date < today
      });
    }
  }
  return list.sort((a, b) => a.date.localeCompare(b.date) || a.p.name.localeCompare(b.p.name));
}

function overdue() {
  if (!state.payments.length) return [];
  const first = state.payments.reduce((m, p) => p.start < m ? p.start : m, '9999-12-31');
  return occurrences(first, addDays(todayStr(), -1)).filter(o => !o.rec);
}

function chfOf(o) {
  if (o.rec) return o.rec.rate != null ? o.p.amount * o.rec.rate : null;
  const r = currentRate();
  return r != null ? o.p.amount * r : null;
}

function updateBadge() {
  const n = overdue().length;
  try {
    if (n && navigator.setAppBadge) navigator.setAppBadge(n).catch(() => {});
    else if (navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {});
  } catch (e) { /* not supported */ }
}

/* ---------- exchange rate ---------- */

async function refreshRate(force) {
  if (!force && state.rate && Date.now() - state.rate.fetchedAt < RATE_MAX_AGE_MS) return;
  if (!navigator.onLine) { if (force) toast('Offline: using the saved rate'); return; }
  try {
    const res = await fetch(RATE_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    const v = data && data.rates && data.rates.CHF;
    if (typeof v !== 'number' || !(v > 0)) throw new Error('bad rate');
    state.rate = { value: v, date: data.date, fetchedAt: Date.now() };
    save();
    render();
    if (force) toast('Exchange rate updated');
  } catch (e) {
    if (force) toast('Could not get the live rate');
  }
}

/* ---------- UI helpers ---------- */

const $ = sel => document.querySelector(sel);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2200);
}

const now = new Date();
const ui = { tab: 'month', y: now.getFullYear(), m: now.getMonth(), selDay: todayStr() };

function shiftMonth(delta) {
  const d = new Date(ui.y, ui.m + delta, 1);
  ui.y = d.getFullYear(); ui.m = d.getMonth();
  const t = new Date();
  ui.selDay = (ui.y === t.getFullYear() && ui.m === t.getMonth()) ? todayStr() : monthStart(ui.y, ui.m);
  render();
}

const TYPE_LABEL = { once: 'One-off', weekly: 'Weekly', monthly: 'Monthly' };

function rowHTML(o, showLateDate) {
  let sub;
  if (o.rec) sub = `<div class="row-sub">Received ${fmtDay(o.rec.date)}</div>`;
  else if (o.late) sub = `<div class="row-sub late">Overdue · due ${fmtDay(o.date)}</div>`;
  else sub = `<div class="row-sub">Due ${fmtDay(o.date)} · ${TYPE_LABEL[o.p.type]}</div>`;
  if (showLateDate === false && !o.rec && !o.late) sub = `<div class="row-sub">${TYPE_LABEL[o.p.type]}</div>`;
  return `<li class="row ${o.rec ? 'done' : ''}">
    <button class="check ${o.rec ? 'on' : ''}" data-action="toggle" data-key="${esc(o.key)}" aria-label="${o.rec ? 'Mark as not received' : 'Mark as received'}">${o.rec ? '✓' : ''}</button>
    <div class="row-main" data-action="occ" data-key="${esc(o.key)}">
      <div class="row-name">${esc(o.p.name)}</div>${sub}
    </div>
    <div class="row-amt" data-action="occ" data-key="${esc(o.key)}">
      <div class="php">${fmtPHP(o.p.amount)}</div>
      <div class="chf">${fmtCHF(chfOf(o))}</div>
    </div>
  </li>`;
}

function monthNavHTML() {
  const t = new Date();
  const isNow = ui.y === t.getFullYear() && ui.m === t.getMonth();
  return `<div class="monthnav">
    <button class="navbtn" data-action="prev" aria-label="Previous month">‹</button>
    <div style="text-align:center">
      <h2>${fmtMonth(ui.y, ui.m)}</h2>
      ${isNow ? '' : '<button class="today-link" data-action="thismonth">Back to this month</button>'}
    </div>
    <button class="navbtn" data-action="next" aria-label="Next month">›</button>
  </div>`;
}

/* ---------- views ---------- */

function viewMonth() {
  const occ = occurrences(monthStart(ui.y, ui.m), monthEnd(ui.y, ui.m));
  let exp = 0, rec = 0, expChf = 0, recChf = 0, chfKnown = true;
  for (const o of occ) {
    exp += o.p.amount;
    const c = chfOf(o);
    if (c == null) chfKnown = false; else expChf += c;
    if (o.rec) { rec += o.p.amount; if (c != null) recChf += c; }
  }
  const open = exp - rec;
  const pct = exp ? Math.round(rec / exp * 100) : 0;

  const t = new Date();
  const isNow = ui.y === t.getFullYear() && ui.m === t.getMonth();
  const earlier = isNow ? overdue().filter(o => o.date < monthStart(ui.y, ui.m)) : [];

  let html = monthNavHTML();

  if (earlier.length) {
    html += `<section class="card alert"><h3>Overdue from earlier months</h3>
      <ul class="list">${earlier.map(o => rowHTML(o)).join('')}</ul></section>`;
  }

  html += `<section class="card">
    <div class="totals">
      <div class="tot"><div class="lbl">Expected</div><div class="php">${fmtPHP(exp)}</div><div class="chf">${chfKnown ? fmtCHF(expChf) : 'CHF –'}</div></div>
      <div class="tot received"><div class="lbl">Received</div><div class="php">${fmtPHP(rec)}</div><div class="chf">${fmtCHF(recChf)}</div></div>
      <div class="tot open"><div class="lbl">Open</div><div class="php">${fmtPHP(open)}</div><div class="chf">${chfKnown ? fmtCHF(expChf - recChf) : 'CHF –'}</div></div>
    </div>
    <div class="progress"><div style="width:${pct}%"></div></div>
  </section>`;

  html += `<section class="card"><h3>Payments this month</h3>`;
  if (occ.length) html += `<ul class="list">${occ.map(o => rowHTML(o)).join('')}</ul>`;
  else if (!state.payments.length) html += `<div class="empty">No payments yet.<br>Tap <b>+</b> to add your first one.</div>`;
  else html += `<div class="empty">Nothing due this month.</div>`;
  html += `</section>`;
  return html;
}

function viewCalendar() {
  const from = monthStart(ui.y, ui.m), to = monthEnd(ui.y, ui.m);
  const occ = occurrences(from, to);
  const byDay = {};
  for (const o of occ) (byDay[o.date] = byDay[o.date] || []).push(o);

  const firstDow = (new Date(ui.y, ui.m, 1).getDay() + 6) % 7; // Monday first
  const n = daysInMonth(ui.y, ui.m);
  const today = todayStr();

  let cells = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<div class="dow">${d}</div>`).join('');
  for (let i = 0; i < firstDow; i++) cells += `<div class="day other"></div>`;
  for (let d = 1; d <= n; d++) {
    const ds = ymd(new Date(ui.y, ui.m, d));
    const items = byDay[ds] || [];
    const dots = items.slice(0, 3).map(o => `<span class="dot ${o.rec ? 'done' : o.late ? 'late' : 'open'}"></span>`).join('');
    cells += `<button class="day ${ds === today ? 'today' : ''} ${ds === ui.selDay ? 'sel' : ''}" data-action="day" data-day="${ds}">
      <span>${d}</span><span class="dots">${dots}</span></button>`;
  }

  const sel = byDay[ui.selDay] || [];
  return monthNavHTML() + `
    <section class="card">
      <div class="cal">${cells}</div>
      <div class="legend"><span><i class="dot open"></i>Open</span><span><i class="dot done"></i>Received</span><span><i class="dot late"></i>Overdue</span></div>
    </section>
    <section class="card"><h3>${fmtDay(ui.selDay)}</h3>
      ${sel.length ? `<ul class="list">${sel.map(o => rowHTML(o, false)).join('')}</ul>` : '<div class="empty">No payments due.</div>'}
    </section>`;
}

function describeSchedule(p) {
  if (p.type === 'once') return `Due ${fmtLongDate(p.start)}`;
  const every = p.type === 'weekly'
    ? `Every ${parse(p.start).toLocaleDateString('en-GB', { weekday: 'long' })}`
    : `Monthly on day ${parse(p.start).getDate()}`;
  return `${every} · from ${fmtLongDate(p.start)}${p.end ? ' to ' + fmtLongDate(p.end) : ''}`;
}

function viewPayments() {
  if (!state.payments.length) {
    return `<section class="card"><div class="empty">No payments yet.<br>Tap <b>+</b> to add one.</div></section>`;
  }
  const today = todayStr();
  const active = [], ended = [];
  for (const p of state.payments) {
    const isEnded = p.type === 'once' ? p.start < today : (p.end && p.end < today);
    (isEnded ? ended : active).push(p);
  }
  const item = p => `<button class="pay-item" data-action="edit" data-id="${esc(p.id)}">
      <div class="row-main"><div class="row-name">${esc(p.name)}</div><div class="row-sub">${describeSchedule(p)}</div></div>
      <div class="row-amt"><div class="php">${fmtPHP(p.amount)}</div><span class="tag ${p.end && p.end < today ? 'ended' : ''}">${TYPE_LABEL[p.type]}</span></div>
      <span class="chev">›</span></button>`;
  const byName = (a, b) => a.name.localeCompare(b.name);
  let html = `<section class="card"><h3>Active</h3>${active.length ? active.sort(byName).map(item).join('') : '<div class="empty">None</div>'}</section>`;
  if (ended.length) html += `<section class="card"><h3>Ended</h3>${ended.sort(byName).map(item).join('')}</section>`;
  return html;
}

function viewSettings() {
  const r = state.rate;
  let rateHTML;
  if (r) {
    rateHTML = `<div class="kv"><span class="k">1 PHP</span><span class="v">${r.value.toFixed(5)} CHF</span></div>
      <div class="kv"><span class="k">1 CHF</span><span class="v">${(1 / r.value).toFixed(2)} PHP</span></div>
      <div class="kv"><span class="k">Source</span><span class="v">ECB via Frankfurter, ${esc(r.date)}</span></div>`;
  } else {
    rateHTML = `<p class="small">No rate yet. Connect to the internet and tap <b>Update live rate</b>.</p>`;
  }
  return `
    <section class="card"><h3>Exchange rate</h3>
      ${rateHTML}
      <button class="btn secondary" data-action="rate-refresh">Update live rate</button>
      <p class="small">Received payments keep the rate of the day you ticked them. Open payments use the current rate.</p>
    </section>

    <section class="card"><h3>Month-end reminder</h3>
      <p class="small">Adds a repeating event to your iPhone Calendar on the last day of every month at 6 pm, reminding you to check for overdue payments. Only the reminder is added; no payment data leaves the app.</p>
      <a class="btn" style="text-align:center;text-decoration:none" href="reminder.ics" target="_blank" rel="noopener">Add reminder to iPhone Calendar</a>
    </section>

    <section class="card"><h3>Backup</h3>
      <p class="small">Your data is stored only on this iPhone. Save a backup now and then, for example to iCloud Drive in the Files app.</p>
      <div class="btn-row">
        <button class="btn secondary" data-action="export">Save backup</button>
        <button class="btn secondary" data-action="import">Restore backup</button>
      </div>
      <input id="importFile" type="file" accept="application/json,.json" hidden>
    </section>

    <section class="card"><h3>About</h3>
      <p class="small">Ledger keeps all data on this device. Nothing is sent anywhere except a request for the PHP → CHF exchange rate.</p>
    </section>`;
}

const VIEWS = { month: viewMonth, calendar: viewCalendar, payments: viewPayments, settings: viewSettings };
const TITLES = { month: 'Ledger', calendar: 'Calendar', payments: 'Payments', settings: 'Settings' };

function render() {
  $('#view').innerHTML = VIEWS[ui.tab]();
  $('#title').textContent = TITLES[ui.tab];
  document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === ui.tab));
}

/* ---------- bottom sheet ---------- */

function openSheet(html) {
  $('#sheet .sheet-panel').innerHTML = `<div class="grabber"></div>` + html;
  $('#sheet').classList.remove('hidden');
}
function closeSheet() { $('#sheet').classList.add('hidden'); }

function findOcc(key) {
  const [id, date] = key.split('|');
  const p = state.payments.find(x => x.id === id);
  if (!p) return null;
  const rec = state.received[key] || null;
  return { key, date, p, rec, late: !rec && date < todayStr() };
}

function openForm(p) {
  const isNew = !p;
  p = p || { name: '', amount: '', type: 'monthly', start: todayStr(), end: '', note: '' };
  openSheet(`
    <div class="sheet-head"><button class="sheet-close" data-action="close">Cancel</button>
      <h2>${isNew ? 'New payment' : 'Edit payment'}</h2><span style="width:56px"></span></div>
    <form id="payForm" autocomplete="off">
      <div class="field"><label for="fName">From (name)</label>
        <input id="fName" required maxlength="60" value="${esc(p.name)}" placeholder="e.g. Maria – rent"></div>
      <div class="field"><label for="fAmount">Amount in PHP</label>
        <input id="fAmount" required inputmode="decimal" value="${p.amount === '' ? '' : p.amount}" placeholder="0.00">
        <div class="hint" id="fChf"></div></div>
      <div class="field"><label>Repeats</label>
        <div class="seg" id="fType">
          ${['once', 'weekly', 'monthly'].map(t => `<button type="button" data-type="${t}" class="${p.type === t ? 'on' : ''}">${TYPE_LABEL[t]}</button>`).join('')}
        </div></div>
      <div class="field"><label for="fStart" id="fStartLbl"></label>
        <input id="fStart" type="date" required value="${esc(p.start)}"></div>
      <div class="field" id="fEndWrap"><label for="fEnd">Last payment (optional)</label>
        <input id="fEnd" type="date" value="${esc(p.end || '')}">
        <div class="hint">Leave empty to repeat until you stop it.</div></div>
      <div class="field"><label for="fNote">Note (optional)</label>
        <textarea id="fNote" maxlength="300">${esc(p.note || '')}</textarea></div>
      <button class="btn" type="submit">${isNew ? 'Add payment' : 'Save changes'}</button>
      ${isNew ? '' : `
        ${p.type !== 'once' && !(p.end && p.end < todayStr()) ? '<button class="btn secondary" type="button" data-action="stop">Stop after today</button>' : ''}
        <button class="btn danger" type="button" data-action="delete">Delete payment</button>`}
    </form>`);

  let type = p.type;
  const syncType = () => {
    document.querySelectorAll('#fType button').forEach(b => b.classList.toggle('on', b.dataset.type === type));
    $('#fStartLbl').textContent = type === 'once' ? 'Due date' : 'First payment';
    $('#fEndWrap').style.display = type === 'once' ? 'none' : '';
  };
  const syncChf = () => {
    const v = parseAmount($('#fAmount').value);
    const r = currentRate();
    $('#fChf').textContent = v && r ? '≈ ' + fmtCHF(v * r) + ' at today’s rate' : '';
  };
  syncType(); syncChf();
  $('#fType').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { type = b.dataset.type; syncType(); } });
  $('#fAmount').addEventListener('input', syncChf);

  $('#payForm').addEventListener('submit', e => {
    e.preventDefault();
    const name = $('#fName').value.trim();
    const amount = parseAmount($('#fAmount').value);
    const start = $('#fStart').value;
    const end = type === 'once' ? '' : $('#fEnd').value;
    if (!name) return toast('Please enter a name');
    if (!amount || amount <= 0) return toast('Please enter an amount');
    if (!start) return toast('Please choose a date');
    if (end && end < start) return toast('Last payment is before the first');
    const data = { name, amount, type, start, end: end || null, note: $('#fNote').value.trim() };
    if (isNew) state.payments.push(Object.assign({ id: uid() }, data));
    else Object.assign(state.payments.find(x => x.id === p.id), data);
    save(); closeSheet(); render();
    toast(isNew ? 'Payment added' : 'Changes saved');
  });

  if (!isNew) {
    const panel = $('#sheet .sheet-panel');
    panel.querySelector('[data-action="delete"]').addEventListener('click', () => {
      if (!confirm(`Delete “${p.name}” and all its history?`)) return;
      state.payments = state.payments.filter(x => x.id !== p.id);
      for (const k of Object.keys(state.received)) if (k.startsWith(p.id + '|')) delete state.received[k];
      for (const k of Object.keys(state.skipped)) if (k.startsWith(p.id + '|')) delete state.skipped[k];
      save(); closeSheet(); render(); toast('Payment deleted');
    });
    const stop = panel.querySelector('[data-action="stop"]');
    if (stop) stop.addEventListener('click', () => {
      if (!confirm(`Stop “${p.name}”? No new payments after today.`)) return;
      state.payments.find(x => x.id === p.id).end = todayStr();
      save(); closeSheet(); render(); toast('Payment stopped');
    });
  }
}

function parseAmount(s) {
  const v = parseFloat(String(s).replace(/[^\d.,]/g, '').replace(/,/g, ''));
  return isNaN(v) ? 0 : Math.round(v * 100) / 100;
}

function openOccurrence(key) {
  const o = findOcc(key);
  if (!o) return;
  const status = o.rec ? `Received ${fmtLongDate(o.rec.date)}` : o.late ? 'Overdue' : 'Open';
  openSheet(`
    <div class="sheet-head"><span style="width:56px"></span><h2>${esc(o.p.name)}</h2>
      <button class="sheet-close" data-action="close">Done</button></div>
    <section class="card">
      <div class="kv"><span class="k">Due</span><span class="v">${fmtLongDate(o.date)}</span></div>
      <div class="kv"><span class="k">Amount</span><span class="v">${fmtPHP(o.p.amount)}</span></div>
      <div class="kv"><span class="k">In CHF</span><span class="v">${fmtCHF(chfOf(o))}</span></div>
      <div class="kv"><span class="k">Status</span><span class="v" style="color:${o.rec ? 'var(--ok)' : o.late ? 'var(--late)' : 'inherit'}">${status}</span></div>
      <div class="kv"><span class="k">Repeats</span><span class="v">${TYPE_LABEL[o.p.type]}</span></div>
      ${o.p.note ? `<p class="small" style="margin:8px 0 0">${esc(o.p.note)}</p>` : ''}
    </section>
    ${o.rec ? `<div class="field"><label for="recDate">Date received</label>
      <input id="recDate" type="date" value="${esc(o.rec.date)}"></div>` : ''}
    <button class="btn" data-action="sheet-toggle" data-key="${esc(key)}">${o.rec ? 'Mark as not received' : 'Mark as received'}</button>
    ${o.rec ? '' : `<button class="btn secondary" data-action="skip" data-key="${esc(key)}">Skip this ${o.p.type === 'once' ? 'payment' : 'occurrence'}</button>`}
    <button class="btn secondary" data-action="edit" data-id="${esc(o.p.id)}">Edit payment</button>`);

  const rd = $('#recDate');
  if (rd) rd.addEventListener('change', () => {
    if (!rd.value) return;
    state.received[key].date = rd.value;
    save(); render(); toast('Date updated');
  });
}

function toggleReceived(key, fromSheet) {
  if (state.received[key]) {
    if (!confirm('Mark this payment as not received?')) return;
    delete state.received[key];
  } else {
    state.received[key] = { date: todayStr(), rate: currentRate() };
  }
  save(); render();
  if (fromSheet) openOccurrence(key);
}

/* ---------- backup ---------- */

async function exportBackup() {
  const data = JSON.stringify({ app: 'ledgerC', version: 1, exported: new Date().toISOString(), state }, null, 2);
  const name = `ledger-backup-${todayStr()}.json`;
  const file = new File([data], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Ledger backup' }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function importBackup(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      const s = data && data.app === 'ledgerC' ? data.state : null;
      if (!s || !Array.isArray(s.payments)) throw new Error('not a backup');
      const ok = s.payments.every(p => p && typeof p.id === 'string' && typeof p.name === 'string' &&
        typeof p.amount === 'number' && ['once', 'weekly', 'monthly'].includes(p.type) && /^\d{4}-\d{2}-\d{2}$/.test(p.start));
      if (!ok) throw new Error('invalid');
      if (!confirm(`Replace all current data with this backup (${s.payments.length} payments)?`)) return;
      state = Object.assign(emptyState(), { payments: s.payments, received: s.received || {}, skipped: s.skipped || {}, rate: s.rate || state.rate });
      save(); render(); toast('Backup restored');
    } catch (e) {
      toast('This file is not a Ledger backup');
    }
  };
  reader.readAsText(file);
}

/* ---------- events ---------- */

document.querySelector('.tabbar').addEventListener('click', e => {
  const b = e.target.closest('button[data-tab]');
  if (!b) return;
  ui.tab = b.dataset.tab;
  render();
  window.scrollTo(0, 0);
});

$('#addBtn').addEventListener('click', () => openForm(null));
$('#sheet .sheet-backdrop').addEventListener('click', closeSheet);

function handleAction(e) {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action;
  switch (a) {
    case 'prev': return shiftMonth(-1);
    case 'next': return shiftMonth(1);
    case 'thismonth': { const t = new Date(); ui.y = t.getFullYear(); ui.m = t.getMonth(); ui.selDay = todayStr(); return render(); }
    case 'toggle': return toggleReceived(el.dataset.key, false);
    case 'sheet-toggle': return toggleReceived(el.dataset.key, true);
    case 'occ': return openOccurrence(el.dataset.key);
    case 'day': ui.selDay = el.dataset.day; return render();
    case 'edit': return openForm(state.payments.find(p => p.id === el.dataset.id));
    case 'close': return closeSheet();
    case 'skip':
      if (!confirm('Skip this payment? It will no longer count as expected.')) return;
      state.skipped[el.dataset.key] = true;
      save(); closeSheet(); render(); return toast('Skipped');
    case 'rate-refresh': return refreshRate(true);
    case 'export': return exportBackup();
    case 'import': {
      const inp = $('#importFile');
      inp.value = '';
      inp.onchange = () => inp.files[0] && importBackup(inp.files[0]);
      return inp.click();
    }
  }
}
$('#view').addEventListener('click', handleAction);
$('#sheet .sheet-panel').addEventListener('click', handleAction);

// Re-render when coming back to the app (date may have changed, refresh rate).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { render(); updateBadge(); refreshRate(false); }
});

/* ---------- start ---------- */

render();
updateBadge();
refreshRate(false);

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
}
