/* PUT /api/data's stamping (sync-stamps.js): the records of removals and edits never shrink, a
   writer that does not stamp (an older app, an API planner) gets what it changed stamped, and an
   entry held against a removal on record is kept as added back. Unit cases first, then the real
   server.js in a child. (QA 2026-10-06: an offline v1.3.9 phone wiped the RC's removal records; a
   planner's new week was undone by a phone that reconnected with an older change.) */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers.mjs';
import { stampPut } from '../sync-stamps.js';
import { mergeScoped, scopedState } from '../tokens.js';

const clone = v => JSON.parse(JSON.stringify(v));
const NOW = 1_800_000_000_000;
const stored = () => ({
  _ts: NOW - 5000, _rev: 3, restSec: 90, queue: { ids: ['a'] }, week: { 1: 'r1' },
  workouts: [{ id: 'w1', d: '2026-10-01', start: 1, end: 2 }, { id: 'w2', d: '2026-10-02', start: 3, end: 4 }],
  routines: [{ id: 'r1', name: 'Push', ex: [], _ts: NOW - 9000 }, { id: 'r2', name: 'Pull', ex: [], _ts: NOW - 9000 }],
  favEx: ['bench'],
  deleted: { workouts: { w9: NOW - 4000 } }, edited: { restSec: NOW - 4000 },
});

test('an older app\'s push over the current revision keeps the records and gets its changes stamped', () => {
  const cur = stored();
  const next = clone(cur);
  delete next.deleted; delete next.edited; delete next._rev   // v1.3.9 never knew them
  next.workouts = next.workouts.filter(w => w.id !== 'w2')    // its delete
  next.restSec = 120                                           // its setting
  next.routines[0].name = 'Push A'                             // its routine edit, no stamp of its own
  stampPut(cur, next, { overRead: true, stamped: false, now: NOW });
  assert.equal(next.deleted.workouts.w9, NOW - 4000);         // kept
  assert.ok(next.deleted.workouts.w2 >= NOW);                  // stamped
  assert.ok(next.edited.restSec >= NOW);
  assert.ok(next.routines[0]._ts >= NOW);
  assert.ok(next.routines[0]._f.name >= NOW);
  assert.equal(next.routines[1]._ts, NOW - 9000);              // untouched
});

test('a planner\'s queue and removed routine are stamped; a field it does not send is left alone', () => {
  const cur = stored();
  cur.hints = { swipeSets: true };
  const next = clone(cur);
  delete next.hints;
  next.queue = { ids: ['b'] };
  next.routines = next.routines.filter(r => r.id !== 'r2');
  stampPut(cur, next, { overRead: true, now: NOW });
  assert.ok(next.edited.queue >= NOW);
  assert.ok(next.deleted.routines.r2 >= NOW);
  assert.equal(next.edited.hints, undefined);
});

test('the app stamps its own changes: only the records are joined', () => {
  const cur = stored();
  const next = clone(cur);
  next.edited = { restSec: NOW - 100 };
  next.restSec = 60;
  next.workouts = next.workouts.filter(w => w.id !== 'w2');   // a delete it stamps itself
  next.deleted = { workouts: { w2: NOW - 100 } };
  stampPut(cur, next, { overRead: true, stamped: true, now: NOW });
  assert.deepEqual(next.deleted.workouts, { w9: NOW - 4000, w2: NOW - 100 });
  assert.equal(next.edited.restSec, NOW - 100);
});

test('an entry held against a removal on record is kept, marked as added back', () => {
  const cur = stored();
  cur.deleted.favEx = { squat: NOW - 4000 };
  cur.deleted.workouts.w1 = NOW - 4000;   // a document an older app's merge left inconsistent
  const next = clone(cur);
  next.favEx = ['bench', 'squat'];        // starred again on an older app
  stampPut(cur, next, { overRead: true, now: NOW });
  assert.ok(next.deleted.favEx.squat < 0);
  assert.ok(next.deleted.workouts.w1 < 0);
  assert.deepEqual(next.workouts.map(w => w.id), ['w1', 'w2']);
});

test('a reset keeps its own records; a replace without baseRev keeps the stored ones', () => {
  const cur = stored();
  const reset = { _ts: NOW, resetAt: NOW, workouts: [], routines: [] };
  stampPut(cur, reset, { overRead: false, stamped: true, now: NOW });
  assert.equal(reset.deleted, undefined);
  const replace = { _ts: NOW, workouts: [{ id: 'w9', d: '2026-09-01', start: 1, end: 2 }], routines: [] };
  stampPut(cur, replace, { overRead: false, now: NOW });
  assert.ok(replace.deleted.workouts.w9 < 0);   // the restored workout is kept and stays
  assert.equal(replace.edited.restSec, NOW - 4000);
});

