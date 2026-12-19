// ERP 1-1 — erp-core.js planConsume (개봉 잔량 선소진)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const E = createRequire(import.meta.url)('../../erp-core.js');

const NOW = new Date('2026-12-19T10:00:00Z');
const H = 3600 * 1000;

function botox(extra) {
  return Object.assign({ id: 'btx', unit: '개', contentQty: 100, contentUnit: 'U',
    openPolicy: 'reuse_until_expiry', openValidHours: 24, locations: { '5층-처치실': 3 } }, extra || {});
}
// 계획을 적용한 다음 상태의 item (뒤 작업이 할 일을 테스트에서 흉내)
function apply(item, plan) {
  const locations = { ...item.locations };
  for (const [loc, q] of Object.entries(plan.fromSealed)) locations[loc] = Math.round((locations[loc] - q) * 1e4) / 1e4;
  return { ...item, locations, openUnits: plan.openUnits };
}
const actives = (p) => p.openUnits.filter(o => o.status === 'active');

test('보톡스 30U: 새 낱개 개봉 → 잔량 70U · 24h', () => {
  const p = E.planConsume(botox(), 0.3, NOW);
  assert.equal(p.ok, true);
  assert.equal(p.needBase, 0.3);
  assert.equal(p.needUsage, 30);
  assert.equal(p.contentQty, 100);
  assert.deepEqual(p.fromSealed, { '5층-처치실': 1 });
  assert.equal(p.newOpen.length, 1);
  assert.equal(p.newOpen[0].remainingQty, 70);
  assert.equal(p.newOpen[0].loc, '5층-처치실');
  assert.equal(new Date(p.newOpen[0].expiresAt).getTime(), NOW.getTime() + 24 * H);
  assert.equal(actives(p).length, 1);
  assert.equal(actives(p)[0].remainingQty, 70);
  assert.ok(actives(p)[0].openId);
  assert.equal(p.sealedRemainBase, 2);
  assert.deepEqual(p.fromOpen, []);
  assert.deepEqual(p.disposal, []);
});

test('이어쓰기: 25U 는 openUnit 에서 → 45U, sealed 그대로', () => {
  const item2 = apply(botox(), E.planConsume(botox(), 0.3, NOW));
  const p = E.planConsume(item2, 0.25, new Date(NOW.getTime() + H));
  assert.equal(p.ok, true);
  assert.deepEqual(p.fromSealed, {});
  assert.equal(p.fromOpen.length, 1);
  assert.equal(p.fromOpen[0].usageUsed, 25);
  assert.equal(p.fromOpen[0].remainAfter, 45);
  assert.equal(actives(p)[0].remainingQty, 45);
  assert.equal(p.sealedRemainBase, 2);
  assert.deepEqual(p.newOpen, []);
});

test('30U + 30U → 잔량 40U', () => {
  const i2 = apply(botox(), E.planConsume(botox(), 0.3, NOW));
  const p = E.planConsume(i2, 0.3, NOW);
  assert.equal(actives(p)[0].remainingQty, 40);
  assert.deepEqual(p.fromSealed, {});
});

test('잔량 45U 에 50U 요청 → 45U 소진 + 새 낱개 5U → 95U', () => {
  const item = botox({ locations: { '5층-처치실': 2 }, openUnits: [
    { openId: 'o1', status: 'active', loc: '5층-처치실', contentQty: 100, contentUnit: 'U',
      remainingQty: 45, openedAt: NOW.toISOString(), expiresAt: new Date(NOW.getTime() + 20 * H).toISOString() }] });
  const p = E.planConsume(item, 0.5, NOW);
  assert.equal(p.ok, true);
  assert.deepEqual(p.closeOpen, ['o1']);
  assert.deepEqual(p.fromOpen, [{ openId: 'o1', loc: '5층-처치실', usageUsed: 45, remainAfter: 0 }]);
  assert.equal(p.openUnits.find(o => o.openId === 'o1').status, 'empty');
  assert.deepEqual(p.fromSealed, { '5층-처치실': 1 });
  assert.equal(p.newOpen.length, 1);
  assert.equal(p.newOpen[0].remainingQty, 95);
  assert.equal(p.sealedRemainBase, 1);
});

test('FIFO: 오래된 20U 먼저 전부, 새것 10U', () => {
  const item = botox({ openUnits: [
    { openId: 'new', status: 'active', loc: 'A', remainingQty: 100, openedAt: new Date(NOW.getTime() - 1 * H).toISOString(), expiresAt: new Date(NOW.getTime() + 23 * H).toISOString() },
    { openId: 'old', status: 'active', loc: 'A', remainingQty: 20, openedAt: new Date(NOW.getTime() - 5 * H).toISOString(), expiresAt: new Date(NOW.getTime() + 19 * H).toISOString() },
  ] });
  const p = E.planConsume(item, 0.3, NOW);
  assert.deepEqual(p.fromOpen.map(x => [x.openId, x.usageUsed, x.remainAfter]), [['old', 20, 0], ['new', 10, 90]]);
  assert.deepEqual(p.closeOpen, ['old']);
  assert.deepEqual(p.fromSealed, {});
});

test('만료된 openUnit 은 쓰지 않고 sealed 에서 연다', () => {
  const item = botox({ openUnits: [
    { openId: 'exp', status: 'active', loc: '5층-처치실', remainingQty: 70,
      openedAt: new Date(NOW.getTime() - 24 * H).toISOString(), expiresAt: NOW.toISOString() }] });
  const p = E.planConsume(item, 0.3, NOW);
  assert.deepEqual(p.fromOpen, []);
  assert.deepEqual(p.fromSealed, { '5층-처치실': 1 });
  const exp = p.openUnits.find(o => o.openId === 'exp');
  assert.equal(exp.status, 'active');
  assert.equal(exp.remainingQty, 70);
  assert.equal(p.newOpen.length, 1);
});

