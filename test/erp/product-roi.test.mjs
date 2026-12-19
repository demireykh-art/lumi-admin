// ERP 4-3 — 제품·브랜드 ROI · 회전율/DOH · 데드스톡 · 로스율 · 브랜드 단가 비교 (erp-roi.js) + 대시보드 탭 하네스
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const R = require('../../erp-roi.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const PERIOD = { from: '2026-12-01', to: '2026-12-31' };
const NOW = Date.parse('2026-12-31T20:00:00+09:00');
const at = (ymd, hh = 12) => new Date(Date.parse(`${ymd}T${String(hh).padStart(2, '0')}:00:00+09:00`)).toISOString();
const deep = (x) => JSON.parse(JSON.stringify(x));

const INV = {
  botox: { id: 'botox', name: '보톡스 100U', baseUnit: '개', contentQty: 100, contentUnit: 'U', unitPrice: 18000, currentStock: 3 },
  needle: { id: 'needle', name: '30G 니들', baseUnit: '개', unitPrice: 600, currentStock: 50 }
};
const PROCS = { p_botox: { name: '보톡스 이마', category: '주름·볼륨', price: 100000 } };
function visit(id, date, orders, cards) { return { id, date, consultSection: { confirmedOrders: orders }, staffSection: { prepCards: cards } }; }
function order(orderId, price) { return { orderId, procId: 'p_botox', procName: '보톡스 이마', orderType: 'single', price }; }
function card(cardId, orderId) { return { cardId, orderId, procId: 'p_botox', status: 'prepared' }; }
function use(id, itemId, qty, unitCost, cardId, ymd, extra = {}) {
  return { id, type: 'procedure_use', itemId, qty, unitCost, cardId, visitId: 'v_' + cardId, procId: 'p_botox', createdAt: at(ymd), ...extra };
}
// 카드 c1(100,000원): 보톡스 0.3개(5,400) + 니들 1개(600) → 90% / 10%
// 카드 c2(50,000원): 보톡스 0.1개(1,800)만 → 100% 보톡스
const VISITS = [
  visit('v1', '2026-12-10', [order('o1', 100000)], [card('c1', 'o1')]),
  visit('v2', '2026-12-12', [order('o2', 50000)], [card('c2', 'o2')])
];
const TXS = [
  use('t1', 'botox', -0.3, 18000, 'c1', '2026-12-10'),
  use('t2', 'needle', -1, 600, 'c1', '2026-12-10'),
  use('t3', 'botox', -0.1, 18000, 'c2', '2026-12-12'),
  { id: 'r1', type: 'receive', itemId: 'botox', qty: 2, unitCost: 18000, receiveDate: '2026-12-03', createdAt: at('2026-12-03') }
];
const rowOf = (res, id) => res.rows.find(r => r.itemId === id);

// ── 1) 귀속 매출 비중 배분 ──
test('computeProductRoi: 한 카드에 여러 품목 → 재료원가 비중대로 카드 매출 배분(합 100%)', () => {
  const inv = deep(INV), txs = deep(TXS), visits = deep(VISITS);
  const res = R.computeProductRoi(inv, txs, visits, [], PERIOD, { now: NOW, procedures: PROCS });
  const b = rowOf(res, 'botox'), n = rowOf(res, 'needle');
  assert.equal(b.attributedRevenueWon, 140000);         // 100,000 × 90% + 50,000 × 100%
  assert.equal(n.attributedRevenueWon, 10000);          // 100,000 × 10%
  assert.equal(b.attributedRevenueWon + n.attributedRevenueWon, 150000, '배분 합 = 카드 매출 합');
  assert.equal(res.summary.attributedRevenueWon, res.summary.attributedOrderRevenueWon);
  // 사용처 Top 3
  assert.equal(b.topUses.length, 1);
  assert.deepEqual(b.topUses[0], { procId: 'p_botox', procName: '보톡스 이마', count: 2, revenueWon: 140000, costWon: 7200 });
  // 입력 불변 · 배열/맵 입력 모두 허용
  assert.deepEqual(inv, INV); assert.deepEqual(txs, TXS); assert.deepEqual(visits, VISITS);
  const res2 = R.computeProductRoi(Object.values(INV), TXS, VISITS, [], { start: '2026-12-01', end: '2026-12-31' }, { now: NOW, procedures: PROCS });
  assert.equal(rowOf(res2, 'botox').attributedRevenueWon, 140000);
  assert.equal(res2.period.days, 31);
});

// ── 2) 제품 ROI · 매입 대비 창출 (receiveHistory 폴백 포함) ──
test('computeProductRoi: 제품 ROI = 귀속매출 ÷ 소비원가 · 매입 대비 = 귀속매출 ÷ 기간매입액', () => {
  const rh = [
    { itemId: 'needle', receiveDate: '2026-12-05', totalQty: 10, unitPrice: 600 },
    { itemId: 'needle', receiveDate: '2026-11-20', totalQty: 99, unitPrice: 600 },   // 기간 밖
    { itemId: 'botox', receiveDate: '2026-12-03', totalQty: 2, unitPrice: 18000 }     // receive tx 가 있어 무시
  ];
  const res = R.computeProductRoi(INV, TXS, VISITS, [], PERIOD, { now: NOW, procedures: PROCS, receiveHistory: rh });
  const b = rowOf(res, 'botox'), n = rowOf(res, 'needle');
  assert.equal(b.consumeCostWon, 7200);
  assert.equal(b.productRoi, 19.44);                    // 140,000 / 7,200
  assert.equal(b.purchaseWon, 36000);
  assert.equal(b.purchaseSource, 'receive_tx');
  assert.equal(b.revenueOverPurchase, 3.89);            // 140,000 / 36,000
  assert.equal(n.purchaseWon, 6000);
  assert.equal(n.purchaseSource, 'receive_history');
  assert.equal(n.productRoi, 16.67);                    // 10,000 / 600
  assert.equal(n.revenueOverPurchase, 1.67);
  // 바우처(회차권) 매출도 4-1 규칙대로 귀속
  const vv = [visit('v3', '2026-12-15', [{ orderId: 'o3', procId: 'p_botox', procName: '보톡스 이마', orderType: 'sessions', voucherConsumed: true, voucherRef: 'vc1' }], [card('c3', 'o3')])];
  const res3 = R.computeProductRoi(INV, [use('t9', 'botox', -0.3, 18000, 'c3', '2026-12-15')], vv, [{ id: 'vc1', type: 'sessions', price: 300000, totalSessions: 5 }], PERIOD, { now: NOW });
  assert.equal(rowOf(res3, 'botox').attributedRevenueWon, 60000);
});

// ── 3) 회전율 · DOH ──
test('computeProductRoi: 회전율 = 사용량 ÷ 평균재고 · 연환산 · DOH · 기초 재구성/실사/현재고 근사', () => {
  const items = {
    x: { id: 'x', name: 'X', currentStock: 8, unitPrice: 1000 },
    y: { id: 'y', name: 'Y', currentStock: 5, unitPrice: 1000 },
    z: { id: 'z', name: 'Z', currentStock: 18, unitPrice: 1000 }
  };
  const period = { from: '2026-12-01', to: '2026-12-30' };   // 30일
  const txs = [
    { id: 'a1', type: 'receive', itemId: 'x', qty: 10, unitCost: 1000, createdAt: at('2026-12-02') },
    { id: 'a2', type: 'procedure_use', itemId: 'x', qty: -4, unitCost: 1000, createdAt: at('2026-12-15') },
    { id: 'a3', type: 'procedure_use', itemId: 'x', qty: -1, unitCost: 1000, createdAt: at('2026-12-31') },   // 기간 뒤
    { id: 'z1', type: 'procedure_use', itemId: 'z', qty: -2, unitCost: 1000, createdAt: at('2026-12-10') }
  ];
  const counts = [{ id: 'sc1', createdAt: at('2026-11-30', 18), items: [{ itemId: 'z', actualBase: 20 }] }];
  const res = R.computeProductRoi(items, txs, [], [], period, { now: NOW, stockCounts: counts });
  const x = rowOf(res, 'x');
  assert.equal(x.closingBase, 9);              // 현재 8 − 기간 뒤 변동(−1)
  assert.equal(x.openingBase, 3);              // 9 − (+10 −4)
  assert.equal(x.openingSource, 'ledger');
  assert.equal(x.avgStockBase, 6);
  assert.equal(x.useBase, 4);
  assert.equal(x.turnover, 0.6667);
  assert.equal(x.turnoverAnnual, 8.11);        // 0.6667 × 365/30
  assert.equal(x.doh, 45);                     // 30 / 0.6667
  const y = rowOf(res, 'y');                   // 기간 원장 없음 → 현재고 근사, 소비 0 → DOH null
  assert.equal(y.openingSource, 'current');
  assert.equal(y.openingBase, 5);
  assert.equal(y.turnover, 0);
  assert.equal(y.doh, null);
  assert.equal(y.turnoverAnnual, 0);
  const z = rowOf(res, 'z');                   // 기초 = 실사 20
  assert.equal(z.openingSource, 'stock_count');
  assert.equal(z.openingBase, 20);
  assert.equal(z.closingBase, 18);
  assert.equal(z.turnover, R.computeProductRoi(items, txs, [], [], period, { now: NOW, stockCounts: counts }).rows.find(r => r.itemId === 'z').turnover);
  assert.equal(z.turnover, 0.1053);            // 2 / 19
  // 과다: DOH > 180
  const big = { b: { id: 'b', name: 'B', currentStock: 100, unitPrice: 10 } };
  const r2 = R.computeProductRoi(big, [{ id: 'u', type: 'procedure_use', itemId: 'b', qty: -1, createdAt: at('2026-12-10') }], [], [], period, { now: NOW });
  assert.equal(r2.rows[0].status, 'overstock');
  assert.ok(r2.rows[0].doh > 180);
});

// ── 4) 데드스톡 ──
test('computeProductRoi: 90일 소비 0 + 재고 > 0 → 데드스톡 · 잠긴 자본 · openUnits 환산', () => {
  const now = Date.parse('2026-12-20T12:00:00+09:00');
  const items = {
    a: { id: 'a', name: '개봉만 남은 보톡스', currentStock: 0, contentQty: 100, contentUnit: 'U', unitPrice: 18000,
      openUnits: [{ openId: 'o1', status: 'active', remainingQty: 50, openedAt: at('2026-09-01'), expiresAt: at('2026-09-02') }] },
    b: { id: 'b', name: '최근 사용', currentStock: 3, unitPrice: 1000 },
    c: { id: 'c', name: '재고 0', currentStock: 0, unitPrice: 1000 },
    d: { id: 'd', name: '입고만 됨', currentStock: 2, unitPrice: 5000 }
  };
  const txs = [
    { id: 'x1', type: 'procedure_use', itemId: 'a', qty: -0.5, unitCost: 18000, createdAt: new Date(now - 100 * 86400000).toISOString() },
    { id: 'x2', type: 'procedure_use', itemId: 'b', qty: -1, unitCost: 1000, createdAt: new Date(now - 30 * 86400000).toISOString() },
    { id: 'x3', type: 'receive', itemId: 'd', qty: 2, unitCost: 5000, createdAt: new Date(now - 10 * 86400000).toISOString() }
  ];
  const res = R.computeProductRoi(items, txs, [], [], { from: '2026-12-01', to: '2026-12-20' }, { now });
  const a = rowOf(res, 'a');
  assert.equal(a.stockNowBase, 0.5);           // 개봉 잔량 50U ÷ 100U (만료돼도 재고로 센다)
  assert.equal(a.deadstock, true);
  assert.equal(a.lockedCapitalWon, 9000);
  assert.equal(a.status, 'deadstock');
  assert.equal(rowOf(res, 'b').deadstock, false);
  assert.equal(rowOf(res, 'c'), undefined, '재고·활동 없는 품목은 표에서 뺀다');
  const d = rowOf(res, 'd');
  assert.equal(d.deadstock, true);
  assert.equal(d.lockedCapitalWon, 10000);
  assert.equal(res.summary.deadstockCount, 2);
  assert.equal(res.summary.lockedCapitalWon, 19000);
  const L = R.summarizeLossAndDeadstock(res, txs, items, { from: '2026-12-01', to: '2026-12-20' });
  assert.equal(L.deadstockCount, 2);
  assert.equal(L.lockedCapitalWon, 19000);
  assert.deepEqual(L.deadstock.map(x => x.itemId), ['d', 'a']);   // 잠긴 자본 큰 순
});

// ── 5) 폐기 사유별 · 로스율 ──
test('summarizeLossAndDeadstock: 폐기 사유별 묶음 + 실사 부족 → 로스율 = (폐기+부족) ÷ 재료원가', () => {
  const items = {
    botox: { id: 'botox', name: '보톡스', contentQty: 100, contentUnit: 'U', unitPrice: 18000, currentStock: 2 },
    filler: { id: 'filler', name: '필러', unitPrice: 250000, currentStock: 1 },
    gauze: { id: 'gauze', name: '거즈', unitPrice: 8000, currentStock: 10 }
  };
  const d = (id, itemId, qty, unitCost, reason) => ({ id, type: 'dispose', itemId, qty, qtyBase: Math.abs(qty), unitCost, reason, createdAt: at('2026-12-11') });
  const txs = [
    { id: 'u1', type: 'procedure_use', itemId: 'botox', qty: -1, unitCost: 18000, createdAt: at('2026-12-10') },
    d('d1', 'botox', -0.2, 18000, 'expired_open'),
    d('d2', 'filler', -0.5, 250000, 'residual_single_use'),
    d('d3', 'gauze', -1, 8000, 'damaged'),
    d('d4', 'gauze', -1, 8000, 'manual_dispose'),
    d('d5', 'gauze', -1, 8000, 'recall'),
    { id: 'al', type: 'audit_loss', itemId: 'botox', qty: -0.5, costWon: 9000, createdAt: at('2026-12-20') },
    { id: 'ag', type: 'audit_gain', itemId: 'gauze', qty: 1, costWon: -8000, createdAt: at('2026-12-20') },
    { id: 'old', type: 'audit_loss', itemId: 'botox', qty: -1, costWon: 18000, createdAt: at('2026-11-20') }   // 기간 밖
  ];
  const res = R.computeProductRoi(items, txs, [], [], PERIOD, { now: NOW });
  assert.equal(rowOf(res, 'botox').consumeCostWon, 21600);     // 사용 18,000 + 폐기 3,600
  assert.equal(rowOf(res, 'botox').disposeLossWon, 3600);
  assert.equal(rowOf(res, 'gauze').disposeByReason.length, 2);  // manual(파손+수동) · recall
  assert.equal(rowOf(res, 'gauze').disposeByReason[0].key, 'manual');
  assert.equal(rowOf(res, 'gauze').disposeByReason[0].count, 2);
  const L = R.summarizeLossAndDeadstock(res, txs, items, PERIOD);
  assert.equal(L.disposeLossWon, 152600);
  assert.equal(L.disposeCount, 5);
  assert.deepEqual(L.disposeByReason.map(g => [g.key, g.costWon, g.count]),
    [['residual', 125000, 1], ['manual', 16000, 2], ['recall', 8000, 1], ['expiry', 3600, 1]]);
  assert.equal(L.disposeByReason[0].label, '잔량 폐기(싱글유즈)');
  assert.equal(L.disposeByReason[3].label, '유효기간·개봉 후 기한');
  assert.equal(L.auditLossWon, 9000);
  assert.equal(L.auditLossCount, 1);
  assert.equal(L.auditGainWon, 8000);
  assert.equal(L.totalMaterialCostWon, 170600);                // 21,600 + 125,000 + 24,000
  assert.equal(L.lossRatePct, 94.72);                          // 161,600 / 170,600
  assert.equal(R.fmtPct(L.lossRatePct), '94.7%');
  // 총 재료원가를 바깥에서 넘기면 그 값을 쓴다
  assert.equal(R.summarizeLossAndDeadstock(res, txs, items, PERIOD, { totalMaterialCostWon: 1616000 }).lossRatePct, 10);
});

// ── 6) 브랜드 단가 비교 ──
test('buildBrandComparison: products[] 그룹 · 원/기본단위 · 원/U · 사용단위별 오름차순', () => {
  const items = [
    { id: 'botox100', name: '보톡스 100U', contentQty: 100, contentUnit: 'U', unitPrice: 90000,
      products: [
        { id: 'pa', brand: '보툴렉스', productName: '보툴렉스 100U', spec: '100U/vial', packQty: 1, packPrice: 90000, isDefault: true },
        { id: 'pb', vendorName: '메디상사', productName: '메디톡신 100U', unitPrice: 120000 }
      ] },
    { id: 'botox50', name: '보톡스 50U', contentQty: 50, contentUnit: 'u', products: [{ id: 'pc', brand: '제오민', productName: '제오민 50U', packQty: 2, packPrice: 100000 }] },
    { id: 'gauze', name: '거즈', unitPrice: 8000 },
    { id: 'old', name: '단종품', unitPrice: 1, discontinued: true }
  ];
  const frozen = deep(items);
  const b = R.buildBrandComparison(items);
  assert.deepEqual(items, frozen);
  assert.equal(b.groups[0].usageUnit, 'u');
  assert.deepEqual(b.groups[0].rows.map(r => [r.brand, r.pricePerBase, r.pricePerUsage]),
    [['보툴렉스', 90000, 900], ['제오민', 50000, 1000], ['메디상사', 120000, 1200]]);
  assert.equal(b.groups[0].rows[2].brandSource, 'vendor');
  assert.equal(b.groups[0].minPerUsage, 900);
  assert.equal(b.groups[0].spreadPct, 33.33);
  const last = b.groups[b.groups.length - 1];
  assert.equal(last.usageUnit, null);                       // 함량 없는 품목은 마지막 그룹
  assert.equal(last.rows[0].itemId, 'gauze');
  assert.equal(last.rows[0].fromItem, true);
  assert.equal(last.rows[0].pricePerBase, 8000);
  assert.equal(last.rows[0].pricePerUsage, null);
  assert.ok(!b.rows.some(r => r.itemId === 'old'), '단종 품목은 기본 제외');
  assert.equal(b.byItem.botox100.length, 2);
  const one = R.buildBrandComparison(items, { itemId: 'old' });
  assert.equal(one.rows.length, 1);                         // 품목 지정 시 단종이어도 보여 준다
  assert.equal(R.fmtUnitPrice(900), '900원');
  assert.equal(R.fmtUnitPrice(12.5), '12.5원');
  assert.equal(R.fmtUnitPrice(null), '—');
});

// ── 7) 환원 제외 · 0 나누기 방어 ──
test('환원(refund) 쌍 제외 · 매출 0·매입 0·소비 0·카드 원가 0 방어', () => {
  const visits = [visit('v1', '2026-12-10', [order('o1', 100000)], [card('c1', 'o1')])];
  const txs = [
    use('t1', 'botox', -0.3, 18000, 'c1', '2026-12-10'),
    { id: 't1r', type: 'refund', itemId: 'botox', qty: 0.3, refundedFrom: 't1', cardId: 'c1', createdAt: at('2026-12-10', 13) },
    use('t2', 'needle', -1, 600, 'cX', '2026-12-10', { reverses: undefined }),
    { id: 't3', type: 'adjust', itemId: 'needle', qty: 1, unitCost: 600, refunded: true, createdAt: at('2026-12-10') },
    { id: 't4', type: 'procedure_use', itemId: 'needle', qty: -2, unitCost: 600, createdAt: at('2026-12-11') },
    { id: 't4r', type: 'adjust', itemId: 'needle', qty: 2, reverses: 't4', createdAt: at('2026-12-11') },
    { id: 'op', type: 'open', itemId: 'botox', qty: 0, cardId: 'c1', createdAt: at('2026-12-10') }
  ];
  const clean = R.excludeRefundedPairs(txs);
  assert.deepEqual(clean.map(t => t.id), ['t2', 'op']);
  const res = R.computeProductRoi(INV, txs, visits, [], PERIOD, { now: NOW });
  const b = rowOf(res, 'botox');
  assert.equal(b.consumeCostWon, 0);
  assert.equal(b.attributedRevenueWon, 0);      // 카드 c1 의 원가가 0 → 배분하지 않음
  assert.equal(b.productRoi, null);             // 소비원가 0
  assert.equal(b.revenueOverPurchase, null);    // 매입 0
  assert.equal(b.doh, null);                    // 소비 0
  const n = rowOf(res, 'needle');               // 카드 cX 는 기간 오더가 아님 → 매출 0, 원가 600 → ROI 0
  assert.equal(n.consumeCostWon, 600);
  assert.equal(n.productRoi, 0);
  const L = R.summarizeLossAndDeadstock({ rows: [] }, [], {}, PERIOD);
  assert.equal(L.lossRatePct, null);
  assert.equal(L.totalMaterialCostWon, 0);
  // 빈 입력도 예외 없이
  const empty = R.computeProductRoi(null, null, null, null, {}, {});
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.summary.empty, true);
  assert.equal(empty.summary.productRoi, null);
  // 4-1 결과는 그대로 (같은 입력, 환원 원본 제외)
  const roi = R.computeProcedureRoi(visits, txs, PROCS, {}, PERIOD, { inventory: INV });
  assert.equal(roi.rows[0].revenue, 100000);
});

