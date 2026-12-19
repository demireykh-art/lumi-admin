// ERP 2-2 — erp-core.js 차감 엔진 v2 (buildDeductionPlanV2 · buildRefundPlanV2)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const E = createRequire(import.meta.url)('../../erp-core.js');

const NOW = new Date('2026-12-20T09:00:00Z');
const H = 3600 * 1000;
const at = (h) => new Date(NOW.getTime() + h * H);
const iso = (h) => at(h).toISOString();

function botox(extra) {
  return Object.assign({ id: 'btx', name: '보톡스 100U', unit: '개', contentQty: 100, contentUnit: 'U',
    openPolicy: 'reuse_until_expiry', openValidHours: 24, unitPrice: 50000,
    locations: { '5층-처치실': 3 } }, extra || {});
}
function filler(extra) {
  return Object.assign({ id: 'fil', name: '필러 1cc', unit: '개', contentQty: 1, contentUnit: 'cc',
    openPolicy: 'single_use_dispose', purchasePrice: 300000, purchaseQty: 2,
    locations: { '4층-시술실': 2, '5층-처치실': 1 } }, extra || {});
}
// 계획 적용 후 item (2-3 이 할 일을 흉내)
function apply(item, plan) {
  const locations = { ...item.locations };
  for (const [loc, q] of Object.entries(plan.fromSealed)) locations[loc] = Math.round((locations[loc] - q) * 1e4) / 1e4;
  return { ...item, locations, openUnits: plan.openUnits };
}
const actives = (p) => p.openUnits.filter(o => o.status === 'active');
// 불변 확인 래퍼
function plan(item, need, now) {
  const before = structuredClone(item);
  const p = E.buildDeductionPlanV2(item, need, now);
  assert.deepEqual(item, before, '입력 item 이 바뀌면 안 된다');
  return p;
}
function refund(item, tx, now) {
  const bi = structuredClone(item), bt = structuredClone(tx);
  const p = E.buildRefundPlanV2(item, tx, now);
  assert.deepEqual(item, bi); assert.deepEqual(tx, bt);
  return p;
}

test('export: window/module 양쪽', () => {
  assert.equal(typeof E.buildDeductionPlanV2, 'function');
  assert.equal(typeof E.buildRefundPlanV2, 'function');
  assert.equal(typeof globalThis.ErpCore.buildDeductionPlanV2, 'function');
  assert.equal(typeof globalThis.ErpCore.buildRefundPlanV2, 'function');
});

test('시나리오 1: 개봉 30U → 누적 40U → 잔량 30U → 만료 후엔 sealed 에서 새로 개봉', () => {
  let item = botox();
  // 30U: 1개 개봉 → 70U
  const p1 = plan(item, 0.3, NOW);
  assert.equal(p1.ok, true);
  assert.deepEqual(p1.fromSealed, { '5층-처치실': 1 });
  assert.deepEqual(p1.locBreakdown, p1.fromSealed);
  assert.equal(p1.openCreated.length, 1);
  assert.equal(p1.openCreated[0].status, 'active');
  assert.equal(p1.openCreated[0].remainingQty, 70);
  assert.equal(p1.openCreated[0].openedAt, NOW.toISOString());
  assert.equal(p1.openCreated[0].expiresAt, iso(24));
  assert.deepEqual(p1.openTx.map(t => [t.action, t.qty]), [['open', 0]]);
  assert.equal(p1.usageQty, 30);
  assert.equal(p1.usageUnit, 'u');
  assert.equal(p1.unitCost, 50000);
  assert.equal(p1.costWon, 15000);
  assert.equal(p1.sealedRemainBase, 2);
  item = apply(item, p1);
  const oid = p1.openCreated[0].openId;

  // 40U 누적: 개봉분에서만 → 30U
  const p2 = plan(item, 0.4, at(2));
  assert.deepEqual(p2.fromSealed, {});
  assert.deepEqual(p2.openBreakdown, { [oid]: 40 });
  assert.deepEqual(p2.fromOpen, [{ openId: oid, loc: '5층-처치실', usageUsed: 40, remainAfter: 30 }]);
  assert.equal(actives(p2)[0].remainingQty, 30);
  assert.deepEqual(p2.openTx, []);
  item = apply(item, p2);

  // 만료(24h 정각 = expiresAt <= now): 잔량 30U 를 쓰지 않고 sealed 에서 1개 개봉
  const p3 = plan(item, 0.2, at(24));
  assert.equal(p3.ok, true);
  assert.deepEqual(p3.openBreakdown, {});
  assert.deepEqual(p3.fromOpen, []);
  assert.deepEqual(p3.expiredOpen, [oid]);
  assert.deepEqual(p3.fromSealed, { '5층-처치실': 1 });
  assert.equal(p3.openCreated[0].remainingQty, 80);
  assert.equal(p3.openUnits.find(o => o.openId === oid).remainingQty, 30, '만료분은 건드리지 않는다');
  assert.equal(p3.sealedRemainBase, 1);
});

