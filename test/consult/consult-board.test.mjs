/**
 * 🗂 데스크 현황판 — consult-board-lib.js 순수 로직 + consult-board-tab.js 트랜잭션 하네스 (2026-12-22 · 상담 차트 Phase 2 1/2)
 *   실행: node --test test/consult
 *   (예시 이름·번호는 모두 가짜 · 운영 DB 접속 없음 — 메모리 가짜 Firestore)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const L = require('../../consult-board-lib.js');
const CCL = require('../../consult-chart-lib.js');

const D = '2099-12-22';
const appt = (o) => ({ id: 'a1', date: D, start: '10:00', track: 'yoo', status: 'confirmed', name: '홍길동', chartNo: '1234', treatment: '토닝', note: '첫 방문', phoneMasked: '010-****-0000', history: [], ...o });
const visit = (o) => ({ id: 'v1', date: D, chartNo: '1234', patientName: '홍길동', status: 'draft', ...o });
const order = (price, o) => ({ procName: '토닝', qty: 1, unitPrice: price, price, vatIncluded: true, ...o });

test('kstToday: UTC 15:00 이후는 한국 다음날', () => {
  assert.equal(L.kstToday(new Date('2026-12-22T14:59:00Z')), '2026-12-22');
  assert.equal(L.kstToday(new Date('2026-12-22T15:00:00Z')), '2026-12-23');
  assert.equal(L.kstHm('2026-12-22T01:05:00Z'), '10:05');
  assert.equal(L.kstHm(''), '');
});

test('buildBoard: 날짜 필터 · 취소/노쇼/완료 제외 · 예약은 시간순 · arrived 는 접수 열', () => {
  const b = L.buildBoard({ date: D, appointments: [
    appt({ id: 'a1', start: '11:00' }), appt({ id: 'a2', start: '09:30', status: 'deposit_waiting' }),
    appt({ id: 'a3', status: 'cancelled' }), appt({ id: 'a4', status: 'noshow' }), appt({ id: 'a5', status: 'done' }),
    appt({ id: 'a6', date: '2099-12-23' }), appt({ id: 'a7', status: 'arrived', start: '08:00' }), appt({ id: 'a8', status: 'requested', start: '' })
  ], visits: [] });
  assert.deepEqual(b.reserve.map(x => x.apptId), ['a2', 'a1', 'a8']);
  assert.deepEqual(b.progress.map(x => x.apptId), ['a7']);
  assert.equal(b.counts.reserve, 3);
  assert.equal(b.counts.received, 1);
  assert.equal(b.reserve[1].apptLabel, '확정');
});

test('buildBoard: 방문과 예약 연결(중복 없음) · deskStatus 카운터 · 수납 열', () => {
  const b = L.buildBoard({ date: D,
    appointments: [appt({ id: 'a1', status: 'arrived', visitId: 'v1' }), appt({ id: 'a2', status: 'arrived', chartNo: '2', name: '김가짜' })],
    visits: [
      visit({ id: 'v1', appointmentId: 'a1', deskStatus: 'consulting', arrivedAt: '2099-12-22T01:00:00Z' }),
      visit({ id: 'v2', chartNo: '9', deskStatus: 'anesthesia', arrivedAt: 'x' }),
      visit({ id: 'v3', chartNo: '8', deskStatus: 'procedure', arrivedAt: 'x' }),
      visit({ id: 'v4', chartNo: '7', payment: { status: 'waiting', amountDue: 50000 } }),
      visit({ id: 'v5', chartNo: '6', payment: { status: 'paid', amountDue: 60000, paid: 60000 } }),
      visit({ id: 'v6', chartNo: '5' })   // 접수 안 한 예전 차팅 기록 — 보드에 안 올림
    ] });
  assert.deepEqual(b.progress.map(x => x.key).sort(), ['a:a2', 'v:v1', 'v:v2', 'v:v3']);
  const v1 = b.progress.find(x => x.key === 'v:v1');
  assert.equal(v1.apptId, 'a1'); assert.equal(v1.start, '10:00'); assert.equal(v1.track, 'yoo');
  assert.equal(b.counts.inCare, 2);       // 상담중 + 마취중
  assert.equal(b.counts.procedure, 1);
  assert.equal(b.counts.received, 1);     // a2 (방문 연결 전)
  assert.deepEqual(b.payWaiting.map(x => x.visitId), ['v4']);
  assert.deepEqual(b.paid.map(x => x.visitId), ['v5']);
  assert.equal(b.counts.total, 6);
});

test('트랙 필터: appointments.track · visits.track · doctorName 순', () => {
  const visits = [visit({ id: 'v1', deskStatus: 'waiting', doctorName: '김민정' }), visit({ id: 'v2', deskStatus: 'waiting', track: 'care' }), visit({ id: 'v3', deskStatus: 'waiting', doctorName: '유경훈 원장' })];
  const appointments = [appt({ id: 'a1', track: 'kim' }), appt({ id: 'a2', track: 'yoo' })];
  assert.deepEqual(L.buildBoard({ date: D, visits, appointments, track: 'kim' }).progress.map(x => x.visitId), ['v1']);
  assert.deepEqual(L.buildBoard({ date: D, visits, appointments, track: 'kim' }).reserve.map(x => x.apptId), ['a1']);
  assert.deepEqual(L.buildBoard({ date: D, visits, appointments, track: 'care' }).progress.map(x => x.visitId), ['v2']);
  assert.deepEqual(L.buildBoard({ date: D, visits, appointments, track: 'yoo' }).progress.map(x => x.visitId), ['v3']);
  assert.equal(L.buildBoard({ date: D, visits, appointments, track: '???' }).track, 'all');
  assert.equal(L.trackColor('yoo'), '#2563eb'); assert.equal(L.trackLabel('care'), '관리·수액');
});

test('금액 합계: 오늘 금액 | 수납 | 미수 (베가스 형식) · 트랙 필터 반영', () => {
  const visits = [
    visit({ id: 'v1', track: 'yoo', payment: { status: 'paid', amountDue: 60000, paid: 60000 } }),
    visit({ id: 'v2', track: 'kim', payment: { status: 'waiting', amountDue: 40000 } }),
    visit({ id: 'v3', track: 'kim', deskStatus: 'waiting', consultSection: { confirmedOrders: [order(30000)] } })
  ];
  const all = L.buildBoard({ date: D, visits, appointments: [] }).money;
  assert.deepEqual(all, { total: 130000, paid: 60000, unpaid: 70000, pendingVisits: 2 });
  const yoo = L.buildBoard({ date: D, visits, appointments: [], track: 'yoo' }).money;
  assert.deepEqual(yoo, { total: 60000, paid: 60000, unpaid: 0, pendingVisits: 0 });
  assert.equal(L.fmtWon(60000), '60,000');
});

test('deskPatch: 4상태만 · 같은 상태 null · 처음 전환에 arrivedAt', () => {
  const now = '2099-12-22T01:00:00.000Z';
  assert.equal(L.deskPatch(visit({ deskStatus: 'waiting' }), 'waiting', { now }), null);
  assert.equal(L.deskPatch(visit({}), 'done', { now }), null);
  const p = L.deskPatch(visit({}), 'consulting', { now, name: '데스크' });
  assert.deepEqual(p, { deskStatus: 'consulting', deskUpdatedAt: now, deskUpdatedBy: '데스크', arrivedAt: now });
  const q = L.deskPatch(visit({ deskStatus: 'consulting', arrivedAt: 'old' }), 'procedure', { now, name: '데스크' });
  assert.ok(!('arrivedAt' in q));
  for (const s of L.DESK_STATUSES) assert.ok(L.DESK_LABELS[s]);
  assert.deepEqual(L.DESK_STATUSES.map(s => L.DESK_LABELS[s]), ['대기', '상담중', '마취중', '시술중']);
});

test('paymentPatch: 상담 차트와 같은 계산 · 단가 미입력이면 수납완료 거부 · SAME', () => {
  const now = '2099-12-22T02:00:00.000Z';
  const v = visit({ consultSection: { confirmedOrders: [order(100000)] }, payment: { discount: 10000, deposit: 30000 } });
  const r = L.paymentPatch(v, 'paid', { now, name: '상담' });
  assert.ok(r.ok);
  assert.equal(r.patch.payment.status, 'paid');
  assert.equal(r.patch.payment.amountDue, 60000);
  assert.equal(r.patch.payment.paid, 60000);
  assert.equal(r.patch.payment.method, 'vegas');
  assert.equal(r.patch.updatedBy, '상담');
  const w = L.paymentPatch(v, 'waiting', { now });
  assert.equal(w.patch.payment.status, 'waiting'); assert.equal(w.patch.payment.paid, 0);
  const pend = visit({ consultSection: { confirmedOrders: [order(null, { pricePending: true, unitPrice: null })] } });
  assert.equal(L.paymentPatch(pend, 'paid', { now }).reason, 'PRICE_PENDING');
  assert.ok(L.paymentPatch(pend, 'waiting', { now }).ok);
  assert.equal(L.paymentPatch(visit({ payment: { status: 'waiting' } }), 'waiting', { now }).reason, 'SAME');
  assert.equal(L.paymentPatch(v, 'refund', { now }).reason, 'BAD_STATUS');
  // 상담 차트 applyPaymentStatus 와 바이트 동일
  const calc = CCL.computePayment(v.consultSection.confirmedOrders, { discount: 10000, deposit: 30000 });
  assert.deepEqual(r.patch.payment, CCL.applyPaymentStatus(v.payment, calc, 'paid', now));
});

test('arrivalPlan: 확정만 접수 · 새 방문은 결정적 ID(차트번호+날짜) · 상담 차트 모양 + 데스크 필드', () => {
  const now = '2099-12-22T01:00:00.000Z';
  for (const st of ['requested', 'deposit_waiting', 'cancelled', 'noshow', 'done']) assert.equal(L.arrivalPlan(appt({ status: st }), [], { now }).reason, 'NOT_CONFIRMED');
  const p = L.arrivalPlan(appt({}), [], { now, name: '데스크', email: 'd@example.com' });
  assert.ok(p.ok && p.createVisit);
  assert.equal(p.visitId, 'desk_20991222_c1234');
  const vp = p.visitPayload;
  assert.equal(vp.status, 'draft');               // 기존 5값 그대로
  assert.equal(vp.date, D); assert.equal(vp.chartNo, '1234'); assert.equal(vp.patientName, '홍길동');
  assert.equal(vp.appointmentId, 'a1'); assert.equal(vp.track, 'yoo'); assert.equal(vp.doctorName, '유경훈');
  assert.equal(vp.deskStatus, 'waiting'); assert.equal(vp.arrivedAt, now);
  assert.ok(vp.consultSection.consultNote.startsWith('[예약] ' + D + ' 10:00 유경훈'));
  assert.ok(!('phone' in vp) && !('phoneMasked' in vp), '방문에 전화번호 복사 금지');
  assert.equal(p.apptPatch.status, 'arrived'); assert.equal(p.apptPatch.visitId, p.visitId);
  assert.deepEqual(p.apptPatch.history.at(-1), { at: now, by: '데스크', email: 'd@example.com', from: 'confirmed', to: 'arrived', note: '현황판 접수' });
  // 차트번호 없는 신규 — 예약 id 로
  assert.equal(L.arrivalPlan(appt({ chartNo: '' }), [], { now }).visitId, 'desk_20991222_aa1');
});

test('arrivalPlan: 같은 날 기존 방문 연결(appointmentId → visitId → 차트번호) · 빈 데스크 필드만 채움 · 이미 내원이면 상태 유지', () => {
  const now = 'N';
  const ex = visit({ id: 'vx', chartNo: '1234', deskStatus: 'consulting', arrivedAt: 'old' });
  const p = L.arrivalPlan(appt({}), [ex, visit({ id: 'other', chartNo: '1234', date: '2099-12-21' })], { now });
  assert.equal(p.createVisit, false); assert.equal(p.visitId, 'vx');
  assert.deepEqual(p.visitPatch, { appointmentId: 'a1' });
  const p2 = L.arrivalPlan(appt({ status: 'arrived', visitId: 'vy' }), [visit({ id: 'vy', chartNo: '' })], { now, name: 'x' });
  assert.equal(p2.visitId, 'vy');
  assert.ok(!('status' in p2.apptPatch) && !('history' in p2.apptPatch));
  assert.deepEqual(p2.visitPatch, { deskStatus: 'waiting', deskUpdatedAt: 'N', deskUpdatedBy: 'x', arrivedAt: 'N', appointmentId: 'a1' });
  assert.equal(L.findTodayVisit(appt({ chartNo: '' }), [visit({ chartNo: '' })]), null);
});

test('chartTarget: 차트번호 있으면 바로 · 없으면 확인 안내 · visitId/appointmentId 전달', () => {
  const t = L.chartTarget({ chartNo: '1234', name: '홍길동', apptId: 'a1', visitId: 'v1' });
  assert.deepEqual(t, { ok: true, args: { chartNo: '1234', name: '홍길동', appointmentId: 'a1', visitId: 'v1' }, needsConfirm: false, message: '' });
  const n = L.chartTarget({ chartNo: '', name: '김신규', apptId: 'a2' });
  assert.ok(n.ok && n.needsConfirm && n.message.includes('차트번호 없음'));
  assert.equal(L.chartTarget({}).ok, false);
  assert.equal(L.chartTarget(null).ok, false);
});

// ── 화면 하네스 (가짜 Firestore) ─────────────────────────────
const SRC = fs.readFileSync(path.join(ROOT, 'consult-board-tab.js'), 'utf8');
const LIBSRC = fs.readFileSync(path.join(ROOT, 'consult-board-lib.js'), 'utf8');
const CCLSRC = fs.readFileSync(path.join(ROOT, 'consult-chart-lib.js'), 'utf8');

function fakeDb(seed) {
  const store = JSON.parse(JSON.stringify(seed || {}));
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const col = (name) => ({
    doc: (id) => ({ id, path: name + '/' + id,
      update: async (patch) => { const k = name + '/' + id; if (!store[k]) throw new Error('not-found'); store[k] = { ...store[k], ...clone(patch) }; } }),
    where: () => ({ onSnapshot: () => () => {} })
  });
  return {
    store, collection: col,
    async runTransaction(fn) {
      const writes = [];
      const tx = {
        async get(ref) { if (writes.length) throw new Error('read after write'); const d = store[ref.path]; return { exists: !!d, data: () => (d ? clone(d) : undefined) }; },
        set(ref, data) { writes.push(['set', ref, clone(data)]); },
        update(ref, data) { writes.push(['update', ref, clone(data)]); }
      };
      const r = await fn(tx);
      for (const [op, ref, data] of writes) {
        if (op === 'set') store[ref.path] = data;
        else { if (!store[ref.path]) throw new Error('not-found'); store[ref.path] = { ...store[ref.path], ...data }; }
      }
      return r;
    }
  };
}
function load(seed, globals) {
  const db = fakeDb(seed);
  const alerts = [];
  const ctx = {
    console: { warn() {}, log() {} }, alert: (m) => alerts.push(m), confirm: () => true,
    setInterval: () => 0, clearInterval() {}, setTimeout,
    document: { getElementById: () => null, head: { appendChild() {} }, createElement: () => ({}), addEventListener() {} },
    Date, JSON, Math, Object, Array, String, Number, Promise, Error, isNaN, isFinite,
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(CCLSRC, ctx);
  vm.runInContext(LIBSRC, ctx);
  ctx.__db = db;
  vm.runInContext('var db = __db; var currentUser = {name:"데스크", email:"desk@example.com"}; var isBizAdmin = false; var isAdminHigh = false; var canCrm = true;'
    + 'function _uiConfirm(){ return Promise.resolve(true); } function _chartCanEdit(s){ return ' + (globals && globals.chartRole === 'staff' ? 's==="staff"' : 'true') + '; }'
    + (globals && globals.noEdit ? 'canCrm = false;' : ''), ctx);
  vm.runInContext(SRC, ctx);
  const T = ctx.ConsultBoardTab;
  const sync = () => {   // 구독 대신 store → 화면 상태
    T._state.date = D;
    T._state.appts = Object.entries(db.store).filter(([k]) => k.startsWith('appointments/')).map(([k, v]) => ({ ...v, id: k.split('/')[1] }));
    T._state.visits = Object.entries(db.store).filter(([k]) => k.startsWith('visits/')).map(([k, v]) => ({ ...v, id: k.split('/')[1] }));
  };
  sync();
  return { T, db, alerts, store: db.store, sync, ctx };
}

test('화면 구조: 마운트 · 모바일 격리 · 옛 컬렉션/원번호 사용 금지', () => {
  for (const m of ['window.ConsultBoardTab', 'consultBoardBody', 'cbStyle', '@media (max-width:767.98px)', "collection('appointments')", "collection('visits')",
    "where('date', '==', date)", "showTop('consultChart')", 'cc.open(t.args)', 'runTransaction']) assert.ok(SRC.includes(m), '마커 없음: ' + m);
  assert.ok(!/\.phone\b(?!Masked)/.test(SRC), '원번호(phone) 표시 금지');
  assert.ok(!/collection\(['"](bookings|consultBoard|deskBoard)['"]\)/.test(SRC), '새 컬렉션 금지');
  const media = SRC.slice(SRC.indexOf('@media'));
  assert.ok(media.includes('--tap-min'));
});

test('접수 트랜잭션: 예약 arrived + 방문 생성(결정적 ID) · 두 번 눌러도 1건', async () => {
  const { T, store, sync, alerts } = load({ 'appointments/a1': appt({ id: undefined }) });
  await T._ops.arrive('a1');
  assert.deepEqual(alerts, []);
  assert.equal(store['appointments/a1'].status, 'arrived');
  assert.equal(store['appointments/a1'].visitId, 'desk_20991222_c1234');
  const v = store['visits/desk_20991222_c1234'];
  assert.equal(v.deskStatus, 'waiting'); assert.equal(v.status, 'draft'); assert.equal(v.appointmentId, 'a1');
  sync();
  await T._ops.arrive('a1');   // 이미 arrived — 연결만
  assert.equal(Object.keys(store).filter(k => k.startsWith('visits/')).length, 1);
  assert.equal(store['appointments/a1'].history.length, 1);
});

test('접수: 같은 차트번호 방문이 이미 있으면 새로 만들지 않고 연결 · 확정 전 예약은 거부', async () => {
  const { T, store, alerts } = load({
    'appointments/a1': appt({}), 'appointments/a2': appt({ id: 'a2', status: 'deposit_waiting', chartNo: '55' }),
    'visits/auto9': visit({ id: undefined, chartNo: '1234' })
  });
  await T._ops.arrive('a1');
  assert.equal(store['appointments/a1'].visitId, 'auto9');
  assert.equal(store['visits/auto9'].deskStatus, 'waiting');
  assert.equal(Object.keys(store).filter(k => k.startsWith('visits/')).length, 1);
  await T._ops.arrive('a2');
  assert.equal(store['appointments/a2'].status, 'deposit_waiting');
  assert.ok(alerts.at(-1).includes('확정된 예약만'));
});

test('진행 전환 · 수납 전환(권한) · 단가 미입력 차단', async () => {
  const seed = { 'visits/v1': visit({ id: undefined, deskStatus: 'waiting', arrivedAt: 'x', consultSection: { confirmedOrders: [order(60000)] } }),
    'visits/v2': visit({ id: undefined, chartNo: '2', deskStatus: 'waiting', consultSection: { confirmedOrders: [order(null, { pricePending: true, unitPrice: null })] } }) };
  const { T, store, alerts } = load(seed);
  await T._ops.setDesk('v1', 'anesthesia');
  assert.equal(store['visits/v1'].deskStatus, 'anesthesia');
  assert.equal(store['visits/v1'].deskUpdatedBy, '데스크');
  await T._ops.setPay('v1', 'waiting');
  assert.equal(store['visits/v1'].payment.status, 'waiting');
  await T._ops.setPay('v1', 'paid');
  assert.equal(store['visits/v1'].payment.paid, 60000);
  await T._ops.setPay('v2', 'paid');
  assert.ok(!store['visits/v2'].payment);
  assert.ok(alerts.at(-1).includes('가격 확인'));
  // 직원(staff) 역할은 수납 전환 불가
  const s = load(seed, { chartRole: 'staff' });
  await s.T._ops.setPay('v1', 'waiting');
  assert.ok(!s.store['visits/v1'].payment);
  assert.ok(s.alerts.at(-1).includes('원장·상담 권한'));
  // 예약판 편집 권한 없음 → 진행 전환 불가
  const n = load(seed, { noEdit: true });
  await n.T._ops.setDesk('v1', 'procedure');
  assert.equal(n.store['visits/v1'].deskStatus, 'waiting');
});

test('카드 → 상담 차트: showTop 후 open(chartNo·name·appointmentId·visitId) · 라우터 차단이면 안 엶 · 차트번호 없음은 확인', async () => {
  const { T, ctx } = load({ 'appointments/a1': appt({ status: 'arrived', visitId: 'v1' }), 'visits/v1': visit({ id: undefined, appointmentId: 'a1', deskStatus: 'waiting' }),
    'appointments/a2': appt({ id: 'a2', chartNo: '', name: '김신규', start: '15:00' }) });
  const opened = [], routes = [];
  let routed = true;
  ctx.showTop = async (v) => { routes.push(v); return routed; };
  ctx.ConsultChartTab = { open: (a) => opened.push(JSON.parse(JSON.stringify(a))) };
  await T._ops.openChart('v:v1');
  assert.deepEqual(routes, ['consultChart']);
  assert.deepEqual(opened, [{ chartNo: '1234', name: '홍길동', appointmentId: 'a1', visitId: 'v1' }]);
  routed = false;
  await T._ops.openChart('v:v1');
  assert.equal(opened.length, 1, '라우터가 막으면(개인계정) 열지 않음');
  routed = true;
  await T._ops.openChart('a:a2');   // _uiConfirm → true
  assert.deepEqual(opened.at(-1), { chartNo: '', name: '김신규', appointmentId: 'a2' });
});

test('counterMatch: 카운터 탭 → 열·묶음 필터 (예약·접수 대기·상담/마취·수납대기·수납완료) · 빈 키는 전부', () => {
  const b = L.buildBoard({ date: D, appointments: [appt({ id: 'r1' })], visits: [
    visit({ id: 'w', chartNo: '1', deskStatus: 'waiting' }), visit({ id: 'c', chartNo: '2', deskStatus: 'consulting' }),
    visit({ id: 'an', chartNo: '3', deskStatus: 'anesthesia' }), visit({ id: 'p', chartNo: '4', deskStatus: 'procedure' }),
    visit({ id: 'pw', chartNo: '5', deskStatus: 'procedure', payment: { status: 'waiting', amountDue: 1000 } }),
    visit({ id: 'pd', chartNo: '6', deskStatus: 'procedure', payment: { status: 'paid', amountDue: 1000, paid: 1000 } })] });
  const all = b.reserve.concat(b.progress, b.payWaiting, b.paid);
  const pick = (k) => all.filter((it) => L.counterMatch(it, k)).map((it) => it.key).sort();
  assert.deepEqual(pick('reserve'), ['a:r1']);
  assert.deepEqual(pick('received'), ['v:w']);
  assert.deepEqual(pick('inCare'), ['v:an', 'v:c']);
  assert.deepEqual(pick('payWaiting'), ['v:pw']);
  assert.deepEqual(pick('paid'), ['v:pd']);
  assert.equal(pick('').length, all.length);
  // 카운터 숫자 = 필터 결과 건수
  for (const c of L.COUNTERS) assert.equal(pick(c.key).length, b.counts[c.key], c.key);
  assert.equal(L.counterCol('inCare'), 'progress');
  assert.equal(L.counterCol('paid'), 'pay');
  assert.equal(L.counterCol('x'), '');
});

test('화면 렌더: phoneMasked 만 표시 · 카운터 탭 → 필터·열 포커스 · 다시 누르면 해제', () => {
  const els = {};
  let handler = null;
  const el = (id) => (els[id] ||= { id, innerHTML: '', textContent: '', offsetParent: {}, contains: () => true, scrollIntoView() {},
    addEventListener: (_, fn) => { if (id === 'consultBoardBody') handler = fn; } });
  const { T, ctx, sync } = load({
    'appointments/a1': appt({ phone: '01012345678' }),
    'visits/v1': visit({ id: undefined, chartNo: '9', patientName: '이상담', deskStatus: 'consulting', arrivedAt: '2099-12-22T01:00:00Z' }),
    'visits/v2': visit({ id: undefined, chartNo: '8', patientName: '박대기', deskStatus: 'waiting', arrivedAt: '2099-12-22T01:10:00Z' })
  });
  // 마운트 전엔 #cbCols 없음 → open() 이 본문을 그리고 클릭 핸들러를 붙인다
  ctx.document.getElementById = (id) => (id === 'cbCols' && !el('consultBoardBody').innerHTML) ? null : el(id);
  ctx.innerWidth = 390;
  T.open();
  sync(); T._render();
  assert.equal(typeof handler, 'function', '클릭 핸들러');
  const html = () => els.cbCols.innerHTML;
  assert.ok(html().includes('010-****-0000'));
  assert.ok(!html().includes('01012345678'), '원번호 표시 금지');
  assert.ok(html().includes('이상담') && html().includes('박대기'));
  assert.ok(html().includes('접수 10:00'), '도착·접수 시각');
  const tap = (attrs) => handler({ target: { closest: () => ({ getAttribute: (k) => attrs[k] ?? null }) } });
  tap({ 'data-act': 'counter', 'data-counter': 'inCare', 'data-col': 'progress' });
  assert.equal(T._state.counter, 'inCare');
  assert.equal(T._state.col, 'progress');
  assert.ok(html().includes('이상담'));
  assert.ok(!html().includes('박대기'), '대기 카드는 상담/마취 필터에서 빠짐');
  assert.ok(els.cbCf.innerHTML.includes('필터 해제'));
  assert.ok(els.cbCounters.innerHTML.includes('cb-cnt on'));
  tap({ 'data-act': 'counter', 'data-counter': 'inCare' });
  assert.equal(T._state.counter, '');
  assert.ok(html().includes('박대기'));
  assert.equal(els.cbCf.innerHTML, '');
  tap({ 'data-act': 'counter', 'data-counter': 'paid' });
  assert.equal(T._state.col, 'pay');
});
