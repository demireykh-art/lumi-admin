// 📦 세트오더 = 수가표 내부 오더(treatmentSets) 트리 — consult-sets-lib.js v2 순수 함수 + 패널 연결 마커 (가짜 데이터)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const SL = require('../../consult-sets-lib.js');
const CL = require('../../consult-chart-lib.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tabSrc = readFileSync(join(ROOT, 'consult-sets-tab.js'), 'utf8');
const chartSrc = readFileSync(join(ROOT, 'consult-chart-tab.js'), 'utf8');

/** 가짜 152행: 트리 카테고리 18 · 시술명 85 · leaf 145 + VIP 3 · HOT 4 (실제 시트와 같은 모양, 이름·가격은 가짜) */
function fakeOrders() {
  const out = []; let seq = 0;
  const leavesPerName = i => (i < 60 ? 1 : (i < 75 ? 3 : 4));   // 60×1 + 15×3 + 10×4 = 145
  for (let n = 0; n < 85; n++) {
    const c = n % 18;
    for (let k = 0; k < leavesPerName(n); k++) {
      seq++;
      out.push({ id: 'ts_' + seq.toString(16).padStart(10, '0'), order: seq, row: seq + 1, cat: `가짜분류${c}`, catOrder: c, catGrp: 'MAIN',
        name: `가짜시술${n}`, range: k ? `${k + 1}회` : '1회', desc: '', label: `가짜시술${n} ${k ? k + 1 : 1}회`, leaf: k ? `${k + 1}회` : '1회',
        price: 10000 * (k + 1), vatIncluded: true, visibility: seq % 17 ? '둘다' : '숨김', showInSetTree: true, active: true });
    }
  }
  for (let v = 0; v < 3; v++) out.push({ id: 'ts_v' + v.toString().padStart(9, '0'), order: 900 + v, cat: 'VIP PROGRAM', catOrder: 18, name: '가짜VIP', range: `등급${v}`, label: `가짜VIP 등급${v}`, price: 1, showInSetTree: false, active: true });
  for (let h = 0; h < 4; h++) out.push({ id: 'ts_h' + h.toString().padStart(9, '0'), order: 950 + h, cat: 'HOT PROGRAM', catOrder: 19, name: `가짜HOT${h}`, range: '1회', label: `가짜HOT${h} 1회`, price: h ? 1 : null, active: true });
  return out;
}

test('buildOrderTree: 152 → 카테고리 18 · 시술명 85 · leaf 145, VIP·HOT 미포함, 카테고리 순서 = catOrder', () => {
  const tree = SL.buildOrderTree(fakeOrders().reverse());       // 입력 순서가 섞여도
  assert.equal(tree.length, 18);
  assert.equal(tree.reduce((a, c) => a + c.names.length, 0), 85);
  assert.equal(tree.reduce((a, c) => a + c.count, 0), 145);
  assert.deepEqual(tree.map(c => c.cat), Array.from({ length: 18 }, (_, i) => `가짜분류${i}`));
  assert.ok(!tree.some(c => /VIP|HOT/.test(c.cat)));
  tree.forEach(c => c.names.forEach(n => {
    const ords = n.leaves.map(o => o.order);
    assert.deepEqual(ords, ords.slice().sort((a, b) => a - b), 'leaf 는 시트 순서');
  }));
});

test('보이기 규칙: active:false · showInSetTree:false · VIP/HOT 카테고리(플래그 누락이어도) 제외', () => {
  assert.equal(SL.tsVisible({ cat: '색소', active: true }), true);
  assert.equal(SL.tsVisible({ cat: '색소', active: false }), false);
  assert.equal(SL.tsVisible({ cat: '색소', showInSetTree: false }), false);
  assert.equal(SL.tsVisible({ cat: 'HOT PROGRAM' }), false);
  assert.equal(SL.tsVisible({ cat: 'VIP PROGRAM', showInSetTree: true }), false);
  assert.equal(SL.visibleOrders(fakeOrders()).length, 145);
});

test('searchOrders: 카테고리·시술명·범위·설명 검색, 공백·괄호·가운뎃점 무시', () => {
  const list = [
    { id: 'ts_a', cat: '포다이스반', catOrder: 2, order: 1, name: '씨크릿포다이스반', range: '1부위', desc: '성기피지샘', label: '씨크릿포다이스반 1부위 (성기피지샘)' },
    { id: 'ts_b', cat: '제모', catOrder: 16, order: 2, name: '여성 제모', range: '5회', desc: '팔 · 종아리 · 허벅지 각', label: '여성 제모 5회 (팔 · 종아리 · 허벅지 각)' },
    { id: 'ts_c', cat: '흉터', catOrder: 10, order: 3, name: '손목흉터', range: '', desc: '', label: '손목흉터' },
    { id: 'ts_d', cat: 'HOT PROGRAM', catOrder: 19, order: 4, name: '여성 제모 핫', range: '1회', label: '여성 제모 핫 1회' },
  ];
  assert.deepEqual(SL.searchOrders(list, '여성제모').map(o => o.id), ['ts_b']);
  assert.deepEqual(SL.searchOrders(list, '종아리허벅지').map(o => o.id), ['ts_b']);
  assert.deepEqual(SL.searchOrders(list, '(성기 피지샘)').map(o => o.id), ['ts_a']);
  assert.deepEqual(SL.searchOrders(list, '흉터').map(o => o.id), ['ts_c']);
  assert.deepEqual(SL.searchOrders(list, '포다이스 1부위').map(o => o.id), ['ts_a']);
  assert.deepEqual(SL.searchOrders(list, ''), []);
});

test('orderFromTreatmentSet: orderFromProc 와 같은 필드 + sourceSetId · 가격 null → pricePending(0원 아님)', () => {
  const ts = { id: 'ts_0000000abc', cat: '흉터', name: '손목흉터', range: '', label: '손목흉터', price: 100000, vatIncluded: true };
  const o = SL.orderFromTreatmentSet(ts, 'o1');
  const ref = CL.orderFromProc({ procId: 'p', name: 'x', price: 1 }, 'o1', p => p.name);
  for (const k of Object.keys(ref)) assert.ok(k in o, '필드 ' + k);
  assert.equal(o.procName, '손목흉터');
  assert.equal(o.unitPrice, 100000);
  assert.equal(o.price, 100000);
  assert.equal(o.qty, 1);
  assert.equal(o.sourceSetId, 'ts_0000000abc');
  assert.equal(o.pricePending, undefined);
  const p = SL.orderFromTreatmentSet({ ...ts, price: null }, 'o2');
  assert.equal(p.pricePending, true);
  assert.equal(p.unitPrice, null);
  assert.equal(p.price, null);
  assert.equal(CL.isPricePending(p), true);
  const pay = CL.computePayment([o, p], {});
  assert.equal(pay.pendingCount, 1);
  assert.equal(pay.subtotal, 100000);
});

test('가격 표시: priceDisplay(~) 우선 · 숫자 · 없으면 빈칸(가격 확인)', () => {
  assert.equal(SL.orderPriceText({ price: 700000, priceDisplay: '700,000원~' }), '700,000원~');
  assert.equal(SL.orderPriceText({ price: 3000000, priceDisplay: '부가세포함' }), '3,000,000원');
  assert.equal(SL.orderPriceText({ price: 100000 }), '100,000원');
  assert.equal(SL.orderPriceText({ price: null }), '');
});

test('최근 사용: 최신 앞 · 중복 제거 · 최대 8개 · 깨진 값 무시', () => {
  let r = [];
  for (let i = 0; i < 10; i++) r = SL.pushRecent(r, 'ts_' + i);
  assert.equal(r.length, 8);
  assert.equal(r[0], 'ts_9');
  r = SL.pushRecent(r, 'ts_5');
  assert.equal(r[0], 'ts_5');
  assert.equal(r.filter(x => x === 'ts_5').length, 1);
  assert.equal(SL.RECENT_KEY, 'staff_chart_recent_orders_v1');
  assert.deepEqual(SL.parseRecent('not json'), []);
  assert.deepEqual(SL.parseRecent('[1,"ts_a",null]'), ['ts_a']);
});

test('패널 연결: treatmentSets active 1회 읽기 · 빈 상태 문구 · applyOrder 1클릭 · consultSets 편집은 ⚙ 관리에 보존', () => {
  assert.ok(tabSrc.includes(".collection('treatmentSets').where('active', '==', true).get()"));
  assert.ok(tabSrc.includes('수가표 연동 대기 중 — 시트 동기화 후 나타납니다'));
  assert.ok(tabSrc.includes("collection('consultSets').get()"), '예전 세트 마스터 읽기 보존');
  assert.ok(tabSrc.includes("collection('consultSets').doc(s.id).set(docData"), '예전 세트 편집 저장 보존');
  assert.ok(/case 'tsAdd':[\s\S]{0,200}H\(\)\.applyOrder\(ts\)/.test(tabSrc));
  assert.ok(!/treatmentSets'\)\.(doc|add)\(/.test(tabSrc), '패널은 treatmentSets 에 쓰지 않는다');
  assert.ok(chartSrc.includes('applyOrder: applyTreatmentOrder'));
  assert.ok(/function applyTreatmentOrder\(ts\)[\s\S]{0,400}orders\(\)\.push\(o\);\s*renderOrders\(\); markDirty\(\);/.test(chartSrc));
});
