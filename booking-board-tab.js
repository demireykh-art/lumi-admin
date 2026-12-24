/* ===========================================================
   booking-board-tab.js — 통합앱 「📅 자체 예약판」 화면 (2026-12-21 · Phase 1-A 2/3)
   -----------------------------------------------------------
   · 3트랙(유경훈·김민정·관리·수액) × 30분 데스크 그리드 + 모바일 리스트(767.98px 미디어쿼리로 전환)
   · 예약 칩 → 상세 드로어(모바일 바텀시트) · 새 예약 폼 · 예약대기 목록 [예약 잡기] · 시간 변경 · 상태 전이 · 이력
   · 데이터: appointments(그날 1일 구독) · slotLocks(트랜잭션으로만 생성·삭제) · settings/bookingConfig(읽기만)
             · clinicSchedule(staff.html 의 _clinicSched 실시간 구독 재사용)
   · 순수 계산은 booking-lib.js(window.BookingLib). 이 파일은 화면·Firestore 만.
   · staff.html 인라인 전역(db·currentUser·isBizAdmin·isAdminHigh·canCrm·_clinicSched …)은
     최상위 let/const 라 window 속성이 아니다 → G(name) 으로 이름을 직접 읽는다(consult-chart-tab.js 와 같음).
   · 마운트 지점 #bookingBoardBody 는 3/3 에서 staff.html 에 추가한다. 스크립트 순서: booking-lib.js → booking-board-tab.js
   ⚠️ 옛 bookings 컬렉션은 쓰지 않는다. 자동 확정 없음(💰 입금 매칭은 배지만). 로그에 이름·전화번호를 남기지 않는다.
   =========================================================== */
