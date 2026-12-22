/**
 * mobile-nav.js 단위 테스트 — 통합앱 모바일 UI(2026-12-21, Slack 벤치마킹)
 *   실행: node --test test/ui
 *   확인: 계정 유형별 탭 구성 · 활성 탭 매핑 · 퀵 카드/더 보기 권한 · 11개 탭 도달 · 접힘 상태 직렬화
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const N = require('../../mobile-nav.js');

const PERSONAL = ['attendance', 'meal', 'ot', 'leave', 'info'];
const SHARED = ['inventory', 'receiving', 'wishlist', 'order'];   // displayTabs 가 order 를 붙인 결과
const ALL = ['attendance', 'meal', 'ot', 'leave', 'incentive', 'inventory', 'receiving', 'order', 'wishlist', 'fineshot', 'info'];

function legacyReach(opts, show) {
  const mobileTabs = N.buildMobileTabs(opts);
  const secs = N.moreSections({ tabs: opts.tabs, isShared: opts.isShared, isFineshotOnly: opts.isFineshotOnly, mobileTabs, show: show || {} });
  return { mobileTabs, secs, reach: N.reachableLegacyTabs(mobileTabs, secs) };
}

test('개인 기본 계정: 홈 · 근태 · 더 보기 (CRM 주소 있으면 상담 추가)', () => {
  assert.deepEqual(N.buildMobileTabs({ tabs: PERSONAL }), ['home', 'attendance', 'more']);
  assert.deepEqual(N.buildMobileTabs({ tabs: PERSONAL, crmVisible: true, crmOriginReady: true }), ['home', 'crm', 'attendance', 'more']);
  // 주소 미설정이면 상담 탭 없음
  assert.deepEqual(N.buildMobileTabs({ tabs: PERSONAL, crmVisible: true, crmOriginReady: false }), ['home', 'attendance', 'more']);
});

test('재고 쓰는 개인계정·관리자: 최대 5탭, 더 보기는 항상 마지막', () => {
  const t = N.buildMobileTabs({ tabs: ALL, crmVisible: true, crmOriginReady: true });
  assert.deepEqual(t, ['home', 'crm', 'inventory', 'attendance', 'more']);
  assert.ok(t.length <= 5);
  assert.equal(t[t.length - 1], 'more');
});

test('공용계정: 홈 · 재고 · 더 보기 — 근태 탭 없음, CRM 켠 공용계정은 상담 추가', () => {
  assert.deepEqual(N.buildMobileTabs({ tabs: SHARED, isShared: true }), ['home', 'inventory', 'more']);
  assert.deepEqual(N.buildMobileTabs({ tabs: SHARED, isShared: true, crmVisible: true, crmOriginReady: true }), ['home', 'crm', 'inventory', 'more']);
});

test('파인샷 단독은 탭바 숨김, 파인샷+내정보는 파인샷 · 더 보기', () => {
  assert.deepEqual(N.buildMobileTabs({ tabs: ['fineshot'], isFineshotSolo: true, isFineshotOnly: true }), []);
  assert.deepEqual(N.buildMobileTabs({ tabs: ['fineshot', 'info'], isFineshotOnly: true }), ['fineshot', 'more']);
});

test('활성 탭 매핑: CRM → 상담, 공지·요청 → 홈, 입고 → 재고, 식사 → 근태, 관리 뷰 → 더 보기', () => {
  const tabs = ['home', 'crm', 'inventory', 'attendance', 'more'];
  assert.equal(N.activeTabFor('crm', tabs), 'crm');
  for (const v of ['tophome', 'notice', 'request', 'survey', 'charting', 'handover', 'chat']) assert.equal(N.activeTabFor(v, tabs), 'home', v);
  for (const v of ['inventory', 'receiving', 'order', 'wishlist']) assert.equal(N.activeTabFor(v, tabs), 'inventory', v);
  for (const v of ['attendance', 'meal', 'ot', 'leave', 'incentive']) assert.equal(N.activeTabFor(v, tabs), 'attendance', v);
  for (const v of ['more', 'info', 'staffAdmin', 'erpDashboard', 'stockAlerts', 'dailySales']) assert.equal(N.activeTabFor(v, tabs), 'more', v);
  // 그룹 탭이 없는 계정은 더 보기
  assert.equal(N.activeTabFor('crm', ['home', 'attendance', 'more']), 'more');
  assert.equal(N.activeTabFor('meal', ['home', 'inventory', 'more']), 'more');
  assert.equal(N.activeTabFor('fineshot', ['fineshot', 'more']), 'fineshot');
  assert.equal(N.activeTabFor('fineshot', ['home', 'attendance', 'more']), 'more');
  assert.equal(N.activeTabFor('notice', []), null);
});

test('11개 예전 탭: visibleTabs 에 있는 탭은 전부 탭바 + 더 보기로 닿는다', () => {
  const cases = [
    { tabs: ALL },
    { tabs: PERSONAL },
    { tabs: ['attendance', 'meal', 'ot', 'leave', 'incentive', 'info'] },
    { tabs: SHARED, isShared: true },
    { tabs: ['fineshot', 'info'], isFineshotOnly: true },
    { tabs: ['inventory', 'order', 'info'] },
    { tabs: ['meal', 'leave'] }   // 출퇴근 없는 부분집합
  ];
  for (const c of cases) {
    const { reach } = legacyReach(c);
    assert.deepEqual([...reach].sort(), [...new Set(c.tabs)].sort(), JSON.stringify(c.tabs));
  }
});

test('공용계정 더 보기: 근태·내정보 없음, 입고·발주·비품만', () => {
  const { secs, reach } = legacyReach({ tabs: SHARED, isShared: true });
  assert.ok(!secs.find(s => s.key === 'hr'));
  for (const t of ['attendance', 'meal', 'ot', 'leave', 'incentive', 'info', 'fineshot']) assert.ok(!reach.includes(t), t);
  const work = secs.find(s => s.key === 'work').rows.map(r => r.key);
  assert.ok(work.includes('tab:receiving') && work.includes('tab:order') && work.includes('tab:wishlist'));
  // 관리 섹션은 권한 플래그가 없으면 통째로 없음
  assert.ok(!secs.find(s => s.key === 'admin'));
  // 로그아웃은 항상
  assert.ok(secs.find(s => s.key === 'app').rows.some(r => r.key === 'logout'));
});

test('관리 섹션은 넘겨준 권한 플래그만 그대로 (새 권한 없음)', () => {
  const mobileTabs = N.buildMobileTabs({ tabs: PERSONAL });
  const none = N.moreSections({ tabs: PERSONAL, mobileTabs, show: {} });
  assert.ok(!none.find(s => s.key === 'admin'));
  const admin = N.moreSections({ tabs: PERSONAL, mobileTabs, show: { staffAdmin: true, erpDashboard: true, stockAlerts: true, dailySales: true, adminSettings: true } });
  const keys = admin.find(s => s.key === 'admin').rows.map(r => r.key);
  assert.deepEqual(keys, ['staffAdmin', 'erpDashboard', 'stockAlerts', 'dailySales', 'adminSettings']);
  const ds = N.moreSections({ tabs: PERSONAL, mobileTabs, show: { dailySales: true } });
  assert.deepEqual(ds.find(s => s.key === 'admin').rows.map(r => r.key), ['dailySales']);
  // 홈에서 숨긴 행(시술시간·상담·평점)은 플래그 없으면 안 보인다
  const work = none.find(s => s.key === 'work').rows.map(r => r.key);
  for (const k of ['proctime', 'consult', 'rating', 'survey', 'charting', 'chat', 'crm']) assert.ok(!work.includes(k), k);
});

test('CRM 행은 탭바에 상담이 없을 때만 더 보기에', () => {
  const t1 = N.buildMobileTabs({ tabs: PERSONAL, crmVisible: true, crmOriginReady: true });
  const s1 = N.moreSections({ tabs: PERSONAL, mobileTabs: t1, show: { crm: true } });
  assert.ok(!s1.find(s => s.key === 'work').rows.some(r => r.key === 'crm'));
  const s2 = N.moreSections({ tabs: PERSONAL, mobileTabs: ['home', 'attendance', 'more'], show: { crm: true } });
  assert.ok(s2.find(s => s.key === 'work').rows.some(r => r.key === 'crm'));
});

test('수정요청 부제는 미완료 수, 퀵 카드와 같은 숫자', () => {
  const secs = N.moreSections({ tabs: PERSONAL, mobileTabs: ['home', 'more'], reqOpen: 4 });
  assert.equal(secs[0].rows.find(r => r.key === 'request').sub, '미완료 4건');
  const q = N.quickCards({ reqOpen: 4 });
  assert.equal(q.find(c => c.key === 'request').count, 4);
});

test('퀵 카드: 권한 있는 것만 · 숫자 정규화', () => {
  const base = N.quickCards({ noticeCount: 2, reqOpen: 0, todayLabel: '12/21(월)' });
  assert.deepEqual(base.map(c => c.key), ['notice', 'request']);
  assert.equal(base[0].sub, '12/21(월) · 공지 2건');
  assert.equal(base[1].sub, '0건');
  const crm = N.quickCards({ crmVisible: true, crmOriginReady: true, crmCount: 3 });
  assert.equal(crm[0].key, 'crm');
  assert.equal(crm[0].sub, '3건 대기');
  assert.deepEqual(crm[0].action, { view: 'crm' });
  assert.equal(N.quickCards({ crmVisible: true, crmOriginReady: true, crmCount: null })[0].sub, '0건 · 새 문의 없음');
  assert.equal(N.quickCards({ crmVisible: true, crmOriginReady: false }).find(c => c.key === 'crm'), undefined);
  assert.equal(N.quickCards({ crmVisible: false, crmOriginReady: true }).find(c => c.key === 'crm'), undefined);
  const att = N.quickCards({ hasAttendance: true, attIn: '09:01', attOut: '-' }).find(c => c.key === 'attendance');
  assert.equal(att.sub, '출근 09:01');
  assert.deepEqual(att.action, { tab: 'attendance' });
  assert.equal(N.quickCards({ hasAttendance: true, attIn: '-', attOut: '-' }).find(c => c.key === 'attendance').sub, '출근 전');
  const pur = N.quickCards({ canPurchase: true, purchaseCount: 5 }).find(c => c.key === 'purchase');
  assert.equal(pur.sub, '5건 처리 대기');
  assert.equal(N.quickCards({ canPurchase: false, purchaseCount: 5 }).find(c => c.key === 'purchase'), undefined);
});

test('빠른 등록(FAB): 권한 없는 항목 제외', () => {
  const p = N.fabActions({ tabs: PERSONAL }).map(a => a.key);
  assert.deepEqual(p, ['request', 'notice']);
  const s = N.fabActions({ tabs: SHARED, isShared: true, canPurchase: true, canPrep: true }).map(a => a.key);
  assert.deepEqual(s, ['request', 'notice', 'wishlist', 'purchase', 'prep']);
  const f = N.fabActions({ tabs: ['fineshot', 'info'], isFineshotOnly: true }).map(a => a.key);
  assert.deepEqual(f, ['fineshot']);
  assert.deepEqual(N.fabActions({ tabs: PERSONAL })[0].action, { view: 'request', focus: 'reqTextInput' });
});

test('아코디언 접힘 상태 직렬화', () => {
  assert.deepEqual(N.parseCollapsed(null), {});
  assert.deepEqual(N.parseCollapsed('not json'), {});
  assert.deepEqual(N.parseCollapsed('{"a":1}'), {});
  assert.deepEqual(N.parseCollapsed('["work","",3,"admin"]'), { work: true, admin: true });
  assert.equal(N.serializeCollapsed({ work: true, admin: true, x: false }), '["admin","work"]');
  let st = N.toggleCollapsed({}, 'work');
  assert.deepEqual(st, { work: true });
  st = N.toggleCollapsed(st, 'work');
  assert.deepEqual(st, {});
  const orig = { a: true };
  N.toggleCollapsed(orig, 'b');
  assert.deepEqual(orig, { a: true }, '입력 불변');
  assert.equal(N.COLLAPSE_KEY, 'lumi_home_collapsed_v1');
});

test('아바타 글자', () => {
  assert.equal(N.avatarInitial('유경훈'), '유');
  assert.equal(N.avatarInitial('kevin'), 'K');
  assert.equal(N.avatarInitial(''), '?');
  assert.equal(N.avatarInitial(null), '?');
});

test('지시서 이름 별칭: fabItems = fabActions · tabForView = activeTabFor', () => {
  assert.equal(N.fabItems, N.fabActions);
  assert.equal(N.tabForView, N.activeTabFor);
  // 공용계정: 비품요청·구매요청함·시술준비, 파인샷 없음
  const keys = N.fabItems({ isShared: true, tabs: ['inventory', 'receiving', 'wishlist'], canPurchase: true, canPrep: true }).map(x => x.key);
  assert.deepEqual(keys, ['request', 'notice', 'wishlist', 'purchase', 'prep']);
  // 재고 권한 없는 개인계정: 구매요청함·시술준비·비품요청 안 보임
  const k2 = N.fabItems({ tabs: ['attendance', 'meal', 'info'], canPurchase: false, canPrep: false }).map(x => x.key);
  assert.deepEqual(k2, ['request', 'notice']);
  assert.equal(N.tabForView('crm', ['home', 'crm', 'more']), 'crm');
});

test("2/2: 더 보기에서 연 화면은 '더 보기' 활성 유지 (홈·탭 이동 시 origin 비움)", () => {
  const tabs = ['home', 'attendance', 'more'];
  for (const v of ['notice', 'request', 'handover', 'meal', 'staffAdmin', 'charting']) assert.equal(N.activeTabFor(v, tabs, 'more'), 'more', v);
  assert.equal(N.activeTabFor('tophome', tabs, 'more'), 'home');
  assert.equal(N.activeTabFor('notice', tabs, null), 'home');
  assert.equal(N.activeTabFor('meal', tabs), 'attendance');
  assert.equal(N.activeTabFor('notice', [], 'more'), null);   // 파인샷 단독(탭바 없음)
});

test('2/2: 퀵 카드 오늘 일정·공지 부제 = 날짜 · 진료일정 요약 · 공지 N건', () => {
  const c = N.quickCards({ noticeCount: 2, todayLabel: '12/21(월)', scheduleLabel: '  🏥 정상진료\n  🏖 김OO 연차 외 2명  ' });
  const n = c.find(x => x.key === 'notice');
  assert.equal(n.title, '오늘 일정·공지');
  assert.ok(n.sub.startsWith('12/21(월) · '));
  assert.ok(n.sub.endsWith(' · 공지 2건'));
  assert.ok(n.sub.includes('…'), '긴 일정은 줄임');
  const e = N.quickCards({ noticeCount: 0 }).find(x => x.key === 'notice');
  assert.equal(e.sub, '공지 0건');
  // 3장 기본: CRM 권한 계정 = 대기 문의 · 오늘 일정·공지 · 수정요청
  const k = N.quickCards({ crmVisible: true, crmOriginReady: true, crmCount: 0 }).map(x => x.key);
  assert.deepEqual(k, ['crm', 'notice', 'request']);
  // CRM 주소 미설정이면 대기 문의 카드 없음
  assert.ok(!N.quickCards({ crmVisible: true, crmOriginReady: false }).some(x => x.key === 'crm'));
});

test('2/2: collapseState 별칭 — 첫 사용자 전부 펼침, 왕복 복원', () => {
  const C = N.collapseState;
  assert.equal(C.KEY, 'lumi_home_collapsed_v1');
  assert.deepEqual(C.parse(null), {});
  assert.deepEqual(C.parse('not json'), {});
  const s = C.toggle(C.toggle({}, 'work'), 'admin');
  assert.deepEqual(C.parse(C.serialize(s)), { admin: true, work: true });
  assert.deepEqual(C.toggle(s, 'work'), { admin: true });
});

test('2/2: 6유형 누락 체크 — 예전에 닿던 탭은 전부 탭바 + 더 보기로 닿는다', () => {
  const cases = {
    personal: { tabs: PERSONAL },
    adminHigh: { tabs: ALL, crmVisible: true, crmOriginReady: true },
    bizAdmin: { tabs: ALL, crmVisible: true, crmOriginReady: true },
    sharedStaff: { tabs: SHARED, isShared: true },
    fineshotPlusInfo: { tabs: ['fineshot', 'info'], isFineshotOnly: true },
    sharedCrm: { tabs: SHARED, isShared: true, crmVisible: true, crmOriginReady: true }
  };
  for (const [name, o] of Object.entries(cases)) {
    const { reach } = legacyReach(o);
    assert.deepEqual(reach, N.LEGACY_TABS.filter(t => o.tabs.includes(t)), name);
  }
  // 파인샷 단독: 탭바 없음 — 예전처럼 파인샷 화면 하나만
  assert.deepEqual(N.buildMobileTabs({ tabs: ['fineshot'], isFineshotSolo: true }), []);
});

test('🩺 상담 차트: consultChart 화면은 탭바 홈 활성 유지', () => {
  assert.equal(N.activeTabFor('consultChart', ['home', 'more']), 'home');
  assert.equal(N.VIEW_GROUP.consultChart, 'home');
});

test('🩺 상담 차트: 더 보기 업무 섹션 행은 show.consultChart 일 때만', () => {
  const mobileTabs = ['home', 'more'];
  const on = N.moreSections({ tabs: PERSONAL, mobileTabs, show: { consultChart: true } });
  const row = on.find(s => s.key === 'work').rows.find(r => r.key === 'consultChart');
  assert.ok(row);
  assert.equal(row.action.view, 'consultChart');
  const off = N.moreSections({ tabs: PERSONAL, mobileTabs, show: { consultChart: false } });
  assert.ok(!off.find(s => s.key === 'work').rows.some(r => r.key === 'consultChart'));
});

test('📅 예약판: 활성 탭은 홈', () => {
  assert.equal(N.activeTabFor('booking', ['home', 'attendance', 'more']), 'home');
  assert.equal(N.activeTabFor('booking', ['home', 'crm', 'inventory', 'attendance', 'more']), 'home');
});

test('📅 예약판: 더 보기 업무 섹션 행은 show.booking 일 때만', () => {
  const mobileTabs = ['home', 'attendance', 'more'];
  const work = secs => (secs.find(s => s.key === 'work') || { rows: [] }).rows || [];
  const on = work(N.moreSections({ tabs: ['attendance'], mobileTabs, show: { booking: true } }));
  const row = on.find(r => r && r.key === 'booking');
  assert.ok(row, '예약판 행');
  assert.equal(row.action.view, 'booking');
  for (const show of [{ booking: false }, {}]) {
    const off = work(N.moreSections({ tabs: ['attendance'], mobileTabs, show }));
    assert.ok(!off.some(r => r && r.key === 'booking'));
  }
});

test('🗂 데스크 현황판: 탭바 홈 활성 · 더 보기 업무 행은 show.consultBoard 일 때만 · 하단 탭 추가 없음', () => {
  assert.equal(N.VIEW_GROUP.consultBoard, 'home');
  assert.equal(N.activeTabFor('consultBoard', ['home', 'crm', 'inventory', 'more']), 'home');
  const mobileTabs = ['home', 'more'];
  const work = (secs) => secs.find(s => s.key === 'work').rows;
  const row = work(N.moreSections({ tabs: ['attendance'], mobileTabs, show: { consultBoard: true } })).find(r => r && r.key === 'consultBoard');
  assert.ok(row); assert.equal(row.action.view, 'consultBoard');
  assert.ok(!work(N.moreSections({ tabs: ['attendance'], mobileTabs, show: {} })).some(r => r && r.key === 'consultBoard'));
});
