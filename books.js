/* APS Logbook: the driver's paper work diary books.
   Each book has a number, place of issue, first day, first page and the reason it was issued,
   matching the NHVR National Driver Work Diary application form:
   first work diary, or a replacement because the last one was completed, lost, stolen or destroyed
   (the app also offers "damaged" for a book that can no longer be used).
   A "fresh start" book leaves the records before its first day out of the fatigue count.
   Those records are never deleted: they stay in the diary, marked as archived, and the fresh start can be undone.
   This file has no screen code, so it can be tested on its own (see tests/). */
(function (root) {
  'use strict';
  var D = 96;
  var REASONS = {
    first: { label: 'First work diary', lostLike: false },
    completed: { label: 'Completed (full)', lostLike: false },
    lost: { label: 'Lost', lostLike: true },
    stolen: { label: 'Stolen', lostLike: true },
    destroyed: { label: 'Destroyed', lostLike: true },
    damaged: { label: 'Damaged', lostLike: true }
  };

  function dayNum(key) { var p = String(key).split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 864e5); }
  function keyOf(n) { var d = new Date(n * 864e5); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0'); }
  // Paper diaries can start at page 00, so 0 is a real page
  function okPage(p) { return p !== '' && p != null && isFinite(+p) && +p >= 0 && Math.floor(+p) === +p; }
  function fmtPage(p) { p = +p; return p < 10 ? '0' + p : String(p); }
  function validKey(k) { return typeof k === 'string' && /^\d{4}-\d\d-\d\d$/.test(k) && keyOf(dayNum(k)) === k; }

  // Old saves only have { d, no, p }. Those lines are kept as they are: a line with no reason is a page-count line.
  function list(books) {
    return (Array.isArray(books) ? books : []).filter(function (b) { return b && validKey(b.d) && okPage(b.p); })
      .slice().sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : 0; });
  }
  // The line in force on a day (latest first day on or before it)
  function lineAt(books, key) { var b = null; list(books).forEach(function (x) { if (x.d <= key) b = x; }); return b; }
  // The book in force on a day: the latest line that started a book (has a reason), or the oldest line if none do
  function bookAt(books, key) {
    var L = list(books).filter(function (x) { return x.d <= key; }), b = null;
    L.forEach(function (x) { if (x.reason) b = x; });
    if (!b && L.length) { b = L[0]; L.forEach(function (x) { if (x.no) b = x; }); }
    return b;
  }
  // Page number on day n. hasWork(n) is only used when days with no work do not use a page.
  function pageOf(books, n, pageSkip, hasWork) {
    var line = lineAt(books, keyOf(n)); if (!line) return null;
    var n0 = dayNum(line.d), page = +line.p;
    if (pageSkip) { if (!hasWork(n)) return null; for (var i = n0; i < n; i++) if (hasWork(i)) page++; } else page += n - n0;
    var bk = bookAt(books, keyOf(n));
    return { no: line.no || (bk && bk.no) || '', page: page, book: bk || line };
  }
  // First day counted after the latest fresh start, or null
  function freshCut(books) { var c = null; list(books).forEach(function (x) { if (x.fresh && x.reason && REASONS[x.reason] && REASONS[x.reason].lostLike) c = x.d; }); return c; }
  // How many days of records the rules look back over (the longest counting period)
  function needDays(rules) { var p = 0; (rules || []).forEach(function (r) { if (r && r.P > p) p = r.P; }); return Math.max(1, Math.ceil(p / D)); }
  // INSUFFICIENT_HISTORY while the records since the fresh start are shorter than the longest counting period
  function history(books, todayN, need) {
    var cut = freshCut(books); if (!cut) return { status: 'ok', cut: null };
    var c = dayNum(cut), until = c + need;
    return { status: todayN < until ? 'insufficient' : 'ok', cut: cut, cutN: c, untilN: until, have: Math.max(0, todayN - c), need: need };
  }
  // A finding whose counting period starts before the fresh start can only be partly checked.
  // Too much work is still proved by the records alone (unknown time can only add work).
  // A missing rest break is not: the records before the fresh start are not counted, so it needs review.
  function review(f, cutSlot) { return cutSlot != null && f && f.from < cutSlot && f.kind !== 'work'; }

  function check(books, e) {
    if (!e || !REASONS[e.reason]) return 'Choose why you have this book.';
    if (!validKey(e.d)) return 'Choose the day of the first page.';
    if (!okPage(e.p)) return 'Enter the first page number (00 or more).';
    if (!String(e.no || '').trim()) return 'Enter the work diary number.';
    var L = list(books).filter(function (x) { return x.reason && x.id !== e.id; });
    if (L.some(function (x) { return x.d === e.d; })) return 'Another book already starts on that day.';
    return null;
  }
  function add(books, e) {
    var err = check(books, e); if (err) throw Error(err);
    var b = { id: e.id || 'bk' + Date.now().toString(36), d: e.d, no: String(e.no).trim().toUpperCase(), p: +e.p, place: String(e.place || '').trim(), state: e.state || '',
      reason: e.reason, why: String(e.why || '').trim(), fresh: !!(e.fresh && REASONS[e.reason].lostLike), added: e.added || Date.now() };
    return list(books).filter(function (x) { return !(x.d === b.d && !x.reason) && x.id !== b.id; }).concat([b]).sort(function (x, y) { return x.d < y.d ? -1 : 1; });
  }
  // What the NHVR asks for after a replacement. Source: nhvr.gov.au, Work diary page, December 2026.
  function nhvrNote(reason) {
    if (!reason || reason === 'first') return '';
    var lost = REASONS[reason] && REASONS[reason].lostLike;
    return 'The NHVR says to notify them within two business days if your work diary is completed, lost, stolen or destroyed.'
      + (lost ? ' Until your new diary is issued, record your work and rest on supplementary records (for up to seven business days), keep each one in the truck for 28 days and give a copy to your record keeper within 21 days.'
        + ' If the old diary turns up after the new one is issued, write CANCELLED across every unused page, do not use it again, and tell the NHVR if it is found within 28 days.' : '')
      + (reason === 'damaged' ? ' The NHVR form has no "damaged" box: if the damaged diary can no longer be used, tick Destroyed and describe the damage.' : '');
  }

  var api = { REASONS: REASONS, list: list, lineAt: lineAt, bookAt: bookAt, pageOf: pageOf, freshCut: freshCut, needDays: needDays, history: history, review: review, check: check, add: add, nhvrNote: nhvrNote, fmtPage: fmtPage, okPage: okPage, dayNum: dayNum, keyOf: keyOf };
  root.WDBooks = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
