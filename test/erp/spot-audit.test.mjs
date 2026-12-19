// ERP 3-5 — 주간 고가 스팟 실사 (erp-core.js isHighValueItem · resolveStockCountType · buildWeeklyErrorSeries ·
//           buildWeeklyHighSeriesByItem · mergeWeeklyHighSeries · lastWeeklySpotInfo) + staff.html 제출·알림 연결
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const C = require('../../erp-core.js');

const kst = (ymd, hh = 11) => new Date(Date.parse(`${ymd}T${String(hh).padStart(2, '0')}:00:00+09:00`)).toISOString();
const NOW = kst('2026-12-20', 14); // 일요일 → 이번 주(KST 월요일) 2026-12-14
const DAY = 86400000;
const deepFreeze = (o) => { Object.values(o).forEach(v => { if (v && typeof v === 'object') deepFreeze(v); }); return Object.freeze(o); };
const J = (o) => JSON.parse(JSON.stringify(o));

const BOTOX = { id: 'botox', name: '보톡스 100U', itemClass: 'high_value', baseUnit: 'vial', unitPrice: 200000 };
const FILLER = { id: 'filler', name: '필러 1cc', itemClass: 'high_value', baseUnit: '개', unitPrice: 18000 };
const GAUZE = { id: 'gauze', name: '거즈', itemClass: 'consumable', baseUnit: '개', unitPrice: 50 };

const row = (itemId, errorBase, theoreticalBase = 10) => ({ itemId, errorBase, theoreticalBase, actualBase: theoreticalBase + errorBase });
const cnt = (id, type, createdAt, items) => ({ id, type, createdAt, items });

// 최근 4주 weekly_high: −0.4 · −0.6 · −0.5 · −0.8 vial (설계서 예시)
const WEEKLY4 = [
  cnt('w1', 'weekly_high', kst('2026-11-23', 19), [row('botox', -0.4), row('filler', 0)]),
  cnt('w2', 'weekly_high', kst('2026-11-30', 9), [row('botox', -0.6), row('filler', -1)]),
  cnt('w3', 'weekly_high', kst('2026-12-07', 9), [row('botox', -0.5)]),
  cnt('w4', 'weekly_high', kst('2026-12-14', 9), [row('botox', -0.8), row('filler', 0)]),
];

// ---------- UMD ----------
test('UMD export: module.exports 와 window.ErpCore 양쪽에 노출', () => {
  const names = ['isHighValueItem', 'resolveStockCountType', 'buildWeeklyErrorSeries', 'buildWeeklyHighSeriesByItem',
    'mergeWeeklyHighSeries', 'lastWeeklySpotInfo'];
  for (const k of names) assert.equal(typeof C[k], 'function', k);
  const src = fs.readFileSync(new URL('../../erp-core.js', import.meta.url), 'utf8');
  const win = {};
  vm.runInNewContext(src, { window: win, globalThis: win });
  for (const k of names) assert.equal(typeof win.ErpCore[k], 'function', 'window.ErpCore.' + k);
  // 기존 함수는 그대로
  assert.equal(C.stockCountTypeOf([BOTOX], 100), 'weekly_high');
  assert.equal(typeof win.ErpCore.evalTrend, 'function');
});

// ---------- 판정 기준 ----------
test('isHighValueItem: itemClass high_value 이고 단종이 아닌 품목만', () => {
  assert.equal(C.isHighValueItem(BOTOX), true);
  assert.equal(C.isHighValueItem({ ...BOTOX, discontinued: true }), false);
  assert.equal(C.isHighValueItem(GAUZE), false);
  assert.equal(C.isHighValueItem({ id: 'x', name: '등급 없음' }), false);
  assert.equal(C.isHighValueItem(null), false);
});

test('resolveStockCountType: 💎 모드면 weekly_high, 아니면 자동(monthly_all|spot) — 자동 weekly_high 는 spot 으로', () => {
  assert.equal(C.resolveStockCountType('weekly_high', [BOTOX], 100), 'weekly_high');
  assert.equal(C.resolveStockCountType('weekly_high', [BOTOX, FILLER], 2), 'weekly_high'); // 고가 품목뿐이라도 80%↑여도 모드 우선
  assert.equal(C.resolveStockCountType('', [BOTOX], 100), 'spot'); // 예전 자동 판정은 weekly_high → 명시적으로만
  assert.equal(C.resolveStockCountType('', [BOTOX, GAUZE], 100), 'spot');
  assert.equal(C.resolveStockCountType('', [BOTOX, GAUZE], 2), 'monthly_all');
  assert.equal(C.resolveStockCountType(undefined, [GAUZE], 1), 'monthly_all');
});

