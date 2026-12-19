// ERP 2-3 — 통합앱(staff.html) chartingPrepCompleteV2 · chartingPrepRevert · _refundVisitDeductions.
// 실제 인라인 소스를 잘라 vm 에서 실행하고, 가짜 Firestore 트랜잭션(쓰기 버퍼 → 성공 시에만 반영)으로 검증한다.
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
    'chartingPrepRevert', '_refundVisitDeductions', '_makeRecipeSnapshot', 'chartingPrepUpdateQty', '_findPrepCard']) {
    vm.runInContext(extractFunction(SRC, n), ctx);
  }
  const txs = () => Object.entries(docs).filter(([k]) => k.startsWith('inventoryTransactions/')).map(([k, v]) => ({ id: k.split('/')[1], ...v }));
  const visitCard = (id) => docs['visits/v1'].staffSection.prepCards.find(c => c.cardId === id);
  return { ctx, docs, log, asks, alerts, toasts, txs, visitCard };
}

test('래퍼: chartingPrepComplete 는 chartingPrepCompleteV2 를 부르는 한 줄', () => {
  const src = extractFunction(SRC, 'chartingPrepComplete');
  assert.match(src, /return chartingPrepCompleteV2\(cardId\)/);
  assert.ok(src.split('\n').length === 1);
  assert.match(SRC, /async function chartingPrepCompleteV1\(cardId\)/, '롤백용 v1 이 남아 있다');
  assert.match(SRC, /erp-core\.js\?v=20261220[a-z]/);
});

test('소분: 보톡스 100U 재고에서 30U → 0.3개 차감 + openUnits 70U 생성 · tx 2건(procedure_use + open)', async () => {
  const s = setup({ cards: [card('c1', [row('botox', 30, 'U')])] });
  await s.ctx.chartingPrepComplete('c1');
  assert.deepEqual(s.alerts, []);
  assert.equal(s.log.commits, 1);
  const inv = s.docs['inventory/botox'];
  assert.deepEqual(inv.locations, { '냉장고': 9 });
  assert.equal(inv.currentStock, 9);
  assert.equal(inv.openUnits.length, 1);
  assert.equal(inv.openUnits[0].status, 'active');
  assert.equal(inv.openUnits[0].remainingQty, 70);
  assert.equal(inv.openUnits[0].loc, '냉장고');
  const txs = s.txs();
  const use = txs.find(t => t.type === 'procedure_use');
  assert.equal(use.qty, -0.3);
  assert.equal(use.baseQty, -0.3);
  assert.equal(use.usageQty, 30);
  assert.equal(use.usageUnit, 'u');
  assert.equal(use.unitCost, 200000);
  assert.equal(use.costWon, 60000);
  assert.equal(use.balanceAfter, 9);
  assert.deepEqual(use.locBreakdown, { '냉장고': 1 });
  assert.deepEqual(use.openBreakdown, {});
  assert.equal(use.reason, 'planned');
  assert.deepEqual([use.visitId, use.procId, use.cardId, use.orderId], ['v1', 'p_btx', 'c1', 'o_c1']);
  assert.deepEqual([use.staffId, use.staffName, use.role, use.createdBy], ['kim', '김간호', 'nurse', '김간호']);
  const open = txs.filter(t => t.type === 'open');
  assert.equal(open.length, 1);
  assert.equal(open[0].qty, 0);
  assert.equal(open[0].action, 'open');
  assert.equal(open[0].openId, inv.openUnits[0].openId);
  assert.equal(open[0].useTxId, use.id);
  const vc = s.visitCard('c1');
  assert.equal(vc.status, 'prepared');
  assert.deepEqual(vc.deductionTxIds.sort(), txs.map(t => t.id).sort());
  assert.deepEqual(vc.plannedBaseSnapshot, { botox: 0.3 });
  assert.equal(vc.actualRecorded, false);
  assert.equal(vc.deductionSkipped, false);
  // 메모리·캐시
  const cached = s.ctx.invItems.find(i => i.id === 'botox');
  assert.equal(cached.currentStock, 9);
  assert.equal(cached.openUnits[0].remainingQty, 70);
  assert.equal(s.ctx._chartingDraft.staffSection.prepCards[0].deductionTxIds.length, 2);
});

