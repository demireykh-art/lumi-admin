/**
 * functions/receipt-parser.js 단위 테스트 — 영수증 OCR 파서·줄 복원
 *   실행: node --test test/receipt/receipt-parser.test.mjs
 *
 * 2026-12-18 CU 영수증 오인식 버그(실제 결제금액 5,500원 → 6,636,298원,
 * 품목 1 3,900 → 13,900) 회귀 테스트 + 기존 정상 동작 회귀 확인.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const R = require('../../functions/receipt-parser.js');

// ── CU 영수증 단어 중심 좌표 (사진에서 잰 값) ───────────────────────────
const CU_WORDS = [
  ['*결제금액', 250, 1334, 40], ['5,500', 740, 1360, 35],
  ['신용카드', 260, 1376, 40], ['5,500', 745, 1409, 35],
  ['**********', 200, 1419, 25], ['신용카드', 430, 1419, 40], ['**********', 700, 1419, 25],
  ['카드번호:', 240, 1462, 40], ['9411-1100-****-831*', 520, 1462, 35],
  ['카드회사:', 240, 1506, 40], ['005', 400, 1506, 35], ['신한카드', 710, 1541, 45],
  ['할부개월:', 250, 1547, 40], ['00', 420, 1550, 35],
  ['승인번호:', 545, 1570, 45], ['06636298', 710, 1588, 35],
  ['결제금액:', 262, 1584, 45], ['5,500', 740, 1631, 35],
  ['*표시상품은부가세면세품목임.', 300, 1680, 40], ['객층:00', 220, 1705, 38],
  ['담당:이*주', 430, 1705, 38], ['NO:8781', 600, 1700, 38], ['12:34', 720, 1705, 35],
];

// 단어 중심 (x, y) 와 높이 h 로 Vision 응답 구조를 만든다.
// slopeFn 으로 단어 상자 윗변 기울기(0~0.03)를 흔들어 준다.
function buildVision(words, slopeFn = () => 0.015) {
  const out = words.map(([text, x, y, h], i) => {
    const w = Math.max(28, text.length * 16);
    const dy = slopeFn(i, text) * w;
    const x0 = x - w / 2;
    const x1 = x + w / 2;
    const y0 = y - h / 2 - dy / 2;
    const y1 = y + h / 2 - dy / 2;
    return {
      symbols: text.split('').map((t) => ({ text: t })),
      boundingBox: { vertices: [
        { x: x0, y: y0 }, { x: x1, y: y0 + dy },
        { x: x1, y: y1 + dy }, { x: x0, y: y1 },
      ] },
    };
  });
  // 단어를 한 paragraphs 에 넣으면 Vision 의 읽기 순서와 무관하게 좌표로 복원된다
  return { pages: [{ blocks: [{ paragraphs: [{ words: out }] }] }] };
}

const rowTexts = (rows) => rows.map((r) => r.map((w) => w.text).join(' '));

// 사진에서 복원된 26줄 (버그 재현 당시의 파서 입력)
const CU_26_LINES = `****** 최근 영수증 발행 인쇄 ******
CU 삼전희망점
사업자등록번호:2152366068
서울특별시 송파구 백제고분로22길 5,
(삼전동) 1층
김창훈 TEL:07041252375
정부 방침으로 교환/환불 시 영수증
지참하셔야 합니다.(결제카드 지참)
30일 내 구매 점포 방문
*식품선도유지상품 및 일부품목제외
17354 2026-12-18(금) POS-01
얼큰 오뎅 한그릇 13,900
짜파게티 큰 사발 1 1,600
총 구 매 액 2 5,500
과세물품가액 5,000
부 가 세 500
*결 제 금 액
신 용 카 드 5,500
********** 신 용 카 드 ********** 5,500
카드번호: 9411-1100-****-831*
카드회사: 005 신한카드
할부개월: 00
결제금액: 승인번호: 06636298
5,500
*표시 상품은 부가세 면세 품목 임.
객층:00 담당:이*주 NO:8781 12:34`;

test('CU 영수증: layoutWordRows 가 결제금액: 과 승인번호:/06636298 을 한 줄로 묶지 않는다', () => {
  for (const slopeFn of [
    () => 0,
    () => 0.015,
    (i) => 0.03 * ((i % 3) / 2),
    (i) => 0.01 + 0.02 * ((i % 2)),
  ]) {
    const rows = R.layoutWordRows(buildVision(CU_WORDS, slopeFn));
    assert.ok(rows && rows.length, 'rows');
    const texts = rowTexts(rows);
    for (const line of texts) {
      const hasTotalLabel = /결제금액/.test(line);
      const hasNumContext = /승인번호|06636298/.test(line);
      assert.ok(!(hasTotalLabel && hasNumContext),
        `결제금액 줄에 승인번호가 섞임: ${JSON.stringify(line)}`);
    }
    // 결제금액 라벨과 5,500 이 함께 있거나 바로 이웃한 줄이어야 한다
    const joined = texts.join('\n');
    assert.match(joined, /결제금액:/);
    assert.match(joined, /5,500/);
  }
});

test('CU 영수증: 줄 복원 결과로 파싱하면 5,500원 · high', () => {
  const rows = R.layoutLines(buildVision(CU_WORDS, () => 0.015));
  const p = R.parseReceiptText('', rows);
  assert.equal(p.ok, true);
  assert.equal(p.totalAmount, 5500);
  assert.equal(p.confidence, 'high');
});

test('CU 영수증 26줄(버그 재현 입력): 5,500원 · high · 품목 13,900 → 3,900 분리', () => {
  const p = R.parseReceiptText(CU_26_LINES, null);
  assert.equal(p.ok, true);
  assert.equal(p.totalAmount, 5500);
  assert.notEqual(p.totalAmount, 6636298);
  assert.equal(p.confidence, 'high');
  const amounts = p.items.map((it) => it.amount);
  assert.ok(!amounts.includes(13900), `13,900 이 남아 있음: ${JSON.stringify(p.items)}`);
  assert.deepEqual(amounts, [3900, 1600]);
  assert.deepEqual(p.warnings || [], []);
});

test('CU 영수증 정상 정렬 대조군: 5,500원 · 품목 13,900 → 3,900', () => {
  const lines = [
    '얼큰 오뎅 한그릇 13,900',
    '짜파게티 큰 사발 1 1,600',
    '총 구 매 액 2 5,500',
    '신 용 카 드 5,500',
    '할부개월: 00 승인번호: 06636298',
    '결제금액:',
    '5,500',
  ];
  const p = R.parseReceiptText('', lines);
  assert.equal(p.ok, true);
  assert.equal(p.totalAmount, 5500);
  assert.equal(p.confidence, 'high');
  assert.deepEqual(p.items.map((it) => it.amount), [3900, 1600]);
  assert.deepEqual(p.warnings || [], []);
});

test('승인번호 06636298 은 같은 줄·단독 줄에서도 총액으로 채택되지 않는다', () => {
  assert.deepEqual(R.totalLineTokens('결제금액: 승인번호: 06636298'), []);
  assert.deepEqual(R.totalLineTokens('결제금액: 06636298'), []);
  assert.deepEqual(R.totalLineTokens('5,500'), ['5,500']);
  assert.deepEqual(R.totalLineTokens('2,900'), ['2,900']);
  assert.ok(R.isNumberContextLine('승인번호: 06636298'));
  assert.ok(R.isNumberContextLine('카드번호: 9411-1100-****-831*'));

  const cases = [
    ['결제금액: 승인번호: 06636298', '5,500', '총 구 매 액 5,500'],
    ['결제금액: 06636298', '5,500', '신 용 카 드 5,500'],
    ['결제금액:', '승인번호: 06636298', '5,500', '총 구 매 액 5,500'],
    ['결제금액:', '06636298', '5,500'],
  ];
  for (const lines of cases) {
    const p = R.parseReceiptText('', lines);
    assert.equal(p.ok, true, JSON.stringify(lines));
    assert.equal(p.totalAmount, 5500, JSON.stringify(lines));
  }
});

test('총액 상한(1,000,000원) — 상한 초과 값은 총액으로 쓰지 않는다', () => {
  const p = R.parseReceiptText('', ['결제금액: 1,500,000']);
  assert.equal(p.ok, false);
  assert.equal(p.totalAmount, null);
  assert.ok((R.MAX_TOTAL_WON || 0) === 1000000);

  // 상한 초과 후보 + 정상 후보가 같이 있으면 정상 후보를 쓴다
  const q = R.parseReceiptText('', ['결제금액 1,500,000', '총 구 매 액 5,500', '신 용 카 드 5,500']);
  assert.equal(q.ok, true);
  assert.equal(q.totalAmount, 5500);
});

test('후보 교차검증 — 라벨 후보가 엇갈리면 최빈값(반복 포함)을 쓰고 low + warning', () => {
  const p = R.parseReceiptText('', [
    '결제금액 6,000',
    '총 구 매 액 5,500',
    '신 용 카 드 5,500',
    '5,500',
    '5,500',
  ]);
  assert.equal(p.ok, true);
  assert.equal(p.totalAmount, 5500);
  assert.equal(p.confidence, 'low');
  assert.ok((p.warnings || []).includes('TOTAL_CANDIDATE_MISMATCH'));
});

test('품목 합계가 총액을 넘고 분리로 맞출 수 없으면 low + warning', () => {
  const p = R.parseReceiptText('', [
    '해물짬뽕 9,000',
    '탕수육 9,000',
    '합계 12,000',
  ]);
  assert.equal(p.ok, true);
  assert.equal(p.totalAmount, 12000);
  assert.equal(p.confidence, 'low');
  assert.ok((p.warnings || []).includes('ITEM_SUM_MISMATCH'));
});

test('개별 품목 금액이 총액을 넘고 분리 후보가 안 맞으면 그 품목을 버리고 low + warning', () => {
  const p = R.parseReceiptText('', [
    '스테이크 25,000',
    '결제금액 5,500',
  ]);
  assert.equal(p.ok, true);
  assert.equal(p.totalAmount, 5500);
  assert.equal(p.confidence, 'low');
  assert.ok((p.warnings || []).includes('ITEM_EXCEEDS_TOTAL'));
  assert.ok(!p.items.some((it) => it.amount === 25000));
});

test('기존 정상 영수증 회귀 — 배달앱', () => {
  const lines = [
    '주문내역',
    '메뉴금액 14,500',
    '총 주문 금액 18,000',
    '배달팁 3,400',
    '총 할인금액 4,400',
    '결제금액 13,500',
  ];
  const p = R.parseReceiptText('', lines);
  assert.equal(p.ok, true);
  assert.equal(p.totalAmount, 13500);
  assert.equal(p.confidence, 'high');
  assert.equal(p.foodAmount + p.deliveryFee, 13500);
});

test('기존 정상 영수증 회귀 — POS 4자리·구분자 있는 금액', () => {
  const a = R.parseReceiptText('', ['아메리카노 1 2,900', '합계 2,900']);
  assert.equal(a.ok, true);
  assert.equal(a.totalAmount, 2900);
  assert.equal(a.confidence, 'high');

  const b = R.parseReceiptText('', ['[포장](ICE)카페라떼', '2,900 원', '총주문금액']);
  assert.equal(b.ok, true);
  assert.equal(b.totalAmount, 2900);

  const c = R.parseReceiptText('', ['총주문금액 2900']);
  assert.equal(c.ok, true);
  assert.equal(c.totalAmount, 2900);
});

test('기존 정상 영수증 회귀 — 결제금액·신용카드 일치하는 카드 영수증', () => {
  const p = R.parseReceiptText('', [
    '카페라떼 1 5,500',
    '총 구 매 액 5,500',
    '결제금액 5,500',
    '신 용 카 드 5,500',
  ]);
  assert.equal(p.ok, true);
  assert.equal(p.totalAmount, 5500);
  assert.equal(p.confidence, 'high');
  assert.deepEqual(p.items, [{ name: '카페라떼', amount: 5500 }]);
});

test('layoutWordRowsClassic(표 OCR 경로)은 기존 전역 기울기 방식을 유지한다', () => {
  // 일직선 표: 3행 x 3열
  const words = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      words.push([`셀${r}${c}`, 100 + c * 200, 100 + r * 50, 24]);
    }
  }
  const rows = R.layoutWordRowsClassic(buildVision(words, () => 0));
  assert.equal(rows.length, 3);
  assert.deepEqual(rowTexts(rows), [
    '셀00 셀01 셀02', '셀10 셀11 셀12', '셀20 셀21 셀22',
  ]);
  // 개선된 layoutWordRows 도 일직선 표는 그대로 묶는다
  const rows2 = R.layoutWordRows(buildVision(words, () => 0));
  assert.deepEqual(rowTexts(rows2), rowTexts(rows));
});