// ---- the real server -------------------------------------------------------------------------
const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = crypto.randomBytes(32).toString('hex');
function mintSession(uid) {
  const payload = `${uid}:${Date.now() + 86400000}:0`;
  return payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
}
test('PUT /api/data: an older app\'s push does not wipe the records, and its delete is stamped', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-stamps-'));
  fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({ users: [{ id: 'u1', name: 'One', created: new Date().toISOString() }], creds: [], subs: [], invites: [] }));
  const child = spawn(process.execPath, ['server.js'], { cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost' } });
  let log = '';
  child.stdout.on('data', d => log += d); child.stderr.on('data', d => log += d);
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${await boundPort(child, () => log)}`;
  const headers = { Cookie: `gymsid=${mintSession('u1')}`, 'Content-Type': 'application/json' };
  const put = async body => { const r = await fetch(`${base}/api/data`, { method: 'PUT', headers, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const get = async () => (await fetch(`${base}/api/data`, { headers })).json();

  // the RC app pushes a delete it stamped itself
  const entry = { id: '0025', adpFirstSid: 'first', planned: { policy: 'adp' },
    sets: [{ sid: 'first', done: false }, { sid: 'later', w: 55, r: 14, done: true }] };
  const workout = { id: 'w2', d: '2026-10-02', start: 3, end: 4, entries: [entry] };
  let r = await put({ state: { _ts: 1, workouts: [workout], routines: [], deleted: { workouts: { w1: 1000 } } }, stamped: true });
  assert.equal(r.status, 200);
  assert.deepEqual((await get()).state.workouts[0].entries, [entry]);
  // an older app, which read rev 1, pushes its copy without the records and with w2 deleted
  r = await put({ state: { _ts: 2, workouts: [], routines: [] }, baseRev: 1 });
  assert.equal(r.status, 200);
  const doc = (await get()).state;
  assert.equal(doc.deleted.workouts.w1, 1000);
  assert.ok(doc.deleted.workouts.w2 > 1000);
});

// RC review 2026-10-07: a v1.3.9 phone saving a routine rebuilt each exercise from the fields it
// knows, and the pyramid made on an updated phone was deleted on every device.
test('an older app saving a routine keeps the pyramid it does not know', () => {
  const cur = stored();
  cur.routines[0].ex = [
    { id: '0025', sets: 4, mode: 'reps', reps: 12, weight: 40, pyramid: [12, 10, 8, 'max'], pyramidRest: [60, 90, 120, 0], rirMin: 0, rirMax: 2 },
    { id: '0032', sets: 3, mode: 'reps', reps: 8, weight: 100, sg: 'g1' },
  ];
  const next = clone(cur);
  delete next.edited; delete next.deleted;
  next.routines[0].ex = [
    { id: '0025', sets: 4, mode: 'reps', reps: 12, weight: 45 },   // its sheet: the weight changed, the pyramid gone
    { id: '0032', sets: 3, mode: 'reps', reps: 8, weight: 100 },  // it took the superset apart: that stays
  ];
  stampPut(cur, next, { overRead: true, stamped: false, now: NOW });
  assert.deepEqual(next.routines[0].ex[0], { id: '0025', sets: 4, mode: 'reps', reps: 12, weight: 45, pyramid: [12, 10, 8, 'max'], pyramidRest: [60, 90, 120, 0], rirMin: 0, rirMax: 2 });
  assert.equal('sg' in next.routines[0].ex[1], false);
  assert.ok(next.routines[0]._f.ex >= NOW);   // its weight change is still an edit of its own
});

test('an older app keeps the fields it does not know everywhere: settings, entries, sets', () => {
  const cur = stored();
  cur.accentCustom = '#ff00aa'; cur.showRir = true;
  cur.customEx = [{ id: 'c1', n: 'Curl', media: { hash: 'h' }, future: 1 }];
  cur.workouts[0].entries = [{ id: 'bench', sets: [{ w: 100, r: 5, done: true, max: true }, { w: 90, r: 8, done: true }] }];
  cur.workouts[0].newer = 'x';
  const next = clone(cur);
  delete next.accentCustom; delete next.showRir;
  delete next.customEx[0].media; delete next.customEx[0].future;
  next.workouts[0].entries[0].sets = [{ w: 100, r: 6, done: true }, { w: 90, r: 8 }];
  delete next.workouts[0].newer;
  stampPut(cur, next, { overRead: true, stamped: false, now: NOW });
  assert.equal(next.accentCustom, '#ff00aa');
  assert.equal('showRir' in next, false);                     // v1.3.9 removes that one itself
  assert.deepEqual(next.customEx[0], { id: 'c1', n: 'Curl', future: 1, _ts: next.customEx[0]._ts, _f: next.customEx[0]._f });
  assert.deepEqual(next.workouts[0].entries[0].sets, [{ w: 100, r: 6, done: true, max: true }, { w: 90, r: 8 }]);
  assert.equal(next.workouts[0].newer, 'x');
});

test('a set taken out of the middle is not guessed at, and the app\'s own pushes are left as sent', () => {
  const cur = stored();
  cur.workouts[0].entries = [{ id: 'bench', sets: [{ w: 1, max: true }, { w: 2 }, { w: 3, max: true }] }];
  const old = clone(cur);
  old.workouts[0].entries[0].sets = [{ w: 1 }, { w: 3 }];
  stampPut(cur, old, { overRead: true, stamped: false, now: NOW });
  assert.deepEqual(old.workouts[0].entries[0].sets, [{ w: 1 }, { w: 3 }]);
  const app = clone(cur);
  delete app.routines[0].name; delete app.queue;
  stampPut(cur, app, { overRead: true, stamped: true, now: NOW });
  assert.equal('name' in app.routines[0], false);
  assert.equal('queue' in app, false);
});

test('an unstamped ADP reorder matches repeated exercise occurrences by surviving SID', () => {
  const cur = stored();
  const first = { id: '0017', adpFirstSid: 'z', planned: { policy: 'adp', adpGoal: null }, sets: [
    { sid: 'z', w: 0, r: 8, done: true, adpAnchor: true, adpZero: true },
    { sid: 'p', w: 20, r: 8, done: true },
  ] };
  const second = { id: '0017', adpFirstSid: 'other', planned: { policy: 'adp', adpGoal: { min: 0, max: 2 } }, sets: [
    { sid: 'other', w: 30, r: 8, done: true },
  ] };
  cur.workouts[0].entries = [first, second];
  const next = clone(cur);
  next.workouts[0].entries = [
    { id: second.id, sets: clone(second.sets) },
    { id: first.id, sets: [{ ...first.sets[1] }, { sid: 'z', w: 0, r: 8, done: true }] },
  ];
  stampPut(cur, next, { overRead: true, stamped: false, now: NOW });
  assert.deepEqual(next.workouts[0].entries, [second, { ...first, sets: [first.sets[1], first.sets[0]] }]);
});

test('a current workout token removing an earlier exercise keeps the late tick before its neighbour', () => {
  const cur = stored();
  const preceding = { id: '0001', sets: [{ sid: 'preceding', w: 25, r: 8, done: true }] };
  const later = { id: '0043', sets: [{ sid: 'later', w: 50, r: 6, rir: 0, done: true, weightOrigin: 'manual' }] };
  const context = (id, sid, position) => ({ id, position, planned: { policy: 'adp' }, sets: [{ sid, done: false }] });
  const deferred = [context('0025', 'first', 1), context('0017', 'second', 2)];
  cur.workouts[0].entries = [preceding, later];
  cur.workouts[0].adpDeferred = clone(deferred);
  cur.workouts[0]._f = { entries: NOW - 100, adpDeferred: NOW - 100 };
  const scopes = { workouts: 'apply' };
  const { workouts } = clone(scopedState(cur, scopes));
  workouts[0].entries.shift();
  const { next } = mergeScoped(cur, { workouts }, scopes);
  const report = {};
  stampPut(cur, next, { overRead: true, stamped: false, now: NOW, report });
  assert.deepEqual(next.workouts[0].entries, [later]);
  assert.deepEqual(next.workouts[0].adpDeferred, [{ ...deferred[0], position: 0 }, { ...deferred[1], position: 1 }]);
  assert.deepEqual(next.workouts[0]._f, { entries: NOW, adpDeferred: NOW });
  assert.deepEqual(cur.workouts[0].adpDeferred, deferred);
  assert.equal(report.changed, true);
});

test('a removed exercise with a saved position still precedes the next late tick', () => {
  const cur = stored();
  const later = { id: 'C', sets: [{ sid: 'c', done: true }] };
  const gap = { id: 'B', position: 2, planned: { policy: 'adp' }, sets: [{ sid: 'b', done: false }] };
  const removed = { ...gap, id: 'A', position: 1, removed: true, sets: [{ sid: 'a', done: false }] };
  Object.assign(cur.workouts[0], { entries: [later], adpDeferred: [removed, gap] });
  const next = clone(cur);
  next.workouts[0].entries.unshift({ id: 'D', sets: [{ sid: 'd', done: true }] });
  stampPut(cur, next, { overRead: true, now: NOW });
  assert.deepEqual(next.workouts[0].adpDeferred, [{ ...removed, position: 2 }, { ...gap, position: 3 }]);
});

test('current token: removing a visible ADP set protects only its issued SID', () => {
  const row = sid => ({ sid, w: 25, r: 8, rir: 0, done: true });
  const lift = { id: 'lift', planned: { policy: 'adp' }, sets: [row('delete-me'), row('keep-me')] };
  const ordinary = { id: 'press', sets: [row('ordinary')] };
  const cur = { workouts: [{ id: 'w', entries: [lift, ordinary] }] };
  for (const emptyList of [false, true]) {
    const next = clone(cur);
    next.workouts[0].entries = [{ ...clone(lift), sets: [row('keep-me'), row('new')] }];
    if (emptyList) next.workouts[0].adpDeferred = [];
    stampPut(cur, next, { overRead: true, now: NOW });
    assert.deepEqual(next.workouts[0].adpDeferred, [{ id: 'lift', removed: true, rowRemoval: true, sets: [{ sid: 'delete-me' }] }]);
    assert.deepEqual(next.workouts[0].entries, [{ ...lift, sets: [row('keep-me'), row('new')] }]);
  }
  const older = { id: lift.id, removed: true, rowRemoval: true, sets: [{ sid: 'older' }] };
  cur.workouts[0].adpDeferred = [older];
  const backup = { workouts: [{ id: 'w', entries: [] }] };
  stampPut(cur, backup, { now: NOW }); // a replace did not read those SIDs
  assert.deepEqual(backup.workouts[0].adpDeferred, [older]);
});

test('current token: an exact removed SID stays removed when its side shape changes', () => {
  const open = { w: null, r: null, done: false };
  const fact = { w: 20, r: 7, rpe: 9, done: true };
  for (const bilateral of [false, true]) {
    const removed = { id: 'curl', removed: true, sets: [{ sid: 'deleted', ...(bilateral && { sides: { L: open, R: open } }) }] };
    const cur = { workouts: [{ id: 'w', entries: [], adpDeferred: [removed] }] };
    const attempted = { sid: 'deleted', ...fact, ...(!bilateral && { sides: { L: open, R: fact } }) };
    for (const copies of [[attempted], [attempted, clone(attempted)]]) {
      const next = clone(cur);
      next.workouts[0].entries.push({ id: 'curl', sets: [...copies, { sid: 'fresh', ...fact }] });
      stampPut(cur, next, { overRead: true, now: NOW });
      assert.deepEqual(next.workouts[0].entries, [{ id: 'curl', sets: [{ sid: 'fresh', ...fact }] }]);
      assert.deepEqual(next.workouts[0].adpDeferred, [removed]);
    }
  }
});

for (const visible of [false, true]) test(`current token: R completion respects its Undo time (visible: ${visible})`, () => {
  const open = { w: null, r: null, done: false };
  const left = { w: 20, r: 8, done: true, at: NOW };
  const right = { ...open, eat: NOW + 20, adpZeroIntent: true };
  const curl = { id: 'curl', planned: { policy: 'adp' }, sets: [
    { sid: 'pair', w: visible ? 20 : null, r: visible ? 8 : null, done: false, ...(visible && { at: NOW, rpe: 8 }),
      sides: { L: visible ? left : open, R: right } },
  ] };
  const cur = { workouts: [{ id: 'w', entries: visible ? [curl] : [], ...(!visible && { adpDeferred: [{ ...curl, position: 0 }] }) }] };
  for (const age of [10, 30]) {
    const next = clone(cur);
    const tick = { w: 25, r: 7, done: true, rir: 0, at: NOW + age };
    const row = { sid: 'pair', w: 25, r: visible ? 15 : 7, done: visible, rir: 0, at: tick.at, sides: { L: visible ? clone(left) : clone(open), R: tick } };
    next.workouts[0].entries = [{ ...clone(curl), sets: [row] }];
    stampPut(cur, next, { overRead: true, now: NOW + 40 });
    if (age === 10) {
      assert.deepEqual(next.workouts[0].entries, cur.workouts[0].entries);
      assert.deepEqual(next.workouts[0].adpDeferred, cur.workouts[0].adpDeferred);
    } else {
      assert.equal(next.workouts[0].adpDeferred, undefined);
      const accepted = next.workouts[0].entries[0].sets[0];
      assert.deepEqual(accepted.sides.L, visible ? left : open);
      assert.equal(accepted.sides.R.done, true);
      assert.deepEqual([accepted.sides.R.w, accepted.sides.R.r, accepted.sides.R.rir, accepted.sides.R.at], [25, 7, 0, NOW + 30]);
    }
  }
});

test('current token: a later R completion survives an older tick, including with a fresh L correction', () => {
  const left = { w: 20, r: 8, done: true, at: NOW };
  const undone = { w: null, r: null, done: false, eat: NOW + 20 };
  const fresh = { w: 27.5, r: 7, done: true, at: NOW + 30, rir: 0 };
  const stale = { w: 22.5, r: 5, done: true, at: NOW + 10, rir: 3 };
  const curl = { id: 'curl', planned: { policy: 'adp' }, sets: [{ sid: 'pair', done: false, sides: { L: left, R: undone } }] };
  const put = (cur, L, R) => {
    const next = clone(cur);
    next.workouts[0].entries[0].sets = [{ sid: 'pair', sides: { L: clone(L), R: clone(R) }, w: Math.max(L.w, R.w),
      r: L.r + R.r, done: true, at: R.at, rir: R.rir, adpAnchor: true, note: `sent ${R.r}` }];
    return stampPut(cur, next, { overRead: true, now: NOW + 60 });
  };
  const accepted = put({ workouts: [{ id: 'w', entries: [curl] }] }, left, fresh);
  assert.deepEqual(accepted.workouts[0].entries[0].sets[0].sides.R, fresh);
  for (const L of [left, { ...left, r: 11, at: NOW + 50 }]) {
    const kept = put(accepted, L, stale).workouts[0].entries[0].sets[0];
    assert.deepEqual(kept, { sid: 'pair', sides: { L, R: fresh }, w: 27.5, r: L.r + 7, done: true,
      at: Math.max(L.at, fresh.at), rir: 0, adpAnchor: true, note: 'sent 5' });
  }
  const corrected = { ...stale, at: NOW + 26, eat: NOW + 50 };
  assert.deepEqual(put(accepted, left, corrected).workouts[0].entries[0].sets[0].sides.R, corrected);
});

test('current token: a stale R tick alongside a fresh L tick recovers only L', () => {
  const open = { w: null, r: null, done: false };
  const undone = { ...open, eat: NOW + 20 };
  const sibling = { sid: 'sibling', sides: { L: open, R: undone }, done: false };
  const gap = { id: 'curl', position: 0, planned: { policy: 'adp' },
    sets: [{ sid: 'pair', sides: { L: open, R: undone }, done: false }, sibling] };
  const cur = { workouts: [{ id: 'w', entries: [], adpDeferred: [gap] }] };
  const next = clone(cur);
  const left = { w: 15, r: 6, rir: 2, done: true, at: NOW + 30 };
  const right = { w: 25, r: 7, rir: 0, done: true, at: NOW + 10 };
  next.workouts[0].entries = [{ id: 'curl', sets: [
    { sid: 'pair', w: 25, r: 13, rir: 0, done: true, at: right.at, adpAnchor: true, sides: { L: left, R: right } },
    { sid: 'sibling', sides: { L: open, R: right }, done: false },
  ] }];
  stampPut(cur, next, { overRead: true, now: NOW + 40 });
  assert.deepEqual(next.workouts[0].entries, [{ id: 'curl', planned: gap.planned, sets: [
    { sid: 'pair', w: 15, r: 6, rir: 2, done: false, at: left.at, sides: { L: left, R: undone } }, sibling,
  ] }]);
  assert.equal(next.workouts[0].adpDeferred, undefined);
});

test('an over-read stale limb cannot replace the original rest or lend it to a mixed pair', () => {
  const L = { w: 20, r: 8, done: true, at: NOW };
  const R = { w: 20, r: 8, done: true, at: NOW + 30, eat: NOW + 20 };
  const row = { sid: 'pair', done: true, at: R.at, sides: { L, R }, restPlan: { at: R.at, sec: 120 } };
  const cur = { workouts: [{ id: 'w', entries: [{ id: 'curl', planned: { policy: 'adp' }, sets: [row] }] }] };
  const put = mixed => {
    const next = clone(cur);
    const sent = next.workouts[0].entries[0].sets[0];
    sent.sides.R.at = NOW + 10;
    delete sent.sides.R.eat;
    if (mixed) sent.sides.L.at = NOW + 50;
    sent.restPlan = { at: mixed ? NOW + 50 : NOW + 10, sec: 45 };
    stampPut(cur, next, { overRead: true, now: NOW + 60 });
    return next.workouts[0].entries[0].sets[0];
  };
  assert.deepEqual(put(false).restPlan, { at: R.at, sec: 120 });
  const mixed = put(true);
  assert.equal(mixed.sides.R.at, R.at);
  assert.equal(mixed.sides.L.at, NOW + 50);
  assert.equal(mixed.restPlan, undefined);
});

test('current token: an R edit preserves the untouched L evidence and native fields', () => {
  const left = { w: 0, r: 8, done: true, at: NOW + 40, eat: NOW + 20, adpZero: true, nativeFuture: { n: 1 } };
  const right = { w: 0, r: 7, done: true, at: NOW, adpZero: true, rir: 0, eat: NOW };
  const row = { sid: 'pair', w: 0, r: 15, done: true, adpZero: true, sides: { L: left, R: right } };
  const cur = { workouts: [{ id: 'w', entries: [{ id: 'curl', planned: { policy: 'adp' }, sets: [row] }] }] };
  const next = clone(cur);
  const edited = next.workouts[0].entries[0].sets[0];
  const corrected = { w: 0, r: 7, done: true, rpe: 9, eat: NOW + 30 };
  edited.sides = { L: { w: 0, r: 8, done: true }, R: clone(corrected) };
  delete edited.adpZero;
  stampPut(cur, next, { overRead: true, now: NOW + 40 });
  assert.deepEqual(next.workouts[0].entries[0].sets[0].sides, { L: left, R: corrected });
  assert.equal(Object.hasOwn(next.workouts[0].entries[0].sets[0], 'adpZero'), false);
});

for (const stamped of [true, false]) test(`a late tick keeps the phone's recovered entry and consumed gap (stamped: ${stamped})`, () => {
  const cur = stored();
  const other = { sid: 'other', w: 10, r: 7, done: true };
  const before = { id: '0841', planned: { policy: 'adp' },
    sets: [{ sid: 'before', w: 0, r: 9, done: true, adpZero: true, adpAnchor: true }, other] };
  const open = { w: null, r: null, done: false };
  const omitted = { id: '0025', planned: { policy: 'adp' }, sets: [{ sid: 'omitted', done: false, sides: { L: open, R: open } }] };
  const peerGap = { id: '0043', position: 2, planned: { policy: 'adp' }, sets: [{ sid: 'peer', done: false }] };
  Object.assign(cur.workouts[0], { entries: [before], adpDeferred: [{ ...omitted, position: 1 }, peerGap], adpBw: { value: 80, unit: 'kg' } });
  const next = clone(cur);
  const recovered = { ...omitted, note: 'left side only', sets: [{ sid: 'omitted', done: false, sides: {
    L: { w: 50, r: 12, rir: 0, done: true, at: 80, weightOrigin: 'manual' }, R: open,
  } }] };
  const unticked = { ...before, sets: [{ sid: 'before', w: 0, r: 9, done: false, eat: 83, adpZeroIntent: true }, { ...other, adpAnchor: true }] };
  const phoneTime = NOW - 1000;
  Object.assign(next.workouts[0], { entries: clone([unticked, recovered]), _ts: phoneTime, _f: { entries: phoneTime, adpDeferred: phoneTime } });
  delete next.workouts[0].adpDeferred;
  const at = stamped ? phoneTime : NOW;
  const expected = { ...clone(next.workouts[0]), _ts: at, _f: { entries: at, adpDeferred: at } };
  const report = {};
  stampPut(cur, next, { overRead: true, stamped, now: NOW, report });
  assert.deepEqual(next.workouts[0], expected);
  assert.equal(report.changed, undefined);
});

