import * as store from './store.js';
import * as google from './google.js';
import { average, isHigh, isMorning, lastDays, localDate, localStamp } from './stats.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
};
const LANG = navigator.language.startsWith('en') ? navigator.language : 'en-GB';
const PAGE = 60;

let editing = null; // id of the reading open in the form
let timeTouched = false;
let shown = PAGE;
let syncing = false;
let syncError = '';
let notice = '';

/* ---------- Entry form ---------- */

const numbers = ['sys', 'dia', 'pulse'].map($);
const setArm = (v) => document.getElementsByName('arm').forEach((r) => { r.checked = r.value === v; });

function resetForm() {
  editing = null;
  timeTouched = false;
  $('reading').reset();
  $('at').value = localStamp();
  setArm(store.listReadings(store.records())[0]?.arm);
  showProblem();
  $('entry-title').textContent = 'New reading';
  $('save').textContent = 'Save reading';
  $('cancel').hidden = $('delete').hidden = true;
}

function openReading(r) {
  editing = r.id;
  showProblem();
  $('sys').value = r.sys;
  $('dia').value = r.dia;
  $('pulse').value = r.pulse ?? '';
  $('at').value = r.at;
  $('note').value = r.note ?? '';
  setArm(r.arm);
  $('entry-title').textContent = 'Edit reading';
  $('save').textContent = 'Save changes';
  $('cancel').hidden = $('delete').hidden = false;
  $('entry-title').scrollIntoView({ block: 'start' });
  $('sys').focus({ preventScroll: true });
}

function showProblem(text, field) {
  $('problem').hidden = !text;
  $('problem').textContent = text ?? '';
  for (const i of numbers) i.setAttribute('aria-invalid', i === field);
  field?.focus();
}

const parse = (input) => (/^\d+$/.test(input.value.trim()) ? Number(input.value) : NaN);

// Move on once a number cannot get any longer: 1xx, 2xx and 3xx have three digits.
numbers.forEach((input, i) => input.addEventListener('input', () => {
  input.value = input.value.replace(/\D/g, '');
  const done = input.value.length === 3 || (input.value.length === 2 && input.value[0] > '3');
  if (done && !editing && numbers[i + 1] && !numbers[i + 1].value) numbers[i + 1].focus();
}));

$('at').addEventListener('input', () => { timeTouched = true; });
$('cancel').addEventListener('click', resetForm);
$('urgent-close').addEventListener('click', () => { $('urgent').hidden = true; });

$('reading').addEventListener('submit', (e) => {
  e.preventDefault();
  const [sys, dia, pulse] = numbers.map(parse);
  const between = (n, lo, hi) => n >= lo && n <= hi;
  if (!between(sys, 50, 300)) return showProblem('Enter a systolic value between 50 and 300.', $('sys'));
  if (!between(dia, 30, 200)) return showProblem('Enter a diastolic value between 30 and 200.', $('dia'));
  if (dia >= sys) return showProblem('Systolic must be higher than diastolic. Check that they are not swapped.', $('sys'));
  if ($('pulse').value && !between(pulse, 30, 250)) return showProblem('Enter a pulse between 30 and 250, or leave it empty.', $('pulse'));
  if (!editing && !timeTouched) $('at').value = localStamp();
  const at = $('at').value.slice(0, 16);
  if (!at) return showProblem('Enter the date and time of the reading.', $('at'));
  if (at > localStamp()) return showProblem('The date and time are in the future.', $('at'));

  const reading = { id: editing ?? crypto.randomUUID(), at, sys, dia };
  if (pulse) reading.pulse = pulse;
  const arm = document.querySelector('[name=arm]:checked')?.value;
  if (arm) reading.arm = arm;
  if ($('note').value.trim()) reading.note = $('note').value.trim();
  const isNew = !editing;
  if (!save(() => store.put(reading))) return;
  $('urgent').hidden = !(isNew && (sys >= 180 || dia >= 120));
  document.activeElement?.blur();
  resetForm();
  say(isNew ? 'Reading saved' : 'Changes saved');
  syncNow({ mayRedirect: $('urgent').hidden });
});

$('delete').addEventListener('click', async () => {
  const id = editing;
  if (await ask('Delete this reading?', [['Delete reading', 'delete', 'danger'], ['Cancel', '']]) !== 'delete') return;
  if (!save(() => store.remove(id))) return;
  resetForm();
  say('Reading deleted');
  syncNow({ mayRedirect: true });
});

function save(write) {
  try { write(); return true; } catch {
    showProblem('This browser could not store the change. Free up space or allow site data, then save again.');
    return false;
  }
}

/* ---------- Dialog and status line ---------- */

function ask(text, choices) {
  const dialog = $('ask');
  $('ask-text').textContent = text;
  $('ask-actions').replaceChildren(...choices.map(([label, value, className = '']) =>
    el('button', { textContent: label, value, className })));
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((done) => { dialog.addEventListener('close', () => done(dialog.returnValue), { once: true }); });
}

let noticeTimer;
function say(text) {
  notice = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice = ''; renderStatus(); }, 4000);
  renderStatus();
}

