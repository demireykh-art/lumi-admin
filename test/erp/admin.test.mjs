// ERP 1-2 — erp-admin.js 품목 ERP 메타 정리 계획 (dry-run · 부분 업데이트 · 멱등)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const A = createRequire(import.meta.url)('../../erp-admin.js');

const NOW = '2026-12-19T15:00:00.000Z';
const opts = { now: NOW, by: '테스트' };
const upd = (plan, id) => plan.updates.find(u => u.id === id);

test('volumeMl 2 → contentQty 2 · contentUnit cc', () => {
  const p = A.planErpMeta([{ id: 'a', name: '어떤 앰플', unit: '개', volumeMl: 2 }], opts);
  const d = upd(p, 'a').data;
  assert.equal(d.contentQty, 2);
  assert.equal(d.contentUnit, 'cc');
  assert.equal(d.baseUnit, '개');
  assert.equal(p.counts.content, 1);
});

test('보톡스: high_value · reuse_until_expiry · 24h, 함량 없음 경고', () => {
  const p = A.planErpMeta([{ id: 'b', name: '보톡스 100U', unit: '개' }], opts);
  const d = upd(p, 'b').data;
  assert.equal(d.itemClass, 'high_value');
  assert.equal(d.openPolicy, 'reuse_until_expiry');
  assert.equal(d.openValidHours, 24);
  assert.equal(d.contentQty, undefined);
  assert.ok(p.warnings.some(w => w.id === 'b' && /고가 품목인데 함량/.test(w.msg)));
});

test('필러 2cc: high_value · single_use_dispose · 0h · 함량 2cc', () => {
  const p = A.planErpMeta([{ id: 'f', name: '쥬비덤 볼라이트', category: '필러', unit: '시린지', volumeMl: 2 }], opts);
  const d = upd(p, 'f').data;
  assert.equal(d.itemClass, 'high_value');
  assert.equal(d.openPolicy, 'single_use_dispose');
  assert.equal(d.openValidHours, 0);
  assert.equal(d.contentQty, 2);
  assert.equal(d.contentUnit, 'cc');
  assert.equal(d.baseUnit, '시린지');
});

test('주사기·거즈·장갑 → consumable · none', () => {
  const p = A.planErpMeta([
    { id: 's', name: '주사기 1cc' }, { id: 'g', name: '거즈' }, { id: 'h', name: '니트릴 장갑 S', aliases: ['글러브'] }
  ], opts);
  ['s', 'g', 'h'].forEach(id => {
    assert.equal(upd(p, id).data.itemClass, 'consumable');
    assert.equal(upd(p, id).data.openPolicy, 'none');
    assert.equal(upd(p, id).data.openValidHours, 0);
  });
  assert.equal(upd(p, 's').data.baseUnit, '개');
  assert.equal(p.dist.itemClass.consumable, 3);
});

test('리도카인 → portion, 그 외 → general', () => {
  const p = A.planErpMeta([{ id: 'l', name: '리도카인 2%' }, { id: 'x', name: '종이컵' }], opts);
  assert.equal(upd(p, 'l').data.itemClass, 'portion');
  assert.equal(upd(p, 'x').data.itemClass, 'general');
  assert.equal(p.dist.itemClass.portion, 1);
  assert.equal(p.dist.itemClass.general, 1);
});

test('ledgerStart 추가 + 두 번째 실행 0건 (멱등)', () => {
  const items = [{ id: 'z', name: '거즈', unit: '장', currentStock: 37, locations: { 데스크: 10, 창고: 27 } }];
  const p1 = A.planErpMeta(items, opts);
  assert.deepEqual(upd(p1, 'z').data.ledgerStart, { at: NOW, qty: 37, locSnapshot: { 데스크: 10, 창고: 27 }, by: '테스트' });
  // 적용 후 상태로 다시 계획
  const applied = items.map(i => Object.assign({}, i, upd(p1, i.id).data));
  const p2 = A.planErpMeta(applied, opts);
  assert.equal(p2.updates.length, 0);
  assert.equal(p2.noChange, 1);
});

test('이미 값이 있는 필드는 data 에 없음 · 다 채워진 품목은 updates 에 없음', () => {
  const full = { id: 'k', name: '보톡스', baseUnit: '개', contentQty: 100, contentUnit: 'U', itemClass: 'general',
    openPolicy: 'none', openValidHours: 0, ledgerStart: { at: 'x', qty: 1, locSnapshot: {}, by: 'a' } };
  const part = { id: 'q', name: '보톡스', itemClass: 'high_value', openPolicy: 'single_use_dispose', currentStock: 3 };
  const p = A.planErpMeta([full, part], opts);
  assert.equal(upd(p, 'k'), undefined);
  const d = upd(p, 'q').data;
  assert.equal(d.itemClass, undefined);
  assert.equal(d.openPolicy, undefined);
  assert.equal(d.openValidHours, 0); // 기존 openPolicy 기준
  assert.equal(p.dist.itemClass.general, 1);
  assert.equal(p.dist.openPolicy.single_use_dispose, 1);
});

