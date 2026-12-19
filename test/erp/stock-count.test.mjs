// ERP 3-2 — 실사 v2 정산 계획 (erp-core.js buildStockCountPlan · stockCountRow · stockCountTheory · errorBar · stockCountTypeOf)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const C = require('../../erp-core.js');

const T0 = '2026-12-01T00:00:00.000Z';
const NOW = '2026-12-20T05:00:00.000Z';
const tx = (qty, at, itemId) => ({ itemId, qty, createdAt: at });

const FILLER = {
  id: 'filler', name: '필러 1cc', itemClass: 'high_value', baseUnit: '개', unitPrice: 18000,
  currentStock: 4, locations: { '5층-처치실': 3, '4층-창고': 1 },
  ledgerStart: { at: T0, qty: 6 }
};
const FILLER_TX = [tx(-1, '2026-12-05T01:00:00.000Z', 'filler'), tx(-1, '2026-12-10T01:00:00.000Z', 'filler')]; // 이론 4

const PORTION = {
  id: 'skinb', name: '스킨부스터', itemClass: 'portion', baseUnit: 'cc', unitPrice: 2000,
  currentStock: 100, locations: { '5층-처치실': 100 }, ledgerStart: { at: T0, qty: 100 }
};

const deepFreeze = (o) => { Object.values(o).forEach(v => { if (v && typeof v === 'object') deepFreeze(v); }); return Object.freeze(o); };

test('UMD export: module.exports 와 window.ErpCore 양쪽에 노출', () => {
  for (const k of ['buildStockCountPlan', 'stockCountRow', 'stockCountTheory', 'errorBar', 'stockCountTypeOf']) {
    assert.equal(typeof C[k], 'function', k);
  }
  assert.deepEqual(C.STOCK_COUNT_TYPES, ['monthly_all', 'weekly_high', 'spot']);
  const src = fs.readFileSync(new URL('../../erp-core.js', import.meta.url), 'utf8');
  const win = {};
  vm.runInNewContext(src, { window: win, globalThis: win });
  assert.equal(typeof win.ErpCore.buildStockCountPlan, 'function');
  assert.equal(typeof win.ErpCore.errorBar, 'function');
});

test('오차 계산: 이론 4 · 실재고(입력 처치실 1 + 창고 그대로 1) 2 → 오차 −2, 허용 1, flagged', () => {
  const row = C.stockCountRow({ item: FILLER, locInputs: { '5층-처치실': 1 }, txList: FILLER_TX }, { now: NOW });
  assert.equal(row.theoreticalBase, 4);
  assert.equal(row.actualBase, 2);
  assert.equal(row.errorBase, -2);
  assert.equal(row.allowedBase, 1);
  assert.equal(row.errorPct, -0.5);
  assert.equal(row.unitCost, 18000);
  assert.equal(row.lossWon, 36000);
  assert.equal(row.flagged, true);
  assert.equal(row.direction, 'shortage');
  assert.equal(row.source, 'ledger');
  assert.deepEqual(row.locationsAfter, { '5층-처치실': 1, '4층-창고': 1 });
  assert.deepEqual(row.locBreakdown, { '5층-처치실': -2 });
  assert.equal(row.sealedAfter, 2);
  assert.equal(row.bar.side, 'loss');
  assert.equal(row.bar.within, false);
  assert.equal(row.bar.fillPct, 100);
});

test('허용오차 안: portion 이론 100 · 실 95 (±7) → flagged false, 그래도 tx 는 생성', () => {
  const plan = C.buildStockCountPlan([{ item: PORTION, locInputs: { '5층-처치실': 95 }, txList: [] }], { now: NOW, countId: 'sc1' });
  const r = plan.rows[0];
  assert.equal(r.errorBase, -5);
  assert.equal(r.allowedBase, 7);
  assert.equal(r.flagged, false);
  assert.equal(r.bar.within, true);
  assert.equal(plan.txs.length, 1);
  assert.equal(plan.txs[0].type, 'audit_loss');
  assert.equal(plan.txs[0].flagged, false);
});

