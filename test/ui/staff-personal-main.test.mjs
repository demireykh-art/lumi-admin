// 👤 개인계정 메인(공지·출퇴근) · 상담 탭 숨김 (2026-12-22 원장님 지시)
//   staff.html 실제 소스에서 함수를 잘라 vm 으로 돌려 계정 유형별 결과를 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const html = readFileSync(join(ROOT, 'staff.html'), 'utf8');
const ui = readFileSync(join(ROOT, 'mobile-ui.js'), 'utf8');
const bb = readFileSync(join(ROOT, 'booking-board-tab.js'), 'utf8');
const require = createRequire(import.meta.url);
const CrmLib = require(join(ROOT, 'crm-tab.js')).lib || require(join(ROOT, 'crm-tab.js'));
const Nav = require(join(ROOT, 'mobile-nav.js'));

function slice(startSig, endSig) {
  const i = html.indexOf(startSig);
  assert.ok(i > 0, startSig);
  const j = html.indexOf(endSig, i);
  assert.ok(j > i, endSig);
  return html.slice(i, j);
}

// 판정 함수 묶음 (isSharedAccount ~ window._consultAllowed)
const predSrc = slice('function isSharedAccount(){', 'window._isPersonalStaff=_isPersonalStaff;');
function judge(user, flags = {}) {
  const ctx = { currentUser: user, isBizAdmin: !!flags.biz, isAdminHigh: !!flags.high, canCrm: !!flags.crm };
  vm.createContext(ctx);
  vm.runInContext('var currentUser=this.currentUser,isBizAdmin=this.isBizAdmin,isAdminHigh=this.isAdminHigh,canCrm=this.canCrm;' + predSrc
    + ';this.r={personal:_isPersonalStaff(),consult:_consultAllowed(),views:_CONSULT_VIEWS};', ctx);
  return ctx.r;
}

// 계정 유형표 (결과요약 분기표와 같은 기준)
const ACCOUNTS = [
  { name: '공용 staff@ (재고)', user: { role: 'shared', email: 'staff@lumiclinic.co.kr' }, flags: {}, personal: false },
  { name: '공용 desk@ (CRM 켬)', user: { role: 'shared', email: 'desk@lumiclinic.co.kr' }, flags: { crm: true }, personal: false },
  { name: '공용 ceo@ (관리자)', user: { role: 'shared', email: 'ceo@lumiclinic.co.kr' }, flags: { biz: true, high: true }, personal: false },
  { name: '공용 clinic.lumi@ (관리자)', user: { role: 'shared', email: 'clinic.lumi@gmail.com' }, flags: { biz: true }, personal: false },
  { name: '관리자 개인계정 (adminHigh)', user: { role: 'doctor', email: 'a@x' }, flags: { high: true }, personal: false },
  { name: '일반 직원 개인계정 (간호사)', user: { role: 'nurse', email: 'n@x' }, flags: {}, personal: true },
  { name: '일반 직원 개인계정 (원장 직급·관리자 아님)', user: { role: 'doctor', email: 'd@x' }, flags: {}, personal: true },
];

test('계정 유형별 _isPersonalStaff · 상담 허용 (공용·관리자·crmAccess 는 그대로)', () => {
  for (const a of ACCOUNTS) {
    const r = judge(a.user, a.flags);
    assert.equal(r.personal, a.personal, a.name);
    assert.equal(r.consult, !a.personal, a.name);
  }
  assert.equal(judge(null).personal, false, '로그인 전');
  assert.deepEqual(JSON.parse(JSON.stringify(judge(null).views)).sort(), ['consult', 'consultBoard', 'consultChart', 'crm', 'survey']);
});

test('CRM 노출(canSee) = 관리자 ∥ crmAccess — 개인계정 탭바·퀵카드에서 상담 탭 사라짐', () => {
  for (const a of ACCOUNTS) {
    const see = CrmLib.canSee(a.user, !!a.flags.biz, !!a.flags.high, !!a.flags.crm);
    const tabs = Nav.buildMobileTabs({ tabs: a.user.role === 'shared' ? ['inventory', 'receiving', 'wishlist'] : ['attendance', 'meal', 'ot', 'leave', 'info', 'inventory'],
      isShared: a.user.role === 'shared', crmVisible: see, crmOriginReady: true });
    if (a.personal) {
      assert.equal(see, false, a.name);
      assert.ok(!tabs.includes('crm'), a.name + ' 탭바에 상담 없음');
      assert.deepEqual(tabs, ['home', 'inventory', 'attendance', 'more']);
      const cards = Nav.quickCards({ crmVisible: see, crmOriginReady: true, hasAttendance: true });
      assert.ok(!cards.some(c => c.key === 'crm'), '퀵카드 대기 문의 없음');
      const more = Nav.moreSections({ tabs: ['attendance'], mobileTabs: tabs, show: { crm: see, survey: false, consultChart: false, consult: false } });
      const keys = more.flatMap(s => s.rows.map(r => r.key));
      for (const k of ['crm', 'survey', 'consultChart', 'consult']) assert.ok(!keys.includes(k), '더 보기 ' + k + ' 없음');
    } else if (a.flags.biz || a.flags.high || a.flags.crm) {
      assert.equal(see, true, a.name);
      assert.ok(tabs.includes('crm'), a.name + ' 상담 탭 유지');
    }
  }
});

