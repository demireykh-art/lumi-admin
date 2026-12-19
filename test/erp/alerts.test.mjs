// ERP 3-1 — 비정상 재고 탐지 룰 4계열 (erp-core.js evalSingleGap · evalTrend · evalUnrecorded · evalPattern)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const C = createRequire(import.meta.url)('../../erp-core.js');

const HV = { id: 'core100', name: '코어톡스 100U', itemClass: 'high_value', baseUnit: 'vial' };
const FILLER = { id: 'filler', name: '필러 1cc', itemClass: 'high_value', baseUnit: '개' };
const PORTION = { id: 'skinb', name: '스킨부스터', itemClass: 'portion', baseUnit: 'cc' };
const CONSUM = { id: 'gauze', name: '거즈', itemClass: 'consumable', baseUnit: '개' };

// KST 시각 → ISO (UTC)
const kst = (ymd, hh = 11, mm = 0) => new Date(Date.parse(`${ymd}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+09:00`)).toISOString();
const NOW = kst('2026-12-20', 23);

// ---------- ① single_gap ----------
test('single_gap 발생: high_value 이론 4·실 2 → 부족 −2, high', () => {
  const r = C.evalSingleGap({ item: FILLER, theoreticalBase: 4, actualBase: 2, unitCost: 18000 });
  assert.equal(r.triggered, true);
  assert.equal(r.rule, 'single_gap');
  assert.equal(r.level, 'high');
  assert.equal(r.direction, 'shortage');
  assert.equal(r.errorBase, -2);
  assert.equal(r.allowedBase, 1);
  assert.equal(r.errorPct, -0.5);
  assert.equal(r.estLossWon, 36000);
  assert.match(r.message, /필러 1cc/);
  assert.match(r.message, /−36,000원/);
  assert.match(r.message, /누출 의심/);
});

test('single_gap 발생: 과잉이지만 금액 ≥ 30,000원 (portion 100 → 120, 2,000원)', () => {
  const r = C.evalSingleGap({ item: PORTION, theoreticalBase: 100, actualBase: 120, unitCost: 2000 });
  assert.equal(r.triggered, true);
  assert.equal(r.direction, 'surplus');
  assert.equal(r.level, 'medium');
  assert.equal(r.errorBase, 20);
  assert.equal(r.allowedBase, 7);
  assert.equal(r.estLossWon, 40000);
  assert.match(r.message, /기록 누락/);
});

test('single_gap 미발생: 경계(이론 5·실 4 → 오차 −1 = 허용 1)', () => {
  const r = C.evalSingleGap({ item: HV, theoreticalBase: 5, actualBase: 4, unitCost: 18000 });
  assert.equal(r.triggered, false);
  assert.equal(r.errorBase, -1);
  assert.equal(r.allowedBase, 1);
  assert.equal(r.estLossWon, 18000);
  assert.equal(r.direction, 'shortage');
  assert.equal(r.level, 'high');
});

test('single_gap 미발생: consumable 100→90 허용 안 · portion 과잉 금액 < minLossWon', () => {
  const a = C.evalSingleGap({ item: CONSUM, theoreticalBase: 100, actualBase: 90, unitCost: 100 });
  assert.equal(a.triggered, false);
  assert.equal(a.allowedBase, 30); // max(15%×100, 3000원/100원=30)
  const b = C.evalSingleGap({ item: PORTION, theoreticalBase: 100, actualBase: 108, unitCost: 500 });
  assert.equal(b.triggered, false);
  assert.equal(b.errorBase, 8);
  assert.equal(b.estLossWon, 4000);
  // settings.minLossWon 을 낮추면 발동
  const c = C.evalSingleGap({ item: PORTION, theoreticalBase: 100, actualBase: 108, unitCost: 500, settings: { minLossWon: 3000 } });
  assert.equal(c.triggered, true);
});

test('single_gap: unitCost 없으면 금액 0, 부족은 그대로 발동', () => {
  const r = C.evalSingleGap({ item: FILLER, theoreticalBase: 4, actualBase: 2 });
  assert.equal(r.triggered, true);
  assert.equal(r.estLossWon, 0);
  assert.equal(C.evalSingleGap({ item: { itemClass: 'portion' }, theoreticalBase: 0, actualBase: 0 }).errorPct, 0);
});