test('openPolicy 만 있고 openValidHours 없으면 reuse_until_expiry → 24', () => {
  const p = A.planErpMeta([{ id: 'r', name: '종이컵', openPolicy: 'reuse_until_expiry' }], opts);
  assert.equal(upd(p, 'r').data.openValidHours, 24);
  assert.equal(upd(p, 'r').data.openPolicy, undefined);
});

test('products[].packUnit: packQty 100 에만 박스, 1 은 그대로, 다른 필드 보존', () => {
  const items = [{ id: 'p', name: '장갑 S', products: [
    { id: 'p1', productName: '니트릴 장갑 S 100매', packQty: 100, packPrice: 7260, unitPrice: 73, isDefault: true },
    { id: 'p2', productName: '낱개', packQty: 1, unitPrice: 80 },
    { id: 'p3', productName: '이미 있음', packQty: 50, packUnit: '봉' }
  ] }];
  const p = A.planErpMeta(items, opts);
  const prods = upd(p, 'p').data.products;
  assert.equal(prods.length, 3);
  assert.deepEqual(prods[0], { id: 'p1', productName: '니트릴 장갑 S 100매', packQty: 100, packPrice: 7260, unitPrice: 73, isDefault: true, packUnit: '박스' });
  assert.equal(prods[1].packUnit, undefined);
  assert.equal(prods[1].unitPrice, 80);
  assert.equal(prods[2].packUnit, '봉');
  assert.equal(p.counts.packUnit, 1);
  assert.equal(items[0].products[0].packUnit, undefined, '원본 item 을 바꾸지 않음');
  // packUnit 이 다 있으면 products 는 data 에 안 들어감
  const p2 = A.planErpMeta([{ id: 'n', name: '거즈', products: [{ id: 'x', packQty: 1 }] }], opts);
  assert.equal(upd(p2, 'n').data.products, undefined);
});

test('recipes 단위 불일치 경고 (적용 후 단위 기준)', () => {
  const items = [
    { id: 'bt', name: '보톡스', unit: '개', contentQty: 100, contentUnit: 'U' },
    { id: 'gz', name: '거즈', unit: '장' }
  ];
  const recipes = [
    { procId: 'p1', name: '사각턱 보톡스', recipe: [{ itemId: 'bt', qty: 50, unit: 'U' }, { itemName: '거즈', qty: 2, unit: 'cc' }] }
  ];
  const p = A.planErpMeta(items, Object.assign({ recipes }, opts));
  const w = p.warnings.filter(x => /레시피 단위 불일치/.test(x.msg));
  assert.equal(w.length, 1);
  assert.equal(w[0].id, 'gz');
  assert.match(w[0].msg, /사각턱 보톡스/);
  // recipes 없으면 레시피 경고 없음
  assert.equal(A.planErpMeta(items, opts).warnings.filter(x => /레시피/.test(x.msg)).length, 0);
});

test('buildErpMetaReport: 제목·건수·품목 줄·경고·마지막 줄', () => {
  const p = A.planErpMeta([
    { id: 'b', name: '보톡스', unit: '개' },
    { id: 'f', name: '필러', unit: '시린지', volumeMl: 1 }
  ], opts);
  const t = A.buildErpMetaReport(p, '적용 전 점검');
  const lines = t.split('\n');
  assert.ok(lines[0].startsWith('[적용 전 점검] 재고 ERP 품목 메타 정리 · '));
  assert.match(t, /전체 2건/);
  assert.match(t, /itemClass 2/);
  assert.match(t, /high_value 2/);
  assert.match(t, /보톡스 — 개 · 함량 없음 · high_value · reuse_until_expiry\(24h\) · ledgerStart 추가/);
  assert.match(t, /필러 — 시린지 · 함량 1cc · high_value · single_use_dispose\(0h\)/);
  assert.match(t, /→ 바뀔 필드: baseUnit, itemClass/);
  assert.match(t, /경고 1건/);
  assert.match(t, /보톡스 — 고가 품목인데 함량/);
  assert.equal(lines[lines.length - 1], '적용 시 updates 2건만 배치 업데이트하며 이미 값이 있는 필드는 바꾸지 않습니다.');
});
