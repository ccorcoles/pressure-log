// Readings and profile, kept in localStorage. This is always written first;
// the Google Sheet is a synced copy.
const KEY = 'pressure-log';

const DEFAULT_PROFILE = {
  id: 'profile', updatedAt: 0, name: '', born: '', targetSys: 135, targetDia: 85, days: 0,
};

const empty = () => ({ records: {}, meta: {} });

function load() {
  try {
    const data = JSON.parse(localStorage.getItem(KEY));
    if (data && data.records && data.meta) return data;
  } catch { /* unreadable data falls through to an empty log */ }
  return empty();
}

let state = load();
let listener = () => {};

export const onChange = (fn) => { listener = fn; };

// Another tab wrote to the log: pick up its version.
addEventListener('storage', (e) => {
  if (e.key === KEY || e.key === null) { state = load(); listener(); }
});

function commit(next) {
  // Write before updating memory, so a full or blocked storage is reported, not hidden.
  localStorage.setItem(KEY, JSON.stringify(next));
  state = next;
  listener();
}

export const records = () => state.records;
export const meta = () => state.meta;
export const profile = () => ({ ...DEFAULT_PROFILE, ...state.records.profile });

export const byNewest = (a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.updatedAt - a.updatedAt);

export const listReadings = (recs) =>
  Object.values(recs).filter((r) => r.id !== 'profile' && !r.deleted).sort(byNewest);

export function put(record) {
  const before = state.records[record.id];
  const updatedAt = Math.max(Date.now(), (before?.updatedAt ?? 0) + 1);
  commit({
    records: { ...state.records, [record.id]: { ...record, updatedAt } },
    meta: { ...state.meta, pending: true },
  });
}

// Deletions leave a marker so that they reach the other devices too.
export const remove = (id) => put({ id, deleted: true });

export const setMeta = (patch) => commit({ ...state, meta: { ...state.meta, ...patch } });
export const setRecords = (recs) => commit({ ...state, records: recs });
export const reset = () => commit(empty());

// The most recently edited version of each record wins.
export function merge(local, remote) {
  const out = { ...local };
  for (const [id, r] of Object.entries(remote)) {
    if (!out[id] || r.updatedAt >= out[id].updatedAt) out[id] = r;
  }
  return out;
}
