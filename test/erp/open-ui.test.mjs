// ERP 2-4 — 개봉 잔량 현황(summarizeOpenUnits) · 폐기 계획(buildDisposeOpenPlan) · 통합앱 폐기 핸들러.
// 핸들러는 staff.html 의 실제 인라인 소스를 잘라 vm 에서 실행하고, 가짜 Firestore 트랜잭션으로 검증한다(실제 Firebase 쓰기 없음).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const SRC = fs.readFileSync(new URL('../../staff.html', import.meta.url), 'utf8');
const ErpCore = createRequire(import.meta.url)('../../erp-core.js');

const NOW = '2026-12-20T03:00:00.000Z';
const H = 3600 * 1000;
const iso = (offsetH) => new Date(Date.parse(NOW) + offsetH * H).toISOString();

const ou = (openId, remainingQty, openedH, expiresH, extra) => ({ openId, status: 'active', loc: '냉장고',
  contentQty: 100, contentUnit: 'u', remainingQty, openedAt: iso(openedH), expiresAt: iso(expiresH), ...extra });

const BOTOX = () => ({ id: 'botox', name: '보톡스 100U', unit: '개', contentQty: 100, contentUnit: 'U',
  openPolicy: 'reuse_until_expiry', openValidHours: 24, unitPrice: 200000, locations: { '냉장고': 9 }, currentStock: 9,
  openUnits: [
    ou('ou_new', 40, -2, 22),                     // 사용 가능
    ou('ou_old', 70, -30, -6),                    // 만료
    ou('ou_mid', 20, -10, 14),                    // 사용 가능 (더 오래 연 것)
    { openId: 'ou_empty', status: 'empty', remainingQty: 0, loc: '냉장고', openedAt: iso(-50), closedAt: iso(-40), closeReason: 'empty' },
    { openId: 'ou_disp', status: 'disposed', remainingQty: 0, loc: '냉장고', openedAt: iso(-60), disposedAt: iso(-55), closeReason: 'residual_single_use' },
  ] });

// ───────────── summarizeOpenUnits ─────────────
test('summarizeOpenUnits: active(만료 전)·expired 구분, 합계, 닫힌 항목 제외, openedAt 오래된 순', () => {
  const item = BOTOX();
  const before = structuredClone(item);
  const s = ErpCore.summarizeOpenUnits(item, NOW);
  assert.deepEqual(s.active.map(x => x.openId), ['ou_mid', 'ou_new']);
  assert.deepEqual(s.expired.map(x => x.openId), ['ou_old']);
  assert.equal(s.totalActiveUsage, 60);
  assert.equal(s.totalExpiredUsage, 70);
  assert.equal(s.hasExpired, true);
  assert.deepEqual(s.closed.map(x => x.openId), ['ou_empty', 'ou_disp'], '닫힌 것은 closed 에만(최근 닫힌 순)');
  assert.deepEqual(item, before, '입력 불변');
  s.active[0].remainingQty = 0;
  assert.equal(item.openUnits[2].remainingQty, 20, '반환값은 복사본');
});

test('summarizeOpenUnits: 만료 경계(expiresAt == now) 는 expired, expiresAt 없으면 active', () => {
  const item = { openUnits: [ou('a', 10, -5, 0), { ...ou('b', 5, -1, 0), expiresAt: undefined }] };
  const s = ErpCore.summarizeOpenUnits(item, NOW);
  assert.deepEqual(s.expired.map(x => x.openId), ['a']);
  assert.deepEqual(s.active.map(x => x.openId), ['b']);
});

test('summarizeOpenUnits: openUnits 없음/빈 배열/배열 아님 → 빈 결과', () => {
  for (const item of [{}, { openUnits: [] }, { openUnits: 'x' }, null, undefined]) {
    const s = ErpCore.summarizeOpenUnits(item, NOW);
    assert.deepEqual([s.active, s.expired, s.totalActiveUsage, s.totalExpiredUsage, s.hasExpired], [[], [], 0, 0, false]);
  }
  // now 생략 → 현재 시각 (아주 먼 미래 만료는 active)
  const s = ErpCore.summarizeOpenUnits({ openUnits: [{ openId: 'z', status: 'active', remainingQty: 1, expiresAt: '2999-01-01T00:00:00Z' }] });
  assert.equal(s.active.length, 1);
});

