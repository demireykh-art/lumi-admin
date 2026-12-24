// 🩺 상담 차트 헤더 좌측 정렬 (2026-12-24 원장님 12:55) — 이름·#차트번호·전화번호 밀착 + 버튼 좌측
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
const Lib = createRequire(import.meta.url)('../../consult-chart-lib.js');
const tab = fs.readFileSync(new URL('../../consult-chart-tab.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../../staff.html', import.meta.url), 'utf8');

test('cc-pt 는 flex:1 이 아니다 → 버튼이 우측 끝으로 밀리지 않음', () => {
  assert.ok(!tab.includes(".cc-bar .cc-pt{flex:1"), '예전 flex:1 제거');
  assert.ok(tab.includes(".cc-bar .cc-pt{flex:0 1 auto"));
  const bar = tab.slice(tab.indexOf('<div class="cc-bar">'), tab.indexOf('id="ccSeg"'));
  const i = ['data-act="back"', 'id="ccPtTitle"', 'data-act="newVisit"', 'data-act="refresh"'].map(k => bar.indexOf(k));
  assert.ok(i.every(x => x >= 0) && i[0] < i[1] && i[1] < i[2] && i[2] < i[3], '순서 유지');
  assert.ok(!/cc-bar[^']*space-between/.test(tab));
});

test('탭 헤더 좌측 정렬은 #tab-consultChart 범위만', () => {
  assert.ok(tab.includes("var T = '#tab-consultChart ';"));
  assert.ok(tab.includes("T + '.view-head{justify-content:flex-start;flex-wrap:wrap"));
  assert.ok(tab.includes("T + '.view-head .view-title{flex:0 1 auto}'"));
  // 공통 .view-head·.view-title 정의는 그대로
  assert.ok(html.includes('.view-title{flex:1;min-width:0;'));
  assert.ok(html.includes('id="consultChartCrmBtn" style="display:none" onclick="showTop(\'crm\')"'));
  assert.ok(html.includes('id="consultChartSurveyBtn" onclick="showTop(\'survey\')"'));
});

function renderTitleWith(patient, client) {
  const start = tab.indexOf('function renderTitle()');
  const end = tab.indexOf('async function loadPatientData', start);
  const ctx = { window: {} };
  vm.createContext(ctx);
  const el = { innerHTML: '' };
  ctx.S = { patient, client };
  ctx.Lib = Lib;
  ctx.$ = (id) => (id === 'ccPtTitle' ? el : null);
  ctx.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  vm.runInContext(tab.slice(start, end) + '\nrenderTitle();', ctx);
  return el.innerHTML;
}

test('이름 → #차트번호 → 전체 전화번호(tel 링크) 순서', () => {
  const h = renderTitleWith({ patientName: '홍길동', chartNo: '12345' }, { phone: '01012345678' });
  const a = h.indexOf('홍길동'), b = h.indexOf('#12345'), c = h.indexOf('010-1234-5678');
  assert.ok(a >= 0 && a < b && b < c, h);
  assert.ok(h.includes('href="tel:01012345678"'));
  assert.ok(!h.includes('****'), '마스킹 없음');
});

test('전화번호·차트번호가 없으면 빈 칸 없이 생략', () => {
  const h1 = renderTitleWith({ patientName: '홍길동', chartNo: '7' }, null);
  assert.ok(h1.includes('#7') && !h1.includes('cc-pt-ph') && !h1.includes('📞'));
  const h2 = renderTitleWith({ patientName: '홍길동' }, { phone: '' });
  assert.ok(!h2.includes('cc-pt-no') && !h2.includes('cc-pt-ph'));
});

test('전화번호 저장·로드 후 헤더 갱신, 저장 로직 그대로', () => {
  assert.ok(tab.includes('renderContext(); renderTitle();'));
  assert.ok(/S\.client = snap\.exists \? snap\.data\(\) : null;[\s\S]{0,200}renderTitle\(\);/.test(tab));
  assert.ok(tab.includes('async function savePhone(raw, quiet)') && tab.includes('data-act="phoneSave"') && tab.includes('ccPhoneIn'));
});
