// ERP 2-5 — 실사용 차액 기록: erp-core.js isPrepAdjustLocked · buildAdjustPlanV2 (순수) +
// 통합앱(staff.html) chartingPrepAdjust (실제 인라인 소스를 잘라 vm + 가짜 Firestore 트랜잭션으로 실행).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const SRC = fs.readFileSync(new URL('../../staff.html', import.meta.url), 'utf8');
const ErpCore = createRequire(import.meta.url)('../../erp-core.js');

function extractFunction(src, name) {
  const m = new RegExp('(async\\s+)?function\\s+' + name + '\\s*\\(').exec(src);
  if (!m) throw new Error('not found: ' + name);
  let i = src.indexOf('{', m.index), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) break;
  }
  return src.slice(m.index, i + 1);
}

// ── 가짜 Firestore: runTransaction 은 쓰기를 모았다가 콜백이 성공하면 한 번에 반영 ──
function makeTxDb(initial) {
  const docs = structuredClone(initial);
  const log = { commits: 0, aborts: 0, writes: [], direct: [] };
  let seq = 0;
  const ref = (col, id) => ({ col, id: id || ('tx' + (++seq)), key: col + '/' + (id || ('tx' + seq)) });
  const snap = (r) => ({ id: r.id, exists: r.key in docs, data: () => structuredClone(docs[r.key]) });
  const applyUpdate = (key, d) => {
    const cur = docs[key] || {};
    for (const [k, v] of Object.entries(d)) {
      if (k.includes('.')) { const [a, b] = k.split('.'); cur[a] = { ...(cur[a] || {}), [b]: structuredClone(v) }; }
      else cur[k] = structuredClone(v);
    }
    docs[key] = cur;
  };
  const noUndef = (o) => { if (JSON.stringify(o) !== JSON.stringify(JSON.parse(JSON.stringify(o)))) throw new Error('undefined'); };
  const db = {
    collection: (col) => ({
      doc: (id) => {
        const r = ref(col, id);
        r.get = async () => snap(r);
        r.update = async (d) => { log.direct.push({ col, id: r.id, data: d }); applyUpdate(r.key, d); };
        return r;
      },
    }),
    async runTransaction(fn) {
      const ops = [];
      const t = {
        async get(r) { if (ops.length) throw new Error('read after write'); return snap(r); },
        update(r, d) { ops.push(['update', r, d]); },
        set(r, d) { ops.push(['set', r, d]); },
      };
      try { await fn(t); } catch (e) { log.aborts++; throw e; }
      for (const [op, r, d] of ops) {
        for (const v of Object.values(d)) if (v === undefined) throw new Error('undefined field in ' + r.key);
        if (op === 'set') { noUndef(d); docs[r.key] = structuredClone(d); }
        else applyUpdate(r.key, d);
        log.writes.push({ op, col: r.col, id: r.id, data: d });
      }
      log.commits++;
    },
  };
  return { db, docs, log };
}

const BOTOX = { name: '보톡스 100U', unit: '개', contentQty: 100, contentUnit: 'U', openPolicy: 'reuse_until_expiry',
  openValidHours: 24, unitPrice: 200000, locations: { '냉장고': 10 }, currentStock: 10 };
const card = (cardId, rows) => ({ cardId, orderId: 'o_' + cardId, procId: 'p_btx', procName: '보톡스', status: 'waiting',
  recipeSnapshot: rows, deductionTxIds: [] });
const row = (itemId, plannedQty, unit, extra) => ({ itemId, itemName: itemId, plannedQty, actualQty: plannedQty, unit, plannedBase: null, ...extra });

