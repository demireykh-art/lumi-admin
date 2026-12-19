// ERP 1-3 — 시술 마스터 레시피 단위 환산 미리보기 · 불일치 목록 (erp-core.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const E = createRequire(import.meta.url)('../../erp-core.js');

const inv = [
  { id: 'botox', name: '보톡스', unit: '개', contentQty: 100, contentUnit: 'U' },
  { id: 'botoxV', name: '보톡스 vial', baseUnit: 'vial', unit: '개', contentQty: 100, contentUnit: 'U' },
  { id: 'filler', name: '필러', unit: '시린지', contentQty: 2, contentUnit: 'cc' },
  { id: 'gauze', name: '거즈', unit: '개' },
];

test('보톡스 30 U → 0.3 (개 · baseUnit vial)', () => {
  const [a] = E.recipePreview([{ itemId: 'botox', itemName: '보톡스', qty: 30, unit: 'U' }], inv);
  assert.equal(a.ok, true);
  assert.equal(a.baseQty, 0.3);
  assert.equal(a.baseUnit, '개');
  assert.equal(a.label, '30U = 0.3 개');
  const [b] = E.recipePreview([{ itemId: 'botoxV', itemName: '보톡스 vial', qty: 30, unit: 'U' }], inv);
  assert.equal(b.ok, true);
  assert.equal(b.baseQty, 0.3);
  assert.equal(b.label, '30U = 0.3 vial');
});

test('필러 0.5 cc → 0.25 시린지', () => {
  const [a] = E.recipePreview([{ itemId: 'filler', qty: 0.5, unit: 'cc' }], inv);
  assert.equal(a.ok, true);
  assert.equal(a.baseQty, 0.25);
  assert.equal(a.label, '0.5cc = 0.25 시린지');
});

test("unit '' → baseUnit 그대로 qty", () => {
  const [a] = E.recipePreview([{ itemId: 'gauze', qty: 2, unit: '' }], inv);
  assert.equal(a.ok, true);
  assert.equal(a.baseQty, 2);
  assert.equal(a.baseUnit, '개');
});

test('단위 불일치: 1 샷 on 개 품목', () => {
  const [a] = E.recipePreview([{ itemId: 'gauze', itemName: '거즈', qty: 1, unit: '샷' }], inv);
  assert.equal(a.ok, false);
  assert.equal(a.baseQty, null);
  assert.equal(a.reason, '단위 불일치');
  assert.equal(a.label, '⚠ 1샷 ≠ 개');
  const [b] = E.recipePreview([{ itemId: 'gauze', qty: 0.5, unit: 'cc' }], inv);
  assert.equal(b.label, '⚠ 0.5cc ≠ 개');
});

test('품목 못 찾음 → ok:false', () => {
  const [a] = E.recipePreview([{ itemId: '', itemName: '없는약', qty: 1, unit: '개' }], inv);
  assert.equal(a.ok, false);
  assert.equal(a.reason, '재고 품목 없음');
  assert.equal(a.label, '⚠ 품목 없음');
  assert.equal(a.baseQty, null);
});

test('itemId 없으면 이름(공백 무시)으로 찾는다 · 잘못된 itemId 도 이름으로 폴백', () => {
  const [a] = E.recipePreview([{ itemId: '', itemName: ' 필러 ', qty: 1, unit: 'cc' }], inv);
  assert.equal(a.ok, true);
  assert.equal(a.itemId, 'filler');
  assert.equal(a.baseQty, 0.5);
  const [b] = E.recipePreview([{ itemId: 'deleted', itemName: '필러', qty: 2, unit: 'cc' }], inv);
  assert.equal(b.ok, true);
  assert.equal(b.baseQty, 1);
});

test('recipeMismatches — 여러 시술 중 불일치 행만', () => {
  const meta = {
    p1: { recipe: [{ itemId: 'botox', itemName: '보톡스', qty: 30, unit: 'U' }] },
    p2: { recipe: [
      { itemId: 'filler', itemName: '필러', qty: 1, unit: 'cc' },
      { itemId: 'gauze', itemName: '거즈', qty: 1, unit: '샷' },
      { itemId: '', itemName: '없는약', qty: 1, unit: '개' },
    ] },
    p3: { recipe: [] },
    p4: { recipe: [{ itemId: 'gauze', itemName: '거즈', qty: 1, unit: 'cc' }] }, // procList 에 없음 → 제외
  };
  const list = E.recipeMismatches(meta, inv, [
    { procId: 'p1', name: '보톡스 이마' }, { procId: 'p2', name: '필러 코' }, { procId: 'p3', name: '빈 시술' },
    { procId: 'px', name: '메타 없음' },
  ]);
  assert.deepEqual(list, [
    { procId: 'p2', procName: '필러 코', itemName: '거즈', qty: 1, unit: '샷', reason: '단위 불일치' },
    { procId: 'p2', procName: '필러 코', itemName: '없는약', qty: 1, unit: '개', reason: '재고 품목 없음' },
  ]);
});
