/**
 * booking-board-tab.js 구조·트랜잭션 테스트 — 📅 자체 예약판 Phase 1-A 2/3 (2026-12-21)
 *   실행: node --test test/booking
 *   화면 DOM 은 없고(마운트 안 함), 가짜 Firestore(메모리)로 slotLocks 트랜잭션만 확인한다.
 *   (예시 이름·번호는 모두 가짜)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'booking-board-tab.js'), 'utf8');
const LIB = fs.readFileSync(path.join(ROOT, 'booking-lib.js'), 'utf8');

// ── 가짜 Firestore(compat 모양) ──────────────────────────────
function fakeDb() {
  const store = {};                         // 'col/id' → data
  let seq = 0;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const col = (name) => ({
    doc: (id) => ({ id: id || ('auto' + (++seq)), path: name + '/' + (id || ('auto' + seq)), _col: name,
      update: async (patch) => { const k = name + '/' + id; if (!store[k]) throw new Error('not-found'); store[k] = { ...store[k], ...clone(patch) }; } }),
    where: (f, op, v) => ({
      get: async () => ({ docs: Object.keys(store).filter(k => k.startsWith(name + '/') && store[k][f] === v)
        .map(k => ({ id: k.slice(name.length + 1), data: () => clone(store[k]) })) }),
      onSnapshot: () => () => {}
    })
  });
  const db = {
    store,
    collection: col,
    async runTransaction(fn) {
      const writes = [];
      const tx = {
        async get(ref) {
          if (writes.length) throw new Error('read after write');
          const d = store[ref.path];
          return { exists: !!d, data: () => (d ? clone(d) : undefined) };
        },
        set(ref, data) { writes.push(['set', ref, clone(data)]); },
        update(ref, data) { writes.push(['update', ref, clone(data)]); },
        delete(ref) { writes.push(['delete', ref]); }
      };
      const r = await fn(tx);
      for (const [op, ref, data] of writes) {
        if (op === 'set' && ref._col === 'slotLocks' && store[ref.path]) throw new Error('permission-denied(slotLocks update)');
        if (op === 'set') store[ref.path] = data;
        else if (op === 'update') { if (!store[ref.path]) throw new Error('not-found'); store[ref.path] = { ...store[ref.path], ...data }; }
        else delete store[ref.path];
      }
      return r;
    }
  };
  return db;
}

function load() {
  const db = fakeDb();
  const alerts = [];
  const ctx = {
    console: { warn() {}, log() {} },
    alert: (m) => alerts.push(m),
    setInterval: () => 0, setTimeout,
    document: { getElementById: () => null, head: { appendChild() {} }, createElement: () => ({}), addEventListener() {}, activeElement: null },
    Date, JSON, Math, Object, Array, String, Number, Promise, Error, isNaN, isFinite,
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(LIB, ctx);
  // staff.html 최상위 let 전역 흉내
  vm.runInContext('var db = __db; var currentUser = {name:"테스트직원", email:"t@example.com"}; var isBizAdmin = true; var isAdminHigh = false; var canCrm = false;', Object.assign(ctx, { __db: db }));
  vm.runInContext(SRC, ctx);
  return { B: ctx.BookingBoardTab, db, alerts, store: db.store };
}

const D = '2099-12-22';   // 미래 화요일 — 지난 슬롯 판정에 안 걸리게
const appts = (store) => Object.entries(store).filter(([k]) => k.startsWith('appointments/')).map(([k, v]) => ({ id: k.split('/')[1], ...v }));
const locks = (store) => Object.entries(store).filter(([k]) => k.startsWith('slotLocks/')).map(([k, v]) => ({ id: k.split('/')[1], ...v }));

function fillForm(B, o) {
  Object.assign(B._state.form, { mode: 'new', date: D, track: 'yoo', start: '10:00', name: '홍길동', phone: '010-0000-0000',
    treatment: '토닝', depositRequired: false, undecided: false, channel: 'desk', saving: false }, o);
}

test('구조: export · 마운트 지점 · 핵심 마커', () => {
  for (const m of ['window.BookingBoardTab', 'bookingBoardBody', "'[booking-board] #bookingBoardBody 없음'", 'slotLocks', 'runTransaction',
    'ConsultChartTab', 'cc.open({ chartNo', '상담 차트 열기', '@media (max-width:767.98px)', 'bbStyle', "collection('appointments')", "doc('bookingConfig')"]) {
    assert.ok(SRC.includes(m), '마커 없음: ' + m);
  }
  assert.ok(!/collection\(['"]bookings['"]\)/.test(SRC), '옛 bookings 사용 금지');
  assert.ok(!/console\.(warn|log)\([^)]*\b(a|cur|f)\.(name|phone)\b/.test(SRC), '로그에 이름·전화 금지');
  const { B } = load();
  assert.equal(typeof B.open, 'function');
  assert.equal(B._state.trackFilter, 'all');
});

test('새 예약: 잠금 확보 + 같은 슬롯 두 번째는 거부', async () => {
  const { B, store, alerts } = load();
  fillForm(B, {});
  await B._tx.createAppt();
  let list = appts(store);
  assert.equal(list.length, 1);
  assert.equal(list[0].status, 'confirmed');
  assert.equal(list[0].phone, '01000000000');
  assert.equal(list[0].phoneMasked, '010-****-0000');
  assert.equal(list[0].lockId, 'yoo_20991222_1000_1');
  assert.deepEqual(locks(store).map(l => [l.id, l.appointmentId]), [['yoo_20991222_1000_1', list[0].id]]);

  fillForm(B, { name: '김철수' });
  await B._tx.createAppt();
  assert.equal(appts(store).length, 1, '두 번째는 저장 안 됨');
  assert.match(alerts.at(-1), /이미 예약이 있습니다/);

  fillForm(B, { name: '이영희', treatment: '파인샷', depositRequired: true, start: '10:30' });
  await B._tx.createAppt();
  const dep = appts(store).find(a => a.start === '10:30');
  assert.equal(dep.status, 'deposit_waiting');
  assert.equal(dep.depositAmount, 110000);
});

test('취소하면 잠금 해제 → 다른 예약이 잡고, 되돌리기는 거부', async () => {
  const { B, store, alerts } = load();
  fillForm(B, {});
  await B._tx.createAppt();
  const a = appts(store)[0];
  assert.equal(await B._tx.changeStatus(a.id, 'cancelled', '환자 요청'), true);
  let cur = appts(store)[0];
  assert.equal(cur.status, 'cancelled');
  assert.equal(cur.lockId, '');
  assert.equal(cur.cancelReason, '환자 요청');
  assert.equal(locks(store).length, 0);
  assert.equal(cur.history.at(-1).from, 'confirmed');

  fillForm(B, { name: '박민수' });
  await B._tx.createAppt();
  assert.equal(locks(store).length, 1);
  assert.equal(await B._tx.changeStatus(a.id, 'confirmed', '되돌리기'), false);
  assert.match(alerts.at(-1), /이미 예약이 있습니다/);
  assert.equal(appts(store).find(x => x.id === a.id).status, 'cancelled');
});

test('점유 상태끼리(확정→내원)는 같은 잠금 유지, 완료는 해제', async () => {
  const { B, store } = load();
  fillForm(B, {});
  await B._tx.createAppt();
  const id = appts(store)[0].id;
  await B._tx.changeStatus(id, 'arrived');
  assert.equal(appts(store)[0].lockId, 'yoo_20991222_1000_1');
  assert.equal(locks(store).length, 1);
  await B._tx.changeStatus(id, 'done');
  assert.equal(locks(store).length, 0);
  assert.equal(appts(store)[0].history.length, 3);
});

test('예약대기(시간 미정) → 예약 잡기 · 시간 변경', async () => {
  const { B, store } = load();
  fillForm(B, { undecided: true, start: '' });
  await B._tx.createAppt();
  let a = appts(store)[0];
  assert.equal(a.status, 'requested');
  assert.equal(a.start, '');
  assert.equal(locks(store).length, 0);

  assert.equal(await B._tx.assignSlot(a.id, D, 'kim', '14:00'), true);
  a = appts(store)[0];
  assert.equal(a.status, 'confirmed');
  assert.equal(a.track, 'kim');
  assert.equal(a.end, '14:30');
  assert.deepEqual(locks(store).map(l => l.id), ['kim_20991222_1400_1']);

  assert.equal(await B._tx.moveAppt(a.id, D, '15:00'), true);
  a = appts(store)[0];
  assert.equal(a.start, '15:00');
  assert.deepEqual(locks(store).map(l => l.id), ['kim_20991222_1500_1']);
  assert.match(a.history.at(-1).note, /시간 변경: 12-22 14:00 → 12-22 15:00/);
});

test('렌더 스모크: 그리드·모바일·요약·드로어·폼이 예외 없이 그려진다', async () => {
  const els = {};
  const mk = (id) => (els[id] = els[id] || { id, innerHTML: '', value: '', offsetParent: {}, checked: false, disabled: false,
    _h: {}, addEventListener(t, h) { this._h[t] = h; }, getAttribute: (k) => (k === 'data-id' ? els[id]._dataId : null), contains: () => true });
  mk('bookingBoardBody');
  const db = fakeDb();
  const sample = [
    { id: 'a1', date: D, track: 'yoo', start: '10:00', status: 'confirmed', name: '홍길동', treatment: '토닝', channel: 'naver', deposit: { matched: true }, history: [],
      callback: { status: 'pending', requestedAt: '2026-12-22T13:00:00.000Z', requestedByName: '데스크' },
      callbackLogs: [{ at: '2026-12-22T13:00:00.000Z', byName: '데스크', status: 'pending', memo: '<i>원래 12/24</i>' }, { at: '2026-12-22T13:05:00.000Z', byName: '데스크', status: 'no_answer', memo: '' }] },
    { id: 'a2', date: D, track: 'kim', start: '09:00', status: 'cancelled', name: '김철수', treatment: '<b>x</b>', channel: 'desk', history: [] },
    { id: 'a3', date: D, track: 'care', start: '', status: 'requested', name: '이영희', channel: 'talktalk', history: [] },
    { id: 'a4', date: D, track: 'yoo', start: '20:00', status: 'confirmed', name: '박민수', channel: 'phone070', history: [] }
  ];
  db.collection = ((orig) => (name) => {
    const c = orig(name);
    if (name === 'appointments') c.where = () => ({ onSnapshot: (ok) => { ok({ docs: sample.map(s => ({ id: s.id, data: () => s })) }); return () => {}; }, get: async () => ({ docs: [] }) });
    if (name === 'settings') c.doc = () => ({ get: async () => ({ exists: false }) });
    return c;
  })(db.collection);
  const ctx = {
    console: { warn() {}, log() {} }, alert() {}, setInterval: () => 0, setTimeout,
    document: {
      getElementById: (id) => {
        if (id === 'bookingBoardBody' || id === 'bbStyle') return id === 'bbStyle' ? null : els[id];
        if (/^(bbRoot|bbMain|bbOverlay)$/.test(id)) return mk(id);
        if (/^(bbDrawer|bbForm)$/.test(id)) return els.bbOverlay && els.bbOverlay.innerHTML.includes('id="' + id + '"') ? mk(id) : null;
        return mk(id);
      },
      head: { appendChild() {} }, createElement: () => ({}), addEventListener() {}, activeElement: null
    },
    Date, JSON, Math, Object, Array, String, Number, Promise, Error, isNaN, isFinite
  };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.__db = db;
  vm.createContext(ctx);
  vm.runInContext(LIB, ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'booking-callback-lib.js'), 'utf8'), ctx);
  vm.runInContext('var db = __db; var currentUser = {name:"테스트직원", email:"t@example.com"}; var isBizAdmin = false; var isAdminHigh = false; var canCrm = true;', ctx);
  vm.runInContext(SRC, ctx);
  const B = ctx.BookingBoardTab;
  B._state.date = D;
  await B.open();
  const main = els.bbMain.innerHTML;
  assert.match(main, /bb-grid/);
  assert.match(main, /유경훈<small>· 4466706/);
  assert.match(main, /data-act="plus"/);
  assert.match(main, /bb-chip bb-st-confirmed/);
  assert.match(main, /💰/);
  assert.match(main, /bb-chip bb-st-cancelled off/);
  assert.match(main, /&lt;b&gt;x&lt;\/b&gt;/, '이스케이프');
  assert.match(main, /예약대기\(슬롯 미점유\) 1건/);
  assert.match(main, /시간표 밖 예약 1건/);
  assert.match(main, /bb-mobile/);
  assert.match(main, /\+ 새 예약/);

  const click = (attrs) => els.bbRoot._h.click({ target: { closest: () => ({ getAttribute: (k) => attrs[k] ?? null }) } });
  click({ 'data-act': 'openAppt', 'data-id': 'a1' });
  await new Promise(r => setTimeout(r, 0));
  assert.match(els.bbOverlay.innerHTML, /bb-drawer/);
  assert.match(els.bbDrBody.innerHTML, /상담 차트 열기/);
  assert.match(els.bbDrBody.innerHTML, /data-to="arrived"/);
  assert.match(els.bbDrBody.innerHTML, /시간 변경/);
  assert.match(main, /bb-cb[^"]*" title="재예약 콜백: 요청대기">📞 요청대기/, '칩 콜백 배지');
  assert.match(main, /📞 콜백 진행<\/span> <b>1/);
  assert.match(els.bbOverlay.innerHTML, /bbCbBox/);
  assert.match(els.bbOverlay.innerHTML, /편하신 다른 시간으로 먼저 도와드리려 연락드렸습니다/);
  assert.match(els.bbOverlay.innerHTML, /주민등록번호·증상·병력/);
  assert.match(els.bbCbHead.innerHTML, /📞 요청대기/);
  assert.match(els.bbCbActs.innerHTML, /data-cbsel="a1"/);
  assert.match(els.bbCbActs.innerHTML, /<option value="changed" selected>통화완료\(변경희망\)/);
  assert.match(els.bbCbLogs.innerHTML, /통화 로그 2건/);
  assert.ok(els.bbCbLogs.innerHTML.indexOf('부재중') < els.bbCbLogs.innerHTML.indexOf('요청대기'), '최신순');
  assert.match(els.bbCbLogs.innerHTML, /&lt;i&gt;원래 12\/24/, '메모 이스케이프');
  click({ 'data-act': 'close' });
  click({ 'data-act': 'plus', 'data-track': 'kim', 'data-start': '14:00' });
  assert.match(els.bbOverlay.innerHTML, /bb-form/);
  assert.match(els.bbOverlay.innerHTML, /inputmode="numeric"/);
  assert.match(els.bbFormSlots.innerHTML, /bb-slot on" data-act="pickSlot" data-v="14:00"/);
  assert.match(els.bbFormFoot.innerHTML, /예약 저장/);
});

// ── 📞 재예약 콜백 요청 · 통화 결과 로그 (2026-12-22) ──────────────────
const CBSRC = fs.readFileSync(path.join(ROOT, 'booking-callback-lib.js'), 'utf8');
const CBL = (() => { const c = {}; c.window = c; vm.createContext(c); vm.runInContext(CBSRC, c); return c.BookingCallbackLib; })();
const CTX = (n) => ({ now: '2026-12-22T13:0' + n + ':00.000Z', email: 'Desk@Example.com', name: '데스크' });

test('콜백: 상태 5종·라벨·허용 전이', () => {
  assert.deepEqual(Array.from(CBL.STATUSES), ['pending', 'changed', 'no_answer', 'hold', 'closed']);
  assert.deepEqual(Array.from(CBL.STATUSES.map(CBL.label)), ['요청대기', '통화완료(변경희망)', '부재중', '보류', '취소완료']);
  assert.equal(CBL.canTransition('', 'pending'), true);
  assert.equal(CBL.canTransition('', 'changed'), false, '요청 전에는 요청대기만');
  assert.equal(CBL.canTransition('pending', 'no_answer'), true);
  assert.equal(CBL.canTransition('no_answer', 'no_answer'), true, '부재중 재시도 기록');
  assert.equal(CBL.canTransition('changed', 'closed'), true);
  assert.equal(CBL.canTransition('closed', 'changed'), false);
  assert.equal(CBL.canTransition('closed', 'pending'), true, '다시 요청');
  assert.equal(CBL.canTransition('pending', 'confirmed'), false, '예약 status 값은 콜백 상태가 아님');
  assert.deepEqual(Array.from(CBL.nextOptions('closed')), ['pending']);
  assert.equal(CBL.badgeText({ status: 'pending' }), '📞 요청대기');
  assert.equal(CBL.badgeText(null), '');
});

test('콜백: 요청 → 로그 append(입력 불변) · 기존 status/history 보존', () => {
  const appt = { id: 'a1', status: 'requested', history: [{ to: 'requested' }], note: 'x' };
  const p1 = CBL.planCallback(appt, { status: 'pending', memo: ' 12/24 15:00 마감 · 유경훈 ' }, CTX(1));
  assert.equal(p1.ok, true);
  assert.equal(appt.callback, undefined, '입력 불변');
  assert.deepEqual(Object.keys(p1.patch).sort(), ['callback', 'callbackLogs', 'updatedAt', 'updatedBy']);
  assert.equal(p1.patch.callback.status, 'pending');
  assert.equal(p1.patch.callback.requestedBy, 'desk@example.com');
  assert.equal(p1.patch.callback.requestedByName, '데스크');
  assert.equal(p1.patch.callbackLogs.length, 1);
  assert.equal(p1.patch.callbackLogs[0].memo, '12/24 15:00 마감 · 유경훈');
  const a2 = { ...appt, ...p1.patch };
  const p2 = CBL.planCallback(a2, { status: 'changed', memo: '12/29 10:30 변경 희망', nextAt: '2026-12-23T10:00' }, CTX(2));
  assert.equal(p2.ok, true);
  assert.equal(p2.patch.callbackLogs.length, 2);
  assert.equal(p2.patch.callback.requestedAt, p1.patch.callback.requestedAt, '요청 시각 유지');
  assert.equal(p2.patch.callback.updatedAt, CTX(2).now);
  assert.equal(p2.patch.callbackLogs[1].from, 'pending');
  assert.equal(p2.patch.callbackLogs[1].nextAt, '2026-12-23T10:00');
  const a3 = { ...a2, ...p2.patch };
  const newest = CBL.logsNewestFirst(a3);
  assert.equal(newest[0].status, 'changed', '화면은 최신순');
  assert.equal(a3.callbackLogs[0].status, 'pending', '저장은 오래된 순');
  assert.equal(CBL.openCount([a3, appt]), 1);
  const p4 = CBL.planCallback({ ...a3, callback: { ...a3.callback, status: 'closed' } }, { status: 'pending' }, CTX(4));
  assert.equal(p4.patch.callback.requestedAt, CTX(4).now, '취소완료 뒤 다시 요청 = 새 요청');
});

test('콜백: 잘못된 상태·전이·민감정보·길이·일시 형식 거부', () => {
  assert.equal(CBL.planCallback({}, { status: 'changed' }, CTX(1)).code, 'BAD_TRANSITION');
  assert.equal(CBL.planCallback({}, { status: 'cancelled' }, CTX(1)).code, 'BAD_STATUS');
  assert.equal(CBL.planCallback({}, { status: 'pending', memo: '주민 900101-1234567' }, CTX(1)).code, 'SENSITIVE');
  assert.equal(CBL.planCallback({}, { status: 'pending', memo: '9001011234567' }, CTX(1)).code, 'SENSITIVE');
  assert.equal(CBL.planCallback({}, { status: 'pending', memo: '010-1234-5678 · 12/29 10:30' }, CTX(1)).ok, true, '연락처·일시는 허용');
  assert.equal(CBL.planCallback({}, { status: 'pending', memo: 'x'.repeat(301) }, CTX(1)).code, 'MEMO_TOO_LONG');
  assert.equal(CBL.planCallback({}, { status: 'pending', nextAt: '내일' }, CTX(1)).code, 'BAD_NEXT_AT');
});

test('콜백: 안내 문구 기준 문장 · 금지 단어(일방적·취소) 없음 · 민감정보 안내', () => {
  assert.equal(CBL.CALL_SCRIPT, '신청해 주신 시간대에 이미 예약이 차 있어, 편하신 다른 시간으로 먼저 도와드리려 연락드렸습니다.');
  assert.deepEqual(Array.from(CBL.bannedWordsIn(CBL.CALL_SCRIPT)), []);
  assert.deepEqual(Array.from(CBL.bannedWordsIn('일방적으로 취소하기 전에 먼저')), ['일방적', '취소']);
  assert.match(CBL.SENSITIVE_NOTE, /주민등록번호·증상·병력/);
  assert.match(CBL.SENSITIVE_NOTE, /이름·연락처·원래 일시·담당·사유만/);
});

function loadWithCb(flags) {
  const db = fakeDb();
  const ctx = {
    console: { warn() {}, log() {} }, alert: () => {}, setInterval: () => 0, setTimeout,
    document: { getElementById: () => null, head: { appendChild() {} }, createElement: () => ({}), addEventListener() {}, activeElement: null },
    Date, JSON, Math, Object, Array, String, Number, Promise, Error, isNaN, isFinite, __db: db,
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(LIB, ctx);
  vm.runInContext(CBSRC, ctx);
  vm.runInContext('var db = __db; var currentUser = {name:"데스크", email:"Desk@example.com"}; var isBizAdmin = ' + !!flags.biz + '; var isAdminHigh = false; var canCrm = ' + !!flags.crm + ';', ctx);
  vm.runInContext(SRC, ctx);
  return { B: ctx.BookingBoardTab, store: db.store };
}

test('콜백 트랜잭션: 편집 권한자만 · 추가 필드만 쓰고 status·history 그대로', async () => {
  const { B, store } = loadWithCb({ crm: true });
  store['appointments/r1'] = { date: D, status: 'requested', history: [{ to: 'requested', at: 'x' }], name: '가짜환자' };
  assert.equal(await B._tx.saveCallback('r1', 'pending', '12/24 15:00 마감'), true);
  assert.equal(await B._tx.saveCallback('r1', 'no_answer', ''), true);
  assert.equal(await B._tx.saveCallback('r1', 'changed', '12/29 10:30 변경 희망'), true);
  const r = store['appointments/r1'];
  assert.equal(r.status, 'requested');
  assert.equal(r.history.length, 1);
  assert.equal(r.callback.status, 'changed');
  assert.deepEqual(r.callbackLogs.map((l) => l.status), ['pending', 'no_answer', 'changed']);
  assert.equal(r.callbackLogs[0].by, 'desk@example.com');
  assert.equal(await B._tx.saveCallback('r1', 'bogus', ''), false);
  assert.equal(store['appointments/r1'].callbackLogs.length, 3);

  const ro = loadWithCb({});
  ro.store['appointments/r2'] = { date: D, status: 'requested', history: [] };
  assert.equal(await ro.B._tx.saveCallback('r2', 'pending', ''), false, '권한 없으면 저장 안 함');
  assert.equal(ro.store['appointments/r2'].callback, undefined);
});

test('콜백 화면 마커: 드로어 영역·버튼·배지·스크립트 순서·모바일 격리', () => {
  for (const m of ['bbCbBox', "data-act=\"cbRequest\"", '📞 재예약 콜백 요청', '통화 결과 저장', 'data-act="cbCopy"', 'bbCbLogs', 'cbBadge(a)', 'SENSITIVE_NOTE', "'.bb-cbbox .bb-btn{flex:1 1 calc(50% - 8px)}'"]) {
    assert.ok(SRC.includes(m), '마커 없음: ' + m);
  }
  const mq = SRC.indexOf("'@media (max-width:767.98px){'");
  assert.ok(SRC.indexOf('.bb-cbbox .bb-btn') > mq, '모바일 규칙은 미디어쿼리 안');
  assert.ok(!/일방적/.test(SRC), '화면 문구에 일방적 단어 금지');
  const html = fs.readFileSync(path.join(ROOT, 'staff.html'), 'utf8');
  const i1 = html.indexOf('<script src="booking-callback-lib.js'), i2 = html.indexOf('<script src="booking-board-tab.js');
  assert.ok(i1 > 0 && i1 < i2, '콜백 lib 가 예약판 탭보다 먼저');
});

// ── 🔒 네이버 접수(requested) 점유 (2026-12-24) ─────────────────
function seedNaverHold(store, o = {}) {
  const a = { date: D, track: 'yoo', start: '10:00', end: '10:30', status: 'requested', channel: 'naver', name: '홍*동', lockId: 'yoo_20991222_1000_1', history: [], ...o };
  store['appointments/naver_1'] = a;
  if (a.lockId) store['slotLocks/' + a.lockId] = { appointmentId: 'naver_1', date: D, track: a.track, start: a.start, dateKey: D };
  return 'naver_1';
}

test('네이버 접수 점유: 확정 = 같은 잠금 유지 · 취소 = 해제 · 데스크 새 예약은 FULL', async () => {
  const { B, store, alerts } = load();
  const id = seedNaverHold(store);
  fillForm(B, {});
  await B._tx.createAppt();
  assert.match(alerts.at(-1), /이미 예약이 있습니다/, '네이버 접수 슬롯에 겹쳐 넣기 차단');
  assert.equal(appts(store).length, 1);
  assert.equal(await B._tx.changeStatus(id, 'confirmed'), true);
  assert.deepEqual(locks(store).map(l => l.id), ['yoo_20991222_1000_1']);
  assert.equal(await B._tx.changeStatus(id, 'requested', '되돌리기'), true);
  assert.deepEqual(locks(store).map(l => l.id), ['yoo_20991222_1000_1'], '네이버 접수로 되돌려도 점유 유지');
  assert.equal(store['appointments/naver_1'].lockId, 'yoo_20991222_1000_1');
  assert.equal(await B._tx.changeStatus(id, 'cancelled', '고객 취소'), true);
  assert.equal(locks(store).length, 0);
});

test('네이버 접수 점유: [예약 잡기]로 다른 칸 → 옛 잠금 해제 · 데스크 requested 되돌리기는 예전처럼 해제', async () => {
  const { B, store } = load();
  const id = seedNaverHold(store);
  assert.equal(await B._tx.assignSlot(id, D, 'kim', '14:00'), true);
  assert.deepEqual(locks(store).map(l => l.id), ['kim_20991222_1400_1']);
  assert.equal(store['appointments/naver_1'].status, 'confirmed');
  // 트랙 미정(7033917) 네이버 접수 → 잠금 없이 대기, 예약 잡기 때 처음 잠금
  const t = load();
  t.store['appointments/naver_2'] = { date: D, track: '', start: '10:00', status: 'requested', channel: 'naver', lockId: '', history: [] };
  assert.equal(await t.B._tx.assignSlot('naver_2', D, 'skin', '10:00'), true);
  assert.deepEqual(locks(t.store).map(l => l.id), ['skin_20991222_1000_1']);
  // 데스크 채널: 확정 → requested 되돌리기 = 해제(기존 동작)
  const k = load();
  fillForm(k.B, {});
  await k.B._tx.createAppt();
  const did = appts(k.store)[0].id;
  assert.equal(await k.B._tx.changeStatus(did, 'requested', '되돌리기'), true);
  assert.equal(locks(k.store).length, 0);
});
