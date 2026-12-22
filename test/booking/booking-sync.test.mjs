/**
 * booking-sync-lib.js 단위 테스트 — 네이버 예약 슬롯 자동 열고 닫기 Phase 2 · 1단계 (2026-12-22)
 *   실행: node --test test/booking
 *   네이버·Firestore 접속 없음. (예시 이름·번호는 모두 가짜)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const B = require('../../booking-lib.js');
const S = require('../../booking-sync-lib.js');
const CFG = B.normalizeConfig(null);
const TUE = '2099-12-22', WED = '2099-12-23', THU = '2099-12-24', SAT = '2099-12-26', SUN = '2099-12-27';
const BASE = [['09:00', '11:30'], ['14:00', '17:30']];

const day = (o) => S.targetRangesForDay({ config: CFG, trackId: 'yoo', date: TUE, ...o });
const appt = (o) => ({ date: TUE, track: 'yoo', start: '10:00', status: 'confirmed', ...o });

test('slotsToRanges: 연속 구간 · 끝 = 마지막 시작 슬롯 · 단일 슬롯', () => {
  const slots = [...B.expandRange('09:00', '11:30'), ...B.expandRange('14:00', '17:00')];
  assert.deepEqual(S.slotsToRanges(slots), [['09:00', '11:30'], ['14:00', '17:00']]);
  assert.deepEqual(S.slotsToRanges(['10:00']), [['10:00', '10:00']]);
  assert.deepEqual(S.slotsToRanges(['10:30', '9:00', '10:00', '10:00']), [['09:00', '09:00'], ['10:00', '10:30']]);
  assert.deepEqual(S.slotsToRanges([]), []);
  assert.deepEqual(S.rangesToSlots([['09:00', '11:30']]).length, 6);
  assert.deepEqual(S.rangesToSlots([['10:00', '10:00']]), ['10:00']);
  assert.deepEqual(S.rangesToSlots([['11:00', '10:00'], ['x', '1']]), [], '역순·형식 오류는 버림');
});

test('normalizeRanges: 맞닿은 구간 병합 — 스파이크 저장2·저장4 결과와 같음', () => {
  // 저장2: 14:00~17:00 + 17:30~18:00 → 14:00~18:00
  assert.deepEqual(S.normalizeRanges([['09:00', '11:30'], ['14:00', '17:00'], ['17:30', '18:00']]), [['09:00', '11:30'], ['14:00', '18:00']]);
  // 저장4: 09:00~09:30 / 10:00~10:00 / 10:30~11:30 / 14:00~17:00 → 09:00~11:30 / 14:00~17:00
  assert.deepEqual(S.normalizeRanges([['09:00', '09:30'], ['10:00', '10:00'], ['10:30', '11:30'], ['14:00', '17:00']]), [['09:00', '11:30'], ['14:00', '17:00']]);
  // 저장3: 10:00·16:30 닫힘 → 4구간 그대로
  assert.deepEqual(S.normalizeRanges([['17:00', '17:30'], ['09:00', '09:30'], ['14:00', '16:00'], ['10:30', '11:30']]),
    [['09:00', '09:30'], ['10:30', '11:30'], ['14:00', '16:00'], ['17:00', '17:30']]);
  assert.ok(S.rangesEqual([['09:00', '10:00'], ['10:30', '11:30']], [['09:00', '11:30']]));
  assert.ok(!S.rangesEqual([['09:00', '10:00'], ['11:00', '11:30']], [['09:00', '11:30']]));
});

test('기본 운영: 화요일 yoo 예약 없음 → 09:00~11:30 / 14:00~17:30, 목요일 17:00 끝', () => {
  assert.deepEqual(day({}).ranges, BASE);
  assert.deepEqual(day({ date: THU }).ranges, [['09:00', '11:30'], ['14:00', '17:00']]);
  assert.deepEqual(day({ date: SAT }).ranges, [['09:00', '14:00']]);
  assert.deepEqual(S.naverBaseRanges({ config: CFG, trackId: 'kim', date: TUE }), BASE);
});

test('수요일 임시운영(work) · 토요일 연장(open) 템플릿', () => {
  assert.deepEqual(day({ date: WED }).ranges, [], '수요일 기본 휴무');
  assert.equal(day({ date: WED }).dayOpen, false);
  assert.deepEqual(day({ date: WED, sched: { type: 'work' } }).ranges, [['09:00', '11:30'], ['14:00', '17:00']]);
  assert.deepEqual(day({ date: SAT, sched: { type: 'open' } }).ranges, [['09:00', '11:30'], ['14:00', '17:30']]);
});

test('중간 1슬롯 닫기: 10:00 예약 → 09:00~09:30 / 10:30~11:30 / 14:00~17:30', () => {
  const r = day({ appointments: [appt({})] });
  assert.deepEqual(r.ranges, [['09:00', '09:30'], ['10:30', '11:30'], ['14:00', '17:30']]);
  assert.deepEqual(r.closed, ['10:00']);
  const p = S.planNaverSync({ date: TUE, trackId: 'yoo', current: BASE, currentIsTemp: false, target: r.ranges, base: BASE });
  assert.equal(p.action, 'upsert_temp');
  assert.equal(p.naverItemId, '4466706');
  assert.deepEqual(p.diff.close, ['10:00']);
  assert.deepEqual(p.diff.open, []);
  assert.deepEqual(p.ranges, r.ranges);
});

test('연속 2슬롯 닫기 + slotLocks 도 점유로 센다 · 비점유 상태(requested·cancelled)는 안 닫음', () => {
  const r = day({
    appointments: [appt({ start: '14:30' }), appt({ start: '09:00', status: 'cancelled' }), appt({ start: '09:30', status: 'requested' })],
    slotLocks: [{ track: 'yoo', date: TUE, start: '15:00' }, { track: 'kim', date: TUE, start: '16:00' }, { track: 'yoo', date: WED, start: '16:00' }]
  });
  assert.deepEqual(r.closed, ['14:30', '15:00']);
  assert.deepEqual(r.ranges, [['09:00', '11:30'], ['14:00', '14:00'], ['15:30', '17:30']]);
  const p = S.planNaverSync({ date: TUE, trackId: 'yoo', current: BASE, target: r.ranges, base: BASE });
  assert.deepEqual(p.diff.closeRanges, [['14:30', '15:00']]);
});

test('다시 열기: 임시 운영이 남아 있고 목표 = 기본 → delete_temp, 일부만 열면 upsert_temp', () => {
  const cur = [['09:00', '09:30'], ['10:30', '11:30'], ['14:00', '17:30']];
  const p = S.planNaverSync({ date: TUE, trackId: 'yoo', current: cur, currentIsTemp: true, target: BASE, base: BASE });
  assert.equal(p.action, 'delete_temp');
  assert.deepEqual(p.diff.open, ['10:00']);
  assert.deepEqual(p.ranges, []);
  const cur2 = [['09:00', '09:30'], ['11:00', '11:30'], ['14:00', '17:30']];
  const tgt2 = [['09:00', '09:30'], ['10:30', '11:30'], ['14:00', '17:30']];
  const p2 = S.planNaverSync({ date: TUE, trackId: 'yoo', current: cur2, currentIsTemp: true, target: tgt2, base: BASE });
  assert.equal(p2.action, 'upsert_temp');
  assert.deepEqual(p2.diff.open, ['10:30']);
});

test('합쳐짐 비교: 저장 후 네이버가 병합해 보여 줘도 같음(none)', () => {
  const tgt = [['09:00', '09:30'], ['10:00', '10:00'], ['10:30', '11:30'], ['14:00', '17:00']];
  const shown = [['09:00', '11:30'], ['14:00', '17:00']];
  const p = S.planNaverSync({ date: WED, trackId: 'yoo', current: shown, currentIsTemp: true, target: tgt, base: [] });
  assert.equal(p.action, 'none');
  assert.ok(p.diff.same);
});

test('휴무일·운영 밖: 일요일/clinicSchedule closed → 목표 0개, 네이버가 열려 있으면 close_day(실행 안 함)', () => {
  assert.deepEqual(day({ date: SUN }).ranges, []);
  const closed = day({ sched: { type: 'closed', label: '자체휴무' } });
  assert.equal(closed.dayOpen, false);
  const p = S.planNaverSync({ date: TUE, trackId: 'yoo', current: BASE, target: closed.ranges, base: BASE });
  assert.equal(p.action, 'close_day');
  assert.equal(S.planNaverSync({ date: SUN, trackId: 'yoo', current: [], target: [], base: [] }).action, 'none');
  // 운영시간 밖 예약(18:00)은 구간에 영향 없음
  assert.deepEqual(day({ appointments: [appt({ start: '18:00' })] }).ranges, BASE);
  // 전부 예약 → close_day
  const all = B.expandRange('09:00', '14:00').map(s => appt({ date: SAT, start: s }));
  assert.equal(S.planNaverSync({ date: SAT, trackId: 'yoo', current: [['09:00', '14:00']], target: day({ date: SAT, appointments: all }).ranges, base: [['09:00', '14:00']] }).action, 'close_day');
});

test('parseNaverTempList · parsePublicSlots: 스파이크 화면 텍스트', () => {
  const t = '임시 운영 시간\n27.8.18(수) 09:00 ~ 11:30 14:00 ~ 17:00 수정 삭제\n28.2.1(화) 09:00 ~ 09:30 10:30 ~ 11:30 14:00 ~ 16:00 17:00 ~ 17:30 수정';
  const m = S.parseNaverTempList(t);
  assert.deepEqual(Object.keys(m), ['2027-08-18', '2028-02-01']);
  assert.deepEqual(m['2027-08-18'], [['09:00', '11:30'], ['14:00', '17:00']]);
  assert.equal(m['2028-02-01'].length, 4);
  const pub = S.parsePublicSlots('오전 9:00 9:30 10:00 10:30 11:00 11:30 오후 2:00 2:30 3:00 3:30 4:00 4:30 5:00 5:30');
  assert.deepEqual(S.slotsToRanges(pub), BASE);
  assert.deepEqual(S.slotsToRanges(S.parsePublicSlots('9:00 9:30 10:00 10:30 11:00 11:30 2:00 2:30 3:00 3:30 4:00 4:30 5:00 5:30')), BASE);
});

test('큐 문서·안전 가드: 기본 꺼짐 · 항상 dryRun · apply 는 4중 조건', () => {
  assert.deepEqual(S.syncOptions(CFG), { enqueue: false, mode: 'dry_run' });
  assert.deepEqual(CFG.naverSync, { enqueue: false, mode: 'dry_run' });
  assert.deepEqual(B.normalizeConfig({ naverSync: { enqueue: 'true', mode: 'APPLY' } }).naverSync, { enqueue: false, mode: 'dry_run' });
  assert.equal(S.syncQueueId('yoo', TUE), 'yoo_20991222');
  const q = S.buildQueueDoc({ trackId: 'kim', date: TUE, reason: 'create', appointmentId: 'a1' }, { now: 'T', email: 'X@Lumi.test' });
  assert.equal(q.dryRun, true); assert.equal(q.allowApply, false); assert.equal(q.status, 'pending');
  assert.equal(q.naverItemId, '7381072'); assert.equal(q.requestedByEmail, 'x@lumi.test');
  assert.ok(!('name' in q) && !('phone' in q), '환자 정보 없음');
  const applyCfg = B.normalizeConfig({ naverSync: { enqueue: true, mode: 'apply' } });
  const ok = { track: 'yoo', naverItemId: '4466706', dryRun: false, allowApply: true };
  assert.equal(S.canApply({ cliApply: true, config: applyCfg, doc: ok }).ok, true);
  assert.equal(S.canApply({ cliApply: false, config: applyCfg, doc: ok }).ok, false);
  assert.equal(S.canApply({ cliApply: true, config: CFG, doc: ok }).ok, false);
  assert.equal(S.canApply({ cliApply: true, config: applyCfg, doc: q }).ok, false, '클라이언트 큐 문서 그대로는 불가');
  assert.equal(S.canApply({ cliApply: true, config: applyCfg, doc: { ...ok, naverItemId: '9999' } }).ok, false);
  const log = S.buildSyncLog(S.planNaverSync({ date: TUE, trackId: 'yoo', current: BASE, target: BASE, base: BASE }), { now: 'T' });
  assert.equal(log.mode, 'dry_run'); assert.equal(log.applied, false); assert.deepEqual(log.current, ['09:00-11:30', '14:00-17:30']);
  assert.ok(log.current.every(x => typeof x === 'string'), 'Firestore 배열 중첩 없음');
});

// ── 예약판 훅: 플래그 꺼짐 = 큐 문서 없음 / 켜짐 = 같은 트랜잭션에 dryRun 큐 문서 ──
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
function loadBoard(config) {
  const store = {};
  let seq = 0;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const col = (name) => ({ doc: (id) => { const i = id || ('auto' + (++seq)); return { id: i, path: name + '/' + i, _col: name }; } });
  const db = {
    collection: col,
    async runTransaction(fn) {
      const writes = [];
      const tx = {
        async get(ref) { if (writes.length) throw new Error('read after write'); const d = store[ref.path]; return { exists: !!d, data: () => (d ? clone(d) : undefined) }; },
        set(ref, data) { writes.push(['set', ref, clone(data)]); },
        update(ref, data) { writes.push(['update', ref, clone(data)]); },
        delete(ref) { writes.push(['delete', ref]); }
      };
      const r = await fn(tx);
      for (const [op, ref, data] of writes) {
        if (op === 'set') store[ref.path] = data;
        else if (op === 'update') store[ref.path] = { ...store[ref.path], ...data };
        else delete store[ref.path];
      }
      return r;
    }
  };
  const ctx = {
    console: { warn() {}, log() {} }, alert() {}, setInterval: () => 0, setTimeout,
    document: { getElementById: () => null, head: { appendChild() {} }, createElement: () => ({}), addEventListener() {}, activeElement: null },
    Date, JSON, Math, Object, Array, String, Number, Promise, Error, isNaN, isFinite, __db: db
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'booking-lib.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'booking-sync-lib.js'), 'utf8'), ctx);
  vm.runInContext('var db = __db; var currentUser = {name:"테스트직원", email:"t@example.com"}; var isBizAdmin = true; var isAdminHigh = false; var canCrm = false;', ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'booking-board-tab.js'), 'utf8'), ctx);
  const BB = ctx.BookingBoardTab;
  BB._state.config = ctx.BookingLib.normalizeConfig(config);
  return { BB, store };
}
const queue = (store) => Object.entries(store).filter(([k]) => k.startsWith('bookingSyncQueue/'));
function fill(BB, o) {
  Object.assign(BB._state.form, { mode: 'new', date: TUE, track: 'yoo', start: '10:00', name: '홍길동', phone: '010-0000-0000',
    treatment: '토닝', depositRequired: false, undecided: false, channel: 'desk', saving: false }, o);
}

test('예약판 훅: 플래그 기본 꺼짐 → bookingSyncQueue 쓰기 0건', async () => {
  const { BB, store } = loadBoard(null);
  fill(BB, {});
  await BB._tx.createAppt();
  assert.equal(Object.keys(store).filter(k => k.startsWith('appointments/')).length, 1);
  assert.equal(queue(store).length, 0);
});

test('예약판 훅: enqueue 켜면 생성·취소·시간 변경 때 dryRun 큐 문서(환자 정보 없음)', async () => {
  const { BB, store } = loadBoard({ naverSync: { enqueue: true, mode: 'apply' } });
  fill(BB, {});
  await BB._tx.createAppt();
  let q = queue(store);
  assert.equal(q.length, 1);
  assert.equal(q[0][0], 'bookingSyncQueue/yoo_20991222');
  assert.equal(q[0][1].dryRun, true, 'mode apply 여도 클라이언트 큐는 dryRun');
  assert.equal(q[0][1].allowApply, false);
  assert.equal(q[0][1].reason, 'create');
  assert.ok(!JSON.stringify(q[0][1]).includes('홍길동') && !JSON.stringify(q[0][1]).includes('0000'), '이름·전화 없음');
  const apptId = Object.keys(store).find(k => k.startsWith('appointments/')).split('/')[1];
  await BB._tx.moveAppt(apptId, '2099-12-25', '14:00');
  q = queue(store);
  assert.deepEqual(q.map(x => x[0]).sort(), ['bookingSyncQueue/yoo_20991222', 'bookingSyncQueue/yoo_20991225']);
  await BB._tx.changeStatus(apptId, 'cancelled', '');
  assert.equal(store['bookingSyncQueue/yoo_20991225'].reason, 'status:cancelled');
});