test('허용오차 초과 시 flagged — 과잉은 금액 ≥ minLossWon 일 때만', () => {
  const big = C.stockCountRow({ item: PORTION, locInputs: { '5층-처치실': 120 }, txList: [] }, { now: NOW });
  assert.equal(big.errorBase, 20);
  assert.equal(big.flagged, true); // 40,000원 ≥ 30,000
  assert.equal(big.lossWon, -40000);
  const cheap = C.stockCountRow({ item: { ...PORTION, unitPrice: 100 }, locInputs: { '5층-처치실': 120 }, txList: [] }, { now: NOW });
  assert.equal(cheap.flagged, false); // 2,000원 < 30,000
  const custom = C.stockCountRow({ item: { ...PORTION, unitPrice: 100 }, locInputs: { '5층-처치실': 120 }, txList: [] },
    { now: NOW, settings: { minLossWon: 1000 } });
  assert.equal(custom.flagged, true);
});

test('audit_loss / audit_gain tx payload 와 stockCounts 문서', () => {
  const plan = C.buildStockCountPlan([
    { item: FILLER, locInputs: { '5층-처치실': 1 }, txList: FILLER_TX },
    { item: PORTION, locInputs: { '5층-처치실': 120 }, txList: [] }
  ], { now: NOW, countId: 'sc_20261220_x', type: 'spot', staffId: 'u1', staffName: '김간호', role: 'nurse', notes: '월말' });
  assert.equal(plan.txs.length, 2);
  const [loss, gain] = plan.txs;
  assert.equal(loss.type, 'audit_loss');
  assert.equal(loss.itemId, 'filler');
  assert.equal(loss.qty, -2);
  assert.equal(loss.baseQty, -2);
  assert.equal(loss.costWon, 36000);
  assert.equal(loss.balanceAfter, 2);
  assert.deepEqual(loss.locBreakdown, { '5층-처치실': -2 });
  assert.equal(loss.countId, 'sc_20261220_x');
  assert.equal(loss.reason, 'stock_count');
  assert.equal(loss.staffName, '김간호');
  assert.equal(loss.createdAt, NOW);
  assert.equal(gain.type, 'audit_gain');
  assert.equal(gain.qty, 20);
  assert.equal(gain.costWon, -40000);

  const d = plan.countDoc;
  assert.equal(d.type, 'spot');
  assert.equal(d.date, '2026-12-20');
  assert.equal(d.byStaffId, 'u1');
  assert.equal(d.byName, '김간호');
  assert.equal(d.windowFrom, T0);
  assert.equal(d.notes, '월말');
  assert.equal(d.items.length, 2);
  assert.deepEqual(Object.keys(d.items[0]).slice(0, 11),
    ['itemId', 'itemName', 'baseUnit', 'theoreticalBase', 'actualBase', 'errorBase', 'allowedBase', 'errorPct', 'unitCost', 'lossWon', 'flagged']);
  assert.equal(plan.summary.lossCount, 1);
  assert.equal(plan.summary.gainCount, 1);
  assert.equal(plan.summary.flaggedCount, 2);
  assert.equal(plan.summary.lossWon, 36000);
  assert.equal(plan.summary.gainWon, 40000);

  const u = plan.inventoryUpdates[0];
  assert.equal(u.currentStock, 2);
  assert.deepEqual(u.locations, { '5층-처치실': 1, '4층-창고': 1 });
  assert.equal(u.lastStockCountId, 'sc_20261220_x');
  assert.equal(u.ledgerStart, undefined); // 기초점 있는 품목은 그대로
});

test('오차 0 품목은 tx 를 만들지 않는다 (재고 반영·stockCounts 행은 남김)', () => {
  const plan = C.buildStockCountPlan([
    { item: FILLER, locInputs: { '5층-처치실': 3 }, txList: FILLER_TX }
  ], { now: NOW, countId: 'sc0' });
  assert.equal(plan.rows[0].errorBase, 0);
  assert.equal(plan.rows[0].lossWon, 0);
  assert.equal(plan.rows[0].direction, 'none');
  assert.equal(plan.rows[0].bar.side, 'zero');
  assert.equal(plan.txs.length, 0);
  assert.equal(plan.countDoc.items.length, 1);
  assert.equal(plan.inventoryUpdates.length, 1);
  assert.equal(plan.summary.txCount, 0);
});