test('재호출: 같은 품목을 다시 쓰면 개봉 잔량 선소진 (실사용 50U → sealed 그대로, 70→20U)', async () => {
  const s = setup({ cards: [card('c1', [row('botox', 30, 'U')]), card('c2', [row('botox', 30, 'U')])] });
  await s.ctx.chartingPrepComplete('c1');
  s.ctx.chartingPrepUpdateQty('c2', 0, '50');
  await s.ctx.chartingPrepComplete('c2');
  const inv = s.docs['inventory/botox'];
  assert.deepEqual(inv.locations, { '냉장고': 9 }, 'sealed 는 첫 개봉 때만 줄었다');
  assert.equal(inv.openUnits.length, 1);
  assert.equal(inv.openUnits[0].remainingQty, 20);
  const uses = s.txs().filter(t => t.type === 'procedure_use' && t.cardId === 'c2');
  assert.equal(uses.length, 1);
  assert.equal(uses[0].qty, -0.5);
  assert.deepEqual(uses[0].locBreakdown, {});
  assert.deepEqual(uses[0].openBreakdown, { [inv.openUnits[0].openId]: 50 });
  assert.equal(uses[0].reason, 'actual_at_prep');
  assert.equal(s.visitCard('c2').actualRecorded, true);
  assert.deepEqual(s.visitCard('c2').plannedBaseSnapshot, { botox: 0.3 });
});

test('plannedBase(시술 마스터 baseQty) 우선 · 같은 itemId 행 합산', async () => {
  const s = setup({ cards: [card('c1', [row('botox', 30, 'U', { plannedBase: 0.3 }), row('botox', 20, 'U')])] });
  await s.ctx.chartingPrepComplete('c1');
  const use = s.txs().find(t => t.type === 'procedure_use');
  assert.equal(use.qty, -0.5);
  assert.equal(s.docs['inventory/botox'].openUnits[0].remainingQty, 50);
});

test('재고 부족 SHORT: 거절하면 inventory·tx·visit 어떤 쓰기도 없음', async () => {
  const low = { ...BOTOX, locations: { '냉장고': 0 }, currentStock: 0 };
  const s = setup({ inventory: { botox: low }, cards: [card('c1', [row('botox', 30, 'U')])], confirmAnswer: false });
  const before = structuredClone(s.docs);
  await s.ctx.chartingPrepComplete('c1');
  assert.equal(s.log.commits, 0);
  assert.equal(s.log.aborts, 1);
  assert.equal(s.log.direct.length, 0);
  assert.deepEqual(s.docs, before);
  assert.equal(s.asks.length, 1);
  assert.match(s.asks[0], /재고 부족: 보톡스 100U \(보유 0개 \/ 필요 0\.3개\)/);
  assert.match(s.asks[0], /재고 차감 없이 준비 완료로 표시할까요\?/);
  assert.equal(s.ctx._chartingDraft.staffSection.prepCards[0].status, 'waiting');
});

test('재고 부족 SHORT: 두 품목 중 하나만 부족해도 부분 쓰기 없음 · 승인하면 deductionSkipped 만 기록', async () => {
  const gauze = { name: '거즈', unit: '개', locations: { A: 1 } };
  const s = setup({ inventory: { botox: BOTOX, gauze }, cards: [card('c1', [row('botox', 30, 'U'), row('gauze', 5, '개')])] });
  await s.ctx.chartingPrepComplete('c1');
  assert.equal(s.log.commits, 0);
  assert.deepEqual(s.docs['inventory/botox'].locations, { '냉장고': 10 });
  assert.equal(s.docs['inventory/botox'].openUnits, undefined);
  assert.equal(s.txs().length, 0);
  // 승인 → 별도 update 로 상태만
  assert.equal(s.log.direct.length, 1);
  const vc = s.visitCard('c1');
  assert.equal(vc.status, 'prepared');
  assert.equal(vc.deductionSkipped, true);
  assert.deepEqual(vc.deductionTxIds, []);
  assert.match(s.toasts.at(-1), /재고 미차감/);
});

