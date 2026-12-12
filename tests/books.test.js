/* Run with: node --test tests/
   Work diary books, page numbers, fresh start and how the fatigue engine sees it. */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const vm = require('vm');

const B = require('../books.js');
const ctx = { window: {} }; ctx.globalThis = ctx;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8'), ctx);
const FM = ctx.window.FM;
const D = 96;

const books = [
  { id: 'a', d: '2026-11-01', no: 'W100', p: 1, reason: 'first' },
  { id: 'b', d: '2026-11-20', no: 'W200', p: 1, reason: 'completed' }
];

test('page numbers follow each book', () => {
  const n = B.dayNum('2026-11-05');
  assert.deepStrictEqual([B.pageOf(books, n, false).no, B.pageOf(books, n, false).page], ['W100', 5]);
  const m = B.dayNum('2026-11-22');
  assert.deepStrictEqual([B.pageOf(books, m, false).no, B.pageOf(books, m, false).page], ['W200', 3]);
  assert.strictEqual(B.pageOf(books, B.dayNum('2026-10-31'), false), null);
});

test('days with no work do not use a page when that option is on', () => {
  const work = new Set([B.dayNum('2026-11-20'), B.dayNum('2026-11-23')]);
  const has = (n) => work.has(n);
  assert.strictEqual(B.pageOf(books, B.dayNum('2026-11-23'), true, has).page, 2);
  assert.strictEqual(B.pageOf(books, B.dayNum('2026-11-22'), true, has), null);
});

test('old saves with only { d, no, p } keep working', () => {
  const old = [{ d: '2026-11-01', no: 'X1', p: 54 }];
  assert.strictEqual(B.pageOf(old, B.dayNum('2026-11-03'), false).page, 56);
  assert.strictEqual(B.pageOf(old, B.dayNum('2026-11-03'), false).no, 'X1');
  assert.strictEqual(B.freshCut(old), null);
});

test('a page-count line inside a book keeps the book number', () => {
  const L = books.concat([{ d: '2026-11-25', p: 10 }]);
  const pg = B.pageOf(L, B.dayNum('2026-11-26'), false);
  assert.deepStrictEqual([pg.no, pg.page], ['W200', 11]);
});

test('completed book: no fresh start, history carries on', () => {
  assert.strictEqual(B.freshCut(books), null);
  assert.strictEqual(B.history(books, B.dayNum('2026-11-21'), 14).status, 'ok');
});

test('fresh start only for lost, stolen, destroyed or damaged', () => {
  const c = B.add(books, { d: '2026-12-01', no: 'w300', p: 1, reason: 'completed', fresh: true });
  assert.strictEqual(B.freshCut(c), null, 'completed can never be a fresh start');
  for (const r of ['lost', 'stolen', 'destroyed', 'damaged']) {
    const L = B.add(books, { d: '2026-12-01', no: 'W300', p: 1, reason: r, why: 'Left behind', fresh: true });
    assert.strictEqual(B.freshCut(L), '2026-12-01', r);
    assert.strictEqual(L.find((x) => x.d === '2026-12-01').no, 'W300');
  }
});

test('keep older data: lost book without fresh start counts everything', () => {
  const L = B.add(books, { d: '2026-12-01', no: 'W300', p: 1, reason: 'lost', fresh: false });
  assert.strictEqual(B.freshCut(L), null);
});

test('insufficient history until the longest counting period is covered', () => {
  const L = B.add(books, { d: '2026-12-01', no: 'W300', p: 1, reason: 'stolen', fresh: true });
  const need = B.needDays(FM.analyse(new Uint8Array(D), 'bfm', null).rules);
  assert.ok(need >= 14, 'BFM looks back at least 14 days, got ' + need);
  const h = B.history(L, B.dayNum('2026-12-05'), need);
  assert.strictEqual(h.status, 'insufficient');
  assert.strictEqual(h.have, 4);
  assert.strictEqual(B.history(L, B.dayNum('2026-12-01') + need, need).status, 'ok');
  assert.ok(B.needDays(FM.analyse(new Uint8Array(D), 'std', null).rules) >= 7);
});

test('the fresh start is undone by turning fresh off, records were never removed', () => {
  let L = B.add(books, { d: '2026-12-01', no: 'W300', p: 1, reason: 'destroyed', fresh: true });
  L = L.map((x) => (x.d === '2026-12-01' ? Object.assign({}, x, { fresh: false }) : x));
  assert.strictEqual(B.freshCut(L), null);
});