// ---------- ② trend ----------
const series = (errs, th = 10) => errs.map((e, i) => ({ week: `2026-W${48 + i}`, errorBase: e, theoreticalBase: th }));

test('trend 발생: −0.4·−0.6·−0.5·−0.8 vial → 누적 −2.3, 41,400원, high', () => {
  const r = C.evalTrend(series([-0.4, -0.6, -0.5, -0.8]), { item: HV, unitCost: 18000 });
  assert.equal(r.triggered, true);
  assert.equal(r.rule, 'trend');
  assert.equal(r.level, 'high');
  assert.equal(r.weeks, 4);
  assert.equal(r.cumulativeErrorBase, -2.3);
  assert.equal(r.avgErrorBase, -0.575);
  assert.equal(r.estLossWon, 41400);
  assert.equal(r.thresholdBase, 2); // max(2×1, 0.05×10)
  assert.equal(r.message, '코어톡스 100U — 4주 연속 부족, 누적 −2.3 vial(−41,400원). 주당 평균 −0.575 vial.');
});

test('trend 발생: absCount 0 품목(portion)은 5% × baseline 이 임계치', () => {
  // baseline 100cc → 임계 5. 누적 −6 ≤ −5
  const r = C.evalTrend(series([-1.5, -1, -1.5, -2], 100), { item: PORTION, unitCost: 1000 });
  assert.equal(r.thresholdBase, 5);
  assert.equal(r.triggered, true);
  assert.equal(r.level, 'medium');
  assert.equal(r.estLossWon, 6000);
  // 누적 −4 > −5 → 미발생
  assert.equal(C.evalTrend(series([-1, -1, -1, -1], 100), { item: PORTION }).triggered, false);
});

test('trend: absCount 0 · baseline 0 → allowedError(최근 주) 를 최소 임계치로', () => {
  // portion, 이론 0 → allowedError = max(0.07×max(0,1), 0, 0) = 0.07
  const s = series([-0.01, -0.01, -0.01, -0.01], 0);
  const r = C.evalTrend(s, { item: PORTION });
  assert.equal(r.thresholdBase, 0.07);
  assert.equal(r.triggered, false); // −0.04 > −0.07 — 임계 0 이었다면 울렸을 것
  const r2 = C.evalTrend(series([-0.02, -0.02, -0.02, -0.02], 0), { item: PORTION });
  assert.equal(r2.triggered, true);
});

test('trend 미발생: 한 주라도 ≥ 0 / 누적 −0.8 / 표본 3주', () => {
  const mixed = C.evalTrend(series([-1, -1, 0.1, -1]), { item: HV, unitCost: 18000 });
  assert.equal(mixed.triggered, false);
  assert.equal(mixed.cumulativeErrorBase, -2.9);
  const small = C.evalTrend(series([-0.2, -0.2, -0.2, -0.2]), { item: HV });
  assert.equal(small.triggered, false);
  assert.equal(small.cumulativeErrorBase, -0.8);
  const short = C.evalTrend(series([-1, -1, -1]), { item: HV });
  assert.equal(short.triggered, false);
  assert.equal(short.weeks, 3);
  assert.match(short.message, /표본 부족/);
});

test('trend: N주보다 길면 뒤에서 N개만, settings.trend.weeks · baselineTheoretical 덮어쓰기', () => {
  const long = series([5, 5, -0.4, -0.6, -0.5, -0.8]);
  const r = C.evalTrend(long, { item: HV, unitCost: 18000 });
  assert.equal(r.triggered, true);
  assert.equal(r.cumulativeErrorBase, -2.3);
  const r3 = C.evalTrend(series([-1, -1, -1]), { item: HV, settings: { trend: { weeks: 3 } } });
  assert.equal(r3.weeks, 3);
  assert.equal(r3.triggered, true);
  // baseline 100 vial → 5% = 5 > 2 → −2.3 은 미달
  const rb = C.evalTrend(series([-0.4, -0.6, -0.5, -0.8]), { item: HV, baselineTheoretical: 100 });
  assert.equal(rb.thresholdBase, 5);
  assert.equal(rb.triggered, false);
});

