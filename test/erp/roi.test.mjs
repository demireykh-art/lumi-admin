// ERP 4-1 — erp-roi.js 시술별 매출·원가 귀속 및 ROI 순수 계산
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const R = require('../../erp-roi.js');
const C = require('../../erp-core.js');
const E = require('../../equipment.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const PERIOD = { from: '2026-12-01', to: '2026-12-31' };

// ── 고정 데이터 ──
const INVENTORY = {
  botox: { id: 'botox', name: '보톡스 100U', baseUnit: '개', contentQty: 100, contentUnit: 'U', unitPrice: 18000 },
  gauze: { id: 'gauze', name: '토닝 소모품 세트', baseUnit: '개', unitPrice: 8000 },
  filler: { id: 'filler', name: '필러 1cc', baseUnit: '개', contentQty: 1, contentUnit: 'cc', unitPrice: 250000, openPolicy: 'single_use' },
  tip: { id: 'tip', name: '토닝 팁', baseUnit: '개', unitPrice: 50000 }
};
const PROCEDURES = {
  p_botox: { name: '보톡스 이마', category: '주름·볼륨', price: 100000, minutes: 10, doctorInvolved: true,
    recipe: [{ itemId: 'botox', qty: 30, unit: 'U' }] },
  p_toning: { name: '레이저 토닝', category: '색소', price: 60000, minutes: 15, doctorInvolved: true,
    recipe: [{ itemId: 'gauze', qty: 1, unit: '개' }], equipmentUsage: [{ eqId: 'eq_toning', shots: 300 }] },
  p_filler: { name: '필러 1cc', category: '주름·볼륨', price: 400000, minutes: 20,
    recipe: [{ itemId: 'filler', qty: 1, unit: '개' }] },
  p_care: { name: '관리 MTS', category: '케어', price: 50000, minutes: 30, doctorInvolved: false, recipe: [] }
};
const EQUIP = { eq_toning: { name: '토닝 레이저', kind: 'laser', purchasePrice: 12000000, totalShots: 300000 } };

function visit(id, date, orders, cards, opts = {}) {
  const v = { id, date, staffSection: { prepCards: cards || [] } };
  if (opts.legacy) v.confirmedOrders = orders; else v.consultSection = { confirmedOrders: orders };
  return v;
}
function order(orderId, procId, extra = {}) { return { orderId, procId, procName: PROCEDURES[procId]?.name || '', orderType: 'single', price: 0, ...extra }; }
function card(cardId, orderId, procId) { return { cardId, orderId, procId, status: 'prepared', preparedAt: '2026-12-10T01:00:00.000Z', deductionTxIds: [] }; }
const row = (res, procId) => res.rows.find(r => r.procId === procId);
const deepClone = (x) => JSON.parse(JSON.stringify(x));

// ── 시나리오 ──
test('보톡스: 정가 100,000 · 약제 5,400 · 위생 1,000 · 10분 → 순마진 93,600 · 시간당 561,600', () => {
  const visits = [visit('v1', '2026-12-10', [order('o1', 'p_botox', { price: 100000 })], [card('c1', 'o1', 'p_botox')])];
  const txs = [{ id: 't1', type: 'procedure_use', itemId: 'botox', qty: -0.3, unitCost: 18000, costWon: 5400, cardId: 'c1', visitId: 'v1', procId: 'p_botox' }];
  const res = R.computeProcedureRoi(visits, txs, PROCEDURES, EQUIP, PERIOD, { inventory: INVENTORY });
  const b = row(res, 'p_botox');
  assert.equal(b.count, 1);
  assert.equal(b.revenue, 100000);
  assert.equal(b.materialCost, 5400);
  assert.equal(b.equipCost, 0);
  assert.equal(b.hygieneCost, 1000);
  assert.equal(b.cost, 6400);
  assert.equal(b.margin, 93600);
  assert.equal(b.marginPerCase, 93600);
  assert.equal(b.hourlyMargin, 561600);
  assert.equal(b.doctorHourlyMargin, 561600); // doctorMin 없음 → minutes 10 폴백
  assert.equal(b.doctorMin, 10);
  assert.equal(b.materialCostSource, 'actual_tx');
  assert.equal(b.actualTxCount, 1);
  assert.equal(b.lowSample, true);
});

test('토닝: 정가 60,000 · 소모품 8,000 · 장비 300샷×40원 · 위생 1,000 · 15분 → 39,000 · 65% · 시간당 156,000', () => {
  const visits = [visit('v2', '2026-12-11', [order('o2', 'p_toning', { price: 60000 })], [card('c2', 'o2', 'p_toning')])];
  const txs = [{ id: 't2', type: 'procedure_use', itemId: 'gauze', qty: -1, unitCost: 8000, cardId: 'c2' }];
  const res = R.computeProcedureRoi(visits, txs, PROCEDURES, EQUIP, PERIOD, { inventory: INVENTORY });
  const t = row(res, 'p_toning');
  assert.equal(t.materialCost, 8000);
  assert.equal(t.equipCost, 12000);
  assert.equal(t.equipSource, 'equipment_usage');
  assert.equal(t.hygieneCost, 1000);
  assert.equal(t.margin, 39000);
  assert.equal(t.marginPct, 65);
  assert.equal(t.hourlyMargin, 156000);
  assert.equal(t.roiMultiple, 2.86);
});

test('필러: 회차권 1회분 귀속 + residual_single_use 잔량 폐기(부호 양/음 모두 같은 금액)', () => {
  const vouchers = [{ id: 'vc1', type: 'sessions', price: 900000, totalSessions: 3 }];
  const mk = (disposeTx) => {
    const visits = [visit('v3', '2026-12-12',
      [order('o3', 'p_filler', { orderType: 'sessions', price: 0, voucherConsumed: true, voucherRef: 'vc1', voucherAmountUsed: 0 })],
      [card('c3', 'o3', 'p_filler')])];
    const txs = [
      { id: 'u3', type: 'procedure_use', itemId: 'filler', qty: -0.8, unitCost: 250000, cardId: 'c3' },
      { id: 'd3', type: 'dispose', reason: 'residual_single_use', itemId: 'filler', unitCost: 250000, cardId: 'c3', ...disposeTx },
      { id: 'x3', type: 'dispose', reason: 'expired_open', itemId: 'filler', qty: -0.5, unitCost: 250000, cardId: 'c3' } // 다른 사유 제외
    ];
    return row(R.computeProcedureRoi(visits, txs, PROCEDURES, EQUIP, PERIOD, { inventory: INVENTORY, vouchers }), 'p_filler');
  };
  const a = mk({ qty: -0.2, qtyBase: 0.2, usageQty: 0.2 });   // 2-3 형식(usageQty +)
  const b = mk({ qty: 0.2, qtyBase: 0.2, usageQty: -0.2 });   // 부호 반대 tx
  for (const f of [a, b]) {
    assert.equal(f.revenue, 300000);
    assert.equal(f.materialCost, 250000); // 200,000 + 잔량 50,000
    assert.equal(f.actualTxCount, 2);
    assert.equal(f.margin, 300000 - 250000 - 1000);
  }
  assert.equal(R.txMaterialCost({ type: 'dispose', reason: 'residual_single_use', qty: -0.2, unitCost: 250000 }), 50000);
  assert.equal(R.txMaterialCost({ type: 'dispose', reason: 'residual_single_use', qty: 0.2, unitCost: 250000 }), 50000);
  assert.equal(R.txMaterialCost({ type: 'dispose', reason: 'residual_single_use', costWon: -50000 }), 50000);
  assert.equal(R.txMaterialCost({ type: 'dispose', reason: 'manual_dispose', qty: -1, unitCost: 1 }), null);
});

test('doctorInvolved=false → 원장 1h ROI null · 시간당 마진은 계산', () => {
  const visits = [visit('v4', '2026-12-13', [order('o4', 'p_care', { price: 50000 })], [])];
  const r = row(R.computeProcedureRoi(visits, [], PROCEDURES, EQUIP, PERIOD, { inventory: INVENTORY }), 'p_care');
  assert.equal(r.doctorInvolved, false);
  assert.equal(r.doctorHourlyMargin, null);
  assert.equal(r.margin, 49000);
  assert.equal(r.hourlyMargin, 98000);
  assert.ok(r.key.endsWith('|nodoc'));
});

test('원장 시간 폴백: doctorMin → minutes → procMin', () => {
  assert.equal(R.doctorMinOf({ doctorMin: 5, minutes: 10, procMin: 20 }), 5);
  assert.equal(R.doctorMinOf({ minutes: 10, procMin: 20 }), 10);
  assert.equal(R.doctorMinOf({ procMin: 20 }), 20);
  assert.equal(R.doctorMinOf({}), 0);
  const procs = { ...PROCEDURES, p_botox: { ...PROCEDURES.p_botox, doctorMin: 5 } };
  const visits = [visit('v1', '2026-12-10', [order('o1', 'p_botox', { price: 100000 })], [card('c1', 'o1', 'p_botox')])];
  const txs = [{ type: 'procedure_use', itemId: 'botox', qty: -0.3, unitCost: 18000, cardId: 'c1' }];
  const b = row(R.computeProcedureRoi(visits, txs, procs, EQUIP, PERIOD, { inventory: INVENTORY }), 'p_botox');
  assert.equal(b.hourlyMargin, 561600);         // 시술시간 10분 기준
  assert.equal(b.doctorHourlyMargin, 1123200);  // 원장 5분 기준
  // 시간 0 이면 0 나눗셈 없이 null
  const z = row(R.computeProcedureRoi(visits, txs, { p_botox: { ...PROCEDURES.p_botox, minutes: 0 } }, EQUIP, PERIOD, { inventory: INVENTORY }), 'p_botox');
  assert.equal(z.hourlyMargin, null);
  assert.equal(z.doctorHourlyMargin, null);
});

test('lowSample(n<3) 와 procedureTimes/main 오더명 매칭 — 표본 3건 미만 유지 · 이상 대체', () => {
  const orders = [1, 2, 3].map(i => order('o' + i, 'p_botox', { price: 100000 }));
  const visits3 = [visit('v', '2026-12-10', orders, [])];
  const pt = (mins) => ({ columns: [], visits: [{ id: 'pv', orders: mins.map((m, i) => ({ id: 'r' + i, values: { orderName: i % 2 ? '보톡스이마' : ' 보톡스 이마 ', procMin: m, anesMin: 5, price: 100000 } })) }] });
  const two = row(R.computeProcedureRoi(visits3, [], PROCEDURES, EQUIP, PERIOD, { inventory: INVENTORY, procedureTimes: pt([20, 20]) }), 'p_botox');
  assert.equal(two.lowSample, false);
  assert.equal(two.count, 3);
  assert.equal(two.timeReplaced, false);
  assert.equal(two.timeSampleCount, 2);
  assert.equal(two.avgMin, 10);
  assert.equal(two.materialCostSource, 'standard_fallback');
  assert.equal(two.standardFallbackCount, 3);
  assert.equal(two.materialCost, 3 * 5400); // 레시피 30U = 0.3개 × 18,000
  const three = row(R.computeProcedureRoi(visits3, [], PROCEDURES, EQUIP, PERIOD, { inventory: INVENTORY, procedureTimes: pt([20, 20, 20]) }), 'p_botox');
  assert.equal(three.timeReplaced, true);
  assert.equal(three.timeSource, 'measured');
  assert.equal(three.avgMin, 20);
  assert.equal(three.stayMin, 25);
  assert.equal(three.doctorMin, 10); // 원장 시간은 계획값 유지
  assert.equal(three.hourlyMargin, Math.round(three.margin / (3 * 20 / 60)));
  assert.equal(three.marginPerStayMin, Math.round(three.margin / (3 * 25)));
  const one = row(R.computeProcedureRoi([visit('v', '2026-12-10', [orders[0]], [])], [], PROCEDURES, EQUIP, PERIOD, { inventory: INVENTORY }), 'p_botox');
  assert.equal(one.lowSample, true);
});

test('매출 귀속: 금액권 · 무료/증정 0원 · S/V · totalSessions<=0 · voucherRef 누락 방어', () => {
  const vmap = { amt: { type: 'amount', totalAmount: 1000000 }, sv: { type: 'sv', price: 300000, totalSessions: 5 },
    zero: { type: 'sessions', price: 500000, totalSessions: 0 }, nan: { type: 'sessions', price: 500000, totalSessions: 'x' } };
  assert.deepEqual(R.orderRevenue({ orderType: 'amount', price: 70000, voucherConsumed: true, voucherRef: 'amt', voucherAmountUsed: 70000 }, vmap),
    { revenue: 70000, source: 'voucher_amount', voucherRef: 'amt' });
  assert.equal(R.orderRevenue({ voucherConsumed: true, voucherRef: 'amt', voucherAmountUsed: 0 }, vmap).revenue, 0);
  assert.equal(R.orderRevenue({ voucherConsumed: true, voucherRef: 'sv', price: 0 }, vmap).revenue, 60000);
  assert.equal(R.orderRevenue({ voucherConsumed: true, voucherRef: 'sv' }, vmap).source, 'voucher_sv');
  assert.equal(R.orderRevenue({ voucherConsumed: true, voucherRef: 'zero' }, vmap).warning, 'BAD_TOTAL_SESSIONS');
  assert.equal(R.orderRevenue({ voucherConsumed: true, voucherRef: 'nan' }, vmap).revenue, 0);
  assert.equal(R.orderRevenue({ voucherConsumed: true, voucherRef: 'missing' }, vmap).warning, 'VOUCHER_NOT_FOUND');
  assert.equal(R.orderRevenue({ price: 0, orderType: 'single' }).revenue, 0);
  assert.equal(R.orderRevenue({ priceWon: 30000 }).revenue, 30000);

  // 건수에는 포함
  const visits = [visit('v5', '2026-12-14', [
    order('a', 'p_botox', { price: 0 }),                                                  // 증정 0원
    order('b', 'p_botox', { voucherConsumed: true, voucherRef: 'zero', price: 0 }),       // totalSessions 0
    order('c', 'p_botox', { voucherConsumed: true, voucherRef: 'missing', price: 0 })     // 없는 바우처
  ], [])];
  const res = R.computeProcedureRoi(visits, [], PROCEDURES, EQUIP, PERIOD, { inventory: INVENTORY, vouchers: vmap });
  const b = row(res, 'p_botox');
  assert.equal(b.count, 3);
  assert.equal(b.revenue, 0);
  assert.equal(b.marginPct, null);
  assert.equal(b.revenueWarnings.length, 2);
  assert.equal(res.warnings.length, 2);
});

test('오더 위치: consultSection.confirmedOrders 우선 · visit.confirmedOrders 하위 호환 · 기간 경계 포함', () => {
  const o = order('o1', 'p_botox', { price: 100000 });
  assert.equal(R.ordersOf({ consultSection: { confirmedOrders: [o] }, confirmedOrders: [o, o] }).length, 1);
  assert.equal(R.ordersOf({ confirmedOrders: [o, o] }).length, 2);
  assert.equal(R.ordersOf({}).length, 0);
  const visits = [
    visit('a', '2026-12-01', [o], []),
    visit('b', '2026-12-31', [{ ...o, orderId: 'o2' }], [], { legacy: true }),
    visit('c', '2026-11-30', [{ ...o, orderId: 'o3' }], []),
    visit('d', '2027-01-01', [{ ...o, orderId: 'o4' }], []),
    { id: 'e', staffSection: { prepCards: [{ ...card('ce', 'o5', 'p_botox'), preparedAt: '2026-12-15T03:00:00Z' }] }, consultSection: { confirmedOrders: [{ ...o, orderId: 'o5' }] } }, // 날짜 없음 → card.preparedAt
    visit('f', '2026-12-10', [{ orderId: 'o6', procId: null, procName: '', price: 0 }], []) // 빈 줄 제외
  ];
  const rv = R.attributeOrderRevenue(visits, PROCEDURES, PERIOD, {});
  assert.equal(rv.totalCount, 3);
  assert.equal(rv.totalRevenue, 300000);
  assert.deepEqual(rv.orders.map(x => x.visitId), ['a', 'b', 'e']);
});

test('오더 procId 없음 → 시술명으로 매칭 · 카테고리 필터 · 카테고리 소계 · 요약 순위', () => {
  const visits = [visit('v', '2026-12-10', [
    { orderId: 'n1', procId: null, procName: '보톡스 이마', price: 100000 },
    order('t1', 'p_toning', { price: 60000 }),
    order('k1', 'p_care', { price: 50000 })
  ], [])];
  const res = R.computeProcedureRoi(visits, [], PROCEDURES, EQUIP, PERIOD, { inventory: INVENTORY });
  assert.equal(row(res, 'p_botox').count, 1);
  assert.equal(res.summary.count, 3);
  assert.equal(res.summary.revenue, 210000);
  assert.equal(res.summary.margin, res.summary.revenue - res.summary.cost);
  assert.deepEqual(res.categories.map(c => c.category).sort(), ['색소', '주름·볼륨', '케어']);
  assert.deepEqual(res.summary.doctorRoiRanking.map(r => r.procName), ['보톡스 이마', '레이저 토닝']); // 관리 시술(null) 제외
  const only = R.computeProcedureRoi(visits, [], PROCEDURES, EQUIP, PERIOD, { inventory: INVENTORY, categories: ['색소'] });
  assert.deepEqual(only.rows.map(r => r.procId), ['p_toning']);
});

test('원가 귀속: adjust 부호 반영 · refund 된 원본 제외 · unitCost 없으면 invUnitCost · visitId+procId 귀속', () => {
  const visits = [visit('v1', '2026-12-10', [order('o1', 'p_botox', { price: 100000 })], [card('c1', 'o1', 'p_botox')])];
  const base = { type: 'procedure_use', itemId: 'botox', qty: -0.3, cardId: 'c1' }; // unitCost 없음 → 18,000
  const less = { type: 'adjust', reason: 'actual_diff', itemId: 'botox', qty: 0.1, unitCost: 18000, cardId: 'c1' };
  const more = { type: 'adjust', reason: 'actual_diff', itemId: 'botox', qty: -0.1, unitCost: 18000, cardId: 'c1' };
  const m = (txs) => row(R.computeProcedureRoi(visits, txs, PROCEDURES, EQUIP, PERIOD, { inventory: INVENTORY }), 'p_botox').materialCost;
  assert.equal(m([base]), 5400);
  assert.equal(m([base, less]), 3600);
  assert.equal(m([base, more]), 7200);
  // 되돌린 뒤 다시 준비: 원본 + refund 는 빠지고 새 tx 만
  assert.equal(m([{ ...base, id: 'old' }, { type: 'refund', itemId: 'botox', qty: 0.3, refundedFrom: 'old', cardId: 'c1' }, { ...base, id: 'new', qty: -0.2 }]), 3600);
  // cardId 없는 tx 는 visitId+procId
  const byVp = R.attributeCardMaterialCost([{ type: 'procedure_use', itemId: 'botox', qty: -1, unitCost: 100, visitId: 'v9', procId: 'p' }], {});
  assert.equal(byVp.byVisitProc['v9|p'].cost, 100);
  // 표준 원가: 단위 불일치 행은 빼고 unitErrors
  const s = R.standardMaterialCost({ recipe: [{ itemId: 'botox', qty: 2, unit: 'cc' }, { itemId: 'nope', qty: 1 }, { itemId: 'gauze', qty: 2, unit: '개' }] }, { inventory: INVENTORY });
  assert.equal(s.cost, 16000);
  assert.deepEqual(s.unitErrors.map(e => e.code), ['UNIT', 'NOITEM']);
});

test('장비 원가: equipment.js calcShotCost·tipCost 와 같은 값 · equipCostPerUse 폴백 · 둘 다 없으면 0', () => {
  const eq = { a: { purchasePrice: 12000000, totalShots: 300000, tip: { itemId: 'tip', usesPerUnit: 10 } }, b: { shotCost: 25 } };
  const r = R.computeEquipCost({ equipmentUsage: [{ eqId: 'a', shots: 300, uses: 1 }, { eqId: 'b', shots: 100 }, { eqId: 'zz', shots: 5 }] }, eq, { inventory: INVENTORY });
  const expected = E.equipmentCost(eq.a, 300) + E.tipCost(eq.a.tip, INVENTORY.tip, 1) + 100 * 25;
  assert.equal(r.perCase, expected);          // 12,000 + 5,000 + 2,500
  assert.equal(r.perCase, 19500);
  assert.deepEqual(r.missingEq, ['zz']);
  assert.equal(E.invUnitPrice(INVENTORY.tip), C.invUnitCost(INVENTORY.tip));
  assert.deepEqual(R.computeEquipCost({ equipCostPerUse: 3000 }, eq, {}), { perCase: 3000, shotCost: 0, tipCost: 0, source: 'equip_cost_per_use', missingEq: [] });
  assert.equal(R.computeEquipCost({}, eq, {}).perCase, 0);
  assert.equal(R.computeEquipCost(null, null, {}).source, 'none');
});

test('settings: 부분 객체 → 기본 위생비 1,000 · 지정 값 반영', () => {
  const visits = [visit('v1', '2026-12-10', [order('o1', 'p_care', { price: 50000 })], [])];
  assert.equal(row(R.computeProcedureRoi(visits, [], PROCEDURES, EQUIP, PERIOD, { settings: { minLossWon: 1 } }), 'p_care').hygieneCost, 1000);
  assert.equal(row(R.computeProcedureRoi(visits, [], PROCEDURES, EQUIP, PERIOD, { settings: { hygieneCostPerCase: 1500 } }), 'p_care').hygieneCost, 1500);
});

test('입력 불변 · 빈 입력 방어', () => {
  const visits = [visit('v1', '2026-12-10', [order('o1', 'p_toning', { price: 60000 })], [card('c1', 'o1', 'p_toning')])];
  const txs = [{ id: 't', type: 'procedure_use', itemId: 'gauze', qty: -1, unitCost: 8000, cardId: 'c1' },
    { id: 'd', type: 'dispose', reason: 'residual_single_use', itemId: 'gauze', qty: 0.5, cardId: 'c1' }];
  const vouchers = [{ id: 'x', type: 'sessions', price: 1, totalSessions: 1 }];
  const pt = { visits: [{ orders: [{ values: { orderName: '레이저 토닝', procMin: 12 } }] }] };
  const snap = deepClone({ visits, txs, PROCEDURES, EQUIP, INVENTORY, vouchers, pt });
  R.computeProcedureRoi(visits, txs, PROCEDURES, EQUIP, PERIOD, { inventory: INVENTORY, vouchers, procedureTimes: pt, settings: { trend: {} } });
  assert.deepEqual({ visits, txs, PROCEDURES, EQUIP, INVENTORY, vouchers, pt }, snap);
  const empty = R.computeProcedureRoi(null, null, null, null, null, null);
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.summary.marginPct, null);
});

test('UMD: module.exports + 브라우저 window.ErpRoi (ErpCore·ErpEquipment 전역 사용)', () => {
  assert.equal(typeof R.computeProcedureRoi, 'function');
  const win = {};
  win.window = win; win.globalThis = win;
  const ctx = vm.createContext(win);
  for (const f of ['erp-core.js', 'equipment.js', 'erp-roi.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  assert.equal(typeof ctx.ErpRoi.computeProcedureRoi, 'function');
  const res = ctx.ErpRoi.computeProcedureRoi(
    [{ id: 'v', date: '2026-12-10', consultSection: { confirmedOrders: [{ orderId: 'o', procId: 'p', price: 60000 }] } }],
    [], { p: { name: 'x', minutes: 15, equipmentUsage: [{ eqId: 'e', shots: 300 }] } }, { e: { purchasePrice: 12000000, totalShots: 300000 } },
    PERIOD, {});
  assert.equal(res.rows[0].margin, 60000 - 12000 - 1000);
});
