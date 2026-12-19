// ERP 2-1 — settings/erp 기본값·정규화 (erp-core.js normalizeErpSettings)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const C = createRequire(import.meta.url)('../../erp-core.js');

test('null → 기본값', () => {
  for (const input of [null, undefined, {}]) {
    const s = C.normalizeErpSettings(input);
    assert.equal(s.deductMode, 'charting');
    assert.deepEqual(s.classes.high_value, { pct: 0, absCount: 1, absCostWon: 0 });
    assert.equal(s.classes.portion.pct, 0.07);
    assert.equal(s.classes.consumable.pct, 0.15);
    assert.equal(s.classes.consumable.absCostWon, 3000);
    assert.equal(s.classes.general.pct, 0.10);
    assert.equal(s.minLossWon, 30000);
    assert.equal(s.hygieneCostPerCase, 1000);
    assert.equal(s.leadDays, 3);
    assert.deepEqual(s.trend, { weeks: 4, absCountMultiplier: 2, pctOfTheory: 0.05 });
  }
});

test('등급표는 DEFAULT_SETTINGS.classes 와 같은 값 (중복 정의 없음)', () => {
  assert.equal(C.ERP_SETTINGS_DEFAULTS.classes, C.DEFAULT_SETTINGS.classes);
  assert.deepEqual(C.normalizeErpSettings(null).classes, C.DEFAULT_SETTINGS.classes);
});

test('빈 문자열 deductMode → charting', () => {
  assert.equal(C.normalizeErpSettings({ deductMode: '' }).deductMode, 'charting');
});

test('{deductMode:legacy} 유지 + 등급 기본값', () => {
  const s = C.normalizeErpSettings({ deductMode: 'legacy' });
  assert.equal(s.deductMode, 'legacy');
  assert.deepEqual(s.classes, C.DEFAULT_SETTINGS.classes);
});

test('등급 부분 병합', () => {
  const s = C.normalizeErpSettings({ classes: { portion: { pct: 0.05 } } });
  assert.equal(s.classes.portion.pct, 0.05);
  assert.equal(s.classes.portion.absCount, 0);
  assert.equal(s.classes.portion.absCostWon, 0);
  assert.deepEqual(s.classes.high_value, { pct: 0, absCount: 1, absCostWon: 0 });
});

test('모르는 필드 보존 · trend 부분 병합', () => {
  const s = C.normalizeErpSettings({ foo: 1, trend: { weeks: 6 }, classes: { custom: { pct: 0.2 } } });
  assert.equal(s.foo, 1);
  assert.deepEqual(s.trend, { weeks: 6, absCountMultiplier: 2, pctOfTheory: 0.05 });
  assert.deepEqual(s.classes.custom, { pct: 0.2 });
});

test('입력 불변 · 기본값 객체 오염 없음', () => {
  const input = { deductMode: 'legacy', classes: { portion: { pct: 0.05 } }, trend: { weeks: 2 } };
  const snap = JSON.parse(JSON.stringify(input));
  const s = C.normalizeErpSettings(input);
  assert.deepEqual(input, snap);
  s.classes.general.pct = 99;
  s.trend.weeks = 99;
  assert.equal(C.DEFAULT_SETTINGS.classes.general.pct, 0.10);
  assert.equal(C.ERP_SETTINGS_DEFAULTS.trend.weeks, 4);
});

test('isLegacyAutoDeduct', () => {
  assert.equal(C.isLegacyAutoDeduct(null), false);
  assert.equal(C.isLegacyAutoDeduct({}), false);
  assert.equal(C.isLegacyAutoDeduct({ deductMode: 'charting' }), false);
  assert.equal(C.isLegacyAutoDeduct({ deductMode: 'legacy' }), true);
});
