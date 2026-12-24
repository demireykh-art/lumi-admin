/* ===========================================================
   mobile-ui.js — 통합앱 모바일 UI (2026-12-21, Slack iOS 벤치마킹) 화면 연결
   -----------------------------------------------------------
   · 폭 < 768px 에서만 동작한다. 768px 이상(PC·태블릿)은 예전 헤더 + 꽉 찬 하단 탭바 그대로.
   · 순수 계산은 mobile-nav.js(window.MobileNav). 여기는 DOM 연결만.
   · 권한은 새로 만들지 않는다: 홈 행의 실제 노출 여부(display) + 기존 전역
     (currentUser·isBizAdmin·isAdminHigh·canCrm·canDailySales·_isStockAdminUser·isSnsAdmin…)만 읽는다.
   · 기존 요소를 복제하지 않는다. 새 요소는 #mainBottomNav 안 .mui-tab, #muiQuick, #muiMoreBody,
     #muiFab, #muiSheet 뿐이고 모두 이 파일이 그린다.
   =========================================================== */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  var Nav = window.MobileNav;
  if (!Nav) return;

  var MQ = window.matchMedia ? window.matchMedia('(max-width: 767.98px)') : null;
  function isMobile() { return !!(MQ && MQ.matches); }
  function $(id) { return document.getElementById(id); }
  function g(name) { try { return window[name]; } catch (_) { return undefined; } }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // 인라인 <script> 의 최상위 let(currentUser·isBizAdmin 등)은 window 속성이 아니라 전역 렉시컬 바인딩 → 이름으로 읽는다
  function L(name) {
    try {
      switch (name) {
        case 'currentUser': return typeof currentUser !== 'undefined' ? currentUser : null;           // eslint-disable-line no-undef
        case 'isBizAdmin': return typeof isBizAdmin !== 'undefined' ? !!isBizAdmin : false;           // eslint-disable-line no-undef
        case 'isAdminHigh': return typeof isAdminHigh !== 'undefined' ? !!isAdminHigh : false;        // eslint-disable-line no-undef
        case 'canCrm': return typeof canCrm !== 'undefined' ? !!canCrm : false;                       // eslint-disable-line no-undef
        case 'canDailySales': return typeof canDailySales !== 'undefined' ? !!canDailySales : false;  // eslint-disable-line no-undef
        case 'invItems': return typeof invItems !== 'undefined' ? invItems : null;                    // eslint-disable-line no-undef
      }
    } catch (_) {}
    return undefined;
  }
  function call(fnName, args) {
    var f = g(fnName);
    if (typeof f === 'function') { try { return f.apply(window, args || []); } catch (e) { console.warn('[mobile-ui]', fnName, e); } }
  }
  function shown(id) {
    var el = $(id);
    if (!el) return false;
    return el.style.display !== 'none' && getComputedStyle(el).display !== 'none';
  }
  // 홈 행(id 없는 것)은 onclick 문자열로 찾는다
  function rowShown(onclickPart) {
    var rows = document.querySelectorAll('#tab-tophome .home-row');
    for (var i = 0; i < rows.length; i++) {
      var oc = rows[i].getAttribute('onclick') || '';
      if (oc.indexOf(onclickPart) >= 0) return rows[i].style.display !== 'none';
    }
    return false;
  }

  var state = { tabs: [], mobileTabs: [], view: 'tophome', origin: null };   // origin 'more' = 더 보기 목록에서 연 화면

  function user() { return L('currentUser'); }
  function isShared() { var u = user(); return !!(u && u.role === 'shared'); }
  function fsSolo() { return call('isFineshotSoloAccount') === true; }
  function fsOnly() { return call('isFineshotOnlyAccount') === true; }
  function crmVisible() {
    var u = user();
    return !!(u && window.CrmTab && CrmTab.lib.canSee(u, L('isBizAdmin'), L('isAdminHigh'), L('canCrm')));
  }
  function crmOriginReady() { try { return !!(window.CrmTab && CrmTab.origin()); } catch (_) { return false; } }
  function hasInv() { return isShared() || state.tabs.indexOf('inventory') >= 0; }
  /** 일반 직원 개인계정 + 출퇴근 탭 보유 → 첫 화면 = 출퇴근 (staff.html _isPersonalStaff) */
  function personalMain() { return call('_isPersonalStaff') === true && state.tabs[0] === 'attendance'; }

  // ── 하단 알약 탭바 ─────────────────────────────────────────────
  function computeTabs() {
    state.mobileTabs = Nav.buildMobileTabs({
      tabs: state.tabs, isShared: isShared(), crmVisible: crmVisible(), crmOriginReady: crmOriginReady(),
      isFineshotSolo: fsSolo(), isFineshotOnly: fsOnly()
    });
    return state.mobileTabs;
  }
  function renderTabbar() {
    var nav = $('mainBottomNav');
    if (!nav) return;
    var old = nav.querySelectorAll('.mui-tab');
    for (var i = 0; i < old.length; i++) old[i].parentNode.removeChild(old[i]);
    var list = computeTabs();
    document.body.classList.toggle('mui-on', list.length > 0 && !!user());
    list.forEach(function (key) {
      var d = Nav.TAB_DEFS[key];
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'mui-tab';
      b.setAttribute('data-mui-tab', key);
      b.setAttribute('aria-label', d.label);
      b.innerHTML = '<span class="mui-tab-pill"><span class="mui-tab-icon" aria-hidden="true">' + d.icon + '</span>'
        + (key === 'crm' ? '<span class="mui-tab-badge" id="muiCrmBadge" hidden></span>' : '')
        + '</span><span class="mui-tab-label">' + esc(d.label) + '</span>';
      b.addEventListener('click', function () { goTab(key); });
      nav.appendChild(b);
    });
    syncActive(state.view);
    refreshBadges();
  }
  function clickLegacyTab(tab) {
    var el = document.querySelector('.nav-item[data-tab="' + tab + '"]');
    if (el) el.click();
  }
  function openInventory() {
    call('openInventoryFromTop');
    var items = L('invItems');
    if (items && !items.length) call('initInventoryTab');
  }
  function goTab(key) {
    closeSheet();
    state.origin = null;
    if (key === 'home') call('showTopHome');
    else if (key === 'crm') call('showTop', ['crm']);
    else if (key === 'inventory') openInventory();
    else if (key === 'attendance') clickLegacyTab('attendance');
    else if (key === 'fineshot') call('openFineshotTab');
    else if (key === 'more') call('showTop', ['more']);
    var c = document.querySelector('.content');
    if (c) c.scrollTop = 0;
  }
  /** showTop·showTopHome·displayTabs·openInventoryFromTop·openFineshotTab·예전 탭 클릭이 모두 여기로 */
  function syncActive(view) {
    if (view) state.view = view;
    document.body.setAttribute('data-mui-view', state.view || '');
    if (state.view === 'tophome' || state.view === 'more') state.origin = null;
    var key = Nav.activeTabFor(state.view, state.mobileTabs, state.origin);
    var btns = document.querySelectorAll('#mainBottomNav .mui-tab');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-mui-tab') === key;
      btns[i].classList.toggle('active', on);
      if (on) btns[i].setAttribute('aria-current', 'page'); else btns[i].removeAttribute('aria-current');
    }
  }

  // ── 배지 (문의 대기 수 = CrmTab.storedBadge / lumi_app_badge_count) ──
  function crmCount() { try { return (window.CrmTab && CrmTab.storedBadge()) || 0; } catch (_) { return 0; } }
  function refreshBadges() {
    var b = $('muiCrmBadge');
    var c = crmCount();
    if (b) { b.textContent = c > 99 ? '99+' : String(c); b.hidden = !(c > 0); }
    renderQuick();
  }

  // ── 홈 퀵 카드 ─────────────────────────────────────────────────
  function todayLabel() {
    var d = new Date();
    return (d.getMonth() + 1) + '/' + d.getDate() + '(' + '일월화수목금토'.charAt(d.getDay()) + ')';
  }
  function renderQuick() {
    var box = $('muiQuick');
    if (!box) return;
    if (!user() || fsOnly()) { box.innerHTML = ''; return; }
    var notices = 0, req = 0, pc = 0;
    try { notices = (call('_todayNotices') || []).length; } catch (_) {}
    try { req = call('_reqOpenCount') || 0; } catch (_) {}
    // 재고 홈 [data-purchase-badge] 와 같은 계산 (_updatePurchaseReqBadge: 열린 요청 − 중복 숨김분)
    try {
      var open = call('_openPurchaseCount') || 0, dup = call('_dupOpenReqIds');
      pc = Math.max(0, open - (dup && typeof dup.size === 'number' ? dup.size : 0));
    } catch (_) {}
    var ci = $('todayCheckIn'), co = $('todayCheckOut');
    var ts = $('topHomeTodayStatus');   // _renderHomeTodayStatus() 가 그린 오늘 진료일정·연차 칩 — 같은 내용을 요약
    var sched = ts ? (ts.textContent || '').trim() : '';
    var cards = Nav.quickCards({
      crmVisible: crmVisible(), crmOriginReady: crmOriginReady(), crmCount: crmCount(),
      noticeCount: notices, todayLabel: todayLabel(), scheduleLabel: sched, reqOpen: req,
      hasAttendance: !isShared() && state.tabs.indexOf('attendance') >= 0,
      attIn: ci ? ci.textContent.trim() : '', attOut: co ? co.textContent.trim() : '',
      canPurchase: hasInv(), purchaseCount: pc
    });
    box.innerHTML = cards.map(function (c, i) {
      return '<button type="button" class="mui-qcard' + (c.count ? ' has-count' : '') + '" role="listitem" data-i="' + i + '"'
        + ' aria-label="' + esc(c.title + ' ' + c.sub) + '">'
        + '<span class="mui-qcard-icon" aria-hidden="true">' + c.icon + '</span>'
        + '<span class="mui-qcard-title">' + esc(c.title) + '</span>'
        + '<span class="mui-qcard-sub">' + esc(c.sub) + '</span></button>';
    }).join('');
    var btns = box.querySelectorAll('.mui-qcard');
    for (var i = 0; i < btns.length; i++) {
      (function (c) { btns[i].addEventListener('click', function () { runAction(c.action, null); }); })(cards[i]);
    }
  }

  // ── 행동 실행 ({view}|{tab}|{fn}|{href}) ──────────────────────────
  function runAction(a, origin) {
    if (!a) return;
    closeSheet();
    if (origin !== undefined) state.origin = origin;
    if (a.href) { window.open(a.href, '_blank', 'noopener'); return; }
    if (a.view) {
      var p = call('showTop', [a.view]);
      if (a.focus) {
        Promise.resolve(p).then(function () {
          setTimeout(function () { var el = $(a.focus); if (el) { el.focus(); if (el.scrollIntoView) el.scrollIntoView({ block: 'center' }); } }, 60);
        });
      }
      return;
    }
    if (a.tab) {
      if (a.tab === 'inventory') { openInventory(); return; }
      if (a.tab === 'fineshot') { call('openFineshotTab'); return; }
      clickLegacyTab(a.tab);
      return;
    }
    if (a.fn === 'showInvPrep') {
      // 시술준비는 재고 탭 안의 화면 — 재고를 먼저 연다
      openInventory();
      setTimeout(function () { call('showInvPrep'); }, 0);
      return;
    }
    if (a.fn) call(a.fn, a.args);
  }

  // ── 더 보기 ────────────────────────────────────────────────────
  function moreOpts() {
    var u = user() || {};
    var crmBtn = $('crmPushBtn');
    var stockAdmin = call('_isStockAdminUser') === true;
    return {
      tabs: state.tabs, isShared: isShared(), isFineshotOnly: fsOnly(), mobileTabs: state.mobileTabs,
      reqOpen: call('_reqOpenCount') || 0,
      userName: u.name || u.id || '', userSub: u.isOwner ? '대표원장 계정' : (u.role === 'shared' ? '공용계정' : '급여명세서 · 계정 정보'),
      crmPushLabel: crmBtn ? crmBtn.textContent.trim() : '',
      show: {
        notice: true, request: true,
        handover: rowShown("showTop('handover')"),
        survey: shown('topHomeSurveyBtn'),
        charting: shown('topHomeChartingBtn'),
        consultChart: shown('topHomeConsultChartBtn'),
        consultBoard: shown('topHomeConsultBoardBtn'),
        booking: shown('topHomeBookingBtn'),
        consult: rowShown("showTop('consult')"),
        proctime: rowShown("showTop('proctime')"),
        rating: rowShown("showTop('rating')"),
        chat: shown('topHomeChatBtn'),
        crm: crmVisible() && crmOriginReady(),
        prep: hasInv(),
        staffAdmin: shown('topHomeStaffAdminBtn') || L('isAdminHigh'),
        stockAlerts: stockAdmin,
        erpDashboard: stockAdmin,
        dailySales: L('isBizAdmin') || L('isAdminHigh') || L('canDailySales'),
        sns: shown('topHomeSnsBtn'),
        adminSettings: L('isBizAdmin'),
        siteAdmin: L('isBizAdmin') || L('isAdminHigh'),
        crmPush: crmVisible() && !!crmBtn,
        adminPush: L('isAdminHigh')
      }
    };
  }
  function renderMore() {
    var box = $('muiMoreBody');
    if (!box) return;
    var secs = Nav.moreSections(moreOpts());
    var flat = [];
    box.innerHTML = secs.map(function (sc) {
      return '<section class="mui-more-sec" aria-labelledby="muiMoreSec-' + sc.key + '">'
        + '<h3 class="mui-more-label" id="muiMoreSec-' + sc.key + '">' + esc(sc.label) + '</h3>'
        + '<div class="mui-more-list" role="list">'
        + sc.rows.map(function (r) {
          var i = flat.push(r) - 1;
          return '<button type="button" class="mui-more-row' + (r.danger ? ' danger' : '') + '" role="listitem" data-i="' + i + '"'
            + ' aria-label="' + esc(r.title + (r.sub ? ', ' + r.sub : '')) + '">'
            + '<span class="mui-more-icon" aria-hidden="true">' + r.icon + '</span>'
            + '<span class="mui-more-text"><span class="mui-more-title">' + esc(r.title) + '</span>'
            + (r.sub ? '<span class="mui-more-sub">' + esc(r.sub) + '</span>' : '') + '</span>'
            + '<span class="mui-more-arrow" aria-hidden="true">' + (r.action && r.action.href ? '↗' : '›') + '</span></button>';
        }).join('')
        + '</div></section>';
    }).join('');
    var btns = box.querySelectorAll('.mui-more-row');
    for (var i = 0; i < btns.length; i++) {
      (function (r) { btns[i].addEventListener('click', function () { runAction(r.action, 'more'); }); })(flat[i]);
    }
  }

  // ── 아래에서 올라오는 시트 (프로필 · 빠른 등록) ───────────────────
  var lastFocus = null;
  function ensureSheet() {
    var w = $('muiSheet');
    if (w) return w;
    w = document.createElement('div');
    w.id = 'muiSheet';
    w.className = 'mui-sheet-wrap';
    w.hidden = true;
    w.innerHTML = '<div class="mui-sheet-backdrop" data-close="1"></div>'
      + '<div class="mui-sheet" role="dialog" aria-modal="true" aria-labelledby="muiSheetTitle">'
      + '<div class="mui-sheet-grab" aria-hidden="true"></div>'
      + '<div class="mui-sheet-head"><h3 id="muiSheetTitle"></h3>'
      + '<button type="button" class="mui-sheet-close" data-close="1" aria-label="닫기">✕</button></div>'
      + '<div id="muiSheetBody" class="mui-sheet-body"></div></div>';
    w.addEventListener('click', function (e) {
      var t = e.target;
      if (t && t.getAttribute && t.getAttribute('data-close')) closeSheet();
    });
    document.body.appendChild(w);
    return w;
  }
  function openSheet(title, items, headHtml) {
    var w = ensureSheet();
    $('muiSheetTitle').textContent = title;
    var body = $('muiSheetBody');
    body.innerHTML = (headHtml || '') + items.map(function (it, i) {
      return '<button type="button" class="mui-sheet-row' + (it.danger ? ' danger' : '') + '" data-i="' + i + '">'
        + '<span class="mui-more-icon" aria-hidden="true">' + it.icon + '</span>'
        + '<span class="mui-more-text"><span class="mui-more-title">' + esc(it.title) + '</span>'
        + (it.sub ? '<span class="mui-more-sub">' + esc(it.sub) + '</span>' : '') + '</span>'
        + '<span class="mui-more-arrow" aria-hidden="true">›</span></button>';
    }).join('');
    var btns = body.querySelectorAll('.mui-sheet-row');
    for (var i = 0; i < btns.length; i++) {
      (function (it) { btns[i].addEventListener('click', function () { runAction(it.action); }); })(items[i]);
    }
    lastFocus = document.activeElement;
    w.hidden = false;
    document.body.classList.add('mui-sheet-open');
    var first = body.querySelector('button') || w.querySelector('.mui-sheet-close');
    if (first) setTimeout(function () { first.focus(); }, 30);
  }
  function closeSheet() {
    var w = $('muiSheet');
    if (!w || w.hidden) return;
    w.hidden = true;
    document.body.classList.remove('mui-sheet-open');
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (_) {} }
    lastFocus = null;
  }
  function openProfile() {
    var u = user();
    if (!u) return;
    var items = [];
    if (state.tabs.indexOf('info') >= 0) items.push({ icon: '👤', title: '내정보', sub: '급여명세서 · 계정 정보', action: { tab: 'info' } });
    if (L('isBizAdmin')) items.push({ icon: '⚙️', title: '관리자 설정', action: { fn: 'openAdminSettings' } });
    if (!fsSolo()) items.push({ icon: '⋯', title: '더 보기', action: { view: 'more' } });
    items.push({ icon: '🚪', title: '로그아웃', action: { fn: 'logout' }, danger: true });
    var role = u.isOwner ? '대표원장' : (u.role === 'shared' ? '공용계정' : '개인계정');
    var head = '<div class="mui-profile-card"><span class="mui-avatar-lg" aria-hidden="true">' + esc(Nav.avatarInitial(u.name || u.id)) + '</span>'
      + '<span class="mui-more-text"><span class="mui-more-title">' + esc(u.name || u.id || '') + '</span>'
      + '<span class="mui-more-sub">' + esc((u.email || '') + (u.email ? ' · ' : '') + role) + '</span></span></div>';
    openSheet('내 계정', items, head);
  }
  function openFab() {
    var items = Nav.fabActions({
      isShared: isShared(), isFineshotOnly: fsOnly(), tabs: state.tabs, canPurchase: hasInv(), canPrep: hasInv()
    });
    openSheet('빠른 등록', items);
  }

  // ── 홈 아코디언 ────────────────────────────────────────────────
  function loadCollapsed() { try { return Nav.parseCollapsed(localStorage.getItem(Nav.COLLAPSE_KEY)); } catch (_) { return {}; } }
  function applyCollapsed() {
    var st = loadCollapsed();
    var heads = document.querySelectorAll('#tab-tophome [data-mui-acc]');
    for (var i = 0; i < heads.length; i++) {
      var key = heads[i].getAttribute('data-mui-acc');
      var sec = heads[i].closest('.home-sec');
      var col = !!st[key];
      if (sec) sec.classList.toggle('mui-collapsed', col);
      heads[i].setAttribute('aria-expanded', col ? 'false' : 'true');
    }
  }
  function onAccClick(e) {
    var h = e.target && e.target.closest ? e.target.closest('[data-mui-acc]') : null;
    if (!h || !isMobile()) return;
    e.preventDefault();
    var next = Nav.toggleCollapsed(loadCollapsed(), h.getAttribute('data-mui-acc'));
    try { localStorage.setItem(Nav.COLLAPSE_KEY, Nav.serializeCollapsed(next)); } catch (_) {}
    applyCollapsed();
  }

  // ── 공개 API · 훅 ──────────────────────────────────────────────
  function setTabs(list) {
    state.tabs = (list || []).slice();
    var first = state.tabs[0] || 'attendance';
    state.view = first;
    renderTabbar();
  }
  function afterLogin() {
    var u = user();
    var av = $('muiAvatarText');
    if (av) av.textContent = Nav.avatarInitial(u && (u.name || u.id));
    renderTabbar();
    // 모바일 관리자 개인계정 첫 화면 = 홈 (공용계정은 원래 홈, 파인샷 계정은 파인샷 유지). PC 는 예전 첫 탭 그대로.
    // 👤 일반 직원 개인계정(12/22)은 displayTabs 가 이미 켠 출퇴근 탭(공지 + 출퇴근 버튼)에 그대로 둔다 — 홈으로 덮지 않는다.
    if (personalMain()) { syncActive('attendance'); return; }
    if (isMobile() && u && !isShared() && !fsOnly() && !fsSolo() && state.mobileTabs.length) call('showTopHome');
  }
  function onHome() { state.origin = null; syncActive('tophome'); renderQuick(); applyCollapsed(); }

  // CrmTab.applyBadge/clearBadge 를 감싸 새 탭 배지·퀵카드도 같이 그린다 (원래 함수 계약·반환은 그대로)
  function wrapCrm() {
    if (!window.CrmTab || CrmTab.__muiWrapped) return;
    ['applyBadge', 'clearBadge'].forEach(function (k) {
      var orig = CrmTab[k];
      if (typeof orig !== 'function') return;
      CrmTab[k] = function () { var r = orig.apply(CrmTab, arguments); try { refreshBadges(); } catch (_) {} return r; };
    });
    CrmTab.__muiWrapped = true;
  }

  function init() {
    wrapCrm();
    document.addEventListener('click', onAccClick);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet(); });
    // iframe {type:'lumi-crm:badge'} 은 crm-tab.js 가 내부에서 applyBadge 를 부르므로(감싼 함수를 안 거침) 따로 듣는다
    window.addEventListener('message', function (e) {
      try {
        var f = $('crmFrame');
        if (window.CrmTab && CrmTab.lib.parseBadgeMessage(e, CrmTab.origin(), f && f.contentWindow)) setTimeout(refreshBadges, 0);
      } catch (_) {}
    });
    window.addEventListener('storage', function (e) { if (e.key === 'lumi_app_badge_count') refreshBadges(); });
    if (MQ) {
      var onMq = function () { syncActive(state.view); applyCollapsed(); if (!isMobile()) closeSheet(); };
      if (MQ.addEventListener) MQ.addEventListener('change', onMq); else if (MQ.addListener) MQ.addListener(onMq);
    }
    applyCollapsed();
    if (user()) renderTabbar();
  }

  window.MobileUi = {
    isMobile: isMobile,
    setTabs: setTabs,
    afterLogin: afterLogin,
    syncActive: syncActive,
    onHome: onHome,
    renderQuick: renderQuick,
    renderMore: renderMore,
    refreshBadges: refreshBadges,
    openProfile: openProfile,
    openFab: openFab,
    closeSheet: closeSheet,
    goTab: goTab,
    // 순수 함수 (mobile-nav.js 와 같은 것)
    quickCards: Nav.quickCards,
    moreSections: Nav.moreSections,
    collapseState: Nav.collapseState,
    _state: state
  };
  // 작업 지시서 이름 별칭: 활성 표시 한 곳 · 모바일 배지 표시(setAppBadge·localStorage 는 건드리지 않음)
  window._syncBottomNavActive = syncActive;
  window._renderMobileBadges = refreshBadges;
  window._renderHomeBadges = refreshBadges;   // 퀵카드 '대기 문의' + 탭 '상담' 배지를 한 번에
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
