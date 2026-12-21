/**
 * consult-chart-lib.js 단위 테스트 — 통합앱 🩺 상담 차트 Phase 1 (2026-12-21)
 *   실행: node --test test/consult
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../../consult-chart-lib.js');

const PROCS = [
  { procId: 'v1', code: '돌출_포다이스', name: '포디이스반·워너·피지선', category: '돌출 질환', treatmentName: '포디이스반·워너·피지선', price: 1100000, vatIncluded: true, tags: ['입술'], active: true },
  { procId: 'v2', code: '주름_보톡스_100', name: '100U', category: '주름·볼륨', treatmentName: '보톡스', price: 300000, vatIncluded: true, tags: [], active: true },
  { procId: 'v3', code: '수액_백옥', name: '백옥주사', category: '수액', treatmentName: '백옥주사', price: 50000, vatIncluded: false, tags: [], active: true },
  { procId: 'v4', code: 'old', name: '예전 시술', category: '기타', treatmentName: '예전', price: 1, active: false }
];

test('searchProcs: 표시명·분류·코드·태그, 공백 무시, 비활성 제외, 여러 단어 AND', () => {
  assert.deepEqual(C.searchProcs(PROCS, '보톡스').map(p => p.procId), ['v2']);
  assert.deepEqual(C.searchProcs(PROCS, '보 톡스 100').map(p => p.procId), ['v2']);
  assert.deepEqual(C.searchProcs(PROCS, '입술').map(p => p.procId), ['v1']);
  assert.deepEqual(C.searchProcs(PROCS, '수액').map(p => p.procId), ['v3']);
  assert.deepEqual(C.searchProcs(PROCS, '예전'), []);
  assert.deepEqual(C.searchProcs(PROCS, '   '), []);
  assert.deepEqual(C.searchProcs(PROCS, '보톡스 수액'), []);
});

test('orderFromProc: 기존 confirmedOrders 필드 이름 + 추가 필드, price = 총액', () => {
  const o = C.orderFromProc(PROCS[1], 'abc');
  assert.deepEqual(o, {
    orderId: 'abc', procId: 'v2', procName: '보톡스 · 100U', code: '주름_보톡스_100', orderType: 'single',
    qty: 1, unitPrice: 300000, price: 300000, vatIncluded: true, voucherRef: '', paymentStatus: 'pending',
    depositApplied: 0, vegasPaymentRef: '', note: ''
  });
  assert.equal(C.orderFromProc(PROCS[2], 'x').vatIncluded, false);
});

test('setOrderQty: price = unitPrice × qty, 1 이상 정수, 입력 불변 · 예전 오더(unitPrice 없음)는 price 가 단가', () => {
  const o = C.orderFromProc(PROCS[1], 'a');
  const o3 = C.setOrderQty(o, 3);
  assert.equal(o3.price, 900000); assert.equal(o3.qty, 3); assert.equal(o.qty, 1);
  assert.equal(C.setOrderQty(o, 0).qty, 1);
  assert.equal(C.setOrderQty(o, 2.7).qty, 2);
  const legacy = { orderId: 'l', procName: '토닝', price: 100000 };
  assert.equal(C.setOrderQty(legacy, 2).price, 200000);
  assert.equal(C.setOrderUnitPrice(o3, '250,000').price, 750000);
});

test('computePayment: 합계·할인·예약금·잔금(음수 방지)·과세/비과세·vat 참고값', () => {
  const orders = [C.orderFromProc(PROCS[0], 'a'), C.orderFromProc(PROCS[2], 'b')];
  const p = C.computePayment(orders, { discount: '50,000', deposit: 100000 });
  assert.equal(p.subtotal, 1150000);
  assert.equal(p.taxable, 1100000);
  assert.equal(p.nonTaxable, 50000);
  assert.equal(p.vat, 100000);                 // 1,100,000 − round(1,100,000/1.1)
  assert.equal(p.discount, 50000);
  assert.equal(p.amountDue, 1000000);
  assert.equal(C.computePayment(orders, { discount: 2000000 }).amountDue, 0);
  assert.equal(C.computePayment([], {}).amountDue, 0);
  assert.equal(C.computePayment([{ price: 33333, vatIncluded: true }]).vat, 33333 - Math.round(33333 / 1.1));
  assert.equal(C.computePayment([{ price: -500 }]).subtotal, 0);
});

test('applyPaymentStatus: 수납대기 / 수납완료(paid=잔금, method vegas) / 유지', () => {
  const calc = C.computePayment([{ price: 300000 }], { deposit: 100000 });
  const w = C.applyPaymentStatus({}, calc, 'waiting', 'T1');
  assert.equal(w.status, 'waiting'); assert.equal(w.paid, 0);
  const p = C.applyPaymentStatus(w, calc, 'paid', 'T2');
  assert.deepEqual(p, { subtotal: 300000, vat: 27273, discount: 0, deposit: 100000, amountDue: 200000, paid: 200000, paidAt: 'T2', method: 'vegas', status: 'paid' });
  const kept = C.applyPaymentStatus(p, calc, undefined, 'T3');
  assert.equal(kept.status, 'paid'); assert.equal(kept.paidAt, 'T2');
  assert.equal(C.applyPaymentStatus({}, calc, undefined, 'T').status, '');
});

test('buildVegasCopy: 설계안 예시 형식 그대로', () => {
  const v = {
    date: '2026-12-21', doctorName: '유경훈',
    consultSection: { consultNote: '# 마취연고\n1 14 > Jx.\n> 비용x\n', confirmedOrders: [C.orderFromProc(PROCS[0], 'a')] },
    doctorSection: { diagnosis: [] },
    payment: { discount: 0, deposit: 100000 }
  };
  assert.equal(C.buildVegasCopy(v), [
    '[2026-12-21 유경훈]',
    '# 마취연고',
    '1 14 > Jx.',
    '> 비용x',
    '- 포디이스반·워너·피지선 (1,100,000원, 부가세 포함)',
    '합계 1,100,000 · 할인 0 · 예약금 100,000 · 잔금 1,000,000'
  ].join('\n'));
});

test('buildVegasCopy: 상병 줄 · 비과세 · 수량 · 담당의 없으면 상담자 · 오더 없으면 금액 줄 없음', () => {
  const o = C.setOrderQty(C.orderFromProc(PROCS[2], 'b'), 2);
  const t = C.buildVegasCopy({ date: '2026-12-20', consultantName: '김실장', consultSection: { consultNote: '수액 상담', confirmedOrders: [o] },
    doctorSection: { diagnosis: [{ tag: '피로' }, { tag: '건조' }] } });
  assert.ok(t.startsWith('[2026-12-20 김실장]\n수액 상담\n• 상병: 피로, 건조\n- 백옥주사 ×2 (100,000원, 비과세)'));
  assert.ok(t.endsWith('합계 100,000 · 할인 0 · 예약금 0 · 잔금 100,000'));
  assert.equal(C.buildVegasCopy({ date: '2026-12-20', consultSection: { consultNote: '메모만' } }), '[2026-12-20]\n메모만');
  assert.equal(C.buildVegasCopy({ consultSection: {}, doctorSection: { progressNote: 'PN' } }), 'PN');
});

test('filterTimeline·monthsOf·sortVisits: 월·초진/재진·검색, date 내림차순', () => {
  const vs = [
    { id: 'a', date: '2026-11-03', visitType: 'first', consultSection: { consultNote: '여드름 상담' } },
    { id: 'b', date: '2026-12-21', doctorSection: { visitType: 'revisit', diagnosis: [{ tag: '기미' }] } },
    { id: 'c', date: '2026-12-01', visitType: 'revisit', consultSection: { confirmedOrders: [{ procName: '토닝' }] } }
  ];
  assert.deepEqual(C.sortVisits(vs).map(v => v.id), ['b', 'c', 'a']);
  assert.deepEqual(C.monthsOf(vs), ['2026-12', '2026-11']);
  assert.deepEqual(C.filterTimeline(vs, { month: '2026-12' }).map(v => v.id), ['b', 'c']);
  assert.deepEqual(C.filterTimeline(vs, { type: 'first' }).map(v => v.id), ['a']);
  assert.deepEqual(C.filterTimeline(vs, { type: 'revisit' }).map(v => v.id), ['b', 'c']);
  assert.deepEqual(C.filterTimeline(vs, { q: '기미' }).map(v => v.id), ['b']);
  assert.deepEqual(C.filterTimeline(vs, { q: '토닝' }).map(v => v.id), ['c']);
  assert.equal(vs[0].id, 'a', '입력 불변');
});

test('groupPatients: 환자별 묶음 · 방문 수 · 최근 진단 · 검색', () => {
  const vs = [
    { chartNo: '100', patientName: '김하나', date: '2026-12-01' },
    { chartNo: '100', patientName: '김하나', date: '2026-12-20', doctorSection: { diagnosis: [{ tag: '기미' }] } },
    { chartNo: '', patientName: '이둘', date: '2026-12-10' },
    { chartNo: '', patientName: '', date: '2026-12-11' }
  ];
  const g = C.groupPatients(vs);
  assert.equal(g.length, 2);
  assert.deepEqual(g[0], { key: '100|김하나', chartNo: '100', patientName: '김하나', lastDate: '2026-12-20', count: 2, lastTags: ['기미'] });
  assert.equal(C.groupPatients(vs, '이 둘')[0].patientName, '이둘');
  assert.equal(C.groupPatients(vs, '100').length, 1);
});

test('consultClients: id · 주의 추가(중복 무시)·비활성(이력 보존) · 메모 추가·핀·삭제·정렬', () => {
  assert.equal(C.clientDocId('12345', '김하나'), '12345');
  assert.equal(C.clientDocId('', '김하나'), 'name:김하나');
  assert.equal(C.clientDocId('a/b', ''), 'a_b');
  assert.equal(C.clientDocId('', ''), '');
  let d = C.addCaution(null, { chartNo: '1', name: '김', text: ' 리도카인 알러지 ', id: 'c1', by: '유', now: 'T1' });
  assert.equal(d.chartNo, '1'); assert.equal(d.cautions[0].text, '리도카인 알러지');
  d = C.addCaution(d, { text: '리도카인 알러지', id: 'c2' });
  assert.equal(d.cautions.length, 1);
  d = C.deactivateCaution(d, 'c1', { by: '유', now: 'T2' });
  assert.equal(d.cautions.length, 1); assert.equal(d.cautions[0].active, false);
  assert.equal(C.activeCautions(d).length, 0);
  let m = C.addMemo(d, { text: '첫 메모', id: 'm1', by: '김실장', role: 'consultant', now: '2026-12-01T00:00:00Z' });
  m = C.addMemo(m, { text: '둘째', id: 'm2', by: '김실장', now: '2026-12-02T00:00:00Z' });
  m = C.addMemo(m, { text: '', id: 'm3' });
  assert.equal(m.memos.length, 2);
  assert.deepEqual(C.sortMemos(m.memos).map(x => x.id), ['m2', 'm1']);
  m = C.toggleMemoPin(m, 'm1');
  assert.deepEqual(C.sortMemos(m.memos).map(x => x.id), ['m1', 'm2']);
  m = C.removeMemo(m, 'm2');
  assert.deepEqual(m.memos.map(x => x.id), ['m1']);
  assert.equal(m.cautions.length, 1, '메모 작업이 주의를 지우지 않는다');
});

test('buildVisitPayload: 신규 = 3섹션 + 헤더 + createdAt, undefined 없음, price=unitPrice×qty', () => {
  const d = C.newDraft({ chartNo: '1', patientName: '김', date: '2026-12-21', doctorName: '유경훈' });
  d.consultSection.consultNote = '노트';
  d.consultSection.confirmedOrders = [Object.assign(C.orderFromProc(PROCS[1], 'o1'), { qty: 2, price: 1 })];
  d.doctorSection.diagnosis = [{ tag: '주름' }];
  d.payment = { discount: 0, deposit: 100000, status: '' };
  d.extra = undefined;
  const p = C.buildVisitPayload(d, { isNew: true, status: 'consult_done', now: 'T', by: '유경훈', paymentStatus: 'waiting' });
  assert.equal(p.consultSection.confirmedOrders[0].price, 600000);
  assert.equal(p.payment.amountDue, 500000);
  assert.equal(p.payment.status, 'waiting');
  assert.equal(p.doctorSection.diagnosis[0].kcd, '');
  assert.equal(p.doctorSection.visitType, 'revisit');
  assert.equal(p.createdBy, '유경훈');
  assert.equal(p.status, 'consult_done');
  assert.ok(!('extra' in p));
  assert.ok(p.staffSection && p.doctorSection && p.consultSection);
});

test('buildVisitPayload: 기존 방문 섹션별 편집 제한 (_chartingSaveVisit 과 같음)', () => {
  const d = C.newDraft({ chartNo: '1', patientName: '김', date: '2026-12-21' });
  d.staffSection.prepCards = [{ cardId: 'k', orderId: 'o1' }];
  const consultOnly = C.buildVisitPayload(d, { isNew: false, canDoctor: false, canConsult: true, canStaff: false, status: 'draft', now: 'T', by: 'x' });
  assert.ok(consultOnly.consultSection); assert.ok(!consultOnly.doctorSection); assert.ok(!consultOnly.staffSection);
  assert.deepEqual(consultOnly['staffSection.prepCards'], [{ cardId: 'k', orderId: 'o1' }]);
  assert.ok('payment' in consultOnly && 'chiefComplaint' in consultOnly);
  assert.ok(!('createdAt' in consultOnly));
  const staffOnly = C.buildVisitPayload(d, { isNew: false, canDoctor: false, canConsult: false, canStaff: true, status: 'draft', now: 'T', by: 'x' });
  assert.ok(!('payment' in staffOnly), '헤더 추가 필드는 원장·상담 편집 권한이 있을 때만');
  assert.ok(staffOnly.staffSection);
});

test('visitMoney · dateWithDay · addDiagTag', () => {
  const m = C.visitMoney({ consultSection: { confirmedOrders: [{ price: 300000 }] }, payment: { subtotal: 300000, discount: 0, deposit: 50000, amountDue: 250000, paid: 250000, status: 'paid' } });
  assert.deepEqual(m, { subtotal: 300000, discount: 0, deposit: 50000, amountDue: 250000, paid: 250000, unpaid: 0, status: 'paid' });
  assert.equal(C.visitMoney({ consultSection: { confirmedOrders: [{ price: 1000 }] } }).unpaid, 1000);
  assert.equal(C.dateWithDay('2026-12-21'), '2026-12-21(월)');
  assert.equal(C.dateWithDay('bad'), 'bad');
  let t = C.addDiagTag([], ' 기미 ');
  t = C.addDiagTag(t, '기미');
  assert.deepEqual(t, [{ tag: '기미', detail: '', kcd: '' }]);
});

test('예약판 연동: newDraft.appointmentId · buildVisitPayload 는 있을 때만 appointmentId', () => {
  assert.equal(C.newDraft({ appointmentId: 'a1' }).appointmentId, 'a1');
  assert.equal(C.newDraft({}).appointmentId, '');
  const d = C.newDraft({ chartNo: '1', patientName: '테스트', date: '2026-12-21', appointmentId: 'a1' });
  const p = C.buildVisitPayload(d, { isNew: true, status: 'draft', now: 'T', by: 'x' });
  assert.equal(p.appointmentId, 'a1');
  const p2 = C.buildVisitPayload(C.newDraft({ chartNo: '1', date: '2026-12-21' }), { isNew: true, status: 'draft', now: 'T', by: 'x' });
  assert.ok(!('appointmentId' in p2));
  const p3 = C.buildVisitPayload(C.newDraft({ chartNo: '1', date: '2026-12-21' }), { isNew: false, canDoctor: true, status: 'draft', now: 'T', by: 'x' });
  assert.ok(!('appointmentId' in p3), '기존 방문에 빈 필드 안 생김');
});

test('예약판 연동: applyAppointmentPrefill — 재진 · 주소증 비움 · 분류 · 담당의 · 예약금 · 메모 한 줄', () => {
  const d = C.newDraft({ chartNo: '1', patientName: '테스트', date: '2026-12-21', doctorName: '로그인직원', visitType: 'first' });
  d.chiefComplaint = 'x';
  C.applyAppointmentPrefill(d, { id: 'a1', date: '2026-12-22', start: '10:30', track: 'kim', treatment: '보톡스 이마', note: '첫 방문 문의',
    deposit: { matched: true }, depositAmount: 110000 });
  assert.equal(d.appointmentId, 'a1');
  assert.equal(d.visitType, 'revisit'); assert.equal(d.doctorSection.visitType, 'revisit');
  assert.equal(d.chiefComplaint, '');
  assert.equal(d.category, '주사');
  assert.equal(d.doctorName, '김민정');
  assert.equal(d.payment.deposit, 110000);
  assert.equal(d.consultSection.consultNote, '[예약] 2026-12-22 10:30 김민정 · 보톡스 이마 · 메모: 첫 방문 문의');
  const c = C.newDraft({ doctorName: '로그인직원' });
  C.applyAppointmentPrefill(c, { id: 'a2', date: '2026-12-22', start: '14:00', track: 'care', treatment: '', deposit: { matched: false }, depositAmount: 110000 });
  assert.equal(c.category, '수액'); assert.equal(c.doctorName, ''); assert.equal(c.payment.deposit, 0);
  assert.equal(c.consultSection.consultNote, '[예약] 2026-12-22 14:00 관리·수액 · ');
  const y = C.newDraft({});
  C.applyAppointmentPrefill(y, { id: 'a3', track: 'yoo', treatment: '피부 검사' }, { inferCategory: () => '검사' });
  assert.equal(y.category, '검사'); assert.equal(y.doctorName, '유경훈');
  // 로컬 폴백은 BookingLib.inferCategory 와 같은 결과
  const B = require('../../booking-lib.js');
  for (const [t, tr] of [['검사', 'yoo'], ['백옥 수액', 'care'], ['리쥬란', 'kim'], ['', 'care'], ['레이저 토닝', 'yoo']]) assert.equal(C.inferCategoryLocal(t, tr), B.inferCategory(t, tr), t);
});
