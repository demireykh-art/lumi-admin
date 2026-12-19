// ERP 4-2 — 📊 경영 대시보드 화면 헬퍼(erp-roi.js) + 탭 하네스(erp-dashboard-tab.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const R = require('../../erp-roi.js');
const C = require('../../erp-core.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// KST 기준 시각 만들기
const kst = (ymd, hh = 12) => Date.parse(`${ymd}T${String(hh).padStart(2, '0')}:00:00+09:00`);

function row(key, o) {
  return Object.assign({ key, procName: key, category: '기타', count: 3, revenue: 0, materialCost: 0, equipCost: 0, hygieneCost: 0,
    cost: 0, margin: 0, marginPct: null, doctorHourlyMargin: null, lowSample: false }, o);
}

// ── 1) 기간 ──
test('dashboardPeriod: 이번 달·지난 달·최근 30/90일 (KST 경계)', () => {
  const now = kst('2026-12-20');
  assert.deepEqual(pick(R.dashboardPeriod('this_month', now)), { from: '2026-12-01', to: '2026-12-20', days: 20 });
  assert.deepEqual(pick(R.dashboardPeriod('last_month', now)), { from: '2026-11-01', to: '2026-11-30', days: 30 });
  assert.deepEqual(pick(R.dashboardPeriod('last_30', now)), { from: '2026-11-21', to: '2026-12-20', days: 30 });
  assert.deepEqual(pick(R.dashboardPeriod('last_90', now)), { from: '2026-09-22', to: '2026-12-20', days: 90 });
  // 1월의 지난 달 = 전년 12월
  assert.deepEqual(pick(R.dashboardPeriod('last_month', kst('2027-01-05'))), { from: '2026-12-01', to: '2026-12-31', days: 31 });
  // UTC 로는 아직 11/30 이지만 KST 로는 12/01 00:30 → 이번 달 = 12월
  const edge = Date.parse('2026-11-30T15:30:00Z');
  assert.deepEqual(pick(R.dashboardPeriod('this_month', edge)), { from: '2026-12-01', to: '2026-12-01', days: 1 });
  // 모르는 kind → 이번 달
  assert.equal(R.dashboardPeriod('???', now).kind, 'this_month');
});
function pick(p) { return { from: p.from, to: p.to, days: p.days }; }

test('dashboardPeriod: 사용자 지정 — 경계 포함·역전 맞바꿈·형식 오류 방어 + 조회 경계', () => {
  const now = kst('2026-12-20');
  const c = R.dashboardPeriod('custom', now, { from: '2026-12-05', to: '2026-12-10' });
  assert.deepEqual(pick(c), { from: '2026-12-05', to: '2026-12-10', days: 6 });
  const sw = R.dashboardPeriod('custom', now, { from: '2026-12-10', to: '2026-12-05' });
  assert.equal(sw.swapped, true);
  assert.deepEqual(pick(sw), { from: '2026-12-05', to: '2026-12-10', days: 6 });
  const one = R.dashboardPeriod('custom', now, { from: '2026-12-07', to: '' });
  assert.deepEqual(pick(one), { from: '2026-12-07', to: '2026-12-07', days: 1 });
  const bad = R.dashboardPeriod('custom', now, { from: '2026-02-30', to: '2026-12-01' });
  assert.equal(bad.error, 'INVALID_RANGE');
  assert.equal(bad.kind, 'this_month');
  assert.equal(R.dashboardPeriod('custom', now, {}).error, 'INVALID_RANGE');
  // 조회 경계: KST 12/05 00:00 = UTC 12/04 15:00, 끝은 to 다음날 + 여유 1일 시작 전
  const b = R.periodQueryBounds(c, 1);
  assert.equal(b.fromYmd, '2026-12-05');
  assert.equal(b.toYmd, '2026-12-10');
  assert.equal(b.fromIso, '2026-12-04T15:00:00.000Z');
  assert.equal(b.toIsoExclusive, '2026-12-11T15:00:00.000Z');
  assert.equal(R.periodQueryBounds(c, 0).toIsoExclusive, '2026-12-10T15:00:00.000Z');
});

// ── 2) 정렬 ──
test('sortRoiRows / nextSort: 기본 총 순마진 내림차순 · 컬럼 토글 · null 은 항상 아래', () => {
  const rows = [
    row('a', { procName: '나', margin: 100, marginPct: 10, doctorHourlyMargin: null }),
    row('b', { procName: '가', margin: 300, marginPct: null, doctorHourlyMargin: 5000 }),
    row('c', { procName: '다', margin: -50, marginPct: -5, doctorHourlyMargin: 9000 })
  ];
  const frozen = JSON.stringify(rows);
  assert.deepEqual(R.sortRoiRows(rows).map(r => r.key), ['b', 'a', 'c']);
  assert.deepEqual(R.sortRoiRows(rows, R.DEFAULT_SORT).map(r => r.key), ['b', 'a', 'c']);
  assert.equal(JSON.stringify(rows), frozen, '입력 불변');

  let s = R.nextSort(R.DEFAULT_SORT, 'marginPct');
  assert.deepEqual(s, { key: 'marginPct', dir: 'desc' });
  assert.deepEqual(R.sortRoiRows(rows, s).map(r => r.key), ['a', 'c', 'b']);   // null(b) 아래
  s = R.nextSort(s, 'marginPct');
  assert.deepEqual(s, { key: 'marginPct', dir: 'asc' });
  assert.deepEqual(R.sortRoiRows(rows, s).map(r => r.key), ['c', 'a', 'b']);   // 오름차순에도 null 아래
  assert.equal(R.sortArrow(s, 'marginPct'), '▲');
  assert.equal(R.sortArrow(R.nextSort(s, 'marginPct'), 'marginPct'), '▼');
  assert.equal(R.sortArrow(s, 'count'), '');

  const byName = R.nextSort(s, 'procName');
  assert.deepEqual(byName, { key: 'procName', dir: 'asc' });
  assert.deepEqual(R.sortRoiRows(rows, byName).map(r => r.procName), ['가', '나', '다']);
  assert.deepEqual(R.sortRoiRows(rows, { key: 'doctorHourlyMargin', dir: 'desc' }).map(r => r.key), ['c', 'b', 'a']);
  // 11개 컬럼 순서
  assert.deepEqual(R.ROI_COLUMNS.map(c => c.label),
    ['시술', '건수', '건당매출', '건당실원가', '건당순마진', '마진율', '소요분', '시간당 마진', '원장1h 마진', 'ROI배수', '표본']);
});

// ── 3) Top 칩 ──
test('roiTopChips: 고마진 효자 Top5 · 원장 시간당 Top5 · 저마진/원가율 주의', () => {
  const rows = [];
  for (let i = 1; i <= 7; i++) rows.push(row('p' + i, { revenue: 100000 * i, materialCost: 10000 * i, cost: 20000 * i, margin: 80000 * i, marginPct: 80, doctorHourlyMargin: i === 3 ? null : 1000 * (8 - i) }));
  rows.push(row('low', { revenue: 100000, materialCost: 20000, cost: 80000, margin: 20000, marginPct: 20, doctorHourlyMargin: 100 }));
  rows.push(row('mat', { revenue: 100000, materialCost: 45000, cost: 50000, margin: 50000, marginPct: 50 }));
  rows.push(row('loss', { revenue: 0, materialCost: 5000, cost: 6000, margin: -6000, marginPct: null }));
  rows.push(row('zero', { count: 0, revenue: 0, cost: 0, margin: 0 }));
  const chips = R.roiTopChips(rows);
  assert.deepEqual(chips.topMargin.map(x => x.key), ['p7', 'p6', 'p5', 'p4', 'p3']);
  assert.equal(chips.topMargin[0].value, 560000);
  assert.deepEqual(chips.topDoctorHourly.map(x => x.key), ['p1', 'p2', 'p4', 'p5', 'p6']);   // p3 null 제외
  assert.deepEqual(chips.caution.map(x => x.key), ['loss', 'low', 'mat']);
  assert.match(chips.caution[1].reasons[0], /마진율 20%/);
  assert.match(chips.caution[2].reasons[0], /재료 원가율 45%/);
  assert.equal(chips.caution[0].reasons[0], '매출 0 · 원가만 발생');
  assert.equal(R.materialPctOf(rows[0]), 10);
  // 빈 입력
  const empty = R.roiTopChips(undefined);
  assert.deepEqual([empty.topMargin, empty.topDoctorHourly, empty.caution], [[], [], []]);
});

// ── 4) 카테고리 소계 · 포맷 ──
test('formatCategorySubtotal / buildRoiTable / 금액·비율 포맷', () => {
  assert.equal(R.fmtWon(1234567), '1,234,567원');
  assert.equal(R.fmtWon(-1500.4), '−1,500원');
  assert.equal(R.fmtWon(null), '—');
  assert.equal(R.fmtPct(33.333), '33.3%');
  assert.equal(R.fmtPct(-5), '−5.0%');
  assert.equal(R.fmtPct(null), '—');
  assert.equal(R.fmtMult(2.5), '2.50×');
  assert.equal(R.fmtMin(0), '—');
  assert.equal(R.fmtCell({ lowSample: true, count: 2 }, R.ROI_COLUMNS[10]), '표본 부족(<3)');
  assert.equal(R.fmtCell({ lowSample: false, count: 4 }, R.ROI_COLUMNS[10]), '4건');

  const sub = R.formatCategorySubtotal({ category: '주름·볼륨', count: 4, revenue: 600000, cost: 150000, margin: 450000, procedures: 2, marginPct: 75 });
  assert.equal(sub.label, '주름·볼륨 합계 (2종)');
  assert.equal(sub.revenueText, '600,000원');
  assert.equal(sub.marginPctText, '75.0%');
  assert.equal(sub.revenuePerCaseText, '150,000원');
  assert.equal(sub.roiMultipleText, '4.00×');
  assert.equal(R.formatCategorySubtotal({}).marginPctText, '—');

  const result = {
    rows: [
      row('a', { category: 'A', margin: 100, revenue: 1000, cost: 900, count: 1 }),
      row('b', { category: 'B', margin: 500, revenue: 2000, cost: 1500, count: 2 }),
      row('c', { category: 'A', margin: 300, revenue: 1000, cost: 700, count: 1 })
    ],
    categories: [
      { category: 'B', count: 2, revenue: 2000, cost: 1500, margin: 500, procedures: 1, marginPct: 25 },
      { category: 'A', count: 2, revenue: 2000, cost: 1600, margin: 400, procedures: 2, marginPct: 20 }
    ]
  };
  const flat = R.buildRoiTable(result, {});
  assert.deepEqual(flat.map(x => x.row.key), ['b', 'c', 'a']);
  const grouped = R.buildRoiTable(result, { groupByCategory: true });
  assert.deepEqual(grouped.map(x => x.kind === 'category' ? '#' + x.category : x.row.key), ['#B', 'b', '#A', 'c', 'a']);
  // 칩 필터 중이면 보이는 행으로 소계를 다시 합산
  const filtered = R.buildRoiTable(result, { groupByCategory: true, onlyKeys: ['a'] });
  assert.deepEqual(filtered.map(x => x.kind === 'category' ? '#' + x.category : x.row.key), ['#A', 'a']);
  assert.equal(filtered[0].margin, 100);
  assert.equal(filtered[0].label, 'A 합계 (1종)');
});

// ── 5) 권한 게이트 · 빈 데이터 ──
test('canViewDashboard(isStockAdmin 기준) · 빈 입력에서 예외 없음', () => {
  assert.equal(R.canViewDashboard({ email: 'clinic.lumi@gmail.com' }, {}), true);       // 원가 관리자 기본
  assert.equal(R.canViewDashboard({ email: 'x@y.com', isAdminHigh: true }, {}), true);
  assert.equal(R.canViewDashboard({ email: 'Nurse@Lumi.com' }, { visibleAlert: ['nurse@lumi.com'] }), true);
  assert.equal(R.canViewDashboard({ email: 'staff@lumi.com' }, {}), false);
  assert.equal(R.canViewDashboard(null, null), false);
  for (const em of ['clinic.lumi@gmail.com', 'staff@lumi.com']) {
    assert.equal(R.canViewDashboard({ email: em }, {}), C.isStockAdmin({ email: em }, {}));
  }

  const res = R.computeProcedureRoi([], [], {}, {}, { from: '2026-12-01', to: '2026-12-20' }, {});
  const s = R.dashboardSummary(res);
  assert.equal(s.empty, true);
  assert.equal(s.revenue, 0);
  assert.equal(s.materialPct, null);
  assert.equal(R.dashboardSummary(null).empty, true);
  assert.deepEqual(R.buildRoiTable(null, { groupByCategory: true }), []);
  assert.deepEqual(R.voucherRefsOf(null), []);
  assert.deepEqual(R.buildRoiProcedures(null, null), {});
  const d = R.buildRoiDetail('nope', {});
  assert.equal(d.found, false);
  assert.equal(d.count, 0);
});

// ── 수가표 합본 · 상세 분해 ──
test('buildRoiProcedures + dashboardSummary + buildRoiDetail(매출 구성·원가·BOM)', () => {
  const fee = [{ name: '주름·볼륨', treatments: [{ name: '보톡스', variants: [{ id: 'p_botox', label: '이마', price: 10, procMin: 10 }] }] },
    { name: '색소', treatments: [{ name: '레이저 토닝', variants: [{ id: 'p_toning', label: '레이저 토닝', price: 6, procMin: 15 }] }] }];
  const docs = [{ id: 'p_botox', recipe: [{ itemId: 'botox', qty: 30, unit: 'U' }], doctorInvolved: true, name: '다른 이름' },
    { id: 'p_toning', recipe: [{ itemId: 'gone', qty: 1, unit: '개' }], equipCostPerUse: 2000 }];
  const procs = R.buildRoiProcedures(fee, docs);
  assert.equal(procs.p_botox.name, '보톡스 · 이마');        // 수가표 명칭 우선
  assert.equal(procs.p_botox.category, '주름·볼륨');
  assert.equal(procs.p_botox.price, 100000);
  assert.equal(procs.p_botox.procMin, 10);
  assert.equal(procs.p_botox.recipe.length, 1);
  assert.equal(procs.p_toning.equipCostPerUse, 2000);

  const inventory = { botox: { id: 'botox', name: '보톡스 100U', baseUnit: '개', contentQty: 100, contentUnit: 'U', unitPrice: 18000 } };
  const visits = [
    { id: 'v1', date: '2026-12-03', consultSection: { confirmedOrders: [
      { orderId: 'o1', procId: 'p_botox', price: 100000, payMethod: 'card' },
      { orderId: 'o2', procId: 'p_toning', price: 60000 }] },
      staffSection: { prepCards: [{ cardId: 'c1', orderId: 'o1' }] } },
    { id: 'v2', date: '2026-12-04', consultSection: { confirmedOrders: [
      { orderId: 'o3', procId: 'p_botox', voucherConsumed: true, voucherRef: 'vc1' },
      { orderId: 'o4', procId: 'p_botox', voucherConsumed: true, voucherRef: 'va1', voucherAmountUsed: 70000 }] },
      staffSection: { prepCards: [] } },
    { id: 'v3', date: '2026-11-30', consultSection: { confirmedOrders: [{ orderId: 'o9', procId: 'p_botox', price: 999999 }] } }
  ];
  assert.deepEqual(R.voucherRefsOf(visits), ['vc1', 'va1']);
  const vouchers = [{ id: 'vc1', type: 'sessions', price: 300000, totalSessions: 5 }, { id: 'va1', type: 'amount', totalAmount: 500000 }];
  const txs = [
    { id: 't1', type: 'procedure_use', cardId: 'c1', itemId: 'botox', qty: -0.3, unitCost: 18000 },
    { id: 't2', type: 'adjust', cardId: 'c1', itemId: 'botox', qty: 0.1, unitCost: 18000 }
  ];
  const period = { from: '2026-12-01', to: '2026-12-31' };
  const opts = { inventory, vouchers, settings: {} };
  const res = R.computeProcedureRoi(visits, txs, procs, {}, period, opts);
  const s = R.dashboardSummary(res);
  assert.equal(s.revenue, 100000 + 60000 + 60000 + 70000);
  assert.equal(s.caseCount, 4);
  assert.equal(s.procedureCount, 2);
  assert.equal(s.hygieneCost, 4000);
  assert.equal(s.equipCost, 2000);
  assert.equal(s.equipHygieneCost, 6000);

  const botoxRow = res.rows.find(r => r.procId === 'p_botox');
  const d = R.buildRoiDetail(botoxRow.key, { visits, txs, procedures: procs, erpEquipment: {}, period, opts, row: botoxRow });
  assert.equal(d.found, true);
  assert.equal(d.count, 3);
  const mix = Object.fromEntries(d.revenueMix.map(m => [m.key, m.amount]));
  assert.deepEqual(mix, { cash: 0, card: 100000, single_unknown: 0, voucher_session: 60000, voucher_sv: 0, voucher_amount: 70000 });
  // 실차감: 0.3 − 0.1 = 0.2개 × 18,000 = 3,600 / 나머지 2건은 표준(0.3개 × 18,000 = 5,400)
  assert.equal(d.material.actualTotal, 3600);
  assert.equal(d.material.actualCases, 1);
  assert.equal(d.material.fallbackCases, 2);
  assert.equal(d.material.standardPerCase, 5400);
  assert.equal(d.material.standardTotal, 10800);
  assert.equal(d.material.actualTotal + d.material.standardTotal, botoxRow.materialCost);
  assert.equal(d.material.source, 'mixed');
  assert.equal(d.material.actualItems[0].qtyBase, 0.2);
  assert.equal(d.hygiene.total, 3000);
  assert.equal(d.bom.length, 1);
  assert.equal(d.bom[0].baseQty, 0.3);
  assert.equal(d.bom[0].cost, 5400);

  const tonRow = res.rows.find(r => r.procId === 'p_toning');
  const dt = R.buildRoiDetail(tonRow.key, { visits, txs, procedures: procs, erpEquipment: {}, period, opts, row: tonRow });
  assert.equal(dt.bom[0].error, 'NOITEM');
  assert.equal(dt.revenueMix.find(m => m.key === 'single_unknown').amount, 60000);
  assert.equal(dt.equipment.total, 2000);
});

// ── 6) staff.html 연결 ──
test('staff.html: erp-roi.js 태그(erp-core.js·equipment.js 다음) · #tab-erpDashboard · 홈 카드 · 라우터', () => {
  const html = fs.readFileSync(path.join(ROOT, 'staff.html'), 'utf8');
  const iEquip = html.indexOf('<script src="equipment.js');
  const iCore = html.indexOf('<script src="erp-core.js');
  const iRoi = html.indexOf('<script src="erp-roi.js?v=20261220g"></script>');
  const iTab = html.indexOf('<script src="erp-dashboard-tab.js');
  assert.ok(iEquip > 0 && iCore > 0 && iRoi > 0 && iTab > 0);
  assert.ok(iRoi > iEquip && iRoi > iCore, 'erp-roi.js 는 equipment.js·erp-core.js 뒤');
  assert.ok(iTab > iRoi, '탭 스크립트는 erp-roi.js 뒤');
  assert.match(html, /<div class="tab-content" id="tab-erpDashboard">/);
  assert.match(html, /id="topHomeErpDashBtn"[^>]*style="display:none"[^>]*onclick="showTop\('erpDashboard'\)"/);
  assert.match(html, /view==='erpDashboard'[\s\S]{0,80}ErpDashTab\.init/);
  assert.match(html, /getElementById\('topHomeErpDashBtn'\);\s*if\(d\) d\.style\.display=ok\?'flex':'none'/);
  for (const id of ['erpDashPeriod', 'erpDashSummary', 'erpDashStatus', 'erpDashSubTabs', 'erpDashBody']) assert.ok(html.includes(`id="${id}"`), id);
  // 탭 스크립트는 alert/confirm 을 쓰지 않는다
  const tab = fs.readFileSync(path.join(ROOT, 'erp-dashboard-tab.js'), 'utf8');
  assert.doesNotMatch(tab, /\b(alert|confirm|prompt)\s*\(/);
});

// ── 탭 하네스: 권한 없으면 읽지 않음 · 읽기 거부·빈 데이터에서도 그려짐 ──
function makeHarness({ allowed, deny = [], visits = [] }) {
  const els = {};
  const el = id => els[id] || (els[id] = { id, innerHTML: '', textContent: '', style: {}, value: '' });
  const calls = [];
  const denied = () => Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
  const snap = list => ({ docs: list.map(x => ({ id: x.id, data: () => x })) });
  function coll(name) {
    const q = {
      where() { return q; },
      async get() { calls.push(name); if (deny.includes(name)) throw denied(); return snap(name === 'visits' ? visits : []); },
      doc(id) { return { async get() { calls.push(name + '/' + id); if (deny.includes(name)) throw denied(); return { exists: false, data: () => ({}) }; } }; }
    };
    return q;
  }
  const ctx = {
    console: { warn() {}, log() {}, info() {} },
    document: { getElementById: el, createElement: () => ({ style: {}, remove() {} }), body: { appendChild() {} } },
    db: { collection: coll },
    _isStockAdminUser: () => allowed,
    loadErpSettings: async () => ({}),
    _ensureInvItems: async () => [],
    ensureFeeData: async () => [],
    Date, Promise, JSON, Math, Object, Array, String, Number, Error, RegExp, isFinite
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['equipment.js', 'erp-core.js', 'erp-roi.js', 'erp-dashboard-tab.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  return { ctx, els, calls };
}

test('탭 하네스: 권한 없음 → Firestore 읽기 0회 + 안내 / 읽기 거부 → 빈 상태 안내', async () => {
  const h1 = makeHarness({ allowed: false });
  await h1.ctx.ErpDashTab.init(true);
  assert.equal(h1.calls.length, 0);
  assert.match(h1.els.erpDashBody.innerHTML, /원장·관리자 계정만/);

  const h2 = makeHarness({ allowed: true, deny: ['inventoryTransactions', 'erpEquipment'] });
  await h2.ctx.ErpDashTab.init(true);
  assert.ok(h2.calls.includes('visits'));
  assert.match(h2.els.erpDashBody.innerHTML, /선택한 기간에 시술 데이터가 없습니다/);
  assert.match(h2.els.erpDashStatus.innerHTML, /읽기 권한 없음/);
  assert.match(h2.els.erpDashStatus.innerHTML, /erpEquipment/);
  assert.match(h2.els.erpDashSummary.innerHTML, /시술 0종 \/ 0건/);
  // 서브 탭 뼈대
  h2.ctx.ErpDashTab.setSub('brand');
  assert.match(h2.els.erpDashBody.innerHTML, /선택한 기간에 제품 데이터가 없습니다/);   // ERP 4-3 — 빈 상태
  h2.ctx.ErpDashTab.setSub('loss');
  assert.match(h2.els.erpDashBody.innerHTML, /showTop\('stockAlerts'\)/);
  h2.ctx.ErpDashTab.setSub('order');
  assert.match(h2.els.erpDashBody.innerHTML, /준비 중/);
});

test('탭 하네스: 데이터가 있으면 Top 칩 + 11컬럼 표 + 정렬 화살표 + 표본 부족 배지', async () => {
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const visits = [{ id: 'v1', date: today, consultSection: { confirmedOrders: [{ orderId: 'o1', procName: '아쿠아필', price: 50000 }] } }];
  const h = makeHarness({ allowed: true, visits });
  await h.ctx.ErpDashTab.init(true);
  const body = h.els.erpDashBody.innerHTML;
  assert.match(body, /고마진 효자 Top 5/);
  assert.match(body, /원장 시간당 Top 5/);
  assert.match(body, /저마진\/원가율 주의/);
  assert.match(body, /아쿠아필/);
  assert.match(body, /표본 부족\(&lt;3\)/);
  assert.equal((body.match(/<th /g) || []).length, 11);
  h.ctx.ErpDashTab.sortBy('count');
  assert.match(h.els.erpDashBody.innerHTML, /건수 <span[^>]*>▼/);
  h.ctx.ErpDashTab.sortBy('count');
  assert.match(h.els.erpDashBody.innerHTML, /건수 <span[^>]*>▲/);
  h.ctx.ErpDashTab.toggleGroup(true);
  assert.match(h.els.erpDashBody.innerHTML, /합계 \(1종\)/);
  assert.match(h.els.erpDashSummary.innerHTML, /50,000원/);
});