test('정렬 헬퍼: 기본 귀속매출 ▼ · 상태 순위 · null 아래 · 품목명 오름차순부터', () => {
  const rows = [
    { itemId: 'a', name: '나', attributedRevenueWon: 100, doh: null, status: 'normal' },
    { itemId: 'b', name: '가', attributedRevenueWon: 300, doh: 30, status: 'deadstock' },
    { itemId: 'c', name: '다', attributedRevenueWon: 200, doh: 200, status: 'overstock' }
  ];
  assert.deepEqual(R.sortProductRows(rows).map(r => r.itemId), ['b', 'c', 'a']);
  let s = R.nextProductSort(R.PRODUCT_DEFAULT_SORT, 'doh');
  assert.deepEqual(s, { key: 'doh', dir: 'desc' });
  assert.deepEqual(R.sortProductRows(rows, s).map(r => r.itemId), ['c', 'b', 'a']);
  s = R.nextProductSort(s, 'doh');
  assert.deepEqual(R.sortProductRows(rows, s).map(r => r.itemId), ['b', 'c', 'a']);   // 오름차순에도 null 아래
  assert.deepEqual(R.nextProductSort(s, 'name'), { key: 'name', dir: 'asc' });
  assert.deepEqual(R.sortProductRows(rows, { key: 'name', dir: 'asc' }).map(r => r.itemId), ['b', 'a', 'c']);
  assert.deepEqual(R.sortProductRows(rows, { key: 'status', dir: 'desc' }).map(r => r.itemId), ['b', 'c', 'a']);
  assert.deepEqual(R.nextProductSort(s, null), R.PRODUCT_DEFAULT_SORT);
  assert.equal(R.PRODUCT_COLUMNS.length, 9);
  assert.equal(R.fmtDays(44.6), '45일');
  assert.equal(R.fmtTurnover(0.6667), '0.67회');
  assert.equal(R.fmtProductCell({ status: 'deadstock' }, { key: 'status', type: 'status' }), '💤 데드스톡');
});

