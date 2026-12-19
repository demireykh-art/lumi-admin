// ERP 3-3 — stockAlerts 알림 계획 (erp-core.js isStockAdmin · buildStockAlertsPlan · 24h 중복 방지 · applyStockAlertAction)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const C = require('../../erp-core.js');

const kst = (ymd, hh = 11) => new Date(Date.parse(`${ymd}T${String(hh).padStart(2, '0')}:00:00+09:00`)).toISOString();
const NOW = kst('2026-12-20', 14);
const H = 3600 * 1000;
const at = (ms) => new Date(Date.parse(NOW) + ms).toISOString();

const FILLER = { id: 'filler', name: '필러 1cc', itemClass: 'high_value', baseUnit: '개', unitPrice: 18000, brandGroup: '필러' };
const FILLER2 = { id: 'filler2', name: '필러 2cc', itemClass: 'high_value', baseUnit: '개', unitPrice: 30000, brandGroup: '필러' };
const PORTION = { id: 'skinb', name: '스킨부스터', itemClass: 'portion', baseUnit: 'cc', unitPrice: 2000 };
const ITEMS = [FILLER, FILLER2, PORTION];

const deepFreeze = (o) => { Object.values(o).forEach(v => { if (v && typeof v === 'object') deepFreeze(v); }); return Object.freeze(o); };
const byRule = (plan, rule) => plan.upserts.filter(u => u.doc.rule === rule);

// ---------- UMD ----------
test('UMD export: module.exports 와 window.ErpCore 양쪽에 노출', () => {
  const names = ['isStockAdmin', 'buildStockAlertsPlan', 'stockAlertKey', 'stockAlertDocId', 'stockAlertCandidateIds',
    'resolveStockAlertUpsert', 'mergeStockAlert', 'findRecentStockAlert', 'applyStockAlertAction', 'summarizeStockAlerts',
    'collectStockAlertInputs', 'weeklySeriesFromCounts'];
  for (const k of names) assert.equal(typeof C[k], 'function', k);
  assert.deepEqual(C.STOCK_ALERT_RULES, ['single_gap', 'trend', 'unrecorded_out', 'pattern', 'missing_deduction']);
  assert.equal(C.STOCK_ALERT_DEDUP_MS, 24 * H);
  const src = fs.readFileSync(new URL('../../erp-core.js', import.meta.url), 'utf8');
  const win = {};
  vm.runInNewContext(src, { globalThis: win, window: win });
  for (const k of names) assert.equal(typeof win.ErpCore[k], 'function', 'window.' + k);
  // 기존 함수 그대로
  for (const k of ['evalSingleGap', 'evalTrend', 'evalUnrecorded', 'evalPattern', 'buildStockCountPlan', 'normalizeErpSettings']) {
    assert.equal(typeof win.ErpCore[k], 'function', k);
  }
});

// ---------- isStockAdmin ----------
test('isStockAdmin: isCostAdmin (플래그 · 기본 원가관리자 이메일)', () => {
  assert.equal(C.isStockAdmin({ email: 'x@y.com', isCostAdmin: true }, {}), true);
  assert.equal(C.isStockAdmin({ email: 'Clinic.Lumi@gmail.com ' }, null), true); // 기본 목록, 대소문자·공백 무시
  assert.equal(C.isStockAdmin({ email: 'clinic.lumi@gmail.com', costAdminEmails: ['other@x.com'] }, null), false); // 목록을 넘기면 그 목록만
});

test('isStockAdmin: adminHigh (플래그 · 이메일 목록)', () => {
  assert.equal(C.isStockAdmin({ email: 'dr@lumi.kr', isAdminHigh: true }), true);
  assert.equal(C.isStockAdmin({ email: 'DR@lumi.kr', adminHighEmails: ['dr@lumi.kr'] }), true);
  assert.equal(C.isStockAdmin({ email: 'nurse@lumi.kr', adminHighEmails: ['dr@lumi.kr'] }), false);
});

