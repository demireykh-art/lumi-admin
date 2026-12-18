/**
 * 통합앱(staff.html) 식사 영수증 OCR 화면 검증 — 실제 인라인 소스를 잘라 vm 에서 실행.
 *   총액 100만 원 이상·품목 > 총액·warnings 가 있으면 금액 칸을 자동으로 채우지 않고
 *   빨간 "확인 필요"를 띄우는지, 정상이면 예전처럼 채우는지 본다.
 *   실행: node --test test/receipt
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = readFileSync(path.join(ROOT, 'staff.html'), 'utf8');

function extractFunction(src, name) {
  const m = new RegExp('\\n(\\s*)((?:async\\s+)?function\\s+' + name + '\\s*\\()').exec(src);
  if (!m) throw new Error('함수를 찾지 못함: ' + name);
  const start = m.index + 1 + m[1].length;
  let i = src.indexOf('{', start), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) break; }
  }
  return src.slice(start, i + 1);
}
function extractConst(src, name) {
  const m = new RegExp('\\n\\s*(const\\s+' + name + '\\s*=[\\s\\S]*?;)\\s*(?://[^\\n]*)?\\n').exec(src);
  if (!m) throw new Error('상수를 찾지 못함: ' + name);
  return m[1];
}

function makeApp(responses) {
  const els = {};
  const el = (id) => (els[id] ||= { id, value: '', innerHTML: '', disabled: false, textContent: '' });
  const calls = { amountChange: 0, hint: 0 };
  const ctx = vm.createContext({
    document: { getElementById: el },
    functions: { httpsCallable: () => async () => ({ data: responses.shift() }) },
    _mealCompressImage: async () => 'b64',
    _esc: (s) => String(s),
    formatCurrency: (n) => '₩' + Number(n).toLocaleString('en-US'),
    _mealOcrTextToggle: () => '',
    validateMeal: () => {},
    onMealAmountChange: () => { calls.amountChange++; },
    updatePersonalMealHint: () => { calls.hint++; },
  });
  const code = [
    'var _mealReceipts={personal:[], group:[]}; var _mealOcrBusy=false;',
    extractConst(SRC, 'OCR_TOTAL_LIMIT'),
    extractConst(SRC, '_OCR_WARN_TEXT'),
    ...['moneyText', '_setMealSaveLock', '_mealReceiptStatusEl', '_mealOcrIssues',
      '_applyMealReceiptTotals', '_renderMealReceipts', 'removeMealReceipt', 'onMealReceiptPicked']
      .map((n) => extractFunction(SRC, n)),
  ].join('\n');
  vm.runInContext(code, ctx);
  return { ctx, el, calls };
}
const pick = async (app, target, n) =>
  app.ctx.onMealReceiptPicked({ files: Array.from({ length: n }, () => ({})), value: 'x' }, target);
const ok = (total, items = [], extra = {}) =>
  ({ ok: true, text: '', parsed: { confidence: 'high', totalAmount: total, items, warnings: [], ...extra } });

test('정상 영수증 → 금액 칸 자동 채움, 확인 필요 없음', async () => {
  const app = makeApp([ok(5500, [{ name: '오뎅', amount: 3900 }, { name: '짜파게티', amount: 1600 }])]);
  await pick(app, 'personal', 1);
  assert.equal(app.el('personalMealAmount').value, '5,500');
  assert.ok(!/확인 필요/.test(app.el('personalReceiptStatus').innerHTML));
});

test('예전 서버 응답(₩6,636,298 · high · 품목 13,900) → 자동 채움 없이 빨간 확인 필요', async () => {
  const app = makeApp([ok(6636298, [{ name: '얼큰 오뎅 한그릇', amount: 13900 }, { name: '짜파게티 큰 사발', amount: 1600 }])]);
  app.el('mealAmount').value = '';
  await pick(app, 'group', 1);
  assert.equal(app.el('mealAmount').value, '');
  const html = app.el('mealReceiptStatus').innerHTML;
  assert.match(html, /⚠ 확인 필요/);
  assert.match(html, /금액이 비정상적으로 큽니다/);
  assert.match(html, /직접 입력/);
  assert.match(html, /var\(--red\)/);
});

test('high 여도 품목이 총액보다 크면 확인 필요 (13,900 > 5,500)', async () => {
  const app = makeApp([ok(5500, [{ name: '얼큰 오뎅 한그릇', amount: 13900 }, { name: '짜파게티', amount: 1600 }])]);
  await pick(app, 'personal', 1);
  assert.equal(app.el('personalMealAmount').value, '');
  assert.match(app.el('personalReceiptStatus').innerHTML, /결제금액보다 큰 품목이 있습니다/);
});

test('품목 합계 > 총액 → 확인 필요', async () => {
  const app = makeApp([ok(5000, [{ name: 'a메뉴', amount: 3000 }, { name: 'b메뉴', amount: 3000 }])]);
  await pick(app, 'personal', 1);
  assert.equal(app.el('personalMealAmount').value, '');
  assert.match(app.el('personalReceiptStatus').innerHTML, /품목 합계가 결제금액보다 큽니다/);
});

test('서버 warnings 가 오면 사유와 함께 확인 필요', async () => {
  const app = makeApp([ok(5000, [], { confidence: 'low', warnings: ['ITEM_EXCEEDS_TOTAL'] })]);
  await pick(app, 'personal', 1);
  assert.equal(app.el('personalMealAmount').value, '');
  assert.match(app.el('personalReceiptStatus').innerHTML, /결제금액보다 큰 품목이 있습니다/);
});

test('여러 장 중 한 장이 이상하면 앞서 채운 합계도 비우고, 그 장을 빼면 다시 채운다', async () => {
  const app = makeApp([ok(5500), ok(6636298)]);
  await pick(app, 'group', 2);
  assert.equal(app.el('mealAmount').value, '');
  assert.match(app.el('mealReceiptStatus').innerHTML, /자동으로 채우지 않았습니다/);
  app.ctx.removeMealReceipt('group', 1);
  assert.equal(app.el('mealAmount').value, '5,500');
});

test('low(추측) 이지만 검증 문제 없으면 예전처럼 채우고 주황 확인 필요', async () => {
  const app = makeApp([ok(2900, [], { confidence: 'low' })]);
  await pick(app, 'personal', 1);
  assert.equal(app.el('personalMealAmount').value, '2,900');
  assert.match(app.el('personalReceiptStatus').innerHTML, /#d97706/);
});
