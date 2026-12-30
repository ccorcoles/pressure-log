// Google sign-in (full-page redirect, so it also works in installed apps on
// iPhone, where pop-ups do not) and the few Drive and Sheets calls we need.
import { GOOGLE_CLIENT_ID } from '../config.js';
import * as store from './store.js';
import { buildRequests, DATA, DATA_TITLE, drawnKey, LAYOUT_VERSION, parseData, sameRecords } from './sheet.js';

// Access to files this app creates, and to nothing else in the person's Drive.
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const TOKEN = 'pressure-log-token';
const STATE = 'pressure-log-oauth-state';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';

export const configured = () => Boolean(GOOGLE_CLIENT_ID);
export const redirectUri = () => new URL('./', location.href.split(/[?#]/)[0]).href;

export function token() {
  try {
    const t = JSON.parse(localStorage.getItem(TOKEN));
    if (t && t.expires > Date.now()) return t.value;
  } catch { /* treated as signed out */ }
  return null;
}
export const dropToken = () => localStorage.removeItem(TOKEN);

export function redirectToGoogle({ silent = false, email } = {}) {
  const state = crypto.randomUUID();
  localStorage.setItem(STATE, JSON.stringify({ state, silent }));
  const q = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID, redirect_uri: redirectUri(), response_type: 'token', scope: SCOPE, state,
    prompt: silent ? 'none' : 'select_account',
  });
  if (email) q.set('login_hint', email);
  location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
}

// Reads Google's answer from the address bar. Returns null on a normal page load.
export function finishRedirect() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (!p.has('state')) return null;
  history.replaceState(null, '', location.pathname);
  let sent = null;
  try { sent = JSON.parse(localStorage.getItem(STATE)); } catch { /* handled below */ }
  localStorage.removeItem(STATE);
  if (!sent || sent.state !== p.get('state')) return { error: 'state' };
  if (p.has('error')) return { error: p.get('error'), silent: sent.silent };
  if (!p.get('access_token')) return { error: 'no_token', silent: sent.silent };
  if (!(p.get('scope') ?? '').split(' ').includes(SCOPE)) return { error: 'scope', silent: sent.silent };
  localStorage.setItem(TOKEN, JSON.stringify({
    value: p.get('access_token'), expires: Date.now() + (Number(p.get('expires_in')) - 60) * 1000,
  }));
  return { ok: true, silent: sent.silent };
}

export async function reachable() {
  if (!navigator.onLine) return false;
  try {
    await fetch('https://accounts.google.com/generate_204', { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(3000) });
    return true;
  } catch { return false; }
}

async function api(url, { method = 'GET', body } = {}) {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token()}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  if (res.ok) return res.json();
  if (res.status === 401) dropToken();
  const detail = await res.json().catch(() => null);
  throw Object.assign(new Error(detail?.error?.message ?? `Google answered with error ${res.status}`), { status: res.status });
}

export async function whoAmI() {
  const { user } = await api(`${DRIVE}/about?fields=user(permissionId,emailAddress)`);
  return { id: user.permissionId, email: user.emailAddress };
}

async function findOrCreateSheet() {
  const known = store.meta().sheetId;
  if (known) {
    try {
      const f = await api(`${DRIVE}/files/${known}?fields=id,trashed`);
      if (!f.trashed) return known;
    } catch (e) { if (e.status !== 404) throw e; }
  }
  const q = "appProperties has { key='app' and value='pressure-log' } and trashed=false";
  const { files } = await api(`${DRIVE}/files?${new URLSearchParams({ q, orderBy: 'createdTime', fields: 'files(id)', pageSize: 1 })}`);
  const id = files[0]?.id ?? (await api(`${DRIVE}/files?fields=id`, {
    method: 'POST',
    body: {
      name: 'Blood pressure log',
      mimeType: 'application/vnd.google-apps.spreadsheet',
      appProperties: { app: 'pressure-log' },
    },
  })).id;
  store.setMeta({ sheetId: id });
  return id;
}

async function syncOnce() {
  const id = await findOrCreateSheet();
  const { sheets } = await api(`${SHEETS}/${id}?fields=sheets.properties(sheetId,title)`);
  const existing = sheets.map((s) => s.properties.sheetId);
  let remote = { recs: {}, layout: {} };
  const data = sheets.find((s) => s.properties.sheetId === DATA);
  if (data) {
    const range = encodeURIComponent(`'${(data.properties.title ?? DATA_TITLE).replaceAll("'", "''")}'!A:B`);
    remote = parseData((await api(`${SHEETS}/${id}/values/${range}`)).values);
  }

  // Merge with the records as they are now, not as they were when the request left.
  const merged = store.merge(store.records(), remote.recs);
  if (!sameRecords(merged, store.records()) || !sameRecords(store.records(), remote.recs)) store.setRecords(merged);
  const profile = store.profile();
  const current = data && existing.includes(1) && sameRecords(merged, remote.recs) &&
    remote.layout.v === LAYOUT_VERSION && remote.layout.drawn === drawnKey(merged, profile);
  if (!current) {
    await api(`${SHEETS}/${id}:batchUpdate`, { method: 'POST', body: { requests: buildRequests(merged, profile, existing) } });
  }
  // A reading saved while we were writing still has to go.
  const done = sameRecords(merged, store.records());
  store.setMeta({ pending: !done, lastSync: Date.now() });
  return done;
}

let running = null;
export function sync() {
  running ??= (async () => {
    // Bounded, so a steady stream of edits cannot loop for ever.
    for (let i = 0; i < 5 && !(await syncOnce()); i++);
  })().finally(() => { running = null; });
  return running;
}

// Resolves once no sync is running, whether or not it worked.
export const settled = async () => { try { await running; } catch { /* reported by syncNow */ } };

const link = (path, extra) => {
  const { sheetId, account } = store.meta();
  return `https://docs.google.com/spreadsheets/d/${sheetId}/${path}?${new URLSearchParams({ ...extra, authuser: account?.email ?? '' })}`;
};
export const sheetUrl = () => link('edit', {});
export const pdfUrl = () => link('export', {
  format: 'pdf', gid: 1, size: 'A4', portrait: true, fitw: true, gridlines: false, fzr: true,
  sheetnames: false, printtitle: false, pagenum: 'CENTER',
  top_margin: 0.6, bottom_margin: 0.6, left_margin: 0.7, right_margin: 0.7,
});