test('시나리오 2: 잔량 부족 → openUnits 2개 오래된 순 소진 + sealed 추가 개봉', () => {
  const item = botox({ locations: { '5층-처치실': 2, '4층-시술실': 1 }, openUnits: [
    { openId: 'newer', status: 'active', loc: '5층-처치실', contentQty: 100, contentUnit: 'U', remainingQty: 30, openedAt: iso(-1), expiresAt: iso(23) },
    { openId: 'older', status: 'active', loc: '4층-시술실', contentQty: 100, contentUnit: 'U', remainingQty: 20, openedAt: iso(-5), expiresAt: iso(19) },
  ] });
  const p = plan(item, 0.8, NOW); // 80U = 20 + 30 + 새 개봉 30U
  assert.equal(p.ok, true);
  assert.deepEqual(p.fromOpen.map(x => x.openId), ['older', 'newer']);
  assert.deepEqual(p.openBreakdown, { older: 20, newer: 30 });
  assert.deepEqual(p.closeOpen, ['older', 'newer']);
  assert.deepEqual(p.openClosed, [{ openId: 'older', closeReason: 'empty' }, { openId: 'newer', closeReason: 'empty' }]);
  for (const id of ['older', 'newer']) {
    const ou = p.openUnits.find(o => o.openId === id);
    assert.equal(ou.status, 'empty'); assert.equal(ou.closeReason, 'empty'); assert.equal(ou.remainingQty, 0);
  }
  const closeTx = p.openTx.filter(t => t.action === 'close');
  assert.deepEqual(closeTx.map(t => [t.openId, t.qty, t.closeReason]), [['older', 0, 'empty'], ['newer', 0, 'empty']]);
  assert.deepEqual(p.fromSealed, { '5층-처치실': 1 }); // 재고 많은 장소 우선
  assert.equal(p.openCreated.length, 1);
  assert.equal(p.openCreated[0].remainingQty, 70);
  assert.equal(p.sealedRemainBase, 2);
});

test('reuse: 정수 개는 그대로 차감하고 마지막 1개만 개봉 (2.3개 → 3개, 70U)', () => {
  const p = plan(botox(), 2.3, NOW);
  assert.deepEqual(p.fromSealed, { '5층-처치실': 3 });
  assert.equal(p.openCreated.length, 1);
  assert.equal(p.openCreated[0].remainingQty, 70);
  assert.equal(actives(p).length, 1);
  // 딱 정수면 openUnit 을 만들지 않는다
  const p2 = plan(botox(), 2, NOW);
  assert.deepEqual(p2.fromSealed, { '5층-처치실': 2 });
  assert.deepEqual(p2.openCreated, []);
  assert.deepEqual(p2.openTx, []);
});

test('시나리오 3: single_use_dispose — 0.8cc 사용, 0.2cc 즉시 폐기 tx, openUnit disposed', () => {
  const p = plan(filler(), 0.8, NOW);
  assert.equal(p.ok, true);
  assert.deepEqual(p.fromSealed, { '4층-시술실': 1 });
  assert.equal(p.openCreated.length, 1);
  const ou = p.openCreated[0];
  assert.equal(ou.status, 'disposed');
  assert.equal(ou.remainingQty, 0);
  assert.equal(p.openUnits.find(o => o.openId === ou.openId).status, 'disposed');
  assert.deepEqual(actives(p), []);
  assert.equal(p.disposeTx.length, 1);
  const d = p.disposeTx[0];
  assert.equal(d.type, 'dispose');
  assert.equal(d.reason, 'residual_single_use');
  assert.equal(d.qtyBase, 0.2);
  assert.equal(d.qty, -0.2);
  assert.equal(d.usageQty, 0.2);
  assert.equal(d.openId, ou.openId);
  assert.equal(p.unitCost, 150000);
  assert.equal(d.costWon, 30000);
  assert.equal(p.costWon, 120000);
  assert.equal(p.disposal[0].reason, 'residual_single_use');
  assert.equal(p.sealedRemainBase, 2);
});

test('openPolicy none: 개봉 없이 base 차감, 재고 많은 장소 우선', () => {
  const item = { id: 'g', unit: '개', openPolicy: 'none', unitPrice: 100, locations: { A: 2, B: 5 },
    openUnits: [{ openId: 'x', status: 'active', remainingQty: 1, openedAt: iso(-1), expiresAt: iso(10) }] };
  const p = plan(item, 6, NOW);
  assert.deepEqual(p.fromSealed, { B: 5, A: 1 });
  assert.deepEqual(p.fromOpen, []);
  assert.deepEqual(p.openCreated, []);
  assert.deepEqual(p.openTx, []);
  assert.equal(p.usageUnit, '개');
  assert.equal(p.usageQty, 6);
  assert.equal(p.costWon, 600);
});

