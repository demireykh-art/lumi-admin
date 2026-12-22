/* ===========================================================
   mobile-nav.js — 통합앱 모바일 UI(2026-12-21, Slack iOS 벤치마킹) 순수 로직
   -----------------------------------------------------------
   · 화면·DOM·Firestore 없음. 입력(권한 플래그·visibleTabs)만 보고 결과를 돌려준다.
   · 화면 쪽은 mobile-ui.js(window.MobileUi) 가 이 파일(window.MobileNav)을 부른다.
   · 권한 판단은 새로 만들지 않는다 — 호출하는 쪽이 기존 조건(visibleTabs·isSharedAccount·
     CrmTab.lib.canSee·_isStockAdminUser·홈 행 노출 여부 등)을 그대로 플래그로 넘긴다.
   · Node 단위 테스트: test/ui/mobile-nav.test.mjs
   =========================================================== */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;   // Node 테스트
  if (root) root.MobileNav = api;                                           // 브라우저
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  /** 예전 하단 탭 11개 (data-tab) — 어떤 계정이든 visibleTabs 에 있는 탭은 새 탭바 + 더 보기로 반드시 닿아야 한다 */
  var LEGACY_TABS = ['attendance', 'meal', 'ot', 'leave', 'incentive', 'inventory', 'receiving', 'order', 'wishlist', 'fineshot', 'info'];

  var TAB_DEFS = {
    home: { icon: '🏠', label: '홈' },
    crm: { icon: '💬', label: '상담' },
    inventory: { icon: '📦', label: '재고' },
    attendance: { icon: '📅', label: '근태' },
    fineshot: { icon: '✨', label: '파인샷' },
    more: { icon: '⋯', label: '더 보기' }
  };

  function has(list, x) { return Array.isArray(list) && list.indexOf(x) >= 0; }

  /**
   * 모바일 하단 알약 탭 목록.
   * opts { tabs(displayTabs 결과 — order 자동 추가 포함), isShared, crmVisible, crmOriginReady,
   *        isFineshotSolo, isFineshotOnly }
   * → ['home','crm','inventory','attendance','more'] 처럼 순서 고정, '더 보기' 는 항상 마지막.
   *   파인샷 단독(탭 1개) 계정은 [] (탭바 숨김 — 예전과 같음).
   */
  function buildMobileTabs(opts) {
    opts = opts || {};
    var tabs = opts.tabs || [];
    if (opts.isFineshotSolo) return [];
    if (opts.isFineshotOnly) return ['fineshot', 'more'];
    var out = ['home'];
    if (opts.crmVisible && opts.crmOriginReady) out.push('crm');
    if (has(tabs, 'inventory') || opts.isShared) out.push('inventory');
    if (!opts.isShared && has(tabs, 'attendance')) out.push('attendance');
    out.push('more');
    return out;
  }

  // 화면(view / data-tab) → 탭바 그룹
  var VIEW_GROUP = {
    tophome: 'home', notice: 'home', request: 'home', handover: 'home', survey: 'home',
    charting: 'home', chartingEdit: 'home', chartingTimeline: 'home', consult: 'home', consultChart: 'home', consultBoard: 'home', booking: 'home',
    proctime: 'home', rating: 'home', chat: 'home', chatThread: 'home', chatSettings: 'home',
    feeschedule: 'home',
    crm: 'crm',
    inventory: 'inventory', receiving: 'inventory', order: 'inventory', wishlist: 'inventory', invPrep: 'inventory',
    attendance: 'attendance', meal: 'attendance', ot: 'attendance', leave: 'attendance', incentive: 'attendance',
    fineshot: 'fineshot',
    info: 'more', more: 'more',
    staffAdmin: 'more', dailySales: 'more', sns: 'more', stockAlerts: 'more', erpDashboard: 'more'
  };
  /**
   * 지금 화면에서 켜 둘 탭. 그룹 탭이 이 계정에 없으면 '더 보기'(그것도 없으면 첫 탭).
   * origin === 'more' — '더 보기' 목록에서 연 화면이면 홈 외의 어떤 화면이든 '더 보기' 활성을 유지한다
   * (탭바·홈으로 이동하면 호출하는 쪽이 origin 을 비운다).
   */
  function activeTabFor(view, mobileTabs, origin) {
    mobileTabs = mobileTabs || [];
    if (origin === 'more' && view !== 'tophome' && has(mobileTabs, 'more')) return 'more';
    var g = VIEW_GROUP[view] || 'home';
    if (has(mobileTabs, g)) return g;
    if (g === 'fineshot' && has(mobileTabs, 'more')) return 'more';
    if (has(mobileTabs, 'more')) return 'more';
    return mobileTabs[0] || null;
  }

  function n0(x) { var n = Number(x); return isFinite(n) && n > 0 ? Math.floor(n) : 0; }

  /**
   * 홈 최상단 퀵 카드.
   * opts { crmVisible, crmOriginReady, crmCount, noticeCount, todayLabel, scheduleLabel, reqOpen,
   *        hasAttendance, attIn, attOut, canPurchase, purchaseCount }
   * → [{key, icon, title, sub, count, action}]
   */
  function quickCards(opts) {
    opts = opts || {};
    var cards = [];
    if (opts.crmVisible && opts.crmOriginReady) {
      var c = n0(opts.crmCount);
      cards.push({ key: 'crm', icon: '💬', title: '대기 문의', count: c,
        sub: c ? c + '건 대기' : '0건 · 새 문의 없음', action: { view: 'crm' } });
    }
    var nc = n0(opts.noticeCount);
    var sched = String(opts.scheduleLabel || '').replace(/\s+/g, ' ').trim();
    if (sched.length > 14) sched = sched.slice(0, 13) + '…';
    cards.push({ key: 'notice', icon: '📅', title: '오늘 일정·공지',
      count: nc, sub: [opts.todayLabel, sched, '공지 ' + nc + '건'].filter(Boolean).join(' · '), action: { view: 'notice' } });
    var rq = n0(opts.reqOpen);
    cards.push({ key: 'request', icon: '💡', title: '수정요청', count: rq,
      sub: rq ? '미완료 ' + rq + '건' : '0건', action: { view: 'request' } });
    if (opts.hasAttendance) {
      var ain = opts.attIn && opts.attIn !== '-' ? opts.attIn : '';
      var aout = opts.attOut && opts.attOut !== '-' ? opts.attOut : '';
      cards.push({ key: 'attendance', icon: '📅', title: '출퇴근', count: 0,
        sub: aout ? '퇴근 ' + aout : (ain ? '출근 ' + ain : '출근 전'), action: { tab: 'attendance' } });
    }
    if (opts.canPurchase) {
      var pc = n0(opts.purchaseCount);
      cards.push({ key: 'purchase', icon: '🛒', title: '구매 요청함', count: pc,
        sub: pc ? pc + '건 처리 대기' : '0건', action: { fn: 'openPurchaseRequestsView' } });
    }
    return cards;
  }

  /**
   * '더 보기' 화면 섹션.
   * opts {
   *   tabs, isShared, isFineshotOnly, mobileTabs,
   *   reqOpen, userName, userSub,
   *   show: { notice, request, handover, survey, charting, consult, proctime, rating, chat, crm,
   *           prep, staffAdmin, stockAlerts, erpDashboard, dailySales, sns, adminSettings,
   *           siteAdmin, crmPush, adminPush },
   *   crmPushLabel
   * }
   * 행: {key, icon, title, sub, action:{view}|{tab}|{fn,args}|{href}}
   */
  function moreSections(opts) {
    opts = opts || {};
    var tabs = opts.tabs || [];
    var s = opts.show || {};
    var mobileTabs = opts.mobileTabs || [];
    var secs = [];
    function sec(key, label, rows) { rows = rows.filter(Boolean); if (rows.length) secs.push({ key: key, label: label, rows: rows }); }
    function tabRow(tab, icon, title, sub) { return has(tabs, tab) ? { key: 'tab:' + tab, icon: icon, title: title, sub: sub, action: { tab: tab } } : null; }

    var rq = n0(opts.reqOpen);
    var inTabbar = function (t) { return has(mobileTabs, t); };

    sec('work', '업무', opts.isFineshotOnly ? [
      tabRow('fineshot', '✨', '파인샷', '시술 기록 · 통계')
    ] : [
      s.notice !== false ? { key: 'notice', icon: '📢', title: '공지 · 일정', sub: '진료일정 · 연차 · 오늘 공지', action: { view: 'notice' } } : null,
      s.request !== false ? { key: 'request', icon: '💡', title: '수정요청사항', sub: rq ? '미완료 ' + rq + '건' : '미완료 없음', action: { view: 'request' } } : null,
      s.handover ? { key: 'handover', icon: '📚', title: '직원 교육 · 인계', sub: '부서별 교육자료 · 인수인계 메모', action: { view: 'handover' } } : null,
      s.survey ? { key: 'survey', icon: '📝', title: '만족도 설문', sub: 'QR 익명 응답 · 이름·차트번호 매칭', action: { view: 'survey' } } : null,
      s.consultChart ? { key: 'consultChart', icon: '🩺', title: '상담 차트', sub: '3열 차트 · 오더 · 금액 · 베가스 복사', action: { view: 'consultChart' } } : null,
      s.consultBoard ? { key: 'consultBoard', icon: '🗂', title: '데스크 현황판', sub: '예약 → 접수·진행 → 수납', action: { view: 'consultBoard' } } : null,
      s.booking ? { key: 'booking', icon: '📅', title: '예약판', sub: '3트랙 예약 현황 · 수기 등록', action: { view: 'booking' } } : null,
      s.charting ? { key: 'charting', icon: '📋', title: '상담 차팅', sub: '진단·플랜·오더·경과 기록', action: { view: 'charting' } } : null,
      s.consult ? { key: 'consult', icon: '🩺', title: '상담', sub: '고민 → 시술 → 오더', action: { view: 'consult' } } : null,
      s.crm && !inTabbar('crm') ? { key: 'crm', icon: '💬', title: '상담 CRM', sub: '070 AI 접수 · 통합 수신함', action: { view: 'crm' } } : null,
      s.proctime ? { key: 'proctime', icon: '⏱️', title: '시술시간', sub: '체류·시술·마취 시간 기록', action: { view: 'proctime' } } : null,
      s.rating ? { key: 'rating', icon: '⭐', title: '제품 평점', sub: '상품·오더별 별점 평가', action: { view: 'rating' } } : null,
      s.chat ? { key: 'chat', icon: '🗨️', title: '고객 채팅', sub: '카카오·네이버 문의 통합 상담', action: { view: 'chat' } } : null,
      has(tabs, 'inventory') && !inTabbar('inventory') ? tabRow('inventory', '📦', '재고', '파트별 재고 · 실사') : null,
      s.prep ? { key: 'prep', icon: '🧪', title: '시술준비', sub: '시술별 준비방법 (재고)', action: { fn: 'showInvPrep' } } : null,
      tabRow('receiving', '📥', '입고', '입고 등록 · 최근 입고'),
      tabRow('order', '📊', '발주분석', '사용량 기반 발주 제안'),
      tabRow('wishlist', '🛍️', '비품 구매 요청', '필요한 비품 요청 · 내역'),
      tabRow('fineshot', '✨', '파인샷', '시술 기록 · 통계')
    ]);

    if (!opts.isShared) {
      sec('hr', '근태', [
        !inTabbar('attendance') ? tabRow('attendance', '📅', '출퇴근', '출근 · 퇴근 · 누락 신청') : null,
        tabRow('meal', '🍽', '식사', '식대 · 영수증'),
        tabRow('ot', '⏰', 'OT', '연장근무 기록'),
        tabRow('leave', '🏖', '연차', '신청 · 잔여 연차'),
        tabRow('incentive', '💎', '인센티브', '이번 달 인센티브')
      ]);
    }

    sec('admin', '관리', [
      s.staffAdmin ? { key: 'staffAdmin', icon: '👥', title: 'STAFF 관리', sub: '근태·연차 승인 · 캘린더 · 급여', action: { view: 'staffAdmin' } } : null,
      s.erpDashboard ? { key: 'erpDashboard', icon: '📊', title: '경영 대시보드', sub: '시술·제품 ROI · 로스', action: { view: 'erpDashboard' } } : null,
      s.stockAlerts ? { key: 'stockAlerts', icon: '🚨', title: '비정상 재고 알림', sub: '실사 오차 · 기록 없는 출고', action: { view: 'stockAlerts' } } : null,
      s.dailySales ? { key: 'dailySales', icon: '💵', title: '매출 결산', sub: '마감결산표 · 일별/월별 매출', action: { view: 'dailySales' } } : null,
      s.sns ? { key: 'sns', icon: '📣', title: 'SNS', sub: '촬영 슬레이트 · 영상 대장', action: { view: 'sns' } } : null,
      s.adminSettings ? { key: 'adminSettings', icon: '⚙️', title: '관리자 설정', sub: '공용계정 · 권한 스위치', action: { fn: 'openAdminSettings' } } : null
    ]);

    sec('app', '앱', [
      tabRow('info', '👤', '내정보', (opts.userName || '') + (opts.userSub ? ' · ' + opts.userSub : '') || '급여명세서 · 계정 정보'),
      s.crmPush ? { key: 'crmPush', icon: '🔔', title: '문의 알림', sub: opts.crmPushLabel || '이 기기로 새 문의 알림 · 아이콘 배지', action: { fn: 'enableCrmInquiryPush' } } : null,
      s.adminPush ? { key: 'adminPush', icon: '🌙', title: '관리자 마감 알림', sub: '퇴근 마감 미완료 푸시 (대표원장)', action: { fn: 'enableAdminPush' } } : null,
      { key: 'homepage', icon: '🌐', title: '홈페이지', sub: 'lumiclinic.co.kr — 새 창', action: { href: 'https://www.lumiclinic.co.kr' } },
      s.siteAdmin ? { key: 'siteAdmin', icon: '🛠️', title: '홈페이지 관리자', sub: '홈페이지 콘텐츠 관리 — 새 창', action: { href: 'https://www.lumiclinic.co.kr/admin.html' } } : null,
      { key: 'logout', icon: '🚪', title: '로그아웃', sub: '이 기기에서 로그아웃', action: { fn: 'logout' }, danger: true }
    ]);
    return secs;
  }

  /** 계정에서 닿는 예전 탭 = 탭바 + 더 보기(tab 행) 합집합 — 누락 검사용 */
  function reachableLegacyTabs(mobileTabs, sections) {
    var set = {};
    (mobileTabs || []).forEach(function (t) { if (LEGACY_TABS.indexOf(t) >= 0) set[t] = 1; });
    (sections || []).forEach(function (sc) {
      sc.rows.forEach(function (r) { if (r.action && r.action.tab) set[r.action.tab] = 1; });
    });
    return LEGACY_TABS.filter(function (t) { return set[t]; });
  }

  // ── 홈 아코디언 접힘 상태 (localStorage lumi_home_collapsed_v1) ──
  var COLLAPSE_KEY = 'lumi_home_collapsed_v1';
  function parseCollapsed(raw) {
    var out = {};
    if (!raw || typeof raw !== 'string') return out;
    try {
      var a = JSON.parse(raw);
      if (Array.isArray(a)) a.forEach(function (k) { if (typeof k === 'string' && k) out[k] = true; });
    } catch (_) {}
    return out;
  }
  function serializeCollapsed(state) {
    return JSON.stringify(Object.keys(state || {}).filter(function (k) { return state[k]; }).sort());
  }
  function toggleCollapsed(state, key) {
    var next = {};
    Object.keys(state || {}).forEach(function (k) { if (state[k]) next[k] = true; });
    if (next[key]) delete next[key]; else next[key] = true;
    return next;
  }

  /** 프로필 원형 아바타 글자 (이름 첫 글자, 없으면 ID 첫 글자 대문자) */
  function avatarInitial(name) {
    var s = String(name || '').trim();
    if (!s) return '?';
    return Array.from ? Array.from(s)[0].toUpperCase() : s.charAt(0).toUpperCase();
  }

  /** 빠른 등록(FAB) 시트 항목. opts { isShared, isFineshotOnly, tabs, canPurchase, canPrep } */
  function fabActions(opts) {
    opts = opts || {};
    var tabs = opts.tabs || [];
    var out = [];
    if (opts.isFineshotOnly) {
      if (has(tabs, 'fineshot')) out.push({ key: 'fineshot', icon: '✨', title: '파인샷 기록', action: { fn: 'openFineshotTab' } });
      return out;
    }
    out.push({ key: 'request', icon: '💡', title: '수정요청사항 등록', action: { view: 'request', focus: 'reqTextInput' } });
    out.push({ key: 'notice', icon: '📢', title: '공지 · 일정', action: { view: 'notice' } });
    if (has(tabs, 'wishlist')) out.push({ key: 'wishlist', icon: '🛍️', title: '비품 구매 요청', action: { fn: 'openWishlistModal' } });
    if (opts.canPurchase) out.push({ key: 'purchase', icon: '🛒', title: '구매 요청함', action: { fn: 'openPurchaseRequestsView' } });
    if (opts.canPrep) out.push({ key: 'prep', icon: '🧪', title: '시술준비', action: { fn: 'showInvPrep' } });
    if (has(tabs, 'fineshot')) out.push({ key: 'fineshot', icon: '✨', title: '파인샷', action: { fn: 'openFineshotTab' } });
    return out;
  }

  return {
    LEGACY_TABS: LEGACY_TABS,
    TAB_DEFS: TAB_DEFS,
    VIEW_GROUP: VIEW_GROUP,
    COLLAPSE_KEY: COLLAPSE_KEY,
    buildMobileTabs: buildMobileTabs,
    activeTabFor: activeTabFor,
    quickCards: quickCards,
    moreSections: moreSections,
    reachableLegacyTabs: reachableLegacyTabs,
    parseCollapsed: parseCollapsed,
    serializeCollapsed: serializeCollapsed,
    toggleCollapsed: toggleCollapsed,
    avatarInitial: avatarInitial,
    fabActions: fabActions,
    collapseState: { KEY: COLLAPSE_KEY, parse: parseCollapsed, serialize: serializeCollapsed, toggle: toggleCollapsed },
    // 작업 지시서 이름 별칭 (같은 함수)
    fabItems: fabActions,
    tabForView: activeTabFor
  };
});
