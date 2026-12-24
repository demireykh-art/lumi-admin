/**
 * 🔒 네이버 접수(requested) 슬롯 점유 (2026-12-24 · 원장님 16:10)
 *   channel 'naver' + requested + 트랙·날짜·시작 있음 → 점유. 다른 채널 requested 는 예전처럼 점유 아님.
 *   공용 상품 7033917(트랙 미정)은 점유 아님 → 데스크가 트랙을 정할 때 잠금. 취소 시 내 잠금만 해제.
 *   실행: node --test test/booking   (가짜 이름·예약번호·2099년)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const B = require('../../booking-lib.js');
const S = require('../../booking-sync-lib.js');
const RS = require('../../resource-scheduler-lib.js');
const L = await import(path.join(ROOT, 'scripts/naver-mail-worker/naver-mail-lib.mjs'));
const CFG = B.normalizeConfig(null);
const TUE = '2099-12-22';
const NOW = '2026-12-24T08:00:00.000Z';
const appt = (o) => ({ id: 'a1', date: TUE, track: 'yoo', start: '10:00', status: 'requested', channel: 'naver', ...o });
const E = (kind, rid = '223456789', o = {}) => Object.assign({
  key: rid + ':' + kind, kind, mailKind: kind, naverReservationId: rid, appointmentId: 'naver_' + rid,
  itemName: '유경훈 원장님', option: '', track: 'yoo', needsTrack: false, date: TUE, start: '10:00', end: '10:30',
  eventAt: '2026-12-24T13:00:00+09:00', customerNameMasked: '홍*동', note: '', messageId: 'm-' + kind + rid
}, o);

test('isNaverHold · isBlockingAppt: 네이버 접수만 점유 · 다른 채널 requested 는 예전 그대로', () => {
  assert.equal(B.isNaverHold(appt()), true);
  assert.equal(B.isBlockingAppt(appt(), CFG), true);
  for (const ch of ['desk', 'phone070', 'talktalk', 'kakao', 'line', 'walkin', '', undefined]) {
    assert.equal(B.isBlockingAppt(appt({ channel: ch }), CFG), false, 'requested · ' + ch);
  }
  assert.equal(B.isBlockingAppt(appt({ track: '' }), CFG), false, '트랙 미정(7033917)');
  assert.equal(B.isBlockingAppt(appt({ start: '' }), CFG), false, '시간 미정');
  assert.equal(B.isBlockingAppt(appt({ date: '' }), CFG), false, '날짜 없음');
  for (const st of ['cancelled', 'done', 'noshow']) assert.equal(B.isBlockingAppt(appt({ status: st }), CFG), false, st);
  for (const st of ['deposit_waiting', 'confirmed', 'arrived']) {
    assert.equal(B.isBlockingAppt(appt({ status: st, channel: 'desk' }), CFG), true, st);
  }
  assert.equal(B.isBlockingAppt(null, CFG), false);
  assert.deepEqual(CFG.blockingStatuses, ['deposit_waiting', 'confirmed', 'arrived'], 'blockingStatuses 공통 설정은 그대로');
  assert.equal(B.isBlockingStatus('requested', CFG), false, '상태만으로는 requested 비점유(공통 규칙 불변)');
});

test('slotsForDay · isSlotAvailable: 네이버 접수 슬롯 = 마감 · 데스크/전화 requested 는 열림', () => {
  const slot = (appts) => B.slotsForDay({ config: CFG, trackId: 'yoo', date: TUE, appointments: appts }).slots.find(s => s.start === '10:00');
  const nv = slot([appt()]);
  assert.equal(nv.full, true); assert.equal(nv.blockingCount, 1);
  assert.equal(B.isSlotAvailable({ config: CFG, trackId: 'yoo', date: TUE, start: '10:00', appointments: [appt()] }).reason, 'full');
  const dk = slot([appt({ channel: 'desk' })]);
  assert.equal(dk.full, false); assert.equal(dk.blockingCount, 0); assert.equal(dk.appointments.length, 1);
  assert.equal(B.isSlotAvailable({ config: CFG, trackId: 'yoo', date: TUE, start: '10:00', appointments: [appt({ channel: 'phone070' })] }).ok, true);
  assert.equal(slot([appt({ track: '' })]).full, false, '트랙 미정 네이버 접수는 yoo 를 막지 않음');
  assert.equal(slot([appt({ status: 'cancelled' })]).full, false);
  // 다른 트랙 열은 영향 없음
  assert.equal(B.slotsForDay({ config: CFG, trackId: 'kim', date: TUE, appointments: [appt()] }).slots.find(s => s.start === '10:00').full, false);
});

test('네이버 슬롯 동기화 · 섀도우 계산기도 같은 기준', () => {
  const r = S.openSlotsForDay({ config: CFG, trackId: 'yoo', date: TUE, appointments: [appt()] });
  assert.ok(r.closed.includes('10:00')); assert.ok(!r.open.includes('10:00'));
  const r2 = S.openSlotsForDay({ config: CFG, trackId: 'yoo', date: TUE, appointments: [appt({ channel: 'desk' })] });
  assert.ok(r2.open.includes('10:00'), '데스크 requested 는 네이버에 계속 열림');
  const DATE = '2026-12-29';
  const EMP = [{ id: 'd1', name: '유경훈', role: 'doctor' }, { id: 'd2', name: '김민정', role: 'doctor' }, { id: 'n1', name: '간호A', role: 'nurse' }];
  const ev = (a) => RS.evaluate({ date: DATE, staff: { employees: EMP, leaveRequests: [] }, appointments: [a], recipeId: 'microincision', start: '10:15', doctor: '김민정' });
  const base = { id: 's', date: DATE, track: 'yoo', start: '10:00', treatment: '미세절개술', status: 'requested' };
  assert.equal(ev({ ...base, channel: 'naver' }).status, '마감', '네이버 접수 = 수술실 점유');
  assert.notEqual(ev({ ...base, channel: 'desk' }).status, '마감', '데스크 requested = 점유 아님(예전 그대로)');
});

test('메일 접수 → 잠금 생성 · 확정 메일은 같은 잠금 유지(중복 없음) · 취소 메일은 내 잠금만 해제', () => {
  const s = L.simulate([E('received', '223456789', { eventAt: '1' }), E('confirmed', '223456789', { eventAt: '2' })], {}, { now: NOW });
  assert.deepEqual(s.plans.map(x => x.plan.to), ['requested', 'confirmed']);
  assert.deepEqual(Object.keys(s.locks), ['yoo_20991222_1000_1']);
  assert.equal(s.docs.naver_223456789.lockId, 'yoo_20991222_1000_1');
  assert.equal(s.plans[1].plan.lock.need, null, '이미 점유 중 + 잠금 있음 → 새로 안 잡음');
  // 접수만 된 상태에서 취소 → 해제. 남의 잠금(다른 슬롯 정원)은 건드리지 않는다
  const c = L.simulate([E('received', '223456780', { eventAt: '1' }), E('cancelled', '223456780', { eventAt: '2' })], {},
    { now: NOW, locks: { kim_20991222_1000_1: { appointmentId: 'desk9' } } });
  assert.equal(c.docs.naver_223456780.status, 'cancelled');
  assert.equal(c.docs.naver_223456780.lockId, '');
  assert.deepEqual(Object.keys(c.locks), ['kim_20991222_1000_1']);
  assert.equal(c.plans[1].plan.lock.release, true);
});

test('변경 메일(같은 날 다른 시간): 옛 접수 잠금 해제 + 새 접수 잠금', () => {
  const evs = [
    E('received', '223456781', { eventAt: '1' }),
    E('cancelled', '223456781', { eventAt: '2', mailKind: 'changed', changeRole: 'old', linkedReservationId: '223456782' }),
    E('received', '223456782', { eventAt: '2', mailKind: 'changed', changeRole: 'new', linkedReservationId: '223456781', start: '14:00', end: '14:30' })
  ];
  const s = L.simulate(evs, {}, { now: NOW });
  assert.equal(s.docs.naver_223456781.status, 'cancelled');
  assert.equal(s.docs.naver_223456782.status, 'requested');
  assert.deepEqual(Object.keys(s.locks), ['yoo_20991222_1400_1']);
  assert.equal(s.locks.yoo_20991222_1400_1.appointmentId, 'naver_223456782');
});

test('7033917 공용 상품(트랙 미정): 접수·확정 모두 잠금 없음 · needsTrack · 예약대기 유지', () => {
  const o = { track: '', needsTrack: true, trackReason: 'shared_item_7033917', itemName: '피부관리' };
  const s = L.simulate([E('received', '223456783', { ...o, eventAt: '1' }), E('confirmed', '223456783', { ...o, eventAt: '2' })], {}, { now: NOW });
  const d = s.docs.naver_223456783;
  assert.equal(d.status, 'requested'); assert.equal(d.track, ''); assert.equal(d.naver.needsTrack, true);
  assert.deepEqual(s.locks, {});
  assert.ok(s.plans.every(x => x.plan.lock.need === null));
  assert.equal(B.isBlockingAppt(d, CFG), false, '어느 트랙도 막지 않음');
  // 취소도 안전(잠금 없음 → 해제할 것 없음)
  const c = L.simulate([E('cancelled', '223456783', { ...o, eventAt: '3' })], s.docs, { now: NOW, locks: {} });
  assert.equal(c.docs.naver_223456783.status, 'cancelled'); assert.deepEqual(c.plans[0].locks.delete, []);
});

test('네이버 접수 슬롯이 이미 찼으면 거절 대신 conflict · 확정 메일 때 잠금 다시 시도', () => {
  const s = L.simulate([E('received', '223456784', { eventAt: '1' })], {}, { now: NOW, locks: { yoo_20991222_1000_1: { appointmentId: 'desk1' } } });
  const d = s.docs.naver_223456784;
  assert.equal(d.status, 'requested'); assert.equal(d.conflict, true); assert.equal(d.lockId, '');
  assert.ok(d.naver.reviewReasons.includes('slot_full'));
  assert.equal(s.locks.yoo_20991222_1000_1.appointmentId, 'desk1', '남의 잠금은 그대로');
  // 데스크 예약이 빠진 뒤 확정 메일 → 이번엔 잠금 확보
  const s2 = L.simulate([E('confirmed', '223456784', { eventAt: '2' })], s.docs, { now: NOW, locks: {} });
  assert.deepEqual(s2.plans[0].plan.lock.need, { track: 'yoo', date: TUE, start: '10:00' });
  assert.equal(s2.docs.naver_223456784.lockId, 'yoo_20991222_1000_1');
});
