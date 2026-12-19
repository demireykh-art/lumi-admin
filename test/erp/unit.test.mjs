// ERP 1-1 — erp-core.js 단위 환산 · 허용 오차 · 이론재고
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const E = createRequire(import.meta.url)('../../erp-core.js');

const botox = { unit: '개', contentQty: 100, contentUnit: 'U',
  products: [{ productName: '보톡스 박스', packUnit: '박스', packQty: 100 }] };
const filler = { baseUnit: '시린지', unit: '시린지', contentQty: 2, contentUnit: 'cc' };

test('normalizeUnit 동의어', () => {
  assert.equal(E.normalizeUnit('㎖'), 'cc');
  assert.equal(E.normalizeUnit(' ML '), 'cc');
  assert.equal(E.normalizeUnit('vial'), '개');
  assert.equal(E.normalizeUnit('병'), '개');
  assert.equal(E.normalizeUnit('IU'), 'u');
  assert.equal(E.normalizeUnit('Shot'), '샷');
  assert.equal(E.normalizeUnit('회차'), '회');
  assert.equal(E.normalizeUnit('stick'), '스틱');
  assert.equal(E.normalizeUnit('박스'), '박스');
  assert.equal(E.normalizeUnit(''), '');
  assert.equal(E.normalizeUnit(null), '');
  assert.equal(E.normalizeUnit(undefined), '');
});

test('보톡스: 사용단위 U · base vial · 구매단위 박스', () => {
  assert.equal(E.toBase(botox, 30, 'U'), 0.3);
  assert.equal(E.toBase(botox, 0.5, 'vial'), 0.5);
  assert.equal(E.toBase(botox, 1, '박스'), 100);
  assert.equal(E.fromBase(botox, 0.3, 'u'), 30);
  assert.equal(E.fromBase(botox, 100, '박스'), 1);
  assert.equal(E.toBase(botox, 0, '샷'), 0);
});

test('필러: baseUnit 시린지 · 2cc', () => {
  assert.equal(E.toBase(filler, 0.5, 'cc'), 0.25);
  assert.equal(E.toBase(filler, 0.5, 'ml'), 0.25);
  assert.equal(E.fromBase(filler, 0.25, 'cc'), 0.5);
  assert.equal(E.toBase(filler, 1, 'syringe'), 1);
});

test('volumeMl 만 있는 기존 품목', () => {
  const it = { unit: '개', volumeMl: 2 };
  assert.equal(E.toBase(it, 1, 'cc'), 0.5);
  assert.equal(E.fromBase(it, 0.5, 'ml'), 1);
});

test('contentUnits[] 추가 사용단위', () => {
  const it = { unit: '개', contentQty: 100, contentUnit: 'U', contentUnits: [{ unit: '샷', qty: 50 }] };
  assert.equal(E.toBase(it, 25, '샷'), 0.5);
  assert.equal(E.fromBase(it, 0.5, 'shot'), 25);
});

test('단위 불일치 → null (1:1 금지)', () => {
  assert.equal(E.toBase(botox, 1, '샷'), null);
  assert.equal(E.fromBase(botox, 1, '샷'), null);
  assert.equal(E.toBase({ unit: '개' }, 1, 'cc'), null);
  assert.equal(E.toBase(botox, 'abc', 'U'), null);
});

test('unit 빈 값 → baseUnit 으로 해석', () => {
  assert.equal(E.toBase(botox, 2, ''), 2);
  assert.equal(E.toBase(botox, 2, null), 2);
  assert.equal(E.toBase({}, 3, '개'), 3); // baseUnit·unit 둘 다 없으면 '개'
});

test('소수 4자리 반올림', () => {
  assert.equal(E.toBase(botox, 1, 'U'), 0.01);
  assert.equal(E.toBase({ unit: '개', contentQty: 3, contentUnit: 'cc' }, 1, 'cc'), 0.3333);
});

test('allowedError 등급별', () => {
  assert.equal(E.allowedError({ itemClass: 'high_value' }, 5, 18000), 1);
  assert.equal(E.allowedError({ itemClass: 'portion' }, 10, 5000), 0.7);
  assert.equal(E.allowedError({ itemClass: 'consumable' }, 100, 1000), 15);
  assert.equal(E.allowedError({ itemClass: 'consumable' }, 100, 100), 30); // 3000원 ÷ 100원
  assert.equal(E.allowedError({}, 100, 1000), 10); // general
  assert.equal(E.allowedError({ itemClass: 'general', variancePolicy: { pct: 0.2 } }, 100, 1000), 20);
  assert.equal(E.allowedError({ itemClass: 'general' }, 10, 0), 1); // 단가 0 → 금액하한 무시
  assert.equal(E.allowedError({ itemClass: 'portion' }, NaN, 0), 0.07); // 이론 없음 → t=1
  // 부분 지정 settings: 빠진 필드는 기본값
  assert.equal(E.allowedError({ itemClass: 'consumable' }, 100, 1000, { classes: { consumable: { pct: 0.05 } } }), 5);
  assert.equal(E.allowedError({ itemClass: 'consumable' }, 100, 100, { classes: { consumable: { pct: 0.05 } } }), 30);
  // 알 수 없는 등급 → general
  assert.equal(E.allowedError({ itemClass: 'zzz' }, 100, 0), 10);
});

test('theoretical', () => {
  const item = { id: 'i1', ledgerStart: { at: '2026-12-01T00:00:00Z', qty: 10 } };
  const tx = [
    { itemId: 'i1', qty: -0.3, createdAt: '2026-12-02T00:00:00Z' },
    { itemId: 'i1', qty: 5, createdAt: '2026-12-03T00:00:00Z' },
    { itemId: 'i2', qty: -100, createdAt: '2026-12-03T00:00:00Z' },
    { itemId: 'i1', qty: -1, createdAt: '2026-12-01T00:00:00Z' }, // 시작 시각과 같음 → 제외
    { itemId: 'i1', qty: -2, createdAt: '2026-12-10T00:00:00Z' },
    { qty: -0.25, createdAt: new Date('2026-12-04T00:00:00Z') }, // itemId 없음 → 포함
  ];
  assert.equal(E.theoretical(item, tx, '2026-12-05T00:00:00Z'), 14.45);
  assert.equal(E.theoretical(item, tx, '2026-12-10T00:00:00Z'), 12.45); // 끝 시각 포함
  assert.equal(E.theoretical({ id: 'i1' }, tx), null);
  assert.equal(E.theoretical({ ledgerStart: { at: '2026-12-01T00:00:00Z' } }, [], '2026-12-02'), 0);
});

test('procPriceWon: priceWon 우선, 없으면 price×10000', () => {
  assert.equal(E.procPriceWon({ price: 12, priceWon: 125000 }), 125000);
  assert.equal(E.procPriceWon({ price: 12 }), 120000);
  assert.equal(E.procPriceWon({}), 0);
});