test('isStockAdmin: settings/erp.visibleAlert (배열 · {emails} · 문자열) · 그 외 거부 · 입력 불변', () => {
  const st = deepFreeze({ email: 'manager@lumi.kr' });
  const es = deepFreeze({ visibleAlert: ['Manager@Lumi.kr'] });
  assert.equal(C.isStockAdmin(st, es), true);
  assert.equal(C.isStockAdmin(st, { visibleAlert: { emails: ['manager@lumi.kr'] } }), true);
  assert.equal(C.isStockAdmin(st, { visibleAlert: 'a@b.c, manager@lumi.kr' }), true);
  assert.equal(C.isStockAdmin(st, { visibleAlert: [] }), false);
  assert.equal(C.isStockAdmin({ email: 'staff@lumi.kr' }, C.normalizeErpSettings({})), false);
  assert.equal(C.isStockAdmin({}, es), false);
  assert.equal(C.isStockAdmin(null, null), false);
  // normalizeErpSettings 를 거쳐도 visibleAlert 가 남는다
  assert.equal(C.isStockAdmin(st, C.normalizeErpSettings({ visibleAlert: ['manager@lumi.kr'] })), true);
});

// ---------- buildStockAlertsPlan: 4계열 + missing_deduction ----------
const weeks = (errs, th = 10) => errs.map((e, i) => ({ week: `2026-11-${String(16 + i * 7).padStart(2, '0')}`, errorBase: e, theoreticalBase: th }));

test('single_gap: 실사 행 부족 → high 알림, 스키마 필드 · 허용 안은 알림 없음', () => {
  const plan = C.buildStockAlertsPlan({
    items: ITEMS, now: NOW, countId: 'sc_1', countAt: NOW,
    countRows: [
      { itemId: 'filler', theoreticalBase: 4, actualBase: 2, windowFrom: kst('2026-12-01') },
      { itemId: 'skinb', theoreticalBase: 100, actualBase: 98 }
    ]
  });
  const u = byRule(plan, 'single_gap');
  assert.equal(u.length, 1);
  const d = u[0].doc;
  assert.equal(u[0].op, 'create');
  assert.equal(u[0].id, 'sa_single_gap_filler_20261220');
  assert.equal(d.alertId, u[0].id);
  assert.equal(d.alertKey, 'single_gap|filler');
  assert.equal(d.createdAt, NOW);
  assert.equal(d.level, 'high');
  assert.equal(d.itemName, '필러 1cc');
  assert.equal(d.itemClass, 'high_value');
  assert.equal(d.observedBase, 2);
  assert.equal(d.expectedBase, 4);
  assert.equal(d.errorBase, -2);
  assert.equal(d.allowedBase, 1);
  assert.equal(d.errorPct, -0.5);
  assert.equal(d.estLossWon, 36000);
  assert.deepEqual(d.window, { from: kst('2026-12-01'), to: NOW });
  assert.equal(d.evidence.countId, 'sc_1');
  assert.equal(d.status, 'new');
  assert.equal(d.reviewedBy, '');
  assert.equal(d.reviewedAt, null);
  assert.equal(d.memo, '');
  assert.match(d.message, /누출 의심/);
});

test('trend: 4주 연속 부족 → 알림(근거 weeks), 연속 아님 → 없음', () => {
  const plan = C.buildStockAlertsPlan({
    items: ITEMS, now: NOW,
    weeklyByItem: { filler: weeks([-0.4, -0.6, -0.5, -0.8]), skinb: weeks([-1, 2, -1, -1], 100) }
  });
  const u = byRule(plan, 'trend');
  assert.equal(u.length, 1);
  assert.equal(u[0].doc.itemId, 'filler');
  assert.equal(u[0].doc.level, 'high');
  assert.equal(u[0].doc.errorBase, -2.3);
  assert.equal(u[0].doc.estLossWon, 41400);
  assert.equal(u[0].doc.evidence.weeks.length, 4);
  assert.equal(u[0].doc.evidence.weeks[0].errorBase, -0.4);
  assert.equal(u[0].doc.errorPct, -0.23);
});

