// 📦 세트 패널 화면 하네스 — treatmentSets 트리 그리기 · [＋] 1클릭 → host.applyOrder · 빈 상태 · 최근 사용 (가짜 DOM·가짜 Firestore·가짜 데이터)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SRC = ['consult-chart-lib.js', 'consult-sets-lib.js', 'consult-sets-tab.js'].map(f => readFileSync(new URL('../../' + f, import.meta.url), 'utf-8'));

function makeEnv(docs, { fail } = {}) {
  const handlers = {};
  const body = { innerHTML: '' };
  const mount = { isConnected: true, innerHTML: '', addEventListener(t, fn) { handlers[t] = fn; }, querySelector(sel) { return sel === '#csBody' ? body : null; } };
  const ls = {};
  const queries = [];
  const db = {
    collection(name) {
      const q = { _w: null, where(f, op, v) { q._w = [f, op, v]; return q; },
        async get() {
          queries.push({ name, where: q._w });
          if (fail) { const e = new Error('denied'); e.code = 'permission-denied'; throw e; }
          const all = name === 'treatmentSets' ? docs : [];
          return { docs: all.filter(d => !q._w || d[q._w[0]] === q._w[2]).map(d => ({ id: d.id, data: () => ({ ...d }) })) };
        } };
      return q;
    },
  };
  const ctx = { console, Promise, JSON, Date, Math, setTimeout, alert: m => { throw new Error('alert ' + m); },
    document: { getElementById: () => null, createElement: () => ({}), head: { appendChild() {} } },
    localStorage: { getItem: k => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = String(v); } } };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.db = db;
  vm.createContext(ctx);
  SRC.forEach(s => vm.runInContext(s, ctx));
  const added = [];
  const host = { canOrder: true, canEdit: true, applyOrder: ts => added.push(ts), toast() {}, ask: async () => true };
  const click = async (act, id) => {
    const t = { getAttribute: k => (k === 'data-cs' ? act : (k === 'data-id' ? id : null)) };
    await handlers.click({ target: { closest: () => t }, stopPropagation() {} });
  };
  return { ctx, mount, body, host, added, click, ls, queries };
}
const tick = () => new Promise(r => setTimeout(r, 0));
const DOCS = [
  { id: 'ts_0000000001', cat: '가짜분류A', catOrder: 0, order: 1, name: '가짜시술', range: '1회', label: '가짜시술 1회', leaf: '1회', price: 10000, active: true, showInSetTree: true },
  { id: 'ts_0000000002', cat: '가짜분류A', catOrder: 0, order: 2, name: '가짜시술', range: '3회', label: '가짜시술 3회', leaf: '3회', price: null, active: true, showInSetTree: true },
  { id: 'ts_0000000003', cat: '가짜분류B', catOrder: 1, order: 3, name: '단일시술', range: '', label: '단일시술', leaf: '(기본)', price: 5000, priceDisplay: '5,000원~', active: true },
  { id: 'ts_0000000004', cat: 'HOT PROGRAM', catOrder: 2, order: 4, name: '가짜HOT', range: '1회', label: '가짜HOT 1회', price: 1, active: true },
  { id: 'ts_0000000005', cat: '가짜분류B', catOrder: 1, order: 5, name: '숨긴시술', range: '1회', label: '숨긴시술 1회', price: 1, active: false },
];

test('트리: active 만 읽고 VIP/HOT 빼고 카테고리 → 시술명 → leaf, [＋] 1클릭 = applyOrder 1건 + 최근 사용 저장', async () => {
  const E = makeEnv(DOCS);
  E.ctx.ConsultSetsTab.render(E.mount, E.host);
  await tick(); await tick();
  assert.deepEqual(E.queries[0], { name: 'treatmentSets', where: ['active', '==', true] });
  assert.match(E.body.innerHTML, /가짜분류A/);
  assert.match(E.body.innerHTML, /가짜분류B/);
  assert.doesNotMatch(E.body.innerHTML, /HOT|숨긴시술/);
  await E.click('tsToggle', '가짜분류A');
  await E.click('tsToggle', '가짜분류A|가짜시술');
  assert.match(E.body.innerHTML, /3회/);
  assert.match(E.body.innerHTML, /가격 확인/);
  await E.click('tsToggle', '가짜분류B');
  assert.match(E.body.innerHTML, /5,000원~/);
  await E.click('tsAdd', 'ts_0000000002');
  assert.equal(E.added.length, 1);
  assert.equal(E.added[0].id, 'ts_0000000002');
  assert.deepEqual(JSON.parse(E.ls.staff_chart_recent_orders_v1), ['ts_0000000002']);
  assert.match(E.body.innerHTML, /최근 사용/);
  await E.click('tsAdd', 'ts_0000000004');          // 트리에 없는 문서(HOT) id 는 무시
  assert.equal(E.added.length, 1);
});

test('빈 상태 · 규칙 미배포', async () => {
  const E = makeEnv([]);
  E.ctx.ConsultSetsTab.render(E.mount, E.host);
  await tick(); await tick();
  assert.match(E.body.innerHTML, /수가표 연동 대기 중 — 시트 동기화 후 나타납니다/);
  const F = makeEnv(DOCS, { fail: true });
  F.ctx.ConsultSetsTab.render(F.mount, F.host);
  await tick(); await tick();
  assert.match(F.body.innerHTML, /규칙 미배포\(treatmentSets\)/);
});
