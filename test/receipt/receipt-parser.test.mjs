/**
 * 식사 영수증 OCR 파서 회귀 테스트 — functions/receipt-parser.js (Cloud Function ocrReceipt 의 실제 코드)
 *   실행: node --test test/receipt
 *   2026-12-18 CU 영수증: 실제 5,500원이 ₩6,636,298(승인번호 06636298)·품목 13,900 으로 읽힌 사고.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { CU_WORDS, CU_LINES, CU_LINES_ALIGNED, toVision } from './cu-fixture.mjs';
import { NORMAL } from './normal-fixtures.mjs';

const require = createRequire(import.meta.url);
const P = require('../../functions/receipt-parser.js');

const amounts = (r) => (r.items || []).map((it) => it.amount);

// ── CU 사고 재현 ──
test('CU 줄 복원 결과(26줄) → 총액 5,500 · high, 승인번호 아님', () => {
  const r = P.parseReceiptText('', CU_LINES);
  assert.equal(r.ok, true);
  assert.notEqual(r.totalAmount, 6636298);
  assert.equal(r.totalAmount, 5500);
  assert.equal(r.confidence, 'high');
  assert.equal(r.foodAmount, 5500);
  assert.deepEqual(r.warnings, []);
});

test('CU 품목: 13,900(수량 1 + 3,900 병합) → 3,900 으로 분리, 합이 총액과 같다', () => {
  const r = P.parseReceiptText('', CU_LINES);
  assert.ok(!amounts(r).includes(13900));
  assert.deepEqual(r.items, [
    {name: '얼큰 오뎅 한그릇', amount: 3900},
    {name: '짜파게티 큰 사발', amount: 1600},
  ]);
});

test('CU 대조군(라벨 정상 정렬) → 5,500, 품목 13,900 도 3,900 으로 바로잡음', () => {
  const r = P.parseReceiptText('', CU_LINES_ALIGNED);
  assert.equal(r.totalAmount, 5500);
  assert.equal(r.confidence, 'high');
  assert.deepEqual(amounts(r), [3900, 1600]);
});

test('Vision 단어 좌표로 줄 복원 → 결제금액: 이 승인번호/06636298 과 한 줄로 묶이지 않는다', () => {
  const lines = P.layoutLines(toVision(CU_WORDS));
  const payLine = lines.find((l) => /^결제금액:/.test(l));
  assert.ok(payLine, lines.join('\n'));
  assert.ok(!/승인번호|06636298/.test(payLine), payLine);
  // 승인번호와 번호는 같은 줄
  assert.ok(lines.some((l) => /승인번호:\s*06636298/.test(l)), lines.join('\n'));
  // 결제금액 5,500 은 결제금액: 줄 또는 바로 다음 줄
  const i = lines.indexOf(payLine);
  assert.ok(/5,500/.test(payLine) || lines[i + 1] === '5,500', lines.join('\n'));
});

test('좌표 → 줄 복원 → 파서 전체 경로도 5,500', () => {
  const lines = P.layoutLines(toVision(CU_WORDS));
  const r = P.parseReceiptText('', lines);
  assert.equal(r.totalAmount, 5500);
});

test('기울기를 여러 값으로 흔들어도(0~0.03) 결제금액:·승인번호가 섞이지 않는다', () => {
  for (const sl of [[0], [0.01], [0.02], [0.03], [0.03, 0], [0, 0.02, 0.01]]) {
    const lines = P.layoutLines(toVision(CU_WORDS, sl));
    const payLine = lines.find((l) => /^결제금액:/.test(l)) || '';
    assert.ok(!/승인번호|06636298/.test(payLine), `${sl}: ${payLine}`);
    assert.equal(P.parseReceiptText('', lines).totalAmount, 5500, `${sl}`);
  }
});

// ── 번호 문맥 · 선행 0 · 상한 ──
test('라벨과 같은 줄의 번호는 총액이 아니다', () => {
  const cases = [
    [['결제금액: 06636298', '5,500'], 5500],
    [['결제금액: 승인번호: 06636298', '5,500'], 5500],
    [['라면 1 4,000', '합계 4,000', '신용카드 4,000', '결제금액 승인번호: 06636298', '4,000'], 4000],
  ];
  for (const [lines, want] of cases) {
    const r = P.parseReceiptText('', lines);
    assert.equal(r.totalAmount, want, JSON.stringify(lines));
  }
});

test('번호뿐이면 인식 실패(ok:false) — 잘못된 금액을 채우지 않는다', () => {
  for (const lines of [['결제금액: 06636298'], ['06636298', '결제금액:'], ['결제금액 21257325']]) {
    const r = P.parseReceiptText('', lines);
    assert.equal(r.ok, false, JSON.stringify(lines));
    assert.equal(r.totalAmount, null);
  }
});

test('100만 원 초과 라벨 값은 버리고 다른 근거로 찾는다', () => {
  const r = P.parseReceiptText('', ['김밥 1 3,000', '결제금액: 1,234,567', '신용카드 3,000', '3,000']);
  assert.equal(r.totalAmount, 3000);
});

test('isTotalToken: 선행 0·구분자 없는 5자리+·상한 초과 거부, 일반 금액 통과', () => {
  for (const t of ['06636298', '005', '21257325', '1,234,567']) assert.equal(P.isTotalToken(t), false, t);
  for (const t of ['5,500', '2,900', '2900', '500', '1,000,000', '44,000']) assert.equal(P.isTotalToken(t), true, t);
});

test('totalLabelTail: 라벨 뒤·번호 문맥 앞만 남긴다', () => {
  assert.equal(P.totalLabelTail('결제금액: 승인번호: 06636298', /결제\s*금\s*액/).trim(), ':');
  assert.equal(P.totalLabelTail('총 구 매 액 2 5,500', /총\s*구\s*매\s*액/), ' 2 5,500');
});

// ── 품목 교차검증 ──
test('품목 분리로도 못 맞추면 총액보다 큰 품목은 버리고 low + 경고', () => {
  const r = P.parseReceiptText('', ['상품명 수량 금액', '컵라면 99,999', '참치김밥 1 2,000', '합계 5,000', '신용카드 5,000']);
  assert.equal(r.totalAmount, 5000);
  assert.equal(r.confidence, 'low');
  assert.ok(r.warnings.includes('ITEM_EXCEEDS_TOTAL'));
  assert.ok(!amounts(r).includes(99999));
});

test('reconcileItems: 정상이면 그대로, 합이 맞는 분리가 하나면 채택', () => {
  const ok = P.reconcileItems([{name: 'a', amount: 2000}, {name: 'b', amount: 1200}], 3200);
  assert.equal(ok.violation, false);
  assert.deepEqual(ok.items.map((i) => i.amount), [2000, 1200]);
  const fx = P.reconcileItems([{name: 'a', amount: 13900}, {name: 'b', amount: 1600}], 5500);
  assert.equal(fx.violation, false);
  assert.deepEqual(fx.items.map((i) => i.amount), [3900, 1600]);
  // 품목 합 < 총액(배달비·누락 품목)은 정상
  assert.equal(P.reconcileItems([{name: 'a', amount: 1000}], 5000).violation, false);
});

// ── 기존 정상 영수증 회귀 ──
for (const c of NORMAL) {
  test(`정상 영수증 회귀: ${c.name} → ${c.total}`, () => {
    const r = P.parseReceiptText('', c.lines);
    assert.equal(r.ok, true);
    assert.equal(r.totalAmount, c.total);
    assert.equal(r.confidence, 'high');
    if (c.items) assert.deepEqual(amounts(r), c.items);
  });
}

// ── 줄 복원 회귀: 반듯하거나 전체가 고르게 기운 영수증은 예전(전역 기울기)과 같은 줄 ──
function gridReceipt(rows, {tilt = 0, pitch = 42, h = 34} = {}) {
  // rows: [[text, x], ...] 줄 목록. 사진 전체가 tilt 만큼 기운 상태(글자 윗변도 같은 기울기)
  const words = [];
  rows.forEach((row, r) => row.forEach(([text, x]) => {
    const y = 200 + r * pitch + tilt * x;
    words.push([text, x, y, h]);
  }));
  return toVision(words, [tilt]);
}
const SAMPLE_ROWS = [
  [['컴포즈커피', 200], ['1809호점', 420]],
  [['상품명', 120], ['단가', 380], ['수량', 520], ['금액', 680]],
  [['카페라떼(ICE)', 160], ['2,900', 380], ['1', 520], ['2,900', 690]],
  [['아메리카노', 150], ['1,800', 380], ['2', 520], ['3,600', 690]],
  [['합계', 120], ['6,500', 690]],
  [['청구금액', 140], ['6,500', 690]],
  [['신용카드', 140], ['6,500', 690]],
  [['승인번호:', 160], ['21257325', 420]],
  [['받은금액', 140], ['6,500', 690]],
];
for (const tilt of [0, 0.02, -0.03, 0.06]) {
  test(`줄 복원: 고르게 기운 영수증(tilt ${tilt}) → 국소 보정 결과가 예전과 같다`, () => {
    const v = gridReceipt(SAMPLE_ROWS, {tilt});
    const txt = (rows) => rows.map((r) => r.map((w) => w.text).join(' '));
    const before = txt(P.layoutWordRows(v));
    const after = txt(P.layoutWordRows(v, {localSlope: true}));
    assert.deepEqual(after, before);
    assert.equal(after.length, SAMPLE_ROWS.length);
    assert.equal(P.parseReceiptText('', P.layoutLines(v)).totalAmount, 6500);
  });
}

test('줄 복원: 단어 600개 영수증도 1초 안에 끝난다', () => {
  const rows = [];
  for (let r = 0; r < 150; r++) rows.push([['품목' + r, 150], ['1,000', 380], ['1', 520], ['1,000', 690]]);
  const v = gridReceipt(rows, {tilt: 0.01});
  const t0 = Date.now();
  const out = P.layoutWordRows(v, {localSlope: true});
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0}ms`);
  assert.equal(out.length, 150);
});