// ---------- ③ unrecorded_out ----------
test('unrecorded_out 발생: ledger_mismatch', () => {
  const r = C.evalUnrecorded({ item: HV, ledgerTheoreticalBase: 5, currentStockBase: 3, unitCost: 18000 });
  assert.equal(r.triggered, true);
  assert.equal(r.rule, 'unrecorded_out');
  assert.equal(r.level, 'high');
  assert.equal(r.reasons.length, 1);
  const m = r.reasons[0];
  assert.equal(m.code, 'ledger_mismatch');
  assert.equal(m.diffBase, -2);
  assert.equal(m.estLossWon, 36000);
  assert.equal(m.message, '코어톡스 100U — 원장 이론 5 vial vs 현재 재고 3 vial — 원장 없는 재고 변동 −2 vial(−36,000원)');
});

test('unrecorded_out 발생: excess_recorded_use · unreasoned_adjust · deduction_skipped', () => {
  const r = C.evalUnrecorded({
    item: HV, ledgerTheoreticalBase: 5, currentStockBase: 5,
    expectedBase: 10, recordedBase: 13,
    unreasonedAdjustTxs: [
      { id: 't1', type: 'adjust', reason: 'manual', visitId: 'v1', qty: -1 },
      { id: 't2', type: 'adjust', reason: 'actual_diff', visitId: '', qty: -0.5 },
      { id: 't3', type: 'adjust', reason: 'actual_diff', visitId: 'v3', qty: -0.2 }
    ],
    skippedCardsCount: 3, totalCardsCount: 10, unitCost: 18000
  });
  assert.equal(r.triggered, true);
  const codes = r.reasons.map(x => x.code);
  assert.deepEqual(codes, ['excess_recorded_use', 'unreasoned_adjust', 'deduction_skipped']);
  const ex = r.reasons[0];
  assert.equal(ex.unexplainedBase, 3);
  assert.equal(ex.limitBase, 1); // max(10×0.1, allowed 1)
  const ua = r.reasons[1];
  assert.equal(ua.count, 2);
  assert.deepEqual(ua.txIds, ['t1', 't2']);
  assert.equal(ua.qtyBase, -1.5);
  const ds = r.reasons[2];
  assert.equal(ds.skippedRatio, 0.3);
});

test('deduction_skipped 급증 기준: 기본 3건·10% — 2/10 은 미발동, settings 로 덮어쓰면 발동', () => {
  const base = { item: CONSUM, skippedCardsCount: 2, totalCardsCount: 10 };
  assert.equal(C.evalUnrecorded(base).triggered, false);
  const r = C.evalUnrecorded({ ...base, settings: { unrecorded: { skippedMinCount: 2 } } });
  assert.equal(r.triggered, true);
  assert.equal(r.reasons[0].code, 'deduction_skipped');
  assert.equal(r.reasons[0].skippedRatio, 0.2);
  assert.equal(r.level, 'medium');
  // 3/40 = 7.5% → 비율 미달
  assert.equal(C.evalUnrecorded({ item: CONSUM, skippedCardsCount: 3, totalCardsCount: 40 }).triggered, false);
});

test('unrecorded_out 미발생: 원장 차이 ≤ 허용 · 기록 10% 이내 · 정상 actual_diff · 스킵 1/30', () => {
  const r = C.evalUnrecorded({
    item: HV, ledgerTheoreticalBase: 5, currentStockBase: 4,
    expectedBase: 10, recordedBase: 10.8,
    unreasonedAdjustTxs: [{ id: 'ok', type: 'adjust', reason: 'actual_diff', visitId: 'v1', qty: 0.1 }],
    skippedCardsCount: 1, totalCardsCount: 30, unitCost: 18000
  });
  assert.equal(r.triggered, false);
  assert.deepEqual(r.reasons, []);
  assert.equal(r.level, 'info');
});

test('missing_deduction: 기대 10·기록 5 → info 신호만, triggered false', () => {
  const r = C.evalUnrecorded({ item: HV, expectedBase: 10, recordedBase: 5, unitCost: 18000 });
  assert.equal(r.triggered, false);
  assert.equal(r.level, 'info');
  assert.equal(r.reasons.length, 1);
  assert.equal(r.reasons[0].code, 'missing_deduction');
  assert.equal(r.reasons[0].level, 'info');
  assert.equal(r.reasons[0].missingBase, 5);
  assert.match(r.reasons[0].message, /차감 안 됨/);
});

