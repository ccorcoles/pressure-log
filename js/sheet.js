// Builds the Google Sheets batchUpdate that lays out the printable log.
// Pure functions: no network and no DOM, so they can be tested in Node.
import { average, isHigh, isMorning, lastDays } from './stats.js';
import { listReadings } from './store.js';

export const REPORT = 1; // sheetId of the printable tab
export const DATA = 2; // sheetId of the hidden tab the app syncs from
export const DATA_TITLE = 'App data (do not edit)';
export const LAYOUT_VERSION = 1; // raise when the layout changes, to redraw existing sheets

// Pixel widths add up to 660, the printable width of A4 portrait at 100%.
const WIDTHS = [120, 55, 75, 75, 60, 55, 220];
const HEADERS = ['Date', 'Time', 'Systolic\nmmHg', 'Diastolic\nmmHg', 'Pulse\nbpm', 'Arm', 'Notes'];
const COLS = WIDTHS.length;
const HEAD_ROWS = 6; // frozen, so Google Sheets repeats them on every printed page

const rgb = (hex) => ({
  rgbColor: {
    red: parseInt(hex.slice(1, 3), 16) / 255,
    green: parseInt(hex.slice(3, 5), 16) / 255,
    blue: parseInt(hex.slice(5, 7), 16) / 255,
  },
});
const INK = rgb('#14212b');
const MUTED = rgb('#4d5d69');
const TINT = rgb('#e3ebf2');
const HIGH = rgb('#f6dfe6');
const RULE = { style: 'SOLID', colorStyle: rgb('#c3ced7') };
const STRONG = { style: 'SOLID_MEDIUM', colorStyle: rgb('#23527c') };

// Google Sheets stores dates as days since 30 December 1899.
const serialDay = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5 + 25569;
const serialTime = (iso) => (+iso.slice(11, 13) * 60 + +iso.slice(14, 16)) / 1440;

export const longDate = (iso) =>
  new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });

const text = { fontFamily: 'Arial', fontSize: 10, foregroundColorStyle: INK };

function cell(value, { font, ...format } = {}) {
  const c = {
    userEnteredFormat: {
      verticalAlignment: 'MIDDLE', wrapStrategy: 'WRAP', ...format, textFormat: { ...text, ...font },
    },
  };
  // stringValue is never evaluated, so a note starting with "=" stays plain text.
  if (typeof value === 'number') c.userEnteredValue = { numberValue: value };
  else if (value) c.userEnteredValue = { stringValue: value };
  return c;
}

const grid = (r0, r1, c0, c1) => ({
  sheetId: REPORT, startRowIndex: r0, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1,
});

// A row where values sit at given columns and every cell shares a format.
const spread = (at, opts) =>
  Array.from({ length: COLS }, (_, c) => cell(at[c]?.value ?? '', { ...opts, ...at[c]?.opts }));

const bp = (avg) => (avg ? `${avg.sys}/${avg.dia}` : '–');

function reportRows(recs, p) {
  const list = lastDays(listReadings(recs), p.days);
  const high = list.filter((r) => isHigh(r, p)).length;
  const who = [p.name, p.born && `Born ${longDate(p.born)}`].filter(Boolean).join('     ');
  const first = list.at(-1);
  const period = first ? `${longDate(first.at)} to ${longDate(list[0].at)}` : '';
  const right = { horizontalAlignment: 'RIGHT' };
  const label = { font: { fontSize: 9, foregroundColorStyle: MUTED }, backgroundColorStyle: TINT };
  const value = { font: { fontSize: 14, bold: true }, backgroundColorStyle: TINT, horizontalAlignment: 'LEFT' };

  const rows = [
    spread({ 0: { value: 'Blood pressure log' } }, { font: { fontSize: 18, bold: true } }),
    spread({ 0: { value: who }, 4: { value: period, opts: right } }, { font: { fontSize: 11 } }),
    spread({
      0: { value: 'Average' },
      2: { value: 'Before 12:00' },
      4: { value: 'From 12:00' },
      6: { value: `At or above ${p.targetSys}/${p.targetDia} (in bold)` },
    }, label),
    spread({
      0: { value: bp(average(list)) },
      2: { value: bp(average(list.filter(isMorning))) },
      4: { value: bp(average(list.filter((r) => !isMorning(r)))) },
      6: { value: `${high} of ${list.length}` },
    }, value),
    spread({}, {}),
    HEADERS.map((h, c) => cell(h, {
      font: { bold: true },
      horizontalAlignment: c >= 2 && c <= 4 ? 'CENTER' : 'LEFT',
      verticalAlignment: 'BOTTOM',
      borders: { bottom: STRONG },
    })),
  ];

  for (const r of list) {
    const flagged = isHigh(r, p);
    const base = { borders: { bottom: RULE }, padding: { top: 4, bottom: 4, left: 3, right: 3 } };
    const num = {
      ...base, horizontalAlignment: 'CENTER', font: { fontSize: 11, bold: flagged },
      ...(flagged && { backgroundColorStyle: HIGH }),
    };
    rows.push([
      cell(serialDay(r.at), { ...base, horizontalAlignment: 'LEFT', numberFormat: { type: 'DATE', pattern: 'ddd d mmm yyyy' } }),
      cell(serialTime(r.at), { ...base, horizontalAlignment: 'LEFT', numberFormat: { type: 'TIME', pattern: 'hh:mm' } }),
      cell(r.sys, num),
      cell(r.dia, num),
      cell(r.pulse ?? '', { ...base, horizontalAlignment: 'CENTER' }),
      cell({ left: 'Left', right: 'Right' }[r.arm] ?? '', base),
      cell(r.note ?? '', base),
    ]);
  }
  if (!list.length) rows.push(spread({ 0: { value: 'No readings' } }, { wrapStrategy: 'OVERFLOW_CELL' }));
  return rows;
}