test('입력은 바뀌지 않는다 (deepFreeze)', () => {
  const item = deepFreeze(JSON.parse(JSON.stringify(FILLER)));
  const txs = deepFreeze(JSON.parse(JSON.stringify(FILLER_TX)));
  const inputs = deepFreeze({ '5층-처치실': 1 });
  const plan = C.buildStockCountPlan([{ item, locInputs: inputs, txList: txs }], { now: NOW, countId: 'x' });
  assert.equal(plan.txs.length, 1);
  assert.deepEqual(item.locations, { '5층-처치실': 3, '4층-창고': 1 });
  plan.inventoryUpdates[0].locations['5층-처치실'] = 99;
  assert.equal(item.locations['5층-처치실'], 3);
});

test('기초점(ledgerStart) 없는 품목: 시스템 재고 기준 · firstPeriod · 이번 실사를 기초점으로', () => {
  const item = { id: 'gauze', name: '거즈', itemClass: 'consumable', unit: '개', unitPrice: 50,
    currentStock: 200, locations: { '5층-처치실': 200 } };
  const th = C.stockCountTheory(item, [], NOW);
  assert.equal(th.source, 'system');
  assert.equal(th.theoreticalBase, 200);
  assert.equal(th.firstPeriod, true);
  const plan = C.buildStockCountPlan([{ item, locInputs: { '5층-처치실': 180 } }], { now: NOW, countId: 'c', staffName: '박' });
  assert.equal(plan.rows[0].errorBase, -20);
  assert.equal(plan.rows[0].flagged, false); // consumable ±15% = 30
  const ls = plan.inventoryUpdates[0].ledgerStart;
  assert.equal(ls.at, NOW);
  assert.equal(ls.qty, 180);
  assert.equal(ls.source, 'stock_count');
  // 기초점 at == audit tx createdAt → 다음 이론재고에 이번 tx 가 다시 더해지지 않는다
  const next = { ...item, currentStock: 180, locations: { '5층-처치실': 180 }, ledgerStart: ls, lastStockCountAt: NOW };
  assert.equal(C.theoretical(next, plan.txs, '2026-12-21T00:00:00.000Z'), 180);
});

test('firstPeriod: 기초점 이후 실사가 있었으면 false, windowFrom = 직전 실사', () => {
  const a = C.stockCountTheory(FILLER, FILLER_TX, NOW);
  assert.equal(a.firstPeriod, true);
  assert.equal(a.windowFrom, T0);
  const last = '2026-12-08T00:00:00.000Z';
  const b = C.stockCountTheory({ ...FILLER, lastStockCountAt: last }, FILLER_TX, NOW);
  assert.equal(b.firstPeriod, false);
  assert.equal(b.windowFrom, last);
  assert.equal(b.theoreticalBase, 4);
});

test('정산 후 이론재고 = 실재고 (audit tx 가 원장에 더해짐)', () => {
  const plan = C.buildStockCountPlan([{ item: FILLER, locInputs: { '5층-처치실': 1 }, txList: FILLER_TX }], { now: NOW, countId: 'c' });
  const after = C.theoretical(FILLER, [...FILLER_TX, ...plan.txs], '2026-12-21T00:00:00.000Z');
  assert.equal(after, 2);
});

test('개봉 잔량은 실재고·시스템 재고에 base 로 포함된다', () => {
  const item = { id: 'botox', name: '보톡스 100U', itemClass: 'high_value', baseUnit: '개', contentQty: 100, contentUnit: 'U',
    unitPrice: 100000, currentStock: 2, locations: { '5층-처치실': 2 },
    ledgerStart: { at: T0, qty: 3 },
    openUnits: [
      { openId: 'o1', loc: '5층-처치실', status: 'active', remainingQty: 70, openedAt: '2026-12-19T00:00:00.000Z', expiresAt: '2026-12-25T00:00:00.000Z' },
      { openId: 'o2', status: 'disposed', remainingQty: 0 }
    ] };
  const txs = [tx(-0.3, '2026-12-19T00:00:00.000Z', 'botox')]; // 이론 2.7
  const row = C.stockCountRow({ item, locInputs: { '5층-처치실': 2 }, txList: txs }, { now: NOW });
  assert.equal(row.openBase, 0.7);
  assert.equal(row.actualBase, 2.7);
  assert.equal(row.theoreticalBase, 2.7);
  assert.equal(row.errorBase, 0);
  assert.equal(row.sealedAfter, 2);
});

