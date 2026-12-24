// 💬 상담 CRM 탭 몰입(풀블리드) 모드 + 로그아웃·계정 진입 시 CRM 세션 초기화 (2026-12-22)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const html = readFileSync(join(ROOT, 'staff.html'), 'utf8');
const crmJs = readFileSync(join(ROOT, 'crm-tab.js'), 'utf8');

function fnBody(sig) {
  const i = html.indexOf(sig);
  assert.ok(i > 0, sig);
  const rest = html.slice(i + sig.length);
  const m = rest.match(/\n {8}(async )?function [\w$]+\(/);
  return html.slice(i, i + sig.length + (m ? m.index : rest.length));
}

test('몰입 모드 CSS: body.crm-focus 스코프로만 헤더·탭바·여백을 덮는다', () => {
  for (const sel of [
    'body.crm-focus .header{display:none}',
    'body.crm-focus #mainBottomNav{display:none!important}',
    'body.crm-focus .content{',
    'body.crm-focus #tab-crm.active{display:flex',
    'body.crm-focus #crmFrame{',
    'body.crm-focus.mui-on #crmFrame{height:auto!important;min-height:0!important}',
  ]) assert.ok(html.includes(sel), sel);
  // 원래 규칙은 그대로
  assert.ok(html.includes('.tab-content.active{display:block}'));
  assert.match(html, /\.header\{[^}]*position:sticky/);
});

test('crm-focus 토글: showTop(crm) 켬 · 홈/파인샷/재고/탭 클릭/displayTabs 에서 끔', () => {
  assert.ok(html.includes("function _crmFocus(on){"));
  assert.ok(fnBody('async function showTop(view, opts){').includes("_crmFocus(view==='crm')"));
  assert.ok(fnBody('function showTopHome(){').includes('_crmFocus(false)'));
  assert.ok(fnBody('function openFineshotTab(){').includes('_crmFocus(false)'));
  assert.ok(fnBody('function openInventoryFromTop(){').includes('_crmFocus(false)'));
  assert.match(html, /forEach\(t=>t\.classList\.remove\('active'\)\);\n\s*_crmFocus\(false\);\n\s*this\.classList\.add\('active'\)/);
  assert.match(html, /if\(typeof _crmFocus==='function'\) _crmFocus\(false\);\n\s*const defaultTab=/);
});

test('CRM 헤더 줄에 ⌂ 홈 버튼', () => {
  assert.match(html, /<button class="view-btn icon crm-home-btn" onclick="showTopHome\(\)" title="홈으로"[^>]*>⌂<\/button>/);
});

test('로그아웃·showApp 에서 CrmTab.reset() · 스크립트 캐시 버전', () => {
  assert.ok(fnBody('async function logout(){').includes('CrmTab.reset()'));
  assert.ok(fnBody('async function showApp(){').includes('CrmTab.reset()'));
  assert.ok(html.includes('<script src="crm-tab.js?v=20261224a"></script>'));
  assert.ok(!html.includes('crm-tab.js?v=20261222b'));
  assert.ok(!html.includes('crm-tab.js?v=20261221a'));
});

test('crm-tab.js: reset() 이 iframe 을 about:blank 로 비우고 반환 객체에 노출', () => {
  assert.match(crmJs, /function reset\(\) \{[\s\S]*?setAttribute\('src', 'about:blank'\)[\s\S]*?currentView = 'inquiries';/);
  assert.match(crmJs, /reset: reset\s*\n\s*\};/);
});
