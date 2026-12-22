/**
 * 🩺 상담 차트 Phase 2 (2/2) 세트 패널 연결 마커 (2026-12-22)
 *   staff.html 스크립트 순서 · consult-chart-tab.js 연결점 · 스타일 격리 · 모바일 UI 구조 불변
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const html = readFileSync(join(ROOT, 'staff.html'), 'utf8');
const tab = readFileSync(join(ROOT, 'consult-chart-tab.js'), 'utf8');
const sets = readFileSync(join(ROOT, 'consult-sets-tab.js'), 'utf8');

test('스크립트 순서: consult-chart-lib → consult-sets-lib → consult-sets-tab → consult-chart-tab', () => {
  const order = ['consult-chart-lib.js', 'consult-sets-lib.js', 'consult-sets-tab.js', 'consult-chart-tab.js'].map(f => html.indexOf('<script src="' + f));
  order.forEach((i, k) => assert.ok(i > 0, 'script ' + k));
  for (let k = 1; k < order.length; k++) assert.ok(order[k] > order[k - 1], 'order ' + k);
  for (const f of ['consult-sets-lib.js', 'consult-sets-tab.js', 'consult-chart-tab.js', 'consult-chart-lib.js']) execFileSync(process.execPath, ['--check', join(ROOT, f)]);
});

test('consult-chart-tab.js 연결점: 세트 마운트 · host · 가격 확인 줄 · 저장 차단', () => {
  assert.ok(tab.includes('<div id="ccSetsMount"></div>'));
  assert.ok(tab.includes("window.ConsultSetsTab.render($('ccSetsMount'), setsHost())"));
  assert.ok(tab.includes('canEdit: can(\'doctor\') || can(\'consult\')'));
  assert.ok(tab.includes('id="ccPendLine"'));
  assert.ok(/var pendN = Lib\.computePayment\(orders\(\), \{\}\)\.pendingCount;\s*if \(pendN\) \{ alert/.test(tab), '단가 미입력이면 저장 전에 막는다');
  assert.ok(tab.indexOf('var pendN') < tab.indexOf("collection('visits').add(payload)"));
});

test('세트 패널: cs- 스타일(#csStyle) · 모바일 규칙은 767.98px 안 · 1회 읽기(orderBy 없음) · 모바일 UI 구조 불변 · 입력 이벤트 전파 차단', () => {
  assert.ok(sets.includes("st.id = 'csStyle'"));
  assert.ok(sets.includes("'@media (max-width:767.98px){'"));
  assert.ok(sets.includes("collection('consultSets').get()"));
  assert.ok(!/orderBy\(/.test(sets));
  assert.ok(!/mainBottomNav|muiQuick|muiMoreBody|muiFab|muiSheet/.test(sets + tab));
  assert.ok(/function onInput\(ev\) \{\s*ev\.stopPropagation\(\);/.test(sets), '세트 검색 입력이 상담 draft 를 미저장으로 만들지 않음');
  assert.ok(!/\bconfirm\(/.test(sets.replace(/window\.confirm\(m\)/, '')), '확인창은 host.ask(_uiConfirm)');
});
