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
  vm.runInContext(block + '\n' + actions + '\n;globalThis.__api={checkIn,checkOut,loadAttendance,_attPlanCheckIn,_attPlanLocRequest,_attValidateLocReason,_attCheckOutUpdate,_attErrKind,get state(){return _attLoadState}};', ctx);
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

// ── 📍 위치 미확인 → 사유 + 출근 승인요청 (2026-12-22 원장님 결정 "1. 차단 (사유 적고 승인요청)") ──
const NOLOC = async () => ({ ok: false, noLoc: true, failKind: 'timeout', reason: '위치를 확인할 수 없습니다.' });
const OUT = async () => ({ ok: false, failKind: 'out_of_range', dist: 850, acc: 20, reason: '클리닉 범위 밖입니다.' });
function locEnv(db, chkFn, reason) {
  const env = makeEnv(db, { currentUser: { id: 'e1', name: '테스트', locationExempt: false }, _ensureWithinClinic: chkFn });
  env.formCalls = [];
  env.ctx._attAskLocReason = async (chk) => { env.formCalls.push(chk); return typeof reason === 'function' ? reason() : reason; };
  return env;
}

test('위치 실패(시간 초과): 출근 확정 문서를 만들지 않고 사유 창 → pending 저장', async () => {
  const db = fakeDb();
  const env = locEnv(db, NOLOC, '건물 안이라 GPS 가 안 잡힘');
  await env.api.checkIn();
  assert.equal(env.formCalls.length, 1, '사유 창이 떴다');
  assert.ok(!env.asks.some((m) => m.includes('위치 확인 없이')), '"위치 확인 없이 출근" 선택지 없음');
  const d = db.store['att_e1_2026-12-22'];
  assert.ok(d, '고정 ID 문서');
  assert.equal(d.checkIn, undefined, 'checkIn 확정 안 됨');
  assert.equal(d.locationUnverified, undefined);
  assert.equal(d.checkinStatus, 'pending');
  assert.match(d.pendingCheckIn, /^\d{2}:\d{2}$/);
  assert.equal(d.locationRequest, true);
  assert.equal(d.locationReason, '건물 안이라 GPS 가 안 잡힘');
  assert.equal(d.locationFailKind, 'timeout');
  assert.match(d.checkinNote, /위치 미확인\(위치 확인 시간 초과\) — 사유: 건물 안/);
  assert.equal(d.checkinRequestedBy, '테스트');
  assert.equal(d.checkinRequestedAt, 'TS');
  assert.ok(d.checkinRequestedClientAt);
  assert.ok(env.alerts.some((m) => m.includes('승인 요청을 보냈습니다')));
  assert.equal(env.els.checkInBtn.disabled, false, 'finally 재활성화');
});

test('범위 밖: 즉시 출근은 계속 차단 · 거리·오차와 원인 저장', async () => {
  const db = fakeDb();
  const env = locEnv(db, OUT, '외부 미팅 후 바로 들어옴');
  await env.api.checkIn();
  const d = db.store['att_e1_2026-12-22'];
  assert.equal(d.checkIn, undefined);
  assert.equal(d.locationFailKind, 'out_of_range');
  assert.equal(d.locationDist, 850);
  assert.equal(d.locationAcc, 20);
});

test('사유 창 취소: 아무 기록도 만들지 않는다', async () => {
  const db = fakeDb();
  const env = locEnv(db, NOLOC, null);
  await env.api.checkIn();
  assert.equal(Object.keys(db.store).length, 0);
});

test('사유 필수 검증: 빈값·공백·1글자·초과 거부, 정상은 정리해서 통과', () => {
  const { api } = makeEnv(fakeDb());
  assert.equal(api._attValidateLocReason('').ok, false);
  assert.equal(api._attValidateLocReason('   \n ').ok, false);
  assert.equal(api._attValidateLocReason(null).ok, false);
  assert.equal(api._attValidateLocReason('a').ok, false);
  assert.equal(api._attValidateLocReason('x'.repeat(301)).ok, false);
  const r = api._attValidateLocReason('  GPS   안 잡힘 ');
  assert.deepEqual({ ok: r.ok, value: r.value }, { ok: true, value: 'GPS 안 잡힘' });
});

test('사유가 비어 넘어오면(창 우회) 저장하지 않는다', async () => {
  const db = fakeDb();
  const env = locEnv(db, NOLOC, '   ');
  await env.api.checkIn();
  assert.equal(Object.keys(db.store).length, 0);
  assert.ok(env.alerts.some((m) => m.includes('사유')));
});

test('승인 대기 중 다시 눌러도 요청이 겹치지 않는다(dup) · 연타도 1건', async () => {
  const db = fakeDb();
  const env = locEnv(db, NOLOC, '실내 GPS 불가');
  await Promise.all([env.api.checkIn(), env.api.checkIn()]);
  assert.equal(Object.keys(db.store).length, 1);
  const first = db.store['att_e1_2026-12-22'].pendingCheckIn;
  const env2 = locEnv(db, NOLOC, '두 번째 사유');
  await env2.api.checkIn();
  assert.equal(db.store['att_e1_2026-12-22'].locationReason, '실내 GPS 불가');
  assert.equal(db.store['att_e1_2026-12-22'].pendingCheckIn, first);
  assert.ok(env2.alerts.some((m) => m.includes('이미 출근 승인 요청')));
});