// ---------- 시계열 ----------
test('buildWeeklyErrorSeries: weekly_high 만 · 최근 8주 · 시간 오름차순 · 같은 주는 합산 · 빠진 주는 건너뛰고 gapWeeks', () => {
  const docs = [
    cnt('old', 'weekly_high', kst('2026-10-12'), [row('botox', -5)]),          // 9주 전 → 창 밖
    cnt('m1', 'monthly_all', kst('2026-12-01'), [row('botox', 3)]),            // 다른 유형 → 제외
    cnt('s1', 'spot', kst('2026-12-08'), [row('botox', -9)]),                  // 다른 유형 → 제외
    cnt('a', 'weekly_high', kst('2026-11-02'), [row('botox', -0.2, 12)]),
    // 11-09 주는 botox 를 안 셈 → 빠짐
    cnt('b', 'weekly_high', kst('2026-11-09'), [row('filler', -1)]),
    cnt('c2', 'weekly_high', kst('2026-11-18', 15), [row('botox', -0.1, 9)]),  // 같은 주 두 번째(늦은 것) — 먼저 넣어도 정렬됨
    cnt('c1', 'weekly_high', kst('2026-11-16', 9), [row('botox', -0.3, 11)]),
    cnt('d', 'weekly_high', kst('2026-12-14'), [row('botox', -0.4)]),
  ];
  deepFreeze(docs);
  const s = C.buildWeeklyErrorSeries(docs, 'botox', { now: NOW });
  assert.deepEqual(s.map(w => [w.week, w.errorBase]), [['2026-11-02', -0.2], ['2026-11-16', -0.4], ['2026-12-14', -0.4]]);
  assert.deepEqual(s[1].countIds, ['c1', 'c2']);
  assert.equal(s[1].countId, 'c2');
  assert.equal(s[1].counts, 2);
  assert.equal(s[1].theoreticalBase, 9);       // 그 주 마지막 실사 값
  assert.equal(s[1].date, '2026-11-18');
  assert.equal(s[1].source, 'weekly_high');
  assert.deepEqual(s.map(w => w.gapWeeks), [0, 1, 3]);
  assert.equal(s[0].from, new Date(Date.parse('2026-11-02T00:00:00+09:00')).toISOString());
  // weeks 옵션: 4주로 좁히면 2026-11-23 이후만
  assert.deepEqual(C.buildWeeklyErrorSeries(docs, 'botox', { now: NOW, weeks: 4 }).map(w => w.week), ['2026-12-14']);
  // types:'all' 이면 다른 유형도 (monthly_all 12-01 + spot 12-08 같은 주)
  const all = C.buildWeeklyErrorSeries(docs, 'botox', { now: NOW, types: 'all' });
  assert.equal(all.find(w => w.week === '2026-12-01')?.errorBase, undefined);
  assert.equal(all.find(w => w.week === '2026-11-30').errorBase, 3);
  assert.equal(all.find(w => w.week === '2026-12-07').errorBase, -9);
  // 없는 품목·빈 입력
  assert.deepEqual(C.buildWeeklyErrorSeries(docs, 'nope', { now: NOW }), []);
  assert.deepEqual(C.buildWeeklyErrorSeries(null, 'botox', { now: NOW }), []);
  assert.deepEqual(C.buildWeeklyErrorSeries(docs, '', { now: NOW }), []);
});

test('buildWeeklyHighSeriesByItem: items 를 주면 고가 품목만, 안 주면 weekly_high 에 나온 품목 전부', () => {
  const docs = deepFreeze(J(WEEKLY4.concat([cnt('m', 'monthly_all', kst('2026-12-15'), [row('gauze', -3)])])));
  const all = C.buildWeeklyHighSeriesByItem(docs, { now: NOW });
  assert.deepEqual(Object.keys(all).sort(), ['botox', 'filler']);
  assert.equal(all.botox.length, 4);
  assert.equal(all.filler.length, 3);
  const onlyBotox = C.buildWeeklyHighSeriesByItem(docs, { now: NOW, items: [BOTOX, { ...FILLER, discontinued: true }, GAUZE] });
  assert.deepEqual(Object.keys(onlyBotox), ['botox']);
});

