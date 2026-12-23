/**
 * booking-lib.js 단위 테스트 — 통합앱 📅 자체 예약판 Phase 1-A 1/3 (2026-12-21)
 *   실행: node --test test/booking
 *   (예시 이름·번호는 모두 가짜)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const B = require('../../booking-lib.js');
const CFG = B.normalizeConfig(null);
const TUE = '2026-12-22', WED = '2026-12-23', SAT = '2026-12-26', SUN = '2026-12-27';

const slots = (o) => B.slotsForDay({ config: CFG, trackId: 'yoo', ...o });
const appt = (o) => ({ date: TUE, track: 'yoo', start: '10:00', status: 'confirmed', ...o });

test('expandRange: 마지막 시각 포함 · 경계 아님 · 역순', () => {
  assert.deepEqual(B.expandRange('09:00', '11:30'), ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30']);
  assert.equal(B.expandRange('14:00', '17:30').length, 8);
  assert.deepEqual(B.expandRange('09:00', '10:10'), ['09:00', '09:30', '10:00']);
  assert.deepEqual(B.expandRange('11:00', '10:00'), []);
  assert.equal(B.timeRangeOf('10:00'), '10:30');
  assert.equal(B.timeRangeOf('11:30', 60), '12:30');
});

test('날짜 헬퍼: addDays · dowOf · fmtDateKo · minutesOf · hhmmOf · ymd', () => {
  assert.equal(B.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(B.addDays(TUE, -22), '2026-11-30');
  assert.equal(B.dowOf(TUE), 2);
  assert.equal(B.dowOf(SUN), 0);
  assert.equal(B.fmtDateKo(TUE), '2026-12-22(화)');
  assert.equal(B.minutesOf('09:30'), 570);
  assert.equal(B.hhmmOf(570), '09:30');
  assert.equal(B.ymd(new Date(2026, 11, 22)), TUE);
  assert.equal(B.parseYmd('bad'), null);
});

test('slotsForDay: 화요일 yoo 14슬롯(6+8), 일요일 닫힘', () => {
  const r = slots({ date: TUE });
  assert.equal(r.open, true);
  assert.equal(r.slots.length, 14);
  assert.equal(r.slots[0].start, '09:00');
  assert.equal(r.slots[0].end, '09:30');
  assert.equal(r.slots[13].start, '17:30');
  const sun = slots({ date: SUN });
  assert.equal(sun.open, false);
  assert.equal(sun.slots.length, 0);
});

test('수요일: 기본 닫힘 → sched work/open 이면 weekday 템플릿 13슬롯', () => {
  assert.equal(slots({ date: WED }).open, false);
  const w = slots({ date: WED, sched: { type: 'work', label: '진료일' } });
  assert.equal(w.open, true);
  assert.equal(w.slots.length, 13);
  assert.equal(w.slots.at(-1).start, '17:00');
  assert.equal(slots({ date: WED, sched: { type: 'open', label: '대체진료' } }).slots.length, 13);
});

test('토요일: 기본 09:00~14:00 11슬롯, sched open 이면 saturday 템플릿 14슬롯', () => {
  assert.equal(slots({ date: SAT }).slots.length, 11);
  assert.equal(slots({ date: SAT, sched: { type: 'open' } }).slots.length, 14);
});

test('holiday/closed → 슬롯 없음 + label, trackOff 는 그 트랙만, rawSched.hours 우선', () => {
  const h = slots({ date: TUE, sched: { type: 'holiday', label: '임시공휴일' } });
  assert.equal(h.open, false); assert.equal(h.label, '임시공휴일'); assert.equal(h.slots.length, 0);
  const c = slots({ date: TUE, sched: { type: 'closed', label: '병원 자체휴무' } });
  assert.equal(c.open, false); assert.equal(c.offReason, 'closed');

  const raw = { trackOff: ['kim'] };
  assert.equal(B.slotsForDay({ config: CFG, date: TUE, trackId: 'kim', rawSched: raw }).open, false);
  assert.equal(B.slotsForDay({ config: CFG, date: TUE, trackId: 'kim', rawSched: raw }).offReason, 'trackOff');
  assert.equal(slots({ date: TUE, rawSched: raw }).slots.length, 14);

  const hr = slots({ date: TUE, rawSched: { hours: [['10:00', '11:00']] } });
  assert.deepEqual(hr.slots.map(s => s.start), ['10:00', '10:30', '11:00']);
  // 잘못된 hours 는 무시하고 요일 기본
  assert.equal(slots({ date: TUE, rawSched: { hours: [['x', '11:00']] } }).slots.length, 14);
});

test('만석: blocking 상태 수 ≥ capacity → full, 비차단 상태는 full 아님, 슬롯 예약 목록은 상태 무관', () => {
  for (const st of ['deposit_waiting', 'confirmed', 'arrived']) {
    const s = slots({ date: TUE, appointments: [appt({ status: st })] }).slots.find(x => x.start === '10:00');
    assert.equal(s.full, true, st); assert.equal(s.blockingCount, 1);
  }
  const list = ['cancelled', 'noshow', 'done', 'requested'].map((st, i) => appt({ status: st, id: 'a' + i }));
  const s = slots({ date: TUE, appointments: list }).slots.find(x => x.start === '10:00');
  assert.equal(s.full, false);
  assert.equal(s.appointments.length, 4);
  assert.equal(s.appointments[0].status, 'requested');   // STATUS_ORDER 순
  // 다른 트랙·날짜 예약은 섞이지 않음
  const other = slots({ date: TUE, appointments: [appt({ track: 'kim' }), appt({ date: WED })] }).slots.find(x => x.start === '10:00');
  assert.equal(other.appointments.length, 0);
  // capacity 2 → 1건으로는 만석 아님
  const cfg2 = B.normalizeConfig({ tracks: [{ id: 'yoo', capacity: 2 }] });
  const s2 = B.slotsForDay({ config: cfg2, date: TUE, trackId: 'yoo', appointments: [appt()] }).slots.find(x => x.start === '10:00');
  assert.equal(s2.full, false);
});

test('past: 오늘 현재 시각 이전 슬롯 · 지난 날짜 전부 · 미래 없음', () => {
  const r = slots({ date: TUE, now: new Date(2026, 11, 22, 10, 15) });
  assert.equal(r.slots.find(s => s.start === '10:00').past, true);
  assert.equal(r.slots.find(s => s.start === '10:30').past, false);
  assert.ok(slots({ date: TUE, now: '2026-12-23' }).slots.every(s => s.past));
  assert.ok(slots({ date: TUE, now: '2026-12-21' }).slots.every(s => !s.past));
});

test('isSlotAvailable: ok · closed · noSlot · past · full', () => {
  const base = { config: CFG, date: TUE, trackId: 'yoo', now: new Date(2026, 11, 22, 10, 15) };
  assert.deepEqual(B.isSlotAvailable({ ...base, start: '14:00' }), { ok: true, reason: '' });
  assert.equal(B.isSlotAvailable({ ...base, start: '13:00' }).reason, 'noSlot');
  assert.equal(B.isSlotAvailable({ ...base, start: '09:00' }).reason, 'past');
  assert.equal(B.isSlotAvailable({ ...base, start: '14:00', appointments: [appt({ start: '14:00' })] }).reason, 'full');
  assert.equal(B.isSlotAvailable({ ...base, date: SUN, start: '10:00' }).reason, 'closed');
});

test('slotLockId · slotLockIds', () => {
  assert.equal(B.slotLockId('yoo', TUE, '10:00', 1), 'yoo_20261222_1000_1');
  assert.deepEqual(B.slotLockIds('care', TUE, '09:30', 2), ['care_20261222_0930_1', 'care_20261222_0930_2']);
  assert.deepEqual(B.slotLockIds('kim', TUE, '10:00'), ['kim_20261222_1000_1']);
});

test('예약금: 4개 시술 · 공백 정규화 · 일반 시술 false · depositInfo', () => {
  assert.equal(B.requiresDeposit('포다이스반'), true);
  assert.equal(B.requiresDeposit('입술 포다이스 반 상담'), true);
  assert.equal(B.requiresDeposit('파인샷 3회'), true);
  assert.equal(B.requiresDeposit('보톡스'), false);
  assert.equal(B.requiresDeposit(''), false);
  assert.deepEqual(B.depositInfo('피지선증식증'), { required: true, amount: 110000 });
  assert.deepEqual(B.depositInfo('토닝'), { required: false, amount: 0 });
  assert.deepEqual(B.depositInfo('토닝', { deposit: { requiredTreatments: ['토닝'], amount: 50000 } }), { required: true, amount: 50000 });
});

test('전화: normalizePhone · maskPhone', () => {
  assert.equal(B.normalizePhone('010-1234-5678'), '01012345678');
  assert.equal(B.maskPhone('01012345678'), '010-****-5678');
  assert.equal(B.maskPhone('010 1234 5678'), '010-****-5678');
  assert.equal(B.maskPhone('0212345678'), '02-****-5678');
  assert.equal(B.maskPhone(''), '');
});

test('newAppointment: 슬롯+예약금 → deposit_waiting, 슬롯+비대상 → confirmed, 슬롯 없음 → requested', () => {
  const ctx = { now: '2026-12-21T13:00:00.000Z', name: '테스트직원', email: 'desk@lumi.test' };
  const a = B.newAppointment({ date: TUE, start: '10:00', track: 'yoo', name: ' 가나다 ', phone: '010-0000-1234', treatment: '포다이스반' }, ctx);
  assert.equal(a.status, 'deposit_waiting');
  assert.equal(a.end, '10:30');
  assert.equal(a.name, '가나다');
  assert.equal(a.phone, '01000001234');
  assert.equal(a.phoneMasked, '010-****-1234');
  assert.equal(a.depositRequired, true);
  assert.equal(a.depositAmount, 110000);
  assert.deepEqual(a.deposit, { matched: false, depositId: '', matchedAt: null, matchedBy: '' });
  assert.deepEqual(a.sourceRef, { inquiryId: '', crmThreadId: '', naverReservationId: '', depositId: '' });
  assert.equal(a.channel, 'desk');
  assert.equal(a.visitId, ''); assert.equal(a.conflict, false); assert.equal(a.lockId, '');
  assert.deepEqual(a.history, [{ at: ctx.now, by: '테스트직원', email: 'desk@lumi.test', from: '', to: 'deposit_waiting', note: '' }]);
  assert.deepEqual(a.createdBy, { name: '테스트직원', email: 'desk@lumi.test' });
  assert.equal(a.createdAt, ctx.now); assert.equal(a.updatedAt, ctx.now);
  assert.equal('rrn' in a || 'ssn' in a, false);

  const b = B.newAppointment({ date: TUE, start: '14:00', track: 'kim', name: '라마바', phone: '01000005678', treatment: '보톡스', channel: 'naver', sourceRef: { naverReservationId: 'n1' } }, ctx);
  assert.equal(b.status, 'confirmed'); assert.equal(b.depositAmount, 0);
  assert.equal(b.channel, 'naver'); assert.equal(b.sourceRef.naverReservationId, 'n1');

  const c = B.newAppointment({ date: TUE, track: 'care', name: '사아자', phone: '', treatment: '수액', channel: '???' }, ctx);
  assert.equal(c.status, 'requested'); assert.equal(c.end, ''); assert.equal(c.channel, 'desk'); assert.equal(c.phoneMasked, '');

  const d = B.newAppointment({ date: TUE, start: '10:00', track: 'yoo', treatment: '포다이스반', status: 'confirmed', depositRequired: false }, ctx);
  assert.equal(d.status, 'confirmed'); assert.equal(d.depositRequired, false); assert.equal(d.depositAmount, 0);
});

test('statusActions · revertTarget · historyEntry', () => {
  assert.deepEqual(B.statusActions('requested').map(a => a.to), ['confirmed', 'deposit_waiting', 'cancelled']);
  assert.deepEqual(B.statusActions('deposit_waiting').map(a => a.to), ['confirmed', 'cancelled']);
  assert.deepEqual(B.statusActions('confirmed').map(a => a.to), ['arrived', 'noshow', 'cancelled']);
  assert.deepEqual(B.statusActions('arrived').map(a => a.to), ['done']);
  for (const s of ['done', 'cancelled', 'noshow', 'unknown']) assert.deepEqual(B.statusActions(s), []);
  assert.equal(B.statusActions('requested')[0].label, '예약 확정');

  assert.equal(B.revertTarget([]), null);
  assert.equal(B.revertTarget(undefined), null);
  assert.equal(B.revertTarget([{ from: '', to: 'requested' }]), null);
  assert.equal(B.revertTarget([{ from: '', to: 'requested' }, { from: 'requested', to: 'confirmed' }]), 'requested');
  assert.deepEqual(B.historyEntry({ to: 'arrived', from: 'confirmed' }, { now: 'T', name: 'n', email: 'e' }),
    { at: 'T', by: 'n', email: 'e', from: 'confirmed', to: 'arrived', note: '' });
});

test('summaryCounts · STATUS_LABELS · CHANNEL 배지', () => {
  const s = B.summaryCounts([{ status: 'confirmed' }, { status: 'confirmed' }, { status: 'noshow' }, null]);
  assert.equal(s.total, 3); assert.equal(s.confirmed, 2); assert.equal(s.noshow, 1); assert.equal(s.requested, 0);
  assert.deepEqual(Object.keys(B.summaryCounts([])).sort(), ['total', ...B.STATUS_ORDER].sort());
  assert.equal(B.STATUS_LABELS.deposit_waiting, '예약금대기');
  assert.equal(B.STATUS_ORDER.length, 7);
  assert.equal(B.CHANNEL_LABELS.phone070, '070 AI');
  assert.equal(B.CHANNEL_BADGES.naver, 'N');
});

test('inferCategory · doctorNameForTrack · tracksSorted', () => {
  assert.equal(B.inferCategory('피부 검사'), '검사');
  assert.equal(B.inferCategory('백옥 수액'), '수액');
  assert.equal(B.inferCategory('항노화주사'), '수액');
  assert.equal(B.inferCategory('보톡스 100U'), '주사');
  assert.equal(B.inferCategory('필러'), '주사');
  assert.equal(B.inferCategory('포다이스반'), '시술');
  assert.equal(B.doctorNameForTrack('yoo'), '유경훈');
  assert.equal(B.doctorNameForTrack('kim'), '김민정');
  assert.equal(B.doctorNameForTrack('care'), '');
  assert.deepEqual(B.tracksSorted().map(t => t.id), ['yoo', 'kim', 'skin', 'iv', 'care']);
});

test('normalizeConfig: 부분 설정 병합 · 입력 불변 · 기본값 불변', () => {
  const input = { slotMin: 0, tracks: [{ id: 'care', sort: 0, capacity: 2 }], hours: { yoo: { 3: [['09:00', '10:00']], 6: [] } }, blockingStatuses: ['confirmed', 'bogus'], deposit: { amount: 55000 } };
  const snap = JSON.stringify(input);
  const c = B.normalizeConfig(input);
  assert.equal(JSON.stringify(input), snap);
  assert.equal(c.slotMin, 30);
  assert.deepEqual(c.tracks.map(t => t.id), ['care', 'yoo', 'kim', 'skin', 'iv']);
  assert.equal(c.tracks[0].capacity, 2); assert.equal(c.tracks[0].name, '관리·수액(이전)'); assert.equal(c.tracks[0].legacy, true);
  assert.deepEqual(c.hours.yoo[3], [['09:00', '10:00']]);
  assert.deepEqual(c.hours.yoo[6], []);                // 빈 배열 → 그 요일 닫힘
  assert.equal(B.slotsForDay({ config: c, date: '2026-12-26', trackId: 'yoo' }).open, false);
  assert.deepEqual(c.hours.yoo[1], [['09:00', '11:30'], ['14:00', '17:30']]);
  assert.deepEqual(c.hours.kim[6], [['09:00', '14:00']]);
  assert.deepEqual(c.blockingStatuses, ['confirmed']);
  assert.equal(c.deposit.amount, 55000);
  assert.equal(c.deposit.requiredTreatments.length, 4);
  // 정규화 결과 수정이 DEFAULT_CONFIG 에 새지 않음
  c.tracks[0].name = 'x';
  assert.equal(B.DEFAULT_CONFIG.tracks[4].name, '관리·수액(이전)');
  assert.ok(Object.isFrozen(B.DEFAULT_CONFIG));
  // 멱등
  assert.deepEqual(B.normalizeConfig(c), c);
  // 문서 없음
  assert.deepEqual(B.normalizeConfig(undefined).hours.care[4], [['09:00', '11:30'], ['14:00', '17:00']]);
});

test('Firestore 저장 형식: 구간 문자열 · {start,end} 수용, encodeConfigForFirestore 왕복, 배열 중첩 없음', () => {
  const enc = B.encodeConfigForFirestore(null);
  assert.deepEqual(enc.hours.yoo[1], ['09:00-11:30', '14:00-17:30']);
  assert.deepEqual(enc.specialTemplates.saturday, ['09:00-11:30', '14:00-17:30']);
  const nested = (v) => Array.isArray(v) ? v.some(x => Array.isArray(x) || nested(x)) : (v && typeof v === 'object' ? Object.values(v).some(nested) : false);
  assert.equal(nested(enc), false);
  assert.deepEqual(B.normalizeConfig(enc), B.normalizeConfig(null));
  const r = B.slotsForDay({ config: enc, date: TUE, trackId: 'yoo', rawSched: { hours: ['10:00~11:00', { start: '14:00', end: '14:30' }] } });
  assert.deepEqual(r.slots.map(s => s.start), ['10:00', '10:30', '11:00', '14:00', '14:30']);
});
