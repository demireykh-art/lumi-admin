/* ===========================================================
   crm-tab.js — 통합앱 「💬 상담 CRM」 탭 (lumi-crm 임베드 · 3-3)
   -----------------------------------------------------------
   · lumi-crm(별도 배포 웹앱, 저장소 ~/lumi/lumi-crm)의 /inquiries(070 AI 접수) 또는 /(통합 수신함)를
     iframe 으로 연다. 다시 로그인하지 않도록, 이미 로그인한 통합앱 계정의 Firebase ID 토큰을
     postMessage 로 넘긴다 (lumi-crm AuthGate.tsx 와 짝: 'lumi-crm:need-token' → 'lumi-crm:id-token').
   · 토큰은 "고정된 CRM 출처 + 우리가 띄운 iframe" 에만 보낸다. '*' 로 보내지 않는다.
   · CRM_ORIGIN 이 비어 있으면(배포 주소 미정) 홈 버튼·상담 화면 버튼을 숨긴다 → 이 파일이 먼저 배포돼도 화면 변화 없음.
   · 권한: 버튼 노출 = 개인계정 ∥ 관리자 ∥ settings/crmAccess 로 켠 공용계정(급여가 안 보이는 원내 PC용).
     실제 권한은 lumi-crm 서버가
     settings/* 화이트리스트로 다시 판정한다(화면 숨김은 편의일 뿐).
   · Node 단위 테스트: test/crm/crm-tab.test.mjs (순수 로직만 — CrmTab.lib)
   =========================================================== */