test('unrecorded_out: 원장 없는 재고 변동 → medium/high 알림 · missing_deduction 은 별도 info 알림', () => {
  const plan = C.buildStockAlertsPlan({
    items: ITEMS, now: NOW,
    unrecordedByItem: {
      filler: { ledgerTheoreticalBase: 10, currentStockBase: 7, windowFrom: kst('2026-11-22') },
      skinb: { expectedBase: 100, recordedBase: 60 }
    }
  });
  const ur = byRule(plan, 'unrecorded_out');
  assert.equal(ur.length, 1);
  assert.equal(ur[0].doc.itemId, 'filler');
  assert.equal(ur[0].doc.level, 'high');
  assert.equal(ur[0].doc.errorBase, -3);
  assert.equal(ur[0].doc.observedBase, 7);
  assert.equal(ur[0].doc.expectedBase, 10);
  assert.equal(ur[0].doc.evidence.reasons[0].code, 'ledger_mismatch');
  const md = byRule(plan, 'missing_deduction');
  assert.equal(md.length, 1);
  assert.equal(md[0].doc.itemId, 'skinb');
  assert.equal(md[0].doc.level, 'info');
  assert.equal(md[0].doc.expectedBase, 100);
  assert.equal(md[0].doc.observedBase, 60);
  assert.equal(md[0].doc.errorBase, -40);
  assert.equal(md[0].id, 'sa_missing_deduction_skinb_20261220');
  // missing_deduction 만 있는 품목은 unrecorded_out 알림을 만들지 않는다(triggered false)
  assert.equal(ur.some(u => u.doc.itemId === 'skinb'), false);
  assert.equal(plan.summary.byLevel.info, 1);
});

test('pattern: 품목별 시간대 편중 → medium · 같은 주 같은 계열 2종 → brand:{계열} high', () => {
  const ev = [];
  ['2026-12-15', '2026-12-16', '2026-12-17'].forEach(d => {
    ev.push({ itemId: 'filler', itemName: '필러 1cc', brandGroup: '필러', createdAt: kst(d, 11), shortageBase: 1 });
    ev.push({ itemId: 'filler2', itemName: '필러 2cc', brandGroup: '필러', createdAt: kst(d, 11), shortageBase: 1 });
  });
  const plan = C.buildStockAlertsPlan({ items: ITEMS, now: NOW, patternEvents: ev });
  const p = byRule(plan, 'pattern');
  const f = p.find(u => u.doc.itemId === 'filler');
  assert.ok(f);
  assert.equal(f.doc.level, 'medium');
  assert.equal(f.doc.evidence.pattern.sampleSize, 3);
  assert.deepEqual(f.doc.evidence.pattern.timeBucket, { '10-12': 3 });
  assert.equal(f.doc.evidence.pattern.weekday['화'], 1);
  assert.equal(f.doc.errorBase, -3);
  assert.equal(f.doc.estLossWon, 0);
  assert.match(f.doc.message, /단정 아님/);
  const b = p.find(u => u.doc.itemId === 'brand:필러');
  assert.ok(b, 'brandGroup 알림');
  assert.equal(b.doc.level, 'high');
  assert.equal(b.doc.itemName, '필러 계열');
  assert.match(b.id, /^sa_pattern_brand-[0-9a-z]+_20261220$/);
  assert.deepEqual(b.doc.evidence.pattern.signals[0].itemIds.sort(), ['filler', 'filler2']);
});

test('buildStockAlertsPlan: 입력 불변 · 빈 입력 → 빈 계획', () => {
  const input = deepFreeze({
    items: ITEMS, now: NOW, countRows: [{ itemId: 'filler', theoreticalBase: 4, actualBase: 2 }],
    weeklyByItem: { filler: weeks([-0.4, -0.6, -0.5, -0.8]) },
    unrecordedByItem: { skinb: { expectedBase: 100, recordedBase: 60 } },
    existing: [{ id: 'sa_trend_filler_20261220', alertKey: 'trend|filler', createdAt: at(-H), status: 'reviewed', hits: 2 }]
  });
  const plan = C.buildStockAlertsPlan(input);
  assert.equal(plan.summary.total, 3);
  const e = C.buildStockAlertsPlan({});
  assert.deepEqual(e.upserts, []);
  assert.equal(e.summary.total, 0);
});