function setup({ inventory = { botox: BOTOX }, cards, confirmAnswer = true } = {}) {
  const initial = { 'visits/v1': { status: 'consult_done', staffSection: { prepCards: structuredClone(cards) } } };
  for (const [id, d] of Object.entries(inventory)) initial['inventory/' + id] = d;
  const { db, docs, log } = makeTxDb(initial);
  const asks = [], alerts = [], toasts = [];
  const ctx = {
    db, ErpCore, console: { log() {}, warn() {}, error() {} },
    _chartingDraft: { staffSection: { prepCards: structuredClone(cards) } },
    _chartingCurrent: 'v1',
    currentUser: { id: 'kim', name: '김간호', role: 'nurse' },
    invItems: Object.entries(inventory).map(([id, d]) => ({ id, ...structuredClone(d) })),
    confirm: (m) => { asks.push(m); return confirmAnswer; },
    alert: (m) => alerts.push(m),
    chartingSetTab() {}, _chartToast: (m) => toasts.push(m),
    _chartComputeStatus: () => 'prep_done',
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const n of ['_sumLoc', '_erpPlain', '_prepAsk', '_erpPlanRefunds', 'chartingPrepComplete', 'chartingPrepCompleteV2',
    'chartingPrepRevert', '_refundVisitDeductions', '_makeRecipeSnapshot', 'chartingPrepUpdateQty', '_findPrepCard',
    '_prepAdjustLoad', '_prepAdjustPlan', '_prepAdjustSummary', 'chartingPrepAdjust']) {
    vm.runInContext(extractFunction(SRC, n), ctx);
  }
  const txs = () => Object.entries(docs).filter(([k]) => k.startsWith('inventoryTransactions/')).map(([k, v]) => ({ id: k.split('/')[1], ...v }));
  const visitCard = (id) => docs['visits/v1'].staffSection.prepCards.find(c => c.cardId === id);
  return { ctx, docs, log, asks, alerts, toasts, txs, visitCard };
}


const sumLoc = (l) => Object.values(l || {}).reduce((s, q) => s + (Number(q) || 0), 0);
const NOW = '2026-12-20T03:00:00.000Z'; // KST 12-20 12:00
// 0.3 vial(30U) 차감 직후 상태: sealed 9 + 개봉 70U
const afterUse = () => ({ ...structuredClone(BOTOX), locations: { '냉장고': 9 }, currentStock: 9,
  openUnits: [{ openId: 'ou1', status: 'active', loc: '냉장고', contentQty: 100, contentUnit: 'u', remainingQty: 70,
    openedAt: '2026-12-20T02:00:00.000Z', expiresAt: '2026-12-21T02:00:00.000Z' }] });
const USE_TX = { id: 'use1', type: 'procedure_use', itemId: 'botox', qty: -0.3, locBreakdown: { '냉장고': 1 }, openBreakdown: {}, unitCost: 200000 };

// ── 순수: buildAdjustPlanV2 ──
test('buildAdjustPlanV2: 0.3 → 0.2 → +0.1 환원 · openUnits 70U→80U · adjustsTxId 연결 · 입력 불변', () => {
  const item = afterUse(); const before = structuredClone(item);
  const p = ErpCore.buildAdjustPlanV2(item, 0.3, 0.2, USE_TX, NOW);
  assert.deepEqual(item, before);
  assert.equal(p.ok, true); assert.equal(p.noop, false);
  assert.equal(p.diffBase, -0.1);
  assert.equal(p.direction, 'refund');
  assert.equal(p.qty, 0.1);
  assert.equal(p.usageQty, 10); assert.equal(p.usageUnit, 'u');
  assert.equal(p.unitCost, 200000); assert.equal(p.costWon, -20000);
  assert.equal(p.openUnits[0].remainingQty, 80);
  assert.deepEqual(p.locationsAfter, { '냉장고': 9 });
  assert.deepEqual(p.openBreakdown, { ou1: 10 });
  assert.equal(p.adjustsTxId, 'use1');
  assert.deepEqual([p.tx.type, p.tx.reason, p.tx.adjustsTxId, p.tx.qty], ['adjust', 'actual_diff', 'use1', 0.1]);
  assert.deepEqual(p.openTx, []); assert.deepEqual(p.disposeTx, []);
});