const resize = (sheetId, dimension, start, end, pixelSize) => ({
  updateDimensionProperties: {
    range: { sheetId, dimension, startIndex: start, endIndex: end },
    properties: { pixelSize },
    fields: 'pixelSize',
  },
});

// `existing` holds the sheetIds already in the file. The whole result is sent as
// one batchUpdate, which Google applies completely or not at all.
export function buildRequests(recs, profile, existing) {
  const rows = reportRows(recs, profile);
  const data = [
    { id: '_layout', v: LAYOUT_VERSION, drawn: drawnKey(recs, profile) },
    ...Object.values(recs),
  ].map((r) => ({
    values: [
      { userEnteredValue: { stringValue: r.id } },
      { userEnteredValue: { stringValue: JSON.stringify(r) } },
    ],
  }));
  const req = [];

  if (!existing.includes(REPORT)) {
    req.push({ addSheet: { properties: { sheetId: REPORT, title: 'Readings', index: 0 } } });
    req.push({
      addProtectedRange: {
        protectedRange: {
          range: { sheetId: REPORT },
          warningOnly: true,
          description: 'The app redraws this page, so changes made here are lost. Edit readings in the app.',
        },
      },
    });
  }
  if (!existing.includes(DATA)) {
    req.push({ addSheet: { properties: { sheetId: DATA, title: DATA_TITLE, index: 1, hidden: true } } });
    // A new spreadsheet comes with one blank tab.
    if (!existing.includes(REPORT)) existing.forEach((sheetId) => req.push({ deleteSheet: { sheetId } }));
  }

  const sizeOf = (sheetId, gridProperties) => ({
    updateSheetProperties: {
      properties: { sheetId, gridProperties },
      fields: Object.keys(gridProperties).map((k) => `gridProperties.${k}`).join(','),
    },
  });
  const clear = (sheetId) => ({
    updateCells: { range: { sheetId }, fields: 'userEnteredValue,userEnteredFormat' },
  });
  const write = (sheetId, r) => ({
    updateCells: {
      start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: r, fields: 'userEnteredValue,userEnteredFormat',
    },
  });

  req.push(
    { unmergeCells: { range: { sheetId: REPORT } } },
    clear(REPORT),
    sizeOf(REPORT, { rowCount: rows.length, columnCount: COLS, frozenRowCount: HEAD_ROWS, hideGridlines: true }),
    write(REPORT, rows.map((values) => ({ values }))),
    ...[[0, 0, 7], [1, 0, 4], [1, 4, 7], ...[2, 3].flatMap((r) => [[r, 0, 2], [r, 2, 4], [r, 4, 6]])]
      .map(([r, c0, c1]) => ({ mergeCells: { range: grid(r, r + 1, c0, c1), mergeType: 'MERGE_ALL' } })),
    ...WIDTHS.map((w, c) => resize(REPORT, 'COLUMNS', c, c + 1, w)),
    ...[36, 24, 20, 28, 12, 36].map((h, r) => resize(REPORT, 'ROWS', r, r + 1, h)),
    { autoResizeDimensions: { dimensions: { sheetId: REPORT, dimension: 'ROWS', startIndex: HEAD_ROWS, endIndex: rows.length } } },
    clear(DATA),
    sizeOf(DATA, { rowCount: data.length, columnCount: 2 }),
    write(DATA, data),
  );
  return req;
}

// What the printed page shows depends on today's date when a period is chosen.
export const drawnKey = (recs, p) => (p.days ? lastDays(listReadings(recs), p.days).at(-1)?.id ?? 'none' : 'all');

// Rows of the hidden tab back into records. Damaged rows are skipped.
export function parseData(values = []) {
  const recs = {};
  let layout = {};
  for (const [, json] of values) {
    try {
      const r = JSON.parse(json);
      if (r.id === '_layout') layout = r;
      else if (valid(r)) recs[r.id] = r;
    } catch { /* not one of ours */ }
  }
  return { recs, layout };
}

const valid = (r) =>
  typeof r.id === 'string' && Number.isFinite(r.updatedAt) &&
  (r.id === 'profile' || r.deleted ||
    (/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(r.at) && Number.isFinite(r.sys) && Number.isFinite(r.dia)));

export const sameRecords = (a, b) => {
  const ids = Object.keys(a);
  return ids.length === Object.keys(b).length && ids.every((id) => b[id]?.updatedAt === a[id].updatedAt);
};