for (const echo of [false, true]) test(`a token keeps the whole logged exercise and blocks removed rows (unit-normalized echo: ${echo})`, () => {
  const cur = stored();
  cur.unit = 'lb';
  cur.exUnit = { lift: { unit: 'lb' } };
  const later = { id: '0043', sets: [{ sid: 'later', w: 50, r: 6, done: true }] };
  const open = { sid: 'pending', w: null, r: null, done: false };
  const gap = { id: 'lift', position: 1, adpUnit: 'kg', adpFirstSid: 'pending', planned: { policy: 'adp', weight: 20.4117, inc: 2.5 },
    sets: [{ sid: 'issued', phase: 'warmup', capturedTag: 'keep', done: false }, open] };
  const trailing = { id: 'curl', position: 2, planned: { policy: 'adp' }, sets: [{ sid: 'curl', done: false }] };
  const removed = { id: '0043', removed: true, sets: [{ sid: 'deleted' }] };
  Object.assign(cur.workouts[0], { entries: [later], adpDeferred: [gap, trailing, removed] });
  const next = clone(cur);
  const w = next.workouts[0];
  const fact = { sid: 'issued', w: 0, r: 12, rir: 0, adpZero: true, at: 80, done: true };
  const extra = { sid: 'new', w: 45, r: 6, at: 85, done: true, weightOrigin: 'manual' };
  w.entries[0].sets.push({ ...extra, sid: 'deleted' });
  const added = { id: 'press', sets: [{ sid: 'press', w: 30, r: 9, done: true }] };
  w.entries.push(added, { ...(echo ? gap : { id: 'lift' }), note: 'native edit', sets: clone([fact, extra]) });
  if (echo) w.adpDeferred[0] = { ...gap, adpUnit: 'lb', planned: { policy: 'adp', weight: 45, inc: 5 } };
  else delete w.adpDeferred;
  const report = {};
  stampPut(cur, next, { overRead: true, stamped: false, now: NOW, report });
  assert.deepEqual(w.entries, [later, added, { id: 'lift', note: 'native edit', adpFirstSid: 'pending', planned: { policy: 'adp', weight: 45, inc: 5 },
    sets: [{ ...fact, phase: 'warmup', capturedTag: 'keep' }, open, extra] }]);
  assert.deepEqual(w.adpDeferred, [{ ...trailing, position: 3 }, removed]);
  assert.equal(w._f.entries, w._f.adpDeferred);
  assert.equal(report.changed, true);
});

