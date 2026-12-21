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
      }
    } catch (_) {}
    return null;
  }
  /* eslint-enable no-undef */

  var TRACK_FILTERS = [{ id: 'all', label: '전체' }, { id: 'yoo', label: '유경훈' }, { id: 'kim', label: '김민정' }, { id: 'care', label: '관리·수액' }];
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
    var ts = Lib.tracksSorted(S.config);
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

  // ── 진료일정(clinicSchedule) ──────────────────────────────
  function schedFor(date) {
    var f = G('_clinicSchedOf');
    var sched = null;
    try { sched = f ? f(date) : null; } catch (_) { sched = null; }
    var raw = (G('_clinicSched') || {})[date] || null;
    return { sched: sched, rawSched: raw };
  }
  function dayOf(trackId, date) {
    var sc = schedFor(date || S.date);
    return Lib.slotsForDay({
      date: date || S.date, trackId: trackId, config: S.config,
      sched: sc.sched, rawSched: sc.rawSched,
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
      // 오버레이(드로어·폼) — @@PART2-STYLE@@
      + '@media (max-width:767.98px){'
      +   R + '.bb-desk{display:none}'
      +   R + '.bb-mobile{display:block}'
      +   R + '.bb-legend{display:none}'
      +   R + '.bb-btn{min-height:var(--tap-min,48px);padding:0 var(--sp-2,16px)}'
      +   R + '.bb-chipf{min-height:var(--tap-min,48px);flex:1;padding:0 .4rem}'
      +   R + '.bb-seg{display:flex;gap:var(--tap-gap,8px);width:100%}'
      +   R + '.bb-bar{gap:var(--tap-gap,8px);margin:var(--sp-1,8px) 0}'
      +   R + '.bb-li .bb-btn{flex:1}'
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
    $('bbMain').innerHTML = renderHeader() + renderBanners() + renderDesk() + renderMobile() + renderOrphans() + renderSummary();
    renderOverlay();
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
      var cnt = d === S.date ? S.appts.filter(function (a) { return Lib.isBlockingStatus(a.status, S.config); }).length : 0;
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
    } else if (slot.full && !chips.some(function (a) { return Lib.isBlockingStatus(a.status, S.config); })) {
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
    var why = { holiday: '공휴일', closed: '병원 휴무', trackOff: '이 트랙 휴무', weekly: '정기휴무', invalidDate: '날짜 오류', unknownTrack: '트랙 없음' }[d.offReason] || '휴무';
    return '🔴 ' + why + (d.label ? ' · ' + d.label : '');
  }

  function mobileCardHtml(a) {
    var dep = a.deposit && a.deposit.matched === true;
    return '<button type="button" class="bb-mcard bb-st-' + esc(a.status) + (isOff(a) ? ' off' : '') + '" data-act="openAppt" data-id="' + esc(a.id) + '">'
      + '<span class="bb-row" style="gap:6px"><span class="nm" style="font-weight:700">' + esc(a.name || '(이름 없음)') + '</span>'
      + '<span class="bb-stc">' + esc(stLabel(a.status)) + '</span>'
      + '<span class="bb-ch" title="' + esc(chLabel(a.channel)) + '">' + esc(chBadge(a.channel)) + '</span>'
      + (dep ? '<span>💰</span>' : '') + (a.conflict ? '<span>⚠</span>' : '') + '</span>'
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
        + '<span style="flex:1"></span>'
        + (edit ? '<button type="button" class="bb-btn ok" data-act="assign" data-id="' + esc(a.id) + '">예약 잡기</button>' : '')
        + '</div>';
    }).join('') : '<div class="bb-muted" style="padding:.3rem 0">예약대기가 없습니다.</div>';
    return '<div class="bb-sum">' + parts + '</div>'
      + '<details class="bb-box" open><summary>▼ 예약대기(슬롯 미점유) ' + reqs.length + '건</summary>' + list + '</details>';
  }

  /* @@PART2@@ — 드로어 · 폼 · 트랜잭션 (2단계) */
  function renderOverlay() { var o = $('bbOverlay'); if (o) o.innerHTML = ''; }
  function closeOverlay() { S.formOpen = false; S.selectedId = null; renderOverlay(); render(); }
  function openForm() {}
  function openAppt() {}
  /* @@PART2-END@@ */

  // ── 이벤트 ───────────────────────────────────────────────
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
  var onClick2 = null, onInput2 = null, onChange2 = null;

  // ── 진입 ─────────────────────────────────────────────────
  async function open() {
    if (!Lib) { console.warn('[booking-board] BookingLib 없음 — booking-lib.js 를 먼저 읽어야 합니다'); return; }
    injectStyle();
    if (!mount()) return;
    render();
    await loadConfig();
    startSchedWatch();
    subscribe();
    render();
  }

  window.BookingBoardTab = {
    open: open,
    _state: S
  };
})();