test('locInputs 없이 actualBase 만 주면 장소는 바꾸지 않는다', () => {
  const row = C.stockCountRow({ item: FILLER, actualBase: 5, txList: FILLER_TX }, { now: NOW });
  assert.equal(row.locationsAfter, null);
  assert.equal(row.errorBase, 1);
  const plan = C.buildStockCountPlan([{ item: FILLER, actualBase: 5, txList: FILLER_TX }], { now: NOW });
  assert.equal(plan.inventoryUpdates[0].locations, undefined);
  assert.equal(plan.inventoryUpdates[0].currentStock, 5);
  assert.equal(plan.txs[0].type, 'audit_gain');
});

test('errorBar: 허용 대비 비율·막대 폭', () => {
  assert.deepEqual(C.errorBar(0, 5), { side: 'zero', ratio: 0, fillPct: 0, within: true });
  assert.deepEqual(C.errorBar(-5, 10), { side: 'loss', ratio: 0.5, fillPct: 25, within: true });
  assert.deepEqual(C.errorBar(10, 10), { side: 'gain', ratio: 1, fillPct: 50, within: true });
  assert.deepEqual(C.errorBar(-30, 10), { side: 'loss', ratio: 3, fillPct: 100, within: false });
  const z = C.errorBar(2, 0);
  assert.equal(z.ratio, Infinity);
  assert.equal(z.within, false);
});

test('stockCountTypeOf / 알 수 없는 type 은 spot', () => {
  const hv = { itemClass: 'high_value' }, g = { itemClass: 'general' };
  assert.equal(C.stockCountTypeOf([hv, g, g, g], 5), 'monthly_all');
  assert.equal(C.stockCountTypeOf([hv, hv], 50), 'weekly_high');
  assert.equal(C.stockCountTypeOf([hv, g], 50), 'spot');
  assert.equal(C.stockCountTypeOf([], 50), 'spot');
  const plan = C.buildStockCountPlan([{ item: FILLER, locInputs: { '5층-처치실': 3 }, txList: FILLER_TX }], { now: NOW, type: 'weird' });
  assert.equal(plan.countDoc.type, 'spot');
});

test('기존 함수 동작 불변: allowedError · evalSingleGap · theoretical', () => {
  assert.equal(C.allowedError({ itemClass: 'high_value' }, 4, 18000), 1);
  assert.equal(C.allowedError({ itemClass: 'portion' }, 100, 2000), 7);
  assert.equal(C.theoretical(FILLER, FILLER_TX, NOW), 4);
  assert.equal(C.theoretical({ id: 'x' }, [], NOW), null);
  const g = C.evalSingleGap({ item: FILLER, theoreticalBase: 4, actualBase: 2, unitCost: 18000 });
  assert.equal(g.triggered, true);
  assert.equal(g.estLossWon, 36000);
});