test('buildAdjustPlanV2: 0.3 → 0.5 → −0.2 추가 차감 (개봉 잔량 70U 에서 20U 선소진)', () => {
  const p = ErpCore.buildAdjustPlanV2(afterUse(), 0.3, 0.5, USE_TX, NOW);
  assert.equal(p.ok, true);
  assert.equal(p.diffBase, 0.2);
  assert.equal(p.direction, 'deduct');
  assert.equal(p.qty, -0.2); assert.equal(p.tx.qty, -0.2); assert.equal(p.tx.baseQty, -0.2);
  assert.equal(p.usageQty, -20);
  assert.equal(p.costWon, 40000);
  assert.equal(p.openUnits[0].remainingQty, 50);
  assert.deepEqual(p.locationsAfter, { '냉장고': 9 });
  assert.deepEqual(p.openBreakdown, { ou1: 20 });
  assert.equal(p.tx.adjustsTxId, 'use1');
});

test('buildAdjustPlanV2: 개봉 잔량을 넘는 추가 차감은 sealed 에서 (0.3 → 1.2: 70U + 1개 sealed 그대로 + 0.2 소분)', () => {
  const p = ErpCore.buildAdjustPlanV2(afterUse(), 0.3, 1.2, USE_TX, NOW);
  assert.equal(p.ok, true);
  assert.equal(p.qty, -0.9);
  assert.equal(sumLoc(p.locationsAfter), 8); // 70U 소진 후 0.2 → 1개 개봉
  assert.equal(p.openTx.filter(o => o.action === 'close').length, 1);
  assert.equal(p.openTx.filter(o => o.action === 'open').length, 1);
});

test('buildAdjustPlanV2: 0.3 → 0.3 변경 없음 (noop, tx 없음)', () => {
  const p = ErpCore.buildAdjustPlanV2(afterUse(), 0.3, 0.3, USE_TX, NOW);
  assert.equal(p.ok, true); assert.equal(p.noop, true); assert.equal(p.diffBase, 0);
  assert.equal(p.tx, undefined); assert.deepEqual(p.openTx, []);
  assert.equal(ErpCore.buildAdjustPlanV2(afterUse(), 0.3, 0.3000001, USE_TX, NOW).noop, true);
});

test('buildAdjustPlanV2: 재고 부족이면 ok:false + shortageBase (부분 계획 없음)', () => {
  const p = ErpCore.buildAdjustPlanV2(afterUse(), 0.3, 20, USE_TX, NOW);
  assert.equal(p.ok, false); assert.equal(p.error, 'SHORT');
  assert.equal(p.shortageBase, 10); // 필요 19.7 − (0.7 + 9)
  assert.equal(p.locationsAfter, undefined);
  assert.equal(ErpCore.buildAdjustPlanV2(afterUse(), 0.3, -1, USE_TX, NOW).ok, false);
});

test('buildAdjustPlanV2: 예전 품목(함량·정책 없음) 환원은 prevTx.locBreakdown 으로 sealed 복원', () => {
  const item = { name: '거즈', unit: '개', locations: { A: 3, B: 5 } };
  const p = ErpCore.buildAdjustPlanV2(item, 4, 1, { id: 'u', qty: -4, locBreakdown: { B: 4 } }, NOW);
  assert.equal(p.qty, 3); assert.equal(p.usageUnit, '개'); assert.equal(p.usageQty, 3);
  assert.deepEqual(p.locationsAfter, { A: 3, B: 8 });
  assert.deepEqual(p.locBreakdown, { B: 3 });
  assert.equal(p.adjustsTxId, 'u');
  assert.equal(ErpCore.buildAdjustPlanV2(item, 0, 2, null, NOW).adjustsTxId, null);
});