function renderStatus() {
  const { account, pending } = store.meta();
  let text = 'Saved on this device';
  if (account) {
    if (syncing) text = 'Updating your Google Sheet…';
    else if (syncError) text = 'Google Sheet not updated';
    else if (pending) text = navigator.onLine ? 'Saved here, not yet in your Google Sheet' : 'Saved here. Your Google Sheet updates when you are online.';
    else text = 'Google Sheet up to date';
  }
  $('status').textContent = notice ? `${notice}. ${account ? text : ''}`.trim() : text;
}

/* ---------- Log ---------- */

const percent = (mmHg) => Math.min(100, Math.max(0, ((mmHg - 40) / 160) * 100));

function scale(r, p) {
  const bar = el('i');
  bar.style.left = `${percent(r.dia)}%`;
  bar.style.width = `${percent(r.sys) - percent(r.dia)}%`;
  const ticks = [p.targetDia, p.targetSys].map((v) => {
    const t = el('u');
    t.style.left = `${percent(v)}%`;
    return t;
  });
  const node = el('span', { className: 'scale' }, ...ticks, bar);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function dayName(iso) {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (iso === localDate()) return 'Today';
  if (iso === localDate(yesterday)) return 'Yesterday';
  return new Date(`${iso}T12:00`).toLocaleDateString(LANG, {
    weekday: 'long', day: 'numeric', month: 'long',
    ...(iso.slice(0, 4) !== localDate().slice(0, 4) && { year: 'numeric' }),
  });
}

function row(r, p) {
  const high = isHigh(r, p);
  const detail = [r.arm && `${r.arm === 'left' ? 'Left' : 'Right'} arm`, r.note].filter(Boolean).join('. ');
  const button = el('button', { type: 'button', className: high ? 'row high' : 'row', title: 'Edit reading' },
    el('time', { dateTime: r.at, textContent: r.at.slice(11) }),
    el('b', { textContent: `${r.sys}/${r.dia}` }),
    scale(r, p),
    el('span', { className: 'aside', textContent: r.pulse ? `${r.pulse} bpm` : '' }),
    (high || detail) && el('span', { className: 'note aside' },
      high && el('span', { className: 'flag', textContent: `At or above ${p.targetSys}/${p.targetDia}. ` }), detail));
  button.addEventListener('click', () => openReading(r));
  return el('li', {}, button);
}

function renderLog() {
  const p = store.profile();
  const all = store.listReadings(store.records());
  const week = lastDays(all, 7);
  const averages = [
    ['7-day average', week],
    ['Before 12:00', week.filter(isMorning)],
    ['From 12:00', week.filter((r) => !isMorning(r))],
  ].filter(([, list]) => list.length);
  $('summary').replaceChildren(...(all.length ? [
    ...(averages.length ? [el('dl', { className: 'averages' }, ...averages.map(([label, list]) => {
      const a = average(list);
      return el('div', {}, el('dt', { textContent: label }), el('dd', { textContent: `${a.sys}/${a.dia}` }));
    }))] : []),
    el('p', { className: 'key', textContent: `Bars run from diastolic to systolic. The two marks are your limits, ${p.targetDia} and ${p.targetSys}.` }),
  ] : [
    el('p', { className: 'empty', textContent: 'No readings yet. Copy the numbers from your monitor and save your first one.' }),
  ]));

  const nodes = [];
  let day = '';
  for (const r of all.slice(0, shown)) {
    if (r.at.slice(0, 10) !== day) {
      day = r.at.slice(0, 10);
      nodes.push(el('h3', { className: 'day', textContent: dayName(day) }), el('ul', { className: 'rows' }));
    }
    nodes.at(-1).append(row(r, p));
  }
  $('list').replaceChildren(...nodes);
  $('more').hidden = all.length <= shown;
}
$('more').addEventListener('click', () => { shown += PAGE; renderLog(); });

/* ---------- For your doctor ---------- */

const profileForm = $('profile');

function renderProfile() {
  const p = store.profile();
  for (const input of profileForm.elements) {
    if (input.name && input !== document.activeElement) input.value = p[input.name];
  }
}

profileForm.addEventListener('submit', (e) => e.preventDefault());
profileForm.addEventListener('change', (e) => {
  const p = store.profile();
  const { name, value } = e.target;
  if (name === 'targetSys' || name === 'targetDia') {
    const n = Number(value);
    const next = { ...p, [name]: n };
    if (n >= 40 && n <= 250 && next.targetSys > next.targetDia) p[name] = n;
    else { e.target.value = p[name]; say('Limits must be 40 to 250, with systolic higher than diastolic'); return; }
  } else p[name] = name === 'days' ? Number(value) : value.trim();
  if (save(() => store.put(p))) { say('Details saved'); syncNow(); }
});

const button = (textContent, onclick, className = '') => el('button', { type: 'button', textContent, onclick, className });
const anchor = (textContent, href, className) => el('a', { textContent, href, className, target: '_blank', rel: 'noopener' });

function renderGoogle() {
  const { account, sheetId, pending } = store.meta();
  const text = (t) => el('p', { textContent: t });
  let nodes;
  if (!google.configured()) {
    nodes = [text('Sign-in with Google is not set up on this copy of the app. Add a client ID to config.js, as described in README.md.')];
  } else if (!account) {
    nodes = [
      text('Sign in to keep your readings in a Google Sheet that is laid out for printing. The app can only open files it creates.'),
      syncError && el('p', { className: 'problem', textContent: syncError }),
      button('Sign in with Google', () => signIn(), 'primary'),
    ];
  } else {
    const stale = !syncing && (syncError || pending || !google.token());
    nodes = [
      text(`Signed in as ${account.email}.`),
      syncError && el('p', { className: 'problem', textContent: syncError }),
      sheetId && el('div', { className: 'actions' },
        anchor('Print or save PDF', google.pdfUrl(), 'button primary'),
        anchor('Open Google Sheet', google.sheetUrl(), 'button')),
      el('div', { className: 'actions' },
        stale && button('Update sheet now', () => syncNow({ mayRedirect: true, asked: true })),
        button('Sign out', signOut)),
    ];
  }
  $('google').replaceChildren(...nodes.filter(Boolean));
}

async function signIn(options) {
  if (await google.reachable()) return google.redirectToGoogle(options);
  syncError = 'Google cannot be reached. Check your connection and try again. Your readings are saved on this device.';
  render();
}

async function signOut() {
  const { pending } = store.meta();
  const answer = await ask(
    `Keep a copy of your readings on this device? ${pending ? 'Some changes have not reached your Google Sheet yet, and removing the copy loses them.' : 'They stay in your Google Sheet either way.'}`,
    [['Sign out and keep', 'keep', 'primary'], ['Sign out and remove', 'remove', 'danger'], ['Cancel', '']],
  );
  if (!answer) return;
  await google.settled(); // a sync still running would bring removed readings back
  google.dropToken();
  syncError = '';
  if (answer === 'remove') { store.reset(); resetForm(); }
  else store.setMeta({ account: null, lastAccount: store.meta().account });
  render();
}

// Changes are already stored on this device when this runs.
// mayRedirect: Google's one-hour permission may be renewed by a brief trip to its site.
async function syncNow({ mayRedirect = false, asked = false } = {}) {
  const { account, needsSignIn } = store.meta();
  if (!account || !google.configured()) return;
  if (!google.token()) {
    if (mayRedirect && (asked || !needsSignIn)) {
      if (asked) await signIn({ silent: !needsSignIn, email: account.email });
      else if (await google.reachable()) google.redirectToGoogle({ silent: true, email: account.email });
    }
    render();
    return;
  }
  if (!navigator.onLine) return render();
  syncing = true;
  syncError = '';
  render();
  try {
    await google.sync();
  } catch (e) {
    if (e.status === 401) syncError = 'Your Google sign-in has expired. Choose “Update sheet now” to renew it.';
    else if (e.status) syncError = `Google could not update the sheet: ${e.message}`;
    else syncError = 'Google cannot be reached. The sheet updates the next time you are online.';
  }
  syncing = false;
  render();
}

async function finishSignIn(result) {
  if (result.error) {
    if (result.silent) store.setMeta({ needsSignIn: true });
    syncError = result.silent ? 'Google needs you to sign in again. Choose “Update sheet now”.'
      : result.error === 'access_denied' ? 'Sign-in was cancelled. Your readings are still on this device.'
      : result.error === 'scope' ? 'Permission to create the sheet was not given. Sign in again and allow it.'
      : 'Sign-in did not finish. Try again.';
    return render();
  }
  let account;
  try { account = await google.whoAmI(); } catch (e) {
    google.dropToken();
    syncError = `Sign-in did not finish: ${e.message}`;
    return render();
  }
  // Never mix one person's readings into another person's sheet without asking.
  const previous = store.meta().account ?? store.meta().lastAccount;
  if (previous && previous.id !== account.id) {
    if (Object.keys(store.records()).length) {
      const answer = await ask(
        `This device holds readings from ${previous.email}. Add them to the Google Sheet of ${account.email}?`,
        [['Add readings', 'add', 'primary'], ['Do not sign in', '']],
      );
      if (answer !== 'add') { google.dropToken(); return render(); }
    }
    store.setMeta({ sheetId: null });
  }
  store.setMeta({ account, lastAccount: null, needsSignIn: false, pending: true });
  await syncNow();
}

/* ---------- Start ---------- */

function render() {
  renderStatus();
  renderLog();
  renderProfile();
  renderGoogle();
}

store.onChange(render);
resetForm();
render();

const result = google.finishRedirect();
if (result) finishSignIn(result);
else syncNow();

addEventListener('online', () => syncNow());
addEventListener('offline', renderStatus);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (!editing && !timeTouched) $('at').value = localStamp();
  render(); // "Today" may have become "Yesterday"
  syncNow();
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
navigator.storage?.persist?.(); // ask the browser not to clear the log when space is short