// ───────── 통합앱(staff.html) 실사 v2 — 실제 인라인 소스를 잘라 vm + 가짜 Firestore 로 실행 ─────────
const J = (o) => JSON.parse(JSON.stringify(o));
const SRC = fs.readFileSync(new URL('../../staff.html', import.meta.url), 'utf8');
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
function makeDb(initial, { denyCols = [] } = {}) {
  const docs = structuredClone(initial);
  const log = { commits: 0, aborts: 0, writes: [], direct: [] };
  let seq = 0;
  const mk = (col, id) => {
    const r = { col, id: id || ('auto' + (++seq)) };
    r.key = col + '/' + r.id;
    r.get = async () => snap(r);
    r.set = async (d) => { if (denyCols.includes(col)) throw Object.assign(new Error('denied'), { code: 'permission-denied' }); log.direct.push({ op: 'set', col, id: r.id, data: d }); docs[r.key] = structuredClone(d); };
    r.update = async (d) => { log.direct.push({ op: 'update', col, id: r.id, data: d }); docs[r.key] = { ...(docs[r.key] || {}), ...structuredClone(d) }; };
    return r;
  };
  const snap = (r) => ({ id: r.id, exists: r.key in docs, data: () => structuredClone(docs[r.key]) });
  const db = {
    collection: (col) => ({
      doc: (id) => mk(col, id),
      where: (f, op, v) => ({
        async get() {
          const out = Object.entries(docs).filter(([k, d]) => k.startsWith(col + '/') && (op === '>' ? d[f] > v : d[f] === v))
            .map(([k, d]) => ({ id: k.slice(col.length + 1), data: () => structuredClone(d) }));
          return { docs: out };
        },
      }),
    }),
    async runTransaction(fn) {
      const ops = [];
      const t = {
        async get(r) { if (ops.length) throw new Error('read after write'); return snap(r); },
        update(r, d) { ops.push(['update', r, d]); },
        set(r, d) { ops.push(['set', r, d]); },
        delete(r) { ops.push(['delete', r]); },
      };
      let res;
      try { res = await fn(t); } catch (e) { log.aborts++; throw e; }
      for (const [op, r] of ops) if (denyCols.includes(r.col)) { log.aborts++; throw Object.assign(new Error('denied'), { code: 'permission-denied' }); }
      for (const [op, r, d] of ops) {
        if (d) for (const v of Object.values(d)) if (v === undefined) throw new Error('undefined field in ' + r.key);
        if (op === 'set') docs[r.key] = structuredClone(d);
        else if (op === 'update') docs[r.key] = { ...(docs[r.key] || {}), ...structuredClone(d) };
        else delete docs[r.key];
        log.writes.push({ op, col: r.col, id: r.id, data: d });
      }
      log.commits++;
      return res;
    },
  };
  return { db, docs, log };
}
function loadUi({ docs, confirm = true, denyCols, beforeTx } = {}) {
  const fake = makeDb(docs, { denyCols });
  const store = {};
  const alerts = [], confirms = [];
  const ctx = {
    console: { log() {}, info() {}, warn() {}, error() {} },
    ErpCore: C, window: {}, db: fake.db,
    currentUser: { id: 'u1', name: '김간호', role: 'nurse' },
    auth: { currentUser: { email: 'Kim@Lumi.local' } },
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    document: { getElementById: () => null },
    setTimeout: (f) => { ctx._pending = f; return 1; }, clearTimeout: () => {},
    alert: (m) => alerts.push(m),
    _uiConfirm: async (m) => { confirms.push(m); if (beforeTx) await beforeTx(fake); return confirm; },
    updateInvProgress() {}, renderInvAuditList() {}, renderLowStockAlert() {}, _scUpdateCell() {},
    async loadInventoryForStaff() { ctx.invItems = Object.entries(fake.docs).filter(([k]) => k.startsWith('inventory/')).map(([k, d]) => ({ id: k.slice(10), ...structuredClone(d) })); },
    async loadLastWeekAudits() {},
    _erpSettings: null,
    async loadErpSettings() { ctx._erpSettings = C.normalizeErpSettings(null); return ctx._erpSettings; },
  };
  ctx.window.ErpCore = C;
  vm.createContext(ctx);
  const a = SRC.indexOf('let _scTxByItem=null;');
  const b = SRC.indexOf('\n', SRC.indexOf('const _SC_TYPE_LABEL='));
  const prelude = 'var auditInputs={}; var invItems=[];\n' + SRC.slice(a, b).replace(/^\s*(let|const)\s/gm, 'var ');
  const fns = ['_scNewCountId', '_scEnsureCountId', '_scLocInputs', '_scLoadTx', '_scSaveDraft', '_scRestoreDraft', '_scClearDraft', '_scSig',
    '_erpPlain', '_reqMyEmail', 'onInvInputLive', 'onInvInput', 'submitInventoryAudit'].map(n => extractFunction(SRC, n)).join('\n');
  vm.runInContext(prelude + '\nvar _submitInProgress=false;\n' + fns, ctx);
  return { ctx, fake, store, alerts, confirms };
}
const INV_DOCS = () => ({
  'inventory/filler': { ...structuredClone(FILLER), id: undefined, updatedAt: '2026-12-10T01:00:00.000Z' },
  'inventory/gauze': { name: '거즈', itemClass: 'consumable', unit: '개', unitPrice: 50, currentStock: 200, locations: { '5층-처치실': 200 } },
  'inventoryTransactions/t1': { ...FILLER_TX[0] },
  'inventoryTransactions/t2': { ...FILLER_TX[1] },
});
const clean = (d) => { const o = structuredClone(d); for (const k of Object.keys(o)) { if (o[k] && o[k].id === undefined) delete o[k].id; } return o; };

