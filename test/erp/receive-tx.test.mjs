// ERP 2-1 — 통합앱(staff.html) saveReceiveItem 의 배치(재고·입고이력·원장 tx) 와 loadErpSettings 로더.
// 실제 인라인 소스를 잘라 vm 에서 실행한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { makeFakeDb } from './fake-db.mjs';

const SRC = fs.readFileSync(new URL('../../staff.html', import.meta.url), 'utf8');
const ErpCore = createRequire(import.meta.url)('../../erp-core.js');

function extractFunction(src, name) {
  const m = new RegExp('(async\\s+)?function\\s+' + name + '\\s*\\(').exec(src);
  if (!m) throw new Error('not found: ' + name);
  const start = m.index;
  let i = src.indexOf('{', start), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) break;
  }
  return src.slice(start, i + 1);
}

function makeDom(values, priceMode, rows) {
  const el = (v) => ({ value: v, focus() {} });
  return {
    getElementById(id) {
      if (id === 'receiveLocationsList') {
        return { querySelectorAll: () => rows.map(([loc, q]) => ({
          querySelector: (sel) => sel === 'select' ? { value: loc } : { value: String(q) },
        })) };
      }
      return el(values[id] ?? '');
    },
    querySelector: () => ({ value: priceMode }),
  };
}

function setup({ priceMode = 'new', values = {}, rows = [['5층-처치실', 10]], item } = {}) {
  const { db, log } = makeFakeDb({});
  const alerts = [];
  const ctx = {
    db, console: { log() {}, warn() {}, error() {} },
    firebase: { firestore: { FieldValue: { serverTimestamp: () => 'SERVER_TS' } } },
    document: makeDom(Object.assign({
      receiveItemId: 'i1', receiveDate: '2026-12-19', receiveExpiry: '2027-06-30',
      receivePrice: '7260', receiveBoxes: '1', receiveFree: '0', receivePerBox: '100',
    }, values), priceMode, rows),
    invItems: [item || { id: 'i1', name: '장갑 S', unit: '개', unitPrice: 70, vendorId: 'v1', locations: { '5층-처치실': 90 } }],
    currentUser: { id: 'kim', name: '김간호', role: 'nurse' },
    _vendorById: (id) => (id === 'v1' ? { name: '메디몰' } : null),
    alert: (m) => alerts.push(m), confirm: () => true,
    closeModal() {}, async loadInventoryForStaff() {}, renderInvCatButtons() {}, renderInvAuditList() {}, renderLowStockAlert() {},
  };
  vm.createContext(ctx);
  vm.runInContext(extractFunction(SRC, 'saveReceiveItem'), ctx);
  return { ctx, log, alerts };
}

