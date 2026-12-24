/**
 * 예약판 4트랙 + 승인된 연차·반차 근무일 연동 (2026-12-23 · 2/4)
 *   실행: node --test test/booking   (이름·ID 는 가짜)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const B = require('../../booking-lib.js');
const CFG = B.normalizeConfig(null);
const TUE = '2026-12-29', SAT = '2027-01-02';
const EMP = [
  { id: 'd1', name: '유경훈', role: 'doctor' }, { id: 'd2', name: '김민정', role: 'doctor' },
  { id: 's1', name: '피부A', role: 'esthetician' }, { id: 's2', name: '피부B', role: 'esthetician' }, { id: 's3', name: '피부C', role: 'esthetician' },
  { id: 'n1', name: '간호A', role: 'nurse' }, { id: 'n2', name: '간호B', role: 'nurse' },
  { id: 'c1', name: '코디', role: 'coordinator' }
];
const lv = (employeeId, type, status, dates = [TUE], extra = {}) => ({ employeeId, type, status, dates, ...extra });
const day = (trackId, leaveRequests = [], date = TUE, employees = EMP) =>
  B.resolveDayHours({ config: CFG, trackId, date, staff: { employees, leaveRequests } });
const starts = (trackId, leaveRequests, date) => B.slotsForDay({ config: CFG, trackId, date: date || TUE, staff: { employees: EMP, leaveRequests } }).slots.map(s => s.start);

test('4트랙 분리 · 담당 직군', () => {
  assert.deepEqual(B.TRACK_IDS, ['yoo', 'kim', 'skin', 'iv']);
  const by = Object.fromEntries(CFG.tracks.map(t => [t.id, t]));
  assert.equal(by.skin.staffRole, 'esthetician'); assert.equal(by.iv.staffRole, 'nurse');
  assert.equal(by.yoo.staffName, '유경훈'); assert.equal(by.kim.staffName, '김민정');
  assert.equal(by.care.legacy, true);
  assert.equal(B.inferCategory('', 'iv'), '수액'); assert.equal(B.inferCategory('', 'skin'), '관리');
  assert.equal(B.doctorNameForTrack('skin'), '');
});

test('직원 목록 없으면 예전과 같다(staffing 미적용)', () => {
  const r = B.resolveDayHours({ config: CFG, trackId: 'skin', date: TUE });
  assert.equal(r.open, true); assert.equal(r.staffing.applies, false);
});

test('승인된 연차만 닫는다 — pending·rejected 는 열림(pending 은 경고)', () => {
  const all = ['s1', 's2', 's3'];
  assert.equal(day('skin', all.map(id => lv(id, '연차', 'approved'))).offReason, 'noStaff');
  const p = day('skin', all.map(id => lv(id, '연차', 'pending')));
  assert.equal(p.open, true); assert.deepEqual(p.staffing.pendingNames.sort(), ['피부A', '피부B', '피부C']);
  assert.equal(day('skin', all.map(id => lv(id, '연차', 'rejected'))).open, true);
  // 일부만 승인 → 근무자 남아 열림
  assert.equal(day('skin', [lv('s1', '연차', 'approved'), lv('s2', '오프', 'approved')]).open, true);
  // dateStatuses 가 우선
  const ds = lv('n1', '연차', 'pending', [TUE], { dateStatuses: { [TUE]: { status: 'approved' } } });
  assert.equal(day('iv', [ds, lv('n2', '오프', 'approved')]).offReason, 'noStaff');
  assert.equal(day('iv', [lv('n1', '연차', 'approved', [TUE], { dateStatuses: { [TUE]: { status: 'rejected' } } }), lv('n2', '오프', 'approved')]).open, true);
});

test('원장 트랙 — 그 원장 본인의 승인 연차만 반영', () => {
  assert.equal(day('yoo', [lv('d1', '연차', 'approved')]).offReason, 'noStaff');
  assert.equal(day('kim', [lv('d1', '연차', 'approved')]).open, true);
  assert.equal(day('yoo', [lv('d1', '연차', 'pending')]).open, true);
});

test('반차 — 오전은 오전 슬롯만, 오후는 오후 슬롯만 닫는다', () => {
  assert.deepEqual(starts('yoo', [lv('d1', '반차(오전)', 'approved')]), ['14:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00', '17:30']);
  assert.deepEqual(starts('yoo', [lv('d1', '반차(오후)', 'approved')]), ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30']);
  // 토요일 09:00~14:00 → 오후 반차면 13:00·13:30·14:00 이 닫힘
  assert.deepEqual(starts('kim', [lv('d2', '반차(오후)', 'approved', [SAT])], SAT), ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '12:00', '12:30']);
  // 팀: 한 명 오전 반차 + 한 명 오후 반차 → 하루 전체 열림(대체근무)
  assert.equal(starts('iv', [lv('n1', '반차(오전)', 'approved'), lv('n2', '반차(오후)', 'approved')]).length, 14);
  // 팀: 둘 다 오전 반차 → 오후만
  assert.equal(day('iv', [lv('n1', '반차(오전)', 'approved'), lv('n2', '반차(오전)', 'approved')]).halfDay, 'am_off');
  // 반차 + 같은 날 오프 겹침 → 종일
  assert.equal(day('yoo', [lv('d1', '반차(오전)', 'approved'), lv('d1', '오프', 'approved')]).offReason, 'noStaff');
  // 오전/오후 구분 없는 예전 '반차' → 안전하게 종일
  assert.deepEqual(B.leavePart('반차'), { am: true, pm: true });
});

test('근무자 0명 자동 마감 — 미등록·퇴사·비활성·테스트·입사 전 제외', () => {
  assert.equal(day('skin', [], TUE, EMP.filter(e => e.role !== 'esthetician')).offReason, 'noStaff');
  const gone = EMP.map(e => e.role === 'nurse' ? (e.id === 'n1' ? { ...e, resignDate: '2026-12-28' } : { ...e, status: 'inactive' }) : e);
  assert.equal(day('iv', [], TUE, gone).offReason, 'noStaff');
  // 퇴사일 당일은 근무
  assert.equal(day('iv', [], '2026-12-28', gone.map(e => e.id === 'n2' ? { ...e, isTestAccount: true } : e)).open, true);
  assert.equal(day('iv', [], TUE, EMP.map(e => e.role === 'nurse' ? { ...e, joinDate: '2027-01-01' } : e)).offReason, 'noStaff');
  // 병원 휴무가 먼저
  assert.equal(B.resolveDayHours({ config: CFG, trackId: 'skin', date: TUE, sched: { type: 'closed' }, staff: { employees: EMP, leaveRequests: [] } }).offReason, 'closed');
  // 다른 날짜의 연차는 무관
  assert.equal(day('yoo', [lv('d1', '연차', 'approved', ['2026-12-30'])]).open, true);
});

test('예전 care 트랙 — 표시는 되지만 새 예약은 막는다', () => {
  assert.equal(B.resolveDayHours({ config: CFG, trackId: 'care', date: TUE }).open, true);
  const r = B.isSlotAvailable({ config: CFG, trackId: 'care', date: TUE, start: '10:00' });
  assert.equal(r.ok, false); assert.equal(r.offReason, 'legacyTrack');
  assert.equal(B.isSlotAvailable({ config: CFG, trackId: 'skin', date: TUE, start: '10:00' }).ok, true);
  assert.equal(B.isSlotAvailable({ config: CFG, trackId: 'yoo', date: TUE, start: '10:00', staff: { employees: EMP, leaveRequests: [lv('d1', '반차(오전)', 'approved')] } }).reason, 'noSlot');
});

// ── 2026-12-24 실데이터 갭: 운영 employees 에 유경훈 문서가 없어 yoo 트랙이 매일 noStaff ──
//   원장님이 14:17 등록(doc id '유경훈', staffId 'ykh', email highkickyoo@gmail.com) → 코드 변경 없이 데이터로 해소.
//   아래는 같은 일이 다시 생기지 않게 실데이터 모양(테스트 계정 consult_1 포함)으로 고정.
const LIVE_DOCS = [
  { id: '유경훈', name: '유경훈', role: 'doctor', status: 'active', resignDate: '', joinDate: '2020-02-01', isTestAccount: false, staffId: 'ykh', email: 'highkickyoo@gmail.com' },
  { id: '김민정', name: '김민정', role: 'doctor', status: 'active', resignDate: '', joinDate: '2026-02-02', isTestAccount: false },
  { id: 'consult_1', name: 'consult_1', role: 'doctor', status: 'active', resignDate: '', joinDate: '2026-09-15', isTestAccount: true, email: 'consult_1@lumi.local' }
];
const names = (r) => r.staffing.members.map(m => m.name);

test('① ykh(유경훈·doctor·active) 등록 → yoo 트랙 담당 1명·슬롯 열림', () => {
  const r = day('yoo', [], TUE, LIVE_DOCS);
  assert.equal(r.open, true); assert.deepEqual(names(r), ['유경훈']);
  assert.ok(B.slotsForDay({ config: CFG, trackId: 'yoo', date: TUE, staff: { employees: LIVE_DOCS, leaveRequests: [] } }).slots.length > 0);
  // 등록 전(유경훈 문서 없음) 상태 재현 → noStaff
  assert.equal(day('yoo', [], TUE, LIVE_DOCS.filter(e => e.id !== '유경훈')).offReason, 'noStaff');
});

test('② isTestAccount:true 원장은 담당에서 제외 (이름이 같아도)', () => {
  const r = day('yoo', [], TUE, [{ id: 't', name: '유경훈', role: 'doctor', status: 'active', isTestAccount: true }]);
  assert.equal(r.offReason, 'noStaff'); assert.deepEqual(names(r), []);
});

test('③ 테스트 doctor(consult_1)는 yoo·kim 트랙 어디에도 안 잡힘', () => {
  for (const t of ['yoo', 'kim']) assert.ok(!names(day(t, [], TUE, LIVE_DOCS)).includes('consult_1'), t);
  assert.deepEqual(names(day('kim', [], TUE, LIVE_DOCS)), ['김민정']);
  // consult_1 만 남으면 원장 트랙은 닫힘(테스트 계정으로 열리지 않음)
  const onlyTest = LIVE_DOCS.filter(e => e.isTestAccount);
  assert.equal(day('yoo', [], TUE, onlyTest).offReason, 'noStaff'); assert.equal(day('kim', [], TUE, onlyTest).offReason, 'noStaff');
});

test('④ 매칭은 role + 이름(부분일치)만 — 이메일·staffId 는 쓰지 않음', () => {
  // 이메일 오타(highkicyoo)여도 이름이 맞으면 담당
  assert.deepEqual(names(day('yoo', [], TUE, [{ ...LIVE_DOCS[0], email: 'highkicyoo@gmail.com', staffId: '' }])), ['유경훈']);
  // 이메일·staffId 가 유경훈 것이어도 이름이 다르면 담당 아님
  assert.equal(day('yoo', [], TUE, [{ id: 'x', name: '다른원장', role: 'doctor', status: 'active', email: 'highkickyoo@gmail.com', staffId: 'ykh' }]).offReason, 'noStaff');
  // role 이 doctor 가 아니면 이름이 같아도 담당 아님
  assert.equal(day('yoo', [], TUE, [{ ...LIVE_DOCS[0], role: 'desk' }]).offReason, 'noStaff');
});

test('입사일이 미래면 그 날짜 전엔 담당 제외', () => {
  const emp = [{ ...LIVE_DOCS[0], joinDate: '2027-01-01' }];
  assert.equal(day('yoo', [], TUE, emp).offReason, 'noStaff');
  assert.deepEqual(names(day('yoo', [], SAT, emp)), ['유경훈']);
});