// ---------- evalTrend 연결 ----------
test('evalTrend: 4주 연속 −0.4·−0.6·−0.5·−0.8 vial → triggered, rule trend, level high, estLossWon = 2.3 × 단가', () => {
  const series = C.buildWeeklyErrorSeries(deepFreeze(J(WEEKLY4)), 'botox', { now: NOW });
  assert.deepEqual(series.map(w => w.errorBase), [-0.4, -0.6, -0.5, -0.8]);
  const r = C.evalTrend(series, { item: BOTOX, unitCost: 200000, settings: null });
  assert.equal(r.triggered, true);
  assert.equal(r.rule, 'trend');
  assert.equal(r.level, 'high');
  assert.equal(r.cumulativeErrorBase, -2.3);
  assert.equal(r.thresholdBase, 2); // max(2 × absCount 1, 5% × 이론 10)
  assert.equal(r.estLossWon, 460000);
  assert.match(r.message, /4주 연속 부족/);
});

test('evalTrend 미발동: 양수 섞임 · 누적 임계 미달 · 표본 3주', () => {
  const mk = (errs) => errs.map((e, i) => ({ week: `w${i}`, errorBase: e, theoreticalBase: 10 }));
  const mixed = C.evalTrend(mk([-0.9, 0.2, -0.8, -0.9]), { item: BOTOX, unitCost: 200000 });
  assert.equal(mixed.triggered, false);
  assert.match(mixed.message, /연속되지 않음/);
  const small = C.evalTrend(mk([-0.2, -0.3, -0.2, -0.4]), { item: BOTOX, unitCost: 200000 });
  assert.equal(small.triggered, false);
  assert.equal(small.cumulativeErrorBase, -1.1);
  const few = C.buildWeeklyErrorSeries(J(WEEKLY4).slice(1), 'botox', { now: NOW });
  assert.equal(few.length, 3);
  const r3 = C.evalTrend(few, { item: BOTOX, unitCost: 200000 });
  assert.equal(r3.triggered, false);
  assert.match(r3.message, /표본 부족\(3\/4주\)/);
});

test('mergeWeeklyHighSeries: weekly_high 표본 ≥ 판정 주수면 교체, 모자라면 예전 시계열 유지 · 입력 불변', () => {
  const base = deepFreeze({ botox: [{ week: '2026-12-14', errorBase: 1 }], gauze: [{ week: '2026-12-14', errorBase: -2 }] });
  const hi = deepFreeze(C.buildWeeklyHighSeriesByItem(J(WEEKLY4), { now: NOW }));
  const m = C.mergeWeeklyHighSeries(base, hi, { settings: null });
  assert.equal(m.botox.length, 4);              // 4주 ≥ 4 → weekly_high
  assert.deepEqual(m.filler, undefined);        // 3주 < 4 → 예전에 없었으면 그대로 없음
  assert.deepEqual(m.gauze, base.gauze);
  assert.notEqual(m.gauze, base.gauze);         // 복사본
  const m6 = C.mergeWeeklyHighSeries(base, hi, { settings: { trend: { weeks: 6 } } });
  assert.equal(m6.botox.length, 1);             // 6주 기준이면 표본 부족 → 예전 값
});