// ───────────── buildDisposeOpenPlan ─────────────
test('buildDisposeOpenPlan: 만료 폐기 기본 reason expired_open · 수량·원가 · 엔진과 같은 닫힘 규칙(배열 유지 + disposed)', () => {
  const item = BOTOX();
  const before = structuredClone(item);
  const p = ErpCore.buildDisposeOpenPlan(item, 'ou_old', NOW);
  assert.equal(p.ok, true);
  assert.equal(p.reason, 'expired_open');
  assert.equal(p.expired, true);
  assert.equal(p.qtyBase, 0.7);
  assert.equal(p.qty, -0.7);
  assert.equal(p.usageQty, -70);
  assert.equal(p.usageUnit, 'u');
  assert.equal(p.unitCost, ErpCore.invUnitCost(item));
  assert.equal(p.costWon, Math.round(0.7 * 200000));
  assert.equal(p.openUnitId, 'ou_old');
  assert.deepEqual(p.disposeTx, { type: 'dispose', reason: 'expired_open', openId: 'ou_old', openUnitId: 'ou_old', loc: '냉장고',
    qtyBase: 0.7, qty: -0.7, usageQty: -70, usageUnit: 'u', unitCost: 200000, costWon: 140000 });
  // 적용 후 openUnits: 길이 그대로, 대상만 disposed
  assert.equal(p.openUnits.length, item.openUnits.length);
  const d = p.openUnits.find(x => x.openId === 'ou_old');
  assert.equal(d.status, 'disposed');
  assert.equal(d.remainingQty, 0);
  assert.equal(d.disposedQty, 70);
  assert.equal(d.disposedAt, NOW);
  assert.equal(d.closedAt, NOW);
  assert.equal(d.closeReason, 'expired_open');
  assert.deepEqual(p.openUnits.filter(x => x.openId !== 'ou_old'), item.openUnits.filter(x => x.openId !== 'ou_old'));
  assert.deepEqual(item, before, '입력 불변');
  // 폐기 후 요약에서 빠진다
  const s = ErpCore.summarizeOpenUnits({ ...item, openUnits: p.openUnits }, NOW);
  assert.equal(s.expired.length, 0);
  assert.equal(s.closed[0].openId, 'ou_old');
});

test('buildDisposeOpenPlan: 미만료 수동 폐기 manual_dispose · 엔진 v2 single_use 폐기와 같은 필드 모양', () => {
  const item = BOTOX();
  const p = ErpCore.buildDisposeOpenPlan(item, 'ou_mid', NOW, 'manual_dispose');
  assert.equal(p.ok, true);
  assert.equal(p.reason, 'manual_dispose');
  assert.equal(p.expired, false);
  assert.equal(p.qtyBase, 0.2);
  assert.equal(p.costWon, 40000);
  assert.equal(p.openUnits.find(x => x.openId === 'ou_mid').closeReason, 'manual_dispose');
  // 엔진(buildDeductionPlanV2 single_use)의 disposeTx 키가 모두 있다
  const eng = ErpCore.buildDeductionPlanV2({ ...item, openPolicy: 'single_use_dispose', openUnits: [] }, 0.3, NOW);
  const engKeys = Object.keys(eng.disposeTx[0]);
  for (const k of engKeys) assert.ok(k in p.disposeTx, 'disposeTx 필드 ' + k);
  const engDisposed = eng.openUnits.find(x => x.status === 'disposed');
  for (const k of ['status', 'remainingQty', 'disposedAt', 'closeReason']) assert.ok(k in p.openUnits.find(x => x.openId === 'ou_mid'), k);
  assert.equal(engDisposed.remainingQty, 0);
});

test('buildDisposeOpenPlan: 함량은 openUnit 값 우선, 없으면 item.contentQty · 단가 없으면 0원', () => {
  const item = { name: 'x', unit: '개', contentQty: 50, contentUnit: 'cc', purchasePrice: 0,
    openUnits: [{ openId: 'q', status: 'active', remainingQty: 10, openedAt: iso(-1), expiresAt: iso(1) }] };
  const p = ErpCore.buildDisposeOpenPlan(item, 'q', NOW, 'manual_dispose');
  assert.equal(p.qtyBase, 0.2);
  assert.equal(p.usageUnit, 'cc');
  assert.equal(p.unitCost, 0);
  assert.equal(p.costWon, 0);
  assert.equal(p.disposeTx.loc, null);
});

test('buildDisposeOpenPlan: 없는 openId → OPEN_NOT_FOUND, 닫힌/잔량 0 → OPEN_NOT_ACTIVE, 입력 불변', () => {
  const item = BOTOX();
  item.openUnits.push(ou('ou_zero', 0, -1, 5));
  const before = structuredClone(item);
  const a = ErpCore.buildDisposeOpenPlan(item, 'nope', NOW);
  assert.equal(a.ok, false); assert.equal(a.error, 'OPEN_NOT_FOUND'); assert.ok(a.message);
  for (const id of ['ou_empty', 'ou_disp', 'ou_zero']) {
    const b = ErpCore.buildDisposeOpenPlan(item, id, NOW);
    assert.equal(b.ok, false, id); assert.equal(b.error, 'OPEN_NOT_ACTIVE', id);
  }
  assert.equal(ErpCore.buildDisposeOpenPlan({}, 'x', NOW).error, 'OPEN_NOT_FOUND');
  assert.deepEqual(item, before);
});