test('입고: batch.update 1 · set 2 (receiveHistory + inventoryTransactions) · commit 1', async () => {
  const { ctx, log, alerts } = setup();
  await ctx.saveReceiveItem();
  assert.equal(log.batches, 1);
  assert.equal(log.commits, 1);
  assert.equal(log.updates.length, 1);
  assert.equal(log.updates[0].col, 'inventory');
  assert.equal(log.updates[0].data.currentStock, 100);
  assert.equal(log.adds.length, 0, 'add() 로 따로 쓰지 않는다');
  assert.deepEqual(log.sets.map(s => s.col), ['receiveHistory', 'inventoryTransactions']);
  const hist = log.sets[0].data;
  assert.equal(hist.totalQty, 10);
  assert.equal(hist.createdAt, 'SERVER_TS');
  assert.equal(hist.receivedBy, '김간호');
  const tx = log.sets[1].data;
  assert.equal(tx.type, 'receive');
  assert.equal(tx.itemId, 'i1');
  assert.equal(tx.itemName, '장갑 S');
  assert.equal(tx.qty, 10);
  assert.equal(tx.baseQty, 10);
  assert.equal(tx.unitCost, 73);            // 7260/100 반올림(lot 단가)
  assert.equal(tx.balanceAfter, 100);
  assert.deepEqual({ ...tx.locBreakdown }, { '5층-처치실': 10 });
  assert.equal(tx.vendorId, 'v1');
  assert.equal(tx.vendorName, '메디몰');
  assert.equal(tx.receiveDate, '2026-12-19');
  assert.equal(tx.expiryDate, '2027-06-30');
  assert.equal(tx.staffId, 'kim');
  assert.equal(tx.staffName, '김간호');
  assert.equal(tx.role, 'nurse');
  assert.equal(tx.createdBy, '김간호');
  assert.match(tx.createdAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(alerts.some(a => /입고 완료/.test(a)));
});

test("skip 모드: unitCost = 기존 item.unitPrice · 단가 미기록", async () => {
  const { ctx, log } = setup({ priceMode: 'skip', values: { receivePrice: '', receiveExpiry: '' } });
  await ctx.saveReceiveItem();
  const tx = log.sets[1].data;
  assert.equal(tx.unitCost, 70);
  assert.equal(tx.expiryDate, null);
  assert.equal(log.sets[0].data.unitPrice, null);
});

test('same 모드 · 단가 없는 품목 → unitCost 0', async () => {
  const { ctx, log } = setup({ priceMode: 'same', values: { receivePrice: '' },
    item: { id: 'i1', name: '거즈', locations: {} } });
  await ctx.saveReceiveItem();
  assert.equal(log.sets[1].data.unitCost, 0);
  assert.equal(log.sets[1].data.vendorId, null);
  assert.equal(log.sets[1].data.balanceAfter, 10);
});

test('commit 실패 → 입고 실패 alert (부분 쓰기 없음)', async () => {
  const t = setup();
  const orig = t.ctx.db.batch;
  t.ctx.db.batch = () => { const b = orig(); b.commit = async () => { throw new Error('boom'); }; return b; };
  await t.ctx.saveReceiveItem();
  assert.equal(t.log.updates.length + t.log.sets.length, 0);
  assert.ok(t.alerts.some(a => a === '입고 실패: boom'));
});

function setupLoader(docs, opts, withCore = true) {
  const { db } = makeFakeDb(docs, opts);
  let gets = 0;
  const origCol = db.collection;
  db.collection = (c) => { const col = origCol(c); const d = col.doc; col.doc = (id) => { const r = d(id); const g = r.get; r.get = async () => { gets++; return g.call(r); }; return r; }; return col; };
  const ctx = { db, console: { warn() {} }, window: {} };
  if (withCore) { ctx.window.ErpCore = ErpCore; ctx.ErpCore = ErpCore; }
  vm.createContext(ctx);
  vm.runInContext('let _erpSettings=null;\n' + extractFunction(SRC, '_erpSettingsFallback') + '\n' + extractFunction(SRC, 'loadErpSettings'), ctx);
  return { ctx, gets: () => gets };
}

test('loadErpSettings: 문서 없음 → 기본값 · 캐시 · force 재조회', async () => {
  const t = setupLoader({});
  const s = await t.ctx.loadErpSettings();
  assert.equal(s.deductMode, 'charting');
  assert.equal(s.classes.portion.pct, 0.07);
  await t.ctx.loadErpSettings();
  assert.equal(t.gets(), 1);
  await t.ctx.loadErpSettings(true);
  assert.equal(t.gets(), 2);
});

test('loadErpSettings: 문서 있음 → 정규화 / 읽기 실패 → 기본값(예외 없음) / ErpCore 없음 → 폴백', async () => {
  let t = setupLoader({ 'settings/erp': { deductMode: 'legacy', classes: { portion: { pct: 0.05 } } } });
  let s = await t.ctx.loadErpSettings();
  assert.equal(s.deductMode, 'legacy');
  assert.equal(s.classes.portion.pct, 0.05);
  assert.equal(s.classes.portion.absCount, 0);
  t = setupLoader({}, { failGet: true });
  s = await t.ctx.loadErpSettings();
  assert.equal(s.deductMode, 'charting');
  t = setupLoader({}, {}, false);
  s = await t.ctx.loadErpSettings();
  assert.equal(s.deductMode, 'charting');
  assert.deepEqual(JSON.parse(JSON.stringify(s)), JSON.parse(JSON.stringify(ErpCore.normalizeErpSettings(null))));
});
