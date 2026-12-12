(function () {
  'use strict';
  var FM = window.FM, D = 96, hm = FM.hm;
  var ZONES = { ACT: 'Australia/Sydney', NSW: 'Australia/Sydney', VIC: 'Australia/Melbourne', QLD: 'Australia/Brisbane', SA: 'Australia/Adelaide', TAS: 'Australia/Hobart', NT: 'Australia/Darwin', WA: 'Australia/Perth' };
  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var BLANK = new Array(D + 1).join('r');
  var KEY = 'workdiary.v1', VERSION = '2.22.1';
  var HOSTED = !!(window.claude && window.claude.use); // true inside Claude, false on your own site

  /* ---------- state ---------- */
  var S = { v: 1, settings: { name: '', plate: '', accr: '', base: 'VIC', opt: 'bfm', clock: 24, theme: 'auto', custom: { dayWork: 14, dayRest: 7, w7: 0, w14: 144, w28: 0 }, t: 0 }, days: {}, live: null };
  var view = 'diary', focus = null, fortStart = null, undo = [], rulesOpt = null;
  try { var raw = localStorage.getItem(KEY); if (raw) { var p = JSON.parse(raw); if (p && p.days) S = merge(S, p); } } catch (e) {}
  function merge(a, b) { b.settings = Object.assign({}, a.settings, b.settings || {}); b.settings.custom = Object.assign({}, a.settings.custom, b.settings.custom || {}); return Object.assign({}, a, b); }

  /* ---------- dates ---------- */
  function dayNum(key) { var p = key.split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 864e5); }
  function keyOf(n) { var d = new Date(n * 864e5); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  function pad(x) { return (x < 10 ? '0' : '') + x; }
  function dow(n) { return new Date(n * 864e5).getUTCDay(); }
  function fmtDay(n, long) { var d = new Date(n * 864e5); return DOW[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MON[d.getUTCMonth()] + (long ? ' ' + d.getUTCFullYear() : ''); }
  function nowBase() {
    var z = ZONES[S.settings.base] || 'Australia/Melbourne', d = new Date(), o = {};
    try {
      new Intl.DateTimeFormat('en-AU', { timeZone: z, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(d).forEach(function (x) { o[x.type] = +x.value; });
    } catch (e) { o = { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes() }; }
    return { n: Math.round(Date.UTC(o.year, o.month - 1, o.day) / 864e5), i: (o.hour % 24) * 4 + Math.floor(o.minute / 15) };
  }
  function clock(i) { // slot within a day -> label
    i = ((i % D) + D) % D; var h = Math.floor(i / 4), m = (i % 4) * 15;
    if (S.settings.clock == 12) { var s = h < 12 ? 'am' : 'pm', hh = h % 12 || 12; return hh + (m ? ':' + pad(m) : '') + s; }
    return pad(h) + ':' + pad(m);
  }
  function hourLab(h) { if (S.settings.clock == 12) return (h % 12 || 12) + (h < 12 ? 'am' : 'pm'); return pad(h) + ':00'; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  /* ---------- records ---------- */
  function getS(n) { var d = S.days[keyOf(n)]; return d && d.s && d.s.length === D ? d.s : BLANK; }
  function day(n) { var k = keyOf(n); if (!S.days[k]) S.days[k] = { s: BLANK, t: 0 }; return S.days[k]; }
  function setRange(n, a, b, ch) { // [a,b) within day n
    var d = day(n), s = d.s || BLANK; d.s = s.slice(0, a) + new Array(b - a + 1).join(ch) + s.slice(b); d.t = Date.now(); dirty(n);
  }
  function setAbsRange(n0, a, b, ch) { // slots relative to day n0, may span days
    for (var x = a; x < b;) { var dn = n0 + Math.floor(x / D), i = ((x % D) + D) % D, e = Math.min(b - x, D - i); setRange(dn, i, i + e, ch); x += e; }
  }
  function optOf(n) {
    var k = keyOf(n), d = S.days[k]; if (d && d.opt) return d.opt;
    var best = null, bk = '';
    for (var kk in S.days) if (S.days[kk].opt && kk < k && kk > bk) { bk = kk; best = S.days[kk].opt; }
    return best || S.settings.opt;
  }
  function snapshot(label) { undo.push({ label: label, days: JSON.stringify(S.days) }); if (undo.length > 25) undo.shift(); }

  /* ---------- storage ---------- */
  var col = null, dirtyMonths = {}, dirtySettings = false, saveTimer = null, syncState = 'device', flushing = false;
  function dirty(n) { dirtyMonths['m-' + keyOf(n).slice(0, 7)] = 1; }
  function save() {
    plateMemo = null;
    try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {}
    if (window.WDDrive) window.WDDrive.changed();
    clearTimeout(saveTimer); saveTimer = setTimeout(flush, 1200);
  }
  function monthDoc(id) { var pre = id.slice(2), days = {}; for (var k in S.days) if (k.slice(0, 7) === pre) days[k] = S.days[k]; return { days: days, t: Date.now() }; }
  function flush() {
    if (!col || flushing) return; flushing = true;
    var ids = Object.keys(dirtyMonths), ds = dirtySettings; dirtyMonths = {}; dirtySettings = false;
    var chain = Promise.resolve();
    ids.forEach(function (id) { chain = chain.then(function () { return col.doc(id).set(monthDoc(id)); }); });
    if (ds) chain = chain.then(function () { return col.doc('settings').set({ v: S.settings, live: S.live || null, t: Date.now() }); });
    chain.then(function () { setSync('account'); }, function () { ids.forEach(function (id) { dirtyMonths[id] = 1; }); setSync('device'); })
      .then(function () { flushing = false; if (Object.keys(dirtyMonths).length || dirtySettings) saveTimer = setTimeout(flush, 4000); });
  }
  function setSync(s) { syncState = s; var e = document.getElementById('sync'); if (e) e.textContent = syncText(); }
  function syncText() { if (!HOSTED) return 'Saved on this device, in this browser only. Save a backup file often.'; return syncState === 'account' ? 'Saved to your Claude account and this device.' : syncState === 'loading' ? 'Checking for saved records…' : 'Saved on this device only.'; }
  function initSync() {
    if (!window.claude || !window.claude.use) return;
    setSync('loading');
    var timer = setTimeout(function () { if (syncState === 'loading') setSync('device'); }, 10000);
    Promise.all([window.claude.use('db'), window.claude.use('user')]).then(function (r) {
      if (!r[0] || !r[1]) throw 0;
      return r[1].id().then(function (id) { if (!id) throw 0; col = r[0].collection('data/users/' + id); return col.get(); });
    }).then(function (snap) {
      clearTimeout(timer); var changed = false;
      snap.docs.forEach(function (d) {
        var x = d.data() || {};
        if (d.id === 'settings' && x.v) { if ((x.v.t || 0) > (S.settings.t || 0)) { S.settings = merge({ settings: S.settings }, { settings: x.v }).settings; S.live = x.live || null; changed = true; } }
        else if (d.id.indexOf('m-') === 0 && x.days) for (var k in x.days) { var r = x.days[k], l = S.days[k]; if (!l || (r.t || 0) > (l.t || 0)) { S.days[k] = r; changed = true; } }
      });
      var remote = {}; snap.docs.forEach(function (d) { var x = d.data() || {}; if (x.days) for (var k in x.days) remote[k] = x.days[k].t || 0; });
      for (var k in S.days) if ((S.days[k].t || 0) > (remote[k] || -1) && S.days[k].t) dirty(dayNum(k));
      if (S.settings.t) dirtySettings = true;
      try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {}
      setSync('account'); flush(); if (changed) render();
    }).catch(function () { clearTimeout(timer); col = null; setSync('device'); });
  }

  /* ---------- analysis ---------- */
  var AN = null;
  function timeline(d0, d1) { var W = new Uint8Array((d1 - d0 + 1) * D), cut = freshCutN(); for (var n = cut != null ? Math.max(d0, cut) : d0; n <= d1; n++) { var s = getS(n), o = (n - d0) * D; if (s !== BLANK) for (var i = 0; i < D; i++) if (s.charCodeAt(i) === 119) W[o + i] = 1; } return W; }
  function cfgOf(opt) { return opt === 'custom' ? S.settings.custom : null; }
  // A day boundary can fall in the middle of a shift. The shift in progress stays with the old option:
  // the switch moves to the first major rest (7 hours or more) after midnight.
  function segEdge(W, slot) {
    if (slot <= 0 || slot >= W.length || !W[slot - 1]) return slot;
    var i = slot, lim = Math.min(W.length, slot + D), run = 0;
    for (; i < lim; i++) { if (W[i]) run = 0; else if (++run >= 28) return i - run + 1; }
    return slot;
  }
  function segmentW(W, d0, segStart, segEnd, total) { // view of the records for one hours option
    var X = W.slice(), a = segStart > d0 ? segEdge(W, (segStart - d0) * D) : 0, b = segEdge(W, (segEnd - d0 + 1) * D), i;
    if (segStart <= d0) a = (segStart - d0) * D;
    for (i = b; i < X.length; i++) X[i] = 0;
    var reset = false;
    if (segStart > d0) { // changing option: full compliance with the new option, or a 48-hour reset rest break
      var fw = a; while (fw < b && !X[fw]) fw++;
      var back = fw; while (back > 0 && !X[back - 1]) back--;
      if (fw - back >= 2 * D || back === 0) { reset = true; for (i = 0; i < back; i++) X[i] = 0; }
    }
    return { W: X, a: a, b: b, reset: reset };
  }
  function analyseAll(f) {
    var d0 = f - 35, d1 = f + 16, W = timeline(d0, d1), N = W.length;
    var flags = new Uint8Array(N), ln = new Uint8Array(N), findings = [], opts = [], n;
    for (n = d0; n <= d1; n++) opts.push(optOf(n));
    var s = 0;
    while (s < opts.length) {
      var e = s; while (e + 1 < opts.length && opts[e + 1] === opts[s]) e++;
      var seg = segmentW(W, d0, d0 + s, d0 + e), res = FM.analyse(seg.W, opts[s], cfgOf(opts[s]));
      for (var i = seg.a; i < seg.b; i++) { flags[i] = res.flags[i]; ln[i] = res.ln[i]; }
      res.findings.forEach(function (fd) { if (fd.at >= seg.a && fd.at < seg.b) { fd.opt = opts[s]; fd.W = seg.W; findings.push(fd); } });
      if (s > 0 && opts[s - 1] !== 'custom' && !seg.reset && res.findings.some(function (fd) { return !fd.warn && fd.at < seg.a && fd.at >= seg.a - 14 * D; })) findings.push({ rule: 'reset', label: 'Changing hours option', kind: 'rest', warn: true, at: seg.a, from: seg.a, to: seg.a, slots: [], msg: 'You changed to ' + FM.OPTIONS[opts[s]].name + ' without a rest of 48 hours in a row, and your work before the change does not fit ' + FM.OPTIONS[opts[s]].name + ' rules. Take a 48-hour rest before you change hours option.' });
      if (s > 0 && opts[s - 1] === 'custom' && !seg.reset) findings.push({ rule: 'reset', label: 'Changing hours option', kind: 'rest', warn: true, at: seg.a, from: seg.a, to: seg.a, slots: [], msg: 'To change from AFM, ACH or exemption hours you must first take a reset rest break of 48 continuous hours.' });
      s = e + 1;
    }
    var cut = freshCutN(), cutSlot = cut != null && cut > d0 ? (cut - d0) * D : null;
    findings.forEach(function (fd) { if (window.WDBooks.review(fd, cutSlot)) { fd.review = true; fd.warn = true; fd.msg = 'Needs review: this period starts before your fresh start on ' + fmtDay(cut, true) + ', and the records before it are not counted. ' + fd.msg; } });
    if (cutSlot != null) { // a check that needs review is shown amber, not red
      findings.forEach(function (fd) { if (fd.review) (fd.slots || []).forEach(function (x) { if (x < N && flags[x] === 2) flags[x] = 1; }); });
      findings.forEach(function (fd) { if (!fd.warn) (fd.slots || []).forEach(function (x) { if (x < N) flags[x] = 2; }); });
    }
    AN = { d0: d0, d1: d1, W: W, flags: flags, ln: ln, findings: findings, opts: opts, cut: cut, cutSlot: cutSlot };
    return AN;
  }
  function standing(n, T) { // meters for the option in force on day n, at absolute slot T (relative to AN.d0)
    var opt = optOf(n), s = n, e = n;
    while (s - 1 >= AN.d0 && optOf(s - 1) === opt) s--;
    var seg = segmentW(AN.W, AN.d0, s, e);
    return { opt: opt, seg: seg, m: FM.meters(seg.W, opt, cfgOf(opt), T) };
  }
  function absT(abs, ref) { // absolute slot -> text
    var n = AN.d0 + Math.floor(abs / D), i = ((abs % D) + D) % D;
    return (ref != null && n === ref ? '' : DOW[dow(n)] + ' ') + clock(i);
  }

  /* ---------- live tracking ---------- */
  function tickLive() {
    if (!S.live) return false;
    var nw = nowBase(), span = (nw.n - S.live.n) * D + nw.i - S.live.i;
    if (span < 0) return false;
    if (span > 16 * 4) { setAbsRange(S.live.n, S.live.i, S.live.i + 16 * 4, 'w'); S.live = null; touchSettings(); save(); toast('Live work stopped after 16 hours. Check your entries.'); return true; }
    setAbsRange(S.live.n, S.live.i, S.live.i + span + 1, 'w'); save(); return true;
  }
  function touchSettings() { S.settings.t = Date.now(); dirtySettings = true; }

  /* ---------- rendering ---------- */
  var main = document.getElementById('main');
  main.addEventListener('click', function (e) { var g = e.target.closest && e.target.closest('[data-go]'); if (!g) return; focus = +g.dataset.go; if (location.hash === '#diary') render(); else location.hash = '#diary'; window.scrollTo(0, 0); });
  function loadBackup(p) { // put a backup back: its days win, days made after it are kept
    if (!p || !p.days) throw Error('That is not a work diary backup.'); snapshot();
    for (var k in p.days) if (/^\d{4}-\d\d-\d\d$/.test(k) && p.days[k] && typeof p.days[k].s === 'string' && p.days[k].s.length === D) { S.days[k] = p.days[k]; S.days[k].t = Date.now(); dirty(dayNum(k)); }
    if (p.settings) { S.settings = merge({ settings: S.settings }, { settings: p.settings }).settings; touchSettings(); } save(); render();
    return p.office && window.WDOffice ? window.WDOffice.importData(p.office, p.files || {}) : Promise.resolve();
  }
  window.WD = {
    loadBackup: loadBackup, get S() { return S; }, esc: esc, main: main, toast: function (m, t) { toast(m, t); }, nowBase: nowBase, keyOf: keyOf, dayNum: dayNum, clock: clock, ZONES: ZONES, optOf: optOf, render: function () { if (!document.querySelector('.modal')) render(); }, fmtDay: fmtDay, plateAt: plateAt, startPlate: startPlate, truckChanges: truckChanges, absT: function (abs, ref) { return absT(abs, ref); }, addPlan: function (n, start, tpl) { snapshot(); for (var i = 0; i < tpl.length; i++) if (tpl[i]) setAbsRange(n, start + i, start + i + 1, 'w'); save(); }, touch: function () { touchSettings(); save(); },
    // For the planner: records for the hours option in force today, history plus any planned days ahead
    planCtx: function () {
      var nw = nowBase(), A = analyseAll(nw.n), opt = optOf(nw.n), s = nw.n; while (s - 1 >= A.d0 && optOf(s - 1) === opt) s--;
      var seg = segmentW(A.W, A.d0, s, A.d1), off = (nw.n - A.d0) * D, working = getS(nw.n)[nw.i] === 'w', T = off + nw.i + (working ? 1 : 0);
      return { W: seg.W, d0: A.d0, n: nw.n, off: off, T: T, working: working, opt: opt, cfg: cfgOf(opt), st: standing(nw.n, T) };
    },
    // Drive sync: take newer diary days and newer settings from another device
    applyRemote: function (days, settings) {
      var ch = false, k;
      for (k in (days || {})) if (/^\d{4}-\d\d-\d\d$/.test(k) && days[k] && typeof days[k].s === 'string' && days[k].s.length === D && (!S.days[k] || (days[k].t || 0) > (S.days[k].t || 0))) { S.days[k] = days[k]; ch = true; }
      if (settings && (settings.t || 0) > (S.settings.t || 0)) { S.settings = merge({ settings: S.settings }, { settings: settings }).settings; applyTheme(); ch = true; }
      if (ch) { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }
      return ch;
    } };
  function tidyOpts() { var prev = S.settings.opt; Object.keys(S.days).sort().forEach(function (k) { var d = S.days[k]; if (!d.opt) return; if (d.opt === prev) { delete d.opt; d.t = Date.now(); dirty(dayNum(k)); } else prev = d.opt; }); }
  function modeList() { // days that carry their own hours option
    var ks = Object.keys(S.days).filter(function (k) { return S.days[k].opt; }).sort();
    if (!ks.length) return '';
    return '<div class="modes" id="modes"><b>Hours option by date</b><div><span>Start of diary</span><span>' + esc(FM.OPTIONS[S.settings.opt].name) + '</span><span></span></div>' + ks.map(function (k) { return '<div><span>From ' + fmtDay(dayNum(k), true) + '</span><span>' + esc(FM.OPTIONS[S.days[k].opt].name) + '</span><button type="button" class="btn sm" data-moderm="' + k + '">Remove</button></div>'; }).join('') + '<p class="hint">Remove a line if that change was a mistake. The day then follows the line above it.</p></div>';
  }
  function loneBlocks(n) { // one 15-minute work block with 4 hours or more of rest on both sides
    if (!AN) return []; var off = (n - AN.d0) * D, W = AN.W, out = [];
    for (var i = off; i < off + D; i++) {
      if (!W[i] || W[i - 1] || W[i + 1]) continue;
      var ok = true, j; for (j = 2; j <= 16 && ok; j++) if (W[i - j] || W[i + j]) ok = false;
      if (ok) out.push(i - off);
    }
    return out;
  }
  function topOpt(n) { var nw = nowBase(), o = FM.OPTIONS[optOf(n)], other = n !== nw.n && optOf(n) !== optOf(nw.n); document.getElementById('topopt').innerHTML = '<b>' + esc(o.name) + '</b>' + (other ? 'on ' + esc(fmtDay(n)) : 'Base ' + esc(S.settings.base)); }
  function render() {
    var nw = nowBase(); if (focus == null) focus = nw.n;
    if (view !== 'more') moreEdit = {};
    var office = window.WDOffice && window.WDOffice.views.indexOf(view) >= 0, navView = office ? 'invoices' : (view === 'rules' && !document.querySelector('nav a[href="#rules"]') ? 'more' : view === 'fortnight' && window.WDPlan ? 'plan' : view);
    document.querySelectorAll('nav a').forEach(function (a) { a.setAttribute('aria-current', a.getAttribute('href') === '#' + navView ? 'page' : 'false'); });
    if (window.WDOffice) { if (office) { var o0 = FM.OPTIONS[optOf(nw.n)]; document.getElementById('topopt').innerHTML = '<b>' + esc(o0.name) + '</b>Base ' + esc(S.settings.base); return window.WDOffice.render(view); } window.WDOffice.leave(); }
    topOpt(view === 'diary' ? focus : nw.n);
    if (view === 'plan' && window.WDPlan) return window.WDPlan.render();
    if (view === 'diary') renderDiary(); else if (view === 'now') renderNow(); else if (view === 'fortnight') renderFort(); else if (view === 'rules') renderRules(); else renderMore();
  }

  function optSelect(id, val) { return '<select id="' + id + '" aria-label="Hours option">' + Object.keys(FM.OPTIONS).map(function (k) { return '<option value="' + k + '"' + (k === val ? ' selected' : '') + '>' + esc(FM.OPTIONS[k].name) + '</option>'; }).join('') + '</select>'; }

  function meterHTML(m, ref) {
    var h = '';
    if (m.max != null) {
      var left = m.max - m.used, pc = Math.min(100, Math.round(100 * m.used / m.max)), cls = left < 0 ? 'bad' : (left <= (m.P && m.P <= D ? 4 : 16) ? 'warn' : '');
      h += '<div class="hd"><b>' + esc(m.label) + '</b><span>' + hm(m.used) + ' of ' + hm(m.max) + '</span></div><div class="bar ' + cls + '"><i style="width:' + pc + '%"></i></div>';
      h += '<small class="' + cls + '">' + (left >= 0 ? hm(left) + ' left' : hm(-left) + ' over the limit') + (m.from != null && m.to != null ? ' · period ' + absT(m.from, ref) + ' to ' + absT(m.to, ref) : m.id === 'r84' ? ' · counted from ' + absT(m.from, ref) : ' · no period running') + '</small>';
    } else h += '<div class="hd"><b>' + esc(m.label) + '</b></div>';
    if (m.restLen) h += m.restDue != null ? '<small class="warn">' + hm(m.restLen) + ' continuous rest must start by ' + absT(m.restDue, ref) + '</small>' : (m.from != null ? '<small class="ok">' + hm(m.restLen) + ' continuous rest taken in this period</small>' : '');
    if (m.rest) h += '<small class="' + (m.rest.got >= m.rest.need ? 'ok' : '') + '">' + m.rest.got + ' of ' + m.rest.need + ' ' + m.rest.unit + (m.restTo != null && m.rest.got < m.rest.need ? ' · needed before ' + absT(m.restTo, ref) : '') + '</small>';
    if (m.nights) h += '<small class="' + (m.nights.got >= m.nights.need && m.nights.pair !== false ? 'ok' : '') + '">' + m.nights.got + ' of ' + m.nights.need + ' night rest breaks' + (m.nights.pair == null ? '' : m.nights.pair ? ' · 2 on consecutive days: yes' : ' · 2 on consecutive days: not yet') + (m.restTo != null && (m.nights.got < m.nights.need || m.nights.pair === false) ? ' · needed before ' + absT(m.restTo, ref) : '') + '</small>';
    return '<div class="meter">' + h + '</div>';
  }
  function metersHTML(st, ref) {
    var L = st.m.list, br = L.filter(function (x) { return x.group === 'break'; }), rest = L.filter(function (x) { return x.group !== 'break'; }), h = '';
    if (br.length) {
      var worst = br[0]; br.forEach(function (x) { if (x.max - x.used < worst.max - worst.used) worst = x; });
      h += meterHTML({ id: 'brk', label: 'Short rest breaks', max: worst.max, used: worst.used, from: worst.from, to: worst.to, P: worst.P }, ref);
    }
    return h + rest.map(function (m) { return meterHTML(m, ref); }).join('');
  }
  function absD(abs) { return fmtDay(AN.d0 + Math.floor(abs / D)) + ' ' + clock(abs); }
  function dur(sl) { var h = Math.floor(sl / 4), m = (sl % 4) * 15; return h ? h + 'h' + (m ? ' ' + m + 'm' : '') : m + ' minutes'; }
  // Where a breach comes from: the period, the entries that were counted, and the entry to check first
  function whereHTML(f, parts) {
    var none = parts ? { clue: [], body: '' } : '';
    if (!f.W || !FM.explain || f.rule === 'reset') return none;
    var x; try { x = FM.explain(f.W, f.opt, cfgOf(f.opt), f); } catch (e) { return none; }
    if (!x || !x.kind) return none;
    var clue = [], L = [], go = [], head = '', last = '', nOf = function (abs) { return AN.d0 + Math.floor(abs / D); }, addGo = function (abs) { var n = nOf(abs); if (go.indexOf(n) < 0) go.push(n); };
    var li = function (ok, t) { return '<li class="' + (ok ? 'ok' : 'no') + '"><i>' + (ok ? '✓' : '✗') + '</i><span>' + esc(t) + '</span></li>'; };
    var range = function (a, b) { return absD(a) + ' to ' + (nOf(a) === nOf(b) ? clock(b) : absD(b)); };
    if (x.start && x.start.lone) { clue.push('This period starts at a very short work entry: ' + dur(x.start.len) + ' on ' + absD(x.start.at) + '. Check that entry is right.'); addGo(x.start.at); }
    if (x.kind === 'rest') {
      head = x.blocks ? 'Rests of 7 hours or more in this period:' : 'Rests of ' + (x.need % 4 ? dur(x.need) : x.need / 4 + ' hours') + ' in a row, or close to it, in this period' + (x.want > 1 ? ' (you need ' + x.want + ')' : '') + ':';
      x.rests.forEach(function (r) {
        if (r.ok) L.push(li(true, range(r.s, r.e) + ' · ' + dur(r.len)));
        else if (r.cut) { L.push(li(false, absD(r.s) + ' onward · only ' + dur(r.len) + ' of this rest is inside the period')); addGo(r.s); }
        else { L.push(li(false, range(r.s, r.e) + ' · ' + dur(r.len) + ' · ' + dur(r.shortBy) + ' short')); addGo(r.s); if (r.shortBy <= 8 && !x.blocks) clue.push('Your rest on ' + fmtDay(nOf(r.s)) + ' was ' + dur(r.len) + '. That is ' + dur(r.shortBy) + ' short of ' + (x.need % 4 ? dur(x.need) : x.need / 4 + ' hours') + '.'); }
      });
      if (f.slots && f.slots.length) last = 'After ' + absD(f.at) + ' there was no time left in this period for the rest. Work after that time is marked red.';
    } else if (x.kind === 'night') {
      var good = x.nights.filter(function (q) { return q.ok; }), miss = x.nights.filter(function (q) { return !q.ok; });
      head = 'A night rest is 7 hours in a row between 10pm and 8am. This period has ' + x.got + ' of the ' + x.need + ' it needs' + (x.pair ? ', and 2 must be on days next to each other' : '') + '.';
      if (good.length) L.push(li(true, 'Counted: ' + good.map(function (q) { return fmtDay(AN.d0 + q.k) + ' night'; }).join(', ')));
      miss.forEach(function (q) {
        var key = f.at >= q.lo && f.at < q.hi, det = q.best >= 16 || key;
        L.push(li(false, fmtDay(AN.d0 + q.k) + ' night: ' + (det ? 'work ' + q.works.map(function (w) { return clock(w.s) + ' to ' + clock(w.e); }).join(', ') + '. Longest rest between 10pm and 8am was ' + dur(q.best) + '.' : 'worked through it. Longest rest was ' + dur(q.best) + '.') + (key ? ' This is the night that decided it.' : '') + (!key && q.best >= 20 ? ' Only ' + dur(28 - q.best) + ' short.' : '')));
        if (q.works.length && (key || q.best >= 16)) addGo(q.works[0].s);
      });
      if (f.slots && f.slots.length) last = 'The work at ' + absD(f.at) + ' took away the last night rest this period could still use. Work in that night is marked red.';
    } else {
      head = (x.ln ? 'Long/night work' : 'Work') + ' counted in this period:';
      if (x.runs) x.runs.forEach(function (w) { L.push('<li><i>•</i><span>' + esc(range(w.s, w.e) + ' · ' + dur(w.e - w.s)) + '</span></li>'); });
      else x.days.forEach(function (q) { if (q.w) L.push('<li><i>•</i><span>' + esc(fmtDay(AN.d0 + q.k) + ' · ' + dur(q.w)) + '</span></li>'); });
      last = 'Total ' + dur(x.used) + '. The limit is ' + dur(x.max) + '. Over by ' + dur(x.over) + ', from ' + absD(f.at) + '.';
      addGo(f.at);
    }
    if (f.slots && f.slots.length) addGo(f.at);
    var body = '<p><b>Period checked:</b> ' + esc(absD(x.from) + ' to ' + absD(x.to)) + '</p><p>' + esc(head) + '</p><ul class="wl">' + L.join('') + '</ul>' + (last ? '<p>' + esc(last) + '</p>' : '')
      + '<div class="tools">' + go.slice(0, 5).map(function (n) { return '<button type="button" class="btn sm" data-go="' + n + '">Open ' + fmtDay(n) + '</button>'; }).join('') + '</div><p class="hint">Only change an entry if it was recorded wrong. If the work was real, the record must stay as it is.</p>';
    if (parts) return { clue: clue, body: body };
    return clue.map(function (t) { return '<p class="clue">' + esc(t) + '</p>'; }).join('') + '<details class="where"><summary>Show me where</summary>' + body + '</details>';
  }
  // Phones: breaches of the day right under the blocks, one short line each. Tap a line for the details.
  function stripHTML(list) {
    if (!list.length) return '';
    return '<div class="bstrip" id="bstrip" role="alert">' + list.map(function (f) { var w = whereHTML(f, true); return '<details class="bsi"><summary><b>' + esc(f.label) + '</b><span>' + esc(f.msg.split('. ')[0].replace(/\.$/, '') + '.') + (w.clue.length ? ' ' + esc(w.clue[w.clue.length - 1]) : '') + '</span><i aria-hidden="true">›</i></summary><div class="where">' + (w.clue.length > 1 ? w.clue.slice(0, -1).map(function (t) { return '<p class="clue">' + esc(t) + '</p>'; }).join('') : '') + (w.body || '<p>' + esc(f.msg) + '</p>') + '</div></details>'; }).join('') + '</div>';
  }
  function issueHTML(f) {
    return '<div class="issue' + (f.warn ? ' warn' : '') + '"><b>' + (f.review ? 'Needs review · ' : '') + esc(f.label) + '</b>' + esc(f.msg) + '<small>' + (f.to > f.from ? 'Period ' + absD(f.from) + ' to ' + absD(f.to) + ' · ' : '') + (f.kind === 'work' ? 'over from ' : 'by ') + absD(f.at) + '</small>' + whereHTML(f) + '</div>';
  }

  // Smart tips before work is recorded on today or a future day. go(start) records work from that slot.
  function coachGate(n, a, b, go) {
    var adv = S.settings.tips !== false && window.WDCoach && n >= nowBase().n ? window.WDCoach.check(n, a) : null;
    if (!adv) return go(a);
    if (adv.kind === 'tip') { go(a); toast(adv.text, 9000); return; }
    window.WDCoach.ask(adv, clock(a), function (choice) {
      if (choice === 'go') go(a);
      else if (choice === 'wait') { if (adv.rel != null && adv.rel < b) { go(adv.rel); toast('Work now starts at ' + clock(adv.rel) + '.'); } else toast('Rest kept. Add your work from ' + adv.untilText + '.', 7000); }
    });
  }
  /* ---------- diary ---------- */
  function renderDiary() {
    var nw = nowBase(), n = focus, A = analyseAll(n), off = (n - A.d0) * D, s = getS(n), opt = optOf(n), isToday = n === nw.n;
    var w = 0, lnc = 0, i; for (i = 0; i < D; i++) { if (s[i] === 'w') w++; if (A.ln[off + i]) lnc++; }
    var dayF = A.findings.filter(function (f) { return (f.at >= off && f.at < off + D) || (f.slots || []).some(function (x) { return x >= off && x < off + D; }); });
    var bad = dayF.filter(function (f) { return !f.warn; }).length;
    var T = isToday ? off + nw.i + (s[nw.i] === 'w' ? 1 : 0) : off + D, st = standing(n, T);
    var d = S.days[keyOf(n)] || {};
    var cells = '';
    for (var h = 0; h < 24; h++) {
      cells += '<div class="hr"><div class="t"><span>' + hourLab(h) + '</span></div><div class="bs">';
      for (var q = 0; q < 4; q++) { i = h * 4 + q; cells += '<button type="button" class="b" data-i="' + i + '" tabindex="' + (i === 0 ? 0 : -1) + '" aria-label="' + clock(i) + '"></button>'; }
      cells += '</div></div>';
    }
    var html = '<div class="wrap"><div class="daybar" id="daybar"><div class="day"><span class="dname">' + fmtDay(n) + '<span class="yr"> ' + new Date(n * 864e5).getUTCFullYear() + '</span></span>' + (n > nw.n ? ' <span class="chip">Plan</span>' : isToday ? ' <span class="chip ok">Today</span>' : '') + (archived(n) ? ' <span class="chip">Archived · not counted</span>' : bad ? ' <button type="button" class="chip bad" id="isschip" aria-label="Show ' + bad + ' issue' + (bad > 1 ? 's' : '') + '">' + bad + ' issue' + (bad > 1 ? 's' : '') + '</button>' : w ? ' <span class="chip ok">Within limits</span>' : ' <span class="chip">No work</span>') + (function () { var pg = pageOf(n); return pg ? ' <span class="chip" id="pgchip" title="' + (pg.no ? 'Book ' + esc(pg.no) + ', ' : '') + 'page ' + window.WDBooks.fmtPage(pg.page) + '"><span class="pgl">' + (pg.no ? 'Book ' + esc(pg.no) + ' · ' : '') + 'Page </span><span class="pgs">Pg </span>' + window.WDBooks.fmtPage(pg.page) + '</span>' : ''; })() + '</div>'
      + '<div class="daynav"><button class="btn" id="prev" aria-label="Previous day">‹</button><button class="btn" id="today">Today</button><input type="date" id="pick" aria-label="Go to date" value="' + keyOf(n) + '"><button class="btn" id="next" aria-label="Next day">›</button></div>' + (n < nw.n ? lockBar(n) : '') + (n >= nw.n && window.WDPlan && window.WDPlan.quick ? '<div class="canwork" id="canwork" role="status"><b>Checking…</b></div>' : '') + '</div>'
      + '<div class="cols"><div class="stack">'
      + '<div class="card stack sheetcard" style="gap:12px">'
      + '<div class="readout" id="readout"></div>'
      + '<div class="sheet" id="sheet" role="group" aria-label="15 minute blocks for ' + fmtDay(n) + '">' + cells + '</div>' + stripHTML(dayF.filter(function (f) { return !f.warn; }))
      + '<div class="dtools' + (window.WDOffice ? '' : ' five') + '">' + optSelect('dayopt', opt) + '<button class="btn" id="addshift">Add shift</button>' + (window.WDOffice ? '<button class="btn" id="bookview">Book view</button><button class="btn" id="sendpages">Send pages</button>' : '') + '<button class="btn" id="copyprev">Copy yesterday</button><button class="btn" id="undo"' + (undo.length ? '' : ' disabled') + '>Undo</button><button class="btn danger" id="clear"' + (w ? '' : ' disabled') + '>Clear day</button></div>'
      + '<div class="legend"><span><i class="w"></i>Work</span><span><i></i>Rest</span><span><i class="n"></i>Night rest hours (10pm to 8am)</span>' + (opt === 'bfm' ? '<span><i class="l"></i>Long/night work</span>' : '') + '<span><i class="x"></i>Over a limit</span></div>'
      + (Object.keys(S.days).length < 3 ? '<p class="hint">Drag across the blocks to add work. Start the drag on a work block to remove it. On a phone, swipe sideways or press and hold to start.</p>' : '') + '</div>'
      + '<div class="card line"><h3>Daily sheet line</h3>' + sheetLine(s) + '</div>'
      + changesHTML(n, s, d)
      + '</div><div class="stack">'
      + (archived(n) ? '<div class="card"><p class="note warn" style="margin:0"><b>Archived day.</b> You made a fresh start with a new work diary on ' + esc(fmtDay(freshCutN(), true)) + '. This day is kept, but it is not counted in your hours or checks. To count it again, go to More, My work diary books.</p></div>' : '')
      + '<div class="card"><h3>Checks for this day</h3><div class="issues">' + (function () { var dc = dstChange(n); return dc ? '<div class="issue warn"><b>Daylight saving</b>Clocks go ' + (dc > 0 ? 'forward' : 'back') + ' ' + hm(Math.abs(dc) / 15) + ' on this day in ' + esc(S.settings.base) + '. Keep recording in your base time and write the change in Comments. The app counts this day as 24 hours, so check your totals by hand.</div>' : ''; })() + dayNotes(n).map(function (x) { return '<div class="issue warn"><b>Finish your record</b>' + esc(x) + '</div>'; }).join('') + loneBlocks(n).map(function (i) { return '<div class="issue warn" data-lone><b>Check this entry</b>Only 15 minutes of work at ' + clock(i) + ', with rest before and after. If it was a slip of the finger, remove it. One block can change where your 7-day and 14-day periods start.</div>'; }).join('') + (archived(n) ? '<div class="clean">Not checked: archived day.</div>' : dayF.length ? dayF.map(issueHTML).join('') : '<div class="clean">✓ ' + (w ? 'No limit is broken by this day\'s entries.' : 'No work recorded. Counted as rest.') + '</div>') + '</div></div>'
      + '<div class="card"><h3>' + (isToday ? 'Where you stand now' : 'Standing at the end of this day') + '</h3><div class="meters">' + metersHTML(st, n) + '</div></div>'
      + '<div class="card form" style="grid-template-columns:1fr"><h3>Day details</h3><label>Number plate<input id="plate" value="' + esc(d.plate != null ? d.plate : startPlate(n)) + '" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false"></label><label>Time of daily check (if your employer needs it)<input type="time" id="d-chk" value="' + esc(d.chk || '') + '"></label>' + (opt === 'std2' || opt === 'bfm2' ? '<label>Two-up driver name<input id="d-co" value="' + esc(d.co || '') + '" autocomplete="off"></label><label>Two-up driver licence number<input id="d-colic" inputmode="numeric" value="' + esc(d.colic || '') + '" autocomplete="off"></label>' : '') + '<label class="chk" style="flex-direction:row"><input type="checkbox" id="d-fit"' + (d.fit ? ' checked' : '') + '> Fit for duty</label><label>Comments (delays, officer notes)<textarea id="note">' + esc(d.note || '') + '</textarea></label></div>'
      + '</div></div></div>';
    main.innerHTML = html; topOpt(n);
    clearInterval(lockTick); lockTick = null;
    var isLk = locked(n);
    on('lk-open', function () { setUnlock(true); renderDiary(); toast('Unlocked for ' + (lockMin() >= 60 ? lockMin() / 60 + ' hour' + (lockMin() > 60 ? 's' : '') : lockMin() + ' minutes') + '. Change the time under More.', 5000); });
    on('lk-shut', function () { setUnlock(false); renderDiary(); });
    if (lockable(n) && !isLk) lockTick = setInterval(function () { // the countdown; when it ends the day locks again
      var cd = document.getElementById('lk-cd'); if (!cd) { clearInterval(lockTick); lockTick = null; return; }
      if (Date.now() >= unlockUntil()) { clearInterval(lockTick); lockTick = null; if (!document.querySelector('.modal')) renderDiary(); return; }
      cd.textContent = lockLeft();
    }, 1000);
    if (isLk) { ['addshift', 'clear', 'dayopt'].forEach(function (id) { var el = document.getElementById(id); if (el) { el.disabled = true; el.title = 'This day is locked'; } }); var shk = document.getElementById('sheet'); if (shk) shk.classList.add('lockd'); }
    on('isschip', function () { var st = document.getElementById('bstrip'), vis = st && st.offsetParent !== null, t = vis ? st : main.querySelector('.issues'); if (vis) { var d0 = st.querySelector('details'); if (d0) d0.open = true; } if (t) t.scrollIntoView({ behavior: 'smooth', block: vis ? 'nearest' : 'start' }); });
    var db = document.getElementById('daybar'); if (db) main.style.setProperty('--dbh', db.offsetHeight + 'px');
    fitSheet();
    var cw = document.getElementById('canwork');
    if (cw) setTimeout(function () {
      if (!cw.isConnected) return; var q = null; try { q = window.WDPlan.quick(n); } catch (e) {}
      if (!q) { cw.remove(); } else {
        var cls = 'ok', top, sub, full;
        if (q.planned) { cls = 'info'; top = hm(q.planned) + ' in diary'; sub = q.lnLeft != null ? hm(q.lnLeft) + ' long/night left' : ''; full = hm(q.planned) + ' work is already in the diary for this shift.' + (q.lnLeft != null ? ' Long/night left after it: ' + hm(q.lnLeft) + '.' : ''); }
        else if (!q.work) { cls = 'bad'; top = 'Cannot work this day'; sub = q.stopWhy || ''; full = 'You cannot work this day.' + (q.stopWhy ? ' Reason: ' + q.stopWhy + '.' : ''); }
        else {
          if (q.work < 32) cls = 'warn';
          var from = q.fromNow ? ' from now' : ' from ' + clock(q.firstS) + (q.nextDay ? ' (after midnight)' : '');
          top = 'Can work ' + hm(q.work) + from; sub = q.work < 56 && q.stopWhy ? 'limit: ' + q.stopWhy : q.lnBefore != null ? hm(q.lnBefore) + ' long/night left' : '';
          full = 'You can work ' + hm(q.work) + from + '. ' + (q.ln ? 'Uses ' + [q.night ? hm(q.night) + ' night' : '', q.long ? hm(q.long) + ' long' : ''].filter(Boolean).join(' + ') + '.' : 'No long/night hours used.') + (q.lnBefore != null ? ' ' + hm(q.lnBefore) + ' long/night left before it.' : '') + (q.wait && q.waitWhy ? ' Starts late: ' + q.waitWhy + '.' : '') + (q.work < 56 && q.stopWhy ? ' Limit: ' + q.stopWhy + '.' : '');
        }
        cw.className = 'canwork ' + cls; cw.innerHTML = '<b>' + esc(top) + '</b>' + (sub ? '<small> · ' + esc(sub) + '</small>' : ''); cw.onclick = function () { toast(full, 8000); };
      }
      if (db) main.style.setProperty('--dbh', db.offsetHeight + 'px');
      fitSheet();
    }, 30);
    paintCells(n, A, isToday ? nw.i : -1);
    setReadout(null, w, lnc, opt);
    bindDiary(n, w, lnc, opt);
  }
  function paintCells(n, A, nowI) {
    var off = (n - A.d0) * D, s = getS(n);
    main.querySelectorAll('.b').forEach(function (b) {
      var i = +b.dataset.i, c = 'b';
      if (s[i] === 'w') { c += ' w'; if (A.flags[off + i] === 2) c += ' x'; else if (A.flags[off + i] === 1) c += ' q'; else if (A.ln[off + i] && optOf(n) === 'bfm') c += ' ln'; }
      else if (i < 32 || i >= 88) c += ' n';
      if (i === nowI) c += ' now';
      b.className = c; b.setAttribute('aria-pressed', s[i] === 'w');
    });
  }
  function setReadout(sel, w, lnc, opt) {
    var r = document.getElementById('readout'); if (!r) return;
    if (sel) { r.className = 'readout ' + (sel.add ? 'act' : 'del'); r.innerHTML = '<span><span class="lab">' + (sel.add ? 'Add work' : 'Remove work') + '</span><b>' + clock(sel.a) + ' to ' + (sel.b === D ? clock(0) : clock(sel.b)) + '</b></span><span><b>' + hm(sel.b - sel.a) + '</b></span>'; }
    else { r.className = 'readout'; r.innerHTML = '<span><span class="lab">Work</span><b>' + hm(w) + '</b></span><span><span class="lab">Rest</span><b>' + hm(D - w) + '</b></span>' + (opt === 'bfm' ? '<span><span class="lab">Long/night</span><b>' + hm(lnc) + '</b></span>' : ''); }
  }
  function sheetLine(s) {
    var X0 = 86, CW = 9, yW = 26, yR = 62, x, i, p = '', cur = null, night = '';
    night += '<rect x="' + X0 + '" y="8" width="' + 32 * CW + '" height="72" fill="var(--night)" opacity=".7"/><rect x="' + (X0 + 88 * CW) + '" y="8" width="' + 8 * CW + '" height="72" fill="var(--night)" opacity=".7"/>';
    var ticks = '';
    for (i = 0; i <= 24; i++) { x = X0 + i * 4 * CW; ticks += '<line x1="' + x + '" y1="8" x2="' + x + '" y2="80" stroke="var(--line)" stroke-width="1"/><text x="' + x + '" y="94" text-anchor="middle" font-size="11" fill="var(--muted)">' + (i === 0 || i === 24 ? 'mid' : i === 12 ? 'noon' : (S.settings.clock == 12 ? (i % 12) : i)) + '</text>'; }
    for (i = 0; i < D; i++) { var y = s[i] === 'w' ? yW : yR; x = X0 + i * CW; if (cur === null) p += 'M' + x + ' ' + y; else if (y !== cur) p += 'V' + y; p += 'H' + (x + CW); cur = y; }
    return '<svg viewBox="0 0 960 100" role="img" aria-label="Work and rest line for the day" style="min-width:560px"><g font-family="Barlow, Arial, sans-serif">' + night + ticks
      + '<text x="4" y="' + (yW + 4) + '" font-size="12" font-weight="600" fill="var(--ink)">MY WORK</text><text x="4" y="' + (yR + 4) + '" font-size="12" font-weight="600" fill="var(--ink)">MY REST</text>'
      + '<line x1="' + X0 + '" y1="' + yW + '" x2="' + (X0 + 96 * CW) + '" y2="' + yW + '" stroke="var(--line)" stroke-dasharray="2 4"/><line x1="' + X0 + '" y1="' + yR + '" x2="' + (X0 + 96 * CW) + '" y2="' + yR + '" stroke="var(--line)" stroke-dasharray="2 4"/>'
      + '<path d="' + p + '" fill="none" stroke="var(--work)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/></g></svg>';
  }
  // After a rest the truck has not moved: the next "start work" gets the place and odometer of the "start rest".
  /* ---------- trucks: a change of truck is saved on a work or rest change as ev[slot].v (new plate) ---------- */
  var plateMemo = null;
  function isChange(n, i) { var s = getS(n), before = i === 0 ? getS(n - 1)[D - 1] : s[i - 1]; return s[i] !== before; }
  function truckIndex() { // truck changes and days with their own plate, oldest first
    if (plateMemo) return plateMemo;
    var T = [], P = [];
    Object.keys(S.days).sort().forEach(function (k) {
      var d = S.days[k], ev = d.ev, n = null;
      if (d.plate != null && d.plate !== '') P.push(dayNum(k));
      if (ev) Object.keys(ev).map(Number).sort(function (a, b) { return a - b; }).forEach(function (sl) { if (ev[sl] && ev[sl].v) { if (n == null) n = dayNum(k); if (isChange(n, sl)) T.push({ n: n, slot: sl, v: ev[sl].v }); } });
    });
    plateMemo = { T: T, P: P }; Promise.resolve().then(function () { plateMemo = null; });
    return plateMemo;
  }
  function startPlate(n) { // the truck at the start of day n
    var d = S.days[keyOf(n)]; if (d && d.plate != null && d.plate !== '') return d.plate;
    var X = truckIndex(), tc = null, pd = null, i;
    for (i = X.T.length - 1; i >= 0; i--) if (X.T[i].n < n) { tc = X.T[i]; break; }
    for (i = X.P.length - 1; i >= 0; i--) if (X.P[i] < n) { pd = X.P[i]; break; }
    return tc && (pd == null || pd <= tc.n) ? tc.v : S.settings.plate || '';
  }
  function plateAt(n, i) { // the truck in use at slot i of day n
    var ev = (S.days[keyOf(n)] || {}).ev || {}, best = -1;
    for (var k in ev) if (ev[k] && ev[k].v && +k <= i && +k > best && isChange(n, +k)) best = +k;
    return best >= 0 ? ev[best].v : startPlate(n);
  }
  function truckChanges(n) { var ev = (S.days[keyOf(n)] || {}).ev || {}; return Object.keys(ev).map(Number).filter(function (k) { return ev[k] && ev[k].v && isChange(n, k); }).sort(function (a, b) { return a - b; }); }
  function truckDialog(n, slot, done, newAt) { // newAt: a change whose odometer is known to be the new truck's
    var s = getS(n), list = []; for (var i = 0; i < D; i++) if (isChange(n, i)) list.push(i);
    if (!list.length) return toast('Add your work for this day first. A truck change is saved at a work or rest change.', 7000);
    if (slot == null || list.indexOf(slot) < 0) { var nb = nowBase(), cut = n === nb.n ? nb.i : D; slot = list[0]; list.forEach(function (x) { if (x <= cut) slot = x; }); }
    modal('<h2>Change truck</h2><p class="hint">Use this when you move to another truck. The odometer check and your invoice then follow each truck on its own.</p><div class="form" style="grid-template-columns:1fr">'
      + '<label>When did you change?<select id="tk-at">' + list.map(function (x) { return '<option value="' + x + '"' + (x === slot ? ' selected' : '') + '>' + clock(x) + ' · ' + (s[x] === 'w' ? 'Start work' : 'Start rest') + '</option>'; }).join('') + '</select></label>'
      + '<label>New truck number plate<input id="tk-plate" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false"></label>'
      + '<label>New truck odometer at the change<input id="tk-o" inputmode="numeric" pattern="[0-9]*" autocomplete="off"></label>'
      + '<label>Old truck odometer at the change<input id="tk-vo" inputmode="numeric" pattern="[0-9]*" autocomplete="off"></label></div><p class="hint" id="tk-was"></p>'
      + '<div class="acts" style="flex-wrap:wrap"><button class="btn pri" id="tk-ok" style="flex:1 1 100%">Save truck change</button><button class="btn danger" id="tk-rm" hidden>Remove this truck change</button><button class="btn" data-x>Cancel</button></div>', function (box, close) {
      var q = function (id) { return box.querySelector(id); }, fin = function () { close(); if (done) done(); else render(); };
      function fill() {
        var sl = +q('#tk-at').value, e = ((S.days[keyOf(n)] || {}).ev || {})[sl] || {}, old = plateAt(n, sl - 1);
        q('#tk-plate').value = e.v || ''; q('#tk-o').value = e.v ? e.o || '' : ''; q('#tk-rm').hidden = !e.v;
        var prev = lastOdoBefore(n, old, sl), lo = e.vo || '';
        if (!e.v && e.o) { if (sl === newAt || (s[sl] === 'w' && !e.c && prev !== null && odoNum(e.o) !== prev)) q('#tk-o').value = e.o; else lo = lo || e.o; } // a new reading typed at a start of work belongs to the new truck
        if (!lo && prev !== null) lo = String(prev);
        q('#tk-vo').value = lo; q('#tk-was').textContent = old ? 'Truck before this change: ' + old + '.' : 'No number plate is saved before this change. You can add your usual plate under More.';
      }
      q('#tk-at').addEventListener('change', fill); fill();
      q('#tk-ok').addEventListener('click', function () {
        var sl = +q('#tk-at').value, v = q('#tk-plate').value.trim().toUpperCase(), o = q('#tk-o').value.trim(), vo = q('#tk-vo').value.trim(), old = plateAt(n, sl - 1);
        if (!v) return toast('Enter the number plate of the new truck.');
        if (v === old) return toast(v + ' is already your truck at this time.');
        snapshot(); var d = day(n); d.ev = d.ev || {}; var e = Object.assign({}, d.ev[sl], { v: v }); delete e.c;
        if (o) e.o = o; else if (!(d.ev[sl] || {}).v && vo && e.o === vo) delete e.o; // the old truck's reading does not belong to the new truck
        if (vo) e.vo = vo; else delete e.vo;
        d.ev[sl] = e; d.t = Date.now(); dirty(n); addRego('truck', v); save(); fin(); toast('Truck changed to ' + v + ' at ' + clock(sl) + '.');
      });
      q('#tk-rm').addEventListener('click', function () { var sl = +q('#tk-at').value, d = day(n); if (!d.ev || !d.ev[sl]) return; snapshot(); if (d.ev[sl].vo) d.ev[sl].o = d.ev[sl].vo; delete d.ev[sl].v; delete d.ev[sl].vo; d.t = Date.now(); dirty(n); save(); fin(); toast('Truck change removed.' + (d.ev[sl].o ? ' Check the odometer at ' + clock(sl) + '.' : '')); });
    });
  }
  /* ---------- a change that is corrected to another time keeps its place and odometer ---------- */
  function changeList(n) { // work and rest changes from the day before n to two days after, as slots counted from day n
    var L = []; for (var d = n - 1; d <= n + 2; d++) { var st = getS(d); for (var i = 0; i < D; i++) if (isChange(d, i)) L.push({ abs: (d - n) * D + i, d: d, i: i, w: st[i] === 'w' }); }
    return L;
  }
  function stateStr(n) { return getS(n - 1) + getS(n) + getS(n + 1) + getS(n + 2); } // index = slot from day n, plus one day
  var freshCh = {}; // changes made by block edits in the last two minutes: 'day:slot:kind' -> time
  function followChanges(n, before, was) {
    var after = changeList(n), isAfter = {}, wasB = {}, moved = [], used = {}, now = stateStr(n), T = Date.now(), fk = function (c) { return c.d + ':' + c.i + ':' + c.w; };
    after.forEach(function (c) { isAfter[c.abs] = c; }); before.forEach(function (c) { wasB[c.abs + ':' + c.w] = 1; });
    after.forEach(function (c) { if (!wasB[c.abs + ':' + c.w]) freshCh[fk(c)] = T; });
    var evOf = function (c) { return ((S.days[keyOf(c.d)] || {}).ev || {})[c.i]; }, own = function (e) { return e && (e.p || e.o || e.v) && (!e.c || e.v); };
    before.forEach(function (o) {
      var e = evOf(o); if (!own(e)) return;                                   // nothing typed at this change
      if (isAfter[o.abs] && isAfter[o.abs].w === o.w) return;                 // the change is still where it was
      var best = null;
      after.forEach(function (c) {
        if (c.w !== o.w || c.abs === o.abs || used[c.abs] || own(evOf(c))) return; // same kind, and with no details of its own
        if (!(T - (freshCh[fk(c)] || 0) < 120000)) return; // only a change you have just made, not one that was already in the diary
        // it is the same change only if the work (or rest) it starts is the same one: made longer at the front, or cut shorter at the front
        var src = c.abs < o.abs ? now : was, lo = Math.min(c.abs, o.abs), hi = Math.max(c.abs, o.abs), ch = o.w ? 'w' : 'r', same = true;
        for (var x = lo; x <= hi && same; x++) if (src[x + D] !== ch) same = false;
        if (same && (!best || Math.abs(c.abs - o.abs) < Math.abs(best.abs - o.abs))) best = c;
      });
      if (!best) return;
      used[best.abs] = 1; var ne = Object.assign({}, e); delete ne.c;
      var dn = day(best.d); dn.ev = dn.ev || {}; dn.ev[best.i] = ne; dn.t = Date.now(); dirty(best.d);
      var od = day(o.d); delete od.ev[o.i]; od.t = Date.now(); dirty(o.d);
      moved.push((e.p && e.o ? 'Place and odometer' : e.p ? 'Place' : e.o ? 'Odometer' : 'Truck change') + ' moved to ' + clock(best.i) + (best.d !== o.d ? ' ' + fmtDay(best.d) : '') + '.');
    });
    return moved.join(' ');
  }
  function editBlocks(n, fn) { // every block edit on the Diary page goes through here
    if (locked(n)) { lockSay(); return; }
    var before = changeList(n), was = stateStr(n); snapshot(); fn(); var msg = followChanges(n, before, was); save(); renderDiary(); if (msg) toast(msg, 6000);
  }
  /* ---------- lock: days older than yesterday cannot be changed by a stray tap ---------- */
  var LOCKKEY = 'workdiary.unlock', lockTick = null, lockSaid = 0;
  function lockMin() { var m = S.settings.lockMin; return m == null ? 15 : +m || 0; } // 0 = lock is off
  function unlockUntil() { try { return +localStorage.getItem(LOCKKEY) || 0; } catch (e) { return 0; } }
  function lockable(n) { return lockMin() > 0 && n < nowBase().n - 1; }
  function locked(n) { return lockable(n) && Date.now() >= unlockUntil(); }
  function setUnlock(on) { try { if (on) localStorage.setItem(LOCKKEY, String(Date.now() + lockMin() * 60000)); else localStorage.removeItem(LOCKKEY); } catch (e) {} }
  function lockSay() { var t = Date.now(); if (t - lockSaid < 2500) return; lockSaid = t; toast('This day is locked. Tap Unlock above the blocks to change it.', 4000); }
  function lockLeft() { var ms = Math.max(0, unlockUntil() - Date.now()), sec = Math.ceil(ms / 1000), h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60; return (h ? h + ':' + pad(m) : m) + ':' + pad(x); }
  function lockBar(n) { // one slim row in the place of the Today strip: empty when locked, a small digital countdown when unlocked
    if (!lockable(n)) return '<div class="lockbar blank" id="lockbar" aria-hidden="true"></div>'; // same height, nothing shown: the blocks sit in the same place on every day
    return locked(n) ? '<div class="lockbar" id="lockbar"><span class="lk" aria-hidden="true"></span><span class="lt">Locked</span><button type="button" class="lb" id="lk-open">Unlock</button></div>'
      : '<div class="lockbar open" id="lockbar" role="status"><span class="lk" aria-hidden="true"></span><span class="lt">Unlocked</span><span class="dg" id="lk-cd" aria-label="Locks again in">' + lockLeft() + '</span><button type="button" class="lb" id="lk-shut">Lock now</button></div>';
  }
  function carry(n) {
    var s = getS(n), d = S.days[keyOf(n)], changed = false; if (!d) return false;
    for (var i = 0; i < D; i++) {
      var before = i === 0 ? getS(n - 1)[D - 1] : s[i - 1]; if (s[i] !== 'w' || before === 'w') continue;
      var e = (d.ev || {})[i]; if (e && !e.c && (e.p || e.o)) continue; // filled in by the driver
      var dn = n, j = i, steps = 0, src = null; // walk back to where this rest began
      while (steps++ < 4 * D) { var pj = j - 1, pd = dn; if (pj < 0) { pj = D - 1; pd = dn - 1; } if (getS(pd)[pj] === 'w') break; j = pj; dn = pd; }
      if (steps >= 4 * D) continue;
      src = ((S.days[keyOf(dn)] || {}).ev || {})[j]; if (!src || !(src.p || src.o)) continue;
      var tv = e && e.v ? e : null, wantO = tv ? undefined : src.o;
      if (e && e.c && e.p === src.p && e.o === wantO && e.k === src.k) continue;
      d.ev = d.ev || {}; d.ev[i] = { c: 1 }; if (tv) { d.ev[i].v = tv.v; if (tv.vo) d.ev[i].vo = tv.vo; } if (src.p) { d.ev[i].p = src.p; if (src.k) d.ev[i].k = src.k; } if (wantO) d.ev[i].o = wantO; changed = true;
    }
    if (changed) { d.t = Date.now(); dirty(n); save(); }
    return changed;
  }
  function changesHTML(n, s, d) {
    carry(n); d = S.days[keyOf(n)] || d;
    var prev = getS(n - 1)[D - 1], rows = '', ev = d.ev || {};
    for (var i = 0; i < D; i++) { var before = i === 0 ? prev : s[i - 1]; if (s[i] !== before) { var e = ev[i] || {}; rows += '<tr><td class="num">' + clock(i) + '</td><td>' + (s[i] === 'w' ? 'Start work' : 'Start rest') + (e.v ? '<small class="trk">Truck ' + esc(e.v) + '</small>' : '') + '</td><td><button type="button" class="place' + (e.p ? '' : ' empty') + '" data-place="' + i + '" aria-label="Place at ' + clock(i) + '">' + (e.p ? esc(e.p) + (e.k || e.c ? '<small>' + esc(KINDS[e.k] || '') + (e.c ? (KINDS[e.k] ? ' · ' : '') + 'same as rest' : '') + '</small>' : '') : 'Choose place') + '</button></td><td><input data-ev="' + i + '" data-f="o" inputmode="numeric" pattern="[0-9]*" value="' + esc(e.o || '') + '" placeholder="Odometer" aria-label="Odometer at ' + clock(i) + '"></td></tr>'; } }
    return '<div class="card"><div class="cardhead"><h3>Work and rest changes</h3>' + (rows ? '<button type="button" class="btn sm" id="tk-open">Change truck</button>' : '') + '</div>' + (rows ? '<div class="tw"><table class="chg"><thead><tr><th class="num">Time</th><th>Change</th><th>Place</th><th>Odometer</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '<p class="hint">No changes on this day.</p>') + '</div>';
  }

  function bindDiary(n, w, lnc, opt) {
    var sheet = document.getElementById('sheet'), s0 = getS(n);
    var sel = null, pend = null, holdT = null, lastPaint = [-1, -1];
    function idxAt(x, y) { var e = document.elementFromPoint(x, y); e = e && e.closest ? e.closest('.b') : null; return e && sheet.contains(e) ? +e.dataset.i : -1; }
    function nearest(x, y) { // pointer in a gap: use the closest block
      var best = -1, bd = 1e9; sheet.querySelectorAll('.b').forEach(function (b) { var r = b.getBoundingClientRect(), dx = Math.max(r.left - x, 0, x - r.right), dy = Math.max(r.top - y, 0, y - r.bottom), dd = dx * dx + dy * dy * 4; if (dd < bd) { bd = dd; best = +b.dataset.i; } }); return best;
    }
    function preview() {
      var a = Math.min(sel.start, sel.end), b = Math.max(sel.start, sel.end) + 1, bs = sheet.querySelectorAll('.b'), cls = sel.add ? 'pa' : 'pd';
      var lo = lastPaint[0] < 0 ? a : Math.min(a, lastPaint[0]), hi = lastPaint[1] < 0 ? b : Math.max(b, lastPaint[1]);
      for (var i = lo; i < hi; i++) bs[i].classList.toggle(cls, i >= a && i < b);
      lastPaint = [a, b]; setReadout({ a: a, b: b, add: sel.add }, w, lnc, opt);
    }
    function begin(i, pid) { sel = { start: i, end: i, add: s0[i] !== 'w', pid: pid, moved: false }; lastPaint = [-1, -1]; try { sheet.setPointerCapture(pid); } catch (e) {} preview(); }
    function commit() {
      var a = Math.min(sel.start, sel.end), b = Math.max(sel.start, sel.end) + 1, add = sel.add; sel = null;
      if (add) { renderDiary(); return coachGate(n, a, b, function (st) { editBlocks(n, function () { setRange(n, st, b, 'w'); }); }); }
      editBlocks(n, function () { setRange(n, a, b, 'r'); });
    }
    function cancel() { clearTimeout(holdT); pend = null; if (sel) { sel = null; renderDiary(); } }
    sheet.addEventListener('pointerdown', function (e) {
      var i = idxAt(e.clientX, e.clientY); if (i < 0 || (e.button && e.button !== 0)) return;
      if (locked(n)) { lockSay(); return; }
      if (e.pointerType === 'touch') {
        pend = { i: i, x: e.clientX, y: e.clientY, pid: e.pointerId };
        holdT = setTimeout(function () { if (pend) { var p = pend; pend = null; begin(p.i, p.pid); sel.moved = true; try { navigator.vibrate && navigator.vibrate(12); } catch (err) {} } }, 280);
      } else { e.preventDefault(); begin(i, e.pointerId); }
    });
    sheet.addEventListener('pointermove', function (e) {
      if (pend && e.pointerId === pend.pid) {
        var dx = Math.abs(e.clientX - pend.x), dy = Math.abs(e.clientY - pend.y);
        if (dx > 7 && dx > dy) { clearTimeout(holdT); var p = pend; pend = null; begin(p.i, p.pid); }
        else if (dy > 10) { clearTimeout(holdT); pend = null; }
      }
      if (!sel || e.pointerId !== sel.pid) return;
      var i = idxAt(e.clientX, e.clientY); if (i < 0) i = nearest(e.clientX, e.clientY);
      if (i >= 0 && i !== sel.end) { sel.end = i; sel.moved = true; preview(); }
    });
    sheet.addEventListener('pointerup', function (e) {
      clearTimeout(holdT);
      if (pend && e.pointerId === pend.pid) { var p = pend; pend = null; begin(p.i, p.pid); commit(); return; } // tap
      if (sel && e.pointerId === sel.pid) commit();
    });
    sheet.addEventListener('pointercancel', cancel);
    sheet.addEventListener('touchmove', function (e) { if (sel && e.cancelable) e.preventDefault(); }, { passive: false });
    sheet.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    sheet.addEventListener('keydown', function (e) {
      var b = e.target.closest('.b'); if (!b) return; var i = +b.dataset.i, cols = 24, j = i;
      if ((e.key === ' ' || e.key === 'Enter') && locked(n)) { e.preventDefault(); lockSay(); return; }
      if (e.key === 'ArrowRight') j = i + 1; else if (e.key === 'ArrowLeft') j = i - 1; else if (e.key === 'ArrowDown') j = i + cols; else if (e.key === 'ArrowUp') j = i - cols;
      else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); editBlocks(n, function () { setRange(n, i, i + 1, s0[i] === 'w' ? 'r' : 'w'); }); var nb = main.querySelector('.b[data-i="' + i + '"]'); if (nb) nb.focus(); return; }
      else return;
      e.preventDefault(); if (j >= 0 && j < D) { var t = sheet.querySelector('.b[data-i="' + j + '"]'); b.tabIndex = -1; t.tabIndex = 0; t.focus(); }
    });
    on('prev', function () { focus--; renderDiary(); }); on('next', function () { focus++; renderDiary(); });
    on('today', function () { focus = nowBase().n; renderDiary(); });
    document.getElementById('pick').addEventListener('change', function (e) { if (e.target.value) { focus = dayNum(e.target.value); renderDiary(); } });
    document.getElementById('dayopt').addEventListener('change', function (e) {
      var v = e.target.value, was = optOf(n), nm = FM.OPTIONS[v].name; e.target.value = was; if (v === was) return;
      modal('<h2>Change to ' + esc(nm) + ' from ' + esc(fmtDay(n)) + '?</h2><p class="hint">' + esc(nm) + ' rules will check ' + esc(fmtDay(n)) + ' and every day after it, until a later day that has its own hours option. Days before it stay on ' + esc(FM.OPTIONS[optOf(n - 1)].name) + '.</p><div class="acts"><button class="btn pri" id="do-ok">Change</button><button class="btn" data-x>Cancel</button></div>', function (box, close) {
        box.querySelector('#do-ok').addEventListener('click', function () { snapshot(); if (optOf(n - 1) === v) delete day(n).opt; else day(n).opt = v; day(n).t = Date.now(); dirty(n); tidyOpts(); save(); close(); render(); toast(nm + ' applies from ' + fmtDay(n) + ' onward.'); });
      });
    });
    on('undo', function () { var u = undo.pop(); if (!u) return; S.days = JSON.parse(u.days); for (var k in S.days) dirty(dayNum(k)); save(); renderDiary(); });
    on('clear', function () { if (locked(n)) return lockSay(); snapshot(); setRange(n, 0, D, 'r'); save(); renderDiary(); });
    on('copyprev', function () { snapshot(); var d = day(n); d.s = getS(n - 1); d.t = Date.now(); dirty(n); save(); renderDiary(); });
    on('addshift', function () { if (locked(n)) return lockSay(); shiftDialog(n); });
    on('sendpages', function () { pagesDialog(n); });
    on('bookview', function () { bookPage(n); });
    [['chk', 'value'], ['co', 'value'], ['colic', 'value'], ['fit', 'checked']].forEach(function (x) { var el = document.getElementById('d-' + x[0]); if (el) el.addEventListener('change', function () { day(n)[x[0]] = x[1] === 'checked' ? el.checked : el.value.trim(); day(n).t = Date.now(); dirty(n); save(); }); });
    document.getElementById('plate').addEventListener('change', function (e) { day(n).plate = e.target.value.trim().toUpperCase(); day(n).t = Date.now(); dirty(n); save(); });
    document.getElementById('note').addEventListener('change', function (e) { day(n).note = e.target.value; day(n).t = Date.now(); dirty(n); save(); });
    main.querySelectorAll('button[data-place]').forEach(function (b) { b.addEventListener('click', function () { placeDialog(n, +b.dataset.place); }); });
    on('tk-open', function () { var mt = {}; dayNotes(n, mt); truckDialog(n, mt.truckAt, null, mt.truckOdo); });
    main.querySelectorAll('input[data-ev]').forEach(function (inp) { inp.addEventListener('change', function () { var d = day(n); d.ev = d.ev || {}; d.ev[inp.dataset.ev] = d.ev[inp.dataset.ev] || {}; d.ev[inp.dataset.ev][inp.dataset.f] = inp.value.trim(); delete d.ev[inp.dataset.ev].c; d.t = Date.now(); dirty(n); save(); var bad = dayNotes(n).filter(function (x) { return /odometer (reading is lower|goes up)/i.test(x); })[0]; if (bad) toast(bad, 7000); }); });
  }
  function on(id, fn) { var e = document.getElementById(id); if (e) e.addEventListener('click', fn); }

  /* ---------- place picker ---------- */
  // The work diary asks for the name of the place at each work and rest change, for example a rest area, truck stop, suburb or town.
  var KINDS = { rest: 'Rest area', stop: 'Truck stop', fuel: 'Fuel station', town: 'Suburb or town', depot: 'Depot or customer' };
  var TOWNS = {
    VIC: 'Melbourne,Altona,Laverton,Derrimut,Truganina,Tottenham,Brooklyn,Sunshine,Campbellfield,Somerton,Epping,Thomastown,Tullamarine,Dandenong,Dandenong South,Hallam,Pakenham,Lyndhurst,Clayton,Port Melbourne,Footscray,Werribee,Geelong,Lara,Corio,Colac,Warrnambool,Portland,Hamilton,Ballarat,Ballan,Bacchus Marsh,Beaufort,Ararat,Stawell,Horsham,Nhill,Kaniva,Dimboola,Bendigo,Kyneton,Castlemaine,Echuca,Kerang,Swan Hill,Mildura,Ouyen,Sea Lake,Charlton,Wedderburn,St Arnaud,Shepparton,Nagambie,Seymour,Wallan,Kalkallo,Broadford,Avenel,Euroa,Violet Town,Benalla,Glenrowan,Wangaratta,Springhurst,Chiltern,Barnawartha,Wodonga,Cobram,Numurkah,Yarrawonga,Tocumwal,Traralgon,Morwell,Moe,Warragul,Sale,Bairnsdale,Lakes Entrance,Orbost,Cann River,Leongatha,Wonthaggi',
    NSW: 'Sydney,Eastern Creek,Wetherill Park,Smithfield,Prestons,Ingleburn,Minto,Chullora,Enfield,Port Botany,Banksmeadow,Erskine Park,St Marys,Penrith,Marulan,Goulburn,Yass,Jugiong,Gundagai,Tarcutta,Holbrook,Albury,Wagga Wagga,Narrandera,Hay,Balranald,Deniliquin,Finley,Jerilderie,West Wyalong,Forbes,Parkes,Dubbo,Gilgandra,Coonabarabran,Narrabri,Moree,Boggabilla,Tamworth,Armidale,Glen Innes,Tenterfield,Newcastle,Hexham,Beresfield,Tomago,Raymond Terrace,Bulahdelah,Taree,Kempsey,Port Macquarie,Coffs Harbour,Grafton,Ballina,Tweed Heads,Chinderah,Wollongong,Port Kembla,Nowra,Batemans Bay,Cooma,Bathurst,Orange,Lithgow,Cowra,Young,Griffith,Leeton,Broken Hill,Wilcannia,Cobar,Nyngan,Bourke,Pheasants Nest,Wyong,Ourimbah,Mittagong,Sutton Forest',
    QLD: 'Brisbane,Rocklea,Acacia Ridge,Wacol,Larapinta,Hemmant,Pinkenba,Lytton,Yatala,Stapylton,Ormeau,Ipswich,Gatton,Toowoomba,Warwick,Stanthorpe,Goondiwindi,Dalby,Miles,Roma,Charleville,Caboolture,Gympie,Maryborough,Childers,Gin Gin,Bundaberg,Gladstone,Rockhampton,Marlborough,Mackay,Proserpine,Bowen,Townsville,Ingham,Cairns,Emerald,Longreach,Mount Isa,Cloncurry,Charters Towers,Burpengary,Nudgee,Coomera',
    SA: 'Adelaide,Wingfield,Gepps Cross,Regency Park,Dry Creek,Port Adelaide,Gillman,Lonsdale,Murray Bridge,Tailem Bend,Keith,Bordertown,Mount Gambier,Naracoorte,Renmark,Berri,Port Augusta,Port Pirie,Whyalla,Ceduna,Coober Pedy,Port Wakefield,Nuriootpa,Two Wells,Monarto,Yamba,Pinnaroo,Lameroo',
    TAS: 'Hobart,Brighton,Launceston,Devonport,Burnie,Campbell Town,Oatlands,Bridgewater',
    ACT: 'Canberra,Fyshwick,Hume,Mitchell',
    WA: 'Perth,Kewdale,Welshpool,Hazelmere,Forrestfield,Kwinana,Northam,Kalgoorlie,Norseman,Eucla,Geraldton,Port Hedland',
    NT: 'Darwin,Katherine,Tennant Creek,Alice Springs'
  };
  var STATES = { 'Victoria': 'VIC', 'New South Wales': 'NSW', 'Queensland': 'QLD', 'South Australia': 'SA', 'Tasmania': 'TAS', 'Western Australia': 'WA', 'Northern Territory': 'NT', 'Australian Capital Territory': 'ACT' };
  var nearCache = null;
  function locate() { return new Promise(function (res, rej) { if (!navigator.geolocation) return rej({ code: 0 }); navigator.geolocation.getCurrentPosition(function (p) { res(p.coords); }, rej, { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 }); }); }
  function distKm(a, b, c, d) { var R = 6371, x = (c - a) * Math.PI / 180, y = (d - b) * Math.PI / 180, h = Math.sin(x / 2) * Math.sin(x / 2) + Math.cos(a * Math.PI / 180) * Math.cos(c * Math.PI / 180) * Math.sin(y / 2) * Math.sin(y / 2); return 2 * R * Math.asin(Math.sqrt(h)); }
  function getJSON(url, opt) { var ctl = new AbortController(), t = setTimeout(function () { ctl.abort(); }, 15000); return fetch(url, Object.assign({ signal: ctl.signal }, opt || {})).then(function (r) { clearTimeout(t); if (!r.ok) throw 0; return r.json(); }); }
  // The exact named stop at a spot (fuel station, rest area, truck stop, roadhouse), from one OpenStreetMap answer.
  // The place type decides. Words in the name count only when they are clear truck-stop words, so "Forrest Street" is not a rest area.
  function exactStop(j) {
    if (!j) return null;
    var type = String(j.type || '').toLowerCase(), cls = String(j.class || '').toLowerCase(), x = j.extratags || {}, name = String(j.name || '').trim();
    var fuel = type === 'fuel', rest = type === 'rest_area', serv = type === 'services' && cls === 'highway';
    var bare = false; if (!name && fuel) { name = String(x.brand || x.operator || '').trim(); bare = true; } // a brand alone is not a place name: the suburb is added later
    if (!name) return null;
    var words = /\b(road ?house|truck ?stop|truck parking|rest area|parking bay|service centre|travel centre)\b/i.test(name);
    if (!(fuel || rest || serv || (type === 'parking' && words) || ((cls === 'amenity' || cls === 'highway' || cls === 'tourism' || cls === 'shop') && words))) return null;
    var k = rest ? 'rest' : serv ? 'stop' : fuel ? (/truck|road ?house/i.test(name) || x.hgv === 'yes' || x.hgv === 'designated' ? 'stop' : 'fuel') : guessKind(name);
    return { p: k === 'rest' ? placeLabel(name, 'rest') : name, k: k, dist: 0, here: true, bare: bare };
  }
  // Suburb first, then town, then the road with its region: the name to use when there is no named stop
  function areaName(j) {
    var a = (j && j.address) || {}, st = STATES[a.state] || '';
    var sub = a.suburb || a.city_district || a.neighbourhood, town = a.town || a.city || a.village || a.hamlet || a.locality || a.municipality;
    var road = a.road || a.highway || '', nr = String(a.county || a.region || a.state_district || a.state || '').replace(/\s+(Shire|City|Regional|Rural City|District|Municipal)?\s*Council$/i, '');
    var name = sub || town || (road && nr ? road + ' near ' + nr : road || '');
    return name ? { p: name, k: 'town', dist: 0, st: st, road: a.road || '' } : null;
  }
  function backupArea(j) { // BigDataCloud: suburb or town only. It has no fuel station or rest area names.
    if (!j) return null;
    var inf = (j.localityInfo && Array.isArray(j.localityInfo.informative)) ? j.localityInfo.informative : [];
    var u = inf.filter(function (x) { return x && x.name && /suburb|locality|town|village|city/i.test(String(x.description || '')); })[0];
    var name = (u && u.name) || j.locality || j.city || '';
    return name ? { p: name, k: 'town', dist: 0, st: STATES[j.principalSubdivision] || '', road: '' } : null;
  }
  var AT_REST = 0.3, AT_FUEL = 0.15; // km: how close counts as being at a rest area or truck stop, and at a fuel station
  function nearby(lat, lon) { // exact spot and suburb from Nominatim (backup: BigDataCloud), stops around from Overpass (all OpenStreetMap data)
    var rev = getJSON('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&extratags=1&namedetails=1&accept-language=en&lat=' + lat + '&lon=' + lon)
      .then(function (j) { var t = areaName(j); if (!t) throw 0; return { town: t, exact: exactStop(j) }; })
      .catch(function () { // the device's own position, asked for by the driver: what this free service is for
        return getJSON('https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=' + encodeURIComponent(lat) + '&longitude=' + encodeURIComponent(lon) + '&localityLanguage=en').then(function (j) { var t = backupArea(j); return t ? { town: t, exact: null } : null; }).catch(function () { return null; });
      });
    var q = '[out:json][timeout:12];(nwr(around:30000,' + lat + ',' + lon + ')[highway~"^(rest_area|services)$"];nwr(around:10000,' + lat + ',' + lon + ')[amenity=fuel];);out center tags 90;';
    var poi = getJSON('https://overpass-api.de/api/interpreter', { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }).then(function (j) {
      return (j.elements || []).map(function (e) {
        var t = e.tags || {}, la = e.lat != null ? e.lat : e.center && e.center.lat, lo = e.lon != null ? e.lon : e.center && e.center.lon; if (la == null) return null;
        var fuel = t.amenity === 'fuel', k = fuel ? (t.hgv === 'yes' || t.hgv === 'designated' || /truck|roadhouse/i.test(t.name || '') ? 'stop' : 'fuel') : t.highway === 'services' ? 'stop' : 'rest';
        return { name: (t.name || (fuel ? t.brand || t.operator : '') || '').trim(), k: k, dist: distKm(lat, lon, la, lo), sub: t['addr:suburb'] || t['addr:city'] || '' };
      }).filter(Boolean);
    }).catch(function () { return null; });
    return Promise.all([rev, poi]).then(function (r) {
      var town = r[0] && r[0].town, exact = r[0] && r[0].exact, pois = r[1], items = [], seen = {};
      if (!town && !pois) throw { net: true };
      (pois || []).sort(function (x, y) { return x.dist - y.dist; });
      // you are AT a stop when the spot itself is one, or a named one is very close
      var hit = exact || null;
      if (!hit) (pois || []).some(function (x) { if (x.name && x.dist <= (x.k === 'fuel' ? AT_FUEL : AT_REST)) { hit = x; return true; } return false; });
      if (exact) { if (exact.bare && town) exact.p += ', ' + town.p; items.push(exact); seen[exact.p.toLowerCase()] = 1; }
      if (town) items.push(town);
      (pois || []).forEach(function (x) {
        var label = x.name;
        if (label && x.sub && label.toLowerCase().indexOf(x.sub.toLowerCase()) < 0) label += ', ' + x.sub;
        if (!label) { if (!town) return; label = (x.k === 'rest' ? 'Rest area' : x.k === 'stop' ? 'Truck stop' : 'Fuel station') + ' near ' + town.p; }
        if (x.k === 'rest') label = placeLabel(label, 'rest');
        var key = label.toLowerCase(); if (seen[key]) return; seen[key] = 1;
        var it = { p: label, k: x.k, dist: x.dist }; if (x === hit) { it.here = true; items.unshift(it); } else items.push(it);
      });
      return { items: items.slice(0, 16), partial: !town || !pois };
    });
  }
  function placeLabel(name, kind) {
    name = name.trim().replace(/\s+/g, ' ');
    if (kind === 'rest' && !/rest area|parking bay/i.test(name)) return name + ' rest area';
    if (kind === 'stop' && !/truck ?stop|roadhouse|service centre/i.test(name)) return name + ' truck stop';
    return name;
  }
  function guessKind(name) { return /rest area|parking bay/i.test(name) ? 'rest' : /truck ?stop|roadhouse|service centre/i.test(name) ? 'stop' : /\b(bp|ampol|shell|caltex|mobil|united|liberty|puma|metro|7-eleven|servo|fuel)\b/i.test(name) ? 'fuel' : 'town'; }
  function placeDialog(n, slot, opts) {
    opts = opts || {}; var done = opts.after || renderDiary;
    var cur = ((S.days[keyOf(n)] || {}).ev || {})[slot] || {}, saved = S.settings.places || [], nb = nowBase();
    var canGps = !HOSTED && !!navigator.geolocation, isNow = n === nb.n && Math.abs(slot - nb.i) <= 2, autoFind = canGps && (opts.auto || (isNow && !cur.p));
    modal('<h2>' + esc(opts.title || 'Place at ' + clock(slot)) + '</h2>' + (opts.odo ? '<div class="form" style="grid-template-columns:1fr"><label>Odometer<input id="pk-odo" inputmode="numeric" pattern="[0-9]*" autocomplete="off" value="' + esc(cur.o || '') + '" placeholder="Odometer reading"></label></div>' : '')
      + '<div class="form" style="grid-template-columns:1fr;margin-top:10px"><label>Place<input type="search" id="pk-q" placeholder="Suburb, rest area, truck stop or fuel station" autocomplete="off" value="' + esc(cur.p || '') + '"></label></div>'
      + '<p class="hint" id="pk-s" role="status" style="min-height:1.4em;margin:6px 0">' + (autoFind ? '' : 'Type the name, or pick one below.') + '</p>'
      + '<div class="plist" id="pk-l"></div>'
      + '<div class="acts" style="flex-wrap:wrap"><button class="btn pri" id="pk-save" style="flex:1 1 100%">Save</button>' + (canGps ? '<button class="btn" id="pk-gps">Find places near me</button>' : '') + (cur.p ? '<button class="btn danger" id="pk-x">Remove place</button>' : '') + (opts.odo ? '<button class="btn" id="pk-skip">Save without place</button>' : '<button class="btn" data-x>Cancel</button>') + '</div>', function (box, close) {
      var q = box.querySelector('#pk-q'), list = box.querySelector('#pk-l'), near = nearCache && Date.now() - nearCache.t < 180000 ? nearCache.items : null, gps = box.querySelector('#pk-gps'), stat = box.querySelector('#pk-s'), saveB = box.querySelector('#pk-save');
      var sel = cur.p ? { p: cur.p, k: cur.k || guessKind(cur.p) } : null, typed = false; // sel = the place the Save button will record
      function choose(x) { sel = { p: x.p, k: x.k }; q.value = x.p; typed = false; draw(); }
      function useNear(first) { var here = near && near.filter(function (x) { return x.here; })[0], town = near && near.filter(function (x) { return x.k === 'town'; })[0], top = here || town || (near && near[0]); if (first && top && !typed && !cur.p) choose(top); else draw(); } // the exact stop first, then the suburb
      function find() {
        if (gps) gps.disabled = true; stat.textContent = 'Finding where you are…';
        locate().then(function (c) { stat.textContent = 'Looking up the place name…'; return nearby(c.latitude, c.longitude); }).then(function (r) {
          near = r.items; nearCache = { t: Date.now(), items: near }; if (gps) gps.disabled = false;
          stat.textContent = near.length ? (r.partial ? 'Some results are missing. Check the name.' : 'This is where you are. Tap another place below if it fits better.') : 'Nothing found near you. Type the name.'; useNear(true);
        }).catch(function (e) {
          if (gps) gps.disabled = false;
          stat.textContent = e && e.code === 1 ? 'Location is blocked for this app. Allow it in your phone settings, or type the name.' : e && e.net ? 'No internet, so the name cannot be looked up. Type it, or pick one below.' : 'Could not get your location. Try again outside, or type the name.';
        });
      }
      if (gps) gps.addEventListener('click', function () { cur = Object.assign({}, cur, { p: '' }); typed = false; find(); });
      function pick(name, k, exact) {
        var label = exact ? name.trim() : placeLabel(name, k); if (!label) return;
        var d = day(n), oe = box.querySelector('#pk-odo'), rec = { p: label, k: k }; if (oe && oe.value.trim()) rec.o = oe.value.trim();
        d.ev = d.ev || {}; d.ev[slot] = Object.assign({}, d.ev[slot], rec); delete d.ev[slot].c; d.t = Date.now(); dirty(n);
        S.settings.places = [{ p: label, k: k, t: Date.now() }].concat(saved.filter(function (x) { return x.p.toLowerCase() !== label.toLowerCase(); })).slice(0, 150);
        touchSettings(); save(); close(); done();
      }
      function draw() {
        var t = typed ? q.value.trim().toLowerCase() : '', h = '', seen = {}, cnt = 0, cs = sel ? sel.p.toLowerCase() : '';
        var row = function (x, small, attr) { var on = cs && x.p.toLowerCase() === cs; return '<button type="button" data-p="' + esc(x.p) + '" data-k="' + x.k + '" ' + attr + (on ? ' aria-pressed="true"' : '') + '><span>' + esc(x.p) + '</span><small>' + small + (on ? ' · selected' : '') + '</small></button>'; };
        if (near) near.filter(function (x) { return !t || x.p.toLowerCase().indexOf(t) >= 0; }).forEach(function (x) { seen[x.p.toLowerCase()] = 1; h += row(x, KINDS[x.k] + (x.here ? ' · you are here' : x.k === 'town' ? ' · this area' : ' · ' + (x.dist < 10 ? x.dist.toFixed(1) : Math.round(x.dist)) + ' km'), 'data-exact="1"'); });
        saved.filter(function (x) { return !seen[x.p.toLowerCase()] && (!t || x.p.toLowerCase().indexOf(t) >= 0); }).slice(0, near && !t ? 4 : 8).forEach(function (x) { seen[x.p.toLowerCase()] = 1; h += row(x, (KINDS[x.k] || '') + ' · used before', 'data-saved="1"'); });
        if (t || !near) {
          var order = [S.settings.base].concat(Object.keys(TOWNS).filter(function (z) { return z !== S.settings.base; }));
          order.forEach(function (z) { (TOWNS[z] || '').split(',').forEach(function (name) {
            if (cnt >= 12 || seen[name.toLowerCase()]) return; var l = name.toLowerCase();
            if (t ? l.indexOf(t) === 0 || l.indexOf(' ' + t) >= 0 : z === S.settings.base) { cnt++; h += row({ p: name, k: 'town' }, z, ''); }
          }); });
        }
        list.innerHTML = h || '<button type="button" disabled><span style="color:var(--muted)">Type a name. Places you use are remembered for next time.</span></button>';
        var name = q.value.trim(); saveB.disabled = !name; saveB.textContent = name ? 'Save · ' + name : 'Save';
      }
      q.addEventListener('input', function () { typed = true; sel = null; draw(); });
      q.addEventListener('keydown', function (e) { if (e.key === 'Enter' && q.value.trim()) saveB.click(); });
      saveB.addEventListener('click', function () { var name = q.value.trim(); if (!name) return; if (sel && sel.p === name) pick(sel.p, sel.k, true); else pick(name, guessKind(name), true); });
      list.addEventListener('click', function (e) { var b = e.target.closest('button[data-p]'); if (b) pick(b.dataset.p, b.dataset.k, !!b.dataset.exact || !!b.dataset.saved); });
      var rm = box.querySelector('#pk-x'); if (rm) rm.addEventListener('click', function () { var d = day(n); if (d.ev && d.ev[slot]) { delete d.ev[slot].p; delete d.ev[slot].k; delete d.ev[slot].c; d.t = Date.now(); dirty(n); save(); } close(); done(); });
      var sk = box.querySelector('#pk-skip'); if (sk) sk.addEventListener('click', function () { var oe = box.querySelector('#pk-odo'); if (oe && oe.value.trim()) { var d = day(n); d.ev = d.ev || {}; d.ev[slot] = Object.assign({}, d.ev[slot], { o: oe.value.trim() }); delete d.ev[slot].c; d.t = Date.now(); dirty(n); save(); } close(); done(); });
      draw();
      setTimeout(function () {
        var oe = box.querySelector('#pk-odo'); if (oe) oe.focus();
        if (autoFind && !cur.p) { if (near) { stat.textContent = 'This is where you are. Tap another place below if it fits better.'; useNear(true); } else if (navigator.onLine) find(); else stat.textContent = 'No internet, so the name cannot be looked up. Type it, or pick one below.'; }
        else if (!oe && !cur.p) q.focus();
      }, 0);
    });
  }

  // Diary pages as a PDF in the work diary sheet layout, one day per page (the original APS Logbook page)
  /* ---------- real work diary book and page numbers ---------- */
  function pageOf(n) { return window.WDBooks.pageOf(S.settings.books, n, S.settings.pageSkip, function (i) { return getS(i).indexOf('w') >= 0; }); }
  // Fresh start after a lost, stolen, destroyed or damaged book: days before it are kept but not counted
  function freshCutN() { var c = window.WDBooks.freshCut(S.settings.books); return c ? dayNum(c) : null; }
  function archived(n) { var c = freshCutN(); return c != null && n < c; }
  function histInfo(n) { var opt = optOf(n); return window.WDBooks.history(S.settings.books, n, window.WDBooks.needDays(FM.analyse(new Uint8Array(D), opt, cfgOf(opt)).rules)); }
  // New work diary book: the questions from the NHVR work diary application form, then keep or archive older records
  function bookDialog() {
    var B = window.WDBooks, bl = B.list(S.settings.books), hasBook = bl.some(function (x) { return x.reason || x.no; }), today = keyOf(nowBase().n), curB = B.bookAt(S.settings.books, today);
    var hasOld = function (d) { return Object.keys(S.days).some(function (k) { return k < d && S.days[k].s && S.days[k].s.indexOf('w') >= 0; }); };
    var R = B.REASONS, states = ['NSW', 'VIC', 'QLD', 'SA', 'TAS', 'ACT', 'NT', 'WA'];
    modal('<h2>New work diary book</h2><p class="hint">Fill this in the same way as the NHVR work diary application form.</p>'
      + '<div class="stack" style="gap:8px"><b>Is this your first work diary?</b><div class="pick"><label><input type="radio" name="bk-first" value="1"' + (hasBook ? '' : ' checked') + '> Yes</label><label><input type="radio" name="bk-first" value="0"' + (hasBook ? ' checked' : '') + '> No</label></div></div>'
      + '<div class="stack" id="bk-why" style="gap:8px"><b>Why do you need a new diary?' + (curB && curB.no ? ' (book ' + esc(curB.no) + ')' : '') + '</b><div class="pick">' + ['completed', 'lost', 'stolen', 'destroyed', 'damaged'].map(function (k) { return '<label><input type="radio" name="bk-r" value="' + k + '"' + (k === 'completed' ? ' checked' : '') + '> ' + esc(R[k].label) + '</label>'; }).join('') + '</div>'
      + '<label class="form" id="bk-circ" hidden style="gap:4px"><span class="hint">What happened? (circumstances, as on the form)</span><textarea id="bk-text" maxlength="300" placeholder="Left behind at a truck stop"></textarea></label></div>'
      + '<div class="form"><label>Work diary number (on the new book)<input id="bk-no" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false"></label>'
      + '<label>Place of issue<input id="bk-place" autocomplete="off" placeholder="Bundamba"></label>'
      + '<label>State or territory<select id="bk-state"><option value=""></option>' + states.map(function (x) { return '<option' + (x === S.settings.base ? ' selected' : '') + '>' + x + '</option>'; }).join('') + '</select></label>'
      + '<label>Day of the first page you use<input type="date" id="bk-d" value="' + today + '"></label>'
      + '<label>First page number<input id="bk-p" type="text" inputmode="numeric" pattern="[0-9]*" value="00" autocomplete="off"></label></div>'
      + '<div class="stack" id="bk-keep" hidden style="gap:8px"><b>Do you want to keep your older records?</b><div class="pick col"><label><input type="radio" name="bk-k" value="keep" checked> Keep my older records and carry on (recommended)</label><label><input type="radio" name="bk-k" value="fresh"> Start from scratch</label></div>'
      + '<div id="bk-fresh" hidden class="stack" style="gap:8px"><p class="note warn"><b>Start from scratch.</b> Your hours and checks will start again from the first day of the new book. Your older records are <b>not deleted</b>: they are archived, shown as "not counted", and you can count them again at any time under More. A backup file is saved first.</p><p class="note warn">The app cannot see work before the fresh start, so 7-day and longer limits stay provisional until it has enough new records. Your old work still counts in law: check it from your supplementary records.</p><label class="pick"><input type="checkbox" id="bk-ok"> I understand</label></div></div>'
      + '<p class="note" id="bk-err" role="alert" hidden></p>'
      + '<div class="acts"><button class="btn" data-x>Cancel</button><button class="btn pri" id="bk-save">Save new book</button></div>', function (box, close) {
      var q = function (sel) { return box.querySelector(sel); }, val = function (name) { var x = box.querySelector('input[name="' + name + '"]:checked'); return x ? x.value : ''; };
      function sync() {
        var first = val('bk-first') === '1', r = first ? 'first' : val('bk-r'), lost = R[r] && R[r].lostLike, d = q('#bk-d').value;
        q('#bk-why').hidden = first; q('#bk-circ').hidden = !lost; q('#bk-keep').hidden = !(lost && hasOld(d)); q('#bk-fresh').hidden = q('#bk-keep').hidden || val('bk-k') !== 'fresh';
      }
      box.addEventListener('change', sync); sync();
      q('#bk-no').addEventListener('input', function (e) { var el = e.target, up = el.value.toUpperCase(); if (up !== el.value) el.value = up; });
      q('#bk-save').addEventListener('click', function () {
        var first = val('bk-first') === '1', r = first ? 'first' : val('bk-r'), fresh = !q('#bk-keep').hidden && val('bk-k') === 'fresh', err = q('#bk-err');
        var e = { d: q('#bk-d').value, no: q('#bk-no').value, p: parseInt(q('#bk-p').value, 10), place: q('#bk-place').value, state: q('#bk-state').value, reason: r, why: R[r].lostLike ? q('#bk-text').value : '', fresh: fresh };
        var msg = B.check(S.settings.books, e); if (!msg && fresh && !q('#bk-ok').checked) msg = 'Tick "I understand" to start from scratch, or choose to keep your older records.';
        if (msg) { err.textContent = msg; err.hidden = false; return; }
        var commit = function () {
          S.settings.books = B.add(S.settings.books, e); touchSettings(); save(); close(); render();
          var note = B.nhvrNote(r);
          modal('<h2>Book ' + esc(e.no.trim().toUpperCase()) + ' saved</h2><p class="hint">Page ' + window.WDBooks.fmtPage(e.p) + ' is ' + esc(fmtDay(dayNum(e.d), true)) + '. ' + (fresh ? 'Your hours now count from that day. Older records are archived, not deleted.' : r === 'first' ? '' : 'Your hours carry on across both books.') + '</p>' + (note ? '<p class="note warn"><b>Tell the NHVR.</b> ' + esc(note) + '</p>' : '') + '<div class="acts"><button class="btn pri" data-x>OK</button></div>');
        };
        if (!fresh) return commit();
        q('#bk-save').disabled = true; q('#bk-save').textContent = 'Saving a backup…';
        backupNow('before-fresh-start').then(function (ok) { if (ok === false) { q('#bk-save').disabled = false; q('#bk-save').textContent = 'Save new book'; err.textContent = 'The backup file was not saved, so nothing was changed. Try again, or save a backup under More first.'; err.hidden = false; return; } if (driveOn()) try { window.WDDrive.syncNow().catch(function () {}); } catch (x) {} commit(); });
      });
    });
  }
  function pageSvg(APS, n) { var pg = pageOf(n); return APS.diaryPage(diaryDay(n), pg ? { number: window.WDBooks.fmtPage(pg.page), status: 'Active' } : null, pg && pg.no ? { number: pg.no } : null); }
  /* ---------- saved trucks and trailers, capital letters, suggestions ---------- */
  var REGO = { 'tk-plate': 'truck', 'plate': 'truck', 's-plate': 'truck', 'su-plate': 'truck', 'fv-pm': 'truck', 'fv-t1': 'trailer', 'fv-t2': 'trailer', 'fv-t3': 'trailer' }, UPPER = { 's-accr': 1, 's-book': 1, 'fv-accreditation': 1, 'ta-from': 1, 'ta-to': 1 };
  function regoKey(v) { return String(v).toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function regos(kind) { var r = S.settings.regos || (S.settings.regos = { truck: [], trailer: [] }); if (!r[kind]) r[kind] = []; return r[kind]; }
  function addRego(kind, v) {
    v = String(v || '').trim().toUpperCase().replace(/\s+/g, ' '); var key = regoKey(v); if (key.length < 3) return;
    var L = regos(kind), at = -1; L.forEach(function (x, i) { if (regoKey(x) === key) at = i; });
    if (at === 0) return; if (at > 0) L.splice(at, 1); L.unshift(v); if (L.length > 80) L.length = 80; touchSettings(); save();
  }
  var sugBox = null, sugFor = null;
  function sugHide() { if (sugBox) { sugBox.remove(); sugBox = null; sugFor = null; } }
  function sugShow(el) {
    var kind = REGO[el.id]; if (!kind || el.disabled || el.readOnly) return;
    var key = regoKey(el.value), L = regos(kind).filter(function (x) { var k = regoKey(x); return k.indexOf(key) === 0 && k !== key; }).slice(0, 6);
    sugHide(); if (!L.length) return;
    var r = el.getBoundingClientRect(); sugBox = document.createElement('div'); sugBox.className = 'sug'; sugFor = el;
    sugBox.style.left = r.left + 'px'; sugBox.style.width = r.width + 'px'; if (r.bottom + 230 > window.innerHeight && r.top > 240) sugBox.style.bottom = (window.innerHeight - r.top + 4) + 'px'; else sugBox.style.top = (r.bottom + 4) + 'px';
    sugBox.innerHTML = L.map(function (x) { return '<button type="button">' + esc(x) + '</button>'; }).join('');
    sugBox.addEventListener('pointerdown', function (e) { var b = e.target.closest('button'); if (!b) return; e.preventDefault(); var t = sugFor; t.value = b.textContent; sugHide(); t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new Event('change', { bubbles: true })); sugHide(); });
    document.body.appendChild(sugBox);
  }
  document.addEventListener('input', function (e) {
    var el = e.target, id = el && el.id; if (!id || !(REGO[id] || UPPER[id])) return;
    var up = el.value.toUpperCase(); if (up !== el.value) { var p = el.selectionStart; el.value = up; try { el.setSelectionRange(p, p); } catch (x) {} }
    if (REGO[id]) sugShow(el);
  }, true);
  document.addEventListener('change', function (e) { var el = e.target, id = el && el.id; if (!id) return; if (REGO[id] || UPPER[id]) el.value = el.value.trim().toUpperCase(); if (REGO[id]) addRego(REGO[id], el.value); }, true);
  document.addEventListener('focusin', function (e) { if (e.target && REGO[e.target.id]) sugShow(e.target); });
  document.addEventListener('focusout', function (e) { if (e.target === sugFor) setTimeout(function () { if (document.activeElement !== sugFor) sugHide(); }, 150); });
  document.addEventListener('scroll', function (e) { if (sugBox && !(e.target && e.target.closest && e.target.closest('.sug'))) sugHide(); }, true);
  window.addEventListener('resize', sugHide);
  // Diary: size the blocks so all four rows fit on the screen under the date bar
  var fitKey = '', fitW = 0, fitH = 0;
  function fitSheet(force) {
    var sh = document.getElementById('sheet'), b = sh && sh.querySelector('.b'); if (!b) return;
    var key = window.innerWidth + 'x' + fitH; if (!force && fitKey === key) return; // worked out once for this screen: blocks keep one size
    main.style.removeProperty('--bh');
    var cols = getComputedStyle(sh).gridTemplateColumns.split(' ').length || 6, rows = Math.ceil(24 / cols), cur = b.offsetHeight;
    var cw = document.getElementById('canwork') || document.getElementById('lockbar'), db = document.getElementById('daybar');
    var top = sh.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop + (cw || !db ? 0 : 44), over = sh.offsetHeight - rows * cur;
    var fit = Math.floor((main.clientHeight - top - 10 - over) / rows), h = Math.max(24, Math.min(window.innerWidth < 700 ? 88 : 60, fit));
    main.style.setProperty('--bh', h + 'px'); fitW = window.innerWidth; fitH = fitH || window.innerHeight; fitKey = fitW + 'x' + fitH;
  }
  window.addEventListener('resize', function () {
    if (window.innerWidth === fitW && Math.abs(window.innerHeight - fitH) < 120) return; // ignore the browser bar sliding in and out
    fitH = window.innerHeight; fitKey = '';
    if (document.getElementById('sheet')) { var d = document.getElementById('daybar'); if (d) main.style.setProperty('--dbh', d.offsetHeight + 'px'); fitSheet(true); }
  });
  // no pinch or double-tap zoom on the app screens (document previews can still be zoomed)
  document.addEventListener('gesturestart', function (e) { if (!(e.target.closest && e.target.closest('.paper-scroll, [data-zoom]'))) e.preventDefault(); }, { passive: false });
  function diaryDay(n) {
    var k = keyOf(n), d = S.days[k] || {}, s = getS(n), opt = optOf(n), ev = d.ev || {}, changes = {}, plate = startPlate(n), tnote = truckChanges(n).map(function (sl) { var e = ev[sl]; return pad(Math.floor(sl / 4)) + ':' + pad((sl % 4) * 15) + ' changed truck to ' + e.v + (e.o ? ', odometer ' + e.o : '') + (e.vo ? ' (old truck ' + plateAt(n, sl - 1) + ' at ' + e.vo + ')' : '') + '.'; }).join(' ');
    var lastP = null; // the last place and odometer written on the page
    Object.keys(ev).map(Number).sort(function (x, y) { return x - y; }).forEach(function (sl) {
      var e = ev[sl]; if (!e || !(e.p || e.o)) return;
      var before = sl === 0 ? getS(n - 1)[D - 1] : s[sl - 1]; if (s[sl] === before) return; // no change of work or rest at this time any more
      if (lastP && lastP.p === (e.p || '') && lastP.o === (e.o || '') && sl - lastP.slot < 4) return; // same place and reading less than an hour ago
      changes[sl] = { slot: sl, location: e.p || '', odometer: e.o || '', restType: 'stationary', note: '', vehicle: plateAt(n, sl) }; lastP = { slot: sl, p: e.p || '', o: e.o || '' };
    });
    var scheme = opt === 'bfm' || opt === 'bfm2' ? 'BFM' : opt === 'custom' ? 'AFM' : 'Standard';
    return { date: k, slots: s.split('').map(function (c) { return c === 'w' ? 'work' : 'rest'; }), changes: changes, vehicle: plate, comments: (d.note || '') + (tnote ? (d.note ? ' ' : '') + tnote : ''),
      dailyCheckTime: d.chk || '', fitForDuty: !!d.fit,
      profile: { name: S.settings.name || '', licence: S.settings.licence || '', base: S.settings.base, scheme: scheme, twoUp: opt === 'std2' || opt === 'bfm2', coDriver: d.co || '', coLicence: d.colic || '', coScheme: '', coBase: '' } };
  }
  function pagesDialog(n) {
    modal('<h2>Send diary pages</h2><p class="hint">Makes a PDF with one day on each page, in the work diary sheet layout, with total work and rest. For one day, use the same date twice.</p><div class="form"><label>From<input type="date" id="pg-a" value="' + keyOf(n) + '"></label><label>To<input type="date" id="pg-b" value="' + keyOf(n) + '"></label></div><p class="hint" id="pg-n"></p><div class="acts"><button class="btn" data-x>Cancel</button><button class="btn pri" id="pg-ok">Make PDF</button></div>', function (box, close) {
      var A = box.querySelector('#pg-a'), B = box.querySelector('#pg-b'), N = box.querySelector('#pg-n');
      function span() { if (!A.value || !B.value) return 0; return dayNum(B.value) - dayNum(A.value) + 1; }
      function show() { var c = span(); N.textContent = c < 1 ? 'The To date is before the From date.' : c > 31 ? 'Choose 31 days or fewer.' : c + (c === 1 ? ' page' : ' pages'); }
      A.addEventListener('change', function () { if (B.value < A.value) B.value = A.value; show(); }); B.addEventListener('change', show); show();
      box.querySelector('#pg-ok').addEventListener('click', function () {
        var c = span(); if (c < 1 || c > 31) return; var a0 = dayNum(A.value), name = 'Diary-' + A.value + (c > 1 ? '-to-' + B.value : '');
        if (!S.settings.name) toast('Tip: add your name and licence number under More so they print on the pages.', 6000);
        close(); window.WDOffice.core().then(function (APS) { var pages = []; for (var i = 0; i < c; i++) pages.push(pageSvg(APS, a0 + i)); return window.WDOffice.preview(name, pages); }).catch(function (e) { toast((e && e.message) || 'The pages could not be made.'); });
      });
    });
  }
  function shiftDialog(n) {
    modal('<h2>Add shift</h2><p class="hint">Starts on ' + fmtDay(n) + '. If the end time is earlier than the start, the shift runs into the next day. Work time is rounded up to the next 15 minutes.</p>'
      + '<div class="form"><label>Start<input type="time" id="sh-a" step="900" value="20:00"></label><label>End<input type="time" id="sh-b" step="900" value="06:00"></label>'
      + '<label>Rest break after (hours of work)<input type="number" id="sh-k" min="0" max="12" step="0.25" value="0"></label><label>Break length (minutes)<input type="number" id="sh-l" min="15" max="120" step="15" value="30"></label></div>'
      + '<p class="hint">Leave the break at 0 hours to add the shift as one block, then drag on the sheet to add breaks.</p>'
      + '<div class="acts"><button class="btn" data-x>Cancel</button><button class="btn pri" id="sh-ok">Add work</button></div>', function (box, close) {
      box.querySelector('#sh-ok').addEventListener('click', function () {
        var a = box.querySelector('#sh-a').value, b = box.querySelector('#sh-b').value; if (!a || !b) return;
        var sa = Math.floor((+a.slice(0, 2) * 60 + +a.slice(3)) / 15), sb = Math.ceil((+b.slice(0, 2) * 60 + +b.slice(3)) / 15); if (sb <= sa) sb += D;
        var k = Math.round((+box.querySelector('#sh-k').value || 0) * 4), l = Math.max(1, Math.round((+box.querySelector('#sh-l').value || 30) / 15));
        close();
        coachGate(n, sa, sb, function (st) { editBlocks(n, function () { setAbsRange(n, st, sb, 'w'); if (k > 0) for (var x = st + k; x + l < sb; x += k + l) setAbsRange(n, x, x + l, 'r'); }); });
      });
    });
  }

  function why(f) {
    if (f.kind === 'work') return f.label.toLowerCase() + ' (' + hm(f.max) + (f.rule === 'ln7' ? ' long/night work' : f.rule === 'r84' ? ' work before a 24h rest' : ' work') + ').';
    return f.label.toLowerCase() + ', ' + (/night rest/.test(f.msg) ? 'you would lose a night rest break you need.' : 'you would miss a rest break you need.');
  }
  function driveOn() { return !!(window.WDDrive && window.WDDrive.connected && window.WDDrive.connected()); }
  function hasWork(n) { return getS(n).indexOf('w') >= 0; }
  function firstDay() { var f = null; for (var k in S.days) if (S.days[k].s && S.days[k].s.indexOf('w') >= 0 && (f === null || k < f)) f = k; return f ? dayNum(f) : null; }
  function emptyDays(today) { // days with no entry that were never confirmed as rest
    var f = firstDay(), out = [], cut = freshCutN(); if (f === null) return out; if (cut != null) f = Math.max(f, cut);
    for (var n = Math.max(f, today - 28); n < today; n++) { var d = S.days[keyOf(n)]; if (!hasWork(n) && !(d && d.c)) out.push(n); }
    return out;
  }
  function odoNum(v) { var o = parseFloat(String(v == null ? '' : v).replace(/[,\s]/g, '')); return isFinite(o) ? o : null; }
  function lastOdoBefore(n, plate, slot) { // last reading of this truck before day n (or before slot on day n)
    for (var d = slot != null ? n : n - 1; d >= n - 7; d--) {
      var ev = (S.days[keyOf(d)] || {}).ev || {}, ks = Object.keys(ev).map(Number).sort(function (x, y) { return y - x; });
      for (var q = 0; q < ks.length; q++) { if (d === n && slot != null && ks[q] >= slot) continue; var o = odoNum(ev[ks[q]].o); if (o !== null && (plate == null || plateAt(d, ks[q]) === plate)) return o; }
    }
    return null;
  }
  function dayNotes(n, meta) { // things to fix in the record itself: missing places and odometers, readings that cannot be right
    carry(n);
    var s = getS(n), d = S.days[keyOf(n)] || {}, ev = d.ev || {}, prev = getS(n - 1)[D - 1], miss = 0, missO = 0, out = [], by = {}, back = false, jump = null;
    var nwN = nowBase(), lim = n === nwN.n ? nwN.i : n > nwN.n ? -1 : D; // changes that have not happened yet are not missing anything
    for (var i = 0; i < D; i++) {
      var before = i === 0 ? prev : s[i - 1]; if (i > lim) break; if (s[i] === before) continue;
      var e = ev[i] || {}, o = odoNum(e.o); if (!e.p) miss++; if (o === null) { missO++; continue; }
      var pl = plateAt(n, i); if (!by[pl]) by[pl] = { o: lastOdoBefore(n, pl), slot: -1 }; // each truck has its own odometer
      var last = by[pl].o, lastSlot = by[pl].slot;
      var mark = function () { if (!meta || meta.truckAt != null) return; var j = i; for (var z = lastSlot + 1; z <= i; z++) if (isChange(n, z)) { j = z; break; } meta.truckAt = j; meta.truckOdo = i; };
      if (last !== null && o < last) { back = true; mark(); }
      if (last !== null && lastSlot >= 0 && o > last) { var w = 0; for (var q = lastSlot; q < i; q++) if (s[q] === 'w') w++; var km = o - last; if (km > w * 27.5 + 10 && !jump) { jump = { km: Math.round(km), w: w, at: i }; mark(); } } // more than 110 km/h of work time
      by[pl].o = o; by[pl].slot = i;
    }
    if (!hasWork(n)) return out;
    var rm = S.settings.remind || 'all'; if (rm === 'off') miss = 0; if (rm !== 'all') missO = 0;
    if (miss) out.push(miss + (miss === 1 ? ' change has' : ' changes have') + ' no place. The work diary needs the place at each work and rest change.');
    if (missO) out.push(missO + (missO === 1 ? ' change has' : ' changes have') + ' no odometer reading.');
    if (back) out.push('An odometer reading is lower than the one before it. Check the numbers. If you changed truck, tap Change truck.');
    if (jump) out.push('The odometer goes up ' + jump.km.toLocaleString('en-AU') + ' km by ' + clock(jump.at) + ', with only ' + hm(jump.w) + ' of work before it. Check the numbers. If you changed truck, tap Change truck.');
    if (n < nwN.n && !d.fit && rm !== 'off') out.push('Fit for duty is not ticked.');
    return out;
  }
  function zoneOffset(ms, zone) { var o = {}; new Intl.DateTimeFormat('en-AU', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(ms)).forEach(function (x) { o[x.type] = +x.value; }); return Math.round((Date.UTC(o.year, o.month - 1, o.day, o.hour % 24, o.minute) - ms) / 60000); }
  function dstChange(n) { // minutes the clock moves on this date in the base time zone (0 on normal days)
    try { var z = ZONES[S.settings.base], g = n * 864e5 - zoneOffset(n * 864e5 - 432e5, z) * 60000; return zoneOffset(g + 23 * 36e5, z) - zoneOffset(g + 6e4, z); } catch (e) { return 0; }
  }
  var alerted = {}, restGoal = null;
  function alertUser(key, msg) {
    if (alerted[key] || S.settings.alerts === false) return; alerted[key] = 1; toast(msg, 20000);
    try { if (navigator.vibrate) navigator.vibrate([200, 100, 200]); } catch (e) {}
    try { if (document.hidden && window.Notification && Notification.permission === 'granted') new Notification('APS Logbook', { body: msg, tag: key }); } catch (e) {}
  }
  function checkAlerts() { // runs once a minute while the app is open
    if (S.settings.alerts === false) return; var nw = nowBase();
    try {
      if (S.live) {
        restGoal = null; var A = analyseAll(nw.n), off = (nw.n - A.d0) * D, T = off + nw.i + 1, st = standing(nw.n, T), fc = FM.forecast(st.seg.W, st.opt, cfgOf(st.opt), T);
        var key = fc.stop ? fc.stop.rule + ':' + fc.stop.at : 'x';
        if (fc.can === 0) alertUser('stop:' + key, 'Limit reached. Stop work now. ' + (fc.stop ? fc.stop.label + '.' : ''));
        else if (fc.can <= 2) alertUser('soon:' + key, 'Stop in ' + hm(fc.can) + ' or less, at ' + clock(nw.i + 1 + fc.can) + '. Next limit: ' + (fc.stop ? why(fc.stop) : ''));
      } else if (window.WDCoach && getS(nw.n)[nw.i] !== 'w') {
        var tip = window.WDCoach.check(nw.n, nw.i);
        if (tip && tip.kind === 'popup' && tip.rel != null) restGoal = { n: nw.n, rel: tip.rel, title: tip.title.replace('Almost a ', '') };
        else if (restGoal && (nw.n - restGoal.n) * D + nw.i >= restGoal.rel) { alertUser('rest:' + restGoal.n + ':' + restGoal.rel, 'Your ' + restGoal.title + ' is complete.'); restGoal = null; }
      }
    } catch (e) {}
  }
  /* ---------- now ---------- */
  function renderNow() {
    var nw = nowBase(); tickLive();
    var A = analyseAll(nw.n), off = (nw.n - A.d0) * D, working = getS(nw.n)[nw.i] === 'w', T = off + nw.i + (working ? 1 : 0);
    var st = standing(nw.n, T), fc = FM.forecast(st.seg.W, st.opt, cfgOf(st.opt), T), head, sub, level;
    if (st.m.working) {
      if (fc.can > 0) { level = fc.can <= 4 ? 'amber' : 'green'; head = 'Drive until ' + absT(T + fc.can, nw.n); sub = hm(fc.can) + ' of work left before you must stop.' + (fc.stop ? ' Next limit: ' + why(fc.stop) : ' No limit reached in the next 15 hours.'); }
      else { level = 'red'; head = 'Stop work now'; sub = (fc.stop ? fc.stop.label + ': ' + fc.stop.msg : 'A limit has been reached.') + (fc.restart != null ? ' You can start again at ' + absT(fc.restart, nw.n) + '.' : ''); }
    } else {
      if (fc.can > 0) { level = 'green'; head = 'You can start work'; sub = 'If you start now you can work ' + hm(fc.can) + (fc.stop ? ' before the next limit. Next limit: ' + why(fc.stop) : ' or more.'); }
      else { level = 'amber'; head = fc.restart != null ? 'Rest until ' + absT(fc.restart, nw.n) : 'Keep resting'; sub = fc.stop ? fc.stop.label + ': ' + fc.stop.msg : ''; }
    }
    var by = {}; st.m.list.forEach(function (m) { by[m.id] = m; });
    var due = [];
    if (st.m.working && fc.can > 0 && fc.stop) due.push(['Next stop', absT(T + fc.can, nw.n), why(fc.stop)]);
    if (by.d24 && by.d24.restLen && by.d24.from != null) due.push([hm(by.d24.restLen) + ' continuous rest', by.d24.restDue != null ? 'start by ' + absT(by.d24.restDue, nw.n) : 'done', by.d24.restDue != null ? '' : 'taken in this 24-hour period']);
    if (by.d24) due.push(['Work left in 24 hours', hm(Math.max(0, by.d24.max - by.d24.used)), 'of ' + hm(by.d24.max)]);
    if (by.r84) due.push(['Before a 24-hour rest', hm(Math.max(0, by.r84.max - by.r84.used)), 'of work left (84h rule)']);
    if (by.w7 && by.w7.max) due.push(['Work left in 7 days', hm(Math.max(0, by.w7.max - by.w7.used)), 'of ' + hm(by.w7.max)]);
    if (by.ln7) due.push(['Long/night hours left', hm(Math.max(0, by.ln7.max - by.ln7.used)), 'of 36h']);
    var openF = A.findings.filter(function (f) { return (!f.warn || f.review) && f.at >= off - 14 * D && f.at < T; });
    // things that need your attention
    var att = '', empties = emptyDays(nw.n), notes = [], noteDays = [], hist = histInfo(nw.n);
    if (hist.status === 'insufficient') { // INSUFFICIENT_HISTORY: fewer days since the fresh start than the longest counting period
      sub += ' Provisional: your records start on ' + fmtDay(hist.cutN) + '.';
      att += '<div class="attn"><b>Not enough history yet</b><span>You made a fresh start with a new work diary on ' + esc(fmtDay(hist.cutN, true)) + '. The app counts only your records from that day (' + hist.have + ' of ' + hist.need + ' days), so 7-day and longer limits cannot be confirmed until ' + esc(fmtDay(hist.untilN, true)) + '. Check your old diary or supplementary records for work before ' + esc(fmtDay(hist.cutN)) + '.</span></div>';
    }
    var tfix = null; [0, 1, 2].forEach(function (b) { var dn = nw.n - b, mt = {}, L = (S.days[keyOf(dn)] || {}).skip ? [] : dayNotes(dn, mt); if (mt.truckAt != null && !tfix) tfix = dn + ':' + mt.truckAt + ':' + mt.truckOdo; if (L.length) { noteDays.push(dn); L.forEach(function (x) { notes.push((b === 0 ? 'Today' : b === 1 ? 'Yesterday' : fmtDay(dn)) + ': ' + x); }); } });
    if (empties.length) att += '<div class="attn"><b>' + empties.length + (empties.length === 1 ? ' day has' : ' days have') + ' no entry</b><span>' + empties.slice(-6).map(function (n) { return fmtDay(n); }).join(', ') + (empties.length > 6 ? ' and more' : '') + '. They are counted as rest. Were you resting?</span><div class="tools"><button class="btn sm pri" id="at-rest">Yes, all rest days</button><button class="btn sm" id="at-open">Open ' + fmtDay(empties[empties.length - 1]) + '</button></div></div>';
    if (notes.length) att += '<div class="attn"><b>Finish your record</b><ul class="todo">' + notes.slice(0, 6).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + (notes.length > 6 ? '<li>and ' + (notes.length - 6) + ' more</li>' : '') + '</ul><div class="tools">' + noteDays.map(function (dn) { return '<button class="btn sm" data-fix="' + dn + '">Fix ' + (dn === nw.n ? 'today' : dn === nw.n - 1 ? 'yesterday' : fmtDay(dn)) + '</button>'; }).join('') + (tfix ? '<button class="btn sm" id="at-truck" data-t="' + tfix + '">Change truck</button>' : '') + '<button class="btn sm" id="at-skip">Skip</button></div></div>';
    var recDays = Object.keys(S.days).filter(function (k) { return S.days[k].s && S.days[k].s.indexOf('w') >= 0; }).length, since = S.settings.lastBackup || S.settings.firstUse || Date.now(), bdays = Math.floor((Date.now() - since) / 864e5);
    if (!HOSTED && !driveOn() && recDays > 0 && bdays >= 7) att += '<div class="attn"><b>No backup for ' + bdays + ' days</b><span>Your records are only on this phone.</span><div class="tools"><button class="btn sm" id="at-backup">Go to backup</button></div></div>';
    var tipLine = (function () { if (st.m.working || S.settings.tips === false || !window.WDCoach) return ''; var tip = window.WDCoach.check(nw.n, nw.i); return tip && tip.kind !== 'warn' ? '<p class="note" style="border-color:var(--work);color:var(--ink)">' + esc(tip.kind === 'tip' ? tip.text : tip.text + ' ' + tip.gain) + '</p>' : ''; })();
    main.innerHTML = '<div class="wrap"><div class="hero ' + level + '"><div class="state ' + (st.m.working ? 'work' : '') + '"><i></i>' + (st.m.working && !S.live ? 'Rest starts at ' + clock(nw.i + 1) + ' · this 15 minute block counts as work' : (st.m.working ? 'Working' : 'Resting') + ' since ' + (st.m.since <= 0 ? 'before your records start' : absT(st.m.since, nw.n)) + (st.m.since > 0 ? ' (' + hm(T - st.m.since) + ')' : '')) + ' · ' + fmtDay(nw.n) + ' ' + clock(nw.i) + '</div>'
      + '<div class="big">' + esc(head) + '<small>' + esc(sub) + '</small></div>'
      + '<button class="bigbtn ' + (S.live ? 'rest' : 'work') + '" id="live">' + (S.live ? 'Start rest' : 'Start work') + '</button><p class="hint" style="text-align:center">Tap only when the truck is stopped. It records the time, then asks for the odometer and place.</p></div>'
      + tipLine + (att ? '<div class="stack" style="gap:10px">' + att + '</div>' : '')
      + '<div class="cols"><div class="stack"><div class="card"><h3>Coming up</h3><div class="due">' + due.map(function (x) { return '<div><span>' + esc(x[0]) + '</span><b>' + esc(x[1]) + '</b><small>' + esc(x[2] || '') + '</small></div>'; }).join('') + '</div><div class="tools" style="margin-top:12px"><button class="btn" id="godiary">Open today\'s sheet</button><button class="btn" id="goplan">Plan ahead</button></div></div>'
      + '<details class="card fold" id="now-all"><summary>All limits · ' + esc(FM.OPTIONS[st.opt].name) + '</summary><div class="meters">' + metersHTML(st, nw.n) + '</div></details></div>'
      + '<div class="stack"><div class="card"><h3>Issues in the last 14 days</h3><div class="issues">' + (openF.length ? openF.slice(-8).reverse().map(issueHTML).join('') : (hist.status === 'insufficient' ? '<div class="clean">✓ No limit broken in your records since ' + esc(fmtDay(hist.cutN)) + '. Provisional until ' + esc(fmtDay(hist.untilN)) + '.</div>' : '<div class="clean">✓ No limit broken in your records.</div>')) + '</div></div>'
      + '<p class="note warn">These are outer limits only. Never drive if you feel tired, whatever the numbers say. This app helps you count. It is not an approved Electronic Work Diary, so keep your written work diary up to date.</p></div></div></div>';
    on('live', function () {
      var x = nowBase();
      if (S.live) {
        snapshot(); tickLive(); S.live = null; touchSettings(); save();
        var rn = x.i === D - 1 ? x.n + 1 : x.n, ri = (x.i + 1) % D;
        return placeDialog(rn, ri, { odo: true, auto: true, title: 'Rest starts at ' + clock(ri), after: function () { renderNow(); if (window.WDOffice && window.WDOffice.tripAsk) setTimeout(function () { window.WDOffice.tripAsk(keyOf(rn) + ':' + ri, false).catch(function () {}); }, 250); } });
      }
      coachGate(x.n, x.i, x.i + 1, function (st2) {
        if (st2 !== x.i) return; snapshot(); S.live = { n: x.n, i: x.i }; setRange(x.n, x.i, x.i + 1, 'w'); touchSettings(); save();
        carry(x.n); var cp = ((S.days[keyOf(x.n)] || {}).ev || {})[x.i];
        if (cp && cp.c && cp.p && cp.o) { renderNow(); toast('Same place and odometer as your rest: ' + cp.p + ' · ' + cp.o + '. Change it on the Diary page if it is different.', 7000); return; }
        placeDialog(x.n, x.i, { odo: true, auto: true, title: 'Work started at ' + clock(x.i), after: renderNow });
      });
    });
    on('godiary', function () { focus = nowBase().n; location.hash = '#diary'; });
    on('goplan', function () { location.hash = window.WDPlan ? '#plan' : '#fortnight'; });
    on('at-rest', function () { empties.forEach(function (n) { var d = day(n); d.c = 1; d.t = Date.now(); dirty(n); }); save(); renderNow(); toast('Marked as rest days.'); });
    on('at-open', function () { focus = empties[empties.length - 1]; location.hash = '#diary'; });
    on('at-truck', function () { var t = document.getElementById('at-truck').dataset.t.split(':'); truckDialog(+t[0], +t[1], renderNow, +t[2]); });
    on('at-skip', function () { noteDays.forEach(function (dn) { var d = day(dn); d.skip = 1; d.t = Date.now(); dirty(dn); }); save(); renderNow(); toast('Skipped. You can turn these reminders off under More.', 6000); });
    main.querySelectorAll('[data-fix]').forEach(function (b) { b.addEventListener('click', function () { focus = +b.dataset.fix; location.hash = '#diary'; setTimeout(function () { var t = main.querySelector('button[data-place]'); if (t) t.scrollIntoView({ block: 'center' }); }, 250); }); });
    on('at-backup', function () { location.hash = '#more'; });
  }

  /* ---------- fortnight ---------- */
  function strip(n, A) {
    var off = (n - A.d0) * D, s = getS(n), r = '<rect x="0" y="0" width="32" height="10" fill="var(--night)"/><rect x="88" y="0" width="8" height="10" fill="var(--night)"/><rect x="32" y="0" width="56" height="10" fill="var(--cell)"/>', i = 0;
    while (i < D) { if (s[i] !== 'w') { i++; continue; } var fl = A.flags[off + i], j = i; while (j < D && s[j] === 'w' && A.flags[off + j] === fl) j++; r += '<rect x="' + i + '" y="0" width="' + (j - i) + '" height="10" fill="var(' + (fl === 2 ? '--bad' : fl === 1 ? '--warn' : '--work') + ')"/>'; i = j; }
    return '<svg class="strip" viewBox="0 0 96 10" preserveAspectRatio="none" aria-hidden="true">' + r + '</svg>';
  }
  function renderFort() {
    var nw = nowBase(); if (fortStart == null) fortStart = nw.n - ((dow(nw.n) + 6) % 7) - 7;
    var A = analyseAll(fortStart + 7), rows = '', tw = 0, tl = 0, tf = 0, wk = [0, 0], wl = [0, 0];
    for (var k = 0; k < 14; k++) {
      var n = fortStart + k, off = (n - A.d0) * D, s = getS(n), w = 0, l = 0, i;
      for (i = 0; i < D; i++) { if (s[i] === 'w') w++; if (A.ln[off + i]) l++; }
      var fs = A.findings.filter(function (f) { return !f.warn && f.at >= off && f.at < off + D; }).length;
      tw += w; tl += l; tf += fs; wk[k < 7 ? 0 : 1] += w; wl[k < 7 ? 0 : 1] += l;
      // running total and balance: the long work period and long/night, as at the end of that day (today: as at now)
      var isT = n === nw.n, by = {}, sub = ''; try { standing(n, isT ? off + nw.i : off + D).m.list.forEach(function (q) { by[q.id] = q; }); } catch (er) {}
      var bal = function (q, name, shortName, warnAt) { if (!q || !q.max) return ''; var left = Math.max(0, q.max - q.used), c = left <= 0 ? ' rd' : left < warnAt ? ' am' : ''; return '<span><i class="lw">' + name + '</i><i class="ls">' + shortName + '</i> <b>' + hm(q.used) + '</b> · <b class="lf' + c + '">' + (left < 4 ? left * 15 + 'm' : hm(left)) + ' left</b></span>'; };
      var big = by.w14 ? bal(by.w14, '14 days', '14 days', 48) : by.w28 ? bal(by.w28, '28 days', '28 days', 48) : '', sec = by.ln7 ? bal(by.ln7, 'Long/night', 'L/night', 28) : by.w7 ? bal(by.w7, '7 days', '7 days', 48) : '';
      if (big || sec) sub = '<tr class="fsub' + (isT ? ' today' : '') + '" data-n="' + n + '"><td colspan="5"><div>' + big + sec + (isT ? '<em>now</em>' : '') + '</div></td></tr>';
      rows += '<tr class="frow' + (isT ? ' today' : '') + (sub ? ' hasub' : '') + '" data-n="' + n + '" tabindex="0"><td>' + fmtDay(n) + '</td><td>' + strip(n, A) + '</td><td class="num">' + (w ? hm(w) : '–') + '</td><td class="num">' + (l ? hm(l) : '–') + '</td><td>' + (archived(n) ? (w ? '<span class="chip">Archived</span>' : '') : fs ? '<span class="chip bad">' + fs + '</span>' : w ? '<span class="chip ok">OK</span>' : '') + '</td></tr>' + sub;
    }
    var st = standing(fortStart + 13, (fortStart + 14 - A.d0) * D);
    main.innerHTML = '<div class="wrap">' + (window.WDPlan ? window.WDPlan.tabs('fortnight') : '') + '<div class="datebar"><div class="day">' + fmtDay(fortStart) + ' to ' + fmtDay(fortStart + 13) + '</div><button class="btn" id="fp" aria-label="Back one week">‹ Week</button><button class="btn" id="fn" aria-label="Forward one week">Week ›</button></div>'
      + '<div class="tiles"><div class="tile"><b>' + hm(tw) + '</b><span>work in these 14 days</span></div><div class="tile"><b>' + hm(wk[0]) + ' / ' + hm(wk[1]) + '</b><span>work, week 1 / week 2</span></div><div class="tile"><b>' + hm(wl[0]) + ' / ' + hm(wl[1]) + '</b><span>long/night, week 1 / week 2</span></div><div class="tile"><b>' + tf + '</b><span>' + (tf === 1 ? 'issue' : 'issues') + ' found</span></div></div>'
      + '<div class="cols"><div class="card"><h3>Day by day</h3><div class="tw"><table class="fort"><thead><tr><th>Day</th><th>Midnight to midnight</th><th class="num">Work</th><th class="num">Long/night</th><th>Check</th></tr></thead><tbody>' + rows + '</tbody></table></div><p class="hint" style="margin-top:10px">The small line is the running total and what is left, counted to the end of that day (today: to now) the same way the limits are checked. Tap a day to open its sheet. Days after today are your plan.</p></div>'
      + '<div class="card"><h3>Standing at the end of ' + fmtDay(fortStart + 13) + '</h3><div class="meters">' + metersHTML(st) + '</div></div></div></div>';
    on('fp', function () { fortStart -= 7; renderFort(); }); on('fn', function () { fortStart += 7; renderFort(); });
    main.querySelectorAll('.frow, .fsub').forEach(function (r) { var go = function () { focus = +r.dataset.n; location.hash = '#diary'; }; r.addEventListener('click', go); r.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); }); });
  }

  /* ---------- rules ---------- */
  function renderRules() {
    var opt = rulesOpt || optOf(nowBase().n), o = FM.OPTIONS[opt], R = FM.analyse(new Uint8Array(D), opt, cfgOf(opt)).rules;
    main.innerHTML = '<div class="wrap"><div class="datebar"><div class="day">' + esc(o.long) + '</div>' + optSelect('ropt', opt) + '</div><div class="cols"><div class="stack">'
      + '<div class="card rules"><h3>Limits (' + esc(o.table) + ', National Driver Work Diary)</h3><ul>' + R.map(function (r) { return '<li>' + esc(r.text) + '.</li>'; }).join('') + (opt === 'bfm' ? '<li>Take 24 continuous hours rest after no more than 84h work. A second 24 continuous hours rest is needed in the same 14 days.</li>' : '') + '</ul>'
      + (opt === 'custom' ? '<p class="note" style="margin-top:10px">Your real limits are on your AFM or ACA–Fatigue certificate. Enter them under More. This app only checks the numbers you enter.</p>' : '')
      + (opt === 'std2' || opt === 'bfm2' ? '<p class="note" style="margin-top:10px">Two-up: the app cannot tell stationary rest from rest in a moving sleeper berth. Check the 10 hour stationary rest yourself.</p>' : '') + '</div>'
      + '<div class="card rules"><h3>Words used</h3><ul><li><b>Night rest break:</b> 7 continuous hours of rest between 10pm and 8am, or 24 continuous hours of rest.</li><li><b>Long/night work:</b> any work between midnight and 6am, plus any work past 12 hours in a 24-hour period. An hour that is both is counted once.</li><li><b>Reset rest break:</b> 48 continuous hours of rest. You may need it when you change hours option.</li><li><b>Split rest (BFM only):</b> 6 continuous hours plus 2 continuous hours instead of 7. It is a defence for unplanned events only, so the app shows it in amber.</li></ul></div></div>'
      + '<div class="card rules"><h3>How this app counts</h3><ul><li>Time is counted in 15 minute blocks. Work is rounded up, rest is rounded down.</li><li>Periods shorter than 24 hours are counted forward from the end of any rest break.</li><li>A 24-hour period is counted forward from the end of a rest break of ' + (opt === 'std2' ? '5' : '7') + ' hours or more. A later long rest inside that period does not start it again early.</li><li>7, 14 and 28-day periods are counted forward from the end of the rest break named in the table (24 continuous hours, or a night rest break).</li><li>If the needed rest break is missing from a period, it is counted from the end of any rest break.</li><li>Periods overlap. Every limit must be met in every period.</li><li>No break sets a counter back to zero. Old work drops out only when the period it was counted in has ended.</li><li>All times use the time zone of your base (' + esc(S.settings.base) + '), also when you drive in another state.</li><li>Days with no entry are counted as rest.</li></ul></div></div></div>';
    document.getElementById('ropt').addEventListener('change', function (e) { rulesOpt = e.target.value; renderRules(); });
  }

  /* ---------- more ---------- */
  var moreOpen = {}, moreEdit = {}; // moreEdit: which protected cards are open for changes (closed again when you leave More)
  function edBtn(k) { return '<button type="button" class="btn sm' + (moreEdit[k] ? ' pri' : '') + '" data-ed="' + k + '">' + (moreEdit[k] ? 'Done' : 'Edit') + '</button>'; }
  function renderMore() {
    var st = S.settings, c = st.custom;
    var parts = st.parts || {}, usesCustom = st.opt === 'custom' || Object.keys(S.days).some(function (k) { return S.days[k].opt === 'custom'; }), op = function (id) { return moreOpen[id] ? ' open' : ''; };
    main.innerHTML = '<div class="wrap"><div class="cols"><div class="stack"><h2 class="sect">Driver</h2><div class="card"><div class="cardhead"><h3>Driver and base</h3>' + edBtn('driver') + '</div><fieldset class="prot"' + (moreEdit.driver ? '' : ' disabled') + '><div class="form">'
      + '<label>Driver name<input id="s-name" value="' + esc(st.name) + '" autocomplete="name"></label><label>Licence number (printed on diary pages)<input id="s-licence" inputmode="numeric" value="' + esc(st.licence || '') + '" autocomplete="off"></label>'
      + '<label>Base state (time zone)<select id="s-base">' + Object.keys(ZONES).map(function (z) { return '<option' + (z === st.base ? ' selected' : '') + '>' + z + '</option>'; }).join('') + '</select></label>'
      + '<label>Usual hours option' + optSelect('s-opt', optOf(nowBase().n)) + '</label>' + modeList()
      + '<label>Accreditation number (BFM, AFM, ACA)<input id="s-accr" value="' + esc(st.accr) + '" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false"></label></div></fieldset>'
      + '<div class="form" style="margin-top:14px"><label>Usual number plate<input id="s-plate" value="' + esc(st.plate) + '" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false"></label>'
      + '<label>Clock<select id="s-clock"><option value="24"' + (st.clock == 24 ? ' selected' : '') + '>24-hour (20:00)</option><option value="12"' + (st.clock == 12 ? ' selected' : '') + '>12-hour (8pm)</option></select></label>'
      + '<label>Alerts while the app is open<select id="s-alerts"><option value="1"' + (st.alerts !== false ? ' selected' : '') + '>On: warn 30 minutes before a limit, and when a rest is complete</option><option value="0"' + (st.alerts === false ? ' selected' : '') + '>Off</option></select></label>'
      + '<label>Smart tips<select id="s-tips"><option value="1"' + (st.tips !== false ? ' selected' : '') + '>On: suggest better rest and start times</option><option value="0"' + (st.tips === false ? ' selected' : '') + '>Off</option></select></label>'
      + (HOSTED ? '' : '<label>Screen<select id="s-theme"><option value="auto"' + (st.theme === 'auto' ? ' selected' : '') + '>Follow the phone</option><option value="night"' + (st.theme === 'night' ? ' selected' : '') + '>Dark from 7pm to 6am</option><option value="dark"' + (st.theme === 'dark' ? ' selected' : '') + '>Always dark</option><option value="light"' + (st.theme === 'light' ? ' selected' : '') + '>Light</option></select></label>') + '</div>'
      + (S.settings.base === 'WA' || S.settings.base === 'NT' ? '<p class="note warn" style="margin-top:12px">WA and the NT have their own fatigue rules. The limits in this app are the national (HVNL) rules, which apply in the other states and the ACT.</p>' : '') + '</div>'
      + (function () {
        var B = window.WDBooks, bk = B.list(st.books).reverse(), cur = pageOf(nowBase().n), rg = st.regos || {}, cutK = B.freshCut(st.books);
        var chips = function (kind, label) { var L = rg[kind] || []; return '<div><small class="hint">' + label + '</small><div class="regolist">' + (L.length ? L.map(function (x, i) { return '<span class="chip">' + esc(x) + '<button type="button" class="chipx" data-rgx="' + kind + ':' + i + '" aria-label="Remove ' + esc(x) + '">×</button></span>'; }).join('') : '<span class="hint">None saved yet. They are saved when you type them.</span>') + '</div></div>'; };
        var line = function (x) {
          var r = x.reason && B.REASONS[x.reason];
          return '<div class="bookrow"><span>' + (r ? '<b>Book ' + esc(x.no || '?') + '</b> from ' + fmtDay(dayNum(x.d), true) + ', page ' + window.WDBooks.fmtPage(x.p) + '<br><small class="hint">' + esc(r.label) + (x.why ? ': ' + esc(x.why) : '') + (x.place ? ' · issued at ' + esc(x.place) + (x.state ? ' ' + esc(x.state) : '') : '') + (x.fresh ? ' · <b>fresh start</b>' : '') + '</small>' : 'Page count from ' + fmtDay(dayNum(x.d), true) + ': ' + (x.no ? 'book ' + esc(x.no) + ', ' : '') + 'page ' + window.WDBooks.fmtPage(x.p)) + '</span><button class="btn sm danger" data-bkx="' + x.d + '">Remove</button></div>';
        };
        return '<h2 class="sect">Paper diary and vehicles</h2><details class="card fold" id="mo-book"' + op('mo-book') + '><summary>My work diary books' + (cur ? ' · ' + (cur.no ? 'book ' + esc(cur.no) + ', ' : '') + 'page ' + window.WDBooks.fmtPage(cur.page) : '') + '</summary><p class="hint">Add each paper work diary book you are issued. Page numbers follow each book, and the book number prints on your diary pages and PDFs.</p>'
          + (cur ? '<p class="note" style="border-color:var(--work);color:var(--ink);margin:10px 0">Today: ' + (cur.no ? 'book ' + esc(cur.no) + ', ' : '') + 'page ' + window.WDBooks.fmtPage(cur.page) + '</p>' : '')
          + (cutK ? '<div class="note warn" style="margin:10px 0"><b>Fresh start from ' + esc(fmtDay(dayNum(cutK), true)) + '.</b> Records before that day are archived and not counted. They have not been deleted.<div class="tools" style="margin-top:8px"><button class="btn sm" id="bk-unfresh" data-d="' + cutK + '">Count my older records again</button></div></div>' : '')
          + '<div class="tools" style="justify-content:flex-end">' + edBtn('book') + '</div><fieldset class="prot"' + (moreEdit.book ? '' : ' disabled') + '><div class="tools" style="margin-top:6px"><button class="btn pri" id="bk-new" style="flex:1 1 100%">New work diary book</button></div>'
          + (bk.length ? '<div class="stack" style="gap:6px;margin-top:12px">' + bk.map(line).join('') + '</div>' : '')
          + '<details class="fold" style="margin-top:12px"><summary>Correct the page count</summary><p class="hint">If the page count is wrong, enter the page you are on and its day. Days before it keep their old numbers.</p><div class="form" style="margin-top:10px"><label>Work diary number<input id="s-book" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" value="' + esc(cur && cur.no ? cur.no : '') + '"></label><label>Page number<input id="s-page" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="54"></label><label>That page is for this day<input id="s-pdate" type="date" value="' + keyOf(nowBase().n) + '"></label>'
          + '<label>Days with no work<select id="s-pskip"><option value="0"' + (st.pageSkip ? '' : ' selected') + '>Use a page every day</option><option value="1"' + (st.pageSkip ? ' selected' : '') + '>Do not use a page</option></select></label></div><div class="tools" style="margin-top:12px"><button class="btn" id="s-booksave">Save page number</button></div></details></fieldset></details>'
          + '<details class="card fold" id="mo-rego"' + op('mo-rego') + '><summary>Saved trucks and trailers</summary><div class="stack" style="gap:10px">' + chips('truck', 'Trucks') + chips('trailer', 'Trailers') + '</div></details>';
      })()
      + '<div class="card"' + (usesCustom ? '' : ' hidden') + '><div class="cardhead"><h3>AFM / ACH limits from your certificate</h3>' + edBtn('afm') + '</div><fieldset class="prot"' + (moreEdit.afm ? '' : ' disabled') + '><div class="form">'
      + '<label>Most work in 24 hours (h)<input type="number" id="c-dayWork" min="1" max="24" step="0.25" value="' + c.dayWork + '"></label><label>Least continuous rest in 24 hours (h)<input type="number" id="c-dayRest" min="0" max="24" step="0.25" value="' + c.dayRest + '"></label>'
      + '<label>Most work in 7 days (h, 0 = none)<input type="number" id="c-w7" min="0" max="168" value="' + c.w7 + '"></label><label>Most work in 14 days (h, 0 = none)<input type="number" id="c-w14" min="0" max="336" value="' + c.w14 + '"></label>'
      + '<label>Most work in 28 days (h, 0 = none)<input type="number" id="c-w28" min="0" max="672" value="' + c.w28 + '"></label></div></fieldset><p class="hint" style="margin-top:10px">Used only on days set to AFM / ACH.</p></div></div>'
      + '<div class="stack"><h2 class="sect">Backup and account</h2><div class="card stack" style="gap:12px"><h3>Your records</h3><div class="sync" id="sync">' + syncText() + '</div>'
      + '<div class="tools"><button class="btn" id="exp">Save a backup file</button><button class="btn" id="copy">Copy backup</button><label class="btn" for="imp">Load a backup<input type="file" id="imp" accept=".json,application/json" hidden></label><button class="btn" id="rmdays">Remove days</button></div>'
      + '<div class="tools"><button class="btn" id="example">Load example fortnight</button><button class="btn danger" id="wipe">Delete all diary records</button>' + (document.querySelector('nav a[href="#rules"]') ? '' : '<button class="btn" id="gorules">Fatigue rules</button>') + '</div>'
      + '<p class="hint">' + Object.keys(S.days).filter(function (k) { return S.days[k].s && S.days[k].s.indexOf('w') >= 0; }).length + ' days with work recorded.</p></div>'
      + (window.WDDrive ? window.WDDrive.card() : '') + (HOSTED ? '' : '<div class="card stack" style="gap:10px"><h3>Account</h3><p class="hint">Log out to hand this phone to someone else, or to sign in with another account.</p><div class="tools"><button class="btn danger" id="logout">Log out</button></div></div>') + (HOSTED ? '' : '<h2 class="sect">The app</h2><div class="card"><h3>Parts of the app</h3><p class="hint">Turn off what you do not use. Nothing is deleted, and you can turn it back on.</p><div class="form" style="margin-top:10px">' + [['inv', 'Invoices'], ['forms', 'Safe Driving forms'], ['trips', 'Trip planner']].map(function (x) { return '<label>' + x[1] + '<select data-part="' + x[0] + '"><option value="1"' + (parts[x[0]] === false ? '' : ' selected') + '>On</option><option value="0"' + (parts[x[0]] === false ? ' selected' : '') + '>Off</option></select></label>'; }).join('') + '<label>Reminders to finish the record<select id="s-remind"><option value="all"' + ((st.remind || 'all') === 'all' ? ' selected' : '') + '>Places and odometers</option><option value="place"' + (st.remind === 'place' ? ' selected' : '') + '>Places only</option><option value="off"' + (st.remind === 'off' ? ' selected' : '') + '>Off</option></select></label><label>Lock days older than yesterday<select id="s-lock">' + [[2, 'Lock again after 2 minutes'], [5, 'Lock again after 5 minutes'], [15, 'Lock again after 15 minutes'], [30, 'Lock again after 30 minutes'], [60, 'Lock again after 1 hour'], [720, 'Lock again after 12 hours'], [0, 'Off: never lock']].map(function (o) { return '<option value="' + o[0] + '"' + ((st.lockMin == null ? 15 : +st.lockMin) === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label></div></div><details class="card fold" id="mo-priv"' + op('mo-priv') + '><summary>Privacy: where your data goes</summary><ul class="todo"><li><b>On this phone.</b> Your diary, invoices, forms, notes and documents are kept in this app on this phone.</li><li><b>Your own Google Drive.</b> If you sign in with Google, a copy is saved in a folder called APS Logbook in your Drive. The app can only see the files it made itself. Nobody else can see them, and that includes the maker of this app.</li><li><b>Your location.</b> It is used only when you record a place or tap Find places near me. Your position is sent to the OpenStreetMap map services to look up the name. The app keeps only the place name you save.</li><li><b>Trip hours from addresses.</b> If you use it, the two addresses are sent to OpenStreetMap and to openrouteservice, with your own key.</li><li><b>No ads and no tracking.</b> The app does not collect usage data.</li><li><b>To remove your data.</b> Log out to remove it from this phone. Delete the APS Logbook folder in Google Drive to remove the cloud copy.</li></ul></details>') + '<div class="card"><h3>About</h3><p class="note warn">This is a counting helper, not an approved Electronic Work Diary. You must still fill in your written work diary (or an NHVR approved EWD). Limits are outer limits: do not drive if you are tired.</p><p class="hint" style="margin-top:10px">Rules follow the NHVR National Driver Work Diary, version 1.4 (2026), Parts 3 and 4.</p>' + (HOSTED ? '' : '<p class="hint" style="margin-top:10px">Place lookup reads your location only when you tap “Find places near me”. Your position is sent to OpenStreetMap services to get nearby names. Map data © OpenStreetMap contributors.</p><p class="hint" style="margin-top:10px">Version ' + VERSION + '</p>') + '</div></div></div></div>';
    function bind(id, fn) { document.getElementById(id).addEventListener('change', function (e) { fn(e.target.value); touchSettings(); save(); render(); }); }
    main.querySelectorAll('[data-ed]').forEach(function (b) { b.addEventListener('click', function () { moreEdit[b.dataset.ed] = !moreEdit[b.dataset.ed]; render(); }); });
    main.querySelectorAll('fieldset.prot[disabled]').forEach(function (f) { f.addEventListener('click', function () { var t = Date.now(); if (t - (f._said || 0) < 3000) return; f._said = t; toast('Tap Edit to change these details.', 3000); }); });
    main.querySelectorAll('details.fold[id]').forEach(function (dt) { dt.addEventListener('toggle', function () { moreOpen[dt.id] = dt.open; }); });
    var slk = document.getElementById('s-lock'); if (slk) slk.addEventListener('change', function () { st.lockMin = +slk.value; setUnlock(false); touchSettings(); save(); render(); toast(st.lockMin ? 'Older days stay unlocked for ' + slk.selectedOptions[0].textContent.replace('Lock again after ', '') + ' after you unlock.' : 'The lock is off. Older days can be changed at any time.', 6000); });
    var srm = document.getElementById('s-remind'); if (srm) srm.addEventListener('change', function () { st.remind = srm.value; touchSettings(); save(); render(); });
    main.querySelectorAll('[data-moderm]').forEach(function (b) { b.addEventListener('click', function () { var k = b.dataset.moderm; if (!S.days[k]) return; snapshot(); delete S.days[k].opt; S.days[k].t = Date.now(); dirty(dayNum(k)); tidyOpts(); save(); render(); toast('Removed. That day now follows the hours option before it.'); }); });
    main.querySelectorAll('select[data-part]').forEach(function (sl) { sl.addEventListener('change', function () { st.parts = Object.assign({}, st.parts); st.parts[sl.dataset.part] = sl.value === '1'; touchSettings(); save(); render(); toast(sl.value === '1' ? 'Turned on.' : 'Turned off. Your saved records are kept.'); }); });
    bind('s-name', function (v) { st.name = v.trim(); }); bind('s-plate', function (v) { st.plate = v.trim().toUpperCase(); }); bind('s-licence', function (v) { st.licence = v.trim(); }); bind('s-base', function (v) { st.base = v; });
    document.getElementById('s-opt').addEventListener('change', function (e) {
      var v = e.target.value, nb = nowBase(), was = optOf(nb.n), hasWork = Object.keys(S.days).some(function (k) { return S.days[k].s && S.days[k].s.indexOf('w') >= 0; });
      var whole = function () { st.opt = v; for (var k in S.days) if (S.days[k].opt) { delete S.days[k].opt; S.days[k].t = Date.now(); dirty(dayNum(k)); } touchSettings(); save(); render(); toast(FM.OPTIONS[v].name + ' now applies to your whole diary.'); };
      if (!hasWork) return whole();
      modal('<h2>Change to ' + esc(FM.OPTIONS[v].name) + '</h2><p class="hint">From which day do you work under ' + esc(FM.OPTIONS[v].name) + '? Days before it stay on their own hours option, so they are still checked by the right rules.</p><p class="note warn" style="margin:8px 0"><b>This changes how your hours are checked.</b></p><div class="form" style="grid-template-columns:1fr"><label>First day on ' + esc(FM.OPTIONS[v].name) + '<input type="date" id="mo-d" value="' + keyOf(nb.n) + '"></label></div><p class="hint">To change hours option you need a rest of 48 hours in a row first, unless your earlier work already fits the new rules. The app checks this for you.</p><div class="acts" style="flex-wrap:wrap"><button class="btn pri" id="mo-ok" style="flex:1 1 100%">Change from this day</button><button class="btn" id="mo-all">My whole diary is ' + esc(FM.OPTIONS[v].name) + '</button><button class="btn" data-x>Cancel</button></div>', function (box, close) {
        box.querySelector('#mo-ok').addEventListener('click', function () {
          var dk = box.querySelector('#mo-d').value; if (!/^\d{4}-\d\d-\d\d$/.test(dk)) return toast('Choose the day.');
          var before = optOf(dayNum(dk) - 1); snapshot();
          for (var k in S.days) if (k > dk && S.days[k].opt) { delete S.days[k].opt; S.days[k].t = Date.now(); dirty(dayNum(k)); }
          var d = day(dayNum(dk)); d.opt = v; d.t = Date.now(); dirty(dayNum(dk));
          var hasEarlier = Object.keys(S.days).some(function (k) { return k < dk && S.days[k].s && S.days[k].s.indexOf('w') >= 0; });
          if (!hasEarlier) { st.opt = v; delete d.opt; } else if (!Object.keys(S.days).some(function (k) { return k < dk && S.days[k].opt; })) st.opt = before; // earlier days keep the option they were on
          touchSettings(); save(); close(); render(); toast(FM.OPTIONS[v].name + ' applies from ' + fmtDay(dayNum(dk)) + ' onward.', 6000);
        });
        box.querySelector('#mo-all').addEventListener('click', function () { snapshot(); close(); whole(); });
        box.addEventListener('click', function (ev) { if (ev.target.closest('[data-x]')) e.target.value = was; });
      });
    });
    bind('s-accr', function (v) { st.accr = v.trim().toUpperCase(); }); bind('s-clock', function (v) { st.clock = +v; }); bind('s-tips', function (v) { st.tips = v === '1'; }); bind('s-alerts', function (v) { st.alerts = v === '1'; if (st.alerts && window.Notification && Notification.permission === 'default') { try { Notification.requestPermission(); } catch (e) {} } });
    bind('s-pskip', function (v) { st.pageSkip = v === '1'; });
    on('s-booksave', function () {
      var no = document.getElementById('s-book').value.trim().toUpperCase(), p = parseInt(document.getElementById('s-page').value, 10), d = document.getElementById('s-pdate').value;
      if (!window.WDBooks.okPage(p)) return toast('Enter the page number (00 or more).'); if (!d) return toast('Choose the day for that page.');
      var same = (st.books || []).filter(function (x) { return x.d === d && x.reason; })[0]; // a book that starts that day keeps its details
      st.books = same ? (st.books || []).map(function (x) { return x === same ? Object.assign({}, x, { p: p, no: no || x.no }) : x; }) : (st.books || []).filter(function (x) { return x.d !== d; }).concat([{ d: d, no: no, p: p }]); touchSettings(); save(); render(); toast('Saved. Page ' + window.WDBooks.fmtPage(p) + ' is ' + fmtDay(dayNum(d)) + '.');
    });
    main.querySelectorAll('[data-bkx]').forEach(function (b) { b.addEventListener('click', function () {
      var x = window.WDBooks.list(st.books).filter(function (y) { return y.d === b.dataset.bkx; })[0]; if (!x) return;
      var go = function () { st.books = (st.books || []).filter(function (y) { return y.d !== x.d; }); touchSettings(); save(); render(); toast(x.fresh ? 'Removed. Your older records are counted again.' : 'Removed.'); };
      if (!x.reason) return go();
      modal('<h2>Remove book ' + esc(x.no || '') + '?</h2><p class="hint">Only the book line is removed. Your diary days are not touched. Page numbers from ' + esc(fmtDay(dayNum(x.d), true)) + ' then follow the book before it.' + (x.fresh ? ' This book was a fresh start, so your older records will be counted again.' : '') + '</p><div class="acts"><button class="btn" data-x>Cancel</button><button class="btn danger" id="bkx-ok">Remove</button></div>', function (box, close) { box.querySelector('#bkx-ok').addEventListener('click', function () { close(); go(); }); });
    }); });
    on('bk-new', bookDialog);
    on('bk-unfresh', function () {
      var d = document.getElementById('bk-unfresh').dataset.d;
      modal('<h2>Count older records again?</h2><p class="hint">Your records before ' + esc(fmtDay(dayNum(d), true)) + ' will be counted in your hours and checks again, as if you had chosen to keep them. The book stays in your list.</p><div class="acts"><button class="btn" data-x>Cancel</button><button class="btn pri" id="uf-ok">Count them again</button></div>', function (box, close) { box.querySelector('#uf-ok').addEventListener('click', function () { st.books = window.WDBooks.list(st.books).map(function (y) { return y.d === d ? Object.assign({}, y, { fresh: false }) : y; }); touchSettings(); save(); close(); render(); toast('Your older records are counted again.'); }); });
    });
    main.querySelectorAll('[data-rgx]').forEach(function (b) { b.addEventListener('click', function () { var q = b.dataset.rgx.split(':'); regos(q[0]).splice(+q[1], 1); touchSettings(); save(); render(); }); });
    if (!HOSTED) bind('s-theme', function (v) { st.theme = v; applyTheme(); });
    ['dayWork', 'dayRest', 'w7', 'w14', 'w28'].forEach(function (k) { bind('c-' + k, function (v) { c[k] = Math.max(0, +v || 0); }); });
    var json = backupJSON;
    on('exp', function () { backupNow(); });
    on('copy', function () { var j = json(); (navigator.clipboard ? navigator.clipboard.writeText(j) : Promise.reject()).then(function () { toast('Backup copied. Paste it somewhere safe.'); }, function () { backupDialog(j); }); });
    document.getElementById('imp').addEventListener('change', function (e) {
      var f = e.target.files[0]; if (!f) return; e.target.value = '';
      f.text().then(function (t) { var p = JSON.parse(t); if (!p || !p.days) throw 0; var nd = Object.keys(p.days).length; return new Promise(function (go) { modal('<h2>Load this backup?</h2><p class="hint">It has ' + nd + ' day' + (nd === 1 ? '' : 's') + '. Days in the file replace the same days in your diary. Other days are kept. You can undo it on the Diary page.</p><div class="acts"><button class="btn" data-x>Cancel</button><button class="btn pri" id="imp-ok">Load backup</button></div>', function (box, close) { box.querySelector('#imp-ok').addEventListener('click', function () { close(); go(p); }); }); }); }).then(function (p) { snapshot(); for (var k in p.days) if (/^\d{4}-\d\d-\d\d$/.test(k) && p.days[k] && typeof p.days[k].s === 'string' && p.days[k].s.length === D) { S.days[k] = p.days[k]; S.days[k].t = Date.now(); dirty(dayNum(k)); } if (p.settings) { S.settings = merge({ settings: S.settings }, { settings: p.settings }).settings; touchSettings(); } save(); render(); if (p.office && window.WDOffice) return window.WDOffice.importData(p.office, p.files).then(function () { toast('Backup loaded, with paperwork and documents.'); }, function (er) { toast('Diary loaded. ' + er.message); }); toast('Backup loaded.'); })
        .catch(function () { toast('That file is not a work diary backup.'); });
    });
    on('gorules', function () { location.hash = '#rules'; });
    if (window.WDDrive) window.WDDrive.bind();
    on('logout', logOut);
    on('rmdays', removeDays);
    on('example', function () { modal('<h2>Load example fortnight?</h2><p class="hint">This fills last week and this week with a BFM night roster: Monday to Thursday 8pm to 11am with rest breaks, and a short Friday shift. It replaces any entries on those 14 days.</p><div class="acts"><button class="btn" data-x>Cancel</button><button class="btn pri" id="ex-ok">Load example</button></div>', function (box, close) { box.querySelector('#ex-ok').addEventListener('click', function () { loadExample(); close(); focus = nowBase().n; location.hash = '#fortnight'; render(); }); }); });
    on('wipe', function () { modal('<h2>Delete all records?</h2><p class="hint">Every day\'s diary entries are removed. Invoices, forms, notes and documents are not touched. Save a backup first if you may need them.</p><div class="acts"><button class="btn" data-x>Cancel</button><button class="btn danger" id="w-ok">Delete everything</button></div>', function (box, close) { box.querySelector('#w-ok').addEventListener('click', function () { for (var k in S.days) { S.days[k] = { s: BLANK, t: Date.now() }; dirty(dayNum(k)); } S.live = null; undo = []; touchSettings(); save(); close(); render(); toast('All records deleted.'); }); }); });
  }
  function backupJSON() { return JSON.stringify({ app: 'work-diary', v: 1, exported: new Date().toISOString(), settings: S.settings, days: S.days }); }
  // Save a backup file (diary, paperwork and documents). Resolves true once the file has been handed to the phone.
  function backupNow(tag) {
    var name = 'aps-logbook-backup-' + keyOf(nowBase().n) + (tag ? '-' + tag : '') + '.json';
    var done = function (msg) { S.settings.lastBackup = Date.now(); touchSettings(); save(); toast(msg); return true; };
    var fileOut = function (text) { var u = URL.createObjectURL(new Blob([text], { type: 'application/json' })), l = document.createElement('a'); l.href = u; l.download = name; document.body.appendChild(l); l.click(); l.remove(); setTimeout(function () { URL.revokeObjectURL(u); }, 60000); };
    if (!HOSTED && window.WDOffice) return window.WDOffice.exportData().catch(function () { return {}; }).then(function (x) { var full = JSON.parse(backupJSON()); full.office = x.office; full.files = x.files; fileOut(JSON.stringify(full)); return done('Backup file saved. It includes your diary, paperwork and documents.'); });
    if (!HOSTED) { try { fileOut(backupJSON()); return Promise.resolve(done('Backup file saved to your downloads.')); } catch (e) { backupDialog(backupJSON()); return Promise.resolve(false); } }
    return (window.claude && window.claude.use ? window.claude.use('downloads') : Promise.resolve(null)).then(function (dl) {
      if (!dl) throw { code: 'unavailable' };
      return dl.save({ filename: name, data: backupJSON() }).then(function () { return done('Backup saved.'); });
    }).catch(function (e) { if (e && e.code === 'declined') return false; backupDialog(backupJSON()); return false; });
  }
  function backupDialog(j) { modal('<h2>Your backup</h2><p class="hint">Copy all of this text and keep it somewhere safe.</p><textarea readonly style="min-height:160px" id="bk">' + esc(j) + '</textarea><div class="acts"><button class="btn pri" data-x>Done</button></div>', function (box) { var t = box.querySelector('#bk'); t.focus(); t.select(); }); }
  function loadExample() {
    snapshot(); var nw = nowBase(), mon = nw.n - ((dow(nw.n) + 6) % 7) - 7, k;
    for (k = 0; k < 14; k++) { var d = day(mon + k); d.s = BLANK; d.t = Date.now(); dirty(mon + k); if (k === 0) d.opt = 'bfm'; }
    for (var wk = 0; wk < 2; wk++) {
      for (k = 0; k < 4; k++) { var b = mon + wk * 7 + k; setAbsRange(b, 80, 104, 'w'); setAbsRange(b, 106, 126, 'w'); setAbsRange(b, 128, 140, 'w'); }
      var f = mon + wk * 7 + 4; setAbsRange(f, 80, 104, 'w'); setAbsRange(f, 106, 114, 'w');
    }
    save();
  }

  function applyTheme() { if (HOSTED) return; var t = S.settings.theme; if (t === 'night') { var hr = Math.floor(nowBase().i / 4); t = hr >= 19 || hr < 6 ? 'dark' : 'light'; } if (t === 'dark' || t === 'light') document.documentElement.setAttribute('data-theme', t); else document.documentElement.removeAttribute('data-theme'); }
  /* ---------- ui helpers ---------- */
  function modal(html, init) {
    var m = document.createElement('div'); m.className = 'modal'; m.innerHTML = '<div class="box" role="dialog" aria-modal="true">' + html + '</div>'; document.body.appendChild(m);
    function close() { m.remove(); }
    m.addEventListener('click', function (e) { if (e.target === m || e.target.hasAttribute('data-x')) close(); });
    m.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    if (init) init(m.firstChild, close);
    var f = m.querySelector('input,button'); if (f) f.focus();
  }
  var toastT;
  function toast(msg, ms) { var t = document.getElementById('toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); } t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(function () { t.hidden = true; }, ms || 3800); }

  function route() { var h = (location.hash || '').replace('#', ''); view = !h && document.querySelector('nav a[href="#now"]') === document.querySelector('nav a') ? 'now' : ['diary', 'now', 'fortnight', 'rules', 'more'].concat(window.WDPlan ? ['plan'] : []).concat(window.WDOffice ? window.WDOffice.views : []).indexOf(h) >= 0 ? h : 'diary'; render(); main.scrollTop = 0; }
  window.addEventListener('hashchange', route);
  setInterval(function () { applyTheme(); checkAlerts(); var ch = tickLive(); if (view === 'now' && !document.querySelector('.modal')) renderNow(); else if (ch && view === 'diary' && !document.querySelector('.modal')) renderDiary(); }, 60000);
  if (!S.settings.firstUse) { S.settings.firstUse = Date.now(); try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }
  // Opening the app always starts on Today. A phone can bring back the page that was open last time (for example More).
  // Kept as they are: a reload, and the return from Google sign-in (its address carries the sign-in answer).
  (function () {
    try {
      var nv = (performance.getEntriesByType('navigation')[0] || {}).type, h = location.hash || '';
      if (!navigator.webdriver && nv !== 'reload' && nv !== 'back_forward' && h && h !== '#now' && !/[=&]/.test(h)) history.replaceState(null, '', location.pathname + location.search + '#now');
    } catch (e) {}
  })();
  // Coming back to the app after 15 minutes or more away also shows Today, unless a box is open.
  var awayAt = 0;
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { awayAt = Date.now(); return; }
    var away = awayAt ? Date.now() - awayAt : 0; awayAt = 0;
    if (away > 15 * 60000 && location.hash && location.hash !== '#now' && !/[=&]/.test(location.hash) && !document.querySelector('.modal')) location.hash = '#now';
  });
  applyTheme(); tickLive(); route(); initSync();
  /* ---------- first open: sign-in page, then set-up page ---------- */
  function screenOver(html, cls) { var m = document.createElement('div'); m.className = 'welcome ' + (cls || ''); m.innerHTML = '<div class="winner">' + html + '</div>'; document.body.appendChild(m); return m; }
  function brandHTML() { return '<div class="wbrand"><svg viewBox="0 0 64 40" width="64" height="40" aria-hidden="true"><path d="M4 6v28h36" fill="none" stroke="var(--work)" stroke-width="7"/><path d="M20 10h40" stroke="var(--work)" stroke-width="7"/></svg><h1>APS Logbook</h1><p>Truck work diary, planner and paperwork</p></div>'; }
  function welcomePage() {
    var m = screenOver(brandHTML() + '<div class="wbtns"><button class="btn pri big" id="wl-g">Sign in with Google</button><button class="btn big" id="wl-skip">Use without an account</button></div>'
      + '<p class="hint">With Google, your diary and paperwork are saved to your own Google Drive and come back on any phone or computer you sign in on. New here? The same button makes your account.</p><p class="hint">This app is a personal record and planner. It is not an approved electronic work diary, so keep your written work diary.</p>');
    m.querySelector('#wl-g').addEventListener('click', function () { if (!navigator.onLine) return toast('No internet. Connect and try again, or use the app without an account for now.'); try { localStorage.setItem('workdiary.welcome', '1'); } catch (e) {} location.hash = '#now'; window.WDDrive.signIn(); });
    m.querySelector('#wl-skip').addEventListener('click', function () { S.settings.guest = true; touchSettings(); save(); m.remove(); setupPage(); });
  }
  function setupPage() {
    var st = S.settings, pic = { logo: '', signature: '' };
    var m = screenOver('<h2>Your details</h2><p class="hint">Fill in what you want now. Nothing here is required, and you can change it all later under More.</p>'
      + '<div class="form" style="grid-template-columns:1fr"><label>Your name<input id="su-name" autocomplete="name" value="' + esc(st.name || '') + '"></label><label>Driver licence number<input id="su-lic" inputmode="numeric" autocomplete="off" value="' + esc(st.licence || '') + '"></label>'
      + '<label>Base state (time zone)<select id="su-base">' + Object.keys(ZONES).map(function (z) { return '<option' + (z === st.base ? ' selected' : '') + '>' + z + '</option>'; }).join('') + '</select></label><label>Hours option' + optSelect('su-opt', st.opt) + '</label>'
      + '<label>Usual number plate<input id="su-plate" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" value="' + esc(st.plate || '') + '"></label><label>Accreditation number (BFM or AFM)<input id="s-accr" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" value="' + esc(st.accr || '') + '"></label>'
      + (window.WDOffice ? '<label>Company name<input id="su-co" autocomplete="organization"></label><label>Company logo<input type="file" id="su-logo" accept="image/*"></label><div id="su-logov"></div><div><span class="lab">Your signature</span><div id="su-sigv"></div><div id="su-sig"></div><button type="button" class="btn" id="su-draw">Draw my signature</button></div><p class="hint">The company name, logo and signature are used on the Safe Driving form. Invoices are not changed.</p>' : '')
      + '</div><div class="wbtns"><button class="btn pri big" id="su-ok">Save and start</button><button class="btn big" id="su-later">Skip for now</button></div>', 'setup');
    var q = function (id) { var e = m.querySelector(id); return e ? e.value.trim() : ''; };
    if (window.WDOffice) {
      m.querySelector('#su-logo').addEventListener('change', function (e) { var f = e.target.files[0]; if (f) window.WDOffice.readImage(f).then(function (v) { pic.logo = v; m.querySelector('#su-logov').innerHTML = '<img src="' + v + '" alt="Company logo" class="wimg">'; }, function (er) { toast(er.message); }); });
      m.querySelector('#su-draw').addEventListener('click', function (e) { e.target.hidden = true; window.WDOffice.sigPad(m.querySelector('#su-sig'), 'Use this signature', function (v) { pic.signature = v; m.querySelector('#su-sig').innerHTML = ''; m.querySelector('#su-sigv').innerHTML = '<img src="' + v + '" alt="Your signature" class="wimg sig">'; e.target.hidden = false; e.target.textContent = 'Draw it again'; }, function () { m.querySelector('#su-sig').innerHTML = ''; e.target.hidden = false; }); });
    }
    function finish(saveIt) {
      if (saveIt) { st.name = q('#su-name'); st.licence = q('#su-lic'); st.base = q('#su-base') || st.base; st.opt = q('#su-opt') || st.opt; st.plate = q('#su-plate').toUpperCase(); st.accr = q('#s-accr').toUpperCase(); if (st.plate) addRego('truck', st.plate); }
      st.setup = true; touchSettings(); save(); m.remove(); render();
      if (saveIt && window.WDOffice && (q('#su-co') || pic.logo || pic.signature)) window.WDOffice.saveProfile({ name: st.name, licence: st.licence, company: q('#su-co'), logo: pic.logo, signature: pic.signature }).catch(function () { toast('Your details are saved. The logo or signature could not be saved. Add them later under Paperwork, Forms.'); });
    }
    m.querySelector('#su-ok').addEventListener('click', function () { finish(true); });
    m.querySelector('#su-later').addEventListener('click', function () { finish(false); });
  }
  function hasData() { return !!(S.settings.name || firstDay() !== null); }
  function boot() {
    if (HOSTED) return;
    var back = false; try { back = localStorage.getItem('workdiary.welcome') === '1'; localStorage.removeItem('workdiary.welcome'); } catch (e) {}
    if (S.settings.setup) return;
    if (hasData()) { S.settings.setup = true; return; }
    var D2 = window.WDDrive;
    if (D2 && D2.connected()) { // just signed in: fetch what this account already has, then ask only if it is a new driver
      var w = screenOver(brandHTML() + '<p class="wload" role="status">Getting your diary from Google Drive…</p>');
      var done = false, go = function () { if (done) return; done = true; w.remove(); if (S.settings.setup || hasData()) { S.settings.setup = true; touchSettings(); save(); render(); toast('Welcome back. Your diary is loaded.'); } else setupPage(); };
      D2.syncNow().then(go, go); setTimeout(go, 12000);
    } else if (!D2 || S.settings.guest) setupPage();
    else welcomePage(); // also after a cancelled Google sign-in
  }
  function bookPage(m) { // one diary page, with buttons to turn to the day before or after
    window.WDOffice.core().then(function (APS) {
      return window.WDOffice.preview('Diary-' + keyOf(m), [pageSvg(APS, m)], { label: fmtDay(m, true), prev: function () { bookPage(m - 1); }, next: function () { bookPage(m + 1); }, closed: function () { if (focus !== m && location.hash === '#diary') { focus = m; render(); } } });
    }).catch(function (e) { toast((e && e.message) || 'The page could not be made.'); });
  }
  function removeDays() { // clear the records of a range of days, for old plans or test days
    var nw = nowBase(), has = function (k) { var d = S.days[k]; return d && ((d.s && d.s.indexOf('w') >= 0) || (d.ev && Object.keys(d.ev).length) || d.opt); };
    var ks = Object.keys(S.days).filter(has).sort(), after = ks.filter(function (k) { return k > keyOf(nw.n); });
    if (!ks.length) return toast('There are no records to remove.');
    var a0 = after.length ? after[0] : ks[0], b0 = after.length ? after[after.length - 1] : ks[0];
    modal('<h2>Remove days</h2><p class="hint">Clears the work, places, odometers and hours option of every day in the range. Use it for old plans or test days. Invoices, forms and notes are not touched.</p>'
      + '<div class="form" style="grid-template-columns:1fr 1fr"><label>From<input type="date" id="rd-a" value="' + a0 + '"></label><label>To<input type="date" id="rd-b" value="' + b0 + '"></label></div>'
      + (after.length ? '<div class="tools" style="margin-top:8px"><button class="btn sm" id="rd-fut">All days after today</button></div>' : '') + '<p class="note" id="rd-n" role="status" style="margin-top:10px"></p><div class="acts"><button class="btn" data-x>Cancel</button><button class="btn danger" id="rd-ok">Remove</button></div>', function (box, close) {
      var A = box.querySelector('#rd-a'), B = box.querySelector('#rd-b'), N = box.querySelector('#rd-n'), ok = box.querySelector('#rd-ok'), armed = false;
      var pick = function () { return A.value && B.value && A.value <= B.value ? ks.filter(function (k) { return k >= A.value && k <= B.value; }) : []; };
      var show = function () { var L = pick(), past = L.filter(function (k) { return k <= keyOf(nw.n); }).length; armed = false; ok.textContent = 'Remove'; ok.disabled = !L.length; N.textContent = L.length ? L.length + ' day' + (L.length > 1 ? 's' : '') + ' with records, from ' + fmtDay(dayNum(L[0]), true) + ' to ' + fmtDay(dayNum(L[L.length - 1]), true) + '.' + (past ? ' ' + past + ' of them ' + (past > 1 ? 'are' : 'is') + ' today or in the past: only remove days that are not real work records.' : '') : 'No days with records in this range.'; };
      A.addEventListener('change', show); B.addEventListener('change', show); show();
      var f = box.querySelector('#rd-fut'); if (f) f.addEventListener('click', function () { A.value = after[0]; B.value = after[after.length - 1]; show(); });
      ok.addEventListener('click', function () {
        var L = pick(); if (!L.length) return;
        if (!armed) { armed = true; ok.textContent = 'Tap again to remove ' + L.length + ' day' + (L.length > 1 ? 's' : ''); return; }
        snapshot(); L.forEach(function (k) { var d = S.days[k]; d.s = BLANK; delete d.ev; delete d.opt; delete d.skip; d.c = 1; d.t = Date.now(); dirty(dayNum(k)); });
        save(); close(); render(); toast(L.length + ' day' + (L.length > 1 ? 's' : '') + ' removed. Undo is on the Diary page.', 7000);
      });
    });
  }
  function logOut() {
    var D2 = window.WDDrive, on = D2 && D2.connected();
    modal('<h2>Log out?</h2><p class="hint">' + (on ? 'The app first saves everything to your Google Drive, then removes your diary and paperwork from this phone. When you sign in again, it all comes back.' : 'You are not signed in to Google, so there is no copy in the cloud. Logging out removes your diary and paperwork from this phone for good. Save a backup file first.') + '</p><p class="hint" id="lo-s" role="status"></p><div class="acts"><button class="btn" data-x>Cancel</button><button class="btn danger" id="lo-ok">' + (on ? 'Save and log out' : 'Delete and log out') + '</button></div>', function (box, close) {
      box.querySelector('#lo-ok').addEventListener('click', function () {
        var s = box.querySelector('#lo-s'), btn = box.querySelector('#lo-ok'); btn.disabled = true;
        var wipe = function () { s.textContent = 'Logging out…'; try { localStorage.removeItem(KEY); } catch (e) {} if (D2) D2.forget(); (window.WDOffice ? window.WDOffice.wipe() : Promise.resolve()).then(function () { location.replace(location.pathname); }); };
        if (!on) return wipe();
        if (!navigator.onLine) { s.textContent = 'No internet, so your latest changes cannot be saved to Google Drive. Connect and try again. Nothing was removed.'; btn.disabled = false; return; }
        if (!D2.signedIn()) { s.textContent = 'Your Google sign-in has run out. Tap the Drive button at the top to sign in, then log out again. Nothing was removed.'; btn.disabled = false; return; }
        s.textContent = 'Saving to Google Drive…';
        D2.syncNow().then(function () { if (D2.state() === 'ok') wipe(); else { s.textContent = 'The save to Google Drive did not finish. Try again. Nothing was removed.'; btn.disabled = false; } });
      });
    });
  }
  window.addEventListener('load', function () { setTimeout(boot, 50); });
  if (!HOSTED) {
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      var hadSW = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.register('service-worker.js').catch(function () {});
      navigator.serviceWorker.addEventListener('controllerchange', function () { if (hadSW) toast('App updated. Close and open it again to use the new version.'); });
    }
  }
  window.__wd = { S: S, loadExample: loadExample, render: render, pageOf: pageOf, pageSvg: pageSvg, an: analyseAll, optOf: optOf, diaryDay: diaryDay };
})();