test('통합앱: 입력(onchange)은 inventory 를 쓰지 않고 draft 만 저장', async () => {
  const { ctx, fake, store } = loadUi({ docs: clean(INV_DOCS()) });
  await ctx.loadInventoryForStaff();
  ctx.onInvInput('filler', '5층-처치실', '1');
  assert.deepEqual(J(ctx.auditInputs), { filler: { '5층-처치실': 1 } });
  assert.equal(fake.docs['inventory/filler'].currentStock, 4);
  assert.equal(fake.log.writes.length, 0);
  const draft = JSON.parse(store.lumi_stock_count_draft_v1);
  assert.match(draft.countId, /^sc_\d{8}_/);
  assert.deepEqual(draft.inputs, { filler: { '5층-처치실': 1 } });
  await ctx._pending(); // 디바운스된 Firestore draft
  const w = fake.log.direct.find(x => x.col === 'stockCountDrafts');
  assert.equal(w.id, draft.countId);
  assert.ok(!fake.log.direct.some(x => x.col === 'inventory'));
  // 새로고침(iOS 닫힘) 후 복원
  const again = loadUi({ docs: clean(INV_DOCS()) });
  Object.assign(again.store, store);
  await again.ctx.loadInventoryForStaff();
  assert.equal(again.ctx._scRestoreDraft(), true);
  assert.deepEqual(J(again.ctx.auditInputs), { filler: { '5층-처치실': 1 } });
  assert.equal(again.ctx._scCountId, draft.countId);
});

test('통합앱: 제출 → stockCounts · audit_loss tx · currentStock 확정 · draft 정리 · 호환 로그', async () => {
  const { ctx, fake, store, alerts, confirms } = loadUi({ docs: clean(INV_DOCS()) });
  await ctx.loadInventoryForStaff();
  ctx.onInvInput('filler', '5층-처치실', '1');
  ctx.onInvInput('gauze', '5층-처치실', '200');
  const countId = ctx._scCountId;
  await ctx.submitInventoryAudit();
  assert.equal(confirms.length, 1);
  assert.match(confirms[0], /2개 품목 · 오차 기록 1건/);
  assert.match(confirms[0], /🚩 필러 1cc/);
  assert.match(alerts[0], /실사 제출 완료/);
  const sc = fake.docs['stockCounts/' + countId];
  assert.equal(sc.status, 'done');
  assert.equal(sc.byName, '김간호');
  assert.equal(sc.byEmail, 'kim@lumi.local'); // ERP 3-4 규칙: 제출자 토큰 이메일(소문자)
  assert.equal(sc.items.length, 2);
  const fi = sc.items.find(x => x.itemId === 'filler');
  assert.equal(fi.theoreticalBase, 4);
  assert.equal(fi.actualBase, 2);
  assert.equal(fi.errorBase, -2);
  assert.equal(fi.flagged, true);
  assert.equal(sc.txIds.length, 1);
  const tx = fake.docs['inventoryTransactions/' + sc.txIds[0]];
  assert.equal(tx.type, 'audit_loss');
  assert.equal(tx.qty, -2);
  assert.equal(tx.countId, countId);
  // 재고 확정
  assert.equal(fake.docs['inventory/filler'].currentStock, 2);
  assert.deepEqual(J(fake.docs['inventory/filler'].locations), { '5층-처치실': 1, '4층-창고': 1 });
  assert.equal(fake.docs['inventory/filler'].lastStockCountId, countId);
  assert.equal(fake.docs['inventory/gauze'].currentStock, 200);
  assert.equal(fake.docs['inventory/gauze'].ledgerStart.qty, 200); // 기초점 없던 품목은 이번 실사가 기초점
  // 오차 0 → tx 없음
  assert.equal(Object.values(fake.docs).filter(d => d.type === 'audit_loss' || d.type === 'audit_gain').length, 1);
  // 호환: inventoryLogs type audit · inventoryAudits actualStock
  const logs = fake.log.writes.filter(w => w.col === 'inventoryLogs');
  assert.equal(logs.length, 2);
  assert.equal(logs.find(l => l.data.itemId === 'filler').data.type, 'audit');
  assert.equal(logs.find(l => l.data.itemId === 'filler').data.diff, -2);
  assert.equal(fake.log.writes.find(w => w.col === 'inventoryAudits' && w.data.itemId === 'filler').data.actualStock, 2);
  // draft 정리
  assert.ok(fake.log.writes.some(w => w.op === 'delete' && w.col === 'stockCountDrafts' && w.id === countId));
  assert.equal(store.lumi_stock_count_draft_v1, undefined);
  assert.deepEqual(J(ctx.auditInputs), {});
  assert.equal(fake.log.commits, 1);
});

