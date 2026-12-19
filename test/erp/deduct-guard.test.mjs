// ERP 2-1 — revenue.js deductInventoryByRecipes 의 deductMode==='charting' 가드
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { makeFakeDb } from './fake-db.mjs';

const SRC = fs.readFileSync(new URL('../../revenue.js', import.meta.url), 'utf8');

function run(docs, opts) {
  const { db, log } = makeFakeDb(docs, opts);
  const ctx = {
    db, firebase: { firestore: { FieldValue: { serverTimestamp: () => 'TS' } } },
    console: { log() {}, warn() {}, error() {} },
    recipes: [{ treatmentName: '보톡스', ingredients: [{ itemId: 'i1', amount: 1 }] }],
    inventoryItems: [{ id: 'i1', name: '보톡스 100U', currentStock: 10 }],
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { ctx, log, call: () => ctx.deductInventoryByRecipes('2026-12', { 보톡스: 3, 없는시술: 1 }) };
}

function assertSkipped(r, log) {
  assert.equal(r.deducted, 0);
  assert.equal(r.skipped, true);
  assert.equal(r.mode, 'charting');
  assert.equal(r.matched, 1);
  assert.deepEqual([...r.unmatched], ['없는시술']);
  assert.equal(log.updates.length, 0);
  assert.equal(log.commits, 0);
  assert.equal(log.adds.length, 1);
  const l = log.adds[0];
  assert.equal(l.col, 'inventoryLogs');
  assert.equal(l.data.type, 'auto_deduct_skipped');
  assert.equal(l.data.reason, 'deductMode=charting');
  assert.equal(l.data.yearMonth, '2026-12');
  assert.equal(l.data.deductions.i1, 3);
  assert.equal(l.data.matchedRecipes, 1);
}

test('deductMode=charting → 재고 업데이트 없음 · skipped 로그', async () => {
  const { log, call } = run({ 'settings/erp': { deductMode: 'charting' } });
  assertSkipped(await call(), log);
});

test('settings/erp 문서 없음 → charting 동작', async () => {
  const { log, call } = run({});
  assertSkipped(await call(), log);
});

test('필드 없음 / 읽기 실패 → charting 동작', async () => {
  let t = run({ 'settings/erp': { other: 1 } });
  assertSkipped(await t.call(), t.log);
  t = run({}, { failGet: true });
  assertSkipped(await t.call(), t.log);
});

test('deductMode=legacy → 기존 차감 + auto_deduct 로그', async () => {
  const { log, call } = run({ 'settings/erp': { deductMode: 'legacy' } });
  const r = await call();
  assert.equal(r.deducted, 1);
  assert.equal(r.skipped, undefined);
  assert.equal(log.commits, 1);
  assert.equal(log.updates.length, 1);
  assert.equal(log.updates[0].col, 'inventory');
  assert.equal(log.updates[0].data.currentStock, 7);
  assert.equal(log.updates[0].data.lastDeductedYM, '2026-12');
  assert.equal(log.adds.length, 1);
  assert.equal(log.adds[0].data.type, 'auto_deduct');
});

test('레시피 없으면 early return (settings 읽기·로그 없음)', async () => {
  const t = run({ 'settings/erp': { deductMode: 'charting' } });
  t.ctx.recipes = [];
  vm.runInContext('recipes=[]', t.ctx);
  const r = await t.call();
  assert.equal(r.deducted, 0);
  assert.equal(t.log.adds.length, 0);
});