test('시나리오 4: 재고 부족 SHORT — ok false · shortageBase · 부분 적용 없음', () => {
  const item = botox({ locations: { '5층-처치실': 1 }, openUnits: [
    { openId: 'o1', status: 'active', loc: '5층-처치실', contentQty: 100, contentUnit: 'U', remainingQty: 40, openedAt: iso(-1), expiresAt: iso(10) },
    { openId: 'exp', status: 'active', loc: '5층-처치실', contentQty: 100, contentUnit: 'U', remainingQty: 90, openedAt: iso(-30), expiresAt: iso(-6) },
  ] });
  const p = plan(item, 2, NOW); // 쓸 수 있는 건 0.4 + 1 = 1.4 (만료 0.9 는 제외)
  assert.equal(p.ok, false);
  assert.equal(p.shortageBase, 0.6);
  assert.deepEqual(p.fromSealed, {});
  assert.deepEqual(p.fromOpen, []);
  assert.deepEqual(p.openCreated, []);
  assert.deepEqual(p.openTx, []);
  assert.deepEqual(p.disposeTx, []);
  assert.deepEqual(p.openUnits, item.openUnits);
});

test('need <= 0 → 빈 계획', () => {
  const p = plan(botox(), 0, NOW);
  assert.equal(p.ok, true);
  assert.deepEqual(p.fromSealed, {});
  assert.deepEqual(p.openCreated, []);
});

test('시나리오 5-①: 환원 — active openUnit 잔량으로 복원 (원래 openBreakdown 먼저, 함량 상한)', () => {
  const item = botox({ locations: { '5층-처치실': 2 }, openUnits: [
    { openId: 'a', status: 'active', loc: '5층-처치실', contentQty: 100, contentUnit: 'U', remainingQty: 30, openedAt: iso(-1), expiresAt: iso(20) },
    { openId: 'b', status: 'active', loc: '5층-처치실', contentQty: 100, contentUnit: 'U', remainingQty: 90, openedAt: iso(-3), expiresAt: iso(20) },
  ] });
  const tx = { id: 'tx1', type: 'use', qty: -0.4, openBreakdown: { b: 40 }, locBreakdown: {} };
  const p = refund(item, tx, NOW);
  assert.equal(p.ok, true);
  assert.equal(p.refundBase, 0.4);
  assert.equal(p.refundUsage, 40);
  // b 에 10U(100 상한) → 나머지 30U 는 a
  assert.deepEqual(p.toOpen, [{ openId: 'b', usageAdded: 10, remainAfter: 100 }, { openId: 'a', usageAdded: 30, remainAfter: 60 }]);
  assert.deepEqual(p.openBreakdown, { b: 10, a: 30 });
  assert.deepEqual(p.toSealed, {});
  assert.equal(p.mode, 'open');
  assert.deepEqual(p.locationsAfter, item.locations);
  assert.equal(p.tx.type, 'refund');
  assert.equal(p.tx.qty, 0.4);
  assert.equal(p.tx.refTxId, 'tx1');
});

test('시나리오 5-②: 환원 — active 개봉분 없으면 sealed locBreakdown 역순 복원', () => {
  const item = filler({ locations: { '4층-시술실': 0, '5층-처치실': 0 } });
  const tx = { id: 'tx2', qty: -2.5, locBreakdown: { '4층-시술실': 2, '5층-처치실': 1 } };
  const p = refund(item, tx, NOW);
  assert.equal(p.mode, 'sealed');
  assert.deepEqual(p.toOpen, []);
  assert.deepEqual(p.toSealed, { '5층-처치실': 1, '4층-시술실': 1.5 });
  assert.deepEqual(p.locationsAfter, { '4층-시술실': 1.5, '5층-처치실': 1 });
  assert.deepEqual(p.tx.locBreakdown, p.toSealed);
});

test('환원: 만료된 openUnit 은 복원 대상 아님 · locBreakdown 없으면 기본 장소', () => {
  const item = botox({ defaultLocation: '5층-처치실', locations: { '5층-처치실': 1 }, openUnits: [
    { openId: 'e', status: 'active', loc: '5층-처치실', contentQty: 100, remainingQty: 10, openedAt: iso(-30), expiresAt: iso(-1) },
  ] });
  const p = refund(item, { qty: -1 }, NOW);
  assert.deepEqual(p.toOpen, []);
  assert.deepEqual(p.toSealed, { '5층-처치실': 1 });
  assert.equal(p.locationsAfter['5층-처치실'], 2);
  assert.equal(p.openUnits[0].remainingQty, 10);
});

test('차감 → 환원 왕복: 30U 쓰고 되돌리면 개봉분 100U', () => {
  const item = botox();
  const p1 = plan(item, 0.3, NOW);
  const after = apply(item, p1);
  const tx = { qty: -0.3, openBreakdown: p1.openBreakdown, locBreakdown: p1.locBreakdown };
  const r = refund(after, tx, at(1));
  assert.equal(r.toOpen[0].remainAfter, 100);
  assert.deepEqual(r.toSealed, {});
});