test('checks on a new book', () => {
  assert.match(B.check(books, { d: '2026-12-01', no: '', p: 1, reason: 'lost' }), /number/);
  assert.match(B.check(books, { d: '2026-12-01', no: 'A', p: -1, reason: 'lost' }), /page/);
  assert.match(B.check(books, { d: '2026-12-01', no: 'A', p: NaN, reason: 'lost' }), /page/);
  assert.strictEqual(B.check(books, { d: '2026-12-01', no: 'A', p: 0, reason: 'lost' }), null);
  assert.match(B.check(books, { d: '2026-11-20', no: 'A', p: 1, reason: 'lost' }), /already/);
  assert.match(B.check(books, { d: '2026-02-30', no: 'A', p: 1, reason: 'lost' }), /day/);
  assert.match(B.check(books, { d: '2026-12-01', no: 'A', p: 1, reason: 'misplaced' }), /why/);
  assert.strictEqual(B.check(books, { d: '2026-12-01', no: 'A', p: 1, reason: 'lost' }), null);
});

test('NHVR reminder for replacements', () => {
  assert.strictEqual(B.nhvrNote('first'), '');
  assert.match(B.nhvrNote('lost'), /two business days/);
  assert.match(B.nhvrNote('lost'), /supplementary/);
  assert.match(B.nhvrNote('damaged'), /Destroyed/);
});

/* Engine: what a fresh start does to the count. The app builds the timeline with days before the cut left out. */
function timeline(days, d0, nDays, cutDay) {
  const W = new Uint8Array(nDays * D);
  for (const [day, from, to] of days) { if (cutDay != null && day < cutDay) continue; for (let i = day * D + from; i < day * D + to; i++) W[i] = 1; }
  return W;
}
const h = (x) => x * 4;

test('records before a fresh start are not counted', () => {
  // days 0-5: 12h work a day; fresh start on day 7; day 7: 10h work
  const days = [];
  for (let d = 0; d < 6; d++) days.push([d, h(6), h(18)]);
  days.push([7, h(6), h(16)]);
  const all = timeline(days, 0, 20, null), fresh = timeline(days, 0, 20, 7);
  let wAll = 0, wFresh = 0; for (const x of all) wAll += x; for (const x of fresh) wFresh += x;
  assert.strictEqual(wAll, h(82));
  assert.strictEqual(wFresh, h(10));
  const m = FM.meters(fresh, 'std', null, 8 * D).list.find((x) => x.id === 'w7');
  if (m) assert.strictEqual(m.used, h(10));
});

test('too much work after a fresh start is still a confirmed breach (work findings are not marked for review)', () => {
  // 13h straight on the fresh-start day breaks Standard 12h in 24h
  const W = timeline([[7, h(5), h(18)]], 0, 20, 7);
  const res = FM.analyse(W, 'std', null);
  const work = res.findings.filter((f) => f.kind === 'work' && !f.warn);
  assert.ok(work.length > 0, 'expected a work breach');
  const cutSlot = 7 * D;
  work.forEach((f) => assert.strictEqual(B.review(f, cutSlot), false));
});

test('a missing-rest finding whose period starts before the fresh start needs review', () => {
  assert.strictEqual(B.review({ kind: 'rest', from: 5 * D }, 7 * D), true);
  assert.strictEqual(B.review({ kind: 'rest', from: 8 * D }, 7 * D), false);
  assert.strictEqual(B.review({ kind: 'rest', from: 5 * D }, null), false);
});

test('completed book in the middle of a week: the count runs straight across books', () => {
  // same records with or without a new completed book; nothing in the engine input changes
  const days = [[0, h(6), h(17)], [1, h(6), h(17)], [2, h(6), h(17)]];
  const W = timeline(days, 0, 10, B.freshCut(books) ? 1 : null);
  let w = 0; for (const x of W) w += x;
  assert.strictEqual(w, h(33));
});

test('a book can start at page 00', () => {
  const L = B.add(books, { d: '2026-12-11', no: 'W400', p: parseInt('00', 10), reason: 'lost', fresh: true });
  assert.strictEqual(B.pageOf(L, B.dayNum('2026-12-11'), false).page, 0);
  assert.strictEqual(B.pageOf(L, B.dayNum('2026-12-13'), false).page, 2);
  assert.strictEqual(B.fmtPage(0), '00');
  assert.strictEqual(B.fmtPage(7), '07');
  assert.strictEqual(B.fmtPage(42), '42');
  assert.strictEqual(B.freshCut(L), '2026-12-11');
});
