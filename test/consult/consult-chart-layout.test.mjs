// 🖥️ 상담 차트 데스크톱 4단 레이아웃 (2026-12-24) — 마커 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const tab = fs.readFileSync(new URL('../../consult-chart-tab.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../../staff.html', import.meta.url), 'utf8');

test('4열 그리드 비율 27/22/36/15 (합 100)', () => {
  const m = tab.match(/\.cc-grid\{display:grid;grid-template-columns:minmax\(0,(\d+)fr\) minmax\(0,(\d+)fr\) minmax\(0,(\d+)fr\) minmax\(0,(\d+)fr\)/);
  assert.ok(m, '4열 선언');
  const v = m.slice(1).map(Number);
  assert.equal(v.reduce((a, b) => a + b, 0), 100);
  assert.ok(v[2] >= 35 && v[2] <= 38 && v[3] >= 13 && v[3] <= 15 && v[0] >= 24 && v[0] <= 28 && v[1] >= 20 && v[1] <= 24);
  assert.ok(!tab.includes('280px minmax(0,1fr) 400px'), '예전 3열 제거');
});

test('세트 레일은 4번째 열, #ccInput 안에 없음', () => {
  const grid = tab.slice(tab.indexOf('id="ccGrid"'), tab.indexOf("body.addEventListener('click'"));
  assert.ok(grid.indexOf('cc-col-input') < grid.indexOf('id="ccSetsRail"'));
  const ri = tab.slice(tab.indexOf('function renderInput'), tab.indexOf('el.innerHTML = h;', tab.indexOf('function renderInput')));
  assert.ok(!ri.includes('ccSetsMount'), 'renderInput 의 h 문자열에 세트 mount 없음');
  assert.ok(tab.includes("window.ConsultSetsTab.render($('ccSetsMount'), setsHost())"));
  assert.ok(tab.includes(".cc-grid[data-seg=input] .cc-col-sets"), '모바일 오늘 입력에서 접근');
});

test('3창·roleJump·저장 버튼·sticky 바 유지', () => {
  for (const k of ['cc-role doctor', 'cc-role consult', 'cc-role staff', 'data-act="roleJump"', 'data-act="save"', 'data-act="copyDraft"', 'data-act="payWaiting"', 'data-act="payPaid"', 'id="ccSub"', 'id="ccDue"', 'position:sticky;bottom:0'])
    assert.ok(tab.includes(k), k);
  assert.ok(html.includes('id="consultChartCrmBtn" style="display:none"'), 'CRM 버튼 가드');
  assert.ok(html.includes('consult-chart-tab.js?v=20261224t') && html.includes('consult-sets-tab.js?v=20261224t'));
});