// ── 순수: isPrepAdjustLocked (Asia/Seoul 날짜 경계) ──
test('isPrepAdjustLocked: 당일 false · 익일 true · KST 자정 경계 · 기준 없으면 잠김', () => {
  const L = ErpCore.isPrepAdjustLocked;
  const card = { preparedAt: '2026-12-20T14:59:59.000Z' }; // KST 12-20 23:59:59
  assert.equal(L(card, {}, '2026-12-20T00:00:00.000Z'), false); // KST 12-20 09:00
  assert.equal(L(card, {}, '2026-12-20T14:59:59.999Z'), false); // KST 12-20 23:59:59.999
  assert.equal(L(card, {}, '2026-12-20T15:00:00.000Z'), true);  // KST 12-21 00:00 — 익일
  assert.equal(L({ preparedAt: '2026-12-19T15:00:00.000Z' }, {}, '2026-12-20T14:00:00.000Z'), false); // UTC 로는 전날이지만 KST 같은 날
  assert.equal(L({ preparedAt: '2026-12-19T14:59:00.000Z' }, {}, '2026-12-19T15:01:00.000Z'), true);
  // doneAt 우선
  assert.equal(L({ preparedAt: '2026-12-19T03:00:00.000Z', doneAt: '2026-12-20T03:00:00.000Z' }, {}, NOW), false);
  // 방문 날짜 폴백 (YYYY-MM-DD 는 그대로 KST 날짜)
  assert.equal(L({}, { date: '2026-12-20' }, NOW), false);
  assert.equal(L({}, { date: '2026-12-19' }, NOW), true);
  assert.equal(L({}, { createdAt: '2026-12-20T01:00:00.000Z' }, NOW), false);
  // 기준 없음 → 보수적으로 잠김
  assert.equal(L({}, {}, NOW), true);
  assert.equal(L(null, null, NOW), true);
  // 입력 불변 · Date/epoch 허용
  const c2 = { preparedAt: new Date('2026-12-20T03:00:00Z') };
  assert.equal(L(c2, null, Date.parse(NOW)), false);
  assert.equal(ErpCore.kstDateOf('2026-12-20T15:00:00Z'), '2026-12-21');
});

// ── 통합: chartingPrepAdjust (가짜 Firestore 트랜잭션) ──
async function prepared(opts) {
  const s = setup({ cards: [card('c1', [row('botox', 30, 'U')])], ...opts });
  await s.ctx.chartingPrepComplete('c1');
  assert.equal(s.log.commits, 1);
  s.asks.length = 0;
  return s;
}

test('chartingPrepAdjust: 30U → 20U · adjust tx 1건(+0.1) · openUnits 80U · 카드 actualBase·adjustTxIds 저장', async () => {
  const s = await prepared();
  const useId = s.txs().find(t => t.type === 'procedure_use').id;
  const ok = await s.ctx.chartingPrepAdjust('c1', [{ idx: 0, qty: 20 }]);
  assert.equal(ok, true);
  assert.deepEqual(s.alerts, []);
  assert.equal(s.asks.length, 1);
  assert.match(s.asks[0], /보톡스 100U: 0\.3 → 0\.2 개, \+0\.1개 환원/);
  assert.equal(s.log.commits, 2);
  const adj = s.txs().filter(t => t.type === 'adjust');
  assert.equal(adj.length, 1);
  const a = adj[0];
  assert.deepEqual([a.reason, a.adjustsTxId, a.qty, a.baseQty, a.usageQty, a.usageUnit], ['actual_diff', useId, 0.1, 0.1, 10, 'u']);
  assert.deepEqual([a.unitCost, a.costWon, a.balanceAfter], [200000, -20000, 9]);
  assert.deepEqual([a.visitId, a.procId, a.cardId, a.orderId, a.itemId, a.itemName], ['v1', 'p_btx', 'c1', 'o_c1', 'botox', '보톡스 100U']);
  assert.deepEqual([a.staffId, a.staffName, a.role, a.createdBy], ['kim', '김간호', 'nurse', '김간호']);
  assert.ok(a.createdAt);
  const inv = s.docs['inventory/botox'];
  assert.equal(inv.openUnits[0].remainingQty, 80);
  assert.deepEqual(inv.locations, { '냉장고': 9 });
  assert.equal(inv.currentStock, 9);
  const vc = s.visitCard('c1');
  assert.equal(vc.recipeSnapshot[0].actualQty, 20);
  assert.equal(vc.recipeSnapshot[0].actualUnit, 'U');
  assert.equal(vc.recipeSnapshot[0].actualBase, 0.2);
  assert.equal(vc.actualRecorded, true);
  assert.deepEqual(vc.adjustTxIds, [a.id]);
  assert.ok(vc.adjustedAt); assert.equal(vc.adjustedBy, '김간호');
  assert.equal(vc.deductionTxIds.length, 2, 'deductionTxIds 는 그대로');
  assert.equal(s.docs['visits/v1'].updatedBy, '김간호');
  // 메모리·캐시
  const mc = s.ctx._chartingDraft.staffSection.prepCards[0];
  assert.deepEqual([...mc.adjustTxIds], [a.id]); assert.equal(mc.recipeSnapshot[0].actualBase, 0.2);
  assert.equal(s.ctx.invItems.find(i => i.id === 'botox').openUnits[0].remainingQty, 80);
});