test('buildStockAlertsPlan 파이프라인: 병합한 weekly_high 시계열 → rule trend 알림 + 근거(week·errorBase·theoreticalBase·countId)', () => {
  // 월간 전수(12-01)에서 botox +0.9 가 잡혀 유형 무관 합은 그 주가 양수 → 예전 시계열로는 추세 아님
  const docs = deepFreeze(J(WEEKLY4.concat([cnt('m1', 'monthly_all', kst('2026-12-01', 18), [row('botox', 0.9)])])));
  const before = J(docs);
  const items = [BOTOX, FILLER, GAUZE];
  const inp = C.collectStockAlertInputs({ items, countDocs: docs, windowTxs: [], visits: [], now: NOW, countMaxAgeMs: 0 });
  const planOld = C.buildStockAlertsPlan({ ...inp, existing: [] });
  assert.equal(planOld.upserts.filter(u => u.doc.rule === 'trend').length, 0);
  const hi = C.buildWeeklyHighSeriesByItem(docs, { items, weeks: 8, now: NOW });
  const weeklyByItem = C.mergeWeeklyHighSeries(inp.weeklyByItem, hi, { settings: null });
  const plan = C.buildStockAlertsPlan({ ...inp, weeklyByItem, existing: [] });
  const tr = plan.upserts.filter(u => u.doc.rule === 'trend');
  assert.equal(tr.length, 1);
  const d = tr[0].doc;
  assert.equal(tr[0].op, 'create');
  assert.equal(tr[0].id, 'sa_trend_botox_20261220');
  assert.equal(d.alertKey, 'trend|botox');
  assert.equal(d.level, 'high');
  assert.equal(d.errorBase, -2.3);
  assert.equal(d.estLossWon, 460000);
  assert.equal(d.evidence.countId, 'w4');
  assert.deepEqual(d.evidence.weeks.map(w => [w.week, w.errorBase, w.theoreticalBase, w.countId, w.source]), [
    ['2026-11-23', -0.4, 10, 'w1', 'weekly_high'], ['2026-11-30', -0.6, 10, 'w2', 'weekly_high'],
    ['2026-12-07', -0.5, 10, 'w3', 'weekly_high'], ['2026-12-14', -0.8, 10, 'w4', 'weekly_high']]);
  // 24h 중복 방지: 같은 문서가 있으면 update
  const again = C.buildStockAlertsPlan({ ...inp, weeklyByItem, existing: [{ id: tr[0].id, ...d, createdAt: NOW }], now: Date.parse(NOW) + 3600e3 });
  const tr2 = again.upserts.filter(u => u.doc.rule === 'trend')[0];
  assert.equal(tr2.op, 'update');
  assert.equal(tr2.id, tr[0].id);
  assert.equal(tr2.doc.hits, 2);
  assert.deepEqual(J(docs), before); // 입력 불변
});

test('lastWeeklySpotInfo: 품목 lastWeeklySpotAt · stockCounts weekly_high 중 최근, 7일 지나면 due · 없으면 미실시', () => {
  const none = C.lastWeeklySpotInfo([BOTOX, GAUZE], [], NOW);
  assert.deepEqual(none, { at: null, date: null, daysAgo: null, due: true, countId: null });
  const items = deepFreeze([{ ...BOTOX, lastWeeklySpotAt: kst('2026-12-14', 10), lastWeeklySpotId: 'w4' },
    { ...GAUZE, lastWeeklySpotAt: kst('2026-12-19') } /* 고가 아님 → 무시 */]);
  const a = C.lastWeeklySpotInfo(items, [], NOW);
  assert.equal(a.date, '2026-12-14');
  assert.equal(a.daysAgo, 6);
  assert.equal(a.due, false);
  assert.equal(a.countId, 'w4');
  const docs = deepFreeze([cnt('s', 'spot', kst('2026-12-19'), []), cnt('w5', 'weekly_high', kst('2026-12-12'), [])]);
  assert.equal(C.lastWeeklySpotInfo(items, docs, NOW).countId, 'w4'); // 12-14 가 더 최근
  const old = C.lastWeeklySpotInfo([], [cnt('w0', 'weekly_high', kst('2026-12-13'), [])], NOW);
  assert.equal(old.daysAgo, 7);
  assert.equal(old.due, true);
  assert.equal(old.countId, 'w0');
});

