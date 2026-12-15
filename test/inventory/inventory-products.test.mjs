// inventory-products.js 단위 테스트 — 재고 대표명/구매제품 · 검색 · 이관 · 단가 이상치
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const L = createRequire(import.meta.url)('../../inventory-products.js');

const vendors = { v1: { name: '새로팜' }, v2: { name: '메디몰' } };
const byId = id => vendors[id];
const items = [
  { id: 'a', name: '듀오덤', vendorId: 'v1', purchaseLink: 'https://x', purchasePrice: 17800, purchaseQty: 10 },
  { id: 'b', name: '1cc 시린지', parentName: '주사', unitPrice: 120 },
  { id: 'c', name: '니트릴장갑 XS', parentName: '장갑', unitPrice: 73, purchasePrice: 7300, purchaseQty: 100 },
  { id: 'd', name: '니트릴장갑 S', parentName: '장갑', unitPrice: 7260, purchasePrice: 7260, purchaseQty: 100, vendorId: 'v2',
    priceHistory: [{ unitPrice: 7260, vendorName: '', note: '단가 보정' }] },
  { id: 'e', name: '니트릴장갑 M', parentName: '장갑', unitPrice: 75 },
  { id: 'f', name: '리빌드', vendorId: 'v2', priceHistory: [{ vendorName: '' }] },
  { id: 'g', name: '거즈', unitPrice: 1 },
  { id: 'h', name: '메디터치H 썬프로텍션', aliases: [], products: [{ productName: '메디터치H 썬프로텍션(10X10)', isDefault: true, packQty: 1, packPrice: 1780 }] },
];

test('검색: 듀오덤 / 주사기(동의어) / 장갑 S(공백 포함)', () => {
  assert.ok(L.matchItem(items[0], '듀오덤'));
  assert.ok(L.matchItem(items[1], '주사기'), '주사기 → 시린지 동의어');
  assert.ok(L.matchItem(items[1], '주 사 기'), '공백 무시');
  assert.ok(L.matchItem(items[3], '장갑 S'));
  assert.ok(L.matchItem(items[3], '장갑S'));
  assert.ok(!L.matchItem(items[2], '장갑 S'), 'XS 는 장갑 S 에 안 걸려야');
  assert.ok(L.matchItem(items[7], '듀오덤'), '동의어(메디터치)로 실제제품명 연결 품목도');
  assert.ok(L.matchItem({ name: '거즈', aliases: ['드레싱패드'] }, '드레싱 패드'), '별칭');
});

test('개당 환산가 = 포장단가 ÷ 포장수량', () => {
  assert.equal(L.unitPriceOf({ packQty: 10, packPrice: 17800 }), 1780);
  assert.equal(L.unitPriceOf({ packQty: 0, packPrice: 100 }), 0);
});

test('거래처 표시: 폼과 같은 기준(vendorId) — 입고기록 vendorName 이 비어도 표시', () => {
  assert.equal(L.vendorLabel(items[3], byId), '메디몰');
  assert.equal(L.vendorLabel(items[5], byId), '메디몰');
  assert.equal(L.vendorLabel({ name: 'x' }, byId), '');
});

test('이관: 기존 거래처/링크/단가 → 기본 구매제품, 이미 이관된 품목은 건드리지 않음', () => {
  const r = L.planMigration(items, byId);
  assert.equal(r.total, 8);
  assert.equal(r.already, 1);
  assert.equal(r.toMigrate, 7);
  assert.equal(r.updates.length, 7);
  const a = r.updates.find(u => u.id === 'a').data.products[0];
  assert.equal(a.productName, '듀오덤'); assert.equal(a.vendorName, '새로팜');
  assert.equal(a.packQty, 10); assert.equal(a.packPrice, 17800); assert.equal(a.unitPrice, 1780);
  assert.equal(a.isDefault, true);
  assert.equal(r.withVendor, 3);
  const again = L.planMigration(items.map(it => { const u = r.updates.find(x => x.id === it.id); return u ? { ...it, ...u.data } : it; }), byId);
  assert.equal(again.toMigrate, 0, '두 번 눌러도 안전');
});

test('단가 이상치: 장갑 S 7,260원(XS·M 70원대와 단위 혼재) · ₩1 · 낱개=총액', () => {
  const o = L.findPriceOutliers(items);
  const s = o.filter(x => x.id === 'd').map(x => x.reason);
  assert.ok(s.includes('같은 계열과 단위 혼재 의심'), JSON.stringify(o));
  assert.ok(s.includes('낱개 단가 = 구매 총액'));
  assert.ok(!o.some(x => x.id === 'c' && x.reason === '같은 계열과 단위 혼재 의심'), 'XS 는 정상');
  assert.ok(o.some(x => x.id === 'g' && x.reason === '단가 10원 미만'));
});

test('기본 구매제품 변경 감지', () => {
  assert.equal(L.defaultChange({ productName: 'A', vendorName: 'v' }, { productName: 'A', vendorName: 'v' }), null);
  assert.ok(L.defaultChange({ productName: 'A' }, { productName: 'B' }));
});

test('증정품(isFreeGift)은 단가 이상치에서 제외', () => {
  const o = L.findPriceOutliers([{ id: 'x', name: '덴써티 가스', unitPrice: 1, isFreeGift: true }, { id: 'y', name: '거즈', unitPrice: 1 }]);
  assert.ok(!o.some(r => r.id === 'x')); assert.ok(o.some(r => r.id === 'y'));
});