test('chartingPrepAdjust 재수정: 기차감량 = procedure_use + 기존 adjust (0.2) 기준 → 50U 면 −0.3 추가 차감', async () => {
  const s = await prepared();
  await s.ctx.chartingPrepAdjust('c1', [{ idx: 0, qty: 20 }]);
  s.asks.length = 0;
  await s.ctx.chartingPrepAdjust('c1', [{ idx: 0, qty: 50 }]);
  assert.match(s.asks[0], /0\.2 → 0\.5 개, \+0\.3개 추가 차감/);
  const adj = s.txs().filter(t => t.type === 'adjust');
  assert.equal(adj.length, 2);
  const last = adj.find(t => t.qty < 0);
  assert.equal(last.qty, -0.3); assert.equal(last.usageQty, -30); assert.equal(last.costWon, 60000);
  assert.equal(s.docs['inventory/botox'].openUnits[0].remainingQty, 50);
  assert.equal(s.visitCard('c1').adjustTxIds.length, 2);
  assert.equal(s.visitCard('c1').recipeSnapshot[0].actualBase, 0.5);
  // 원장 합 = 실사용 0.5
  const net = s.txs().filter(t => ['procedure_use', 'adjust'].includes(t.type)).reduce((x, t) => x - t.qty, 0);
  assert.equal(ErpCore.round4(net), 0.5);
});

test('chartingPrepAdjust noop: 30U 그대로 → 재고·tx 쓰기 없이 actualRecorded 만', async () => {
  const s = await prepared();
  const before = structuredClone(s.docs['inventory/botox']);
  const nTx = s.txs().length;
  assert.equal(await s.ctx.chartingPrepAdjust('c1', [{ idx: 0, qty: 30 }]), true);
  assert.match(s.asks[0], /재고 변동은 없습니다/);
  assert.deepEqual(s.docs['inventory/botox'], before);
  assert.equal(s.txs().length, nTx);
  assert.equal(s.visitCard('c1').actualRecorded, true);
  assert.deepEqual(s.visitCard('c1').adjustTxIds, []);
});

test('chartingPrepAdjust 당일 잠금: 준비완료가 이전 날짜면 거절 · 쓰기 없음', async () => {
  const s = await prepared();
  const old = new Date(Date.now() - 2 * 86400000).toISOString();
  s.ctx._chartingDraft.staffSection.prepCards[0].preparedAt = old;
  const before = structuredClone(s.docs);
  assert.equal(await s.ctx.chartingPrepAdjust('c1', [{ idx: 0, qty: 20 }]), false);
  assert.match(s.alerts[0], /당일 마감 잠금/);
  assert.equal(s.log.commits, 1);
  assert.deepEqual(s.docs, before);
});

test('chartingPrepAdjust 당일 잠금: 서버 카드가 이전 날짜면 트랜잭션 안에서 중단', async () => {
  const s = await prepared();
  s.docs['visits/v1'].staffSection.prepCards[0].preparedAt = new Date(Date.now() - 2 * 86400000).toISOString();
  // 미리보기는 서버 카드(fcard)를 쓰지만 잠금 판정은 화면 카드 → 트랜잭션에서 다시 막힌다
  assert.equal(await s.ctx.chartingPrepAdjust('c1', [{ idx: 0, qty: 20 }]), false);
  assert.match(s.alerts[0], /당일 마감 잠금/);
  assert.equal(s.txs().filter(t => t.type === 'adjust').length, 0);
});