test('통합앱: 확인창 취소 → 아무것도 쓰지 않음', async () => {
  const { ctx, fake } = loadUi({ docs: clean(INV_DOCS()), confirm: false });
  await ctx.loadInventoryForStaff();
  ctx.onInvInputLive('filler', '5층-처치실', '1');
  await ctx.submitInventoryAudit();
  assert.equal(fake.log.writes.length, 0);
  assert.deepEqual(J(ctx.auditInputs), { filler: { '5층-처치실': 1 } });
});

test('통합앱: 미리보기 뒤 재고가 바뀌면 CHANGED 로 중단 (부분 쓰기 없음, 입력 유지)', async () => {
  const { ctx, fake, alerts } = loadUi({ docs: clean(INV_DOCS()),
    beforeTx: async (f) => { f.docs['inventory/filler'].currentStock = 3; f.docs['inventory/filler'].updatedAt = 'x'; } });
  await ctx.loadInventoryForStaff();
  ctx.onInvInputLive('filler', '5층-처치실', '1');
  await ctx.submitInventoryAudit();
  assert.equal(fake.log.commits, 0);
  assert.equal(fake.log.aborts, 1);
  assert.match(alerts[0], /다른 화면에서 바뀌었습니다/);
  assert.deepEqual(J(ctx.auditInputs), { filler: { '5층-처치실': 1 } });
});

test('통합앱: stockCounts 권한 거부(규칙 3-4 전) → 전체 롤백·안내', async () => {
  const { ctx, fake, alerts } = loadUi({ docs: clean(INV_DOCS()), denyCols: ['stockCounts', 'stockCountDrafts'] });
  await ctx.loadInventoryForStaff();
  ctx.onInvInputLive('filler', '5층-처치실', '1');
  await ctx.submitInventoryAudit();
  assert.equal(fake.log.commits, 0);
  assert.equal(fake.docs['inventory/filler'].currentStock, 4);
  assert.match(alerts[0], /ERP 3-4/);
});

test('통합앱: 같은 countId 재제출 시 이미 정산된 품목은 건너뜀', async () => {
  const { ctx, fake } = loadUi({ docs: clean(INV_DOCS()) });
  await ctx.loadInventoryForStaff();
  ctx.onInvInputLive('filler', '5층-처치실', '1');
  const id = ctx._scEnsureCountId();
  await ctx.submitInventoryAudit();
  const n = fake.log.writes.length;
  ctx._scCountId = id;
  ctx.auditInputs = { filler: { '5층-처치실': 1 } };
  await ctx.submitInventoryAudit();
  const extra = fake.log.writes.slice(n);
  assert.ok(!extra.some(w => w.col === 'inventoryTransactions' || w.col === 'inventory'));
  assert.equal(fake.docs['stockCounts/' + id].items.length, 1);
});