test('unstamped PUT leaves conflicting SID evidence for the existing ambiguity guard', () => {
  const cur = stored();
  const entry = (id, sid) => ({ id, sets: [{ sid, done: true }] });
  const before = entry('0025', 'before');
  const context = (sid, position) => ({ ...entry('0025', sid), position, planned: { policy: 'adp', adpGoal: null } });
  const deferred = [context('repeated', 0), context('wrong-exercise', 1), context('mixed', 2)];
  Object.assign(cur.workouts[0], { entries: [before], adpDeferred: deferred });
  const next = clone(cur);
  const w = next.workouts[0];
  w.entries[0].sets.push({ sid: 'mixed', r: 9, w: 0, done: true });
  w.entries.push(entry('0025', 'repeated'), entry('0025', 'repeated'), entry('0043', 'wrong-exercise'));
  const entries = clone(w.entries);
  stampPut(cur, next, { overRead: true, stamped: false, now: NOW });
  assert.deepEqual(w.entries, entries);
  assert.deepEqual(w.adpDeferred, deferred);
});

for (const exactSide of [false, true]) test(`a token needs the limb and keeps the other limb's untick (known side: ${exactSide})`, () => {
  const open = { w: null, r: null, done: false };
  const right = { ...open, eat: 70, adpZeroIntent: true };
  const gap = { id: 'curl', position: 0, planned: { policy: 'adp' }, sets: [
    { sid: 'curl1', done: false, sides: { L: open, R: right } },
  ] };
  const later = { id: 'press', sets: [{ sid: 'press1', done: true }] };
  const cur = { workouts: [{ id: 'w', entries: [later], adpDeferred: [gap] }] };
  const next = clone(cur);
  const left = { w: 0, r: 9, rir: 0, adpZero: true, done: true, at: 80, weightOrigin: 'manual' };
  const row = exactSide ? { sid: 'curl1', done: false, sides: { L: left, R: open } } : { sid: 'curl1', ...left };
  next.workouts[0].entries.unshift({ id: gap.id, sets: [clone(row)] });
  stampPut(cur, next, { overRead: true, now: NOW });
  if (exactSide) {
    assert.deepEqual(next.workouts[0].entries, [{ id: gap.id, planned: gap.planned, sets: [{ ...row, sides: { L: left, R: right } }] }, later]);
    assert.equal(Object.hasOwn(next.workouts[0], 'adpDeferred'), false);
  } else {
    assert.deepEqual(next.workouts[0].entries, [{ id: gap.id, sets: [row] }, later]);
    assert.deepEqual(next.workouts[0].adpDeferred, [{ ...gap, position: 1 }]);
  }
});