// ── 8) 대시보드 탭 하네스 ──
function makeHarness(data) {
  const els = {};
  const el = id => els[id] || (els[id] = { id, innerHTML: '', textContent: '', style: {}, value: '' });
  const appended = [];
  const calls = [];
  const snap = list => ({ docs: list.map(x => ({ id: x.id, data: () => ({ ...x }) })) });
  function coll(name) {
    const q = {
      where() { return q; },
      async get() { calls.push(name); return snap(data[name] || []); },
      doc(id) { return { async get() { calls.push(name + '/' + id); return { exists: false, data: () => ({}) }; } }; }
    };
    return q;
  }
  const ctx = {
    console: { warn() {}, log() {}, info() {} },
    document: {
      getElementById: id => (id === 'erpDashProductModal' || id === 'erpDashDetailModal') ? (appended.find(a => a.id === id && !a.removed) || null) : el(id),
      createElement: () => { const o = { style: {}, innerHTML: '', removed: false }; o.remove = () => { o.removed = true; }; return o; },
      body: { appendChild(x) { appended.push(x); } }
    },
    db: { collection: coll },
    _isStockAdminUser: () => true,
    loadErpSettings: async () => ({}),
    _ensureInvItems: async () => data.inventory.map(x => ({ ...x })),
    ensureFeeData: async () => [],
    showTop() {},
    Date, Promise, JSON, Math, Object, Array, String, Number, Error, RegExp, isFinite
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['equipment.js', 'erp-core.js', 'erp-roi.js', 'erp-dashboard-tab.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  return { ctx, els, appended, calls };
}

test('탭 하네스: [제품·브랜드 ROI] 표·정렬·상세 모달·토글 / [로스·누출] / 요약 카드 실데이터 · alert/confirm 미사용', async () => {
  const nowIso = new Date().toISOString();
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const old = new Date(Date.now() - 120 * 86400000).toISOString();
  const data = {
    inventory: [
      { id: 'botox', name: '보톡스 100U', contentQty: 100, contentUnit: 'U', unitPrice: 18000, currentStock: 2,
        products: [{ id: 'pa', brand: '보툴렉스', productName: '보툴렉스 100U', packQty: 1, packPrice: 90000, isDefault: true },
          { id: 'pb', brand: '제오민', productName: '제오민 100U', unitPrice: 110000 }] },
      { id: 'dead', name: '안 쓰는 앰플', unitPrice: 30000, currentStock: 3 }
    ],
    visits: [visit('v1', today, [order('o1', 100000)], [card('c1', 'o1')])],
    inventoryTransactions: [
      { id: 't1', type: 'procedure_use', itemId: 'botox', qty: -0.3, unitCost: 18000, cardId: 'c1', visitId: 'v1', procId: 'p_botox', createdAt: nowIso },
      { id: 't2', type: 'dispose', itemId: 'botox', qty: -0.2, qtyBase: 0.2, unitCost: 18000, reason: 'expired_open', createdAt: nowIso },
      { id: 't3', type: 'audit_loss', itemId: 'botox', qty: -0.1, costWon: 1800, createdAt: nowIso },
      { id: 't0', type: 'procedure_use', itemId: 'dead', qty: -1, unitCost: 30000, createdAt: old }
    ],
    receiveHistory: [], stockCounts: [], procedures: [], erpEquipment: []
  };
  const h = makeHarness(data);
  await h.ctx.ErpDashTab.init(true);
  assert.ok(h.calls.includes('receiveHistory'));
  assert.ok(h.calls.filter(c => c === 'inventoryTransactions').length >= 2, '기간 + 최근 90일 원장');
  // 요약 카드: 폐기 3,600 + 실사 부족 1,800 = 5,400 · 데드스톡 90,000
  const sum = h.els.erpDashSummary.innerHTML;
  assert.match(sum, /폐기·부족 손실/);
  assert.match(sum, /5,400원/);
  assert.match(sum, /데드스톡 \(잠긴 자본\)/);
  assert.match(sum, /90,000원/);
  assert.match(sum, /시술 1종 \/ 1건/);              // 4-2 요약은 그대로

  h.ctx.ErpDashTab.setSub('brand');
  let body = h.els.erpDashBody.innerHTML;
  assert.equal((body.match(/<th onclick="ErpDashTab\.productSortBy/g) || []).length, 9);
  assert.match(body, /귀속매출 <span[^>]*>▼/);
  assert.match(body, /보톡스 100U/);
  assert.match(body, /100,000원/);                    // 보톡스 귀속매출
  assert.match(body, /11\.11×/);                      // 100,000 ÷ (사용 5,400 + 폐기 3,600)
  assert.match(body, /💤 데드스톡/);
  h.ctx.ErpDashTab.productSortBy('doh');
  assert.match(h.els.erpDashBody.innerHTML, /DOH <span[^>]*>▼/);
  h.ctx.ErpDashTab.productSortBy('doh');
  assert.match(h.els.erpDashBody.innerHTML, /DOH <span[^>]*>▲/);
  // 토글 섹션
  assert.doesNotMatch(h.els.erpDashBody.innerHTML, /erpDashDeadList/);
  h.ctx.ErpDashTab.toggleSection('dead');
  body = h.els.erpDashBody.innerHTML;
  assert.match(body, /id="erpDashDeadList"/);
  assert.match(body, /안 쓰는 앰플/);
  assert.match(body, /합계 1품목/);
  h.ctx.ErpDashTab.toggleSection('brand');
  body = h.els.erpDashBody.innerHTML;
  assert.match(body, /id="erpDashBrandList"/);
  assert.match(body, /원\/u/);
  assert.match(body, /900원/);                        // 보툴렉스 90,000 ÷ 100U
  assert.match(body, /1,100원/);                      // 제오민
  // 상세 모달 (화면 안 창)
  h.ctx.ErpDashTab.openProductDetail('botox');
  const modal = h.appended.find(a => a.id === 'erpDashProductModal' && !a.removed);
  assert.ok(modal, '모달이 붙는다');
  assert.match(modal.innerHTML, /사용처 시술 Top 3/);
  assert.match(modal.innerHTML, /보톡스 이마/);
  assert.match(modal.innerHTML, /폐기 사유별/);
  assert.match(modal.innerHTML, /유효기간·개봉 후 기한/);
  assert.match(modal.innerHTML, /제품·브랜드 단가/);
  assert.match(modal.innerHTML, /보툴렉스/);
  h.ctx.ErpDashTab.closeProductDetail();
  assert.equal(modal.removed, true);

  h.ctx.ErpDashTab.setSub('loss');
  body = h.els.erpDashBody.innerHTML;
  assert.match(body, /로스율/);
  assert.match(body, /60\.0%/);                       // (3,600 + 1,800) ÷ 9,000
  assert.match(body, /id="erpDashLossReasons"/);
  assert.match(body, /유효기간·개봉 후 기한/);
  assert.match(body, /실사 부족\(audit_loss\) 1건/);
  assert.match(body, /showTop\('stockAlerts'\)/);

  const tab = fs.readFileSync(path.join(ROOT, 'erp-dashboard-tab.js'), 'utf8');
  assert.doesNotMatch(tab, /\b(alert|confirm|prompt)\s*\(/);
  const html = fs.readFileSync(path.join(ROOT, 'staff.html'), 'utf8');
  assert.ok(html.includes('<script src="erp-roi.js?v=20261220g"></script>'));
  assert.ok(html.includes('<script src="erp-dashboard-tab.js?v=20261220g"></script>'));
});

test('탭 하네스: 기간 데이터가 없으면 제품 빈 상태 안내 + 로스 바로가기 유지', async () => {
  const h = makeHarness({ inventory: [], visits: [], inventoryTransactions: [] });
  await h.ctx.ErpDashTab.init(true);
  h.ctx.ErpDashTab.setSub('brand');
  assert.match(h.els.erpDashBody.innerHTML, /선택한 기간에 제품 데이터가 없습니다/);
  h.ctx.ErpDashTab.setSub('loss');
  assert.match(h.els.erpDashBody.innerHTML, /showTop\('stockAlerts'\)/);
  assert.match(h.els.erpDashSummary.innerHTML, /폐기·부족 손실/);
});