(function () {
  'use strict';
  if (window.BookingBoardTab) return;

  var Lib = window.BookingLib;

  /* eslint-disable no-undef */
  function G(name) {
    try {
      switch (name) {
        case 'db': return typeof db !== 'undefined' ? db : null;
        case 'currentUser': return typeof currentUser !== 'undefined' ? currentUser : null;
        case 'isBizAdmin': return typeof isBizAdmin !== 'undefined' ? isBizAdmin : false;
        case 'isAdminHigh': return typeof isAdminHigh !== 'undefined' ? isAdminHigh : false;
        case 'canCrm': return typeof canCrm !== 'undefined' ? canCrm : false;
        case '_clinicSched': return typeof _clinicSched !== 'undefined' ? _clinicSched : {};
        case '_clinicSchedOf': return typeof _clinicSchedOf === 'function' ? _clinicSchedOf : null;
        case '_initClinicSchedRealtime': return typeof _initClinicSchedRealtime === 'function' ? _initClinicSchedRealtime : null;
        case '_chartToast': return typeof _chartToast === 'function' ? _chartToast : null;
        case '_uiConfirm': return typeof _uiConfirm === 'function' ? _uiConfirm : null;
        case '_uiPrompt': return typeof _uiPrompt === 'function' ? _uiPrompt : null;
        case 'ConsultChartTab': return window.ConsultChartTab || null;
        case 'BookingSyncLib': return window.BookingSyncLib || null;
        case 'BookingCallbackLib': return window.BookingCallbackLib || null;
      }
    } catch (_) {}
    return null;
  }
  /* eslint-enable no-undef */

  var TRACK_FILTERS = [{ id: 'all', label: '전체' }, { id: 'yoo', label: '유경훈' }, { id: 'kim', label: '김민정' }, { id: 'skin', label: '피부관리' }, { id: 'iv', label: '항노화' }];
  var FORM_CHANNELS = ['desk', 'walkin', 'phone070', 'talktalk', 'kakao', 'line', 'naver'];
  var FULL_MSG = '이미 예약이 있습니다 — 다른 시간을 고르세요';

  function kstToday() { return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); }
  function blankForm() {
    return { mode: 'new', apptId: '', date: S ? S.date : kstToday(), track: 'yoo', start: '', name: '', phone: '', chartNo: '',
      treatment: '', depositRequired: false, depositAmount: 110000, depositManual: false, note: '', channel: 'desk', undecided: false, saving: false };
  }

  var S = null;
  S = {
    mounted: false,
    date: kstToday(),
    trackFilter: 'all',
    config: Lib ? Lib.normalizeConfig(Lib.DEFAULT_CONFIG) : null,
    configLoaded: false,
    appts: [],
    loading: true,
    err: '',
    selectedId: null,
    formOpen: false,
    form: null,
    unsub: null,
    unsubDate: '',
    schedTimer: null,
    schedSig: '',
    noteDraft: {},
    showPhone: {},
    nextCache: {},
    formAppts: {},
    cbSel: {},
    cbBusy: false,
    busy: false
  };
  S.form = blankForm();

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function me() {
    var u = G('currentUser') || {};
    return { name: u.name || u.id || 'staff', email: String(u.email || '').toLowerCase() };
  }
  /** 편집 권한 = 관리자(bizAdmins ∪ adminHigh) ∪ settings/crmAccess — 규칙 isBookingEditor() 와 같은 기준 */
  function canEdit() { return !!G('isBizAdmin') || !!G('isAdminHigh') || !!G('canCrm'); }
  function toast(msg) { var t = G('_chartToast'); if (t) t(msg); }
  async function ask(msg) {
    var c = G('_uiConfirm');
    if (c) return !!(await c(msg));
    return window.confirm(msg);
  }
  async function askText(msg, def) {
    var p = G('_uiPrompt');
    if (p) return p(msg, def || '', 'text');
    return window.prompt(msg, def || '');
  }
  function stLabel(s) { return (Lib.STATUS_LABELS || {})[s] || s || ''; }
  function chLabel(c) { return (Lib.CHANNEL_LABELS || {})[c] || c || ''; }
  function chBadge(c) { return (Lib.CHANNEL_BADGES || {})[c] || '?'; }
  function trackById(id) {
    var ts = S.config ? S.config.tracks : [];
    for (var i = 0; i < ts.length; i++) if (ts[i].id === id) return ts[i];
    return null;
  }
  function trackName(id) { var t = trackById(id); return t ? t.name : (id || ''); }
  function capOf(id) { var t = trackById(id); return t ? t.capacity : 1; }
  function visibleTracks() {
    // 예전 3트랙의 care(관리·수액)는 그날 care 예약이 있을 때만 열로 보인다(새 예약 금지 · 기존 예약 표시용)
    var ts = Lib.tracksSorted(S.config).filter(function (t) {
      return !t.legacy || S.appts.some(function (a) { return a && a.track === t.id; });
    });
    return S.trackFilter === 'all' ? ts : ts.filter(function (t) { return t.id === S.trackFilter; });
  }
  function apptById(id) {
    for (var i = 0; i < S.appts.length; i++) if (S.appts[i].id === id) return S.appts[i];
    return null;
  }
  function mmdd(dateStr) { return String(dateStr || '').slice(5, 10); }
  function fmtAt(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso || '');
    var p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function fmtWon(n) { return (Math.round(Number(n) || 0)).toLocaleString('ko-KR') + '원'; }
  /** 📞 콜백 상태 배지(칩·모바일 카드·예약대기 목록) — 라이브러리가 없거나 콜백이 없으면 빈 문자열 */
  function cbBadge(a) {
    var CB = G('BookingCallbackLib');
    if (!CB || !a || !a.callback) return '';
    var t = CB.badgeText(a.callback);
    return t ? '<span class="bb-cb' + (a.callback.status === 'closed' ? ' closed' : '') + '" title="재예약 콜백: ' + esc(CB.label(a.callback.status)) + '">' + esc(t) + '</span>' : '';
  }

  // ── 진료일정(clinicSchedule) ──────────────────────────────
  function schedFor(date) {
    var f = G('_clinicSchedOf');
    var sched = null;
    try { sched = f ? f(date) : null; } catch (_) { sched = null; }
    var raw = (G('_clinicSched') || {})[date] || null;
    return { sched: sched, rawSched: raw };
  }
  // ── 담당 직군 근무(employees + 승인 연차·반차, 2026-12-23 · 2/4) ──
  //   직원 목록을 못 읽으면 staff=null → 예전처럼 진료일정만으로 판정(상단 노란 안내).
  function loadEmployees() {
    if (S.empLoading || S.employees) return;
    var d = G('db');
    if (!d) return;
    var q;
    try { q = d.collection('employees').get(); } catch (e) { S.empErr = 'unavailable'; S.employees = null; S.empLoading = true; return; }
    S.empLoading = true;
    Promise.resolve(q).then(function (snap) {
      S.employees = snap.docs.map(function (doc) { var x = doc.data() || {}; return { id: doc.id, name: x.name || '', role: x.role || '', status: x.status || '', resignDate: x.resignDate || '', joinDate: x.joinDate || x.hireDate || '', isTestAccount: !!x.isTestAccount }; });
      S.empErr = ''; S.empLoading = false; render();
    }).catch(function (e) {
      S.empLoading = false; S.empErr = (e && (e.code || e.message)) || 'error';
      console.warn('[booking-board] employees 읽기 실패 — 근무 판정 없이 표시:', S.empErr);
      render();
    });
  }
  function loadLeaves(date) {
    S.leaves = S.leaves || {};
    if (!date || S.leaves[date] !== undefined) return;
    var d = G('db');
    if (!d) return;
    var q;
    try { q = d.collection('leaveRequests').where('dates', 'array-contains', date).get(); } catch (e) { S.leaves[date] = null; return; }
    S.leaves[date] = null;   // 읽는 중
    Promise.resolve(q).then(function (snap) {
      S.leaves[date] = snap.docs.map(function (doc) { var x = doc.data() || {}; return { id: doc.id, employeeId: x.employeeId, type: x.type, status: x.status, dates: x.dates || [], dateStatuses: x.dateStatuses || {} }; });
      render(); if (S.formOpen) renderFormSlots();
    }).catch(function (e) {
      S.leaves[date] = undefined;
      console.warn('[booking-board] leaveRequests 읽기 실패:', e && (e.code || e.message));
    });
  }
  function staffFor(date) {
    if (!S.employees) { loadEmployees(); return null; }
    var lr = S.leaves && S.leaves[date];
    if (!lr) { loadLeaves(date); return null; }
    return { employees: S.employees, leaveRequests: lr };
  }
  function dayOf(trackId, date) {
    var sc = schedFor(date || S.date);
    return Lib.slotsForDay({
      date: date || S.date, trackId: trackId, config: S.config,
      sched: sc.sched, rawSched: sc.rawSched, staff: staffFor(date || S.date),
      appointments: S.appts, now: new Date()
    });
  }
  /** 진료일정 변화 감지 — staff.html 구독 콜백을 건드리지 않고 그날 값만 비교 */
  function schedSigOf(date) {
    try { return JSON.stringify(schedFor(date)); } catch (_) { return ''; }
  }
  function startSchedWatch() {
    var init = G('_initClinicSchedRealtime');
    if (init) { try { init(); } catch (e) { console.warn('[booking-board] 진료일정 구독 실패:', e && e.message || e); } }
    if (S.schedTimer) return;
    S.schedSig = schedSigOf(S.date);
    S.schedTimer = setInterval(function () {
      if (!isVisible()) return;
      var sig = schedSigOf(S.date);
      if (sig !== S.schedSig) { S.schedSig = sig; render(); }
    }, 5000);
  }
  function isVisible() { var b = $('bookingBoardBody'); return !!(b && b.offsetParent !== null); }

  // ── 스타일 (bb- 접두사 · 모바일 규칙은 @media (max-width:767.98px) 안에만) ──
  function injectStyle() {
    if ($('bbStyle')) return;
    var R = '.bb-root ';
    var css = ''
      + '.bb-root{--bb-requested:#9ca3af;--bb-deposit:#f59e0b;--bb-confirmed:#3b82f6;--bb-arrived:#10b981;--bb-done:#4b5563;--bb-off:#ef4444;font-size:.85rem;color:var(--text)}'
      + R + '.bb-btn{min-height:36px;padding:.4rem .75rem;font-size:.8rem;font-weight:600;font-family:inherit;border:1px solid var(--border);border-radius:var(--r-sm,8px);background:#fff;color:var(--text);cursor:pointer;white-space:nowrap}'
      + R + '.bb-btn.pri{background:var(--text);border-color:var(--text);color:#fff}'
      + R + '.bb-btn.ok{background:#ecfdf5;border-color:#6ee7b7;color:#065f46}'
      + R + '.bb-btn.warn{background:#fff7ed;border-color:#fdba74;color:#9a3412}'
      + R + '.bb-btn.bad{background:#fef2f2;border-color:#fca5a5;color:#991b1b}'
      + R + '.bb-btn:disabled{opacity:.45;cursor:default}'
      + R + '.bb-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}'
      + R + '.bb-muted{font-size:.72rem;color:var(--text-secondary,#6b7280)}'
      + R + '.bb-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:.5rem 0}'
      + R + '.bb-date{font-weight:700;font-size:.95rem;min-width:8.5em;text-align:center}'
      + R + '.bb-in{box-sizing:border-box;padding:.45rem .55rem;font-size:.85rem;font-family:inherit;border:1px solid var(--border);border-radius:var(--r-sm,8px);background:#fff;color:var(--text)}'
      + R + '.bb-chipf{min-height:32px;padding:.3rem .7rem;border:1px solid var(--border);border-radius:999px;background:#fff;font-size:.78rem;font-family:inherit;cursor:pointer;color:var(--text)}'
      + R + '.bb-chipf.on{background:var(--text);border-color:var(--text);color:#fff}'
      + R + '.bb-legend{display:flex;gap:10px;flex-wrap:wrap;font-size:.7rem;color:var(--text-secondary,#6b7280)}'
      + R + '.bb-legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:3px;vertical-align:-1px}'
      + R + '.bb-ro{font-size:.72rem;padding:.2rem .5rem;border-radius:999px;background:#f3f4f6;color:#4b5563}'
      + R + '.bb-banner{padding:.5rem .7rem;border-radius:8px;background:#fef2f2;color:#991b1b;font-size:.8rem;margin:.4rem 0}'
      + R + '.bb-banner.info{background:#eff6ff;color:#1e40af}'
      + R + '.bb-err{padding:.5rem .7rem;border-radius:8px;background:#fff7ed;color:#9a3412;font-size:.8rem;margin:.4rem 0}'
      // 상태 색
      + R + '.bb-st-requested{--c:var(--bb-requested)}' + R + '.bb-st-deposit_waiting{--c:var(--bb-deposit)}'
      + R + '.bb-st-confirmed{--c:var(--bb-confirmed)}' + R + '.bb-st-arrived{--c:var(--bb-arrived)}'
      + R + '.bb-st-done{--c:var(--bb-done)}' + R + '.bb-st-cancelled{--c:var(--bb-off)}' + R + '.bb-st-noshow{--c:var(--bb-off)}'
      + R + '.bb-stc{display:inline-block;padding:.1rem .45rem;border-radius:999px;font-size:.68rem;font-weight:700;color:#fff;background:var(--c,#9ca3af)}'
      // 그리드
      + R + '.bb-grid{display:grid;border:1px solid var(--border);border-radius:10px;overflow:hidden;background:#fff}'
      + R + '.bb-gh{position:sticky;top:0;z-index:1;background:#f9fafb;border-bottom:1px solid var(--border);padding:.45rem .5rem;font-weight:700;font-size:.8rem}'
      + R + '.bb-gh small{font-weight:400;color:var(--text-secondary,#6b7280);font-size:.68rem;margin-left:4px}'
      + R + '.bb-gt{padding:.35rem .4rem;font-size:.75rem;color:var(--text-secondary,#6b7280);border-top:1px solid #f1f5f9;text-align:right;font-variant-numeric:tabular-nums}'
      + R + '.bb-gc{padding:3px;border-top:1px solid #f1f5f9;border-left:1px solid #f1f5f9;min-height:40px;display:flex;flex-direction:column;gap:3px}'
      + R + '.bb-gc.past{background:repeating-linear-gradient(135deg,#f9fafb 0 6px,#f1f5f9 6px 12px)}'
      + R + '.bb-gc.none{background:#fafafa}'
      + R + '.bb-gclosed{border-left:1px solid #f1f5f9;display:flex;align-items:center;justify-content:center;background:#fef2f2;color:#991b1b;font-size:.8rem;text-align:center;padding:1rem;writing-mode:horizontal-tb}'
      + R + '.bb-plus{flex:1;min-height:32px;border:1px dashed #d1d5db;border-radius:6px;background:transparent;color:#9ca3af;font-size:1rem;cursor:pointer;font-family:inherit}'
      + R + '.bb-plus:hover{background:#f9fafb;color:var(--text)}'
      + R + '.bb-full{font-size:.7rem;color:#9ca3af;text-align:center;padding:.3rem}'
      + R + '.bb-chip{display:flex;align-items:center;gap:4px;width:100%;text-align:left;border:none;border-left:4px solid var(--c,#9ca3af);border-radius:6px;background:color-mix(in srgb,var(--c,#9ca3af) 12%,#fff);padding:.3rem .4rem;font-size:.75rem;font-family:inherit;color:var(--text);cursor:pointer;min-height:32px;overflow:hidden}'
      + R + '.bb-chip .nm{font-weight:700;white-space:nowrap}'
      + R + '.bb-chip .tr{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#4b5563}'
      + R + '.bb-chip.off{opacity:.55;text-decoration:line-through}'
      + R + '.bb-chip.sel{outline:2px solid var(--c,#9ca3af);outline-offset:1px}'
      + R + '.bb-ch{display:inline-block;min-width:16px;text-align:center;font-size:.62rem;font-weight:700;border-radius:4px;background:#111827;color:#fff;padding:0 3px}'
      // 요약 · 예약대기
      + R + '.bb-sum{display:flex;gap:10px;flex-wrap:wrap;margin:.7rem 0 .3rem;font-size:.8rem}'
      + R + '.bb-sum b{font-variant-numeric:tabular-nums}'
      + R + '.bb-box{border:1px solid var(--border);border-radius:10px;background:#fff;padding:.6rem .7rem;margin:.5rem 0}'
      + R + '.bb-box>summary{cursor:pointer;font-weight:700;font-size:.82rem}'
      + R + '.bb-li{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:.45rem 0;border-top:1px solid #f1f5f9}'
      + R + '.bb-li:first-of-type{border-top:none}'
      // 모바일 전용 영역(데스크에선 숨김)
      + R + '.bb-mobile{display:none}'
      + R + '.bb-strip{display:flex;gap:6px;overflow-x:auto;padding:2px 0 6px;-webkit-overflow-scrolling:touch}'
      + R + '.bb-day{flex:0 0 auto;min-width:52px;min-height:var(--tap-min,48px);border:1px solid var(--border);border-radius:10px;background:#fff;font-family:inherit;color:var(--text);cursor:pointer;display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:.72rem;position:relative}'
      + R + '.bb-day b{font-size:.95rem}'
      + R + '.bb-day.on{background:var(--text);border-color:var(--text);color:#fff}'
      + R + '.bb-day .dot{position:absolute;top:4px;right:6px;font-size:.6rem;font-weight:700}'
      + R + '.bb-mrow{display:flex;gap:8px;align-items:stretch;padding:4px 0;border-top:1px solid #f1f5f9}'
      + R + '.bb-mrow .t{flex:0 0 3.2em;font-size:.78rem;color:var(--text-secondary,#6b7280);padding-top:.7rem;font-variant-numeric:tabular-nums}'
      + R + '.bb-mrow .c{flex:1;display:flex;flex-direction:column;gap:var(--sp-1,8px);min-width:0}'
      + R + '.bb-mcard{display:flex;flex-direction:column;gap:2px;text-align:left;border:1px solid var(--border);border-left:4px solid var(--c,#9ca3af);border-radius:10px;background:#fff;padding:.5rem .6rem;min-height:var(--tap-min,48px);font-family:inherit;color:var(--text);cursor:pointer}'
      + R + '.bb-mcard.off{opacity:.55}' + R + '.bb-mcard.off .nm{text-decoration:line-through}'
      + R + '.bb-mplus{min-height:var(--tap-min,48px);border:1px dashed #d1d5db;border-radius:10px;background:transparent;color:#6b7280;font-family:inherit;font-size:.8rem;cursor:pointer;text-align:left;padding:0 .7rem}'
      // 오버레이(드로어·폼)
      + R + '.bb-back{position:fixed;inset:0;background:rgba(0,0,0,.3);z-index:9000}'
      + R + '.bb-panel{position:fixed;top:0;right:0;bottom:0;width:min(420px,100vw);background:#fff;z-index:9001;box-shadow:-8px 0 24px rgba(0,0,0,.15);overflow-y:auto;padding:var(--sp-2,16px);box-sizing:border-box}'
      + R + '.bb-ph{display:flex;align-items:center;gap:8px;margin-bottom:var(--sp-1,8px);font-size:.95rem}'
      + R + '.bb-kv{display:flex;gap:8px;padding:.3rem 0;border-top:1px solid #f1f5f9;font-size:.82rem}'
      + R + '.bb-kv>span{flex:0 0 5em;color:var(--text-secondary,#6b7280)}'
      + R + '.bb-kv>div{flex:1;min-width:0;word-break:break-all}'
      + R + '.bb-acts{display:flex;flex-wrap:wrap;gap:8px;margin:var(--sp-2,16px) 0 0}'
      + R + '.bb-sec{margin-top:var(--sp-3,24px)}'
      + R + '.bb-hist{font-size:.74rem;color:#4b5563;padding:.25rem 0;border-top:1px solid #f1f5f9}'
      + R + '.bb-lbl{display:block;font-size:.72rem;color:var(--text-secondary,#6b7280);margin:6px 0 3px}'
      + R + '.bb-g2{display:grid;grid-template-columns:1fr 1fr;gap:8px}'
      + R + '.bb-g2 .bb-in{width:100%}'
      + R + '.bb-check{display:flex;align-items:center;gap:6px;font-size:.8rem;margin:8px 0;cursor:pointer}'
      + R + '.bb-slots{margin:6px 0 4px}'
      + R + '.bb-slot{min-height:36px;min-width:4.2em;border:1px solid var(--border);border-radius:8px;background:#fff;font-family:inherit;font-size:.8rem;cursor:pointer;color:var(--text);font-variant-numeric:tabular-nums}'
      + R + '.bb-slot.on{background:var(--bb-confirmed);border-color:var(--bb-confirmed);color:#fff}'
      // 📞 재예약 콜백 (booking-callback-lib.js)
      + R + '.bb-cb{display:inline-block;padding:.05rem .4rem;border-radius:999px;font-size:.64rem;font-weight:700;background:#ede9fe;color:#5b21b6;white-space:nowrap}'
      + R + '.bb-cb.closed{background:#f3f4f6;color:#6b7280}'
      + R + '.bb-cbbox{border:1px solid #ddd6fe;border-radius:10px;background:#faf5ff;padding:var(--sp-1,8px) var(--sp-2,16px) var(--sp-2,16px)}'
      + R + '.bb-cbscript{font-size:.8rem;line-height:1.5;background:#fff;border:1px dashed #c4b5fd;border-radius:8px;padding:.5rem .6rem;margin:6px 0}'
      + R + '.bb-cblog{font-size:.74rem;color:#4b5563;padding:.35rem 0;border-top:1px solid #ede9fe;word-break:break-all}'
      + '@media (max-width:767.98px){'
      +   R + '.bb-desk{display:none}'
      +   R + '.bb-mobile{display:block}'
      +   R + '.bb-legend{display:none}'
      +   R + '.bb-btn{min-height:var(--tap-min,48px);padding:0 var(--sp-2,16px)}'
      +   R + '.bb-chipf{min-height:var(--tap-min,48px);flex:1;padding:0 .4rem}'
      +   R + '.bb-seg{display:flex;gap:var(--tap-gap,8px);width:100%}'
      +   R + '.bb-bar{gap:var(--tap-gap,8px);margin:var(--sp-1,8px) 0}'
      +   R + '.bb-li .bb-btn{flex:1}'
      +   R + '.bb-panel{top:auto;left:0;right:0;width:100%;max-height:88vh;border-radius:16px 16px 0 0;box-shadow:0 -8px 24px rgba(0,0,0,.15);padding:var(--sp-2,16px) var(--sp-2,16px) calc(var(--sp-3,24px) + env(safe-area-inset-bottom,0px))}'
      +   R + '.bb-acts .bb-btn{flex:1 1 calc(50% - 8px)}'
      +   R + '.bb-slot{min-height:var(--tap-min,48px);min-width:5em}'
      +   R + '.bb-in{min-height:var(--tap-min,48px);font-size:16px}'
      +   R + '.bb-check{min-height:var(--tap-min,48px)}'
      +   R + '.bb-check input{width:22px;height:22px}'
      +   R + '.bb-cbbox .bb-btn{flex:1 1 calc(50% - 8px)}'
      +   R + '.bb-cbbox{padding:var(--sp-2,16px)}'
      + '}';
    var st = document.createElement('style');
    st.id = 'bbStyle';
    st.textContent = css;
    document.head.appendChild(st);
  }

  // ── 마운트 ───────────────────────────────────────────────
  function mount() {
    var body = $('bookingBoardBody');
    if (!body) { console.warn('[booking-board] #bookingBoardBody 없음'); return false; }
    if (S.mounted && $('bbMain')) return true;
    body.innerHTML = '<div class="bb-root" id="bbRoot"><div id="bbMain"></div><div id="bbOverlay"></div></div>';
    var root = $('bbRoot');
    root.addEventListener('click', onClick);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && isVisible() && (S.formOpen || S.selectedId)) closeOverlay();
    });
    S.mounted = true;
    return true;
  }

  // ── 데이터 ───────────────────────────────────────────────
  async function loadConfig() {
    if (S.configLoaded) return;
    var d = G('db');
    if (!d) return;
    try {
      var doc = await d.collection('settings').doc('bookingConfig').get();
      S.config = Lib.normalizeConfig(doc.exists ? doc.data() : Lib.DEFAULT_CONFIG);
    } catch (e) {
      console.warn('[booking-board] bookingConfig 읽기 실패 — 기본값 사용:', e && e.code || e && e.message || e);
      S.config = Lib.normalizeConfig(Lib.DEFAULT_CONFIG);
    }
    S.configLoaded = true;
  }
  function subscribe() {
    var d = G('db');
    if (!d) { S.loading = false; S.err = 'Firestore 연결 없음'; return; }
    if (S.unsub && S.unsubDate === S.date) return;
    if (S.unsub) { try { S.unsub(); } catch (_) {} S.unsub = null; }
    var date = S.date;
    S.unsubDate = date;
    S.loading = true; S.err = ''; S.appts = [];
    S.unsub = d.collection('appointments').where('date', '==', date).onSnapshot(function (snap) {
      if (S.date !== date) return;
      S.appts = snap.docs.map(function (doc) { return Object.assign({ id: doc.id }, doc.data()); });
      S.loading = false; S.err = '';
      render();
    }, function (err) {
      console.warn('[booking-board] appointments 구독 실패:', err && err.code || err && err.message || err);
      S.loading = false;
      S.err = '예약을 불러오지 못했습니다' + (err && err.code ? ' (' + err.code + ')' : '') + ' — 새로고침해 보세요.';
      render();
    });
  }
  function setDate(date) {
    if (!date || !Lib.parseYmd(date)) return;
    if (date === S.date) return;
    S.date = date;
    S.selectedId = null;
    S.schedSig = schedSigOf(date);
    subscribe();
    render();
  }

  // ── 렌더 ─────────────────────────────────────────────────
  function render() {
    if (!S.mounted || !$('bbMain')) return;
    $('bbMain').innerHTML = renderHeader() + renderBanners() + '<div id="bbShadowMount"></div>' + renderDesk() + renderMobile() + renderOrphans() + renderSummary();
    renderShadow();
    renderOverlay();
  }
  /** 🧮 수용력 섀도우(읽기 전용, 2026-12-24) — resource-shadow-tab.js 가 없으면 아무것도 안 그린다. 저장·차단 없음. */
  function renderShadow() {
    var el = $('bbShadowMount'), P = window.ResourceShadowPanel;
    if (!el || !P || !window.ResourceScheduler) return;
    try {
      var seen = {}, times = [], close = -1, slotMin = (S.config && S.config.slotMin) || 30;
      Lib.tracksSorted(S.config).filter(function (t) { return !t.legacy; }).forEach(function (t) {
        dayOf(t.id).slots.forEach(function (s) {
          if (!seen[s.start]) { seen[s.start] = true; times.push(s.start); }
          close = Math.max(close, Lib.minutesOf(s.start) + slotMin);
        });
      });
      times.sort(function (a, b) { return Lib.minutesOf(a) - Lib.minutesOf(b); });
      P.render(el, { date: S.date, appointments: S.appts, staff: staffFor(S.date), config: S.config, times: times, closeAt: close > 0 ? Lib.hhmmOf(close) : '' });
    } catch (e) { console.warn('[booking-board] 섀도우 패널 실패:', e && e.message); }
  }

  function renderHeader() {
    var edit = canEdit();
    var filters = TRACK_FILTERS.map(function (f) {
      return '<button type="button" class="bb-chipf' + (S.trackFilter === f.id ? ' on' : '') + '" data-act="filter" data-v="' + f.id + '">' + esc(f.label) + '</button>';
    }).join('');
    var legend = '<div class="bb-legend">'
      + '<span><i style="background:var(--bb-requested)"></i>예약대기</span>'
      + '<span><i style="background:var(--bb-deposit)"></i>예약금대기</span>'
      + '<span><i style="background:var(--bb-confirmed)"></i>확정</span>'
      + '<span><i style="background:var(--bb-arrived)"></i>내원</span>'
      + '<span><i style="background:var(--bb-done)"></i>완료</span>'
      + '<span><i style="background:var(--bb-off)"></i><s>취소/노쇼</s></span>'
      + '</div>';
    return ''
      + '<div class="bb-bar bb-desk">'
      +   '<button type="button" class="bb-btn" data-act="prevDay" aria-label="전날">‹</button>'
      +   '<span class="bb-date">' + esc(Lib.fmtDateKo(S.date)) + '</span>'
      +   '<button type="button" class="bb-btn" data-act="nextDay" aria-label="다음날">›</button>'
      +   '<button type="button" class="bb-btn" data-act="today">오늘</button>'
      +   '<input type="date" class="bb-in" data-act="pickDate" value="' + esc(S.date) + '" aria-label="날짜 선택">'
      +   '<span style="flex:1"></span>'
      +   (edit ? '<button type="button" class="bb-btn pri" data-act="newAppt">+ 새 예약</button>' : '<span class="bb-ro">🔒 읽기 전용</span>')
      + '</div>'
      + '<div class="bb-mobile">' + renderStrip()
      +   '<div class="bb-bar"><span class="bb-date" style="text-align:left;flex:1">' + esc(Lib.fmtDateKo(S.date)) + '</span>'
      +   '<input type="date" class="bb-in" data-act="pickDate" value="' + esc(S.date) + '" aria-label="날짜 선택" style="min-height:var(--tap-min,48px)">'
      +   (edit ? '<button type="button" class="bb-btn pri" data-act="newAppt">+ 새 예약</button>' : '<span class="bb-ro">🔒 읽기 전용</span>')
      +   '</div>'
      + '</div>'
      + '<div class="bb-bar"><div class="bb-row bb-seg">' + filters + '</div><span style="flex:1"></span>' + legend + '</div>';
  }

  function renderStrip() {
    var today = kstToday();
    var first = (S.date >= today && S.date <= Lib.addDays(today, 6)) ? today : S.date;
    var wd = ['일', '월', '화', '수', '목', '금', '토'];
    var html = '<div class="bb-strip">';
    for (var i = 0; i < 7; i++) {
      var d = Lib.addDays(first, i);
      var cnt = d === S.date ? S.appts.filter(function (a) { return Lib.isBlockingAppt(a, S.config); }).length : 0;
      html += '<button type="button" class="bb-day' + (d === S.date ? ' on' : '') + '" data-act="setDate" data-v="' + d + '">'
        + (cnt ? '<span class="dot">' + cnt + '</span>' : '')
        + '<span>' + (d === today ? '오늘' : wd[Lib.dowOf(d)]) + '</span><b>' + Number(d.slice(8, 10)) + '</b></button>';
    }
    return html + '</div>';
  }

  function renderBanners() {
    var out = '';
    if (S.err) out += '<div class="bb-err">⚠️ ' + esc(S.err) + '</div>';
    var sc = schedFor(S.date).sched;
    var ts = visibleTracks();
    var days = ts.map(function (t) { return dayOf(t.id); });
    if (sc && (sc.type === 'holiday' || sc.type === 'closed')) {
      out += '<div class="bb-banner">🔴 ' + (sc.type === 'holiday' ? '공휴일' : '병원 휴무') + (sc.label ? ' · ' + esc(sc.label) : '') + '</div>';
    } else if (sc && sc.label) {
      out += '<div class="bb-banner info">📌 ' + esc(sc.label) + '</div>';
    } else if (days.length && days.every(function (d) { return !d.open; })) {
      out += '<div class="bb-banner">🔴 진료 없는 날(정기휴무)</div>';
    }
    if (S.empErr) out += '<div class="bb-banner info">⚠️ 직원 근무표를 읽지 못해 연차·반차를 반영하지 못했습니다 (' + esc(S.empErr) + ')</div>';
    var notes = [];
    ts.forEach(function (t, i) {
      var sf = days[i] && days[i].staffing;
      if (!sf || !sf.applies) return;
      if (days[i].open && sf.offNames.length) notes.push(t.name + ': ' + sf.offNames.join(', ') + ' 휴무');
      if (sf.pendingNames.length) notes.push(t.name + ': ' + sf.pendingNames.join(', ') + ' 연차 신청 중(승인 전 · 예약 열림)');
    });
    if (notes.length) out += '<div class="bb-banner info">🗓 ' + esc(notes.join(' · ')) + '</div>';
    if (S.loading) out += '<div class="bb-muted" style="margin:.3rem 0">불러오는 중...</div>';
    return out;
  }

  /** 칩에 그릴 예약 — requested(슬롯 미점유)는 아래 예약대기 목록에만 */
  function chipAppts(slot) { return (slot.appointments || []).filter(function (a) { return a.status !== 'requested'; }); }
  function isOff(a) { return a.status === 'cancelled' || a.status === 'noshow'; }

  function chipHtml(a) {
    var dep = a.deposit && a.deposit.matched === true;
    return '<button type="button" class="bb-chip bb-st-' + esc(a.status) + (isOff(a) ? ' off' : '') + (S.selectedId === a.id ? ' sel' : '') + '" data-act="openAppt" data-id="' + esc(a.id) + '" title="' + esc(stLabel(a.status)) + '">'
      + '<span class="bb-ch" title="' + esc(chLabel(a.channel)) + '">' + esc(chBadge(a.channel)) + '</span>'
      + '<span class="nm">' + esc(a.name || '(이름 없음)') + '</span>'
      + '<span class="tr">' + esc(a.treatment || '') + '</span>'
      + (dep ? '<span title="입금 확인">💰</span>' : '')
      + (a.conflict ? '<span title="충돌">⚠</span>' : '')
      + cbBadge(a)
      + '</button>';
  }

  function slotCellInner(trackId, slot, mobile) {
    var edit = canEdit();
    var chips = chipAppts(slot);
    var html = chips.map(mobile ? mobileCardHtml : chipHtml).join('');
    if (!slot.full && !slot.past) {
      if (edit) html += mobile
        ? '<button type="button" class="bb-mplus" data-act="plus" data-track="' + trackId + '" data-start="' + slot.start + '">＋ ' + esc(slot.start) + ' ' + esc(trackName(trackId)) + ' 빈 시간</button>'
        : '<button type="button" class="bb-plus" data-act="plus" data-track="' + trackId + '" data-start="' + slot.start + '" aria-label="' + esc(slot.start + ' 새 예약') + '">＋</button>';
    } else if (slot.full && !chips.some(function (a) { return Lib.isBlockingAppt(a, S.config); })) {
      html += '<div class="bb-full">마감</div>';
    }
    return html;
  }

  function renderDesk() {
    var ts = visibleTracks();
    if (!ts.length) return '';
    var days = ts.map(function (t) { return dayOf(t.id); });
    var seen = {}, times = [];
    days.forEach(function (d) { d.slots.forEach(function (s) { if (!seen[s.start]) { seen[s.start] = true; times.push(s.start); } }); });
    times.sort(function (a, b) { return Lib.minutesOf(a) - Lib.minutesOf(b); });
    var rows = Math.max(1, times.length);
    var html = '<div class="bb-desk"><div class="bb-grid" style="grid-template-columns:3.6em repeat(' + ts.length + ',minmax(0,1fr))">';
    html += '<div class="bb-gh" style="grid-row:1;grid-column:1"></div>';
    ts.forEach(function (t, i) {
      html += '<div class="bb-gh" style="grid-row:1;grid-column:' + (i + 2) + '">' + esc(t.name) + (t.naverItemId ? '<small>· ' + esc(t.naverItemId) + '</small>' : '') + '</div>';
    });
    if (!times.length) {
      html += '<div class="bb-gt" style="grid-row:2;grid-column:1"></div>';
    }
    times.forEach(function (tm, r) {
      html += '<div class="bb-gt" style="grid-row:' + (r + 2) + ';grid-column:1">' + esc(tm) + '</div>';
    });
    ts.forEach(function (t, i) {
      var d = days[i], col = i + 2;
      if (!d.open) {
        html += '<div class="bb-gclosed" style="grid-row:2 / span ' + rows + ';grid-column:' + col + '">' + esc(closedText(d)) + '</div>';
        return;
      }
      var byStart = {};
      d.slots.forEach(function (s) { byStart[s.start] = s; });
      times.forEach(function (tm, r) {
        var s = byStart[tm];
        var pos = 'grid-row:' + (r + 2) + ';grid-column:' + col;
        if (!s) { html += '<div class="bb-gc none" style="' + pos + '"></div>'; return; }
        html += '<div class="bb-gc' + (s.past ? ' past' : '') + '" style="' + pos + '">' + slotCellInner(t.id, s, false) + '</div>';
      });
    });
    return html + '</div></div>';
  }

  function closedText(d) {
    var why = { holiday: '공휴일', closed: '병원 휴무', trackOff: '이 트랙 휴무', weekly: '정기휴무', invalidDate: '날짜 오류', unknownTrack: '트랙 없음',
      noStaff: '담당 근무자 없음', legacyTrack: '예전 트랙(새 예약은 피부관리·항노화로)' }[d.offReason] || '휴무';
    var sf = d.staffing;
    var who = d.offReason === 'noStaff' && sf ? (sf.members.length ? ' (' + sf.offNames.join(', ') + ' 휴무)' : ' (담당 직원 미등록)') : '';
    return '🔴 ' + why + who + (d.label ? ' · ' + d.label : '');
  }

  function mobileCardHtml(a) {
    var dep = a.deposit && a.deposit.matched === true;
    return '<button type="button" class="bb-mcard bb-st-' + esc(a.status) + (isOff(a) ? ' off' : '') + '" data-act="openAppt" data-id="' + esc(a.id) + '">'
      + '<span class="bb-row" style="gap:6px"><span class="nm" style="font-weight:700">' + esc(a.name || '(이름 없음)') + '</span>'
      + '<span class="bb-stc">' + esc(stLabel(a.status)) + '</span>'
      + '<span class="bb-ch" title="' + esc(chLabel(a.channel)) + '">' + esc(chBadge(a.channel)) + '</span>'
      + (dep ? '<span>💰</span>' : '') + (a.conflict ? '<span>⚠</span>' : '') + cbBadge(a) + '</span>'
      + '<span class="bb-muted">' + esc(trackName(a.track)) + (a.treatment ? ' · ' + esc(a.treatment) : '') + '</span>'
      + '</button>';
  }

  function renderMobile() {
    var ts = visibleTracks();
    var days = ts.map(function (t) { return { t: t, d: dayOf(t.id) }; });
    var html = '<div class="bb-mobile">';
    days.filter(function (x) { return !x.d.open; }).forEach(function (x) {
      html += '<div class="bb-banner" style="margin:4px 0">' + esc(x.t.name) + ' — ' + esc(closedText(x.d)) + '</div>';
    });
    var seen = {}, times = [];
    days.forEach(function (x) { x.d.slots.forEach(function (s) { if (!seen[s.start]) { seen[s.start] = true; times.push(s.start); } }); });
    times.sort(function (a, b) { return Lib.minutesOf(a) - Lib.minutesOf(b); });
    times.forEach(function (tm) {
      var inner = '';
      days.forEach(function (x) {
        if (!x.d.open) return;
        var s = null;
        for (var i = 0; i < x.d.slots.length; i++) if (x.d.slots[i].start === tm) { s = x.d.slots[i]; break; }
        if (!s) return;
        if (s.past && !chipAppts(s).length) return;   // 지난 빈 시간은 모바일 목록에서 생략
        inner += slotCellInner(x.t.id, s, true);
      });
      if (inner) html += '<div class="bb-mrow"><div class="t">' + esc(tm) + '</div><div class="c">' + inner + '</div></div>';
    });
    if (!times.length && days.some(function (x) { return x.d.open; })) html += '<div class="bb-muted">시간표가 없습니다.</div>';
    return html + '</div>';
  }

  /** 시간표에 없는 시각(운영시간 밖·휴무일)에 잡힌 예약 — 숨기지 않고 따로 보여 준다 */
  function renderOrphans() {
    var ts = visibleTracks();
    var known = {};
    ts.forEach(function (t) { dayOf(t.id).slots.forEach(function (s) { known[t.id + '|' + s.start] = true; }); });
    var ids = ts.map(function (t) { return t.id; });
    var list = S.appts.filter(function (a) {
      return a.status !== 'requested' && a.start && ids.indexOf(a.track) >= 0 && !known[a.track + '|' + a.start];
    }).sort(function (a, b) { return Lib.minutesOf(a.start) - Lib.minutesOf(b.start); });
    if (!list.length) return '';
    return '<div class="bb-box"><b style="font-size:.82rem">⚠ 시간표 밖 예약 ' + list.length + '건</b> <span class="bb-muted">(운영시간 밖이거나 휴무일)</span>'
      + list.map(function (a) {
        return '<div class="bb-li"><span style="font-variant-numeric:tabular-nums">' + esc(a.start) + '</span> <span>' + esc(trackName(a.track)) + '</span>' + chipHtml(a) + '</div>';
      }).join('') + '</div>';
  }

  function renderSummary() {
    var c = Lib.summaryCounts(S.appts);
    var parts = Lib.STATUS_ORDER.map(function (s) {
      return '<span><span class="bb-stc bb-st-' + s + '">' + esc(stLabel(s)) + '</span> <b>' + (c[s] || 0) + '</b></span>';
    }).join('');
    var reqs = S.appts.filter(function (a) { return a.status === 'requested'; })
      .sort(function (a, b) { return String(a.createdAt || '').localeCompare(String(b.createdAt || '')); });
    var edit = canEdit();
    var list = reqs.length ? reqs.map(function (a) {
      return '<div class="bb-li">'
        + '<button type="button" class="bb-btn" data-act="openAppt" data-id="' + esc(a.id) + '" style="font-weight:700">' + esc(a.name || '(이름 없음)') + '</button>'
        + '<span class="bb-muted">' + esc(mmdd(a.date)) + (a.start ? ' ' + esc(a.start) : ' 시간 미정') + ' · ' + esc(trackName(a.track) || '트랙 미정') + ' (' + esc(chLabel(a.channel)) + ')'
        + (a.treatment ? ' · ' + esc(a.treatment) : '') + '</span>'
        + cbBadge(a)
        + '<span style="flex:1"></span>'
        + (edit ? '<button type="button" class="bb-btn ok" data-act="assign" data-id="' + esc(a.id) + '">예약 잡기</button>' : '')
        + '</div>';
    }).join('') : '<div class="bb-muted" style="padding:.3rem 0">예약대기가 없습니다.</div>';
    var CBL = G('BookingCallbackLib');
    var cbOpen = CBL ? CBL.openCount(S.appts) : 0;
    if (cbOpen) parts += '<span><span class="bb-cb">📞 콜백 진행</span> <b>' + cbOpen + '</b></span>';
    return '<div class="bb-sum">' + parts + '</div>'
      + '<details class="bb-box" open><summary>▼ 예약대기(슬롯 미점유) ' + reqs.length + '건</summary>' + list + '</details>';
  }

  /* ── ② 드로어 · 폼 · 트랜잭션 ─────────────────────────────── */
  function bbErr(code, msg) { var e = new Error(msg || code); e.bbCode = code; return e; }
  function errText(e) { return (e && (e.bbCode === 'FULL' ? FULL_MSG : (e.message || e.code))) || String(e); }
  function nowCtx() { var u = me(); return { now: new Date().toISOString(), name: u.name, email: u.email, config: S.config }; }
  function byObj(ctx) { return { name: ctx.name, email: ctx.email }; }
  function slotText(date, start) { return mmdd(date) + ' ' + (start || '시간 미정'); }

  /** 슬롯 잠금 문서들을 트랜잭션 안에서 읽는다(쓰기 전에 모든 읽기) */
  async function readLocks(tx, track, date, start) {
    var d = G('db');
    var ids = Lib.slotLockIds(track, date, start, capOf(track));
    var out = [];
    for (var i = 0; i < ids.length; i++) {
      var ref = d.collection('slotLocks').doc(ids[i]);
      var snap = await tx.get(ref);
      out.push({ id: ids[i], ref: ref, exists: snap.exists, data: snap.exists ? (snap.data() || {}) : null });
    }
    return out;
  }
  async function readLockById(tx, id) {
    var ref = G('db').collection('slotLocks').doc(id);
    var snap = await tx.get(ref);
    return { id: id, ref: ref, exists: snap.exists, data: snap.exists ? (snap.data() || {}) : null };
  }
  /** 이미 내가 잡은 잠금 → 그대로, 없으면 비어 있는 첫 칸, 그것도 없으면 null */
  function pickLock(locks, apptId) {
    var i;
    for (i = 0; i < locks.length; i++) if (locks[i].exists && locks[i].data.appointmentId === apptId) return { lock: locks[i], isNew: false };
    for (i = 0; i < locks.length; i++) if (!locks[i].exists) return { lock: locks[i], isNew: true };
    return null;
  }
  function lockDoc(apptId, track, date, start, now) {
    return { appointmentId: apptId, date: date, track: track, start: start, dateKey: date, createdAt: now };
  }
  /** 이 예약의 잠금 후보(슬롯 잠금 + 저장된 lockId) — 해제용 */
  async function readMyLocks(tx, cur) {
    var locks = cur.track && cur.date && cur.start ? await readLocks(tx, cur.track, cur.date, cur.start) : [];
    if (cur.lockId && !locks.some(function (l) { return l.id === cur.lockId; })) locks.push(await readLockById(tx, cur.lockId));
    return locks;
  }

  /** 🔄 네이버 동기화 큐(Phase 2, docs/booking-sync.md) — settings/bookingConfig.naverSync.enqueue 가 true 일 때만,
   *  같은 트랜잭션에서 bookingSyncQueue/{track}_{YYYYMMDD} 를 덮어쓴다(항상 dryRun:true · allowApply:false · 환자 정보 없음).
   *  꺼져 있으면(기본) 아무것도 쓰지 않는다. 쓰기는 반드시 트랜잭션의 모든 읽기 뒤에서 부른다. */
  function enqueueSync(tx, track, date, reason, apptId, ctx) {
    var SL = G('BookingSyncLib');
    if (!SL || !track || !date || !SL.syncOptions(S.config).enqueue) return;
    var ref = G('db').collection(SL.QUEUE_COLLECTION).doc(SL.syncQueueId(track, date));
    tx.set(ref, SL.buildQueueDoc({ trackId: track, date: date, reason: reason, appointmentId: apptId }, ctx));
  }

  async function createAppt() {
    var f = S.form, d = G('db');
    if (!canEdit()) { alert('예약 편집 권한이 없습니다.'); return; }
    if (!d) { alert('Firestore 연결 없음'); return; }
    if (!String(f.name || '').trim()) { alert('이름을 입력하세요.'); return; }
    if (!f.date || !Lib.parseYmd(f.date)) { alert('날짜를 고르세요.'); return; }
    if (!f.undecided && !f.start) { alert('빈 시간을 고르세요(또는 [시간 미정] 체크).'); return; }
    var ctx = nowCtx();
    var status = f.undecided ? 'requested' : (f.depositRequired ? 'deposit_waiting' : 'confirmed');
    var input = {
      date: f.date, start: f.undecided ? '' : f.start, end: f.undecided ? '' : Lib.timeRangeOf(f.start, S.config.slotMin),
      track: f.track, status: status, name: f.name, phone: f.phone, chartNo: f.chartNo, treatment: f.treatment,
      note: f.note, channel: f.channel, depositRequired: !!f.depositRequired,
      depositAmount: f.depositRequired ? (Number(f.depositAmount) || S.config.deposit.amount) : 0, lockId: ''
    };
    f.saving = true; renderFormFoot();
    try {
      var apptRef = d.collection('appointments').doc();
      await d.runTransaction(async function (tx) {
        if (f.undecided) {
          tx.set(apptRef, Lib.newAppointment(input, ctx));
          return;
        }
        var locks = await readLocks(tx, f.track, f.date, f.start);
        var pick = pickLock(locks, apptRef.id);
        if (!pick) throw bbErr('FULL');
        input.lockId = pick.lock.id;
        tx.set(apptRef, Lib.newAppointment(input, ctx));
        tx.set(pick.lock.ref, lockDoc(apptRef.id, f.track, f.date, f.start, ctx.now));
        enqueueSync(tx, f.track, f.date, 'create', apptRef.id, ctx);
      });
      toast('✅ 예약 저장');
      var goDate = f.date;
      closeOverlay();
      if (goDate !== S.date) setDate(goDate);
    } catch (e) {
      console.warn('[booking-board] 예약 저장 실패:', e && (e.bbCode || e.code || e.message));
      alert(e && e.bbCode === 'FULL' ? FULL_MSG : '예약 저장 실패: ' + errText(e));
      if (e && e.bbCode === 'FULL') { delete S.formAppts[f.date]; f.start = ''; renderFormSlots(); }
    } finally { f.saving = false; renderFormFoot(); }
  }

  /** 상태 변경 — 점유 상태로 가면 잠금 확보, 비점유로 가면 잠금 해제. 모두 한 트랜잭션 */
  async function changeStatus(apptId, to, note) {
    var d = G('db');
    if (!canEdit()) { alert('예약 편집 권한이 없습니다.'); return false; }
    if (S.busy) return false;
    S.busy = true;
    try {
      await d.runTransaction(async function (tx) {
        var ref = d.collection('appointments').doc(apptId);
        var snap = await tx.get(ref);
        if (!snap.exists) throw bbErr('NOTFOUND', '예약을 찾을 수 없습니다.');
        var cur = snap.data() || {};
        if (cur.status === to) throw bbErr('SAME', '이미 ' + stLabel(to) + ' 상태입니다.');
        var ctx = nowCtx();
        var toB = Lib.isBlockingAppt(Object.assign({}, cur, { status: to }), S.config);   // 네이버 접수로 되돌리면 잠금 유지
        var locks, lockId = '';
        if (toB) {
          if (!cur.start || !cur.track || !cur.date) throw bbErr('NOSLOT', '시간이 정해지지 않은 예약입니다 — [예약 잡기]로 시간을 먼저 고르세요.');
          locks = await readLocks(tx, cur.track, cur.date, cur.start);
          var pick = pickLock(locks, apptId);
          if (!pick) throw bbErr('FULL');
          lockId = pick.lock.id;
          if (pick.isNew) tx.set(pick.lock.ref, lockDoc(apptId, cur.track, cur.date, cur.start, ctx.now));
        } else {
          locks = await readMyLocks(tx, cur);
          locks.forEach(function (l) { if (l.exists && l.data.appointmentId === apptId) tx.delete(l.ref); });
        }
        var patch = {
          status: to,
          history: (cur.history || []).concat([Lib.historyEntry({ from: cur.status, to: to, note: note || '' }, ctx)]),
          lockId: lockId,
          updatedAt: ctx.now, updatedBy: byObj(ctx)
        };
        if ((to === 'cancelled' || to === 'noshow') && note) patch.cancelReason = note;
        tx.update(ref, patch);
        if (cur.track && cur.date && cur.start) enqueueSync(tx, cur.track, cur.date, 'status:' + to, apptId, ctx);
      });
      toast('✅ 상태 변경');
      return true;
    } catch (e) {
      console.warn('[booking-board] 상태 변경 실패:', e && (e.bbCode || e.code || e.message));
      alert(e && e.bbCode === 'FULL' ? FULL_MSG : '상태 변경 실패: ' + errText(e));
      return false;
    } finally { S.busy = false; }
  }

  /** 예약대기(requested) → 빈 슬롯 잡기 */
  async function assignSlot(apptId, date, track, start) {
    var d = G('db');
    if (!canEdit()) { alert('예약 편집 권한이 없습니다.'); return false; }
    try {
      await d.runTransaction(async function (tx) {
        var ref = d.collection('appointments').doc(apptId);
        var snap = await tx.get(ref);
        if (!snap.exists) throw bbErr('NOTFOUND', '예약을 찾을 수 없습니다.');
        var cur = snap.data() || {};
        if (Lib.isBlockingStatus(cur.status, S.config)) throw bbErr('ALREADY', '이미 시간이 잡힌 예약입니다.');
        // 네이버 접수 점유(requested·channel naver)는 이미 잠금이 있을 수 있다 → 다른 칸으로 잡으면 옛 잠금을 지운다
        var oldLocks = Lib.isBlockingAppt(cur, S.config) ? await readMyLocks(tx, cur) : [];
        var locks = await readLocks(tx, track, date, start);
        var pick = pickLock(locks, apptId);
        if (!pick) throw bbErr('FULL');
        var ctx = nowCtx();
        var to = cur.depositRequired ? 'deposit_waiting' : 'confirmed';
        oldLocks.forEach(function (l) { if (l.exists && l.data.appointmentId === apptId && l.id !== pick.lock.id) tx.delete(l.ref); });
        if (pick.isNew) tx.set(pick.lock.ref, lockDoc(apptId, track, date, start, ctx.now));
        tx.update(ref, {
          date: date, start: start, end: Lib.timeRangeOf(start, S.config.slotMin), track: track,
          status: to, lockId: pick.lock.id,
          history: (cur.history || []).concat([Lib.historyEntry({ from: cur.status, to: to, note: '예약 잡기: ' + slotText(date, start) + ' ' + trackName(track) }, ctx)]),
          updatedAt: ctx.now, updatedBy: byObj(ctx)
        });
        enqueueSync(tx, track, date, 'assign', apptId, ctx);
      });
      toast('✅ 예약 잡기 완료');
      return true;
    } catch (e) {
      console.warn('[booking-board] 예약 잡기 실패:', e && (e.bbCode || e.code || e.message));
      alert(e && e.bbCode === 'FULL' ? FULL_MSG : '예약 잡기 실패: ' + errText(e));
      return false;
    }
  }

  /** 시간 변경(트랙 그대로) — 옛 잠금 삭제 + 새 잠금 확보 */
  async function moveAppt(apptId, date, start) {
    var d = G('db');
    if (!canEdit()) { alert('예약 편집 권한이 없습니다.'); return false; }
    try {
      await d.runTransaction(async function (tx) {
        var ref = d.collection('appointments').doc(apptId);
        var snap = await tx.get(ref);
        if (!snap.exists) throw bbErr('NOTFOUND', '예약을 찾을 수 없습니다.');
        var cur = snap.data() || {};
        if (!Lib.isBlockingAppt(cur, S.config)) throw bbErr('NOTBLOCK', stLabel(cur.status) + ' 상태는 시간을 바꿀 수 없습니다.');
        if (cur.date === date && cur.start === start) throw bbErr('SAME', '같은 시간입니다.');
        var oldLocks = await readMyLocks(tx, cur);
        var newLocks = await readLocks(tx, cur.track, date, start);
        var pick = pickLock(newLocks, apptId);
        if (!pick) throw bbErr('FULL');
        var ctx = nowCtx();
        oldLocks.forEach(function (l) { if (l.exists && l.data.appointmentId === apptId && l.id !== pick.lock.id) tx.delete(l.ref); });
        if (pick.isNew) tx.set(pick.lock.ref, lockDoc(apptId, cur.track, date, start, ctx.now));
        tx.update(ref, {
          date: date, start: start, end: Lib.timeRangeOf(start, S.config.slotMin), lockId: pick.lock.id,
          history: (cur.history || []).concat([Lib.historyEntry({ from: cur.status, to: cur.status,
            note: '시간 변경: ' + slotText(cur.date, cur.start) + ' → ' + slotText(date, start) }, ctx)]),
          updatedAt: ctx.now, updatedBy: byObj(ctx)
        });
        enqueueSync(tx, cur.track, cur.date, 'move', apptId, ctx);
        if (date !== cur.date) enqueueSync(tx, cur.track, date, 'move', apptId, ctx);
      });
      toast('✅ 시간 변경');
      return true;
    } catch (e) {
      console.warn('[booking-board] 시간 변경 실패:', e && (e.bbCode || e.code || e.message));
      alert(e && e.bbCode === 'FULL' ? FULL_MSG : '시간 변경 실패: ' + errText(e));
      return false;
    }
  }

  async function saveNote(apptId) {
    var d = G('db');
    if (!canEdit()) return;
    var ta = $('bbNote');
    var note = ta ? ta.value : (S.noteDraft[apptId] || '');
    var u = me();
    try {
      await d.collection('appointments').doc(apptId).update({ note: note, updatedAt: new Date().toISOString(), updatedBy: { name: u.name, email: u.email } });
      delete S.noteDraft[apptId];
      toast('✅ 메모 저장');
    } catch (e) {
      console.warn('[booking-board] 메모 저장 실패:', e && (e.code || e.message));
      alert('메모 저장 실패: ' + errText(e));
    }
  }

  /* ── 📞 재예약 콜백 요청 · 통화 결과 로그 (2026-12-22) ─────────────
     예약 문서의 추가 필드 callback·callbackLogs 만 쓴다(status·history 는 그대로). 규칙 = appointments update(isBookingEditor) 그대로. */
  function cbShell(id, edit) {
    var CB = G('BookingCallbackLib');
    if (!CB) return '';
    return '<div class="bb-sec bb-cbbox" id="bbCbBox" data-id="' + esc(id) + '">'
      + '<div class="bb-row" style="margin:6px 0"><b style="font-size:.85rem">📞 재예약 콜백</b><span id="bbCbHead"></span></div>'
      + '<div class="bb-lbl">통화 안내 문구</div>'
      + '<div class="bb-cbscript" id="bbCbScript">' + esc(CB.CALL_SCRIPT) + '</div>'
      + '<div class="bb-row" style="justify-content:flex-end"><button type="button" class="bb-btn" data-act="cbCopy">📋 안내 문구 복사</button></div>'
      + (edit
        ? '<label class="bb-lbl" for="bbCbMemo">통화 메모(선택 · ' + CB.MEMO_MAX + '자)</label>'
          + '<textarea id="bbCbMemo" class="bb-in" rows="2" maxlength="' + CB.MEMO_MAX + '" style="width:100%" placeholder="예: 12/29 10:30 변경 희망 · 원래 12/24 15:00 유경훈"></textarea>'
          + '<label class="bb-lbl" for="bbCbNext">다음 연락(선택)</label>'
          + '<input type="datetime-local" id="bbCbNext" class="bb-in" style="width:100%">'
          + '<div class="bb-muted" style="margin-top:4px">' + esc(CB.SENSITIVE_NOTE) + '</div>'
          + '<div class="bb-acts" id="bbCbActs"></div>'
        : '<div class="bb-muted" style="margin-top:4px">보기 전용 — 기록은 예약판 편집 권한이 있는 계정만 남길 수 있어요.</div>')
      + '<div id="bbCbLogs" style="margin-top:var(--sp-1,8px)"></div>'
      + '</div>';
  }
  function renderCallback(a) {
    var CB = G('BookingCallbackLib');
    if (!CB || !a) return;
    var cb = a.callback && CB.isStatus(a.callback.status) ? a.callback : null;
    var head = $('bbCbHead');
    if (head) head.innerHTML = cb
      ? cbBadge(a) + ' <span class="bb-muted">요청 ' + esc(fmtAt(cb.requestedAt)) + ' ' + esc(cb.requestedByName || '') + (cb.nextAt ? ' · 다음 연락 ' + esc(String(cb.nextAt).replace('T', ' ')) : '') + '</span>'
      : '<span class="bb-muted">요청 전</span>';
    var acts = $('bbCbActs');
    if (acts && canEdit()) {
      var from = cb ? cb.status : '';
      if (!cb || from === 'closed') {
        acts.innerHTML = '<button type="button" class="bb-btn warn" data-act="cbRequest" data-id="' + esc(a.id) + '"' + (S.cbBusy ? ' disabled' : '') + '>📞 재예약 콜백 요청</button>';
      } else {
        var opts = CB.nextOptions(from);
        var sel = S.cbSel[a.id] && opts.indexOf(S.cbSel[a.id]) >= 0 ? S.cbSel[a.id] : (opts.indexOf('changed') >= 0 && from === 'pending' ? 'changed' : from);
        S.cbSel[a.id] = sel;
        acts.innerHTML = '<select class="bb-in" id="bbCbSel" data-cbsel="' + esc(a.id) + '" aria-label="통화 결과" style="flex:1 1 100%">'
          + opts.map(function (s) { return '<option value="' + s + '"' + (s === sel ? ' selected' : '') + '>' + esc(CB.label(s)) + '</option>'; }).join('')
          + '</select>'
          + '<button type="button" class="bb-btn pri" data-act="cbSave" data-id="' + esc(a.id) + '"' + (S.cbBusy ? ' disabled' : '') + '>' + (S.cbBusy ? '저장 중...' : '통화 결과 저장') + '</button>';
      }
    } else if (acts) acts.innerHTML = '';
    var logsBox = $('bbCbLogs');
    if (logsBox) {
      var logs = CB.logsNewestFirst(a);
      logsBox.innerHTML = '<b style="font-size:.78rem">통화 로그 ' + logs.length + '건</b>' + (logs.length ? logs.map(function (l) {
        return '<div class="bb-cblog">' + esc(fmtAt(l.at)) + ' ' + esc(l.byName || l.by || '') + ' · <b>' + esc(CB.label(l.status)) + '</b>'
          + (l.nextAt ? ' · 다음 ' + esc(String(l.nextAt).replace('T', ' ')) : '')
          + (l.memo ? '<br>' + esc(l.memo) : '') + '</div>';
      }).join('') : '<div class="bb-muted">아직 기록이 없습니다.</div>');
    }
  }
  /** 콜백 상태 기록 — 트랜잭션으로 다시 읽고 append(동시 기록이 서로 덮지 않게) */
  async function saveCallback(apptId, status, memo, nextAt) {
    var CB = G('BookingCallbackLib'), d = G('db');
    if (!CB) return false;
    if (!canEdit()) { alert('예약 편집 권한이 없습니다.'); return false; }
    if (!d) { alert('Firestore 연결 없음'); return false; }
    var u = me();
    try {
      await d.runTransaction(async function (tx) {
        var ref = d.collection('appointments').doc(apptId);
        var snap = await tx.get(ref);
        if (!snap.exists) throw bbErr('NOT_FOUND', '예약을 찾을 수 없습니다.');
        var plan = CB.planCallback(snap.data() || {}, { status: status, memo: memo, nextAt: nextAt }, { now: new Date().toISOString(), email: u.email, name: u.name });
        if (!plan.ok) throw bbErr(plan.code, plan.message);
        tx.update(ref, plan.patch);
      });
      toast('📞 ' + CB.label(status) + ' 기록');
      return true;
    } catch (e) {
      console.warn('[booking-board] 콜백 기록 실패:', e && (e.bbCode || e.code || e.message));
      alert('콜백 기록 실패: ' + errText(e));
      return false;
    }
  }
  async function cbSubmit(apptId, status) {
    if (S.cbBusy) return;
    var memoEl = $('bbCbMemo'), nextEl = $('bbCbNext');
    S.cbBusy = true; renderCallback(apptById(apptId));
    var ok = await saveCallback(apptId, status, memoEl ? memoEl.value : '', nextEl ? nextEl.value : '');
    S.cbBusy = false;
    if (ok) { if (memoEl) memoEl.value = ''; if (nextEl) nextEl.value = ''; delete S.cbSel[apptId]; }
    if (S.selectedId === apptId) renderCallback(apptById(apptId));
  }
  async function cbCopy() {
    var CB = G('BookingCallbackLib');
    if (!CB) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(CB.CALL_SCRIPT); toast('📋 안내 문구 복사됨'); return; }
    } catch (_) {}
    alert(CB.CALL_SCRIPT);
  }

  /** 다음 예약 — chartNo 단일 where(합성 색인 불필요) → 클라이언트 필터 */
  async function loadNext(a) {
    if (!a || !a.chartNo || S.nextCache[a.id] !== undefined) return;
    S.nextCache[a.id] = null;
    try {
      var snap = await G('db').collection('appointments').where('chartNo', '==', a.chartNo).get();
      var today = kstToday();
      var list = snap.docs.map(function (doc) { return Object.assign({ id: doc.id }, doc.data()); })
        .filter(function (x) { return x.id !== a.id && x.date >= today && (x.status === 'confirmed' || x.status === 'deposit_waiting'); })
        .sort(function (x, y) { return (x.date + (x.start || '')).localeCompare(y.date + (y.start || '')); });
      S.nextCache[a.id] = list[0] || false;
    } catch (e) {
      console.warn('[booking-board] 다음 예약 조회 실패:', e && (e.code || e.message));
      S.nextCache[a.id] = false;
    }
    if (S.selectedId === a.id) renderDrawerBody();
  }

  /** 상담 차트 탭으로 옮긴 뒤(라우터가 인자 없이 open 을 한 번 부름) 이 예약 정보로 다시 연다 — 3/3 에서 상담 차트가 인자를 받는다 */
  async function openConsultChart(a) {
    var cc = G('ConsultChartTab');
    if (!cc || typeof cc.open !== 'function') { alert('상담 차트 화면을 찾을 수 없습니다.'); return; }
    var routed;
    try { if (typeof window.showTop === 'function') routed = await window.showTop('consultChart'); } catch (_) {}
    if (routed === false) return;   // 12/22 일반 직원 개인계정 — 상담 차트 차단(라우터가 메인으로 보냄)
    cc.open({ chartNo: a.chartNo || '', name: a.name || '', appointmentId: a.id });
  }

  // ── 오버레이 렌더 ───────────────────────────────────────
  function openAppt(id) {
    if (!id) return;
    S.formOpen = false;
    S.selectedId = id;
    var o = $('bbOverlay'); if (o) o.innerHTML = '';
    render();
    loadNext(apptById(id));
  }
  function closeOverlay() {
    S.formOpen = false; S.selectedId = null;
    var o = $('bbOverlay'); if (o) o.innerHTML = '';
    render();
  }
  function renderOverlay() {
    var o = $('bbOverlay');
    if (!o) return;
    if (S.formOpen) {
      if (!$('bbForm')) o.innerHTML = formShell();
      renderFormSlots(); renderFormFoot();
      return;
    }
    if (S.selectedId) {
      if (!$('bbDrawer') || $('bbDrawer').getAttribute('data-id') !== S.selectedId) o.innerHTML = drawerShell(S.selectedId);
      renderDrawerBody();
      return;
    }
    o.innerHTML = '';
  }

  // 드로어
  function drawerShell(id) {
    var a = apptById(id) || {};
    var edit = canEdit();
    var noteVal = S.noteDraft[id] != null ? S.noteDraft[id] : (a.note || '');
    return '<div class="bb-back" data-act="close"></div>'
      + '<aside class="bb-panel bb-drawer" id="bbDrawer" data-id="' + esc(id) + '" role="dialog" aria-label="예약 상세">'
      +   '<div class="bb-ph"><b>예약 상세</b><span style="flex:1"></span><button type="button" class="bb-btn" data-act="close" aria-label="닫기">✕</button></div>'
      +   '<div id="bbDrBody"></div>'
      +   '<div class="bb-sec"><label class="bb-lbl" for="bbNote">메모</label>'
      +     '<textarea id="bbNote" class="bb-in" rows="3" style="width:100%" data-note="' + esc(id) + '"' + (edit ? '' : ' readonly') + '>' + esc(noteVal) + '</textarea>'
      +     (edit ? '<div class="bb-row" style="justify-content:flex-end;margin-top:6px"><button type="button" class="bb-btn" data-act="saveNote" data-id="' + esc(id) + '">메모 저장</button></div>' : '')
      +   '</div>'
      +   cbShell(id, edit)
      +   '<div class="bb-sec" id="bbDrHist"></div>'
      + '</aside>';
  }
  function renderDrawerBody() {
    var box = $('bbDrBody'), hist = $('bbDrHist');
    if (!box) return;
    var a = apptById(S.selectedId);
    if (!a) {
      box.innerHTML = '<div class="bb-muted" style="padding:.6rem 0">이 날짜 목록에 없는 예약입니다(날짜가 바뀌었거나 삭제됨).</div>';
      if (hist) hist.innerHTML = '';
      return;
    }
    var edit = canEdit();
    var dep = a.deposit || {};
    var phone = a.phoneMasked || (a.phone ? Lib.maskPhone(a.phone) : '');
    if (S.showPhone[a.id] && edit && a.phone) phone = a.phone;
    var sr = a.sourceRef || {};
    var next = S.nextCache[a.id];
    var acts = Lib.statusActions(a.status);
    var rev = Lib.revertTarget(a.history);
    var blocking = Lib.isBlockingAppt(a, S.config);
    var kv = function (k, v) { return '<div class="bb-kv"><span>' + esc(k) + '</span><div>' + v + '</div></div>'; };
    var html = ''
      + '<div class="bb-row" style="margin:.3rem 0 .5rem"><span style="font-size:1.05rem;font-weight:700">' + esc(a.name || '(이름 없음)') + '</span>'
      +   '<span class="bb-stc bb-st-' + esc(a.status) + '">' + esc(stLabel(a.status)) + '</span>'
      +   (dep.matched === true ? '<span title="입금 확인">💰 입금 확인</span>' : '') + (a.conflict ? '<span>⚠ 충돌</span>' : '') + '</div>'
      + kv('연락처', esc(phone || '—') + (edit && a.phone ? ' <button type="button" class="bb-btn" data-act="togglePhone" data-id="' + esc(a.id) + '">' + (S.showPhone[a.id] ? '가리기' : '전체 보기') + '</button>' : ''))
      + kv('일시', esc(Lib.fmtDateKo(a.date)) + ' ' + esc(a.start ? a.start + (a.end ? '~' + a.end : '') : '시간 미정'))
      + kv('트랙', esc(trackName(a.track) || '—'))
      + kv('시술', esc(a.treatment || '—'))
      + kv('차트번호', esc(a.chartNo || '—'))
      + kv('예약금', a.depositRequired
        ? esc(fmtWon(a.depositAmount)) + (dep.matched === true ? ' · 💰 매칭됨' + (dep.matchedAt ? ' (' + esc(fmtAt(dep.matchedAt && dep.matchedAt.toDate ? dep.matchedAt.toDate() : dep.matchedAt)) + ')' : '') : ' · 입금 전')
        : '대상 아님')
      + kv('채널', esc(chLabel(a.channel)) + (sr.inquiryId ? ' · 문의 ' + esc(sr.inquiryId) : '') + (sr.crmThreadId ? ' · CRM ' + esc(sr.crmThreadId) : '') + (sr.naverReservationId ? ' · 네이버 ' + esc(sr.naverReservationId) : ''))
      + (a.visitId ? kv('상담 차트', '🔗 연결됨') : '')
      + (next ? '<div class="bb-muted" style="margin:.3rem 0">다음 예약: ' + esc(mmdd(next.date)) + ' ' + esc(next.start || '') + ' ' + esc(trackName(next.track)) + '(' + esc(stLabel(next.status)) + ')</div>' : '');
    if (edit) {
      html += '<div class="bb-acts">'
        + acts.map(function (x) {
          var cls = x.to === 'cancelled' || x.to === 'noshow' ? 'bad' : (x.to === 'confirmed' || x.to === 'arrived' || x.to === 'done' ? 'ok' : 'warn');
          return '<button type="button" class="bb-btn ' + cls + '" data-act="status" data-id="' + esc(a.id) + '" data-to="' + esc(x.to) + '">' + esc(x.label) + '</button>';
        }).join('')
        + (rev && rev !== a.status ? '<button type="button" class="bb-btn" data-act="revert" data-id="' + esc(a.id) + '" data-to="' + esc(rev) + '">↩ 되돌리기(' + esc(stLabel(rev)) + ')</button>' : '')
        + (a.status === 'requested' ? '<button type="button" class="bb-btn ok" data-act="assign" data-id="' + esc(a.id) + '">예약 잡기</button>' : '')
        + (blocking ? '<button type="button" class="bb-btn" data-act="move" data-id="' + esc(a.id) + '">🕘 시간 변경</button>' : '')
        + '</div>';
    }
    // 12/22 일반 직원 개인계정은 상담 차트 버튼을 숨긴다 (staff.html _consultAllowed — 없으면 예전처럼 보임)
    var ccOk = typeof window._consultAllowed !== 'function' || window._consultAllowed() !== false;
    if (ccOk) html += '<div class="bb-acts"><button type="button" class="bb-btn pri" data-act="consult" data-id="' + esc(a.id) + '">🩺 상담 차트 열기</button></div>';
    box.innerHTML = html;
    renderCallback(a);
    var ta = $('bbNote');
    if (ta && document.activeElement !== ta && S.noteDraft[a.id] == null) ta.value = a.note || '';
    if (hist) {
      var h = (a.history || []).slice().reverse();
      hist.innerHTML = '<b style="font-size:.8rem">이력</b>' + (h.length ? h.map(function (e) {
        return '<div class="bb-hist">' + esc(fmtAt(e.at)) + ' ' + esc(e.by || '') + ': ' + esc(e.from ? stLabel(e.from) : '새 예약') + ' → ' + esc(stLabel(e.to)) + (e.note ? ' (' + esc(e.note) + ')' : '') + '</div>';
      }).join('') : '<div class="bb-muted">이력 없음</div>');
    }
  }

  // 폼 (new · assign · move)
  function openForm(opt) {
    if (!canEdit()) return;
    opt = opt || {};
    var f = blankForm();
    Object.keys(opt).forEach(function (k) { if (opt[k] !== undefined && opt[k] !== null) f[k] = opt[k]; });
    if (!trackById(f.track)) f.track = Lib.tracksSorted(S.config)[0].id;
    if (f.mode === 'new' && Lib.isLegacyTrack && Lib.isLegacyTrack(f.track, S.config)) f.track = 'skin';   // 예전 care 칸에서 열어도 새 예약은 피부관리로
    f.depositAmount = S.config.deposit.amount;
    S.form = f;
    S.formOpen = true;
    S.selectedId = null;
    var o = $('bbOverlay'); if (o) o.innerHTML = '';
    render();
  }
  function formTitle() {
    var f = S.form;
    if (f.mode === 'assign') return '예약 잡기';
    if (f.mode === 'move') return '시간 변경';
    return '+ 새 예약';
  }
  function formShell() {
    var f = S.form;
    var trackOpts = Lib.tracksSorted(S.config).filter(function (t) { return !t.legacy || t.id === f.track; }).map(function (t) {
      return '<option value="' + esc(t.id) + '"' + (t.id === f.track ? ' selected' : '') + '>' + esc(t.name) + '</option>';
    }).join('');
    var chOpts = FORM_CHANNELS.map(function (c) { return '<option value="' + c + '"' + (c === f.channel ? ' selected' : '') + '>' + esc(chLabel(c)) + '</option>'; }).join('');
    var who = '';
    if (f.mode !== 'new') { var a = apptById(f.apptId) || {}; who = '<div class="bb-muted" style="margin-bottom:6px">' + esc(a.name || '') + (a.treatment ? ' · ' + esc(a.treatment) : '') + '</div>'; }
    var html = '<div class="bb-back" data-act="close"></div>'
      + '<aside class="bb-panel bb-form" id="bbForm" role="dialog" aria-label="' + esc(formTitle()) + '">'
      +   '<div class="bb-ph"><b>' + esc(formTitle()) + '</b><span style="flex:1"></span><button type="button" class="bb-btn" data-act="close" aria-label="닫기">✕</button></div>'
      +   who
      +   '<div class="bb-g2">'
      +     '<div><label class="bb-lbl" for="bbFDate">날짜</label><input type="date" id="bbFDate" class="bb-in" data-f="date" value="' + esc(f.date) + '"></div>'
      +     '<div><label class="bb-lbl" for="bbFTrack">트랙</label><select id="bbFTrack" class="bb-in" data-f="track"' + (f.mode === 'move' ? ' disabled' : '') + '>' + trackOpts + '</select></div>'
      +   '</div>'
      +   (f.mode === 'new' ? '<label class="bb-check"><input type="checkbox" data-f="undecided"' + (f.undecided ? ' checked' : '') + '> 시간 미정 — 예약대기로 저장</label>' : '')
      +   '<div id="bbFormSlots" class="bb-slots"></div>';
    if (f.mode === 'new') {
      html += ''
        + '<div class="bb-g2">'
        +   '<div><label class="bb-lbl" for="bbFName">이름</label><input id="bbFName" class="bb-in" data-f="name" autocomplete="off" value="' + esc(f.name) + '"></div>'
        +   '<div><label class="bb-lbl" for="bbFPhone">연락처</label><input id="bbFPhone" class="bb-in" data-f="phone" inputmode="numeric" autocomplete="off" placeholder="숫자만" value="' + esc(f.phone) + '"></div>'
        +   '<div><label class="bb-lbl" for="bbFChart">차트번호(선택)</label><input id="bbFChart" class="bb-in" data-f="chartNo" inputmode="numeric" autocomplete="off" value="' + esc(f.chartNo) + '"></div>'
        +   '<div><label class="bb-lbl" for="bbFCh">채널</label><select id="bbFCh" class="bb-in" data-f="channel">' + chOpts + '</select></div>'
        + '</div>'
        + '<label class="bb-lbl" for="bbFTreat">시술</label><input id="bbFTreat" class="bb-in" data-f="treatment" autocomplete="off" style="width:100%" value="' + esc(f.treatment) + '">'
        + '<div class="bb-row" style="margin:8px 0"><label class="bb-check" style="margin:0"><input type="checkbox" id="bbFDep" data-f="depositRequired"' + (f.depositRequired ? ' checked' : '') + '> 예약금 대상</label>'
        +   '<input id="bbFDepAmt" class="bb-in" data-f="depositAmount" inputmode="numeric" style="width:8em" value="' + esc(f.depositAmount) + '"' + (f.depositRequired ? '' : ' disabled') + '><span class="bb-muted">원</span>'
        +   '<span class="bb-muted" id="bbFDepHint"></span></div>'
        + '<label class="bb-lbl" for="bbFNote">메모</label><textarea id="bbFNote" class="bb-in" data-f="note" rows="2" style="width:100%">' + esc(f.note) + '</textarea>'
        + '<div class="bb-muted" style="margin-top:4px">주민번호는 적지 않아요.</div>';
    }
    html += '<div class="bb-acts" id="bbFormFoot"></div></aside>';
    return html;
  }

  /** 폼 날짜가 오늘 구독 날짜와 다르면 그날 예약을 한 번 읽어 빈 시간 계산에 쓴다(최종 판정은 트랜잭션) */
  function formDayAppts(date) {
    if (date === S.date) return S.appts;
    if (S.formAppts[date]) return S.formAppts[date];
    S.formAppts[date] = [];
    var d = G('db');
    if (d) d.collection('appointments').where('date', '==', date).get().then(function (snap) {
      S.formAppts[date] = snap.docs.map(function (doc) { return Object.assign({ id: doc.id }, doc.data()); });
      if (S.formOpen && S.form.date === date) renderFormSlots();
    }).catch(function (e) { console.warn('[booking-board] 폼 날짜 예약 읽기 실패:', e && (e.code || e.message)); });
    return S.formAppts[date];
  }
  function renderFormSlots() {
    var box = $('bbFormSlots');
    if (!box) return;
    var f = S.form;
    if (f.mode === 'new' && f.undecided) { box.innerHTML = '<div class="bb-muted">시간 없이 예약대기로 저장합니다(슬롯 미점유).</div>'; return; }
    var sc = schedFor(f.date);
    var day = Lib.slotsForDay({ date: f.date, trackId: f.track, config: S.config, sched: sc.sched, rawSched: sc.rawSched, staff: staffFor(f.date), forBooking: true, appointments: formDayAppts(f.date), now: new Date() });
    if (!day.open) { box.innerHTML = '<div class="bb-banner" style="margin:0">' + esc(closedText(day)) + '</div>'; f.start = ''; return; }
    var free = day.slots.filter(function (s) { return !s.full && !s.past; });
    if (f.start && !free.some(function (s) { return s.start === f.start; })) f.start = '';
    box.innerHTML = '<div class="bb-lbl">빈 시간</div>' + (free.length ? '<div class="bb-row" style="gap:6px">' + free.map(function (s) {
      return '<button type="button" class="bb-slot' + (f.start === s.start ? ' on' : '') + '" data-act="pickSlot" data-v="' + s.start + '">' + esc(s.start) + '</button>';
    }).join('') + '</div>' : '<div class="bb-muted">빈 시간이 없습니다.</div>');
  }
  function renderFormFoot() {
    var box = $('bbFormFoot');
    if (!box) return;
    var f = S.form;
    var label = f.mode === 'assign' ? '이 시간으로 잡기' : (f.mode === 'move' ? '시간 변경' : (f.undecided ? '예약대기로 저장' : '예약 저장'));
    box.innerHTML = '<button type="button" class="bb-btn" data-act="close">취소</button>'
      + '<button type="button" class="bb-btn pri" data-act="formSave"' + (f.saving ? ' disabled' : '') + '>' + (f.saving ? '저장 중...' : esc(label)) + '</button>';
    var hint = $('bbFDepHint');
    if (hint) hint.textContent = Lib.requiresDeposit(f.treatment, S.config) ? '예약금 대상 시술(' + fmtWon(S.config.deposit.amount) + ')' : '';
  }
  async function formSave() {
    var f = S.form;
    if (f.saving) return;
    if (f.mode === 'new') return createAppt();
    if (!f.start) { alert('빈 시간을 고르세요.'); return; }
    f.saving = true; renderFormFoot();
    var ok = f.mode === 'assign' ? await assignSlot(f.apptId, f.date, f.track, f.start) : await moveAppt(f.apptId, f.date, f.start);
    f.saving = false;
    if (ok) {
      var id = f.apptId, goDate = f.date;
      S.formOpen = false;
      var o = $('bbOverlay'); if (o) o.innerHTML = '';
      if (goDate !== S.date) setDate(goDate);
      openAppt(id);
    } else {
      delete S.formAppts[f.date];
      renderFormSlots(); renderFormFoot();
    }
  }

  onClick2 = async function (act, el) {
    var id = el.getAttribute('data-id');
    switch (act) {
      case 'close': closeOverlay(); break;
      case 'togglePhone': if (canEdit()) { S.showPhone[id] = !S.showPhone[id]; renderDrawerBody(); } break;
      case 'saveNote': saveNote(id); break;
      case 'cbRequest': cbSubmit(id, 'pending'); break;
      case 'cbSave': cbSubmit(id, S.cbSel[id] || ''); break;
      case 'cbCopy': cbCopy(); break;
      case 'consult': { var a = apptById(id); if (a) openConsultChart(a); break; }
      case 'status': {
        var to = el.getAttribute('data-to'), note = '';
        var cur = apptById(id);
        if (to === 'cancelled') {
          var r = await askText('취소 사유(선택)', '');
          if (r === null) return;
          note = String(r || '').trim();
        } else if (to === 'noshow') {
          if (!(await ask('노쇼로 표시할까요? 잡힌 시간이 풀립니다.'))) return;
        } else if (to === 'confirmed' && cur && cur.depositRequired && !(cur.deposit && cur.deposit.matched === true)) {
          if (!(await ask('예약금 입금이 아직 확인되지 않았습니다. 그래도 확정할까요?'))) return;
        }
        await changeStatus(id, to, note);
        break;
      }
      case 'revert': {
        var tgt = el.getAttribute('data-to');
        if (!(await ask(stLabel(tgt) + ' 상태로 되돌릴까요?'))) return;
        await changeStatus(id, tgt, '되돌리기');
        break;
      }
      case 'assign': {
        var ap = apptById(id) || {};
        openForm({ mode: 'assign', apptId: id, date: ap.date || S.date, track: ap.track || 'yoo', start: '' });
        break;
      }
      case 'move': {
        var am = apptById(id) || {};
        openForm({ mode: 'move', apptId: id, date: am.date || S.date, track: am.track || 'yoo', start: '' });
        break;
      }
      case 'pickSlot': S.form.start = el.getAttribute('data-v') || ''; renderFormSlots(); break;
      case 'formSave': formSave(); break;
    }
  };
  function readField(el) {
    var k = el.getAttribute('data-f');
    if (!k) return null;
    var f = S.form;
    if (el.type === 'checkbox') f[k] = !!el.checked;
    else f[k] = el.value;
    return k;
  }
  onInput2 = function (ev) {
    var el = ev.target;
    if (el.hasAttribute && el.hasAttribute('data-note')) { S.noteDraft[el.getAttribute('data-note')] = el.value; return; }
    if (!S.formOpen || !el.getAttribute || !el.getAttribute('data-f')) return;
    var k = readField(el);
    if (k === 'phone') { var n = Lib.normalizePhone(el.value); if (n !== el.value) el.value = n; S.form.phone = n; }
    if (k === 'treatment' && !S.form.depositManual) {
      S.form.depositRequired = Lib.requiresDeposit(S.form.treatment, S.config);
      var cb = $('bbFDep'), amt = $('bbFDepAmt');
      if (cb) cb.checked = S.form.depositRequired;
      if (amt) amt.disabled = !S.form.depositRequired;
      renderFormFoot();
    }
  };
  onChange2 = function (ev) {
    var el = ev.target;
    if (el && el.getAttribute && el.getAttribute('data-cbsel')) { S.cbSel[el.getAttribute('data-cbsel')] = el.value; return; }
    if (!S.formOpen || !el.getAttribute || !el.getAttribute('data-f')) return;
    var k = readField(el);
    if (k === 'depositRequired') {
      S.form.depositManual = true;
      var amt = $('bbFDepAmt'); if (amt) amt.disabled = !S.form.depositRequired;
    }
    if (k === 'date' || k === 'track' || k === 'undecided') { S.form.start = ''; renderFormSlots(); }
    renderFormFoot();
  };

  // ── 이벤트 ───────────────────────────────────────────────
  var onClick2, onInput2, onChange2;   // ② 블록(위)에서 대입 — 여기서 null 로 덮지 않는다
  function onClick(ev) {
    var el = ev.target.closest('[data-act]');
    if (!el || !$('bbRoot').contains(el)) return;
    var act = el.getAttribute('data-act');
    var v = el.getAttribute('data-v');
    switch (act) {
      case 'prevDay': setDate(Lib.addDays(S.date, -1)); break;
      case 'nextDay': setDate(Lib.addDays(S.date, 1)); break;
      case 'today': setDate(kstToday()); break;
      case 'setDate': setDate(v); break;
      case 'filter': S.trackFilter = v || 'all'; render(); break;
      case 'newAppt': if (canEdit()) openForm({ mode: 'new', date: S.date, track: S.trackFilter !== 'all' ? S.trackFilter : 'yoo' }); break;
      case 'plus': if (canEdit()) openForm({ mode: 'new', date: S.date, track: el.getAttribute('data-track'), start: el.getAttribute('data-start') }); break;
      case 'openAppt': openAppt(el.getAttribute('data-id')); break;
      default: if (typeof onClick2 === 'function') onClick2(act, el, ev);
    }
  }
  function onInput(ev) { if (typeof onInput2 === 'function') onInput2(ev); }
  function onChange(ev) {
    var el = ev.target;
    if (el && el.getAttribute && el.getAttribute('data-act') === 'pickDate') { setDate(el.value); return; }
    if (typeof onChange2 === 'function') onChange2(ev);
  }

  // ── 진입 ─────────────────────────────────────────────────
  async function open() {
    if (!Lib) { console.warn('[booking-board] BookingLib 없음 — booking-lib.js 를 먼저 읽어야 합니다'); return; }
    injectStyle();
    if (!mount()) return;
    render();
    await loadConfig();
    loadEmployees();
    startSchedWatch();
    subscribe();
    render();
  }

  window.BookingBoardTab = {
    open: open,
    _state: S,
    _tx: { createAppt: createAppt, changeStatus: changeStatus, assignSlot: assignSlot, moveAppt: moveAppt, saveCallback: saveCallback }   // 테스트용
  };
})();