// ---------- 24시간 중복 방지 ----------
test('alertKey · 문서 id: 같은 품목+규칙 → 같은 키, 후보 id 는 [오늘, 24시간 전 날짜]', () => {
  assert.equal(C.stockAlertKey('single_gap', 'filler'), 'single_gap|filler');
  assert.equal(C.stockAlertDocId('single_gap|filler', NOW), 'sa_single_gap_filler_20261220');
  assert.deepEqual(C.stockAlertCandidateIds('single_gap|filler', NOW), ['sa_single_gap_filler_20261220', 'sa_single_gap_filler_20261219']);
  // 한글 키는 해시로 구분 → 다른 계열은 다른 id
  assert.notEqual(C.stockAlertDocId('pattern|brand:필러', NOW), C.stockAlertDocId('pattern|brand:보톡스', NOW));
  assert.doesNotMatch(C.stockAlertDocId('pattern|brand:필러/x', NOW), /\//);
});

test('24h 중복 방지: 24시간 안 같은 alertKey → update(상태·처리자 보존, hits+1) · 24시간 지나면 새로 create', () => {
  const rows = [{ itemId: 'filler', theoreticalBase: 4, actualBase: 1, countId: 'sc_2' }];
  // 어제 23시(15시간 전) 만든 문서, 이미 확인함
  const prevId = 'sa_single_gap_filler_20261219';
  const prev = deepFreeze({ id: prevId, alertId: prevId, alertKey: 'single_gap|filler', createdAt: at(-15 * H), rule: 'single_gap',
    status: 'reviewed', reviewedBy: '원장', reviewedAt: at(-14 * H), memo: '', hits: 1, errorBase: -2 });
  const p1 = C.buildStockAlertsPlan({ items: ITEMS, now: NOW, countRows: rows, existing: [prev] });
  const u = byRule(p1, 'single_gap')[0];
  assert.equal(u.op, 'update');
  assert.equal(u.id, prevId);
  assert.equal(u.doc.alertId, prevId);
  assert.equal(u.doc.createdAt, prev.createdAt);
  assert.equal(u.doc.status, 'reviewed');
  assert.equal(u.doc.reviewedBy, '원장');
  assert.equal(u.doc.errorBase, -3); // 수치는 새 판정으로
  assert.equal(u.doc.hits, 2);
  assert.equal(u.doc.updatedAt, NOW);
  assert.equal(p1.summary.updated, 1);
  // 25시간 전 문서 → 24시간 밖 → 오늘 id 로 새로
  const old = { ...prev, createdAt: at(-25 * H) };
  const p2 = C.buildStockAlertsPlan({ items: ITEMS, now: NOW, countRows: rows, existing: [old] });
  const u2 = byRule(p2, 'single_gap')[0];
  assert.equal(u2.op, 'create');
  assert.equal(u2.id, 'sa_single_gap_filler_20261220');
  assert.equal(u2.doc.status, 'new');
  assert.equal(u2.doc.hits, 1);
  // 다른 규칙·다른 품목은 영향 없음
  const p3 = C.buildStockAlertsPlan({ items: ITEMS, now: NOW, countRows: rows,
    existing: [{ ...prev, alertKey: 'trend|filler' }, { ...prev, id: 'x', alertKey: 'single_gap|skinb' }] });
  assert.equal(byRule(p3, 'single_gap')[0].op, 'create');
});

test('resolveStockAlertUpsert: {id: doc} 맵(트랜잭션 후보 읽기) · 오늘 문서 갱신 · 같은 계획 안 중복 키는 하나', () => {
  const fresh = C.buildStockAlertsPlan({ items: ITEMS, now: NOW, countRows: [{ itemId: 'filler', theoreticalBase: 4, actualBase: 2 }] }).alerts[0];
  const id = 'sa_single_gap_filler_20261220';
  const r = C.resolveStockAlertUpsert(fresh, { [id]: { alertKey: fresh.alertKey, createdAt: at(-2 * H), status: 'dismissed', memo: '실사 착오' } }, NOW);
  assert.equal(r.op, 'update');
  assert.equal(r.id, id);
  assert.equal(r.doc.status, 'dismissed');
  assert.equal(r.doc.memo, '실사 착오');
  assert.equal(C.findRecentStockAlert(fresh.alertKey, [], NOW), null);
  const dup = C.buildStockAlertsPlan({ items: ITEMS, now: NOW, countRows: [
    { itemId: 'filler', theoreticalBase: 4, actualBase: 2 }, { itemId: 'filler', theoreticalBase: 4, actualBase: 0 }] });
  assert.equal(byRule(dup, 'single_gap').length, 1);
  assert.equal(byRule(dup, 'single_gap')[0].doc.errorBase, -4); // 마지막 판정
});

// ---------- 상태 전이 ----------
test('applyStockAlertAction: new → reviewed (memo 빈 값 허용) · 재확인 거부', () => {
  const a = deepFreeze({ alertId: 'a1', status: 'new', memo: '' });
  const r = C.applyStockAlertAction(a, 'review', { by: '원장', now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.alert.status, 'reviewed');
  assert.equal(r.alert.reviewedBy, '원장');
  assert.equal(r.alert.reviewedAt, NOW);
  assert.equal(r.alert.memo, '');
  assert.deepEqual(r.patch.history, [{ from: 'new', to: 'reviewed', by: '원장', at: NOW, memo: '' }]);
  assert.equal(a.status, 'new'); // 입력 불변
  assert.equal(C.applyStockAlertAction(r.alert, 'review', { by: '원장' }).error, 'ALREADY_REVIEWED');
  assert.equal(C.applyStockAlertAction(a, 'review', {}).error, 'BY_REQUIRED');
});

test('applyStockAlertAction: new → dismissed 는 사유 필수 · reviewed → dismissed 허용 · dismissed → reviewed 거부 · reopen', () => {
  const a = { alertId: 'a1', status: 'new' };
  assert.equal(C.applyStockAlertAction(a, 'dismiss', { by: '원장', memo: '  ' }).error, 'MEMO_REQUIRED');
  const d = C.applyStockAlertAction(a, 'dismiss', { by: '원장', memo: ' 실사 입력 착오 ', now: NOW });
  assert.equal(d.ok, true);
  assert.equal(d.alert.status, 'dismissed');
  assert.equal(d.alert.memo, '실사 입력 착오');
  assert.equal(C.applyStockAlertAction(d.alert, 'dismiss', { by: '원장', memo: 'x' }).error, 'ALREADY_DISMISSED');
  assert.equal(C.applyStockAlertAction(d.alert, 'review', { by: '원장' }).error, 'ALREADY_DISMISSED');
  const rv = C.applyStockAlertAction(a, 'review', { by: '원장', now: NOW }).alert;
  const rd = C.applyStockAlertAction(rv, 'dismiss', { by: '실장', memo: '정상 폐기', now: NOW });
  assert.equal(rd.ok, true);
  assert.equal(rd.alert.reviewedBy, '실장');
  assert.equal(rd.alert.history.length, 2);
  const re = C.applyStockAlertAction(rd.alert, 'reopen', { by: '원장', now: NOW });
  assert.equal(re.ok, true);
  assert.equal(re.alert.status, 'new');
  assert.equal(re.alert.reviewedBy, '');
  assert.equal(re.alert.reviewedAt, null);
  assert.equal(re.alert.memo, '');
  assert.equal(C.applyStockAlertAction(re.alert, 'reopen', {}).error, 'ALREADY_NEW');
  assert.equal(C.applyStockAlertAction(a, 'delete', {}).error, 'BAD_ACTION');
});

// ---------- 원시 데이터 수집 · 요약 ----------
test('collectStockAlertInputs: 최근 24h 실사 행 · 주별 시계열 · 카드 기준 기대/기록 · audit_loss 패턴 이벤트', () => {
  const countDocs = [
    { id: 'sc_old', createdAt: kst('2026-12-08'), items: [{ itemId: 'filler', theoreticalBase: 5, actualBase: 4.5, errorBase: -0.5 }] },
    { id: 'sc_new', createdAt: at(-2 * H), windowFrom: kst('2026-12-08'), items: [{ itemId: 'filler', theoreticalBase: 4, actualBase: 2, errorBase: -2 }] }
  ];
  const windowTxs = [
    { id: 't1', itemId: 'skinb', type: 'procedure_use', qty: -10, cardId: 'c1', createdAt: kst('2026-12-18') },
    { id: 't2', itemId: 'filler', type: 'audit_loss', qty: -2, createdAt: at(-2 * H) },
    { id: 't3', itemId: 'skinb', type: 'adjust', qty: 1, reason: 'manual', createdAt: kst('2026-12-18') }
  ];
  const visits = [{ id: 'v1', date: '2026-12-18', staffSection: { prepCards: [
    { cardId: 'c1', status: 'done', preparedAt: kst('2026-12-18'), recipeSnapshot: [{ itemId: 'skinb', plannedBase: 10 }] },
    { cardId: 'c2', status: 'prepared', preparedAt: kst('2026-12-18'), deductionSkipped: true, recipeSnapshot: [{ itemId: 'skinb', plannedBase: 10 }] },
    { cardId: 'c3', status: 'waiting', recipeSnapshot: [{ itemId: 'skinb', plannedBase: 10 }] }
  ] } }];
  const inp = C.collectStockAlertInputs({ items: ITEMS, countDocs, windowTxs, visits, now: NOW });
  assert.equal(inp.countRows.length, 1);
  assert.equal(inp.countRows[0].countId, 'sc_new');
  assert.equal(inp.countId, 'sc_new');
  assert.deepEqual(inp.weeklyByItem.filler.map(w => [w.week, w.errorBase]), [['2026-12-07', -0.5], ['2026-12-14', -2]]);
  const sk = inp.unrecordedByItem.skinb;
  assert.equal(sk.expectedBase, 20);
  assert.equal(sk.recordedBase, 10);
  assert.equal(sk.skippedCardsCount, 1);
  assert.equal(sk.totalCardsCount, 2);
  assert.equal(sk.unreasonedAdjustTxs.length, 1);
  assert.equal(inp.patternEvents.length, 1);
  assert.equal(inp.patternEvents[0].shortageBase, 2);
  assert.equal(inp.patternEvents[0].brandGroup, '필러');
  assert.equal(inp.txSummaryByItem.skinb.procedure_use.count, 1);
  // 이어서 계획까지 → single_gap + missing_deduction + unrecorded_out(무단 조정)
  const plan = C.buildStockAlertsPlan({ ...inp, existing: [] });
  assert.equal(byRule(plan, 'single_gap').length, 1);
  assert.equal(byRule(plan, 'single_gap')[0].doc.evidence.countId, 'sc_new');
  assert.equal(byRule(plan, 'missing_deduction').length, 1);
  assert.equal(byRule(plan, 'unrecorded_out')[0].doc.evidence.reasons[0].code, 'unreasoned_adjust');
});

test('summarizeStockAlerts: 30일 high/medium 건수 · 손실 합(무시·info 제외) · new 건수', () => {
  const list = [
    { level: 'high', status: 'new', estLossWon: 36000, createdAt: at(-H) },
    { level: 'medium', status: 'reviewed', estLossWon: 4000, createdAt: at(-3 * 24 * H) },
    { level: 'high', status: 'dismissed', estLossWon: 90000, createdAt: at(-5 * 24 * H) },
    { level: 'info', status: 'new', estLossWon: 7000, createdAt: at(-H) },
    { level: 'high', status: 'new', estLossWon: 50000, createdAt: at(-40 * 24 * H) }
  ];
  const s = C.summarizeStockAlerts(list, { now: NOW });
  assert.equal(s.high, 2);
  assert.equal(s.medium, 1);
  assert.equal(s.info, 1);
  assert.equal(s.estLossWon, 40000);
  assert.equal(s.newCount, 3);
});

// ───────── 통합앱(staff.html) 🚨 알림 — 실제 인라인 소스 블록을 vm + 가짜 Firestore 로 실행 ─────────
const SRC = fs.readFileSync(new URL('../../staff.html', import.meta.url), 'utf8');
function makeDb(initial, { denyCols = [] } = {}) {
  const docs = structuredClone(initial);
  const log = { commits: 0, writes: [] };
  const deny = (col) => { if (denyCols.includes(col)) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }); };
  const ref = (col, id) => ({ col, id, key: col + '/' + id });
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
    collection: (col) => ({ doc: (id) => ref(col, id), ...query(col) }),
    async runTransaction(fn) {
      const ops = [];
      const t = {
        async get(r) { if (ops.length) throw new Error('read after write'); deny(r.col); return snap(r); },
        set(r, d) { ops.push(['set', r, d]); },
        update(r, d) { ops.push(['update', r, d]); },
      };
      const res = await fn(t);
      for (const [, r] of ops) deny(r.col);
      for (const [op, r, d] of ops) {
        docs[r.key] = op === 'set' ? structuredClone(d) : { ...(docs[r.key] || {}), ...structuredClone(d) };
        log.writes.push({ op, col: r.col, id: r.id, data: d });
      }
      log.commits++;
      return res;
    },
  };
  return { db, docs, log };
}
function loadAlertsUi({ docs = {}, denyCols = [], email = 'clinic.lumi@gmail.com', adminHigh = false, erp = {} } = {}) {
  const fake = makeDb(docs, { denyCols });
  const alerts = [], confirms = [];
  const ctx = {
    console: { log() {}, info() {}, warn() {}, error() {} },
    ErpCore: C, window: { ErpCore: C }, db: fake.db,
    firebase: { auth: () => ({ currentUser: { email } }) },
    currentUser: { id: 'u1', name: '원장', email },
    isAdminHigh: adminHigh,
    _isCostAdminUser: () => email === 'clinic.lumi@gmail.com',
    _erpSettings: C.normalizeErpSettings(erp),
    async loadErpSettings() { return ctx._erpSettings; },
    invItems: [{ ...FILLER, currentStock: 2 }, PORTION],
    async _ensureInvItems() { return ctx.invItems; },
    async _scLoadTx() { return {}; },
    _erpPlain: (o) => JSON.parse(JSON.stringify(o)),
    _esc: (s) => String(s == null ? '' : s),
    document: { getElementById: () => null },
    alert: (m) => alerts.push(m),
    _uiConfirm: async (m) => { confirms.push(m); return true; },
    showTopHome() {}, _homeSyncSections() {},
    setTimeout: () => 1,
  };
  vm.createContext(ctx);
  const a = SRC.indexOf('        // ───── 🚨 비정상 재고 알림 (ERP 3-3');
  const b = SRC.indexOf('        async function initInventoryTab(){');
  assert.ok(a > 0 && b > a, '알림 블록 위치');
  vm.runInContext(SRC.slice(a, b).replace(/^(\s*)(?:const|let) /gm, '$1var '), ctx);
  return { ctx, fake, alerts, confirms };
}
const COUNT_ROWS = [{ itemId: 'filler', itemName: '필러 1cc', theoreticalBase: 4, actualBase: 2, unitCost: 18000 }];

