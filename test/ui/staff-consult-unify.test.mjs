// 🩺 옛 상담 화면 → 새 상담 차트 한 화면 통합 (2026-12-24 · 원장님 12:40)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../../staff.html', import.meta.url), 'utf8');
const crmJs = readFileSync(new URL('../../crm-tab.js', import.meta.url), 'utf8');

function showTopHead() {
  const i = html.indexOf('async function showTop(view, opts){');
  assert.ok(i > 0, 'showTop 정의');
  return html.slice(i, i + 900);
}

test('showTop: consult 는 맨 앞에서 consultChart 로 위임(가드보다 먼저)', () => {
  const h = showTopHead();
  const alias = h.indexOf("if(view==='consult' && !opts.legacyConsult) view='consultChart';");
  assert.ok(alias > 0, '위임 줄');
  assert.ok(alias < h.indexOf('RoleAccounts.isBlockedView'), '권한 가드보다 앞');
});

test('위임 동작: consult → consultChart, legacyConsult 만 옛 화면', () => {
  const line = "if(view==='consult' && !opts.legacyConsult) view='consultChart';";
  const f = new Function('view', 'opts', line + ' return view;');
  assert.equal(f('consult', {}), 'consultChart');
  assert.equal(f('consult', { keepPath: true }), 'consultChart'); // 수가표 '상담으로'
  assert.equal(f('consult', { legacyConsult: true }), 'consult');
  assert.equal(f('crm', {}), 'crm');
});

test("CRM '← 상담' 라벨 유지 · showTop('consult') → 위임으로 상담 차트", () => {
  const i = html.indexOf('id="tab-crm"');
  const seg = html.slice(i, i + 600);
  assert.match(seg, /onclick="showTop\('consult'\)">← 상담<\/button>/);
});

test('상담 차트 헤더: ← 홈 · 📝 설문 · 💬 CRM(권한 가드)', () => {
  const i = html.indexOf('id="tab-consultChart"');
  const seg = html.slice(i, html.indexOf('id="consultChartBody"', i));
  assert.match(seg, /onclick="showTopHome\(\)">← 홈/);
  assert.match(seg, /id="consultChartSurveyBtn"[^>]*onclick="showTop\('survey'\)"/);
  assert.match(seg, /id="consultChartCrmBtn" style="display:none" onclick="showTop\('crm'\)"/);
  assert.match(crmJs, /'consultChartCrmBtn'/, 'CrmTab.syncButtons 가 같은 canSee 기준으로 켠다');
});

test('옛 상담 화면 코드 보존 · consultChart 분기는 ConsultChartTab.open 재사용', () => {
  assert.ok(html.includes('id="tab-consult"'));
  assert.ok(/function renderConsult\(/.test(html));
  assert.ok(html.includes("}else if(view==='consult'){"));
  assert.ok(html.includes("if(window.ConsultChartTab) ConsultChartTab.open();"));
});