test('첫 화면: 일반 직원 개인계정은 출퇴근을 첫 탭으로 (visibleTabs 순서 무관), 그 밖은 그대로', () => {
  const src = slice('const _personalMain=(list)=>{', '// ═══ 계정별 탭 노출 ═══');
  const run = (personal, list) => {
    const ctx = { list, personal };
    vm.createContext(ctx);
    vm.runInContext('function _isPersonalStaff(){return this.personal;}' + src + ';this.out=_personalMain(this.list);', ctx);
    return JSON.parse(JSON.stringify(ctx.out));
  };
  assert.deepEqual(run(true, ['inventory', 'attendance', 'info']), ['attendance', 'inventory', 'info']);
  assert.deepEqual(run(true, ['fineshot']), ['fineshot'], '출퇴근 없는 계정은 그대로');
  assert.deepEqual(run(false, ['inventory', 'attendance']), ['inventory', 'attendance'], '관리자 개인계정은 그대로');
  // showApp 두 분기 모두 적용
  assert.ok(html.includes('displayTabs(_personalMain(currentUser.visibleTabs.slice()));'));
  assert.ok(html.includes('displayTabs(_personalMain(tabs));'));
  // 모바일: 개인계정은 홈으로 덮지 않음 (관리자 개인계정은 예전처럼 홈)
  assert.ok(ui.includes("function personalMain() { return call('_isPersonalStaff') === true && state.tabs[0] === 'attendance'; }"));
  const al = ui.slice(ui.indexOf('function afterLogin()'), ui.indexOf('function onHome()'));
  assert.ok(al.indexOf("if (personalMain()) { syncActive('attendance'); return; }") > 0);
  assert.ok(al.indexOf('personalMain()') < al.indexOf("call('showTopHome')"));
});

test('가드: showTop 이 상담 화면을 라우팅 전에 막고 메인으로 · 딥링크/예약판도 같은 가드', () => {
  const st = slice('async function showTop(view, opts){', "if(view==='stockAlerts'");
  const g = st.indexOf("_CONSULT_VIEWS.indexOf(view)>=0 && !_consultAllowed()");
  assert.ok(g > 0);
  assert.ok(st.indexOf('_showPersonalMain();', g) > g && st.indexOf('return false;', g) > g);
  assert.ok(g < html.indexOf("_crmFocus(view==='crm');", html.indexOf('async function showTop(view, opts){')), '화면 전환보다 먼저');
  // ?open=crm 은 canSee(개인계정 false) 로 이미 막힘
  const q = slice('function _openFromQueryOnce(){', '// ─────');
  assert.ok(q.includes('CrmTab.lib.canSee(currentUser, isBizAdmin, isAdminHigh, canCrm)'));
  // 홈 행 노출 조건
  assert.ok(html.includes("surveyBtn.style.display=(_chartVisible && _consultAllowed())?'flex':'none'"));
  assert.ok(html.includes('CrmTab.syncButtons(CrmTab.lib.canSee(currentUser, isBizAdmin, isAdminHigh, canCrm))'));
  // 예약판 드로어 [상담 차트] — 버튼 숨김 + 라우터 차단 시 open 안 함
  assert.ok(bb.includes("if (routed === false) return;"));
  assert.ok(bb.includes("window._consultAllowed() !== false"));
  // 해시·마지막 탭 복원 경로는 없다 (생기면 이 가드를 같이 타야 함)
  assert.ok(!/location\.hash\s*=|addEventListener\('hashchange'/.test(html));
});

test('출퇴근 탭: 버튼이 공지·통계보다 위 (390×844 첫 화면에서 스크롤 없이)', () => {
  const t = slice('<div class="tab-content active" id="tab-attendance">', '<!-- OT 탭 -->');
  const btn = t.indexOf('id="checkInBtn"'), notice = t.indexOf('id="attNoticeSection"'), stats = t.indexOf('class="stats-grid"'), gps = t.indexOf('id="gpsStatus"');
  assert.ok(gps >= 0 && btn > gps && notice > btn && stats > notice);
  assert.ok(t.indexOf('id="closingChecklistCard"') > btn, '마감 체크리스트는 버튼 바로 아래');
  assert.ok(!html.includes('퇴근 버튼 위 "🌙'), '안내 문구도 위치에 맞춤');
});
