/**
 * staff.html 구조 회귀 테스트 — 모바일 UI 리뉴얼(2026-12-21)이 기존 id·탭·PWA 마커를 지웠는지 확인
 *   실행: node --test test/ui
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const html = readFileSync(join(ROOT, 'staff.html'), 'utf8');

test('예전 하단 탭 11개(data-tab)와 tab-* 화면이 그대로 있다', () => {
  for (const t of ['attendance', 'meal', 'ot', 'leave', 'incentive', 'inventory', 'receiving', 'order', 'wishlist', 'fineshot', 'info']) {
    assert.ok(html.includes(`class="nav-item${t === 'attendance' ? ' active' : ''}" data-tab="${t}"`), 'nav ' + t);
    assert.ok(html.includes(`id="tab-${t}"`), 'tab-' + t);
  }
  for (const v of ['tophome', 'crm', 'notice', 'request', 'handover', 'survey', 'charting', 'more', 'staffAdmin', 'erpDashboard', 'stockAlerts', 'dailySales']) {
    assert.ok(html.includes(`id="tab-${v}"`), 'tab-' + v);
  }
});

test('JS 가 직접 만지는 id 와 PWA/배지 마커 유지', () => {
  for (const id of ['crmPushBtn', 'crmFrame', 'crmEmpty', 'crmTitle', 'topHomeCrmBtn', 'topHomeRequestHeader', 'topHomeNoticeHeader',
    'topHomeNoticeInline', 'topHomeRequestInline', 'topHomeTodayStatus', 'topHomeRequestCount', 'topHomeNoticeToday', 'mainBottomNav',
    'btnAdminSettings', 'userName', 'attNoticeSection', 'muiQuick', 'muiMoreBody', 'muiFab', 'muiAvatarBtn']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(html.includes('<link rel="manifest" href="/manifest.webmanifest">'));
  assert.ok(html.includes('apple-mobile-web-app-capable'));
  assert.ok(html.includes('<meta name="apple-mobile-web-app-status-bar-style" content="default">'));
  assert.ok(html.includes('<meta name="theme-color" content="#9a8b7a">'));
  assert.ok(html.includes('viewport-fit=cover'));
  assert.ok(html.includes('class="logout-btn" onclick="logout()">LOGOUT</button>'), 'PC LOGOUT 버튼 유지');
});

test("라우터에 showTop('more') 케이스 · 활성 동기화 훅", () => {
  assert.ok(/if\(view==='more'\)\{\s*if\(window\.MobileUi\) MobileUi\.renderMore\(\);/.test(html));
  assert.ok(html.includes('MobileUi.setTabs(visibleList)'));
  assert.ok(html.includes('MobileUi.afterLogin()'));
  assert.ok(html.includes('MobileUi.onHome()'));
  assert.ok(html.includes("MobileUi.syncActive('inventory')"));
  assert.ok(html.includes("MobileUi.syncActive('fineshot')"));
  assert.ok(html.includes('MobileUi.syncActive(this.dataset.tab)'));
  assert.ok(html.includes('MobileUi.syncActive(view)'));
});

test('스크립트 순서: crm-tab.js → mobile-nav.js → mobile-ui.js', () => {
  const a = html.indexOf('src="crm-tab.js'), b = html.indexOf('src="mobile-nav.js'), c = html.indexOf('src="mobile-ui.js');
  assert.ok(a > 0 && b > a && c > b);
});

test('모바일 스타일은 미디어 쿼리 안에 격리 · safe-area 반영', () => {
  const start = html.indexOf('🎨 모바일 UI (2026-12-21');
  assert.ok(start > 0);
  const block = html.slice(start, html.indexOf('</style>', start));
  assert.ok(block.includes('@media (max-width:767.98px)'));
  assert.ok(block.includes('env(safe-area-inset-top)'));
  assert.ok(block.includes('env(safe-area-inset-bottom)'));
  assert.ok(block.includes('@supports not'));
  // 중괄호 짝
  const open = (block.match(/\{/g) || []).length, close = (block.match(/\}/g) || []).length;
  assert.equal(open, close);
  // 기본(PC)에서 새 요소 숨김
  assert.ok(/\.mui-logo-m,\.mui-title-m,\.mui-avatar,\.mui-quick,\.mui-fab,\.mui-tab,[^{]*\{display:none\}/.test(block));
});

test('홈 아코디언 헤더 6개 (aria-expanded)', () => {
  for (const k of ['notice', 'request', 'work', 'comm', 'links', 'admin']) {
    assert.ok(new RegExp(`data-mui-acc="${k}" aria-expanded="true"`).test(html), k);
  }
  // _homeSyncSections 가 쓰는 .home-sec-list 구조 유지
  assert.equal((html.match(/<div class="home-sec-list">/g) || []).length, 4);
});

test('인라인 <script> 와 새 JS 문법 (node --check)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'staff-js-'));
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m, i = 0;
  while ((m = re.exec(html))) {
    const f = join(dir, `inline-${i++}.js`);
    writeFileSync(f, m[1]);
    execFileSync(process.execPath, ['--check', f]);
  }
  assert.ok(i >= 2);
  for (const f of ['mobile-nav.js', 'mobile-ui.js']) execFileSync(process.execPath, ['--check', join(ROOT, f)]);
});

test('디자인 토큰 8/16/24 · 48px 터치 · 탭바/헤더 높이', () => {
  for (const t of ['--sp-1:8px', '--sp-2:16px', '--sp-3:24px', '--tap-min:48px', '--tap-gap:8px', '--app-header-h:56px', '--app-tabbar-h:60px', '--app-tabbar-gap:10px', '--fab-size:54px']) {
    assert.ok(html.includes(t), t);
  }
  // 기존 PC 토큰 값 유지
  assert.ok(html.includes('--r:14px;--r-sm:8px;--r-pill:999px'));
});

test('2/2: 오늘 진료일정 칩 갱신 때 퀵 카드도 다시 그림 · 새 JS 캐시 버전', () => {
  const i = html.indexOf('function _renderHomeTodayStatus(){');
  assert.ok(i > 0);
  assert.ok(html.slice(i, i + 400).includes('MobileUi.renderQuick()'));
  assert.ok(html.includes('mobile-nav.js?v=20261222d') && html.includes('mobile-ui.js?v=20261222d'));
  const ui = readFileSync(join(ROOT, 'mobile-ui.js'), 'utf8');
  assert.ok(ui.includes("runAction(r.action, 'more')"), '더 보기 행 → origin more');
  assert.ok(ui.includes('window._renderHomeBadges = refreshBadges'));
  assert.ok(!/setAppBadge\(|localStorage\.setItem\('lumi_app_badge_count'/.test(ui), '배지 저장·setAppBadge 는 건드리지 않음');
});

test('🩺 상담 차트 마커: 홈 행 · 탭 · 마운트 · 라우터 · 스크립트 순서', () => {
  assert.ok(html.includes('id="topHomeConsultChartBtn"'));
  assert.ok(html.includes(`onclick="showTop('consultChart')"`));
  assert.ok(html.includes('id="tab-consultChart"') && html.includes('id="consultChartBody"'));
  assert.ok(/view==='consultChart'\)\{\s*if\(window\.ConsultChartTab\) ConsultChartTab\.open\(\);/.test(html));
  assert.ok(html.includes("consultChartBtn.style.display=(_chartVisible && _consultAllowed())?'flex':'none'"));
  const order = ['crm-tab.js', 'mobile-nav.js', 'mobile-ui.js', 'consult-chart-lib.js', 'consult-chart-tab.js', 'version-check.js'].map(f => html.indexOf('<script src="' + f));
  order.forEach((i, k) => assert.ok(i > 0, 'script ' + k));
  for (let k = 1; k < order.length; k++) assert.ok(order[k] > order[k - 1], 'order ' + k);
  // 홈 행은 상담 차팅 행 바로 위
  assert.ok(html.indexOf('id="topHomeConsultChartBtn"') < html.indexOf('id="topHomeChartingBtn"'));
  const ui = readFileSync(join(ROOT, 'mobile-ui.js'), 'utf8');
  assert.ok(ui.includes("consultChart: shown('topHomeConsultChartBtn')"));
});

test('🩺 상담 차트 스크립트 문법 · 스타일 격리(cc- 접두사, 모바일 규칙은 767.98px 미디어쿼리 안)', () => {
  for (const f of ['consult-chart-lib.js', 'consult-chart-tab.js']) execFileSync(process.execPath, ['--check', join(ROOT, f)]);
  const tab = readFileSync(join(ROOT, 'consult-chart-tab.js'), 'utf8');
  assert.ok(tab.includes("st.id = 'ccStyle'"));
  assert.ok(tab.includes("'@media (max-width:767.98px){'"));
  assert.ok(!/mainBottomNav|muiQuick|muiMoreBody|muiFab|muiSheet/.test(tab), '모바일 UI 구조를 건드리지 않음');
});

test('📅 예약판 마커: 홈 행(상담 차트 행 위) · 노출 · 탭 · 마운트 · 라우터', () => {
  assert.ok(html.includes('id="topHomeBookingBtn"') && html.includes(`onclick="showTop('booking')"`));
  assert.ok(html.indexOf('id="topHomeBookingBtn"') < html.indexOf('id="topHomeConsultChartBtn"'));
  assert.ok(html.includes("if(bookingBtn) bookingBtn.style.display='flex';"));
  assert.ok(html.includes('id="tab-booking"') && html.includes('id="bookingBoardBody"'));
  assert.ok(html.indexOf('id="tab-consultChart"') < html.indexOf('id="tab-booking"'));
  assert.ok(/view==='booking'\)\{\s*if\(window\.BookingBoardTab\) BookingBoardTab\.open\(\);/.test(html));
  const ui = readFileSync(join(ROOT, 'mobile-ui.js'), 'utf8');
  assert.ok(ui.includes("booking: shown('topHomeBookingBtn')"));
});

test('📅 예약판 스크립트: consult-chart-tab.js 다음 · booking-lib → booking-board-tab → version-check.js', () => {
  const order = ['consult-chart-tab.js', 'booking-lib.js', 'booking-board-tab.js', 'version-check.js'].map(f => html.indexOf('<script src="' + f));
  order.forEach((i, k) => assert.ok(i > 0, 'script ' + k));
  for (let k = 1; k < order.length; k++) assert.ok(order[k] > order[k - 1], 'order ' + k);
  for (const f of ['booking-lib.js', 'booking-board-tab.js']) execFileSync(process.execPath, ['--check', join(ROOT, f)]);
});

test('📅 예약판 연결은 모바일 UI 구조를 건드리지 않음 (하단 탭 추가 없음)', () => {
  const nav = html.slice(html.indexOf('id="mainBottomNav"'), html.indexOf('id="mainBottomNav"') + 4000);
  assert.ok(!nav.includes('booking'));
  const tab = readFileSync(join(ROOT, 'consult-chart-tab.js'), 'utf8');
  assert.ok(tab.includes("collection('appointments').doc(d.appointmentId).update({ visitId: ref.id"));
  assert.ok(/catch \(e\) \{ console\.warn\('\[consult\] 예약 visitId 기록 실패/.test(tab), 'visitId 실패는 무시');
});

test('🗂 데스크 현황판: 홈 행(예약판 위) · 탭 마운트 · 라우터 · 상담 화면 가드 · 노출 조건 · 스크립트 순서', () => {
  assert.ok(html.includes('id="topHomeConsultBoardBtn"') && html.includes(`onclick="showTop('consultBoard')"`));
  assert.ok(html.indexOf('id="topHomeConsultBoardBtn"') < html.indexOf('id="topHomeBookingBtn"'));
  assert.ok(html.includes('id="tab-consultBoard"') && html.includes('id="consultBoardBody"'));
  assert.ok(/view==='consultBoard'\)\{\s*if\(window\.ConsultBoardTab\) ConsultBoardTab\.open\(\);/.test(html));
  assert.ok(html.includes("const _CONSULT_VIEWS=['crm','consult','consultChart','consultBoard','survey'];"));
  assert.ok(html.includes("consultBoardBtn.style.display=((isBizAdmin || isAdminHigh || canCrm) && _consultAllowed())?'flex':'none'"));
  const order = ['booking-board-tab.js', 'consult-board-lib.js', 'consult-board-tab.js', 'version-check.js'].map(f => html.indexOf('<script src="' + f));
  assert.ok(order.every(i => i > 0) && order.every((v, i) => i === 0 || v > order[i - 1]), String(order));
  assert.equal((html.match(/class="nav-item[^"]*" data-tab=/g) || []).length >= 11, true);
  const ui = readFileSync(join(ROOT, 'mobile-ui.js'), 'utf8');
  assert.ok(ui.includes("consultBoard: shown('topHomeConsultBoardBtn')"));
});