test('when the native stale-write safeguard keeps stored entries it also keeps their deferred gap', () => {
  const cur = stored();
  const preceding = { id: '0001', sets: [{ sid: 'before', done: true }] };
  const later = { id: '0025', sets: [{ sid: 'later', done: true }] };
  const deferred = [{ id: '0025', position: 1, planned: { policy: 'adp' }, sets: [{ sid: 'omitted', done: false }] }];
  const at = NOW - 1000;
  Object.assign(cur.workouts[0], { entries: [preceding, later], adpDeferred: deferred, _ts: at, _f: { entries: at, adpDeferred: at } });
  const next = clone(cur);
  const w = next.workouts[0];
  w.entries.shift();
  w.note = 'older app note';
  delete w._f; delete w.adpDeferred;
  stampPut(cur, next, { overRead: true, now: NOW });
  assert.deepEqual(w.entries, [preceding, later]);
  assert.deepEqual(w.adpDeferred, deferred);
  assert.deepEqual(w._f, { entries: at, adpDeferred: at, note: NOW });
  assert.equal(w.note, 'older app note');
});

test('an unstamped echo of previous entries cannot consume a newer deferred gap', () => {
  const previous = stored();
  const later = { id: '0025', planned: { policy: 'adp' }, sets: [{ sid: 'later', done: true, rir: 0 }] };
  const fact = { sid: 'first', done: true, w: 50, r: 12 };
  previous.workouts[0].entries = [{ id: '0017', sets: [fact] }, later];
  const cur = clone(previous);
  const deferred = [{ id: '0017', position: 0, planned: { policy: 'adp' }, sets: [{ sid: 'first', done: false }] }];
  const cleared = { ...later, sets: [{ sid: 'later', done: true, eat: NOW }] };
  Object.assign(cur.workouts[0], { entries: [cleared], adpDeferred: deferred, _ts: NOW, _f: { entries: NOW, adpDeferred: NOW } });
  stampPut(previous, cur, { stamped: true, overRead: true, now: NOW });
  const next = clone(previous);
  next.workouts[0].note = 'independent note';
  stampPut(cur, next, { overRead: true, now: NOW + 1000 });
  assert.deepEqual(next.workouts[0].entries, [cleared]);
  assert.deepEqual(next.workouts[0].adpDeferred, deferred);
  assert.equal(next.workouts[0].note, 'independent note');
});