test('통합앱 _saGenerate: 실사 행 → stockAlerts 트랜잭션 create, 다시 돌리면 같은 문서 update(24h 중복 방지)', async () => {
  const { ctx, fake } = loadAlertsUi();
  const r1 = await ctx._saGenerate({ countRows: COUNT_ROWS, countId: 'sc_x' });
  assert.equal(r1.error, undefined);
  assert.equal(r1.saved, 1);
  const ids = Object.keys(fake.docs).filter(k => k.startsWith('stockAlerts/'));
  assert.equal(ids.length, 1);
  const doc = fake.docs[ids[0]];
  assert.equal(doc.rule, 'single_gap');
  assert.equal(doc.status, 'new');
  assert.equal(doc.evidence.countId, 'sc_x');
  const r2 = await ctx._saGenerate({ countRows: COUNT_ROWS, countId: 'sc_x' });
  assert.equal(r2.saved, 1);
  assert.equal(Object.keys(fake.docs).filter(k => k.startsWith('stockAlerts/')).length, 1);
  assert.equal(fake.docs[ids[0]].hits, 2);
  assert.equal(fake.docs[ids[0]].createdAt, doc.createdAt);
});

test('통합앱 _saGenerate: stockAlerts 규칙 미배포(permission-denied) → throw 없이 error 반환, 쓰기 없음', async () => {
  const { ctx, fake } = loadAlertsUi({ denyCols: ['stockAlerts', 'stockCounts'] });
  const r = await ctx._saGenerate({ countRows: COUNT_ROWS, countId: 'sc_x' });
  assert.ok(r.error);
  assert.equal(r.error.code, 'permission-denied');
  assert.equal(r.plan.summary.total, 1); // 계산 미리보기는 남는다
  assert.equal(ctx._saRulesMissing, true);
  assert.equal(fake.log.commits, 0);
});