(function (root, factory) {
  'use strict';
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;   // Node 테스트
  if (root) root.CrmTab = api;                                              // 브라우저
})(typeof window !== 'undefined' ? window : null, function (root) {
  'use strict';

  // ── 설정 ────────────────────────────────────────────────────────────
  // lumi-crm 배포 주소 (예: 'https://crm.lumiclinic.co.kr'). 원장님 승인·배포 후 이 한 줄만 채운다. (DEPLOY.md §4)
  var CRM_ORIGIN_DEFAULT = 'https://lumi-crm-hhgndwbdja-du.a.run.app'; // 2026-12-16 Cloud Run 배포(실발송 꺼짐). 도메인 매핑 후 crm.lumiclinic.co.kr 로 교체

  // 개발·프리뷰 확인용 덮어쓰기: localStorage.lumiCrmOrigin — 아래 형태만 허용(토큰이 엉뚱한 곳으로 가지 않게)
  var ALLOWED_ORIGIN_RE = /^(https:\/\/([a-z0-9-]+\.)*lumiclinic\.co\.kr|https:\/\/lumi-crm[a-z0-9-]*\.vercel\.app|https:\/\/lumi-crm-[a-z0-9-]+\.a\.run\.app|http:\/\/(localhost|127\.0\.0\.1):\d{2,5})$/;

  var VIEWS = {
    inquiries: { path: '/inquiries', title: '📞 070 AI 접수' },
    inbox: { path: '/', title: '💬 통합 상담 수신함' }
  };

  // ── 순수 로직 (테스트 대상) ─────────────────────────────────────────
  function normalizeOrigin(s) {
    if (typeof s !== 'string') return '';
    var t = s.trim().replace(/\/+$/, '');
    return ALLOWED_ORIGIN_RE.test(t) ? t : '';
  }
  function resolveOrigin(defaultOrigin, override) {
    return normalizeOrigin(override || '') || normalizeOrigin(defaultOrigin || '');
  }
  function frameUrl(origin, view) {
    if (!origin) return '';
    var v = VIEWS[view] || VIEWS.inquiries;
    return origin + v.path + '?embed=1';
  }
  /** 토큰을 보내도 되는 요청인가: 출처 일치 + 우리 iframe 이 보낸 것 + 약속된 타입 */
  function shouldAnswer(evt, origin, frameWindow) {
    return !!(evt && origin && evt.origin === origin
      && frameWindow && evt.source === frameWindow
      && evt.data && evt.data.type === 'lumi-crm:need-token');
  }
  /** iframe 이 보낸 배지 숫자 {type:'lumi-crm:badge', count} — shouldAnswer 와 같은 잣대 + 0 이상 유한 숫자만.
      반환 {ok:true, count(정수)} 또는 null */
  function parseBadgeMessage(evt, origin, frameWindow) {
    if (!(evt && origin && evt.origin === origin && frameWindow && evt.source === frameWindow)) return null;
    var d = evt.data;
    if (!d || d.type !== 'lumi-crm:badge') return null;
    var c = d.count;
    if (typeof c !== 'number' || !isFinite(c) || c < 0) return null;
    return { ok: true, count: Math.floor(c) };
  }
  /** 배지 숫자 정규화 (저장값·푸시 문자열 → 0 이상 정수, 이상하면 null) */
  function normalizeBadgeCount(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    var n = Number(raw);
    if (!isFinite(n) || n < 0) return null;
    return Math.floor(n);
  }
  /**
   * 관리자(bizAdmins·adminHigh) ∥ ⚙ 관리자 설정에서 CRM 을 켠 계정(settings/crmAccess — 데스크·간호·피부 공용계정 등).
   * 2026-12-22 원장님 지시: 일반 직원 개인계정(관리자 아님·crmAccess 없음)은 상담 탭을 보지 않는다 — 예전엔 개인계정 전원이 true 였다.
   */
  function canSee(user, isBizAdmin, isAdminHigh, canCrm) {
    if (!user) return false;
    return !!isBizAdmin || !!isAdminHigh || !!canCrm;
  }

  var lib = {
    ALLOWED_ORIGIN_RE: ALLOWED_ORIGIN_RE,
    VIEWS: VIEWS,
    normalizeOrigin: normalizeOrigin,
    resolveOrigin: resolveOrigin,
    frameUrl: frameUrl,
    shouldAnswer: shouldAnswer,
    parseBadgeMessage: parseBadgeMessage,
    normalizeBadgeCount: normalizeBadgeCount,
    canSee: canSee
  };

  // ── 브라우저 ───────────────────────────────────────────────────────
  function $(id) { return root && root.document ? root.document.getElementById(id) : null; }
  function origin() {
    var o = '';
    try { o = root.localStorage.getItem('lumiCrmOrigin') || ''; } catch (_) {}
    return resolveOrigin(CRM_ORIGIN_DEFAULT, o);
  }
  var currentView = 'inquiries';
  var listening = false;

  var BADGE_KEY = 'lumi_app_badge_count';
  /** 홈 화면 아이콘 배지 — 반드시 부모(staff.html) 창에서. 교차 출처 iframe 안에서는 효과 없음 */
  function applyBadge(count) {
    var c = normalizeBadgeCount(count);
    if (c === null) return;
    try { root.localStorage.setItem(BADGE_KEY, String(c)); } catch (_) {}
    var nav = root && root.navigator;
    if (!nav || !('setAppBadge' in nav)) return;
    try {
      var p = c > 0 ? nav.setAppBadge(c) : (nav.clearAppBadge ? nav.clearAppBadge() : nav.setAppBadge(0));
      if (p && p.catch) p.catch(function () {});
    } catch (_) {}
  }
  /** 로그아웃 — 배지만 지운다 (fcmTokens 문서는 다른 기기 토큰일 수 있어 지우지 않음) */
  function clearBadge() {
    try { root.localStorage.removeItem(BADGE_KEY); } catch (_) {}
    var nav = root && root.navigator;
    try { if (nav && nav.clearAppBadge) { var p = nav.clearAppBadge(); if (p && p.catch) p.catch(function () {}); } } catch (_) {}
  }
  /** 저장된 마지막 배지 숫자 (재진입 시 iframe 로드 전 먼저 적용) */
  function storedBadge() {
    try { return normalizeBadgeCount(root.localStorage.getItem(BADGE_KEY)); } catch (_) { return null; }
  }

  function onMessage(e) {
    var f = $('crmFrame');
    var o = origin();
    var b = parseBadgeMessage(e, o, f && f.contentWindow);
    if (b) { applyBadge(b.count); return; }
    if (!shouldAnswer(e, o, f && f.contentWindow)) return;
    var u = root.firebase && root.firebase.auth && root.firebase.auth().currentUser;
    if (!u) return;
    u.getIdToken().then(function (t) {
      if (t && f.contentWindow) f.contentWindow.postMessage({ type: 'lumi-crm:id-token', token: t }, o); // 대상 출처 고정
    }).catch(function () {});
  }

  /** 홈·상담 화면의 CRM 버튼 노출 (staff.html 로그인 후 호출) */
  function syncButtons(visible) {
    var show = !!visible && !!origin();
    ['topHomeCrmBtn', 'consultCrmBtn', 'consultChartCrmBtn'].forEach(function (id) {
      var b = $(id);
      if (b) b.style.display = show ? (id === 'topHomeCrmBtn' ? 'flex' : '') : 'none';
    });
  }

  /** showTop('crm') 진입 시 — iframe 주소 지정(처음 한 번) */
  function open(view) {
    if (view) currentView = VIEWS[view] ? view : 'inquiries';
    var o = origin();
    var body = $('crmEmpty'), f = $('crmFrame'), title = $('crmTitle');
    if (title) title.textContent = VIEWS[currentView].title;
    if (!o) {
      if (body) body.style.display = '';
      if (f) f.style.display = 'none';
      return;
    }
    if (body) body.style.display = 'none';
    if (!listening && root.addEventListener) { root.addEventListener('message', onMessage); listening = true; }
    if (f) {
      f.style.display = '';
      var url = frameUrl(o, currentView);
      if (f.getAttribute('src') !== url) f.setAttribute('src', url);
    }
  }
  function switchView() { open(currentView === 'inquiries' ? 'inbox' : 'inquiries'); }
  /** B안 — 새 창(로그인 한 번 더). iframe 이 막히는 환경(사파리 서드파티 쿠키 등) 대비 */
  function openWindow() {
    var o = origin();
    if (o) root.open(frameUrl(o, currentView).replace('?embed=1', ''), '_blank', 'noopener');
  }
  function reload() { var f = $('crmFrame'); if (f && f.getAttribute('src')) f.setAttribute('src', f.getAttribute('src')); }

  /** 로그아웃·계정 진입 시 — 이전 계정 토큰을 물고 있는 iframe 을 비운다.
   *  다음 open() 때 src 가 달라 새로 로드되고, iframe 이 lumi-crm:need-token 으로 새 토큰을 다시 요청한다. */
  function reset() {
    var f = $('crmFrame');
    if (f) f.setAttribute('src', 'about:blank');
    currentView = 'inquiries';
  }

  return {
    lib: lib,
    origin: origin,
    applyBadge: applyBadge,
    clearBadge: clearBadge,
    storedBadge: storedBadge,
    syncButtons: syncButtons,
    open: open,
    switchView: switchView,
    openWindow: openWindow,
    reload: reload,
    reset: reset
  };
});