test('an older app cannot identify a deferred gap by a SID filled in during PUT', () => {
  const cur = stored();
  const deferred = { id: '0025', planned: { policy: 'adp' }, sets: [{ sid: 'omitted', done: false }] };
  cur.workouts[0].entries = [
    { id: '0025', sets: [{ sid: 'before', w: 50, r: 12, done: true }] },
    { id: '0025', sets: [{ sid: 'after', w: 50, r: 6, done: true }] },
  ];
  cur.workouts[0].adpDeferred = [{ ...deferred, position: 1 }];
  const next = clone(cur);
  delete next.workouts[0].adpDeferred;
  next.workouts[0].entries = [{ id: '0025', sets: [{ w: 50, r: 7, done: true }] }];
  stampPut(cur, next, { overRead: true, now: NOW });
  assert.deepEqual(next.workouts[0].adpDeferred, [{ ...deferred, removed: true }]);
  assert.equal(next.workouts[0].entries[0].sets[0].r, 7);
});

test('a reset from an older app is not refilled from the profile it wiped', () => {
  const cur = stored();
  cur.accentCustom = '#ff00aa';
  const next = { _ts: NOW, resetAt: NOW, workouts: [], routines: [] };
  stampPut(cur, next, { overRead: true, stamped: false, now: NOW });
  assert.equal('accentCustom' in next, false);
});

// RC review 2026-10-07: a v1.3.9 phone back from a dead spot got the 409, its merge kept its
// whole older copy (newer `_ts`), and its push set the rest timer, the plan day and the routine's
// sets back to what they were before an updated phone changed them.
test('an older app back from offline does not set back settings, plan days or entry fields changed after its copy', () => {
  const cur = stored();
  cur.restSec = 60; cur.week = { 1: 'r2' }; cur.edited = { restSec: NOW - 1000, 'week.1': NOW - 1000, theme: NOW - 9000 };
  cur.theme = 'dark';
  cur.routines[0] = { id: 'r1', name: 'Push', ex: [{ id: 'bench', sets: 5 }], _ts: NOW - 1000, _f: { ex: NOW - 1000 } };
  const old = clone(cur);
  old.edited = { restSec: NOW - 8000, theme: NOW - 9000 };         // the record it read before going offline
  old.restSec = 90; old.week = { 1: 'r1' };                        // its older copy
  old.theme = 'light';                                              // its own change, of a setting nobody changed since
  old.routines[0] = { id: 'r1', name: 'Push A', ex: [{ id: 'bench', sets: 3 }], _ts: NOW - 500 };   // renamed offline, older sets
  old._ts = NOW - 500;
  stampPut(cur, old, { overRead: true, stamped: false, now: NOW });
  assert.equal(old.restSec, 60);
  assert.deepEqual(old.week, { 1: 'r2' });
  assert.equal(old.theme, 'light');
  assert.ok(old.edited.theme >= NOW);
  assert.equal(old.routines[0].name, 'Push A');
  assert.deepEqual(old.routines[0].ex, [{ id: 'bench', sets: 5 }]);
  assert.ok(old.routines[0]._f.name >= NOW);
  assert.equal(old.routines[0]._f.ex, NOW - 1000);
});

test('an older app that read the latest change still changes it, and one that sends no record goes through', () => {
  const cur = stored();
  cur.edited = { restSec: NOW - 1000 };
  const seen = clone(cur);
  seen.restSec = 45;
  stampPut(cur, seen, { overRead: true, stamped: false, now: NOW });
  assert.equal(seen.restSec, 45);
  assert.ok(seen.edited.restSec >= NOW);
  const blind = clone(cur); delete blind.edited;
  blind.restSec = 30;
  stampPut(cur, blind, { overRead: true, stamped: false, now: NOW });
  assert.equal(blind.restSec, 30);
  // a replace (no baseRev: an older app's backup import) is not held against the record either
  const replace = clone(cur); replace.edited = {}; replace.restSec = 120;
  stampPut(cur, replace, { overRead: false, stamped: false, now: NOW });
  assert.equal(replace.restSec, 120);
});

// RC review 2026-10-07: an older app sends back the write ids it read, and the server took the
// difference to the stored ones for a setting it changed: `edited._wid`, `edited._wids`.
test('an older app\'s push never gets the write ids stamped as settings, and an old such stamp goes', () => {
  const cur = stored();
  cur._wid = 'new'; cur._wids = ['a', 'b'];
  cur.edited = { ...cur.edited, _wid: NOW - 7000 };
  const old = clone(cur);
  old._wid = 'older'; old._wids = ['a'];
  delete old.edited;
  old.edited = { restSec: NOW - 4000 };
  stampPut(cur, old, { overRead: true, stamped: false, now: NOW });
  assert.equal('_wid' in old.edited, false);
  assert.equal('_wids' in old.edited, false);
});

