/**
 * treat-prep.js 단위 테스트 — 재고 🧪 시술준비 (가격안내 묶음·문서 키·검색·캐시)
 *   실행: node --test test/treatprep
 *   (외부 패키지·네트워크 없음. price.json 은 아래 축약 샘플로 대신한다.)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const T = require('../../treat-prep.js');

const it = (cat, name, range, display, over = {}) =>
  Object.assign({ uid: cat + name + range, cat, name, desc: name + ' 설명', range, display, price: 1, from: false, ask: false }, over);

const SAMPLE = {
  version: '211c',
  generatedAt: '2026-12-17T08:18:38Z',
  catOrder: ['색소', '리프팅 · 탄력', '케어 · 수액'],
  catDesc: { '색소': '기미, 잡티', '리프팅 · 탄력': '' },
  foot: ['부가세 별도'],
  items: [
    it('색소', '난치성기미', '3개월', '1,300,000원'),
    it('리프팅 · 탄력', '울쎄라', '300샷', '900,000원'),
    it('색소', '난치성기미', '6개월', '1,800,000원'),
    it('색소', 'BBL 리팟', '1회', '700,000원~', { from: true, desc: '미백 · 흑자' }),
    it('흉터', '손목흉터', '', '100,000원'),               // catOrder 에 없는 분류
    it('케어 · 수액', 'IV 테라피', '1회', '', { price: 80000, from: true }),
    { cat: '', name: '빈 분류' },                           // 버림
    null
  ]
};

test('keyFor: 안정 해시 · tp_ 접두사 · 공백 정리', () => {
  const k = T.keyFor('색소', '난치성기미');
  assert.match(k, /^tp_[0-9a-z]+$/);
  assert.equal(k, T.keyFor(' 색소 ', '난치성기미 '));
  assert.notEqual(k, T.keyFor('색소', '난치성 기미'));
  assert.notEqual(k, T.keyFor('리프팅', '난치성기미'));
  // djb2 고정값 — 값이 바뀌면 기존 Firestore 문서와 연결이 끊어진다
  assert.equal(T.djb2(''), (5381).toString(36));
  assert.equal(T.djb2('a'), ((5381 * 33 + 97) >>> 0).toString(36));
  assert.equal(T.keyFor('색소', '난치성기미'), 'tp_ck7e0z');
});

test('normalize: cat+name 묶음, catOrder 순서, 옵션은 하위 행', () => {
  const m = T.normalize(SAMPLE);
  assert.equal(m.version, '211c');
  assert.deepEqual(m.cats.map(c => c.cat), ['색소', '리프팅 · 탄력', '케어 · 수액', '흉터']);
  const pig = m.cats[0];
  assert.equal(pig.desc, '기미, 잡티');
  assert.deepEqual(pig.treatments.map(t => t.name), ['난치성기미', 'BBL 리팟']);
  assert.deepEqual(pig.treatments[0].options.map(o => o.range), ['3개월', '6개월']);
  assert.equal(pig.treatments[0].key, T.keyFor('색소', '난치성기미'));
  assert.equal(pig.treatments[1].desc, '미백 · 흑자');
  assert.deepEqual(m.foot, ['부가세 별도']);
});

test('normalize: 비어 있거나 깨진 입력도 안전', () => {
  assert.deepEqual(T.normalize(null).cats, []);
  assert.deepEqual(T.normalize({ catOrder: ['색소'] }).cats, []);   // 시술 없는 분류는 숨김
});

test('priceLabel: 홈페이지 표시값 우선, 없으면 숫자+~', () => {
  assert.equal(T.priceLabel({ display: '700,000원~' }), '700,000원~');
  assert.equal(T.priceLabel({ display: '', price: 80000, from: true }), '80,000원~');
  assert.equal(T.priceLabel({ ask: true, display: '' }), '상담 후 안내');
  assert.equal(T.priceLabel(null), '');
});

test('filter: 분류명이면 분류 전체, 시술명·설명·범위·준비방법 검색, 공백·가운뎃점 무시', () => {
  const m = T.normalize(SAMPLE);
  assert.equal(T.filter(m, '').length, 4);
  const lift = T.filter(m, '리프팅탄력');
  assert.deepEqual(lift.map(c => c.cat), ['리프팅 · 탄력']);
  const bbl = T.filter(m, 'bbl');
  assert.deepEqual(bbl.map(c => c.cat), ['색소']);
  assert.deepEqual(bbl[0].treatments.map(t => t.name), ['BBL 리팟']);
  assert.deepEqual(T.filter(m, '6개월')[0].treatments.map(t => t.name), ['난치성기미']);
  const protos = { [T.keyFor('흉터', '손목흉터')]: { protocol: '리도카인 크림 30분' } };
  assert.deepEqual(T.filter(m, '리도카인', protos).map(c => c.cat), ['흉터']);
  assert.equal(T.filter(m, '없는시술').length, 0);
  // 원본 모델은 바뀌지 않는다
  assert.equal(m.cats[0].treatments.length, 2);
});

test('hasRecord · countRecorded: 빈 칸만 있는 문서는 기록 없음', () => {
  const protos = { a: { protocol: '준비' }, b: { protocol: '  ', note: '' }, c: { note: '메모' } };
  assert.equal(T.hasRecord(protos.a), true);
  assert.equal(T.hasRecord(protos.b), false);
  assert.equal(T.countRecorded(protos), 2);
  assert.equal(T.countRecorded(null), 0);
});

function memStorage() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), _m: m };
}

test('load: 네트워크 성공 → 캐시 저장(no-store 요청)', async () => {
  const st = memStorage();
  let seen;
  const f = async (url, opt) => { seen = { url, opt }; return { ok: true, json: async () => SAMPLE }; };
  const r = await T.load(f, st);
  assert.equal(seen.url, T.PRICE_URL);
  assert.equal(seen.opt.cache, 'no-store');
  assert.equal(r.source, 'network');
  assert.equal(r.model.version, '211c');
  const c = JSON.parse(st.getItem(T.CACHE_KEY));
  assert.equal(c.version, '211c');
  assert.equal(c.items.length, SAMPLE.items.length);
  assert.ok(c.savedAt);
});

test('load: 오프라인·HTTP 오류면 캐시로, 캐시도 없으면 오류', async () => {
  const st = memStorage();
  T.writeCache(st, SAMPLE);
  const r1 = await T.load(async () => { throw new Error('offline'); }, st);
  assert.equal(r1.source, 'cache');
  assert.equal(r1.model.cats.length, 4);
  const r2 = await T.load(async () => ({ ok: false, status: 500 }), st);
  assert.equal(r2.source, 'cache');
  await assert.rejects(T.load(async () => { throw new Error('offline'); }, memStorage()));
});

test('fmtTime: ISO → YYYY-MM-DD HH:mm, 잘못된 값은 빈 문자열', () => {
  assert.match(T.fmtTime('2026-12-17T08:18:38Z'), /^2026-12-17 \d\d:18$/);
  assert.equal(T.fmtTime(''), '');
  assert.equal(T.fmtTime('nope'), '');
});

// ── 💰 원가 (재고 단가 × 수량, 소수 수량) ──
test('parseQty: 소수·쉼표 소수·천 단위·음수', () => {
  assert.equal(T.parseQty('0.5'), 0.5);
  assert.equal(T.parseQty('2,5'), 2.5);
  assert.equal(T.parseQty('1,000'), 1000);
  assert.equal(T.parseQty(''), 0);
  assert.equal(T.parseQty('-1'), 0);
  assert.equal(T.parseQty('abc'), 0);
  assert.equal(T.parseQty(1.25), 1.25);
});
test('rowCost·costTotal: 단가 × 수량, 반올림, 합계', () => {
  assert.equal(T.rowCost({ unitPrice: 73, qty: 0.5 }), 37);
  assert.equal(T.rowCost({ unitPrice: 1780, qty: '2.5' }), 4450);
  assert.equal(T.costTotal([{ unitPrice: 1780, qty: 2.5 }, { unitPrice: 73, qty: '1' }, { unitPrice: 0, qty: 3 }]), 4523);
  assert.equal(T.costTotal(null), 0);
});
test('cleanCostRows: 이름 없는 행 제거·숫자 정규화', () => {
  const rows = T.cleanCostRows([{ name: '듀오덤', qty: '0,5', unitPrice: '1780', itemId: 'a' }, { name: '', qty: 1 }, { name: '거즈', qty: -2, unitPrice: -5 }]);
  assert.deepEqual(rows, [
    { itemId: 'a', name: '듀오덤', unit: '개', qty: 0.5, unitPrice: 1780 },
    { itemId: '', name: '거즈', unit: '개', qty: 0, unitPrice: 0 }
  ]);
  assert.equal(T.hasCost({ costItems: rows }), true);
  assert.equal(T.hasCost({}), false);
});
