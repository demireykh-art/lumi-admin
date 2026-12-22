/**
 * consult-sets-lib.js 단위 테스트 — 🩺 상담 차트 Phase 2 (2/2) 세트 마스터 · 시드 계획 · 베가스 코드 파서 (2026-12-22)
 *   실행: node --test test/consult
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const L = require('../../consult-sets-lib.js');
const C = require('../../consult-chart-lib.js');
const MASTER = JSON.parse(readFileSync(new URL('../../consult-sets-master.json', import.meta.url), 'utf8'));

test('master JSON: 카테고리 트리가 lib CATEGORIES 와 같다 · 시드 11건 · 단가·구성 없음(추측 금지) · 환자 필드 없음', () => {
  assert.deepEqual(MASTER.categories.map(c => [c.cat, c.order, c.subs]), L.CATEGORIES.map(c => [c.cat, c.order, c.subs]));
  assert.equal(MASTER.sets.length, 11);
  for (const s of MASTER.sets) {
    assert.ok(!('price' in s) || s.price === null, s.code + ' 단가는 비워 둔다');
    assert.ok(!s.items || s.items.length === 0);
    assert.deepEqual(L.validateSet(L.normalizeSet(s)), []);
  }
  assert.ok(!/chartNo|patientName|phone|주민/.test(JSON.stringify(MASTER)));
  assert.deepEqual(MASTER.sets.filter(s => s.cat === '시그니처').map(s => s.code), ['LM110', 'LM111', 'LM210', 'LM310']);
  assert.deepEqual(MASTER.sets.filter(s => s.cat === '클리어밸런스').map(s => s.code), ['CB030', 'CB031', 'CB020', 'CB021', 'CB010', 'CB011', 'CB022']);
});

test('setIdFor: 카테고리 접두사 + 코드 소문자 · 코드 없으면 이름 해시 · 같은 입력 → 같은 ID', () => {
  assert.equal(L.setIdFor('시그니처', 'LM110'), 'sig_lm110');
  assert.equal(L.setIdFor('클리어밸런스', 'CB030'), 'cb_cb030');
  assert.equal(L.setIdFor('운영', 'A-1 2'), 'ops_a12');
  const a = L.setIdFor('피부시술', '', '홍터', '색소·홍터');
  assert.match(a, /^skin_n[0-9a-z]+$/);
  assert.equal(a, L.setIdFor('피부시술', '', '홍터', '색소·홍터'));
  assert.notEqual(a, L.setIdFor('피부시술', '', '홍터2', '색소·홍터'));
});

test('normalizeSet / validateSet: 기본값 · price null 유지 · 알 수 없는 분류·하위 묶음·코드 20자 초과 거부', () => {
  const s = L.normalizeSet({ cat: '시그니처', name: '포인트콜라겐', code: 'LM110' });
  assert.equal(s.id, 'sig_lm110');
  assert.equal(s.price, null); assert.equal(s.vatIncluded, null); assert.equal(s.active, true); assert.deepEqual(s.items, []);
  assert.equal(L.normalizeSet({ cat: '시그니처', name: 'x', price: '' }).price, null);
  assert.equal(L.normalizeSet({ cat: '시그니처', name: 'x', price: '110만' }).price, 1100000);
  assert.deepEqual(L.validateSet(L.normalizeSet({ cat: '없는분류', name: 'x' })), ['UNKNOWN_CAT']);
  assert.deepEqual(L.validateSet(L.normalizeSet({ cat: '운영', sub: '없는묶음', name: 'x' })), ['UNKNOWN_SUB']);
  assert.ok(L.validateSet(L.normalizeSet({ cat: '운영', name: 'x', code: 'X'.repeat(21) })).includes('CODE_TOO_LONG'));
  assert.ok(L.validateSet(L.normalizeSet({ cat: '운영', name: '' })).includes('NAME_REQUIRED'));
});

test('buildAccordion: 카테고리 순서 · 빈 하위 묶음 유지 · order 정렬 · 비활성 제외(옵션 포함) · 기타', () => {
  const sets = L.masterToDocs(MASTER).map(d => L.normalizeSet(d.doc, d.id));
  sets.push(L.normalizeSet({ cat: '운영', sub: '예약금', name: '예약금', order: 10 }));
  sets.push(L.normalizeSet({ cat: '시그니처', name: '꺼진 세트', active: false, order: 1 }));
  sets.push(L.normalizeSet({ cat: '이상한', name: '?', order: 1 }));
  const acc = L.buildAccordion(sets);
  assert.deepEqual(acc.map(g => g.cat), ['시그니처', '클리어밸런스', '피부시술', '여드름·관리', '운영', '기타']);
  assert.deepEqual(acc[0].direct.map(s => s.code), ['LM110', 'LM111', 'LM210', 'LM310']);
  assert.equal(acc[2].subs.length, 6);
  assert.ok(acc[2].subs.every(sg => sg.sets.length === 0));
  assert.equal(acc[4].subs.find(sg => sg.sub === '예약금').sets.length, 1);
  assert.equal(L.buildAccordion(sets, { includeInactive: true })[0].direct[0].name, '꺼진 세트');
});

test('searchSets: 이름·코드·카테고리·하위 묶음, 공백·괄호 무시, AND, 비활성 제외', () => {
  const sets = L.masterToDocs(MASTER).map(d => L.normalizeSet(d.doc, d.id));
  assert.deepEqual(L.searchSets(sets, '포인트 콜라겐').map(s => s.code), ['LM110', 'LM111']);
  assert.deepEqual(L.searchSets(sets, 'cb03').map(s => s.code), ['CB030', 'CB031']);
  assert.deepEqual(L.searchSets(sets, '1세트2회').map(s => s.code), ['CB030']);
  assert.equal(L.searchSets(sets, '클리어밸런스').length, 7);
  assert.deepEqual(L.searchSets(sets, 'PTT 3').map(s => s.code), ['CB011']);
  assert.deepEqual(L.searchSets(sets, ''), []);
  sets[0].active = false;
  assert.deepEqual(L.searchSets(sets, 'LM110'), []);
});

test('setToOrders: 구성 없음 → 세트 1건 · 단가 null → pricePending (0원 아님) · orderFromProc 와 같은 필드', () => {
  let n = 0; const newId = () => 'o' + (++n);
  const r = L.setToOrders(L.normalizeSet({ cat: '시그니처', name: '포인트콜라겐', code: 'LM110' }), { newId });
  assert.equal(r.orders.length, 1); assert.equal(r.pending, 1);
  const o = r.orders[0];
  assert.equal(o.unitPrice, null); assert.equal(o.price, null); assert.equal(o.pricePending, true);
  assert.equal(o.procName, '포인트콜라겐'); assert.equal(o.code, 'LM110'); assert.equal(o.setId, 'sig_lm110');
  const ref = C.orderFromProc({ procId: 'p', price: 1 }, 'x');
  for (const k of Object.keys(ref)) assert.ok(k in o, '필드 ' + k);
  const priced = L.setToOrders(L.normalizeSet({ cat: '운영', sub: '검사', name: '검사', price: 90000, vatIncluded: true }), { newId }).orders[0];
  assert.equal(priced.price, 90000); assert.equal(priced.pricePending, undefined);
});

test('setToOrders: 구성 오더 · 수가표 procId 단가 보충 · 텍스트/진단 분리', () => {
  const procs = [{ procId: 'v2', name: '100U', treatmentName: '보톡스', price: 300000, vatIncluded: true, code: 'BTX' }];
  const set = L.normalizeSet({ cat: '피부시술', sub: '보톡스', name: '보톡스 세트', items: [
    { kind: 'order', procId: 'v2', procName: '', qty: 2, price: null },
    { kind: 'order', procId: 'zz', procName: '모르는 오더', qty: 1, price: null, vatIncluded: false },
    { kind: 'diagnosis', tag: '탄력' }, { kind: 'text', text: '# 마취연고' }] });
  const r = L.setToOrders(set, { procs, displayName: p => p.treatmentName + ' · ' + p.name });
  assert.equal(r.orders[0].procName, '보톡스 · 100U');
  assert.equal(r.orders[0].unitPrice, 300000); assert.equal(r.orders[0].price, 600000); assert.equal(r.orders[0].code, 'BTX');
  assert.equal(r.orders[1].pricePending, true); assert.equal(r.orders[1].vatIncluded, false);
  assert.deepEqual(r.tags, ['탄력']); assert.deepEqual(r.texts, ['# 마취연고']);
  assert.equal(L.appendNoteText('기존', r.texts), '기존\n# 마취연고');
  assert.equal(L.appendNoteText('기존\n# 마취연고', r.texts), '기존\n# 마취연고', '같은 블록은 다시 붙이지 않음');
});

test('ConsultChartLib 연동: 단가 미입력 오더는 합계에서 빠지고 pendingCount · 단가 입력 시 해제 · payload 는 0으로 바꾸지 않음', () => {
  const pend = L.setToOrders(L.normalizeSet({ cat: '시그니처', name: '랩핑글로우', code: 'LM210' }), { newId: () => 'p1' }).orders[0];
  const normal = C.orderFromProc({ procId: 'v1', price: 100000, vatIncluded: true }, 'n1');
  const calc = C.computePayment([pend, normal], {});
  assert.equal(calc.subtotal, 100000); assert.equal(calc.pendingCount, 1);
  assert.equal(C.computePayment([normal], {}).pendingCount, 0);
  const q2 = C.setOrderQty(pend, 3);
  assert.equal(q2.price, null); assert.equal(q2.qty, 3); assert.equal(q2.pricePending, true);
  assert.equal(C.setOrderUnitPrice(pend, ''), pend, '빈칸이면 그대로 가격 확인');
  const set = C.setOrderUnitPrice(q2, '50,000');
  assert.equal(set.price, 150000); assert.equal(set.pricePending, undefined); assert.equal(C.isPricePending(set), false);
  const payload = C.buildVisitPayload({ consultSection: { confirmedOrders: [pend, normal] }, payment: {} }, { isNew: true, now: 'n', by: 'b', status: 'draft' });
  assert.equal(payload.consultSection.confirmedOrders[0].price, null);
  assert.equal(payload.consultSection.confirmedOrders[1].price, 100000);
  assert.equal(payload.payment.subtotal, 100000);
});

test('planSeedSets: 빈 DB → create 11 · 재실행(같은 문서) → keep · 사용자 단가·메모 보존, 빈 필드만 fill', () => {
  const p1 = L.planSeedSets(MASTER, {}, { now: 'T', by: 'seed' });
  assert.equal(p1.summary.total, 11); assert.equal(p1.summary.create, 11); assert.equal(p1.writes, 11);
  assert.equal(p1.summary.pricePending, 11);
  assert.deepEqual(p1.summary.byCategory['시그니처'], { total: 4, pricePending: 4 });
  const existing = Object.fromEntries(p1.plan.map(p => [p.id, p.write]));
  const p2 = L.planSeedSets(MASTER, existing, { now: 'T2' });
  assert.equal(p2.summary.keep, 11); assert.equal(p2.writes, 0);
  existing.sig_lm110 = { ...existing.sig_lm110, price: 330000, vatIncluded: true, memo: '원장님 확인', name: '' , active: false };
  const p3 = L.planSeedSets(MASTER, existing, { now: 'T3' });
  const lm = p3.plan.find(p => p.id === 'sig_lm110');
  assert.equal(lm.action, 'fill'); assert.deepEqual(lm.fields, ['name']);
  assert.equal(lm.result.price, 330000); assert.equal(lm.result.active, false); assert.equal(lm.result.memo, '원장님 확인');
  assert.equal(p3.summary.pricePending, 10);
});

test('planSeedSets: 중복 ID · 잘못된 세트는 error 로 보고하고 쓰지 않음', () => {
  const bad = { sets: [{ cat: '시그니처', code: 'LM1', name: 'a' }, { cat: '시그니처', code: 'LM1', name: 'b' }, { cat: '없음', name: 'c' }] };
  const p = L.planSeedSets(bad, {});
  assert.equal(p.summary.create, 1); assert.equal(p.summary.error, 2);
  assert.deepEqual(p.errors.map(e => e.errors[0]), ['DUP_ID', 'UNKNOWN_CAT']);
});

test('parseMoney: 콤마·만·만원·천·₩·원·빈칸·해석 불가', () => {
  assert.equal(L.parseMoney('1,100,000'), 1100000);
  assert.equal(L.parseMoney('1100000'), 1100000);
  assert.equal(L.parseMoney('110만'), 1100000);
  assert.equal(L.parseMoney('110만원'), 1100000);
  assert.equal(L.parseMoney('1.5만'), 15000);
  assert.equal(L.parseMoney('8만5천'), 85000);
  assert.equal(L.parseMoney('₩90,000'), 90000);
  assert.equal(L.parseMoney('81,818원'), 81818);
  assert.equal(L.parseMoney(' '), null);
  assert.equal(L.parseMoney('-'), null);
  assert.ok(Number.isNaN(L.parseMoney('문의')));
  assert.ok(Number.isNaN(L.parseMoney('1,00,0')));
});

test('parseDelimited: BOM · 따옴표 안 콤마·줄바꿈 · "" 이스케이프 · CRLF · 탭 자동 감지', () => {
  const rows = L.parseDelimited('\uFEFF코드,명칭,단가\r\nA1,"홍터, 레이저",100000\r\nA2,"줄\n바꿈 ""큰""",1\r\n');
  assert.deepEqual(rows, [['코드', '명칭', '단가'], ['A1', '홍터, 레이저', '100000'], ['A2', '줄\n바꿈 "큰"', '1']]);
  assert.deepEqual(L.parseDelimited('코드\t명칭\nA\t1,000'), [['코드', '명칭'], ['A', '1,000']]);
});

test('parseFeeCodeTable: 베가스 헤더(코드|제약회사|명칭|픽업|단가|VAT|구분|과세|POD) · 단가=공급가, VAT=부가세액 → price=합계', () => {
  const tsv = [
    '기타비급여코드 목록',                                   // 헤더 전 안내 줄
    '코드\t제약회사\t명칭\t픽업\t단가\tVAT\t구분\t과세\tPOD',
    'T4\t\t4종검사\t\t81,818\t8,182\t검사\t과세\t',
    'X1\t\t비과세 항목\t\t50,000\t0\t기타\t비과세\t',
    '',
    '코드\t제약회사\t명칭\t픽업\t단가\tVAT\t구분\t과세\tPOD',    // 헤더 반복
    'X2\t\t부가세 빈칸\t\t100000\t\t기타\t과세\t',
    'X3\t\t단가 빈칸\t\t\t\t기타\t\t'
  ].join('\n');
  const r = L.parseFeeCodeTable(tsv);
  assert.equal(r.ok, true); assert.deepEqual(r.errors, []);
  assert.equal(r.header.row, 2);
  assert.deepEqual(r.items.map(i => i.code), ['T4', 'X1', 'X2', 'X3']);
  const [t4, x1, x2, x3] = r.items;
  assert.deepEqual([t4.supplyPrice, t4.vatAmount, t4.price, t4.vatIncluded, t4.taxable, t4.category], [81818, 8182, 90000, true, true, '검사']);
  assert.deepEqual([x1.price, x1.vatAmount, x1.vatIncluded, x1.taxable], [50000, 0, false, false]);
  assert.deepEqual([x2.vatAmount, x2.price, x2.vatComputed], [10000, 110000, true]);
  assert.deepEqual([x3.price, x3.supplyPrice, x3.vatAmount], [null, null, null]);
  assert.equal(t4.raw.name, '4종검사');
});

test('parseFeeCodeTable: 헤더 동의어(오더명·금액·부가세·과세여부) · 잘못된 행은 errors[] (throw 없음)', () => {
  const csv = [
    '구분,코드,오더명,금액,부가세,과세여부',
    '시술,OK1,정상,"1,000",100,Y',
    '시술,,이름만 코드없음,2000,200,Y',
    '시술,TOOLONGCODE_123456789,긴 코드,1000,100,Y',
    '시술,OK1,중복,1000,100,Y',
    '시술,BAD1,금액 이상,문의,,Y',
    '시술,BAD2,과세 이상,1000,100,몰라',
    '시술,NONAME,,1000,100,Y'
  ].join('\n');
  const r = L.parseFeeCodeTable(csv);
  assert.deepEqual(r.items.map(i => i.name), ['정상', '이름만 코드없음']);
  assert.deepEqual(r.errors.map(e => [e.row, e.code]), [[4, 'CODE_TOO_LONG'], [5, 'DUP_CODE'], [6, 'BAD_PRICE'], [7, 'BAD_TAXABLE'], [8, 'NAME_REQUIRED']]);
  assert.equal(r.items[0].price, 1100);
  const none = L.parseFeeCodeTable('그냥 메모\n아무 표 아님');
  assert.equal(none.ok, false); assert.equal(none.errors[0].code, 'NO_HEADER');
  assert.doesNotThrow(() => L.parseFeeCodeTable(''));
});

test('feeItemToSet: 파서 결과 → 세트 문서 (단가 없음은 null 유지)', () => {
  const r = L.parseFeeCodeTable('코드,명칭,단가,VAT\nH1,홍터,"100,000","10,000"\nH2,미정,,');
  const s1 = L.feeItemToSet(r.items[0], '피부시술', '색소·홍터', 10);
  assert.deepEqual([s1.id, s1.price, s1.vatIncluded, s1.sub], ['skin_h1', 110000, true, '색소·홍터']);
  const s2 = L.feeItemToSet(r.items[1], '운영', '검사', 20);
  assert.equal(s2.price, null); assert.equal(s2.vatIncluded, null);
});

test('scripts/seed-consult-sets.mjs: 기본 dry-run(쓰기 0건) · --out 계획 JSON · 자격 없이 --apply 거부', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const script = new URL('../../scripts/seed-consult-sets.mjs', import.meta.url).pathname;
  const env = { ...process.env }; delete env.GOOGLE_APPLICATION_CREDENTIALS; delete env.FIRESTORE_EMULATOR_HOST;
  const out = join(mkdtempSync(join(tmpdir(), 'cs-')), 'plan.json');
  const txt = execFileSync(process.execPath, [script, '--out=' + out], { env, encoding: 'utf8' });
  assert.match(txt, /DRY-RUN/); assert.match(txt, /쓰기 0건/); assert.match(txt, /단가 미입력 11건/);
  const plan = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(plan.apply, false); assert.equal(plan.summary.create, 11);
  const r = spawnSync(process.execPath, [script, '--apply'], { env, encoding: 'utf8' });
  assert.equal(r.status, 1); assert.match(r.stderr, /--apply 에는/);
});