// An older app takes the revision it is told for the copy it sent and reads the profile again only
// once the revision moves (v1.3.9 pullState). When the server put back what it left out, the
// stored document goes one revision further, so that app's next check reads it.
test('PUT /api/data: a document the server corrected for an older app is one revision further than it was told', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-stamps-'));
  fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({ users: [{ id: 'u1', name: 'One', created: new Date().toISOString() }], creds: [], subs: [], invites: [] }));
  const child = spawn(process.execPath, ['server.js'], { cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost' } });
  let log = '';
  child.stdout.on('data', d => log += d); child.stderr.on('data', d => log += d);
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${await boundPort(child, () => log)}`;
  const headers = { Cookie: `gymsid=${mintSession('u1')}`, 'Content-Type': 'application/json' };
  const put = async body => { const r = await fetch(`${base}/api/data`, { method: 'PUT', headers, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const rev = async () => (await (await fetch(`${base}/api/data/rev`, { headers })).json()).rev;
  const pyr = { id: 'r1', name: 'P', ex: [{ id: 'sq', sets: 4, pyramid: [12, 10, 8, 6] }], _ts: 5 };
  let r = await put({ state: { _ts: 1, workouts: [], routines: [pyr] }, stamped: true });
  assert.equal(r.body.rev, 1);
  // an older app saves the routine without the pyramid it does not know
  r = await put({ state: { _ts: 2, workouts: [], routines: [{ id: 'r1', name: 'P', ex: [{ id: 'sq', sets: 4 }], _ts: 6 }] }, baseRev: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.body.rev, 2);
  assert.equal(await rev(), 3);
  // the same old app with nothing to put back: one revision, as always
  r = await put({ state: { _ts: 3, workouts: [], routines: [{ id: 'r1', name: 'P2', ex: [{ id: 'sq', sets: 4, pyramid: [12, 10, 8, 6] }], _ts: 7 }] }, baseRev: 3 });
  assert.equal(r.body.rev, 4);
  assert.equal(await rev(), 4);
});

test('an older app that adds an exercise to a routine with one of them twice keeps the pyramids of the others', () => {
  const cur = stored();
  cur.routines[0].ex = [{ id: 'sq', sets: 4, pyramid: [12, 10, 8, 6] }, { id: 'bench', sets: 3 }, { id: 'sq', sets: 3, pyramid: [5, 5, 3] }];
  const next = clone(cur);
  delete next.edited;
  next.routines[0].ex = [{ id: 'sq', sets: 4 }, { id: 'row', sets: 3 }, { id: 'bench', sets: 3 }, { id: 'sq', sets: 3 }, { id: 'curl', sets: 2 }];
  stampPut(cur, next, { overRead: true, stamped: false, now: NOW });
  assert.deepEqual(next.routines[0].ex.map(e => e.pyramid || null), [[12, 10, 8, 6], null, null, [5, 5, 3], null]);
});

// RC verify 2026-10-07: an older app that changed the same setting, plan day or routine field twice
// in a row had its second change set back to its first. Its own push does not move the revision it
// knows, so it never reads the stamp the server gave its first change, and the copy it sends still
// carries the record from before it: the server took its second change for a stale copy.
test('an older app changing the same setting, plan day and routine field twice in a row keeps the second change', () => {
  let cur = stored();
  cur.edited = { restSec: NOW - 4000, 'week.1': NOW - 4000 };
  cur.routines[0] = { id: 'r1', name: 'Legs', ex: [{ id: 'a', sets: 3 }], _ts: NOW - 4000, _f: { name: NOW - 4000, ex: NOW - 4000 } };
  const old = clone(cur);                            // what v1.3.9 read, record and all
  const put = (doc, now) => { const next = clone(doc); stampPut(clone(cur), next, { overRead: true, stamped: false, now }); cur = next; return next; };
  // 1st change
  old.restSec = 120; old.week = { 1: ['r1'] };
  old.routines[0].name = 'Legs B'; old.routines[0].ex.push({ id: 'b', sets: 3 }); old.routines[0]._ts = NOW - 100;
  old.routines.reverse(); old._ts = NOW - 100;
  put(old, NOW);
  assert.equal(cur.restSec, 120);
  // 2nd change of the same fields, on the same copy (it never read the one it wrote)
  old.restSec = 150; old.week = { 1: ['r1', 'r2'] };
  const r1 = old.routines.find(r => r.id === 'r1');
  r1.name = 'Legs C'; r1.ex.push({ id: 'c', sets: 3 }); r1._ts = NOW + 900;
  old.routines.reverse(); old._ts = NOW + 900;
  put(old, NOW + 1000);
  assert.equal(cur.restSec, 150);
  assert.deepEqual(cur.week, { 1: ['r1', 'r2'] });
  assert.equal(cur.routines.find(r => r.id === 'r1').name, 'Legs C');
  assert.deepEqual(cur.routines.find(r => r.id === 'r1').ex.map(e => e.id), ['a', 'b', 'c']);
  assert.deepEqual(cur.routines.map(r => r.id), ['r1', 'r2']);
  assert.ok(cur.edited.restSec >= NOW + 1000);
  // a 3rd write of something else, then a 4th of the first field again: still its own
  old.theme = 'dark'; put(old, NOW + 2000);
  old.restSec = 75; put(old, NOW + 3000);
  assert.equal(cur.restSec, 75);
  assert.equal(cur.theme, 'dark');
  assert.equal(cur.routines.find(r => r.id === 'r1').name, 'Legs C');
});

test('a stamp the server gave one older app still holds against another that read an older copy', () => {
  let cur = stored();
  cur.edited = { restSec: NOW - 4000 };
  const before = clone(cur);
  before.edited = { restSec: NOW - 8000 };          // the other phone read an earlier copy
  const one = clone(cur);
  one.restSec = 120;
  stampPut(clone(cur), one, { overRead: true, stamped: false, now: NOW });
  cur = one;
  const other = clone(before);                      // back from a dead spot: its merge kept its own
  other.restSec = 90;
  stampPut(clone(cur), other, { overRead: true, stamped: false, now: NOW + 1000 });
  assert.equal(other.restSec, 120);
  // and an updated app's write in between keeps the record of the stamp still stored: the older
  // app's merge after the 409 keeps its own record of edits, so its next change is still its own
  const app = clone(one); app.theme = 'x';
  stampPut(clone(one), app, { overRead: true, stamped: true, now: NOW + 2000 });
  assert.equal(app._unstamped?.ed?.restSec, one.edited.restSec);
});

test('an older app\'s own next change goes through after another device wrote in between; its old copy coming back does not', () => {
  let cur = stored();
  const put = (doc, now, stamped = false) => { const next = clone(doc); stampPut(clone(cur), next, { overRead: true, stamped, now }); cur = next; return next; };
  const old = clone(cur);                            // what v1.3.9 read, record and all
  old.restSec = 180;
  old.workouts.push({ id: 'w3', d: '2026-10-03', start: 5, end: 6, entries: [{ id: 'bench', sets: [{ w: 60, r: 5 }] }], _ts: NOW - 50 });
  put(old, NOW);
  old.workouts[2].entries[0].sets.push({ w: 70, r: 5 });
  put(old, NOW + 1000);
  assert.equal(cur.workouts[2].entries[0].sets.length, 2);
  // an updated app changes the queue (and reads the server's copy, so it sends the stamps)
  const app = clone(cur); delete app._unstamped; delete app._prior;
  app.queue = { ids: ['b'] }; app.edited = { ...app.edited, queue: NOW + 2000 };
  put(app, NOW + 2000, true);
  assert.equal('_prior' in app, false);
  // the older app, on its own copy (its merge after the 409 keeps its older record and the queue
  // from before): a 3rd logged set and a second change of the rest time are its own and land, the
  // queue it still holds is the one from before and stays set back
  old.restSec = 270; old.workouts[2].entries[0].sets.push({ w: 80, r: 3 });
  put(old, NOW + 3000);
  assert.equal(cur.restSec, 270);
  assert.deepEqual(cur.workouts[2].entries[0].sets.map(x => x.w), [60, 70, 80]);
  assert.deepEqual(cur.queue, { ids: ['b'] });
  // a new pick of the queue it makes before it reads the profile again is its own choice
  old.queue = { ids: ['c'] };
  put(old, NOW + 4000);
  assert.deepEqual(cur.queue, { ids: ['c'] });
  assert.ok(cur.edited.queue >= NOW + 4000);
  // a workout that is removed takes its history with it
  assert.ok(Object.keys(cur._prior).some(k => k.startsWith('workouts|w3|')));
  old.workouts = old.workouts.filter(w => w.id !== 'w3');
  put(old, NOW + 5000);
  assert.ok(!Object.keys(cur._prior || {}).some(k => k.startsWith('workouts|w3|')));
  assert.ok(cur.deleted.workouts.w3 > 0);
});

test('a field with no history of its earlier values (stamped before it was kept) is put back as before', () => {
  const cur = stored();
  cur.edited = { restSec: NOW - 1000 };              // changed on an updated app since the old copy
  const old = clone(cur); old.edited = { restSec: NOW - 8000 };
  old.restSec = 45;                                   // a value it never held: without `_prior`, still put back
  stampPut(clone(cur), old, { overRead: true, stamped: false, now: NOW });
  assert.equal(old.restSec, 90);
});

test('PUT /api/data: an older app\'s two changes of one setting in a row both land, and the note stays on the server', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-stamps-'));
  fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({ users: [{ id: 'u1', name: 'One', created: new Date().toISOString() }], creds: [], subs: [], invites: [] }));
  const child = spawn(process.execPath, ['server.js'], { cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost' } });
  let log = '';
  child.stdout.on('data', d => log += d); child.stderr.on('data', d => log += d);
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${await boundPort(child, () => log)}`;
  const headers = { Cookie: `gymsid=${mintSession('u1')}`, 'Content-Type': 'application/json' };
  const put = async body => { const r = await fetch(`${base}/api/data`, { method: 'PUT', headers, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const get = async () => (await (await fetch(`${base}/api/data`, { headers })).json());
  // an updated app wrote last: the copy carries a record of edits
  let r = await put({ state: { _ts: 1, restSec: 100, edited: { restSec: 1 }, workouts: [], routines: [] }, stamped: true });
  const old = (await get()).state;                   // v1.3.9 reads it once
  old.restSec = 120;
  r = await put({ state: old, baseRev: r.body.rev });
  assert.equal(r.status, 200);
  old.restSec = 150;                                 // and changes it again, on the copy it has
  r = await put({ state: old, baseRev: r.body.rev });
  assert.equal(r.status, 200);
  const now = await get();
  assert.equal(now.state.restSec, 150);
  assert.equal(now.rev, r.body.rev);                 // nothing set back, so nothing to read again
  assert.equal('_unstamped' in now.state, false);
  assert.equal('_prior' in now.state, false);
  const onDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'state-u1.json'), 'utf8'));
  assert.ok(onDisk._unstamped?.ed?.restSec > 0);
  assert.equal(onDisk._prior?.restSec?.length, 2);   // 100, then 120
});

