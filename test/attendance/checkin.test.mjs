// 출퇴근 5회 재진입 오류 회귀 (2026-12-22) — 실제 staff.html 소스를 잘라 실행
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const html = readFileSync(join(ROOT, 'staff.html'), 'utf8');

function fnSrc(sig) {
  const i = html.indexOf(sig);
  assert.ok(i > 0, sig);
  const rest = html.slice(i + sig.length);
  const m = rest.match(/\n {8}(async )?function [\w$]+\(|\n {8}(let|const) /);
  return html.slice(i, i + sig.length + (m ? m.index : rest.length));
}

function makeEnv(fakeDb, extra = {}) {
  const alerts = [], asks = [];
  const btn = () => ({ disabled: false, querySelector: () => ({ textContent: '' }) });
  const els = { checkInBtn: btn(), checkOutBtn: btn(), attErrBanner: { style: {}, innerHTML: '' } };
  const ctx = {
    console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, Promise, Date, Array, String, Error,
    navigator: { onLine: true },
    document: { getElementById: (id) => els[id] || null },
    alert: (m) => alerts.push(m),
    confirm: () => { throw new Error('native confirm must not be used'); },
    _uiConfirm: async (m) => { asks.push(m); return true; },
    _uiPrompt: async () => '',
    db: fakeDb,
    firebase: { firestore: { FieldValue: { serverTimestamp: () => 'TS', delete: () => '__DEL__' } } },
    currentUser: { id: 'e1', name: '테스트', locationExempt: true },
    attendance: [], userLocation: null,
    ATT_LATE_H: 9, ATT_LATE_M: 0,
    getToday: () => '2026-12-22', getWorkEndMin: () => 18 * 60,
    renderAttendance() {}, renderMeal() {}, loadMealAttendance: async () => {}, checkLocation() {},
    _ensureWithinClinic: async () => ({ ok: true }),
    _closingRemaining: () => [], _myLastResponsibleItems: async () => [], _markClosingDelegated: async () => {},
    ...extra,
  };
  vm.createContext(ctx);
  const block = html.slice(html.indexOf('        const ATT_NET_TIMEOUT_MS='), html.indexOf('        async function loadLunchOT(){'))
    .replace(/\blet _attLoadState=/, 'var _attLoadState=');
  const actions = html.slice(html.indexOf('        // Actions v2.2'), html.indexOf("        function openModal(id){"))
    .replace(/\blet _checkInBusy=false, _checkOutBusy=false;/, 'var _checkInBusy=false, _checkOutBusy=false;');
  vm.runInContext(block + '\n' + actions + '\n;globalThis.__api={checkIn,checkOut,loadAttendance,_attPlanCheckIn,_attCheckOutUpdate,_attErrKind,get state(){return _attLoadState}};', ctx);
  return { ctx, api: ctx.__api, alerts, asks, els };
}

// 가짜 Firestore (트랜잭션 직렬화)
function fakeDb({ failGets = 0, docs = {} } = {}) {
  const store = { ...docs };
  let gets = 0, lock = Promise.resolve();
  const q = (filters) => ({
    where: (f, _op, v) => q([...filters, [f, v]]),
    limit: () => q(filters),
    get: async () => {
      gets++;
      if (gets <= failGets) { const e = new Error('unavailable'); e.code = 'unavailable'; throw e; }
      const list = Object.entries(store).filter(([, d]) => filters.every(([f, v]) => d[f] === v))
        .map(([id, d]) => ({ id, data: () => ({ ...d }) }));
      return { docs: list, empty: !list.length };
    },
  });
  return {
    store,
    collection: () => ({ ...q([]), doc: (id) => ({ id }) }),
    runTransaction: (fn) => {
      const run = lock.then(async () => {
        const writes = [];
        const tx = {
          get: async (ref) => ({ id: ref.id, exists: !!store[ref.id], data: () => ({ ...store[ref.id] }) }),
          set: (ref, d) => writes.push(() => { store[ref.id] = { ...d }; }),
          update: (ref, d) => writes.push(() => {
            const cur = { ...store[ref.id] };
            for (const [k, v] of Object.entries(d)) { if (v === '__DEL__') delete cur[k]; else cur[k] = v; }
            store[ref.id] = cur;
          }),
        };
        const r = await fn(tx); writes.forEach((w) => w()); return r;
      });
      lock = run.catch(() => {});
      return run;
    },
  };
}

test('연타: 출근을 3번 동시에 눌러도 문서 1건 · 고정 ID', async () => {
  const db = fakeDb();
  const { api } = makeEnv(db);
  await Promise.all([api.checkIn(), api.checkIn(), api.checkIn()]);
  const ids = Object.keys(db.store);
  assert.deepEqual(ids, ['att_e1_2026-12-22']);
  assert.equal(db.store[ids[0]].date, '2026-12-22');
});

test('두 기기: 잠금이 따로여도 트랜잭션이 중복 생성을 막는다', async () => {
  const db = fakeDb();
  const a = makeEnv(db), b = makeEnv(db);
  await Promise.all([a.api.checkIn(), b.api.checkIn()]);
  assert.equal(Object.keys(db.store).length, 1);
  assert.ok(b.alerts.concat(a.alerts).some((m) => m.includes('이미 출근')));
});

test('예전 자동 ID 출근 문서가 있으면 새로 만들지 않는다', async () => {
  const db = fakeDb({ docs: { legacy1: { employeeId: 'e1', date: '2026-12-22', checkIn: '08:55' } } });
  const { api, alerts } = makeEnv(db);
  await api.checkIn();
  assert.equal(Object.keys(db.store).length, 1);
  assert.ok(alerts[0].includes('이미 출근'));
});

test('확인창은 native confirm 대신 화면 안 창(_uiConfirm)', async () => {
  const db = fakeDb();
  const { api, asks } = makeEnv(db);
  await api.checkIn();
  assert.ok(asks.some((m) => m.includes('출근하시겠습니까')));
});

test('로드 실패: 1회 자동 재시도로 회복 · 실패를 빈 배열로 덮지 않음', async () => {
  const db = fakeDb({ failGets: 1, docs: { x: { employeeId: 'e1', date: '2026-12-22', checkIn: '09:00' } } });
  const { api, ctx } = makeEnv(db);
  await api.loadAttendance();
  assert.equal(api.state.ok, true);
  assert.equal(ctx.attendance.length, 1);

  const db2 = fakeDb({ failGets: 99 });
  const env2 = makeEnv(db2);
  env2.ctx.attendance = [{ id: 'keep', date: '2026-12-22', checkIn: '09:00' }];
  await env2.api.loadAttendance();
  assert.equal(env2.api.state.ok, false);
  assert.equal(env2.api.state.kind, 'offline');
  assert.equal(env2.ctx.attendance.length, 1, '이전 기록 유지');
  assert.ok(env2.els.attErrBanner.innerHTML.includes('다시 시도'));
});

test('오류 종류 구분: offline / permission / timeout / server', () => {
  const { api, ctx } = makeEnv(fakeDb());
  assert.equal(api._attErrKind({ code: 'permission-denied' }), 'permission');
  assert.equal(api._attErrKind({ code: 'deadline-exceeded' }), 'timeout');
  assert.equal(api._attErrKind({ code: 'internal' }), 'server');
  ctx.navigator.onLine = false;
  assert.equal(api._attErrKind({ code: 'internal' }), 'offline');
});

test('위치를 못 받아도(권한 거부·시간 초과) 출근 기록 가능 + 위치 미확인 표시', async () => {
  const db = fakeDb();
  const { api } = makeEnv(db, {
    currentUser: { id: 'e1', name: 't', locationExempt: false },
    _ensureWithinClinic: async () => ({ ok: false, noLoc: true, reason: '위치를 확인할 수 없습니다.' }),
  });
  await api.checkIn();
  const d = db.store['att_e1_2026-12-22'];
  assert.ok(d && d.checkIn);
  assert.equal(d.locationUnverified, true);
});

test('범위 밖이면 기록하지 않는다(정책 유지)', async () => {
  const db = fakeDb();
  const { api } = makeEnv(db, {
    currentUser: { id: 'e1', name: 't', locationExempt: false },
    _ensureWithinClinic: async () => ({ ok: false, reason: '클리닉 범위 밖입니다.' }),
  });
  await api.checkIn();
  assert.equal(Object.keys(db.store).length, 0);
});

test('퇴근: 대기 중 퇴근 정정 요청(pending)을 지워 나중 승인이 실제 퇴근을 덮지 않게', async () => {
  const doc = { employeeId: 'e1', date: '2026-12-22', checkIn: '09:00', status: 'normal', pendingCheckOut: '18:00', checkoutStatus: 'pending', checkoutRequestedAt: 'TS' };
  const db = fakeDb({ docs: { d1: doc } });
  const { api, ctx } = makeEnv(db);
  ctx.attendance = [{ id: 'd1', ...doc }];
  await api.checkOut();
  const d = db.store.d1;
  assert.ok(d.checkOut);
  assert.equal(d.pendingCheckOut, undefined);
  assert.equal(d.checkoutStatus, undefined);
});

test('퇴근 연타 · 다른 기기에서 이미 퇴근이면 덮어쓰지 않음', async () => {
  const db = fakeDb({ docs: { d1: { employeeId: 'e1', date: '2026-12-22', checkIn: '09:00', checkOut: '18:30' } } });
  const { api, ctx, alerts } = makeEnv(db);
  ctx.attendance = [{ id: 'd1', employeeId: 'e1', date: '2026-12-22', checkIn: '09:00' }];   // 화면은 아직 근무 중
  await Promise.all([api.checkOut(), api.checkOut()]);
  assert.equal(db.store.d1.checkOut, '18:30');
  assert.ok(alerts.some((m) => m.includes('이미 퇴근')));
});

test('_attCheckOutUpdate: pending 없으면 정정 필드 건드리지 않음', () => {
  const { api } = makeEnv(fakeDb());
  const u = api._attCheckOutUpdate({ checkIn: '09:00' }, '18:00', 'normal', 'D');
  assert.deepEqual(Object.keys(u).sort(), ['checkOut', 'status']);
});

test('마크업: 오류 배너 마운트 · 위치 확인 전 잠금', () => {
  assert.ok(html.includes('id="attErrBanner"'));
  const ci = fnSrc('        async function checkIn(){');
  assert.ok(ci.indexOf('_checkInBusy=true') < ci.indexOf('_ensureWithinClinic'));
  assert.ok(!/[^.\w]confirm\(/.test(ci.replace(/_attAsk|_uiConfirm/g, '')), 'checkIn 안 native confirm 없음');
});
