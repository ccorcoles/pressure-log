import { test } from 'node:test';
import assert from 'node:assert/strict';

const saved = {};
globalThis.localStorage = { getItem: (k) => saved[k] ?? null, setItem: (k, v) => { saved[k] = v; } };
globalThis.addEventListener = () => {};
const store = await import('../js/store.js');
const { buildRequests, parseData, sameRecords } = await import('../js/sheet.js');

const profile = { ...store.profile(), name: 'Ada', born: '1950-02-03' };
const recs = {
  a: { id: 'a', at: '2026-12-01T08:00', sys: 120, dia: 80, updatedAt: 1 },
  b: { id: 'b', at: '2026-12-02T20:30', sys: 140, dia: 84, pulse: 70, arm: 'left', note: '=1+1', updatedAt: 1 },
  c: { id: 'c', deleted: true, updatedAt: 5 },
};
const written = (reqs, id) => reqs.find((r) => r.updateCells?.start?.sheetId === id).updateCells.rows;

test('the newest version of a record wins, in either direction', () => {
  const newer = { ...recs.a, sys: 125, updatedAt: 9 };
  assert.equal(store.merge(recs, { a: newer }).a.sys, 125);
  assert.equal(store.merge({ a: newer }, recs).a.sys, 125);
  assert.equal(store.merge(recs, { a: { id: 'a', deleted: true, updatedAt: 9 } }).a.deleted, true);
});

test('records survive the trip through the hidden tab', () => {
  const values = written(buildRequests(recs, profile, [0]), 2)
    .map((r) => r.values.map((v) => v.userEnteredValue.stringValue));
  const back = parseData([...values, ['x', 'not json'], ['y', '{"id":"y","updatedAt":1}']]);
  assert.deepEqual(back.recs, recs);
  assert.ok(sameRecords(back.recs, recs));
});

test('the printed page lists readings newest first and leaves out deleted ones', () => {
  const rows = written(buildRequests(recs, profile, [0]), 1);
  assert.equal(rows.length, 8);
  const [date, time, sys, , , arm, note] = rows[6].values;
  assert.equal(date.userEnteredValue.numberValue, 46358); // 2 December 2026
  assert.equal(time.userEnteredValue.numberValue, 20.5 / 24);
  assert.equal(sys.userEnteredValue.numberValue, 140);
  assert.equal(sys.userEnteredFormat.textFormat.bold, true);
  assert.equal(arm.userEnteredValue.stringValue, 'Left');
  assert.equal(note.userEnteredValue.stringValue, '=1+1'); // text, not a formula
  assert.equal(rows[7].values[2].userEnteredFormat.textFormat.bold, false);
});

test('no text is hidden underneath a merged cell', () => {
  const reqs = buildRequests(recs, profile, [0]);
  const rows = written(reqs, 1);
  assert.equal(rows[1].values[4].userEnteredValue.stringValue, '1 Dec 2026 to 2 Dec 2026');
  for (const { mergeCells } of reqs.filter((r) => r.mergeCells)) {
    const { startRowIndex: r, startColumnIndex: c0, endColumnIndex: c1 } = mergeCells.range;
    for (let c = c0 + 1; c < c1; c++) assert.equal(rows[r].values[c].userEnteredValue, undefined);
  }
});

test('an empty log still leaves one row below the frozen header', () => {
  assert.equal(written(buildRequests({}, profile, [0]), 1).length, 7);
});

test('an existing sheet is redrawn without adding or deleting tabs', () => {
  const kinds = buildRequests(recs, profile, [1, 2]).map((r) => Object.keys(r)[0]);
  for (const k of ['addSheet', 'deleteSheet', 'addProtectedRange']) assert.ok(!kinds.includes(k));
});