// ───────────── staff.html 폐기 핸들러 (가짜 트랜잭션) ─────────────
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
function makeTxDb(initial) {
  const docs = structuredClone(initial);
  const log = { commits: 0, aborts: 0, writes: [] };
  let seq = 0;
  const db = {
    collection: (col) => ({ doc: (id) => { const rid = id || ('tx' + (++seq)); return { col, id: rid, key: col + '/' + rid }; } }),
    async runTransaction(fn) {
      const ops = [];
      const t = {
        async get(r) { if (ops.length) throw new Error('read after write'); return { exists: r.key in docs, data: () => structuredClone(docs[r.key]) }; },
        update(r, d) { ops.push(['update', r, d]); },
        set(r, d) { ops.push(['set', r, d]); },
      };
      try { await fn(t); } catch (e) { log.aborts++; throw e; }
      for (const [op, r, d] of ops) {
        for (const v of Object.values(d)) if (v === undefined) throw new Error('undefined field in ' + r.key);
        if (op === 'set') docs[r.key] = structuredClone(d);
        else docs[r.key] = { ...(docs[r.key] || {}), ...structuredClone(d) };
        log.writes.push({ op, col: r.col, id: r.id, data: d });
      }
      log.commits++;
    },
  };
  return { db, docs, log };
}
function setup({ server, local, confirmAnswer = true } = {}) {
  const srv = server || BOTOX();
  const { id, ...data } = srv;
  const { db, docs, log } = makeTxDb({ ['inventory/' + id]: data });
  const asks = [], alerts = [], toasts = [], renders = [];
  const ctx = {
    db, ErpCore, console: { log() {}, warn() {}, error() {} },
    currentUser: { id: 'kim', name: '김간호', role: 'nurse' },
    invItems: [structuredClone(local || srv)],
    _uiConfirm: async (m) => { asks.push(m); return confirmAnswer; },
    alert: (m) => alerts.push(m),
    _chartToast: (m) => toasts.push(m),
    renderInvOpenUnitsCard: (x) => renders.push('card:' + x),
    renderInvHome: () => renders.push('home'),
    renderInvAuditList: () => renders.push('list'),
    document: { getElementById: () => null },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const n of ['_sumLoc', '_erpPlain', '_invOpenFmt', '_invOpenUnitOf']) vm.runInContext(extractFunction(SRC, n), ctx);
  // let _invDisposeBusy 선언 + 핸들러
  vm.runInContext('var _invDisposeBusy=false;\n' + extractFunction(SRC, 'disposeInvOpenUnit'), ctx);
  const txs = () => Object.entries(docs).filter(([k]) => k.startsWith('inventoryTransactions/')).map(([k, v]) => ({ id: k.split('/')[1], ...v }));
  return { ctx, docs, log, asks, alerts, toasts, renders, txs };
}

test('폐기 핸들러: 만료 잔량 폐기 → openUnits 갱신 + dispose tx 1건, sealed·currentStock 불변', async () => {
  const s = setup();
  await s.ctx.disposeInvOpenUnit('botox', 'ou_old', 'expired_open');
  assert.deepEqual(s.alerts, []);
  assert.equal(s.asks.length, 1);
  assert.match(s.asks[0], /개봉 잔량 \[70 u \/ 100 u\]을 폐기 기록할까요\?/);
  assert.match(s.asks[0], /inventoryTransactions/);
  assert.equal(s.log.commits, 1);
  const inv = s.docs['inventory/botox'];
  assert.deepEqual(inv.locations, { '냉장고': 9 });
  assert.equal(inv.currentStock, 9);
  assert.equal(inv.openUnits.find(x => x.openId === 'ou_old').status, 'disposed');
  assert.equal(inv.openUnits.length, 5);
  assert.ok(inv.updatedAt);
  // inventory 에는 openUnits·updatedAt 만 쓴다
  const invWrite = s.log.writes.find(w => w.col === 'inventory');
  assert.deepEqual(Object.keys(invWrite.data).sort(), ['openUnits', 'updatedAt']);
  const txs = s.txs();
  assert.equal(txs.length, 1);
  const t = txs[0];
  assert.equal(t.type, 'dispose');
  assert.equal(t.reason, 'expired_open');
  assert.deepEqual([t.qty, t.qtyBase, t.baseQty, t.usageQty, t.usageUnit], [-0.7, 0.7, -0.7, -70, 'u']);
  assert.deepEqual([t.unitCost, t.costWon, t.balanceAfter], [200000, 140000, 9]);
  assert.deepEqual([t.itemId, t.itemName, t.openUnitId, t.loc], ['botox', '보톡스 100U', 'ou_old', '냉장고']);
  assert.deepEqual([t.staffId, t.staffName, t.role, t.createdBy], ['kim', '김간호', 'nurse', '김간호']);
  assert.equal(t.createdAt, inv.updatedAt);
  assert.match(t.createdAt, /^\d{4}-\d{2}-\d{2}T/);
  // 로컬 캐시·화면 갱신
  assert.equal(s.ctx.invItems[0].openUnits.find(x => x.openId === 'ou_old').status, 'disposed');
  assert.ok(s.renders.includes('card:botox'));
  assert.ok(s.renders.includes('home'));
  assert.match(s.toasts[0], /폐기 기록 완료: 70 u · ₩140,000/);
});

