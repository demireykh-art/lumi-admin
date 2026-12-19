// equipment.js 단위 테스트 — ERP 장비 원가(샷당 원가·팁 원가·검증·문서 생성)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const E = createRequire(import.meta.url)('../../equipment.js');

test('calcShotCost: (구입가+유지보수)/정격샷', () => {
  assert.equal(E.calcShotCost({ purchasePrice: 30000000, totalShots: 300000 }), 100);
  assert.equal(E.calcShotCost({ purchasePrice: 30000000, maintenance: 3000000, totalShots: 300000 }), 110);
});

test('calcShotCost: 수동 보정값 우선', () => {
  assert.equal(E.calcShotCost({ purchasePrice: 30000000, totalShots: 300000, shotCostManual: 90 }), 90);
});

test('calcShotCost: totalShots 0 이면 null (수동값 없음)', () => {
  assert.equal(E.calcShotCost({ purchasePrice: 30000000, totalShots: 0 }), null);
  assert.equal(E.calcShotCost({}), null);
});

test('calcShotCost: 소수 2자리 반올림', () => {
  assert.equal(E.calcShotCost({ purchasePrice: 1000, totalShots: 3 }), 333.33);
});

test('equipmentCost: 샷 × 샷당 원가, 계산 불가면 0', () => {
  const eq = { purchasePrice: 30000000, totalShots: 300000 };
  assert.equal(E.equipmentCost(eq, 300), 30000);
  assert.equal(E.equipmentCost({ totalShots: 0 }, 300), 0);
});

test('tipCost: (사용횟수/팁당횟수) × 재고 단가', () => {
  assert.equal(E.tipCost({ itemId: 'inv_tip', usesPerUnit: 100 }, { unitPrice: 3000 }, 250), 7500);
  assert.equal(E.tipCost({ itemId: 'inv_tip', usesPerUnit: 0 }, { unitPrice: 3000 }, 250), 0);
  // _invUnitPrice 와 같은 규칙: unitPrice 없으면 purchasePrice/purchaseQty
  assert.equal(E.tipCost({ itemId: 'x', usesPerUnit: 1 }, { purchasePrice: 30000, purchaseQty: 10 }, 2), 6000);
  assert.equal(E.invUnitPrice(null), 0);
  assert.equal(E.invUnitPrice({ unitPrice: 72.6 }), 73);
});

test('validateEquipment', () => {
  const good = { name: '포텐자', kind: 'rft', purchasePrice: 30000000, totalShots: 300000 };
  assert.equal(E.validateEquipment({ ...good, name: '' }).ok, false);
  assert.equal(E.validateEquipment({ ...good, kind: 'xray' }).ok, false);
  assert.equal(E.validateEquipment({ ...good, purchasePrice: -1 }).ok, false);
  assert.equal(E.validateEquipment({ ...good, totalShots: 0 }).ok, false);
  assert.equal(E.validateEquipment({ ...good, totalShots: 0, shotCostManual: 90 }).ok, true);
  assert.equal(E.validateEquipment({ ...good, tip: { itemId: 'inv_tip', usesPerUnit: 0 } }).ok, false);
  const r = E.validateEquipment(good);
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
});

test('buildEquipmentDoc: 정상 입력 → 스키마 문서', () => {
  const now = new Date('2026-12-19T10:00:00Z');
  const r = E.buildEquipmentDoc({
    name: ' 포텐자 ', kind: 'rft', purchasePrice: '30000000', maintenance: 3000000,
    totalShots: 300000, tip: { itemId: 'inv_tip', usesPerUnit: 100 }, extra: 'drop me'
  }, 'clinic.lumi@gmail.com', now);
  assert.equal(r.ok, true);
  assert.deepEqual(r.data, {
    name: '포텐자', kind: 'rft', purchasePrice: 30000000, maintenance: 3000000, rentalMonthly: 0,
    totalShots: 300000, shotCost: 110, shotCostManual: 0, tip: { itemId: 'inv_tip', usesPerUnit: 100 },
    active: true, updatedAt: now, updatedBy: 'clinic.lumi@gmail.com'
  });
});

test('buildEquipmentDoc: 잘못된 입력 → ok:false + errors', () => {
  const r = E.buildEquipmentDoc({ name: '', kind: 'xray', purchasePrice: -5 }, 'a', 1);
  assert.equal(r.ok, false);
  assert.ok(r.errors.length >= 3);
  assert.equal(r.data, null);
});

test('KINDS', () => {
  assert.deepEqual(E.KINDS, ['laser', 'rft', 'ultrasound', 'other']);
});