test('정수 개 꽉 채우기: 2.3 vial → 3개 열고 마지막 1개만 70U 남김', () => {
  const p = E.planConsume(botox(), 2.3, NOW);
  assert.equal(p.ok, true);
  assert.deepEqual(p.fromSealed, { '5층-처치실': 3 });
  assert.equal(p.newOpen.length, 1);
  assert.equal(p.newOpen[0].remainingQty, 70);
  // 딱 떨어지면 openUnit 없음
  const q = E.planConsume(botox(), 2, NOW);
  assert.deepEqual(q.newOpen, []);
  assert.equal(q.openUnits.length, 0);
  assert.deepEqual(q.fromSealed, { '5층-처치실': 2 });
});

test('openValidHours 없으면 24h, 지정하면 그 값', () => {
  const p = E.planConsume(botox({ openValidHours: undefined }), 0.3, NOW.getTime());
  assert.equal(new Date(p.newOpen[0].expiresAt).getTime(), NOW.getTime() + 24 * H);
  const q = E.planConsume(botox({ openValidHours: 4 }), 0.3, NOW.toISOString());
  assert.equal(new Date(q.newOpen[0].expiresAt).getTime(), NOW.getTime() + 4 * H);
});

test('필러 single_use_dispose 0.8cc → 1.2cc 폐기', () => {
  const item = { id: 'fl', baseUnit: '시린지', contentQty: 2, contentUnit: 'cc',
    openPolicy: 'single_use_dispose', locations: { '5층-처치실': 2 } };
  const p = E.planConsume(item, 0.4, NOW);
  assert.equal(p.ok, true);
  assert.equal(p.needUsage, 0.8);
  assert.deepEqual(p.disposal, [{ usageQty: 1.2, baseQty: 0.6, reason: 'residual_single_use' }]);
  assert.equal(p.openUnits.length, 1);
  assert.equal(p.openUnits[0].status, 'disposed');
  assert.equal(p.openUnits[0].remainingQty, 0);
  assert.deepEqual(p.newOpen, []);
  assert.deepEqual(p.fromSealed, { '5층-처치실': 1 });
  assert.equal(p.sealedRemainBase, 1);
  // 딱 떨어지면 폐기 없음
  assert.deepEqual(E.planConsume(item, 1, NOW).disposal, []);
});

test('openPolicy none: 많은 장소부터 그리디', () => {
  const item = { id: 'sy', unit: '개', locations: { A: 10, B: 5 } };
  const p = E.planConsume(item, 12, NOW);
  assert.equal(p.ok, true);
  assert.deepEqual(p.fromSealed, { A: 10, B: 2 });
  assert.equal(p.sealedRemainBase, 3);
  assert.deepEqual(p.newOpen, []);
  assert.equal(p.contentQty, 1);
  assert.equal(p.needUsage, 12);
});

test('SHORT: 3 vial 에 4 vial → ok false, 부분 적용 없음', () => {
  const item = botox({ openUnits: [] });
  const p = E.planConsume(item, 4, NOW);
  assert.equal(p.ok, false);
  assert.equal(p.shortageBase, 1);
  assert.deepEqual(p.fromOpen, []);
  assert.deepEqual(p.newOpen, []);
  assert.deepEqual(p.disposal, []);
  assert.deepEqual(p.closeOpen, []);
  assert.deepEqual(p.fromSealed, {});
  assert.deepEqual(p.openUnits, []);
  // 개봉 잔량 포함 계산: 0.5 vial 열린 것 + 3 sealed = 3.5 → 4 요청 시 0.5 부족
  const q = E.planConsume(botox({ openUnits: [{ openId: 'o', status: 'active', remainingQty: 50,
    openedAt: NOW.toISOString(), expiresAt: new Date(NOW.getTime() + H).toISOString() }] }), 4, NOW);
  assert.equal(q.ok, false);
  assert.equal(q.shortageBase, 0.5);
  assert.equal(q.openUnits[0].remainingQty, 50);
  // none 정책 SHORT
  assert.equal(E.planConsume({ locations: { A: 1 } }, 2, NOW).shortageBase, 1);
});

test('needBase <= 0 → 빈 계획', () => {
  const p = E.planConsume(botox(), 0, NOW);
  assert.equal(p.ok, true);
  assert.deepEqual(p.fromSealed, {});
  assert.deepEqual(p.newOpen, []);
  assert.equal(p.sealedRemainBase, 3);
});

test('입력 item · openUnits 불변', () => {
  const ou = { openId: 'o1', status: 'active', loc: '5층-처치실', remainingQty: 45,
    openedAt: NOW.toISOString(), expiresAt: new Date(NOW.getTime() + 20 * H).toISOString() };
  const openUnits = [ou];
  const locations = { '5층-처치실': 2 };
  const item = botox({ locations, openUnits });
  const snap = JSON.stringify(item);
  const p = E.planConsume(item, 0.5, NOW);
  assert.equal(JSON.stringify(item), snap);
  assert.equal(item.openUnits, openUnits);
  assert.equal(item.locations, locations);
  assert.equal(openUnits.length, 1);
  assert.equal(ou.remainingQty, 45);
  assert.equal(ou.status, 'active');
  assert.notEqual(p.openUnits, openUnits);
  assert.notEqual(p.openUnits[0], ou);
  E.planConsume(item, 10, NOW); // SHORT 도 불변
  assert.equal(JSON.stringify(item), snap);
});