test('폐기 핸들러: 미만료 수동 폐기는 manual_dispose 로 기록', async () => {
  const s = setup();
  await s.ctx.disposeInvOpenUnit('botox', 'ou_mid', 'manual_dispose');
  assert.match(s.asks[0], /만료 전/);
  const t = s.txs()[0];
  assert.equal(t.reason, 'manual_dispose');
  assert.equal(t.costWon, 40000);
});

test('폐기 핸들러: 확인 취소 → 쓰기 없음', async () => {
  const s = setup({ confirmAnswer: false });
  await s.ctx.disposeInvOpenUnit('botox', 'ou_old', 'expired_open');
  assert.equal(s.log.commits, 0);
  assert.equal(s.txs().length, 0);
});

test('폐기 핸들러: 서버에서 이미 닫힌 잔량(동시 수정) → 중단·알림, 부분 쓰기 없음', async () => {
  const server = BOTOX();
  server.openUnits.find(x => x.openId === 'ou_old').status = 'empty';
  server.openUnits.find(x => x.openId === 'ou_old').remainingQty = 0;
  const s = setup({ server, local: BOTOX() });
  await s.ctx.disposeInvOpenUnit('botox', 'ou_old', 'expired_open');
  assert.equal(s.log.commits, 0);
  assert.equal(s.log.aborts, 1);
  assert.equal(s.txs().length, 0);
  assert.match(s.alerts[0], /^폐기 기록 실패: /);
  assert.equal(s.docs['inventory/botox'].openUnits.find(x => x.openId === 'ou_old').status, 'empty');
});

test('staff.html 배선: 카드 마운트·홈 배지·행 칩·필터·캐시 버전', () => {
  assert.match(SRC, /id="invOpenUnitsSection"/);
  assert.match(extractFunction(SRC, 'openEditItemModal'), /renderInvOpenUnitsCard\(itemId\)/);
  const home = extractFunction(SRC, 'renderInvHome');
  assert.match(home, /_invExpiredOpenCount\(\)/);
  assert.match(home, /act:'expiredOpen'/);
  assert.match(home, /data-expired-open-badge/);
  assert.match(SRC, /expiredOpen:\(\)=>showInvListExpiredOpen\(\)/);
  const list = extractFunction(SRC, 'renderInvAuditList');
  assert.match(list, /_invForceExpiredOpen/);
  assert.match(list, /_invOpenChip\(item\)/);
  assert.match(SRC, /erp-core\.js\?v=20261220[b-z]/);
});

test('_invOpenChip · _invExpiredOpenCount: 만료 → ⏰ 만료 N, 사용 가능만 → 🧪 개봉 N, 없음 → 빈 문자열', () => {
  // 실제 시계 기준 (핸들러·배지는 now 를 넘기지 않는다)
  const rel = (h) => new Date(Date.now() + h * H).toISOString();
  const live = (openId, remainingQty, openedH, expiresH) => ({ ...ou(openId, remainingQty, 0, 0), openedAt: rel(openedH), expiresAt: rel(expiresH) });
  const a = { id: 'a', openUnits: [live('x1', 40, -2, 22), live('x2', 70, -30, -6)] };
  const ctx = { ErpCore, invItems: [a, { id: 'b', openUnits: [live('k', 5, -1, 5)] }, { id: 'c' }] };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext('const _INV_OPEN_EMPTY={active:[],expired:[],closed:[],totalActiveUsage:0,totalExpiredUsage:0,hasExpired:false};', ctx);
  for (const n of ['_esc', '_invOpenSummary', '_invExpiredOpenCount', '_invOpenChip']) vm.runInContext(extractFunction(SRC, n), ctx);
  assert.equal(ctx._invExpiredOpenCount(), 1);
  assert.match(ctx._invOpenChip(ctx.invItems[0]), /⏰ 만료 1/);
  assert.match(ctx._invOpenChip(ctx.invItems[1]), /🧪 개봉 1/);
  assert.equal(ctx._invOpenChip(ctx.invItems[2]), '');
  ctx.window.ErpCore = undefined; ctx.ErpCore = undefined;
  assert.equal(ctx._invExpiredOpenCount(), 0, 'ErpCore 없으면 조용히 0');
});