// #779: an older app keeps `coach` as one value read earlier, so its push dropped every Coach line,
// log entry and Undo snapshot another device had added since. They are joined with the stored ones.
test('an unstamped push keeps the Coach lines another device added, and an Undo stays used', () => {
  const cur = { ...stored(), coach: {
    cadence: 'off',
    chat: [{ id: 'c1', at: NOW - 900 }, { id: 'c2', at: NOW - 800 }],
    log: [{ id: 'l1', at: NOW - 800, kind: 'review' }],
    snapshots: [{ at: NOW - 850, proposalId: 'p1', routines: [] }, { at: NOW - 700, proposalId: 'p2', routines: [] }],
  } };
  const next = clone({ ...stored(), coach: {
    cadence: 'off',
    chat: [{ id: 'c1', at: NOW - 900 }, { id: 'a1', at: NOW - 100 }],
    log: [{ id: 'r1', at: NOW - 100, kind: 'revert', proposalId: 'p2' }],
    snapshots: [{ at: NOW - 850, proposalId: 'p1', routines: [] }],
  } });
  stampPut(cur, next, { overRead: true, stamped: false, now: NOW });
  assert.deepEqual(next.coach.chat.map(m => m.id), ['c1', 'c2', 'a1']);
  assert.deepEqual(next.coach.log.map(e => e.id), ['l1', 'r1']);
  assert.deepEqual(next.coach.snapshots.map(x => x.proposalId), ['p1']);   // p2 was undone
});

test('an unstamped ADP rep edit uses normal unknown-field preservation even with a legacy clear marker', () => {
  const cur = stored();
  const slot = { id: '0025', mode: 'reps', sets: 3, reps: 12, repsMin: 8, prog: 'adp' };
  cur.routines[0].prog = 'adp';
  cur.routines[0].ex = [{ ...slot, rirMin: 0, rirMax: 0 }];
  const next = clone(cur);
  next.routines[0].ex = [{ ...slot, reps: 10, rirClear: true }];
  stampPut(cur, next, { overRead: true, stamped: false, now: NOW });
  assert.equal(next.routines[0].prog, 'adp');
  assert.deepEqual(next.routines[0].ex[0], { ...cur.routines[0].ex[0], reps: 10, rirClear: true });
  assert.ok(next.routines[0]._f.ex >= NOW);
});

test('tagged ADP evidence follows its own unit, independently of the entries stamp', () => {
  const context = { id: 'lift', adpUnit: 'kg', planned: { policy: 'adp', weight: 20.4117, inc: 2.5 },
    sets: [{ sid: 'later', done: false, w: null, adpZeroIntent: true }] };
  const entries = [{ id: 'lift', sets: [{ sid: 'now', w: 45, r: 10, done: true, rir: 0 }] }];
  const next = { unit: 'lb', exUnit: { lift: { unit: 'lb' } }, workouts: [
    { id: 'new', entries, adpBw: { value: 80, unit: 'kg', unknown: true }, adpDeferred: [context],
      _f: { entries: 20, adpDeferred: 20 }, note: 'independent' },
    { id: 'untagged', entries, adpBw: 80, adpDeferred: [{ ...context, adpUnit: undefined }] },
  ] };
  const report = {};
  stampPut(null, next, { stamped: true, report });
  assert.equal(report.changed, true);
  assert.deepEqual(next.workouts[0], {
    id: 'new', entries, adpBw: { value: 176.4, unit: 'lb', unknown: true },
    adpDeferred: [{ ...context, adpUnit: 'lb', planned: { policy: 'adp', weight: 45, inc: 5 } }],
    _f: { entries: 20, adpDeferred: 20 }, note: 'independent',
  });
  assert.equal(next.workouts[1].adpBw, 80);
  assert.equal(next.workouts[1].adpDeferred[0].planned.weight, 20.4117);
  const second = {};
  stampPut(null, next, { stamped: true, report: second });
  assert.equal(second.changed, undefined);
});

test('a legacy label-only switch keeps tagged ADP numbers', () => {
  const w = { id: 'w', adpBw: { value: 80, unit: 'kg' },
    adpDeferred: [{ id: 'lift', adpUnit: 'kg', planned: { weight: 50, inc: 2.5 } }] };
  const cur = { unit: 'kg', workouts: [w] };
  const next = { ...clone(cur), unit: 'lb', unitSet: { at: NOW, convert: false } };
  stampPut(cur, next, { overRead: true, stamped: true, now: NOW });
  assert.deepEqual(next.workouts[0], { ...w, adpBw: { value: 80, unit: 'lb' },
    adpDeferred: [{ ...w.adpDeferred[0], adpUnit: 'lb' }] });
});