test('단위 불일치: 1:1 차감하지 않고 안내 후 중단 (거절 시 쓰기 없음)', async () => {
  const s = setup({ cards: [card('c1', [row('botox', 1, 'cc')])], confirmAnswer: false });
  await s.ctx.chartingPrepComplete('c1');
  assert.equal(s.log.commits, 0);
  assert.equal(s.log.direct.length, 0);
  assert.match(s.asks[0], /단위 불일치: 보톡스 100U 레시피 1cc \/ 품목 단위 개\(함량 100u/);
  assert.match(s.asks[0], /재고 차감 없이 준비 완료로 표시할까요\?/);
});

test('함량 미등록 품목 + 사용단위 레시피 → 함량 등록 필요 안내', () => {
  const msg = ErpCore.unitErrorMessage(ErpCore.aggregatePrepNeeds([row('x', 30, 'U')], { x: { name: '보톡스', unit: '개' } }).unitErrors[0]);
  assert.equal(msg, '단위 불일치: 보톡스 레시피 30U / 품목 단위 개(함량 U 등록 필요)');
});

test('NOITEM: 재고 문서가 없으면 안내 · 거절 시 쓰기 없음', async () => {
  const s = setup({ inventory: {}, cards: [card('c1', [row('ghost', 1, '개')])], confirmAnswer: false });
  await s.ctx.chartingPrepComplete('c1');
  assert.equal(s.log.commits, 0);
  assert.match(s.asks[0], /재고 항목을 찾을 수 없습니다: ghost/);
});

test('ALREADY: 방문 문서 카드에 deductionTxIds 가 있으면 다시 차감하지 않음', async () => {
  const s = setup({ cards: [card('c1', [row('botox', 30, 'U')])] });
  s.docs['visits/v1'].staffSection.prepCards[0].deductionTxIds = ['old'];
  await s.ctx.chartingPrepComplete('c1');
  assert.equal(s.log.commits, 0);
  assert.deepEqual(s.docs['inventory/botox'].locations, { '냉장고': 10 });
  assert.equal(s.ctx._chartingDraft.staffSection.prepCards[0].status, 'prepared');
});

test('single_use_dispose: 1cc 중 0.3cc 사용 → procedure_use −0.3 + dispose −0.7 + open/close tx', async () => {
  const filler = { name: '필러 1cc', unit: '개', contentQty: 1, contentUnit: 'cc', openPolicy: 'single_use_dispose',
    purchasePrice: 300000, purchaseQty: 2, locations: { '시술실': 2 } };
  const s = setup({ inventory: { filler }, cards: [card('c1', [row('filler', 0.3, 'cc')])] });
  await s.ctx.chartingPrepComplete('c1');
  const inv = s.docs['inventory/filler'];
  assert.deepEqual(inv.locations, { '시술실': 1 });
  assert.equal(inv.openUnits[0].status, 'disposed');
  const txs = s.txs();
  assert.equal(txs.find(t => t.type === 'procedure_use').qty, -0.3);
  const d = txs.filter(t => t.type === 'dispose');
  assert.equal(d.length, 1);
  assert.equal(d[0].reason, 'residual_single_use');
  assert.equal(d[0].qtyBase, 0.7);
  assert.equal(d[0].qty, -0.7);
  assert.equal(d[0].unitCost, 150000);
  assert.equal(txs.filter(t => t.type === 'open').length, 2);
  assert.equal(Math.round(txs.reduce((a, t) => a + t.qty, 0) * 1e4) / 1e4, -1, '원장 합계 = sealed 변화');
});

test('예전 품목(함량·정책 없음): 개 단위 그대로 차감, openUnits 필드를 만들지 않음', async () => {
  const gauze = { name: '거즈', unit: '개', locations: { A: 3, B: 5 } };
  const s = setup({ inventory: { gauze }, cards: [card('c1', [row('gauze', 6, '개')])] });
  await s.ctx.chartingPrepComplete('c1');
  const inv = s.docs['inventory/gauze'];
  assert.deepEqual(inv.locations, { A: 2, B: 0 });
  assert.equal(inv.currentStock, 2);
  assert.ok(!('openUnits' in inv));
  assert.equal(s.txs().length, 1);
});

test('refund: 되돌리기 → openUnits 복원 + locations 복원 · open tx 는 예외 없이 건너뜀', async () => {
  const s = setup({ cards: [card('c1', [row('botox', 130, 'U')])] });
  await s.ctx.chartingPrepComplete('c1');
  let inv = s.docs['inventory/botox'];
  assert.deepEqual(inv.locations, { '냉장고': 8 });
  assert.equal(inv.openUnits[0].remainingQty, 70);
  const openId = inv.openUnits[0].openId;
  const useId = s.txs().find(t => t.type === 'procedure_use').id;
  await s.ctx.chartingPrepRevert('c1');
  assert.deepEqual(s.alerts, []);
  inv = s.docs['inventory/botox'];
  assert.equal(inv.openUnits[0].remainingQty, 100, '개봉 잔량에 30U 복원');
  assert.deepEqual(inv.locations, { '냉장고': 9 }, '나머지 1개는 sealed 로');
  assert.equal(inv.currentStock, 9);
  const refunds = s.txs().filter(t => t.type === 'refund');
  assert.equal(refunds.length, 1);
  const r = refunds[0];
  assert.equal(r.qty, 1.3);
  assert.equal(r.balanceAfter, 9);
  assert.deepEqual(r.locBreakdown, { '냉장고': 1 });
  assert.deepEqual(r.openBreakdown, { [openId]: 30 });
  assert.equal(r.refundedFrom, useId);
  assert.deepEqual([r.visitId, r.procId, r.cardId, r.createdBy], ['v1', 'p_btx', 'c1', '김간호']);
  const vc = s.visitCard('c1');
  assert.equal(vc.status, 'waiting');
  assert.deepEqual(vc.deductionTxIds, []);
  const cached = s.ctx.invItems.find(i => i.id === 'botox');
  assert.equal(cached.openUnits[0].remainingQty, 100);
  assert.deepEqual(cached.locations, { '냉장고': 9 });
});

test('refund: 잔량 선소진(sealed 미차감) 카드 되돌리기 → 개봉 잔량만 복원', async () => {
  const s = setup({ cards: [card('c1', [row('botox', 30, 'U')]), card('c2', [row('botox', 50, 'U')])] });
  await s.ctx.chartingPrepComplete('c1');
  await s.ctx.chartingPrepComplete('c2');
  assert.equal(s.docs['inventory/botox'].openUnits[0].remainingQty, 20);
  await s.ctx.chartingPrepRevert('c2');
  const inv = s.docs['inventory/botox'];
  assert.equal(inv.openUnits[0].remainingQty, 70);
  assert.deepEqual(inv.locations, { '냉장고': 9 });
});

test('되돌리기 skip 경로(차감 없던 카드)는 상태만 되돌림', async () => {
  const c = { ...card('c1', [row('botox', 30, 'U')]), status: 'prepared', deductionSkipped: true };
  const s = setup({ cards: [c] });
  await s.ctx.chartingPrepRevert('c1');
  assert.equal(s.log.commits, 0);
  assert.equal(s.ctx._chartingDraft.staffSection.prepCards[0].status, 'waiting');
  assert.equal(s.docs['visits/v1'].staffSection.prepCards[0].status, 'waiting');
});

test('방문 삭제 _refundVisitDeductions: 카드 여러 장 · 같은 품목 누적 환원 + openUnits 복원', async () => {
  const s = setup({ cards: [card('c1', [row('botox', 130, 'U')]), card('c2', [row('botox', 50, 'U')])] });
  await s.ctx.chartingPrepComplete('c1');
  await s.ctx.chartingPrepComplete('c2'); // 70 → 20U
  assert.equal(s.docs['inventory/botox'].openUnits[0].remainingQty, 20);
  await s.ctx._refundVisitDeductions('v1', s.ctx._chartingDraft.staffSection.prepCards);
  const inv = s.docs['inventory/botox'];
  // c1 환원 1.3: 개봉 80U 여유 중 80U → 남은 0.5 는 sealed / c2 환원 0.5: 개봉 꽉 참 → sealed(locBreakdown 없음 → 기본 장소)
  assert.equal(inv.openUnits[0].remainingQty, 100);
  assert.equal(inv.currentStock, 9);
  const refunds = s.txs().filter(t => t.type === 'refund');
  assert.equal(refunds.length, 2);
  assert.ok(refunds.every(r => r.visitId === 'v1' && r.refundReason === 'visit_delete'));
  assert.deepEqual(refunds.map(r => r.cardId).sort(), ['c1', 'c2']);
  const total = Math.round(s.txs().reduce((a, t) => a + t.qty, 0) * 1e4) / 1e4;
  assert.equal(total, 0, '원장 합계 0 (차감 −1.8 + 환원 +1.8)');
});

test('_makeRecipeSnapshot: 시술 마스터 baseQty → plannedBase (없으면 null) · 수량 수정 시 actualBase 삭제', () => {
  const s = setup({ cards: [card('c1', [row('botox', 30, 'U', { actualBase: 0.3 })])] });
  s.ctx._procRecipeOf = () => [{ itemId: 'botox', itemName: '보톡스', qty: 30, unit: 'U', baseQty: 0.3 }, { itemId: 'g', qty: 2, unit: '개', baseQty: null }];
  const snap = s.ctx._makeRecipeSnapshot('p');
  assert.equal(snap[0].plannedBase, 0.3);
  assert.equal(snap[1].plannedBase, null);
  s.ctx.chartingPrepUpdateQty('c1', 0, '40');
  const r = s.ctx._chartingDraft.staffSection.prepCards[0].recipeSnapshot[0];
  assert.equal(r.actualQty, 40);
  assert.ok(!('actualBase' in r));
});