test('반려된 요청이 있으면 같은 문서에 다시 요청(반려 사유 지움)', async () => {
  const db = fakeDb({ docs: { 'att_e1_2026-12-22': { employeeId: 'e1', date: '2026-12-22', pendingCheckIn: '08:50', checkinStatus: 'rejected', checkinRejectReason: '확인 필요', locationRequest: true } } });
  const env = locEnv(db, NOLOC, '다시 요청합니다');
  await env.api.checkIn();
  const d = db.store['att_e1_2026-12-22'];
  assert.equal(Object.keys(db.store).length, 1);
  assert.equal(d.checkinStatus, 'pending');
  assert.equal(d.checkinRejectReason, undefined);
  assert.equal(d.locationReason, '다시 요청합니다');
});

test('승인 대기 뒤 위치가 확인되면 정상 출근 확정 + 대기 요청 정리', async () => {
  const db = fakeDb({ docs: { 'att_e1_2026-12-22': { employeeId: 'e1', date: '2026-12-22', pendingCheckIn: '08:50', checkinStatus: 'pending', locationRequest: true } } });
  const { api } = makeEnv(db, { currentUser: { id: 'e1', name: 't', locationExempt: false }, _ensureWithinClinic: async () => ({ ok: true }) });
  await api.checkIn();
  const d = db.store['att_e1_2026-12-22'];
  assert.ok(d.checkIn);
  assert.equal(d.checkinStatus, undefined);
  assert.equal(d.pendingCheckIn, undefined);
});

test('정상 위치 출근은 즉시 확정(승인요청 필드 없음)', async () => {
  const db = fakeDb();
  const env = locEnv(db, async () => ({ ok: true }), 'unused');
  await env.api.checkIn();
  const d = db.store['att_e1_2026-12-22'];
  assert.ok(d.checkIn);
  assert.equal(d.checkinStatus, undefined);
  assert.equal(env.formCalls.length, 0);
});

test('승인 대기 중 퇴근은 막고 안내', async () => {
  const doc = { employeeId: 'e1', date: '2026-12-22', pendingCheckIn: '08:50', checkinStatus: 'pending' };
  const db = fakeDb({ docs: { 'att_e1_2026-12-22': doc } });
  const { api, ctx, alerts } = makeEnv(db);
  ctx.attendance = [{ id: 'att_e1_2026-12-22', ...doc }];
  await api.checkOut();
  assert.equal(db.store['att_e1_2026-12-22'].checkOut, undefined);
  assert.ok(alerts.some((m) => m.includes('승인 대기')));
});

test('_attPlanLocRequest: 이미 출근 기록이 있으면 skip', () => {
  const { api } = makeEnv(fakeDb());
  const p = api._attPlanLocRequest([{ id: 'x', data: { checkIn: '09:00' } }], { employeeId: 'e1', date: '2026-12-22', time: '09:01', reason: 'ab' });
  assert.equal(p.skip, true);
});

// 관리자 승인: 실제 _staffApproveCheckin 소스를 잘라 checkIn 없는 위치 미확인 요청을 승인
test('관리자 승인: checkIn 비어 있는 위치 미확인 요청 → checkIn 확정 · 지각 계산', async () => {
  const src = fnSrc('        async function _staffApproveCheckin(id){');
  const updates = [];
  const att = { id: 'a1', employeeId: 'e1', date: '2026-12-22', pendingCheckIn: '09:12', checkinStatus: 'pending', locationRequest: true };
  const ctx = {
    _staffAdminAttendance: [att], _staffAdminEmployees: [{ id: 'e1', name: '테스트' }],
    confirm: () => true, alert: (m) => { throw new Error(m); }, currentUser: { name: '원장' }, _staffApproverName: (f) => '원장' || f,
    ATT_LATE_H: 9, ATT_LATE_M: 0, getWorkEndMin: () => 18 * 60, _renderStaffAdminBody() {},
    firebase: { firestore: { FieldValue: { serverTimestamp: () => 'TS', delete: () => '__DEL__' } } },
    db: { collection: () => ({ doc: (id) => ({ update: async (d) => updates.push([id, d]) }) }) },
  };
  vm.createContext(ctx);
  vm.runInContext(src + '\n;globalThis.__f=_staffApproveCheckin;', ctx);
  await ctx.__f('a1');
  assert.equal(updates.length, 1);
  const [, u] = updates[0];
  assert.equal(u.checkIn, '09:12');
  assert.equal(u.status, 'late');
  assert.equal(u.checkinStatus, 'approved');
  assert.equal(u.pendingCheckIn, '__DEL__');
  assert.equal(u.correctionNote, '위치 미확인 출근 - 승인됨');
});

test('마크업: 위치 미확인 즉시 출근 경로 제거 · 관리자 화면 사유 표시', () => {
  const ci = fnSrc('        async function checkIn(){');
  assert.ok(!ci.includes('locUnverified'));
  assert.ok(!html.includes('위치 확인 없이 출근을 기록할까요'));
  assert.ok(ci.includes('_attSubmitLocRequest'));
  assert.ok(html.includes("'📍 위치 미확인 출근 승인대기'"));
  assert.ok(html.includes('사유: <b>${_esc(a.locationReason'));
  const form = fnSrc('        function _attAskLocReason(chk){');
  assert.ok(!/[^.\w](confirm|prompt)\(/.test(form), '사유 창은 native 대화상자 금지');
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
