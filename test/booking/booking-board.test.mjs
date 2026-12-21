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
    { id: 'a1', date: D, track: 'yoo', start: '10:00', status: 'confirmed', name: '홍길동', treatment: '토닝', channel: 'naver', deposit: { matched: true }, history: [] },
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
  click({ 'data-act': 'close' });
  click({ 'data-act': 'plus', 'data-track': 'kim', 'data-start': '14:00' });
  assert.match(els.bbOverlay.innerHTML, /bb-form/);
  assert.match(els.bbOverlay.innerHTML, /inputmode="numeric"/);
  assert.match(els.bbFormSlots.innerHTML, /bb-slot on" data-act="pickSlot" data-v="14:00"/);
  assert.match(els.bbFormFoot.innerHTML, /예약 저장/);
});