test('unrecorded_out: allowedBase 를 넘기면 그 값을 쓴다', () => {
  const r = C.evalUnrecorded({ item: HV, ledgerTheoreticalBase: 5, currentStockBase: 3, allowedBase: 3 });
  assert.equal(r.triggered, false);
  assert.equal(r.allowedBase, 3);
});

// ---------- ④ pattern ----------
// 2026-12-15 = 화요일
const ev = (ymd, extra = {}, hh = 11) => ({ createdAt: kst(ymd, hh), shortageBase: 1, itemId: 'core100', ...extra });

test('pattern 발생: 요일 — 5건 중 4건 화요일', () => {
  const events = [ev('2026-12-15'), ev('2026-12-08'), ev('2026-12-01'), ev('2026-11-24'), ev('2026-12-17')];
  const r = C.evalPattern(events, { now: NOW });
  assert.equal(r.triggered, true);
  assert.equal(r.rule, 'pattern');
  const wd = r.signals.filter(s => s.dim === 'weekday');
  assert.equal(wd.length, 1);
  assert.equal(wd[0].key, '화');
  assert.equal(wd[0].count, 4);
  assert.equal(wd[0].total, 5);
  assert.equal(wd[0].share, 0.8);
  assert.equal(wd[0].expected, 0.2);
  assert.equal(wd[0].message, '최근 8주 부족 5건 중 4건이 화요일(80%, 기대 20%)');
});

test('pattern 발생: preparedBy(기대 0.2, 10건 중 6건) · practitioner(키 균등)', () => {
  const days = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];
  const events = [];
  for (let i = 0; i < 10; i++) {
    events.push(ev(days[i % 5], { preparedBy: i < 6 ? '간호사A' : `간호사${'BCDE'[i - 6]}`, practitioner: i < 8 ? '원장' : (i === 8 ? '부원장1' : '부원장2') }, 10 + (i % 5) * 2));
  }
  const r = C.evalPattern(events, {
    now: NOW,
    expected: { preparedBy: { '간호사A': 0.2, '간호사B': 0.2, '간호사C': 0.2, '간호사D': 0.2, '간호사E': 0.2 } }
  });
  const pb = r.signals.filter(s => s.dim === 'preparedBy');
  assert.equal(pb.length, 1);
  assert.equal(pb[0].key, '간호사A');
  assert.equal(pb[0].share, 0.6);
  assert.equal(pb[0].expected, 0.2);
  const pr = r.signals.filter(s => s.dim === 'practitioner');
  assert.equal(pr.length, 1); // 3명 균등 1/3 → 0.8 ≥ 0.667
  assert.equal(pr[0].key, '원장');
  // 요일·시간은 고르게 퍼져 신호 없음
  assert.equal(r.signals.filter(s => s.dim === 'weekday' || s.dim === 'timeBucket').length, 0);
});

test('pattern 발생: brandGroup — 같은 주 같은 계열 2종 동시 부족 → high', () => {
  const events = [
    ev('2026-12-14', { itemId: 'core100', itemName: '코어톡스 100U', brandGroup: '코어톡스' }),
    ev('2026-12-16', { itemId: 'core50', itemName: '코어톡스 50U', brandGroup: '코어톡스' }),
    ev('2026-12-03', { itemId: 'core100', itemName: '코어톡스 100U', brandGroup: '코어톡스' }),
    ev('2026-11-25', { itemId: 'jr', itemName: '쥬베룩', brandGroup: '쥬베룩' })
  ];
  const r = C.evalPattern(events, { now: NOW });
  const bg = r.signals.filter(s => s.dim === 'brandGroup');
  assert.equal(bg.length, 1);
  assert.equal(bg[0].level, 'high');
  assert.equal(bg[0].key, '코어톡스');
  assert.equal(bg[0].count, 2);
  assert.equal(bg[0].week, '2026-12-14');
  assert.equal(r.triggered, true);
});