test('통합앱 권한: 원가관리자·adminHigh·visibleAlert 만, 일반 계정은 생성도 건너뜀', async () => {
  assert.equal(loadAlertsUi().ctx._isStockAdminUser(), true);
  assert.equal(loadAlertsUi({ email: 'dr@lumi.kr', adminHigh: true }).ctx._isStockAdminUser(), true);
  assert.equal(loadAlertsUi({ email: 'mgr@lumi.kr', erp: { visibleAlert: ['mgr@lumi.kr'] } }).ctx._isStockAdminUser(), true);
  const { ctx, fake } = loadAlertsUi({ email: 'staff@lumi.kr' });
  assert.equal(ctx._isStockAdminUser(), false);
  const r = await ctx._saGenerate({ countRows: COUNT_ROWS });
  assert.equal(r.skipped, true);
  assert.equal(fake.log.commits, 0);
});

test('통합앱 확인/무시: _saAct 트랜잭션(read → applyStockAlertAction → update), 사유 없는 무시는 거부', async () => {
  const id = 'sa_single_gap_filler_20261220';
  const { ctx, fake, alerts } = loadAlertsUi({ docs: { ['stockAlerts/' + id]: { alertId: id, alertKey: 'single_gap|filler', status: 'new', createdAt: NOW, rule: 'single_gap', itemName: '필러 1cc' } } });
  ctx._saList = [{ id, ...fake.docs['stockAlerts/' + id] }];
  assert.equal(await ctx._saAct(id, 'dismiss', ''), false);
  assert.match(alerts[0], /사유/);
  assert.equal(fake.docs['stockAlerts/' + id].status, 'new');
  assert.equal(await ctx._saAct(id, 'review', ''), true);
  assert.equal(fake.docs['stockAlerts/' + id].status, 'reviewed');
  assert.equal(fake.docs['stockAlerts/' + id].reviewedBy, '원장');
  assert.equal(ctx._saList[0].status, 'reviewed');
  assert.equal(await ctx._saAct(id, 'dismiss', '정상 폐기'), true);
  assert.equal(fake.docs['stockAlerts/' + id].status, 'dismissed');
  assert.equal(fake.docs['stockAlerts/' + id].memo, '정상 폐기');
});

test('staff.html 배선: 홈 카드·배지·탭·라우터 가드·실사 제출 후 생성 호출', () => {
  assert.match(SRC, /id="topHomeStockAlertBtn"[^>]*onclick="showTop\('stockAlerts'\)"/);
  assert.match(SRC, /id="stockAlertNewBadge"/);
  assert.match(SRC, /id="tab-stockAlerts"/);
  assert.match(SRC, /view==='stockAlerts' && !_isStockAdminUser\(\)/);
  assert.match(SRC, /else if\(view==='stockAlerts'\)\{\s*_initStockAlerts\(\);/);
  const sub = SRC.slice(SRC.indexOf('async function submitInventoryAudit'), SRC.indexOf('// ───── 🚨 비정상 재고 알림'));
  assert.match(sub, /_saGenerate\(\{countRows:preview\.rows, countId/);
  assert.match(SRC, /<option value="new">[\s\S]*?<option value="reviewed">[\s\S]*?<option value="dismissed">[\s\S]*?<option value="all">/);
});
