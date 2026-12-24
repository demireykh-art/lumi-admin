/*
 * 🧑‍💼 업무용 공용계정 5종 역할표 (2026-12-23 · 원장님 22:51 "nurse.skin.desk / Dr1 / Ct1")
 *
 * 개인계정 = 급여·출퇴근·식사 기입 전용. 업무 중에는 아래 공용계정으로만 로그인한다.
 * 모두 settings/staff.emails 에 있는 '공용계정'(role 'shared') 이고, 여기서 표시명·차트 창·추가 노출만 정한다.
 *
 * 왜 코드 상수인가 (settings 문서가 아니라)
 *   · settings/{docId} 는 권한 목록 5종 외에는 직원 누구나 쓸 수 있다 → 역할표를 문서에 두면 아무 직원이 자기 계정을 원장 창으로 바꿀 수 있다.
 *   · 역할표 자체는 비밀이 아니고 5개뿐이며 바뀔 일이 드물다. 실제 권한(CRM·예약 편집·관리자 메뉴)은 계속 서버 목록(crmAccess·bizAdmins…)과 firestore.rules 가 정한다.
 *   · 재고 카테고리 자동 선택(initInventoryTab)·인수인계 부서(_myHandoverDept)도 이미 이메일 로컬파트 관례를 쓴다.
 *
 * 이 파일은 화면 없음(순수). 브라우저 window.RoleAccounts · node require 둘 다.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RoleAccounts = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DOMAIN = 'lumiclinic.co.kr';

  // chartRole: 상담 차트에서 처음 여는 창(defaultTab) — ''(미지정) = 원장 창.
  //   편집 범위와는 분리됐다(12/24 원장님 00:25 "전 스텝 모든 창다 수정가능") → chartEditAll: 세 창 모두 편집.
  // chartVisible: crmAccess 없이도 🩺 상담 차트를 연다(CRM·현황판은 여전히 crmAccess 기준)
  // crmAccess: 생성 스크립트가 settings/crmAccess.emails 에 넣을지(desk@ 는 이미 들어 있음)
  var ACCOUNTS = {
    desk:  { local: 'desk',  label: '데스크', chartRole: '',           chartVisible: true, crmAccess: true,  invCat: 'desk',    bookingTrack: '',     isNew: false },
    nurse: { local: 'nurse', label: '간호팀', chartRole: 'staff',      chartVisible: true, crmAccess: false, invCat: 'nursing', bookingTrack: 'iv',   isNew: true },
    skin:  { local: 'skin',  label: '피부팀', chartRole: 'staff',      chartVisible: true, crmAccess: false, invCat: 'skin',    bookingTrack: 'skin', isNew: true },
    dr1:   { local: 'dr1',   label: 'Dr1',    chartRole: 'doctor',     chartVisible: true, crmAccess: false, invCat: '',        bookingTrack: 'kim',  isNew: true, doctorName: '김민정' },
    ct1:   { local: 'ct1',   label: 'Ct1',    chartRole: 'consultant', chartVisible: true, crmAccess: true,  invCat: '',        bookingTrack: '',     isNew: true }
  };

  // 업무용 공용계정에서 열지 않는 화면 (showTop 라우터 가드 — 데이터는 firestore.rules 가 다시 막는다)
  //   예외: 💵 매출 결산(dailySales)은 ⚙ 관리자 설정의 매출 결산 스위치(settings/dailySales.emails)가 켜진 계정만 통과
  //   (원장님 12/24 17:53 desk@ 매출보고 — opts.canDailySales 로 호출부가 넘긴다)
  var BLOCKED_VIEWS = ['staffAdmin', 'stockAlerts', 'erpDashboard', 'sns', 'dailySales'];
  // 생성 스크립트가 절대 손대지 않는 권한 목록 (관리자·민감 권한)
  var FORBIDDEN_LISTS = ['bizAdmins', 'adminHigh', 'dailySales', 'snsAccess'];

  // 👑 대표원장 계정 (원장님 2026-12-24 11:25 — 본인 전용·급여 등 중요내용 포함 · 공용계정 아님 · 직원 명단에 넣지 않음)
  //   권한·메뉴는 예전과 100% 같게 role 'shared' 분기를 그대로 탄다(isSharedAccount 기반 화면 동일). 표시명만 '대표원장' + isOwner.
  //   settings/staff 명단과 무관하게 인식한다(resolveRole 이 먼저 본다) → 나중에 명단에서 빠져도 로그인이 막히지 않는다.
  var OWNER_ACCOUNTS = ['clinic.lumi@gmail.com', 'ceo@lumiclinic.co.kr'];
  var OWNER_LABEL = '대표원장';

  function emailOf(local) { return local + '@' + DOMAIN; }
  function norm(email) { return String(email || '').trim().toLowerCase(); }

  /** 이메일 → 역할표 항목(복사본) | null. 도메인까지 정확히 같아야 한다(nurse@gmail.com 은 아님). */
  function accountFor(email) {
    var e = norm(email);
    var at = e.lastIndexOf('@');
    if (at <= 0 || e.slice(at + 1) !== DOMAIN) return null;
    var a = ACCOUNTS[e.slice(0, at)];
    if (!a) return null;
    var out = {}; for (var k in a) out[k] = a[k];
    out.email = e;
    return out;
  }
  function isRoleAccount(email) { return !!accountFor(email); }
  /** 대표원장 계정인가 — 소문자 정확 일치(도메인까지) */
  function isOwnerAccount(email) { return OWNER_ACCOUNTS.indexOf(norm(email)) >= 0; }
  /** 계정 종류 표기 — 대표원장 / 공용계정 / 개인계정 */
  function accountKindLabel(user) {
    var u = user || {};
    if (u.isOwner || isOwnerAccount(u.email)) return OWNER_LABEL;
    return u.role === 'shared' ? '공용계정' : '개인계정';
  }

  /** 공용계정 로그인 때 currentUser 모양 — 대표원장 2계정은 {name:'대표원장', isOwner:true}, 역할 계정도 아니면 예전과 같은 {name:'공용계정'} */
  function sharedUser(email, sharedId) {
    var e = norm(email);
    var u = { id: sharedId || 'lumistaff', name: '공용계정', role: 'shared', email: e };
    if (isOwnerAccount(e)) { u.name = OWNER_LABEL; u.isOwner = true; return u; }
    var a = accountFor(e);
    if (a) {
      u.name = a.label;
      u.roleAccount = a.local;
      if (a.chartRole) u.chartRole = a.chartRole;
      if (a.doctorName) u.defaultDoctorName = a.doctorName;
    }
    return u;
  }

  function chartVisible(email) { var a = accountFor(email); return !!(a && a.chartVisible); }
  function isBlockedView(email, view, opts) {
    if (!isRoleAccount(email) || BLOCKED_VIEWS.indexOf(view) < 0) return false;
    if (view === 'dailySales' && opts && opts.canDailySales === true) return false;
    return true;
  }

  /** 상담 차트 편집 판정 (staff.html _chartCanEdit 과 같은 규칙 — 테스트용).
   *  12/24 원장님 결정: chartRole 과 상관없이 세 창(doctor·consult·staff) 모두 편집. chartRole 은 defaultTab 에만 쓴다. */
  var CHART_EDIT_ALL = true;
  function canEditSection(chartRole, section) {
    if (!CHART_EDIT_ALL) return false;
    return section === 'doctor' || section === 'consult' || section === 'staff';
  }
  function defaultTab(chartRole) {
    if (chartRole === 'consultant') return 'consult';
    if (chartRole === 'staff') return 'staff';
    return 'doctor';
  }

  /**
   * 생성 스크립트 계획 (순수) — 신규 4개 계정 Auth 생성 + settings/staff·crmAccess 추가.
   * existing: { authEmails:[이미 있는 Auth 이메일], lists:{ staff:[...], crmAccess:[...] } }
   * 반환 { auth:[{email, displayName, action:'create'|'skip'}], lists:{staff:{add:[], keep:[]}, crmAccess:{...}}, summary }
   */
  function planProvision(existing) {
    var ex = existing || {};
    var authSet = {}; (ex.authEmails || []).forEach(function (e) { authSet[norm(e)] = true; });
    var lists = ex.lists || {};
    var plan = { auth: [], lists: { staff: { add: [], keep: [] }, crmAccess: { add: [], keep: [] } } };
    var has = function (name, e) { return (lists[name] || []).map(norm).indexOf(e) >= 0; };
    Object.keys(ACCOUNTS).forEach(function (k) {
      var a = ACCOUNTS[k], e = emailOf(a.local);
      if (a.isNew) plan.auth.push({ email: e, displayName: a.label, action: authSet[e] ? 'skip' : 'create' });
      (has('staff', e) ? plan.lists.staff.keep : plan.lists.staff.add).push(e);
      if (a.crmAccess) (has('crmAccess', e) ? plan.lists.crmAccess.keep : plan.lists.crmAccess.add).push(e);
    });
    plan.summary = {
      create: plan.auth.filter(function (x) { return x.action === 'create'; }).length,
      skipped: plan.auth.filter(function (x) { return x.action === 'skip'; }).length,
      staffAdd: plan.lists.staff.add.length,
      crmAdd: plan.lists.crmAccess.add.length
    };
    return plan;
  }

  /** 비밀번호 입력 검증 — 규칙은 원장님이 정한다. 여기선 Firebase 최소(6자)·공백·이메일 동일만 막는다. */
  function validatePassword(pw, email) {
    var p = String(pw == null ? '' : pw);
    if (p.length < 6) return 'TOO_SHORT';
    if (/\s/.test(p)) return 'HAS_SPACE';
    if (p.length > 128) return 'TOO_LONG';
    if (norm(p) === norm(email) || norm(p) === norm(email).split('@')[0]) return 'SAME_AS_EMAIL';
    return '';
  }

  return {
    DOMAIN: DOMAIN, ACCOUNTS: ACCOUNTS, BLOCKED_VIEWS: BLOCKED_VIEWS, FORBIDDEN_LISTS: FORBIDDEN_LISTS,
    OWNER_ACCOUNTS: OWNER_ACCOUNTS, OWNER_LABEL: OWNER_LABEL, isOwnerAccount: isOwnerAccount, accountKindLabel: accountKindLabel,
    emailOf: emailOf, accountFor: accountFor, isRoleAccount: isRoleAccount, sharedUser: sharedUser,
    chartVisible: chartVisible, isBlockedView: isBlockedView, canEditSection: canEditSection, defaultTab: defaultTab, CHART_EDIT_ALL: CHART_EDIT_ALL,
    planProvision: planProvision, validatePassword: validatePassword
  };
});