test('pattern: 진료 시간 외(20–24·00–10) 버킷은 별도 주의 신호', () => {
  const events = [ev('2026-12-14', {}, 11), ev('2026-12-16', {}, 15), ev('2026-12-17', {}, 21)];
  const r = C.evalPattern(events, { now: NOW });
  const off = r.signals.filter(s => s.dim === 'timeBucket');
  assert.equal(off.length, 1);
  assert.equal(off[0].key, '20-22');
  assert.equal(off[0].offHours, true);
  assert.match(off[0].message, /진료 시간 외/);
});

test('pattern 미발생: 표본 n < 3 · 분산 · 8주 밖', () => {
  const r1 = C.evalPattern([ev('2026-12-15'), ev('2026-12-08')], { now: NOW });
  assert.equal(r1.triggered, false);
  assert.deepEqual(r1.signals, []);
  assert.equal(r1.sampleSize, 2);
  const spread = [
    ev('2026-12-14', {}, 10), ev('2026-12-15', {}, 12), ev('2026-12-16', {}, 14),
    ev('2026-12-17', {}, 16), ev('2026-12-18', {}, 18)
  ];
  const r2 = C.evalPattern(spread, { now: NOW });
  assert.equal(r2.triggered, false);
  assert.equal(r2.sampleSize, 5);
  // 8주(56일) 전보다 오래된 이벤트는 창 밖
  const old = [ev('2026-10-06'), ev('2026-10-13'), ev('2026-10-20')];
  assert.equal(C.evalPattern(old, { now: NOW }).sampleSize, 0);
});

test('pattern 미발생: dispose·actual_diff 차감 후 순수 부족분 0 · type dispose 제외 / 옵션으로 끄면 포함', () => {
  const events = [
    ev('2026-12-15', { shortageBase: 1, disposeBase: 1 }),
    ev('2026-12-08', { shortageBase: 0.5, actualDiffBase: 0.5 }),
    ev('2026-12-01', { shortageBase: 1, disposeBase: 0.4, actualDiffBase: 0.6 }),
    ev('2026-11-24', { type: 'dispose', shortageBase: 1 })
  ];
  const r = C.evalPattern(events, { now: NOW });
  assert.equal(r.sampleSize, 0);
  assert.equal(r.triggered, false);
  const r2 = C.evalPattern(events, { now: NOW, excludeDispose: false, excludeActualDiff: false });
  assert.equal(r2.sampleSize, 4);
  assert.equal(r2.triggered, true); // 4건 모두 화요일
});

test('pattern: date 가 YYYY-MM-DD 면 한국 날짜 그대로 요일 계산, 시간 버킷은 생략', () => {
  const events = ['2026-12-15', '2026-12-08', '2026-12-01'].map(d => ({ date: d, shortageBase: 1 }));
  const r = C.evalPattern(events, { now: NOW });
  assert.equal(r.signals.length, 1);
  assert.equal(r.signals[0].dim, 'weekday');
  assert.equal(r.signals[0].key, '화');
});

// ---------- export · 불변 ----------
test('UMD export 와 입력 불변', () => {
  for (const f of ['evalSingleGap', 'evalTrend', 'evalUnrecorded', 'evalPattern']) {
    assert.equal(typeof C[f], 'function', f);
    assert.equal(typeof globalThis.ErpCore[f], 'function', 'root.ErpCore.' + f);
  }
  const item = { ...HV, variancePolicy: { absCount: 1 } };
  const settings = { minLossWon: 10000, trend: { weeks: 4 } };
  const ws = series([-0.4, -0.6, -0.5, -0.8]);
  const events = [ev('2026-12-15', { brandGroup: 'x', itemId: 'a' }), ev('2026-12-15', { brandGroup: 'x', itemId: 'b', disposeBase: 0.1 }), ev('2026-12-08', { type: 'dispose' })];
  const txs = [{ id: 't1', reason: 'manual', qty: -1 }];
  const snap = JSON.stringify({ item, settings, ws, events, txs });
  C.evalSingleGap({ item, theoreticalBase: 4, actualBase: 2, unitCost: 18000, settings });
  C.evalTrend(ws, { item, unitCost: 18000, settings });
  C.evalUnrecorded({ item, ledgerTheoreticalBase: 5, currentStockBase: 3, unreasonedAdjustTxs: txs, settings });
  C.evalPattern(events, { now: NOW, settings });
  assert.equal(JSON.stringify({ item, settings, ws, events, txs }), snap);
});
