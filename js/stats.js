const pad = (n) => String(n).padStart(2, '0');

export const localDate = (d = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const localStamp = (d = new Date()) =>
  `${localDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

// Readings from the last n calendar days, today included. 0 means all of them.
export function lastDays(readings, n) {
  if (!n) return readings;
  const d = new Date();
  d.setDate(d.getDate() - (n - 1));
  const from = localDate(d);
  return readings.filter((r) => r.at.slice(0, 10) >= from);
}

export const isHigh = (r, p) => r.sys >= p.targetSys || r.dia >= p.targetDia;
export const isMorning = (r) => r.at.slice(11, 13) < '12';

export function average(readings) {
  if (!readings.length) return null;
  const mean = (k) => Math.round(readings.reduce((s, r) => s + r[k], 0) / readings.length);
  return { sys: mean('sys'), dia: mean('dia') };
}