// ───────── 통합앱(staff.html) — 실제 인라인 소스를 vm + 가짜 Firestore 로 실행 ─────────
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
  const log = { commits: 0, writes: [] };
  let seq = 0;
  const deny = (col) => { if (denyCols.includes(col)) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }); };
  const mk = (col, id) => {
    const r = { col, id: id || ('auto' + (++seq)) };
    r.key = col + '/' + r.id;
    r.get = async () => snap(r);
    r.set = async (d) => { deny(col); docs[r.key] = structuredClone(d); };
    return r;
  };
  const snap = (r) => ({ id: r.id, exists: r.key in docs, data: () => structuredClone(docs[r.key]) });
  const query = (col, filters = [], lim = Infinity) => ({
    where: (f, op, v) => query(col, filters.concat([[f, op, v]]), lim),
    orderBy: () => query(col, filters, lim),
    limit: (n) => query(col, filters, n),
    async get() {
      deny(col);
      const out = Object.entries(docs).filter(([k]) => k.startsWith(col + '/'))
        .filter(([, d]) => filters.every(([f, op, v]) => op === '>' ? d[f] > v : op === '>=' ? d[f] >= v : d[f] === v))
        .slice(0, lim).map(([k, d]) => ({ id: k.slice(col.length + 1), data: () => structuredClone(d) }));
      return { docs: out, size: out.length };
    },
  });
  const db = {
    collection: (col) => ({ doc: (id) => mk(col, id), ...query(col) }),
    async runTransaction(fn) {
      const ops = [];
      const t = {
        async get(r) { if (ops.length) throw new Error('read after write'); deny(r.col); return snap(r); },
        set(r, d) { ops.push(['set', r, d]); },
        update(r, d) { ops.push(['update', r, d]); },
        delete(r) { ops.push(['delete', r]); },
      };
      const res = await fn(t);
      for (const [, r] of ops) deny(r.col);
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

// 실사 블록(📏 ERP 3-2 ~ 🚨 3-3 앞) + 알림 블록(🚨 3-3 ~ initInventoryTab 앞)을 통째로 올린다.
function loadUi({ docs, email = 'clinic.lumi@gmail.com', denyCols = [] } = {}) {
  const fake = makeDb(docs, { denyCols });
  const store = {};
  const alerts = [], confirms = [];
  const ctx = {
    console: { log() {}, info() {}, warn() {}, error() {} },
    ErpCore: C, window: { ErpCore: C }, db: fake.db,
    firebase: { auth: () => ({ currentUser: { email } }) },
    auth: { currentUser: { email } },
    currentUser: { id: 'u1', name: '김간호', role: 'nurse', email },
    isAdminHigh: false,
    _isCostAdminUser: () => email === 'clinic.lumi@gmail.com',
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    document: { getElementById: () => null },
    setTimeout: () => 1, clearTimeout: () => {},
    alert: (m) => alerts.push(m),
    _uiConfirm: async (m) => { confirms.push(m); return true; },
    updateInvProgress() {}, renderInvAuditList() {}, renderLowStockAlert() {},
    showTopHome() {}, _homeSyncSections() {},
    async loadInventoryForStaff() { ctx.invItems = Object.entries(fake.docs).filter(([k]) => k.startsWith('inventory/')).map(([k, d]) => ({ id: k.slice(10), ...structuredClone(d) })); },
    async _ensureInvItems() { return ctx.invItems; },
    async loadLastWeekAudits() {},
    _erpSettings: null,
    async loadErpSettings() { ctx._erpSettings = C.normalizeErpSettings(null); return ctx._erpSettings; },
    _esc: (s) => String(s == null ? '' : s),
    INV_CATEGORIES: {}, currentInvCat: '',
  };
  vm.createContext(ctx);
  const a = SRC.indexOf('        // ===== 📏 ERP 3-2 실사 v2');
  const b = SRC.indexOf('        async function initInventoryTab(){');
  assert.ok(a > 0 && b > a, '실사·알림 블록 위치');
  const code = 'var auditInputs={}; var invItems=[];\n' + SRC.slice(a, b).replace(/^(\s*)(?:const|let) /gm, '$1var ')
    + '\n' + ['_erpPlain', '_reqMyEmail'].map(n => extractFunction(SRC, n)).join('\n');
  vm.runInContext(code, ctx);
  return { ctx, fake, store, alerts, confirms };
}

const INV = (extra = {}) => ({
  'inventory/botox': { name: '보톡스 100U', itemClass: 'high_value', baseUnit: 'vial', unit: 'vial', unitPrice: 200000,
    currentStock: 10, locations: { '5층-처치실': 10 }, updatedAt: '2026-12-10T01:00:00.000Z' },
  'inventory/gauze': { name: '거즈', itemClass: 'consumable', unit: '개', unitPrice: 50, currentStock: 200, locations: { '5층-처치실': 200 } },
  ...extra,
});

test('통합앱 💎 주간 고가 스팟 제출: stockCounts.type weekly_high · 고가 품목만 정산 · 다른 입력은 남김 · lastWeeklySpotAt', async () => {
  const { ctx, fake, store, alerts, confirms } = loadUi({ docs: INV(), email: 'kim@lumi.local' });
  await ctx.loadInventoryForStaff();
  ctx.onInvInputLive('gauze', '5층-처치실', '190');
  ctx.toggleScWeeklyMode(true);
  assert.equal(ctx._scWeeklyMode, true);
  assert.equal(ctx._scCurrentType(), 'weekly_high');
  ctx.onInvInputLive('botox', '5층-처치실', '9.2');
  const countId = ctx._scEnsureCountId();
  await ctx.submitInventoryAudit();
  assert.match(confirms[0], /💎 주간 고가 스팟 실사/);
  assert.match(confirms[0], /다른 품목 1개 입력은 남겨 둡니다/);
  assert.match(alerts[0], /실사 제출 완료 \(💎 주간 고가 스팟 실사\)/);
  const sc = fake.docs['stockCounts/' + countId];
  assert.equal(sc.type, 'weekly_high');
  assert.equal(sc.status, 'done');
  assert.equal(sc.byEmail, 'kim@lumi.local');
  assert.deepEqual(sc.items.map(x => [x.itemId, x.errorBase]), [['botox', -0.8]]);
  const inv = fake.docs['inventory/botox'];
  assert.equal(inv.currentStock, 9.2);
  assert.equal(inv.lastStockCountType, 'weekly_high');
  assert.equal(inv.lastWeeklySpotId, countId);
  assert.equal(inv.lastWeeklySpotAt, sc.createdAt);
  assert.equal(fake.docs['inventory/gauze'].currentStock, 200); // 거즈는 제출 안 됨
  assert.equal(fake.docs['inventory/gauze'].lastWeeklySpotAt, undefined);
  assert.deepEqual(J(ctx.auditInputs), { gauze: { '5층-처치실': 190 } });
  assert.notEqual(ctx._scCountId, countId); // 남은 입력은 새 countId 로 임시저장
  assert.deepEqual(JSON.parse(store.lumi_stock_count_draft_v1).inputs, { gauze: { '5층-처치실': 190 } });
  assert.equal(ctx._scLastWeekly.daysAgo, 0);
  // 토글을 끄면 남은 거즈는 수시 점검으로 제출
  ctx.toggleScWeeklyMode(false);
  assert.equal(ctx._scCurrentType(), 'spot');
  const id2 = ctx._scEnsureCountId();
  await ctx.submitInventoryAudit();
  assert.equal(fake.docs['stockCounts/' + id2].type, 'spot');
  assert.equal(fake.docs['inventory/gauze'].currentStock, 190);
  assert.deepEqual(J(ctx.auditInputs), {});
});

test('통합앱 💎 모드에서 고가 품목 입력이 없으면 제출하지 않음', async () => {
  const { ctx, fake, alerts } = loadUi({ docs: INV() });
  await ctx.loadInventoryForStaff();
  ctx.onInvInputLive('gauze', '5층-처치실', '190');
  ctx.toggleScWeeklyMode(true);
  await ctx.submitInventoryAudit();
  assert.match(alerts[0], /고가 품목\(high_value\) 입력이 없습니다/);
  assert.equal(fake.log.commits, 0);
  assert.deepEqual(J(ctx.auditInputs), { gauze: { '5층-처치실': 190 } });
});

test('통합앱 제출 → _saGenerate: 지난 3주 weekly_high + 이번 제출 → stockAlerts rule trend 생성(근거 시계열)', async () => {
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const prev = {};
  [[-3, -0.4], [-2, -0.6], [-1, -0.5]].forEach(([w, e], i) => {
    prev['stockCounts/wk' + i] = { type: 'weekly_high', status: 'done', createdAt: iso(now + w * 7 * DAY), byEmail: 'kim@lumi.local',
      items: [{ itemId: 'botox', itemName: '보톡스 100U', errorBase: e, theoreticalBase: 10, actualBase: 10 + e }] };
  });
  // 같은 주에 월간 전수가 +0.9 를 잡아 유형 무관 합으로는 추세가 끊기는 상황 → weekly_high 시계열이 우선
  prev['stockCounts/mon'] = { type: 'monthly_all', status: 'done', createdAt: iso(now - 2 * 7 * DAY + 3600e3), items: [{ itemId: 'botox', errorBase: 0.9, theoreticalBase: 10, actualBase: 10.9 }] };
  const { ctx, fake } = loadUi({ docs: INV(prev) });
  await ctx.loadInventoryForStaff();
  ctx.toggleScWeeklyMode(true);
  ctx.onInvInputLive('botox', '5층-처치실', '9.2');
  await ctx.submitInventoryAudit();
  // 제출 후 백그라운드 생성이 끝날 때까지 기다린다
  for (let i = 0; i < 50 && !Object.keys(fake.docs).some(k => k.startsWith('stockAlerts/')); i++) await new Promise(r => setImmediate(r));
  const alertsDocs = Object.entries(fake.docs).filter(([k]) => k.startsWith('stockAlerts/')).map(([, d]) => d);
  const tr = alertsDocs.find(d => d.rule === 'trend');
  assert.ok(tr, 'trend 알림 생성');
  assert.equal(tr.itemId, 'botox');
  assert.equal(tr.level, 'high');
  assert.equal(tr.errorBase, -2.3);
  assert.equal(tr.estLossWon, 460000);
  assert.equal(tr.evidence.weeks.length, 4);
  assert.ok(tr.evidence.weeks.every(w => w.source === 'weekly_high'));
  assert.equal(tr.evidence.weeks[3].errorBase, -0.8);
  const sc = Object.entries(fake.docs).find(([k, d]) => k.startsWith('stockCounts/') && d.type === 'weekly_high' && d.items[0].errorBase === -0.8);
  assert.ok(sc);
  assert.equal(tr.evidence.countId, sc[0].slice('stockCounts/'.length));
});

test('통합앱: stockAlerts 규칙 미배포여도 실사 정산(stockCounts)은 먼저 성공', async () => {
  const { ctx, fake, alerts } = loadUi({ docs: INV(), denyCols: ['stockAlerts'] });
  await ctx.loadInventoryForStaff();
  ctx.toggleScWeeklyMode(true);
  ctx.onInvInputLive('botox', '5층-처치실', '9');
  await ctx.submitInventoryAudit();
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  assert.match(alerts[0], /실사 제출 완료/);
  assert.equal(alerts.length, 1);
  assert.ok(Object.values(fake.docs).some(d => d.type === 'weekly_high'));
  assert.equal(fake.docs['inventory/botox'].currentStock, 9);
  assert.ok(!Object.keys(fake.docs).some(k => k.startsWith('stockAlerts/')));
});

test('통합앱 직전 주간 스팟일: 일반 직원은 품목 lastWeeklySpotAt 만으로, 고가 0건이면 빈 목록 안내 문구', async () => {
  const at = new Date(Date.now() - 3 * DAY).toISOString();
  const { ctx } = loadUi({ docs: INV({ 'inventory/botox': { ...INV()['inventory/botox'], lastWeeklySpotAt: at } }), email: 'staff@lumi.kr' });
  await ctx.loadInventoryForStaff();
  const info = await ctx._scLoadLastWeekly();
  assert.equal(info.daysAgo, 3);
  assert.equal(info.due, false);
  assert.match(SRC, /ERP 품목 메타 정리 \(관리자\)<\/b>로 보톡스·필러·고가 주사제의 등급을 먼저 지정/);
  assert.match(SRC, /주 1회 — 토요일 마감 후 또는 월요일 오전, 고가 품목만 10분 실사/);
});

test('staff.html 배선: 홈 💎 카드 · 모드 배지 마운트 · 목록 필터 · erp-core 캐시 버전', () => {
  assert.match(SRC, /\{act:'weeklyHigh',label:'주간 고가 실사',icon:'💎'/);
  assert.match(SRC, /weeklyHigh:\(\)=>showInvListWeeklyHigh\(\)/);
  assert.match(SRC, /<div id="scModeBar"/);
  assert.match(SRC, /if\(_scWeeklyMode\)\{\s*items=items\.filter\(_scIsHigh\);/);
  assert.match(SRC, /<script src="erp-core\.js\?v=20261220f"><\/script>/);
  const gen = extractFunction(SRC, '_saGenerate');
  assert.match(gen, /buildWeeklyHighSeriesByItem\(counts, \{items:invItems\|\|\[\], weeks:8, now\}\)/);
  assert.match(gen, /mergeWeeklyHighSeries\(inp\.weeklyByItem, hi/);
});