test('chartingPrepAdjust 단위 불일치 · 재고 부족 · 차감 없던 카드: 안내 후 쓰기 없음 (1:1 차감 안 함)', async () => {
  const s = await prepared();
  s.ctx._chartingDraft.staffSection.prepCards[0].recipeSnapshot[0].unit = 'cc';
  s.docs['visits/v1'].staffSection.prepCards[0].recipeSnapshot[0].unit = 'cc';
  const before = structuredClone(s.docs);
  assert.equal(await s.ctx.chartingPrepAdjust('c1', [{ idx: 0, qty: 20 }]), false);
  assert.match(s.alerts[0], /단위 불일치/);
  assert.deepEqual(s.docs, before);

  const s2 = await prepared();
  assert.equal(await s2.ctx.chartingPrepAdjust('c1', [{ idx: 0, qty: 5000 }]), false);
  assert.match(s2.alerts[0], /재고 부족/);
  assert.equal(s2.log.commits, 1);

  const s3 = setup({ cards: [{ ...card('c1', [row('botox', 30, 'U')]), status: 'prepared', deductionSkipped: true, preparedAt: new Date().toISOString() }] });
  assert.equal(await s3.ctx.chartingPrepAdjust('c1', [{ idx: 0, qty: 20 }]), false);
  assert.match(s3.alerts[0], /재고 차감이 없던 카드/);
  assert.equal(s3.log.commits, 0);
});

test('되돌리기: 실사용 환원·추가 차감이 있어도 원래 재고로 정확히 복구 (adjust 공제·환원)', async () => {
  for (const qty of [20, 50, 0]) {
    const s = await prepared();
    await s.ctx.chartingPrepAdjust('c1', [{ idx: 0, qty }]);
    await s.ctx.chartingPrepRevert('c1');
    assert.deepEqual(s.alerts, []);
    const inv = s.docs['inventory/botox'];
    const openLeft = (inv.openUnits || []).filter(o => o.status === 'active').reduce((x, o) => x + o.remainingQty, 0);
    assert.equal(ErpCore.round4(sumLoc(inv.locations) + openLeft / 100), 10, 'qty=' + qty);
    const net = s.txs().filter(t => ['procedure_use', 'adjust', 'refund'].includes(t.type)).reduce((x, t) => x + t.qty, 0);
    assert.equal(ErpCore.round4(net), 0, 'qty=' + qty + ' 원장 합 0');
    assert.deepEqual(s.visitCard('c1').adjustTxIds, []);
    assert.equal(s.visitCard('c1').status, 'waiting');
  }
});

test('방문 삭제 _refundVisitDeductions 도 adjust 를 반영', async () => {
  const s = await prepared();
  await s.ctx.chartingPrepAdjust('c1', [{ idx: 0, qty: 50 }]);
  await s.ctx._refundVisitDeductions('v1', s.visitCard('c1') ? [s.visitCard('c1')] : []);
  const refunds = s.txs().filter(t => t.type === 'refund');
  assert.equal(refunds.length, 2);
  assert.equal(ErpCore.round4(refunds.reduce((x, t) => x + t.qty, 0)), 0.5);
  assert.equal(s.docs['inventory/botox'].openUnits[0].remainingQty, 100);
});

test('UI 소스: 준비카드 실사용 버튼 · 잠금 표시 · 모달 · erp-core 캐시 버전', () => {
  const html = extractFunction(SRC, '_cePrepCardHtml');
  assert.match(html, /isPrepAdjustLocked/);
  assert.match(html, /openPrepAdjustModal\(/);
  assert.match(html, /🔒 당일 마감/);
  assert.match(extractFunction(SRC, 'openPrepAdjustModal'), /chartingPrepAdjust\(cardId/);
  assert.match(SRC, /erp-core\.js\?v=20261220[c-z]/);
});
