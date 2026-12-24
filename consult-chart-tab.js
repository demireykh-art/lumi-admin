/* ===========================================================
   consult-chart-tab.js — 통합앱 「🩺 상담 차트」 화면 (2026-12-21 · Phase 1)
   -----------------------------------------------------------
   베가스 차트 화면의 3열 구조를 우리 데이터에 맞게:
     좌: 환자 컨텍스트(⚠️ 주의·알러지 · 오늘 주소증 · 공유 메모 · 🎫 바우처 · 사진 · 경과)
     중: Progress Note 타임라인(이 환자 visits 방문 카드 · 월/초진/재진/검색 필터)
     우: 오늘 상담 입력(방문유형·구분·담당의·상담자 · 주소증 · 노트 · 진단 태그 · feeSchedule 오더 · 금액 · 저장/수납/베가스 복사)

   · 데이터: visits(기존 3-section 그대로 + 추가 필드) · consultClients/{chartNo}(주의·공유 메모)
   · 같은 visits 문서를 예전 📋 상담 차팅 화면도 읽고 쓴다 — 기존 필드 이름·형식은 바꾸지 않는다.
   · 순수 계산은 consult-chart-lib.js(window.ConsultChartLib). 이 파일은 화면·Firestore 만.
   · staff.html 인라인 전역(db·currentUser·_chartCanEdit·_migrateVisit·_reconcilePrepCards·_procCache …)은
     최상위 let/const 라 window 속성이 아니다 → G(name) 으로 이름을 직접 읽는다.
   · 입력칸은 방문을 불러올 때만 다시 만든다(타이핑 중 포커스·커서 유지). 숫자·목록만 부분 갱신.
   =========================================================== */
(function () {
  'use strict';
  if (window.ConsultChartTab) return;

  var Lib = window.ConsultChartLib;
  var RECENT_LIMIT = 60;

  /* eslint-disable no-undef */
  function G(name) {
    try {
      switch (name) {
        case 'db': return typeof db !== 'undefined' ? db : null;
        case 'currentUser': return typeof currentUser !== 'undefined' ? currentUser : null;
        case '_uid': return typeof _uid === 'function' ? _uid : function () { return Math.random().toString(36).slice(2, 8); };
        case '_chartCanEdit': return typeof _chartCanEdit === 'function' ? _chartCanEdit : function () { return true; };
        case '_chartMyRole': return typeof _chartMyRole === 'function' ? _chartMyRole : function () { return ''; };
        case '_migrateVisit': return typeof _migrateVisit === 'function' ? _migrateVisit : function (v) { return v; };
        case '_reconcilePrepCards': return typeof _reconcilePrepCards === 'function' ? _reconcilePrepCards : null;
        case '_chartComputeStatus': return typeof _chartComputeStatus === 'function' ? _chartComputeStatus : null;
        case '_loadPatientVouchers': return typeof _loadPatientVouchers === 'function' ? _loadPatientVouchers : null;
        case '_chartVouchers': return typeof _chartVouchers !== 'undefined' ? _chartVouchers : [];
        case '_voucherRemainingLabel': return typeof _voucherRemainingLabel === 'function' ? _voucherRemainingLabel : function () { return ''; };
        case '_voucherEffectiveStatus': return typeof _voucherEffectiveStatus === 'function' ? _voucherEffectiveStatus : function (v) { return v.status || 'active'; };
        case '_VOUCHER_TYPE': return typeof _VOUCHER_TYPE !== 'undefined' ? _VOUCHER_TYPE : {};
        case '_VOUCHER_STATUS': return typeof _VOUCHER_STATUS !== 'undefined' ? _VOUCHER_STATUS : {};
        case 'ensureFeeData': return typeof ensureFeeData === 'function' ? ensureFeeData : null;
        case '_procCache': return typeof _procCache !== 'undefined' ? _procCache : [];
        case '_procDisplayName': return typeof _procDisplayName === 'function' ? _procDisplayName : null;
        case '_chartToast': return typeof _chartToast === 'function' ? _chartToast : null;
        case '_uiConfirm': return typeof _uiConfirm === 'function' ? _uiConfirm : null;
        case 'chartingOpenEdit': return typeof chartingOpenEdit === 'function' ? chartingOpenEdit : null;
        case 'chartingSetTab': return typeof chartingSetTab === 'function' ? chartingSetTab : null;
        case 'BookingLib': return typeof window !== 'undefined' && window.BookingLib ? window.BookingLib : null;
      }
    } catch (_) {}
    return null;
  }
  /* eslint-enable no-undef */

  var S = {
    mounted: false,
    view: 'search',          // 'search' | 'chart'
    recent: [],
    recentLoaded: false,
    searchQ: '',
    newOpen: false,
    patient: null,           // {chartNo, patientName}
    visits: [],              // 이 환자 방문 (_migrateVisit 적용)
    client: null,            // consultClients 문서
    followups: [],           // 최근 방문 경과
    filter: { month: '', type: 'all', q: '' },
    draft: null,
    currentId: null,         // 우측에 불러온 방문 id (null = 새 방문)
    dirty: false,
    saving: false,
    seg: 'input'             // 모바일 세그먼트: input | timeline | context
  };

  function $(id) { return document.getElementById(id); }
  var esc = function (s) { return Lib.esc(s); };
  function by() { var u = G('currentUser') || {}; return u.name || u.id || 'staff'; }
  function can(section) { try { return !!G('_chartCanEdit')(section); } catch (_) { return true; } }
  function toast(msg) { var t = G('_chartToast'); if (t) t(msg); }
  async function ask(msg) {
    var c = G('_uiConfirm');
    if (c) return !!(await c(msg));
    return window.confirm(msg);
  }
  function procName(p) { var f = G('_procDisplayName'); return f ? f(p) : ((p && (p.name || p.treatmentName)) || ''); }
  function nowIso() { return new Date().toISOString(); }
  function clone(o) { return JSON.parse(JSON.stringify(o || {})); }

  // ── 스타일 (cc- 접두사 · 모바일 규칙은 @media (max-width:767.98px) 안에만) ──
  function injectStyle() {
    if ($('ccStyle')) return;
    var T = '#tab-consultChart ';
    var css = ''
      + T + '.cc-in{width:100%;box-sizing:border-box;padding:.5rem .6rem;font-size:.85rem;font-family:inherit;border:1px solid var(--border);border-radius:var(--r-sm);background:#fff;color:var(--text)}'
      + T + 'textarea.cc-in{resize:vertical;line-height:1.5}'
      + T + '.cc-btn{padding:.45rem .8rem;font-size:.8rem;font-weight:600;font-family:inherit;border:1px solid var(--border);border-radius:var(--r-sm);background:#fff;color:var(--text);cursor:pointer;white-space:nowrap}'
      + T + '.cc-btn.pri{background:var(--cc-ink);border-color:var(--cc-ink);color:#fff;font-weight:700}'            // 2층 Primary — 저장 하나만
      + T + '.cc-btn.ol{background:#fff;border-color:#ddd7cf;color:var(--cc-ink)}'                                     // Outline
      + T + '.cc-btn.gh{background:transparent;border-color:transparent;color:var(--cc-sub)}'                          // Ghost
      + T + '.cc-btn.tg{background:transparent;border-color:transparent;color:var(--cc-sub)}'                          // 수납완료 토글(꺼짐)
      + T + '.cc-btn.tg.on{background:#fff;border-color:var(--cc-ok);color:var(--cc-ok);font-weight:700}'               // 이미 수납완료일 때만 초록
      + T + '.cc-btn:disabled{opacity:.45;cursor:default}'
      + T + '.cc-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}'
      + T + '.cc-muted{font-size:.72rem;color:var(--text-secondary)}'
      + T + '.cc-plist{display:flex;flex-direction:column;gap:6px;margin-top:.6rem}'
      + T + '.cc-pitem{display:flex;align-items:center;gap:8px;text-align:left;width:100%;background:#fff;border:1px solid var(--border);border-radius:var(--r-sm);padding:.55rem .7rem;cursor:pointer;font-family:inherit;color:var(--text)}'
      + T + '.cc-pitem b{font-size:.9rem}'
      + T + '.cc-chip{display:inline-flex;align-items:center;gap:2px;font-size:11.5px;font-weight:600;padding:1px 8px;border-radius:999px;background:var(--cc-tag-bg);color:var(--cc-ink);margin:0 3px 3px 0}'
      + T + '.cc-badge{display:inline-block;font-size:10.5px;font-weight:700;padding:1px 7px;border-radius:999px;background:var(--cc-soft);color:var(--cc-sub)}'
      + T + '.cc-badge.first,' + T + '.cc-badge.revisit,' + T + '.cc-badge.waiting{background:var(--cc-soft);color:var(--cc-sub)}'
      + T + '.cc-badge.paid{background:#fff;color:var(--cc-ok);box-shadow:inset 0 0 0 1px var(--cc-ok)}'
      + T + '.cc-badge.pend{background:#fff;color:var(--cc-warn);box-shadow:inset 0 0 0 1px var(--cc-warn)}'
      + T + '.cc-badge.dirty{background:var(--cc-ink);color:#fff}' + T + '.cc-badge.saved{background:transparent;color:var(--cc-mute)}'
      + T + '.cc-tag-int{display:inline-block;font-size:9.5px;font-weight:700;padding:0 5px;border-radius:4px;background:var(--cc-tag-bg);color:var(--cc-tag);margin-left:4px;vertical-align:1px}'
      + T + '.cc-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:.6rem 0}'
      // 헤더 좌측 정렬(12/24 원장님 12:55): 이름 · #차트번호 · 전화번호 밀착 + 버튼도 바로 옆 (flex:1 로 우측 끝에 밀리던 것 해제)
      + T + '.cc-bar .cc-pt{flex:0 1 auto;min-width:0;font-size:1rem;font-weight:700;display:inline-flex;align-items:baseline;flex-wrap:wrap;gap:0 8px}'
      + T + '.cc-bar .cc-pt-ph{font-size:.85rem;font-weight:600;color:var(--text-secondary,#6b7280);text-decoration:none;font-variant-numeric:tabular-nums;white-space:nowrap}'
      + T + '.view-head{justify-content:flex-start;flex-wrap:wrap;row-gap:.35rem}' + T + '.view-head .view-title{flex:0 1 auto}'
      + T + '.cc-seg{display:none}'
      // 🖥️ 데스크톱 4단 · 3층 하이라키(12/24 원장님 20:58): 컨텍스트 22 · 타임라인 18 · 메인 편집창 38 · 📦 세트 트리 22
      //   1층(정체성·상태) = 차콜 --text · 2층(행동) = 진한 Primary 저장 하나 · 3층(참고) = --text-muted 10~11px 접이식
      //   상태색은 알러지(--red) · 수납완료 활성(--green) · 가격 확인(--orange) 세 곳만. :root 토큰을 이 탭 안에서 별칭으로만 쓴다(새 색 없음).
      + '#tab-consultChart{--cc-ink:var(--text,#2c2c2c);--cc-sub:var(--text-secondary,#6b6b6b);--cc-mute:var(--text-muted,#9a9a9a);--cc-line:var(--border,#e8e4df);--cc-soft:#f1eee9;'
      +   '--cc-danger:var(--red,#a85a5a);--cc-danger-bg:#fbf1f0;--cc-danger-line:#e6c4c1;--cc-ok:var(--green,#5a7a5a);--cc-warn:var(--orange,#c4956a);--cc-tag-bg:#f1ede7;--cc-tag:var(--primary-dark,#7a6b5a)}'
      + T + '.cc-grid{display:grid;grid-template-columns:minmax(0,22fr) minmax(0,18fr) minmax(0,38fr) minmax(0,22fr);gap:10px;align-items:start}'
      + '@media (min-width:1100px){'
      +   T + '.cc-col-tl .cc-filter{gap:4px}' + T + '.cc-col-tl .cc-filter input{flex-basis:100%}'
      +   T + '.cc-col-tl .cc-fchip{padding:.25rem .55rem;font-size:.7rem}'
      +   T + '#ccTimeline{max-height:calc(100vh - 200px);overflow-y:auto;padding-right:2px}'
      +   T + '.cc-col-tl .cc-card{padding:.5rem .55rem}' + T + '.cc-col-tl .cc-note{font-size:.78rem}'
      // 편집창 = 슬림 바 + 스크롤 본문(.cc-edit-body) + 하단 바 — 하단 바가 본문(원장 메모)을 덮지 않는다
      +   T + '#ccInput{display:flex;flex-direction:column;height:calc(100vh - 150px);min-height:560px;padding:0;overflow:hidden}'
      +   T + '.cc-edit-body{flex:1 1 auto;min-height:0;overflow-y:auto;padding:0 .75rem}'
      +   T + '#ccInput .cc-stickybar{position:relative;margin:0;border-radius:0 0 var(--r-sm) var(--r-sm)}'   // id 로 뒤쪽 기본 규칙(음수 margin)보다 우선
      +   T + '.cc-slim{padding:.55rem .75rem 0}'
      +   T + '.cc-col-sets{position:sticky;top:8px;max-height:calc(100vh - 24px);overflow-y:auto}'
      +   T + '.cc-col-sets .cs-panel{margin:0}'
      + '}'
      + '@media (min-width:768px) and (max-width:1099.98px){' + T + '.cc-grid{grid-template-columns:minmax(0,1fr) 380px}' + T + '.cc-col-ctx{grid-column:1}' + T + '.cc-col-tl{grid-column:1}' + T + '.cc-col-input{grid-column:2;grid-row:1 / span 2}' + T + '.cc-col-sets{grid-column:2}}'
      + T + '.cc-col{min-width:0}'
      + T + '.cc-box{background:#fff;border:1px solid var(--border);border-radius:var(--r-sm);padding:.6rem .7rem;margin-bottom:10px}'
      + T + '.cc-box h4{margin:0 0 .4rem;font-size:.78rem;font-weight:700;color:var(--text);display:flex;align-items:center;gap:6px}'
      + T + '.cc-box h4 .sp{flex:1}'
      + T + '.cc-memo{border-top:1px solid #f3f4f6;padding:.35rem 0;font-size:.8rem}'
      + T + '.cc-memo:first-of-type{border-top:0}'
      + T + '.cc-memo .meta{display:flex;align-items:center;gap:6px;font-size:.66rem;color:var(--text-secondary)}'
      + T + '.cc-memo .meta .sp{flex:1}'
      + T + '.cc-memo .txt{white-space:pre-wrap;margin-top:2px}'
      + T + '.cc-memo.pinned{background:#fffbeb;margin:0 -.4rem;padding:.35rem .4rem;border-radius:6px}'
      + T + '.cc-vch{display:flex;flex-wrap:wrap;gap:4px;align-items:center;font-size:.74rem;padding:3px 0}'
      + T + '.cc-filter{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px}'
      + T + '.cc-filter select,' + T + '.cc-filter input{padding:.4rem .5rem;font-size:.78rem;font-family:inherit;border:1px solid var(--border);border-radius:var(--r-sm);background:#fff}'
      + T + '.cc-filter input{flex:1;min-width:100px}'
      + T + '.cc-fchip{padding:.35rem .7rem;font-size:.74rem;font-weight:600;font-family:inherit;border:1px solid var(--border);border-radius:999px;background:#fff;color:var(--text-secondary);cursor:pointer}'
      + T + '.cc-fchip.on{background:var(--text);border-color:var(--text);color:#fff}'
      + T + '.cc-card{background:#fff;border:1px solid var(--border);border-radius:var(--r-sm);padding:.6rem .75rem;margin-bottom:8px;cursor:pointer}'
      + T + '.cc-card.sel{border-color:var(--primary);box-shadow:0 0 0 2px rgba(154,139,122,.25)}'
      + T + '.cc-card-top{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px}'
      + T + '.cc-card-top b{font-size:.86rem}'
      + T + '.cc-note{white-space:pre-wrap;font-family:inherit;font-size:.82rem;line-height:1.5;margin:.3rem 0;color:#111827;word-break:break-word}'
      + T + '.cc-ol{font-size:.78rem;color:#374151}'
      + T + '.cc-money{font-size:.72rem;color:var(--text-secondary);margin-top:4px;font-variant-numeric:tabular-nums}'
      + T + '.cc-card-btns{display:flex;gap:6px;justify-content:flex-end;margin-top:6px}'
      + T + '.cc-card-btns .cc-btn{padding:.3rem .6rem;font-size:.72rem}'
      + T + '.cc-input{background:#fff;border:1px solid var(--border);border-radius:var(--r-sm);padding:.7rem .75rem}'
      + T + '.cc-grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px}'
      + T + '.cc-lbl{display:block;font-size:.68rem;font-weight:600;color:var(--text-secondary);margin:0 0 3px}'
      + T + '.cc-field{margin-bottom:8px}'
      + T + '.cc-oresults{display:flex;flex-direction:column;gap:4px;margin-top:4px;max-height:240px;overflow-y:auto}'
      + T + '.cc-ores{display:flex;gap:6px;align-items:center;text-align:left;width:100%;background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:.4rem .55rem;font-size:.78rem;cursor:pointer;font-family:inherit;color:var(--text)}'
      + T + '.cc-ores span:first-child{flex:1}'
      + T + '.cc-qty{display:inline-flex;align-items:center;border:1px solid var(--border);border-radius:var(--r-sm);overflow:hidden}'
      + T + '.cc-qty span{min-width:28px;text-align:center;font-weight:700}'
      + T + '.cc-amt{margin-left:auto;font-weight:700;font-variant-numeric:tabular-nums}'
      + T + '.cc-prow .nm{font-weight:600;word-break:break-word}'
      + T + '.cc-x{background:none;border:0;color:var(--cc-mute);font-size:.95rem;cursor:pointer;padding:0 4px;font-family:inherit;line-height:1}'
      + T + '.cc-lock{font-size:10px;color:var(--cc-mute);font-weight:600}'
      // ① ⚠ 주의 · 알러지 — 비면 회색 pill 1줄, 있으면 빨간 pill(상태색 1곳), 입력칸은 '+ 추가' 때만 1줄
      + T + '.cc-cautions{display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin:0 0 8px}'
      + T + '.cc-cpill{display:inline-flex;align-items:center;gap:2px;height:26px;box-sizing:border-box;padding:0 4px 0 10px;border-radius:999px;font-size:11.5px;font-weight:700;color:var(--cc-danger);background:var(--cc-danger-bg);border:1px solid var(--cc-danger-line);max-width:100%}'
      + T + '.cc-cpill span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
      + T + '.cc-cpill .cc-x{color:var(--cc-danger);font-size:13px;padding:0 4px}'
      + T + '.cc-cadd{height:24px;box-sizing:border-box;padding:0 10px;border-radius:999px;border:0;background:transparent;color:var(--cc-mute);font-size:11px;font-weight:600;font-family:inherit;cursor:pointer}'
      + T + '.cc-cin{display:flex;gap:6px;width:100%;margin-top:2px}'
      // ② 좌측 카드 1장 + compact 행 (라벨 62px · 행 최소 32px · 값 없으면 회색 1줄 · 클릭 = 그 행만 펼침)
      + T + '.cc-ctx-card{background:#fff;border:1px solid var(--cc-line);border-radius:var(--r-sm);overflow:hidden}'
      + T + '.cc-crow{border-top:1px solid var(--cc-soft)}' + T + '.cc-crow:first-child{border-top:0}'
      + T + '.cc-crow-h{display:flex;align-items:center;gap:8px;width:100%;min-height:32px;box-sizing:border-box;padding:6px 10px;background:none;border:0;font-family:inherit;text-align:left;color:var(--cc-ink);font-size:12px;cursor:pointer}'
      + T + '.cc-crow-h.ro{cursor:default}'
      + T + '.cc-crow-h .lb{flex:0 0 62px;font-size:10.5px;font-weight:600;color:var(--cc-mute)}'
      + T + '.cc-crow-h .vl{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
      + T + '.cc-crow-h .vl.empty{color:var(--cc-mute);font-size:11px}'
      + T + '.cc-crow-h .cv{flex:0 0 auto;color:var(--cc-mute);font-size:10px}'
      + T + '.cc-crow-b{padding:0 10px 8px 80px;font-size:12px}'
      + T + '.cc-pt-edit{border:0;background:none;color:var(--cc-mute);font-size:10.5px;font-weight:600;font-family:inherit;cursor:pointer;padding:0 2px;text-decoration:underline}'
      // ③ 편집창 — 슬림 바 2줄 · 중립 흰 카드 3개(좌측 색 바 없음) · 스텝 창 기본 접힘
      + T + '.cc-slim1{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-height:30px}'
      + T + '.cc-slim1 input[type=date]{height:30px;box-sizing:border-box;padding:0 .4rem;font-size:12px;font-family:inherit;border:1px solid var(--cc-line);border-radius:var(--r-sm);color:var(--cc-ink);font-variant-numeric:tabular-nums}'
      + T + '.cc-slim1 .day{font-size:11px;color:var(--cc-sub);font-variant-numeric:tabular-nums}'
      + T + '.cc-rolenav{display:inline-flex;border:1px solid var(--cc-line);border-radius:var(--r-sm);overflow:hidden;height:30px}'
      + T + '.cc-rolenav button{border:0;border-left:1px solid var(--cc-line);background:#fff;color:var(--cc-sub);font-size:11.5px;font-weight:700;font-family:inherit;padding:0 .6rem;cursor:pointer;white-space:nowrap}'
      + T + '.cc-rolenav button:first-child{border-left:0}' + T + '.cc-rolenav button.on{background:var(--cc-soft);color:var(--cc-ink)}'
      + T + '.cc-slim2{display:flex;align-items:center;gap:6px 12px;flex-wrap:wrap;margin:6px 0 8px;font-size:12px}'
      + T + '.cc-slim2 label{font-size:10.5px;font-weight:600;color:var(--cc-mute)}'
      + T + '.cc-slim2 select{height:28px;padding:0 .4rem;width:auto;font-size:12px}'
      + T + '.cc-role{background:#fff;border:1px solid var(--cc-soft);border-radius:var(--r-sm);padding:8px 10px;margin:0 0 8px;scroll-margin-top:8px}'
      + T + '.cc-role-h{font-weight:800;font-size:12.5px;color:var(--cc-ink);margin-bottom:6px;display:flex;flex-wrap:wrap;gap:4px 8px;align-items:baseline}'
      + T + '.cc-role-h .cc-muted{font-size:10px;font-weight:600;color:var(--cc-mute)}'
      + T + 'button.cc-role-h{width:100%;background:none;border:0;padding:0;margin:0;font-family:inherit;text-align:left;cursor:pointer}'
      + T + '.cc-role.staff.fold .cc-role-h{margin-bottom:0}'
      + T + '.cc-role .cc-in{font-size:12px}'
      + T + '.cc-tagrow{display:flex;flex-wrap:wrap;align-items:center;gap:4px}' + T + '.cc-tagrow #ccTagIn{flex:1;min-width:90px;width:auto;height:26px;padding:0 .45rem}'
      + T + '#ccDocMemo{min-height:86px}' + T + '#ccNote{min-height:66px}' + T + '#ccStaffMemo{min-height:52px}'
      + T + '.cc-prow{display:flex;align-items:center;gap:6px;justify-content:space-between;border-top:1px solid var(--cc-soft);padding:.3rem 0;font-size:12px}'
      + T + '.cc-prow .nm{font-weight:600;word-break:break-word}'
      // 오더 칩 (세트 ＋ · 수가표 검색 → 즉시 합계·잔금)
      + T + '.cc-orow{display:flex;align-items:center;gap:6px;flex-wrap:wrap;border-top:1px solid var(--cc-soft);padding:5px 0;font-size:12px}'
      + T + '.cc-orow:first-child{border-top:0}'
      + T + '.cc-orow .nm{flex:1 1 140px;min-width:0;font-weight:600;word-break:break-word}'
      + T + '.cc-orow .ctl{display:flex;align-items:center;gap:6px;margin-left:auto}'
      + T + '.cc-qty button{width:24px;height:24px;border:0;background:var(--cc-soft);font-size:.9rem;cursor:pointer;font-family:inherit}'
      + T + '.cc-unit{width:92px;height:24px;box-sizing:border-box;padding:0 .4rem;font-size:11.5px;font-family:inherit;border:1px solid var(--cc-line);border-radius:6px;text-align:right;font-variant-numeric:tabular-nums}'
      + T + '.cc-paysum{display:flex;justify-content:space-between;gap:8px;border-top:1px solid var(--cc-soft);margin-top:6px;padding-top:6px;font-size:12px;font-variant-numeric:tabular-nums}'
      + T + '.cc-paysum b{font-weight:800}' + T + '.cc-paysum .sub{font-size:10px;color:var(--cc-mute)}'
      // ④ 하단 바 — (1줄) 합계 · 잔금 + 할인·예약금 ▾ → (2줄) 저장(Primary) · 베가스 복사(Outline) · 수납대기(Ghost) · 수납완료(토글)
      + T + '.cc-stickybar{position:sticky;bottom:0;z-index:3;background:#fff;border-top:1px solid var(--cc-line);margin:10px -.75rem -.7rem;padding:.5rem .75rem .55rem;border-radius:0 0 var(--r-sm) var(--r-sm)}'
      + T + '.cc-barsum{display:flex;gap:12px;align-items:baseline;font-size:12px;color:var(--cc-sub);font-variant-numeric:tabular-nums}'
      + T + '.cc-barsum b{font-size:15px;font-weight:800;color:var(--cc-ink)}' + T + '.cc-barsum .sp{flex:1}'
      + T + '.cc-adjbtn{border:0;background:none;color:var(--cc-sub);font-size:11px;font-weight:600;font-family:inherit;cursor:pointer;padding:2px 0;white-space:nowrap}'
      + T + '.cc-payadj{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;font-size:11px;color:var(--cc-sub)}'
      + T + '.cc-payadj label{display:flex;align-items:center;gap:4px}'
      + T + '.cc-payadj input{width:110px;height:28px;box-sizing:border-box;padding:0 .4rem;font-size:12px;font-family:inherit;border:1px solid var(--cc-line);border-radius:6px;text-align:right;font-variant-numeric:tabular-nums}'
      + T + '.cc-pend{margin-top:4px;font-size:10.5px;font-weight:700;color:var(--cc-warn)}'
      + T + '.cc-actions{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-top:6px}'
      + T + '.cc-actions .cc-btn{height:36px;padding:0 .4rem;font-size:11.5px}'
      + T + '.cc-hint{font-size:10px;color:var(--cc-mute);margin-top:4px}'
      + '@media (max-width:767.98px){'
      +   T + '.cc-seg{display:flex;gap:var(--sp-1);margin-bottom:var(--sp-2)}'
      +   T + '.cc-seg button{flex:1;min-height:var(--tap-min);font-size:.82rem;font-weight:700;font-family:inherit;border:1px solid var(--border);border-radius:var(--r-sm);background:#fff;color:var(--text-secondary)}'
      +   T + '.cc-seg button.on{background:var(--text);border-color:var(--text);color:#fff}'
      +   T + '.cc-grid{display:block}'
      +   T + '.cc-col{display:none}'
      +   T + '.cc-grid[data-seg=input] .cc-col-input,' + T + '.cc-grid[data-seg=input] .cc-col-sets,' + T + '.cc-grid[data-seg=timeline] .cc-col-tl,' + T + '.cc-grid[data-seg=context] .cc-col-ctx{display:block}'
      +   T + '.cc-btn,' + T + '.cc-pitem,' + T + '.cc-fchip,' + T + '.cc-ores{min-height:var(--tap-min)}'
      +   T + '.cc-in,' + T + '.cc-filter select,' + T + '.cc-filter input{min-height:var(--tap-min);font-size:16px}'
      +   T + '.cc-unit{min-height:var(--tap-min);font-size:16px}'
      +   T + '.cc-unit{width:96px}'
      +   T + '.cc-bar,' + T + '.cc-row,' + T + '.cc-actions,' + T + '.cc-filter{gap:var(--sp-1)}'
      +   T + '.cc-x{min-width:var(--tap-min);min-height:var(--tap-min)}'
      +   T + '.cc-rolenav{display:flex;width:100%;height:auto;position:sticky;top:0;z-index:2}'
      +   T + '.cc-rolenav button{flex:1;min-height:var(--tap-min);font-size:.8rem}'
      +   T + '.cc-crow-h{min-height:var(--tap-min)}' + T + '.cc-crow-b{padding-left:10px}'
      +   T + '.cc-cadd,' + T + '.cc-cpill,' + T + '.cc-adjbtn,' + T + '.cc-pt-edit{min-height:36px}'
      +   T + '.cc-actions{grid-template-columns:1fr 1fr}' + T + '.cc-actions .cc-btn{height:var(--tap-min)}'
      +   T + '.cc-payadj input,' + T + '.cc-slim2 select,' + T + '.cc-tagrow #ccTagIn{min-height:var(--tap-min);font-size:16px}'
      +   T + '.cc-qty button{width:var(--tap-min);height:var(--tap-min)}'
      +   T + '.cc-col-sets{margin-top:var(--sp-2)}'
      + '}';
    var st = document.createElement('style');
    st.id = 'ccStyle';
    st.textContent = css;
    document.head.appendChild(st);
  }

  // ── 껍데기 (한 번만) ───────────────────────────────────────
  function mount() {
    var body = $('consultChartBody');
    if (!body) return false;
    if (S.mounted && $('ccSearchView')) return true;
    body.innerHTML = ''
      + '<div id="ccSearchView">'
      +   '<div class="cc-row" style="margin-top:.6rem">'
      +     '<input type="search" id="ccSearch" class="cc-in" style="flex:1;min-width:160px" placeholder="🔍 환자 이름 / 차트번호" autocomplete="off">'
      +     '<button type="button" class="cc-btn pri" data-act="newPatientToggle">+ 신규 환자</button>'
      +   '</div>'
      +   '<div id="ccNewPatient" style="display:none" class="cc-box" >'
      +     '<div class="cc-grid2" style="margin:0 0 8px">'
      +       '<div><label class="cc-lbl" for="ccNewChart">차트번호(베가스)</label><input id="ccNewChart" class="cc-in" inputmode="numeric" autocomplete="off"></div>'
      +       '<div><label class="cc-lbl" for="ccNewName">환자 이름</label><input id="ccNewName" class="cc-in" autocomplete="off"></div>'
      +     '</div>'
      +     '<div class="cc-grid2" style="margin:0 0 8px">'
      +       '<div><label class="cc-lbl" for="ccNewPhone">연락처(선택)</label><input id="ccNewPhone" class="cc-in" type="tel" inputmode="tel" autocomplete="off" placeholder="010-1234-5678" maxlength="20"></div>'
      +       '<div><label class="cc-lbl" for="ccNewChannel">문의 채널(선택)</label><input id="ccNewChannel" class="cc-in" autocomplete="off" placeholder="예: 네이버 톡톡" maxlength="30"></div>'
      +     '</div>'
      +     '<div style="margin:0 0 8px"><label class="cc-lbl" for="ccNewNote">문의 요약(선택 · 상담 노트 초안에 들어가요 — 저장 전 확인)</label><textarea id="ccNewNote" class="cc-in" rows="2" maxlength="1000"></textarea></div>'
      +     '<div class="cc-row" style="justify-content:flex-end"><span class="cc-muted" style="flex:1">주민번호는 적지 않아요.</span><button type="button" class="cc-btn pri" data-act="newPatientOpen">새 방문 작성</button></div>'
      +   '</div>'
      +   '<div id="ccNotice" class="cc-box" style="display:none;margin-top:.6rem"></div>'
      +   '<div id="ccPatientList" class="cc-plist"><div class="empty">로딩 중...</div></div>'
      + '</div>'
      + '<div id="ccChartView" style="display:none">'
      +   '<div class="cc-bar">'
      +     '<button type="button" class="cc-btn" data-act="back">← 검색</button>'
      +     '<span class="cc-pt" id="ccPtTitle"></span>'
      +     '<button type="button" class="cc-btn" data-act="newVisit">+ 새 방문</button>'
      +     '<button type="button" class="cc-btn" data-act="refresh">↻ 새로고침</button>'
      +   '</div>'
      +   '<div class="cc-seg" id="ccSeg">'
      +     '<button type="button" data-act="seg" data-id="input">오늘 입력</button>'
      +     '<button type="button" data-act="seg" data-id="timeline">기록</button>'
      +     '<button type="button" data-act="seg" data-id="context">컨텍스트</button>'
      +   '</div>'
      +   '<div class="cc-grid" id="ccGrid" data-seg="input">'
      +     '<div class="cc-col cc-col-ctx" id="ccCtx"></div>'
      +     '<div class="cc-col cc-col-tl">'
      +       '<div class="cc-filter">'
      +         '<select id="ccMonth" aria-label="월 선택"><option value="">전체 월</option></select>'
      +         '<button type="button" class="cc-fchip on" data-act="ftype" data-id="all">전체</button>'
      +         '<button type="button" class="cc-fchip" data-act="ftype" data-id="first">초진</button>'
      +         '<button type="button" class="cc-fchip" data-act="ftype" data-id="revisit">재진</button>'
      +         '<input type="search" id="ccTlQ" placeholder="본문 검색" autocomplete="off">'
      +       '</div>'
      +       '<div id="ccTimeline"></div>'
      +     '</div>'
      +     '<div class="cc-col cc-col-input"><div class="cc-input" id="ccInput"></div></div>'
      +     '<div class="cc-col cc-col-sets" id="ccSetsRail"></div>'   // 📦 세트 미리보기 레일 (4번째 열 · 모바일은 오늘 입력 아래)
      +   '</div>'
      + '</div>';
    body.addEventListener('click', onClick);
    body.addEventListener('input', onInput);
    body.addEventListener('change', onChange);
    body.addEventListener('keydown', onKey);
    body.addEventListener('focusin', function (e) {   // 세트 텍스트를 꽂을 활성 창
      var t = e.target && e.target.id;
      var r = { ccDocMemo: 'doctor', ccCC: 'doctor', ccNote: 'consult', ccCons: 'consult', ccStaffMemo: 'staff' }[t];
      if (r && r !== S.activeRole) { S.activeRole = r; syncRoleNav(); }
    });
    S.mounted = true;
    return true;
  }

  function showView(v) {
    S.view = v;
    if ($('ccSearchView')) $('ccSearchView').style.display = v === 'search' ? '' : 'none';
    if ($('ccChartView')) $('ccChartView').style.display = v === 'chart' ? '' : 'none';
  }

  // ── A. 환자 검색 ──────────────────────────────────────────
  async function loadRecent() {
    var el = $('ccPatientList');
    var dbx = G('db');
    if (!dbx) { if (el) el.innerHTML = '<div class="empty">로그인 후 이용해 주세요.</div>'; return; }
    try {
      var snap = await dbx.collection('visits').orderBy('date', 'desc').limit(RECENT_LIMIT).get();
      var mig = G('_migrateVisit');
      S.recent = snap.docs.map(function (d) { return mig(Object.assign({ id: d.id }, d.data())); });
      S.recentLoaded = true;
    } catch (e) {
      if (el) el.innerHTML = '<div class="empty" style="color:var(--red)">불러오기 실패: ' + esc(e && e.message || e) + '</div>';
      return;
    }
    renderPatientList();
  }
  function renderPatientList() {
    var el = $('ccPatientList');
    if (!el) return;
    var q = S.searchQ.trim();
    var list = Lib.groupPatients(S.recent, q);
    var html = list.map(function (p) {
      return '<button type="button" class="cc-pitem" data-act="openPatient" data-chart="' + esc(p.chartNo) + '" data-name="' + esc(p.patientName) + '">'
        + '<span style="flex:1;min-width:0"><b>' + esc(p.patientName || '(이름 없음)') + '</b> <span class="cc-muted">' + (p.chartNo ? '#' + esc(p.chartNo) : '') + '</span>'
        + '<div style="margin-top:3px">' + p.lastTags.slice(0, 4).map(function (t) { return '<span class="cc-chip">' + esc(t) + '</span>'; }).join('') + '</div></span>'
        + '<span class="cc-muted" style="text-align:right">' + esc(p.lastDate) + '<br>방문 ' + p.count + '회</span></button>';
    }).join('');
    if (q && Lib.isPhoneQuery(q)) {
      html += '<button type="button" class="cc-pitem" data-act="phoneSearch" style="justify-content:center;color:var(--text-secondary)">📞 ‘' + esc(Lib.formatPhone(q)) + '’ 전화번호로 환자 찾기</button>';
    }
    if (q) {
      var isNum = /^\d+$/.test(q);
      html += '<button type="button" class="cc-pitem" data-act="openQuery" style="justify-content:center;color:var(--text-secondary)">🔎 ‘' + esc(q) + '’ ' + (isNum ? '차트번호' : '이름') + '로 전체 기록에서 열기</button>';
    }
    el.innerHTML = html || '<div class="empty">최근 방문 기록이 없어요. + 신규 환자로 시작하세요.</div>';
  }

  // ── 환자 열기 ─────────────────────────────────────────────
  async function openPatient(chartNo, patientName, opts) {
    opts = opts || {};
    chartNo = String(chartNo || '').trim(); patientName = String(patientName || '').trim();
    if (!chartNo && !patientName) { alert('차트번호나 환자 이름 중 하나는 입력해주세요.'); return; }
    S.patient = { chartNo: chartNo, patientName: patientName };
    S.filter = { month: '', type: 'all', q: '' };
    if ($('ccTlQ')) $('ccTlQ').value = '';
    syncFilterUi();
    S.visits = []; S.client = null; S.followups = [];
    S.ctxOpen = {}; S.cautionOpen = false; S.phoneOpen = false;   // 접이식 행은 환자마다 닫힌 상태로 시작
    showView('chart');
    renderTitle();
    if ($('ccTimeline')) $('ccTimeline').innerHTML = '<div class="empty">로딩 중...</div>';
    if ($('ccCtx')) $('ccCtx').innerHTML = '<div class="empty">로딩 중...</div>';
    newVisitDraft();
    setSeg(opts.seg || 'input');
    await loadPatientData();
    // 이름만으로 열었는데 기록에서 차트번호를 찾으면 채운다 (반대도)
    if (S.visits.length) {
      var v0 = S.visits[0];
      if (!S.patient.chartNo && v0.chartNo) S.patient.chartNo = v0.chartNo;
      if (!S.patient.patientName && v0.patientName) S.patient.patientName = v0.patientName;
      if (!S.dirty && !S.currentId && S.draft) {
        S.draft.chartNo = S.patient.chartNo; S.draft.patientName = S.patient.patientName;
        if (!opts.keepType) { S.draft.visitType = 'revisit'; S.draft.doctorSection.visitType = 'revisit'; }
        renderInput();
      }
      renderTitle();
    } else if (!S.dirty && !S.currentId && S.draft) {
      S.draft.visitType = 'first'; S.draft.doctorSection.visitType = 'first';
      renderInput();
    }
    // 📞 신규 환자 폼(또는 CRM 초안)에서 받은 연락처 — 저장된 번호가 없을 때만 넣는다(있으면 덮지 않고 안내)
    var ph = Lib.normalizePhone(opts.phone);
    if (ph && Lib.isValidPhone(ph)) {
      var cur = Lib.normalizePhone(S.client && S.client.phone);
      if (!cur) { if (await savePhone(ph, true)) toast('📞 연락처 저장됨'); }
      else if (cur !== ph) toast('📞 이미 다른 연락처(' + Lib.formatPhone(cur) + ')가 있어 바꾸지 않았어요');
    }
    // 📝 문의 요약 → 상담 노트 초안 (저장은 사용자가)
    var note = String(opts.note || '').trim();
    if (note && !S.currentId && S.draft) {
      var cs = S.draft.consultSection || (S.draft.consultSection = { consultNote: '', confirmedOrders: [], extraMemo: '' });
      if ((cs.consultNote || '').indexOf(note) < 0) cs.consultNote = cs.consultNote ? note + '\n' + cs.consultNote : note;
      renderInput(); markDirty();
    }
  }
  function renderTitle() {
    var p = S.patient || {};
    var ph = Lib.normalizePhone(S.client && S.client.phone);
    // 이름 · #차트번호 · 전화번호(consultClients.phone, 전체 번호 · 읽기 전용) — 없는 값은 칸 없이 생략
    if ($('ccPtTitle')) $('ccPtTitle').innerHTML = '<span class="cc-pt-nm">' + esc(p.patientName || '(이름 없음)') + '</span>'
      + (p.chartNo ? '<span class="cc-muted cc-pt-no">#' + esc(p.chartNo) + '</span>' : '')
      + (ph ? '<a class="cc-pt-ph" id="ccPtPhone" href="tel:' + esc(ph) + '" title="전화 걸기">📞 ' + esc(Lib.formatPhone(ph)) + '</a>' : '')
      + (S.patient ? '<button type="button" class="cc-pt-edit" data-act="phoneEdit" aria-expanded="' + (S.phoneOpen ? 'true' : 'false') + '">' + (ph ? '수정' : '＋ 연락처') + '</button>' : '');
  }
  async function loadPatientData() {
    var dbx = G('db'), p = S.patient;
    if (!dbx || !p) return;
    var mig = G('_migrateVisit');
    // 방문 (orderBy 색인 이슈 회피 — 클라이언트 정렬)
    try {
      var q = dbx.collection('visits');
      q = p.chartNo ? q.where('chartNo', '==', p.chartNo) : q.where('patientName', '==', p.patientName);
      var snap = await q.get();
      if (S.patient !== p) return;           // 그 사이 다른 환자로 열림 — 예전 결과 버림
      S.visits = Lib.sortVisits(snap.docs.map(function (d) { return mig(Object.assign({ id: d.id }, d.data())); }));
    } catch (e) {
      if (S.patient !== p) return;
      S.visits = [];
      if ($('ccTimeline')) $('ccTimeline').innerHTML = '<div class="empty" style="color:var(--red)">기록 불러오기 실패: ' + esc(e && e.message || e) + '</div>';
    }
    // 바우처 · 환자 문서 · 최근 경과 (실패해도 화면은 그린다)
    var lv = G('_loadPatientVouchers');
    var jobs = [
      lv && p.chartNo ? lv(p.chartNo).catch(function () {}) : Promise.resolve(),
      loadClient(),
      loadFollowups()
    ];
    await Promise.all(jobs);
    if (S.patient !== p) return;
    renderTimeline();
    renderContext();
  }
  async function loadClient() {
    var dbx = G('db'), p = S.patient || {};
    var id = Lib.clientDocId(p.chartNo, p.patientName);
    S.client = null;
    if (!dbx || !id) return;
    try {
      var snap = await dbx.collection('consultClients').doc(id).get();
      S.client = snap.exists ? snap.data() : null;
    } catch (e) { console.warn('consultClients 로드 스킵:', e && e.message || e); S.clientError = String(e && e.message || e); }
    renderTitle();
  }
  async function loadFollowups() {
    var dbx = G('db');
    S.followups = [];
    var v = S.visits[0];
    if (!dbx || !v || !v.id) return;
    try {
      var fs = await dbx.collection('visits').doc(v.id).collection('followups').orderBy('date', 'desc').limit(5).get();
      S.followups = fs.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); });
    } catch (_) { S.followups = []; }
  }

  // ── C. 좌측 컨텍스트 ──────────────────────────────────────
  // 3층 하이라키(12/24): ⚠ 주의는 pill 1줄(비면 회색 · 있으면 빨강 — 화면의 빨강은 여기뿐) → 카드 1장 compact 행.
  //   행 헤더 = 라벨 62px + 요약 1줄(값 없으면 회색). 누르면 그 행만 펼침(S.ctxOpen[key], aria-expanded). 핸들러(cautionAdd·cautionOff·phoneSave·memo*)는 그대로.
  function ctxRow(key, label, value, empty, bodyHtml, extra) {
    var open = !!(S.ctxOpen && S.ctxOpen[key]) && !!bodyHtml;
    var head = bodyHtml
      ? '<button type="button" class="cc-crow-h" data-act="ctxRow" data-id="' + key + '" aria-expanded="' + (open ? 'true' : 'false') + '">'
      : '<div class="cc-crow-h ro">';
    head += '<span class="lb">' + label + '</span><span class="vl' + (empty ? ' empty' : '') + '"' + (extra || '') + '>' + value + '</span>'
      + (bodyHtml ? '<span class="cv">' + (open ? '▴' : '▾') + '</span></button>' : '</div>');
    return '<div class="cc-crow" data-row="' + key + '">' + head + (open ? '<div class="cc-crow-b">' + bodyHtml + '</div>' : '') + '</div>';
  }
  function renderContext() {
    var el = $('ccCtx');
    if (!el) return;
    S.ctxOpen = S.ctxOpen || {};
    var canC = can('doctor') || can('consult');
    var cautions = Lib.activeCautions(S.client);
    var memos = Lib.sortMemos((S.client && S.client.memos) || []);
    var vouchers = (G('_chartVouchers') || []).filter(function (v) { return v && v.status !== 'refunded'; });
    var VT = G('_VOUCHER_TYPE') || {}, VS = G('_VOUCHER_STATUS') || {};
    var remL = G('_voucherRemainingLabel'), effS = G('_voucherEffectiveStatus');
    var photos = S.visits.reduce(function (n, v) { return n + (((v.staffSection && v.staffSection.photos) || []).length); }, 0);

    var h = '<div class="cc-cautions" id="ccCautions" aria-label="주의 · 알러지">';
    h += cautions.map(function (c) {
      return '<span class="cc-cpill" title="' + esc(c.text) + '"><span>⚠ ' + esc(c.text) + '</span>' + (canC ? '<button type="button" class="cc-x" title="주의 해제" aria-label="주의 해제" data-act="cautionOff" data-id="' + esc(c.id) + '">×</button>' : '') + '</span>';
    }).join('');
    if (canC) h += '<button type="button" class="cc-cadd" data-act="cautionOpen" aria-expanded="' + (S.cautionOpen ? 'true' : 'false') + '">' + (cautions.length ? '+ 추가' : '＋ 주의 추가') + '</button>';
    else if (!cautions.length) h += '<span class="cc-cadd" style="cursor:default">주의 · 알러지 없음</span>';
    if (canC && S.cautionOpen) h += '<div class="cc-cin"><input id="ccCautionIn" class="cc-in" style="flex:1;min-width:0;height:28px;padding:0 .5rem" placeholder="예: 리도카인 알러지 (Enter 저장 · Esc 닫기)" maxlength="300" autocomplete="off"><button type="button" class="cc-btn ol" style="height:28px;padding:0 .6rem" data-act="cautionAdd">저장</button></div>';
    h += '</div>';
    if (S.clientError) h += '<div class="cc-muted" style="color:var(--cc-danger);margin:0 0 6px">환자 메모 저장소를 못 읽었어요(규칙 배포 전일 수 있음).</div>';

    h += '<div class="cc-ctx-card">';
    // 연락처 편집 — 정체성 줄 [수정] 을 누르면 이 행이 열린다
    if (S.phoneOpen) {
      var phNow = Lib.formatPhone(S.client && S.client.phone);
      h += '<div class="cc-crow" data-row="phone"><div class="cc-crow-h ro"><span class="lb">연락처</span><span class="vl" style="display:flex;gap:6px;white-space:normal">'
        + '<input id="ccPhoneIn" class="cc-in" type="tel" inputmode="tel" style="flex:1;min-width:0;height:28px;padding:0 .5rem" placeholder="010-1234-5678" maxlength="20" value="' + esc(phNow) + '" autocomplete="off">'
        + '<button type="button" class="cc-btn ol" style="height:28px;padding:0 .6rem" data-act="phoneSave">저장</button></span></div>'
        + '<div class="cc-crow-b cc-muted" style="font-size:10px">CRM 문의와 자동 연결에 쓰여요 · 숫자만 저장</div></div>';
    }
    var cc = S.draft && S.draft.chiefComplaint;
    h += '<div class="cc-crow" data-row="cc"><button type="button" class="cc-crow-h" data-act="ctxCC" title="원장 창 주소증으로"><span class="lb">오늘 주소증</span>'
      + '<span class="vl' + (cc ? '' : ' empty') + '" id="ccCCPreview">' + (cc ? esc(cc) : '없음 — 원장 창에서 입력') + '</span><span class="cv">✎</span></button></div>';

    var top = memos[0];
    var memoBody = memos.map(function (m) {
      return '<div class="cc-memo' + (m.pinned ? ' pinned' : '') + '"><div class="meta"><span>' + esc(String(m.at || '').slice(0, 10)) + ' · ' + esc(m.author || '') + (m.role ? ' (' + esc(roleLabel(m.role)) + ')' : '') + '</span><span class="sp"></span>'
        + '<button type="button" class="cc-x" title="핀" data-act="memoPin" data-id="' + esc(m.id) + '">' + (m.pinned ? '📌' : '📍') + '</button>'
        + '<button type="button" class="cc-x" title="삭제" data-act="memoDel" data-id="' + esc(m.id) + '">×</button></div>'
        + '<div class="txt">' + esc(m.text) + '</div></div>';
    }).join('')
      + '<div class="cc-row" style="margin-top:6px;gap:6px"><textarea id="ccMemoIn" class="cc-in" rows="2" style="flex:1;min-width:0" placeholder="직원 공유 메모" maxlength="1000"></textarea><button type="button" class="cc-btn ol" data-act="memoAdd">+ 메모</button></div>';
    h += ctxRow('memo', '공유 메모', top ? (top.pinned ? '📌 ' : '') + esc(top.text) + (memos.length > 1 ? ' <span class="cv">외 ' + (memos.length - 1) + '</span>' : '') : '없음 · 눌러서 추가', !top, memoBody);

    var vVal, vBody = '';
    if (!(S.patient && S.patient.chartNo)) vVal = '차트번호가 있어야 조회돼요';
    else if (!vouchers.length) vVal = '없음';
    else {
      var v0 = vouchers[0];
      vVal = esc(v0.productName || '바우처') + ' · 잔여 ' + esc(remL(v0)) + (vouchers.length > 1 ? ' <span class="cv">외 ' + (vouchers.length - 1) + '</span>' : '');
      vBody = vouchers.map(function (v) {
        var eff = effS(v), st = VS[eff] || {};
        return '<div class="cc-vch"><b>' + esc(v.productName || '바우처') + '</b><span class="cc-muted">' + esc(VT[v.type] || v.type || '') + '</span>'
          + '<span style="font-weight:700">잔여 ' + esc(remL(v)) + '</span><span class="cc-badge">' + esc(st.label || eff) + '</span></div>';
      }).join('') + '<div class="cc-muted" style="font-size:10px">표시만 · 차감은 베가스</div>';
    }
    h += ctxRow('voucher', '바우처', vVal, !vouchers.length, vBody);
    h += ctxRow('photo', '사진', photos + '장 · 방문 ' + S.visits.length + '회', !photos, '');
    var fu = S.followups;
    h += ctxRow('follow', '최근 경과', fu.length ? esc(fu[0].date || '') + (fu[0].note ? ' · ' + esc(fu[0].note) : '') + (fu.length > 1 ? ' <span class="cv">외 ' + (fu.length - 1) + '</span>' : '') : '기록 없음', !fu.length,
      fu.length ? fu.map(function (f) {
        return '<div class="cc-memo"><div class="meta"><span>' + esc(f.date || '') + ' ' + '⭐'.repeat(Math.max(0, Math.min(5, Number(f.rating) || 0))) + '</span></div>' + (f.note ? '<div class="txt">' + esc(f.note) + '</div>' : '') + '</div>';
      }).join('') : '');
    h += '</div>';
    el.innerHTML = h;
  }
  function roleLabel(r) { return ({ doctor: '원장', consultant: '상담', staff: '스탭', multi: '관리' })[r] || r; }

  async function clientOp(fn) {
    var dbx = G('db'), p = S.patient || {};
    var id = Lib.clientDocId(p.chartNo, p.patientName);
    if (!dbx || !id) { alert('차트번호나 환자 이름이 있어야 저장돼요.'); return false; }
    var ref = dbx.collection('consultClients').doc(id);
    try {
      var next = await dbx.runTransaction(async function (tx) {
        var snap = await tx.get(ref);
        var out = Lib.stripUndefined(fn(snap.exists ? snap.data() : null));
        tx.set(ref, out, { merge: true });
        return out;
      });
      S.client = Object.assign({}, S.client || {}, next);
      S.clientError = '';
      renderContext(); renderTitle();
      return true;
    } catch (e) { alert('저장 실패: ' + (e && e.message || e)); return false; }
  }
  function ctxBase() { var p = S.patient || {}; return { chartNo: p.chartNo, name: p.patientName, by: by(), now: nowIso(), id: G('_uid')() }; }

  // ── 📞 연락처 (consultClients.phone · Phase 3 2/3) ─────────
  async function savePhone(raw, quiet) {
    if (!Lib.isValidPhone(raw)) { alert('전화번호 형식을 확인해 주세요 (예: 010-1234-5678).'); return false; }
    var d = Lib.normalizePhone(raw);
    if (d === Lib.normalizePhone(S.client && S.client.phone)) { if (!quiet) toast('변경 없음'); return true; }
    var c = ctxBase(); c.onlyIfEmpty = !!quiet;
    return clientOp(function (doc) { return Lib.setClientPhone(doc, d, c); });
  }
  /** 전화번호(하이픈 무시) → consultClients.phone == 숫자 */
  async function searchByPhone(q) {
    var el = $('ccPatientList'), dbx = G('db');
    var d = Lib.normalizePhone(q);
    if (!el || !dbx || !d) return;
    el.innerHTML = '<div class="empty">📞 찾는 중...</div>';
    var docs = [];
    try {
      var snap = await dbx.collection('consultClients').where('phone', '==', d).limit(10).get();
      docs = snap.docs.map(function (x) { return Object.assign({ id: x.id }, x.data()); });
    } catch (e) {
      el.innerHTML = '<div class="empty" style="color:var(--red)">검색 실패: ' + esc(e && e.message || e) + '</div>';
      return;
    }
    if (docs.length === 1) { await openPatient(docs[0].chartNo || '', docs[0].name || ''); return; }
    var html = docs.map(function (c) {
      return '<button type="button" class="cc-pitem" data-act="openPatient" data-chart="' + esc(c.chartNo || '') + '" data-name="' + esc(c.name || '') + '">'
        + '<span style="flex:1;min-width:0"><b>' + esc(c.name || '(이름 없음)') + '</b> <span class="cc-muted">' + (c.chartNo ? '#' + esc(c.chartNo) : '') + '</span></span>'
        + '<span class="cc-muted">' + esc(Lib.formatPhone(c.phone)) + '</span></button>';
    }).join('');
    el.innerHTML = html || '<div class="empty">‘' + esc(Lib.formatPhone(d)) + '’ 로 등록된 환자가 없어요. + 신규 환자로 시작하세요.</div>';
  }
  function showNotice(msg) {
    var el = $('ccNotice');
    if (!el) return;
    el.style.display = msg ? '' : 'none';
    el.innerHTML = msg ? '<div class="cc-row"><span style="flex:1">' + esc(msg) + '</span><button type="button" class="cc-x" data-act="noticeClose" title="닫기">×</button></div>' : '';
  }
  function fillNewPatientForm(f) {
    f = f || {};
    S.newOpen = true;
    if ($('ccNewPatient')) $('ccNewPatient').style.display = '';
    if ($('ccNewChart')) $('ccNewChart').value = f.chartNo || '';
    if ($('ccNewName')) $('ccNewName').value = f.name || '';
    if ($('ccNewPhone')) $('ccNewPhone').value = f.phoneDisplay || Lib.formatPhone(f.phone) || '';
    if ($('ccNewChannel')) $('ccNewChannel').value = f.channel || '';
    if ($('ccNewNote')) $('ccNewNote').value = f.summary || '';
  }
  function newPatientFromForm() {
    var ch = $('ccNewChannel') ? $('ccNewChannel').value : '', sm = $('ccNewNote') ? $('ccNewNote').value : '';
    var ph = $('ccNewPhone') ? $('ccNewPhone').value : '';
    if (ph && !Lib.isValidPhone(ph)) { alert('전화번호 형식을 확인해 주세요 (예: 010-1234-5678).'); return; }
    return openPatient($('ccNewChart').value, $('ccNewName').value, { phone: ph, note: Lib.draftNoteLine(ch, sm) });
  }
  /** 검색 화면으로 (기존 open() 경로) */
  async function openSearch(msg) {
    await open();
    if (S.view !== 'search') {
      if (!(await confirmDiscard())) return;
      S.dirty = false; showView('search'); loadRecent();
    }
    showNotice(msg || '');
  }
  /**
   * URL 바로 열기 — staff.html _openFromQueryOnce 가 부른다 (권한 판정은 staff.html).
   *   q = ConsultChartLib.parseOpenQuery(location.search) 결과 {open:'consult', patient, draft}
   *   patient → consultClients/{id} 읽어 openPatient(chartNo, name) · 없으면 안내 + 검색
   *   draft   → consultLinkDrafts/{threadId} 읽어 신규 환자 폼 prefill · 없거나 7일 이상이면 안내 + 검색 (문서는 지우지 않음)
   */
  async function openFromLink(q) {
    q = q || {};
    if (!Lib) return { ok: false, reason: 'nolib' };
    injectStyle();
    if (!mount()) return { ok: false, reason: 'nomount' };
    var dbx = G('db');
    if (q.patient) {
      var c = null;
      try { var cs = dbx ? await dbx.collection('consultClients').doc(q.patient).get() : null; c = cs && cs.exists ? cs.data() : null; }
      catch (e) { console.warn('[consult] 환자 문서 읽기 실패:', e && e.message || e); }
      var cn = c ? String(c.chartNo || '').trim() : '', nm = c ? String(c.name || '').trim() : '';
      if (!c || (!cn && !nm)) { await openSearch('연결된 상담 차트 환자를 찾지 못했어요. 이름·차트번호로 검색해 주세요.'); return { ok: false, reason: 'missing' }; }
      await open({ chartNo: cn, name: nm });
      return { ok: true, kind: 'patient' };
    }
    if (q.draft) {
      var d = null;
      try { var ds = dbx ? await dbx.collection('consultLinkDrafts').doc(q.draft).get() : null; d = ds && ds.exists ? ds.data() : null; }
      catch (e) { console.warn('[consult] 신규 차트 초안 읽기 실패:', e && e.message || e); }
      var f = Lib.draftToForm(d, Date.now());
      if (!f.ok) {
        await openSearch(f.reason === 'stale' ? 'CRM 에서 넘어온 신규 차트 정보가 7일이 지나 자동 입력하지 않았어요. 직접 입력해 주세요.'
          : 'CRM 에서 넘어온 신규 차트 정보를 찾지 못했어요. 직접 입력해 주세요.');
        return { ok: false, reason: f.reason };
      }
      await openSearch('💬 CRM 문의 정보를 채웠어요. 차트번호를 넣고 확인 후 ‘새 방문 작성’을 눌러 주세요.');
      fillNewPatientForm(f);
      if ($('ccNewChart')) $('ccNewChart').focus();
      return { ok: true, kind: 'draft' };
    }
    await openSearch('');
    return { ok: true, kind: 'search' };
  }

  // ── D. 중앙 타임라인 ──────────────────────────────────────
  function syncFilterUi() {
    var sel = $('ccMonth');
    if (sel) {
      var months = Lib.monthsOf(S.visits);
      sel.innerHTML = '<option value="">전체 월</option>' + months.map(function (m) { return '<option value="' + m + '"' + (m === S.filter.month ? ' selected' : '') + '>' + m + '</option>'; }).join('');
    }
    var chips = document.querySelectorAll('#tab-consultChart .cc-fchip');
    for (var i = 0; i < chips.length; i++) chips[i].classList.toggle('on', chips[i].getAttribute('data-id') === S.filter.type);
  }
  function renderTimeline() {
    var el = $('ccTimeline');
    if (!el) return;
    syncFilterUi();
    var list = Lib.filterTimeline(S.visits, S.filter);
    if (!S.visits.length) { el.innerHTML = '<div class="empty">방문 기록 없음 — 우측에서 첫 방문을 저장하세요</div>'; return; }
    if (!list.length) { el.innerHTML = '<div class="empty">조건에 맞는 방문 없음</div>'; return; }
    el.innerHTML = list.map(cardHtml).join('');
  }
  function cardHtml(v) {
    var t = Lib.visitTypeOf(v);
    var c = v.consultSection || {};
    var orders = (c.confirmedOrders || []).filter(function (o) { return o && (o.procName || o.price); });
    var m = Lib.visitMoney(v);
    var note = Lib.visitNote(v);
    var tags = Lib.visitTags(v);
    var payB = m.status === 'paid' ? '<span class="cc-badge paid">수납완료</span>' : (m.status === 'waiting' ? '<span class="cc-badge waiting">수납대기</span>' : '');
    return '<div class="cc-card' + (v.id === S.currentId ? ' sel' : '') + '" data-act="pick" data-id="' + esc(v.id) + '">'
      + '<div class="cc-card-top"><b>' + esc(Lib.dateWithDay(v.date)) + '</b><span class="cc-muted">' + esc(Lib.visitDoctor(v)) + '</span>'
      + (t ? '<span class="cc-badge ' + t + '">' + Lib.VISIT_TYPES[t] + '</span>' : '')
      + (v.category ? '<span class="cc-badge">' + esc(v.category) + '</span>' : '') + payB + '</div>'
      + (v.chiefComplaint ? '<div class="cc-muted">주소: ' + esc(v.chiefComplaint) + '</div>' : '')
      + (note ? '<div class="cc-note">' + esc(note) + '</div>' : '')
      + (tags.length ? '<div>' + tags.map(function (x) { return '<span class="cc-chip">' + esc(x) + '</span>'; }).join('') + '</div>' : '')
      + orders.map(function (o) { return '<div class="cc-ol">· ' + esc(o.procName || '') + (Lib.orderQty(o) > 1 ? ' ×' + Lib.orderQty(o) : '') + ' — ' + Lib.won(o.price) + '원</div>'; }).join('')
      + (orders.length || v.payment ? '<div class="cc-money">합계 ' + Lib.won(m.subtotal) + ' / 할인 ' + Lib.won(m.discount) + ' / 예약금 ' + Lib.won(m.deposit) + ' / 수납 ' + Lib.won(m.paid) + ' / 미수 ' + Lib.won(m.unpaid) + '</div>' : '')
      + '<div class="cc-card-btns"><button type="button" class="cc-btn" data-act="copyVisit" data-id="' + esc(v.id) + '">📋 복사</button><button type="button" class="cc-btn" data-act="pick" data-id="' + esc(v.id) + '">✏️ 수정</button></div>'
      + '</div>';
  }

  // ── E. 우측 오늘 입력 ─────────────────────────────────────
  function newVisitDraft() {
    var u = G('currentUser') || {};
    var p = S.patient || {};
    S.draft = Lib.newDraft({ chartNo: p.chartNo, patientName: p.patientName, date: Lib.ymd(new Date()),
      doctorName: Lib.defaultDoctorName(u), doctorId: (Lib.defaultDoctorName(u) && u.role !== 'shared') ? (u.id || '') : '', visitType: S.visits.length ? 'revisit' : 'first' });
    S.currentId = null;
    S.dirty = false;
    S.openedAt = new Date();
    renderInput();
  }
  function loadVisitDraft(v) {
    var d = clone(v);
    d.visitType = Lib.visitTypeOf(v) || 'revisit';
    d.category = v.category || '';
    d.chiefComplaint = v.chiefComplaint || '';
    d.doctorName = v.doctorName || '';
    d.consultantName = v.consultantName || '';
    d.payment = Object.assign({ discount: 0, deposit: 0, status: '' }, v.payment || {});
    d.consultSection = Object.assign({ consultNote: '', confirmedOrders: [], extraMemo: '' }, d.consultSection || {});
    d.doctorSection = Object.assign({ diagnosis: [] }, d.doctorSection || {});
    d.staffSection = Object.assign({ photos: [], prepCards: [], generalMemo: '' }, d.staffSection || {});
    delete d.id; delete d._followups;
    S.draft = d;
    S.currentId = v.id;
    S.dirty = false;
    S.openedAt = null;
    renderInput();
  }
  function opt(v, label, cur) { return '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(label) + '</option>'; }
  function renderInput() {
    var el = $('ccInput');
    var d = S.draft;
    if (!el || !d) return;
    var canD = can('doctor'), canC = can('consult');
    var when = S.openedAt ? Lib.hm(S.openedAt) : '';
    var canSt = can('staff');
    if (S.staffOpen == null) { var mr = ''; try { mr = G('_chartMyRole')(); } catch (_) { mr = ''; } S.staffOpen = mr === 'staff'; }
    var ar = S.activeRole || 'doctor';
    function lock(ok, txt) { return ok ? '' : ' <span class="cc-lock">🔒 ' + (txt || '읽기 전용') + '</span>'; }
    var h = '';
    // ── 슬림 바 1줄: 날짜 (요일 시각) · 🩺 원장 | 💬 실장 | 🧑‍⚕️ 스텝 · 미저장/저장됨 · 수납
    h += '<div class="cc-slim"><div class="cc-slim1 cc-ihead"><input type="date" id="ccDate" value="' + esc(d.date || '') + '" aria-label="방문일"><span class="day" id="ccDay">' + esc(Lib.dateWithDay(d.date).slice(10)) + ' ' + esc(when) + '</span>'
      + '<div class="cc-rolenav" id="ccRoleNav" role="group" aria-label="역할 창">'
      + '<button type="button" data-act="roleJump" data-id="doctor"' + (ar === 'doctor' ? ' class="on"' : '') + '>🩺 원장' + (canD ? '' : ' 🔒') + '</button>'
      + '<button type="button" data-act="roleJump" data-id="consult"' + (ar === 'consult' ? ' class="on"' : '') + '>💬 실장' + (canC ? '' : ' 🔒') + '</button>'
      + '<button type="button" data-act="roleJump" data-id="staff"' + (ar === 'staff' ? ' class="on"' : '') + '>🧑‍⚕️ 스텝' + (canSt ? '' : ' 🔒') + '</button>'
      + '</div><span style="flex:1"></span>' + (S.currentId ? '' : '<span class="cc-lock">새 방문</span>') + '<span id="ccSaveBadge"></span><span id="ccPayBadge"></span></div>';
    // ── 슬림 바 2줄: 방문유형 · 구분 (인라인)
    h += '<div class="cc-slim2">'
      + '<label for="ccVType">방문유형</label><select id="ccVType" class="cc-in">' + opt('first', '초진', d.visitType) + opt('revisit', '재진', d.visitType) + '</select>'
      + '<label for="ccCat">구분</label><select id="ccCat" class="cc-in">' + opt('', '선택', d.category) + Lib.CATEGORIES.map(function (c) { return opt(c, c, d.category); }).join('') + '</select>'
      + '</div></div>';
    h += '<div class="cc-edit-body" id="ccEditBody">';
    // ① 🩺 원장 창 — 담당의 · 주소증(2열) · 진단 태그 1줄 · 원장 메모(86px)
    h += '<section class="cc-role doctor" id="ccRoleDoctor" data-role="doctor"><div class="cc-role-h">🩺 원장 <span class="cc-muted">진료 확인 · 진단 · 메모</span>' + lock(canD, '원장만') + '</div>';
    h += '<div class="cc-grid2" style="grid-template-columns:minmax(0,2fr) minmax(0,3fr);margin-bottom:6px">'
      + '<div><label class="cc-lbl" for="ccDoc">담당의</label><select id="ccDoc" class="cc-in">' + opt('', '선택', d.doctorName || '')
      + Lib.doctorOptions(d.doctorName).map(function (n) { return opt(n, n, d.doctorName || ''); }).join('') + '</select></div>'
      + '<div><label class="cc-lbl" for="ccCC">주소증</label><input id="ccCC" class="cc-in" value="' + esc(d.chiefComplaint || '') + '" placeholder="예: 입술 오돌토돌" autocomplete="off"></div></div>';
    h += '<div class="cc-field"><label class="cc-lbl">진단 태그' + lock(canD, '원장만') + '</label><div class="cc-tagrow"><span id="ccTags"></span>'
      + (canD ? '<input id="ccTagIn" class="cc-in" placeholder="태그 입력 후 Enter" autocomplete="off"><button type="button" class="cc-btn gh" style="padding:.2rem .5rem" data-act="tagAdd">추가</button>' : '')
      + '</div></div>';
    h += '<div class="cc-field" style="margin-bottom:0"><label class="cc-lbl" for="ccDocMemo">원장 메모 (진료 확인·지시)' + lock(canD, '원장만') + '</label>'
      + '<textarea id="ccDocMemo" class="cc-in" rows="4" placeholder="진료 확인 · 시술 지시"' + (canD ? '' : ' readonly') + '>' + esc((d.doctorSection && d.doctorSection.freeNote) || '') + '</textarea></div>';
    h += '</section>';
    // ② 💬 실장 창 — 상담자 · 상담 노트(66px) · 오더 칩 · 오더 검색 · 합계 요약
    h += '<section class="cc-role consult" id="ccRoleConsult" data-role="consult"><div class="cc-role-h">💬 실장 <span class="cc-muted">상담 · 오더 · 금액</span>' + lock(canC) + '</div>';
    h += '<div class="cc-field"><label class="cc-lbl" for="ccCons">상담자</label><input id="ccCons" class="cc-in" value="' + esc(d.consultantName || '') + '" autocomplete="off"></div>';
    h += '<div class="cc-field"><label class="cc-lbl" for="ccNote">상담·지시 노트' + lock(canC) + '</label>'
      + '<textarea id="ccNote" class="cc-in" rows="3" placeholder="# 마취연고&#10;1 14 > Jx.&#10;> 비용x"' + (canC ? '' : ' readonly') + '>' + esc((d.consultSection && d.consultSection.consultNote) || '') + '</textarea></div>';
    h += '<div class="cc-field" style="margin-bottom:0"><label class="cc-lbl">오더 <span class="cc-lock" style="font-weight:400">📦 세트 ＋ 또는 수가표 검색</span>' + (canC ? '' : ' <span class="cc-lock">🔒 읽기 전용</span>') + '</label>'
      + '<div id="ccOrders"></div>'
      + (canC ? '<input type="search" id="ccOrderQ" class="cc-in" style="margin-top:4px" placeholder="🔍 수가표 검색 (시술명·분류·코드)" autocomplete="off"><div id="ccOrderRes" class="cc-oresults"></div>' : '')
      + '</div>';
    h += '<div class="cc-paysum"><span>합계 <b id="ccSub">0</b></span><span>잔금 <b id="ccDue">0</b></span></div><div class="cc-paysum sub" style="border:0;margin:0;padding:0"><span id="ccTaxLine" class="sub"></span></div>';
    h += '</section>';
    // ③ 🧑‍⚕️ 스텝 창 — 기본 접힘 1줄 헤더(스텝 계정은 펼침). 내용은 늘 DOM 에 있어 absorbInputs 가 그대로 읽는다
    var so = !!S.staffOpen;
    h += '<section class="cc-role staff' + (so ? '' : ' fold') + '" id="ccRoleStaff" data-role="staff">'
      + '<button type="button" class="cc-role-h" data-act="staffToggle" aria-expanded="' + (so ? 'true' : 'false') + '" aria-controls="ccStaffBody">🧑‍⚕️ 스텝 <span class="cc-muted">시술 준비 · 진행 · 메모</span>' + lock(canSt) + '<span style="flex:1"></span><span class="cc-muted">' + (so ? '접기 ▴' : '펼치기 ▾') + '</span></button>'
      + '<div id="ccStaffBody"' + (so ? '' : ' style="display:none"') + '><div id="ccPrep"></div>'
      + '<div class="cc-field" style="margin:6px 0 0"><label class="cc-lbl" for="ccStaffMemo">스텝 메모' + lock(canSt) + '</label>'
      + '<textarea id="ccStaffMemo" class="cc-in" rows="2" placeholder="준비·진행 관련 메모"' + (canSt ? '' : ' readonly') + '>' + esc((d.staffSection && d.staffSection.generalMemo) || '') + '</textarea></div></div>'
      + '</section>';
    h += '</div>';
    // ── 하단 바: (1줄) 합계 · 잔금 + 할인·예약금 ▾ → 가격 확인(있을 때만) → (2줄) 저장(Primary 하나) · 베가스 복사 · 수납대기 · 수납완료 토글
    var pay = d.payment || {};
    var adj = !!S.payAdjOpen, paid = pay.status === 'paid';
    h += '<div class="cc-stickybar" id="ccStickyBar"><div class="cc-barsum"><span>합계 <b id="ccBarSub">0</b></span><span>잔금 <b id="ccBarDue">0</b></span><span class="sp"></span>'
      + '<button type="button" class="cc-adjbtn" data-act="payAdjToggle" aria-expanded="' + (adj ? 'true' : 'false') + '" aria-controls="ccPayAdj" id="ccAdjBtn">할인 · 예약금 ' + (adj ? '▴' : '▾') + '</button></div>'
      + '<div class="cc-payadj" id="ccPayAdj"' + (adj ? '' : ' style="display:none"') + '>'
      + '<label for="ccDisc">할인 <input id="ccDisc" inputmode="numeric" value="' + Lib.won(pay.discount || 0) + '"' + (canD || canC ? '' : ' readonly') + '></label>'
      + '<label for="ccDep">예약금 <input id="ccDep" inputmode="numeric" value="' + Lib.won(pay.deposit || 0) + '"' + (canD || canC ? '' : ' readonly') + '></label></div>'
      + '<div class="cc-pend" id="ccPendLine" style="display:none"></div>'
      + '<div class="cc-actions">'
      + '<button type="button" class="cc-btn pri" data-act="save">💾 저장</button>'
      + '<button type="button" class="cc-btn ol" data-act="copyDraft">📋 베가스 복사</button>'
      + '<button type="button" class="cc-btn gh" data-act="payWaiting">⏳ 수납대기</button>'
      + '<button type="button" class="cc-btn tg' + (paid ? ' on' : '') + '" data-act="payPaid" id="ccPaidBtn" aria-pressed="' + (paid ? 'true' : 'false') + '">' + (paid ? '✅ 수납완료' : '☐ 수납완료') + '</button>'
      + '</div>'
      + '<div class="cc-hint">수납 결제는 베가스에서 합니다 · 수납완료 = 베가스 수납 확인 표시</div></div>';
    el.innerHTML = h;
    // 세트 레일: 매번 새 mount 로 갈아 끼운다(render 가 el 에 리스너를 붙이므로 같은 요소 재사용 금지)
    var rail = $('ccSetsRail');
    if (rail) rail.innerHTML = ((canC || canD) && window.ConsultSetsTab) ? '<div id="ccSetsMount"></div>' : '';
    if ($('ccSetsMount')) window.ConsultSetsTab.render($('ccSetsMount'), setsHost());
    renderTags(); renderOrders(); renderBadges(); renderPrep();
  }
  // 스텝 창: 확정 오더 → 준비 카드(저장 때 _reconcilePrepCards) 상태 목록. 준비 완료·재고 차감은 기존 엔진 화면(chartingEdit 스텝 탭)을 그대로 연다
  function renderPrep() {
    var el = $('ccPrep'); if (!el || !S.draft) return;
    var cards = (S.draft.staffSection && S.draft.staffSection.prepCards) || [];
    var sm = Lib.prepSummary(cards);
    var h = '';
    if (!cards.length) {
      h += '<div class="cc-muted" style="padding:.2rem 0">' + (orders().length ? '오더를 저장하면 준비 카드가 만들어져요.' : '확정 오더가 없어요. 실장 창에서 오더를 넣고 저장하면 준비 카드가 생겨요.') + '</div>';
    } else {
      h += '<div class="cc-muted" style="margin-bottom:4px">준비 카드 ' + sm.total + '건 · 대기 ' + sm.waiting + ' · 준비중 ' + sm.preparing + ' · 준비완료 ' + sm.prepared + ' · 시술완료 ' + sm.done + '</div>';
      h += cards.map(function (c) {
        var st = Lib.PREP_LABEL[c.status] ? c.status : 'waiting';
        return '<div class="cc-prow"><span class="nm">' + esc(c.procName || c.name || '(시술)') + '</span><span class="cc-badge prep-' + st + '">' + Lib.PREP_LABEL[st] + '</span></div>';
      }).join('');
    }
    var canOpen = !!(S.currentId && G('chartingOpenEdit'));
    h += '<button type="button" class="cc-btn" style="width:100%;margin-top:6px" data-act="openPrep"' + (canOpen ? '' : ' disabled') + '>🧰 준비 카드 열기 (준비 완료 · 재고 차감)</button>';
    if (!S.currentId) h += '<div class="cc-muted" style="margin-top:2px">새 방문은 먼저 💾 저장해야 준비 카드를 열 수 있어요.</div>';
    el.innerHTML = h;
  }
  async function openPrep() {
    if (!S.currentId) { toast('먼저 💾 저장해 주세요'); return; }
    if (S.dirty && !(await ask('저장하지 않은 입력이 있어요. 저장하지 않고 준비 카드를 열까요?'))) return;
    S.dirty = false;   // 돌아올 때 open() 이 방문을 다시 읽어 준비 상태(차감 결과)를 반영하게 — 예전 draft 로 prepCards 를 덮지 않도록
    var fn = G('chartingOpenEdit'); if (!fn) return;
    await fn(S.currentId, null, { backTo: 'consultChart' });
    var st = G('chartingSetTab'); if (st) st('staff');
  }
  function renderTags() {
    var el = $('ccTags'); if (!el) return;
    var canD = can('doctor');
    var list = (S.draft.doctorSection && S.draft.doctorSection.diagnosis) || [];
    el.innerHTML = list.length ? list.map(function (x, i) {
      return '<span class="cc-chip">' + esc(x.tag) + (x.detail ? '(' + esc(x.detail) + ')' : '') + (canD ? ' <button type="button" class="cc-x" style="padding:0;font-size:.75rem;min-height:0;min-width:0" data-act="tagDel" data-id="' + i + '">×</button>' : '') + '</span>';
    }).join('') : '<span class="cc-muted">태그 없음</span>';
  }
  function orders() { return (S.draft.consultSection.confirmedOrders = S.draft.consultSection.confirmedOrders || []); }
  function renderOrders() {
    var el = $('ccOrders'); if (!el) return;
    var canC = can('consult');
    var list = orders();
    el.innerHTML = list.length ? list.map(function (o) {
      var q = Lib.orderQty(o), unit = Lib.orderUnitPrice(o), pend = Lib.isPricePending(o);
      var vis = internalVisibility(o);
      return '<div class="cc-orow"><span class="nm">' + esc(o.procName || '(이름 없음)') + (vis ? '<span class="cc-tag-int" title="홈페이지 비노출 내부 오더">' + vis + '</span>' : '')
        + (o.vatIncluded === false ? '<span class="cc-tag-int">비과세</span>' : '') + (pend ? ' <span class="cc-badge pend">가격 확인</span>' : '') + '</span>'
        + '<div class="ctl"><span class="cc-qty"><button type="button" data-act="qtyDec" data-id="' + esc(o.orderId) + '"' + (canC ? '' : ' disabled') + '>−</button><span>' + q + '</span><button type="button" data-act="qtyInc" data-id="' + esc(o.orderId) + '"' + (canC ? '' : ' disabled') + '>＋</button></span>'
        + '<input class="cc-unit" data-unit="' + esc(o.orderId) + '" inputmode="numeric" value="' + (pend ? '' : Lib.won(unit)) + '"' + (pend ? ' placeholder="가격 확인"' : '') + ' aria-label="단가"' + (canC ? '' : ' readonly') + '>'
        + '<span class="cc-amt" data-amt="' + esc(o.orderId) + '">' + (pend ? '—' : Lib.won(o.price) + '원') + '</span>'
        + (canC ? '<button type="button" class="cc-x" title="삭제" data-act="orderDel" data-id="' + esc(o.orderId) + '">×</button>' : '') + '</div></div>';
    }).join('') : '<div class="cc-muted" style="padding:.3rem 0">오더 없음</div>';
    renderMoney();
  }
  /** 세트 트리(treatmentSets)에서 온 내부 오더면 '원내' / '숨김' — 오더 필드는 늘리지 않고 패널이 읽어 둔 문서로만 판정 */
  function internalVisibility(o) {
    if (!o || !o.sourceSetId) return '';
    var st = window.ConsultSetsTab && window.ConsultSetsTab._state;
    var list = (st && st.ts) || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === o.sourceSetId) return list[i].visibility === '원내만' ? '원내' : (list[i].visibility === '숨김' ? '숨김' : '');
    return '';
  }
  function currentCalc() {
    var p = S.draft.payment || {};
    return Lib.computePayment(orders(), { discount: p.discount, deposit: p.deposit });
  }
  function renderMoney() {
    var c = currentCalc();
    if ($('ccSub')) $('ccSub').textContent = Lib.won(c.subtotal) + '원';
    if ($('ccDue')) $('ccDue').textContent = Lib.won(c.amountDue) + '원';
    if ($('ccBarSub')) $('ccBarSub').textContent = Lib.won(c.subtotal) + '원';
    if ($('ccBarDue')) $('ccBarDue').textContent = Lib.won(c.amountDue) + '원';
    if ($('ccTaxLine')) $('ccTaxLine').textContent = '과세 ' + Lib.won(c.taxable) + ' (부가세 참고 ' + Lib.won(c.vat) + ') · 비과세 ' + Lib.won(c.nonTaxable);
    var pl = $('ccPendLine');
    if (pl) { pl.style.display = c.pendingCount ? '' : 'none'; pl.textContent = c.pendingCount ? '⚠ 가격 확인 필요 ' + c.pendingCount + '건 — 합계에서 빠져 있어요. 단가를 입력해야 저장됩니다.' : ''; }
    var ab = $('ccAdjBtn'), p = (S.draft && S.draft.payment) || {};
    if (ab) {
      var parts = [];
      if (Lib.toInt(p.discount)) parts.push('할인 ' + Lib.won(p.discount));
      if (Lib.toInt(p.deposit)) parts.push('예약금 ' + Lib.won(p.deposit));
      ab.textContent = (parts.length ? parts.join(' · ') : '할인 · 예약금') + ' ' + (S.payAdjOpen ? '▴' : '▾');
    }
  }
  // 📦 세트 → 오더·노트·진단 (Phase 2 · ConsultSetsLib.setToOrders — orderFromProc 와 같은 형식, 단가 미입력은 pricePending)
  function setsHost() {
    return {
      canOrder: can('consult'), canEdit: can('doctor') || can('consult'),
      applySet: applySet, applyOrder: applyTreatmentOrder, procs: function () { return G('_procCache') || []; }, displayName: procName,
      by: by, toast: toast, ask: ask
    };
  }
  /** 📦 수가표 내부 오더(treatmentSets) 1건 → 오더 1건 (노트·진단 없음 · 단가 없으면 pricePending → 저장 전 확인) */
  function applyTreatmentOrder(ts) {
    var SLib = window.ConsultSetsLib;
    if (!SLib || !S.draft || !can('consult') || !ts) return;
    absorbInputs();
    var o = SLib.orderFromTreatmentSet(ts, G('_uid')());
    orders().push(o);
    renderOrders(); markDirty();
    toast('📦 ' + o.procName + ' · 추가' + (o.pricePending ? ' (가격 확인)' : ''));
  }
  function applySet(set) {
    var SLib = window.ConsultSetsLib;
    if (!SLib || !S.draft || !can('consult')) return;
    absorbInputs();
    var r = SLib.setToOrders(set, { newId: G('_uid'), procs: G('_procCache') || [], displayName: procName });
    r.orders.forEach(function (o) { orders().push(o); });
    if (r.texts.length) {
      // 텍스트 항목 → 마지막으로 쓰던 창(원장·스텝 메모), 기본은 실장 상담 노트
      var ar = S.activeRole, d = S.draft;
      if (ar === 'doctor' && d.doctorSection && can('doctor')) {
        d.doctorSection.freeNote = SLib.appendNoteText(d.doctorSection.freeNote, r.texts);
        if ($('ccDocMemo')) $('ccDocMemo').value = d.doctorSection.freeNote;
      } else if (ar === 'staff' && d.staffSection && can('staff')) {
        d.staffSection.generalMemo = SLib.appendNoteText(d.staffSection.generalMemo, r.texts);
        if ($('ccStaffMemo')) $('ccStaffMemo').value = d.staffSection.generalMemo;
      } else {
        d.consultSection.consultNote = SLib.appendNoteText(d.consultSection.consultNote, r.texts);
        if ($('ccNote')) $('ccNote').value = d.consultSection.consultNote;
      }
    }
    if (r.tags.length && can('doctor')) {
      r.tags.forEach(function (tg) { S.draft.doctorSection.diagnosis = Lib.addDiagTag(S.draft.doctorSection.diagnosis, tg); });
      renderTags();
    }
    renderOrders(); markDirty();
    toast('📦 ' + (set.name || '세트') + ' · 오더 ' + r.orders.length + '건' + (r.pending ? ' (가격 확인 ' + r.pending + ')' : ''));
  }
  function renderBadges() {
    var sb = $('ccSaveBadge'), pb = $('ccPayBadge');
    if (sb) sb.innerHTML = S.dirty ? '<span class="cc-badge dirty">미저장</span>' : (S.currentId ? '<span class="cc-badge saved">저장됨</span>' : '');
    var st = S.draft && S.draft.payment && S.draft.payment.status;
    if (pb) pb.innerHTML = st === 'paid' ? '<span class="cc-badge paid">수납완료</span>' : (st === 'waiting' ? '<span class="cc-badge waiting">수납대기</span>' : '');
    var tb = $('ccPaidBtn');
    if (tb && tb.classList) { tb.classList.toggle('on', st === 'paid'); tb.textContent = st === 'paid' ? '✅ 수납완료' : '☐ 수납완료'; if (tb.setAttribute) tb.setAttribute('aria-pressed', st === 'paid' ? 'true' : 'false'); }
  }
  function setStaffOpen(on) {
    S.staffOpen = !!on;
    var b = $('ccStaffBody'), sec = $('ccRoleStaff');
    if (b) b.style.display = on ? '' : 'none';
    if (sec && sec.classList) sec.classList.toggle('fold', !on);
    var hb = sec && sec.querySelector ? sec.querySelector('[data-act=staffToggle]') : null;
    if (hb) { hb.setAttribute('aria-expanded', on ? 'true' : 'false'); var lb = hb.lastElementChild; if (lb) lb.textContent = on ? '접기 ▴' : '펼치기 ▾'; }
  }
  function syncRoleNav() {
    var bs = document.querySelectorAll('#ccRoleNav button');
    for (var i = 0; i < bs.length; i++) bs[i].classList.toggle('on', bs[i].getAttribute('data-id') === (S.activeRole || 'doctor'));
  }
  function markDirty() { if (!S.dirty) { S.dirty = true; renderBadges(); } }

  function renderOrderResults() {
    var el = $('ccOrderRes'), inp = $('ccOrderQ');
    if (!el || !inp) return;
    var q = inp.value.trim();
    if (!q) { el.innerHTML = ''; return; }
    var procs = G('_procCache') || [];
    if (!procs.length) { el.innerHTML = '<div class="cc-muted">수가표를 불러오는 중이거나 비어 있어요</div>'; return; }
    var res = Lib.searchProcs(procs, q, procName, 12);
    el.innerHTML = res.length ? res.map(function (p) {
      return '<button type="button" class="cc-ores" data-act="orderAdd" data-id="' + esc(p.procId) + '"><span>' + esc(procName(p)) + ' <span class="cc-muted">' + esc(p.category || '') + '</span></span><b>' + Lib.won(p.price) + '원</b></button>';
    }).join('') : '<div class="cc-muted">검색 결과 없음</div>';
  }
  function addOrder(procId) {
    var procs = G('_procCache') || [];
    var p = null;
    for (var i = 0; i < procs.length; i++) if (procs[i].procId === procId) { p = procs[i]; break; }
    if (!p) return;
    orders().push(Lib.orderFromProc(p, G('_uid')(), procName));
    if ($('ccOrderQ')) $('ccOrderQ').value = '';
    renderOrderResults();
    renderOrders();
    markDirty();
  }
  function changeQty(orderId, delta) {
    var list = orders();
    for (var i = 0; i < list.length; i++) if (list[i].orderId === orderId) list[i] = Lib.setOrderQty(list[i], Lib.orderQty(list[i]) + delta);
    renderOrders(); markDirty();
  }

  // 입력칸 → draft (입력칸은 다시 만들지 않는다)
  function absorbInputs(withTag) {
    var d = S.draft; if (!d) return;
    if ($('ccDate')) d.date = $('ccDate').value || d.date;
    if ($('ccVType')) { d.visitType = $('ccVType').value; d.doctorSection.visitType = d.visitType; }
    if ($('ccCat')) d.category = $('ccCat').value;
    if ($('ccDoc')) d.doctorName = $('ccDoc').value.trim();
    if ($('ccCons')) d.consultantName = $('ccCons').value.trim();
    if ($('ccCC')) d.chiefComplaint = $('ccCC').value;
    if ($('ccNote') && can('consult')) d.consultSection.consultNote = $('ccNote').value;
    if ($('ccDocMemo') && can('doctor')) d.doctorSection.freeNote = $('ccDocMemo').value;
    if ($('ccStaffMemo') && can('staff')) { d.staffSection = d.staffSection || {}; d.staffSection.generalMemo = $('ccStaffMemo').value; }
    d.payment = d.payment || {};
    if ($('ccDisc')) d.payment.discount = Lib.toInt($('ccDisc').value);
    if ($('ccDep')) d.payment.deposit = Lib.toInt($('ccDep').value);
    var tagIn = $('ccTagIn');
    if (withTag && tagIn && tagIn.value.trim() && can('doctor')) { d.doctorSection.diagnosis = Lib.addDiagTag(d.doctorSection.diagnosis, tagIn.value); tagIn.value = ''; renderTags(); }
  }

  // ── 저장 ─────────────────────────────────────────────────
  async function save(paymentStatus) {
    if (S.saving || !S.draft) return;
    var dbx = G('db');
    if (!dbx) return;
    absorbInputs(true);
    var d = S.draft;
    d.chartNo = (S.patient && S.patient.chartNo) || d.chartNo || '';
    d.patientName = (S.patient && S.patient.patientName) || d.patientName || '';
    if (!String(d.chartNo).trim() && !String(d.patientName).trim()) { alert('차트번호나 환자 이름 중 하나는 입력해주세요.'); return; }
    var canD = can('doctor'), canC = can('consult'), canSt = can('staff');
    if (S.currentId && paymentStatus !== undefined && !canD && !canC) { alert('수납 상태는 원장·상담 권한이 있어야 바꿀 수 있어요.'); return; }
    var pendN = Lib.computePayment(orders(), {}).pendingCount;
    if (pendN) { alert('가격 확인 필요 오더 ' + pendN + '건 — 단가를 입력한 뒤 저장해 주세요. (0원 매출로 저장되지 않게 막았어요)'); return; }
    var rec = G('_reconcilePrepCards');
    if (rec) rec(d);                         // 확정 오더 → 준비 카드(재고 엔진 연동)
    var comp = G('_chartComputeStatus');
    var status = comp ? comp(d) : (d.status || 'draft');
    var now = nowIso();
    var isNew = !S.currentId;
    var payload = Lib.buildVisitPayload(d, { isNew: isNew, canDoctor: canD, canConsult: canC, canStaff: canSt, status: status, now: now, by: by(), paymentStatus: paymentStatus });
    S.saving = true;
    try {
      if (isNew) {
        var ref = await dbx.collection('visits').add(payload);
        S.currentId = ref.id;
        if (d.appointmentId) {
          // 예약 → 방문 연결. 상담 차트 권한만 있는 직원은 appointments 쓰기 규칙(isBookingEditor)에 막힐 수 있다 — 방문 저장은 성공으로 둔다
          try { await dbx.collection('appointments').doc(d.appointmentId).update({ visitId: ref.id, updatedAt: now, updatedBy: by() }); }
          catch (e) { console.warn('[consult] 예약 visitId 기록 실패(무시):', e && e.message || e); }
        }
      } else {
        await dbx.collection('visits').doc(S.currentId).update(payload);
      }
      d.status = status;
      if (payload.payment) d.payment = payload.payment;
      if (payload.consultSection) d.consultSection = payload.consultSection;
      S.dirty = false;
      toast(paymentStatus === 'paid' ? '✅ 저장 · 수납완료' : (paymentStatus === 'waiting' ? '✅ 저장 · 수납대기' : '✅ 저장 완료'));
      var keepId = S.currentId;
      await loadPatientData();
      var v = null;
      for (var i = 0; i < S.visits.length; i++) if (S.visits[i].id === keepId) { v = S.visits[i]; break; }
      if (v) loadVisitDraft(v); else renderBadges();
      renderTimeline();
    } catch (e) {
      alert('저장 실패: ' + (e && e.message || e));
    } finally { S.saving = false; }
  }

  // ── 복사 ─────────────────────────────────────────────────
  function copyText(text) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
      document.body.appendChild(ta); ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (_) {}
      document.body.removeChild(ta);
      if (ok) toast('📋 복사됨'); else alert('복사하지 못했어요. 길게 눌러 직접 복사해 주세요.\n\n' + text);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { toast('📋 복사됨'); }, fallback);
    else fallback();
  }
  function draftCopyText() {
    absorbInputs();
    var d = S.draft;
    return Lib.buildVegasCopy(Object.assign({}, d, { payment: { discount: d.payment.discount, deposit: d.payment.deposit } }));
  }

  // ── 이벤트 ───────────────────────────────────────────────
  function setSeg(seg) {
    S.seg = seg;
    var g = $('ccGrid'); if (g) g.setAttribute('data-seg', seg);
    var bs = document.querySelectorAll('#ccSeg button');
    for (var i = 0; i < bs.length; i++) bs[i].classList.toggle('on', bs[i].getAttribute('data-id') === seg);
  }
  async function confirmDiscard() {
    if (!S.dirty) return true;
    return ask('저장하지 않은 입력이 있어요. 버리고 이동할까요?');
  }
  async function onClick(ev) {
    var t = ev.target.closest('[data-act]');
    if (!t || !t.closest('#consultChartBody')) return;
    var act = t.getAttribute('data-act'), id = t.getAttribute('data-id');
    if (act === 'copyVisit') ev.stopPropagation();
    switch (act) {
      case 'newPatientToggle':
        S.newOpen = !S.newOpen; $('ccNewPatient').style.display = S.newOpen ? '' : 'none';
        if (S.newOpen) $('ccNewChart').focus();
        break;
      case 'newPatientOpen':
        await newPatientFromForm();
        break;
      case 'phoneSearch': await searchByPhone(S.searchQ); break;
      case 'noticeClose': showNotice(''); break;
      case 'phoneSave': {
        var pi = $('ccPhoneIn');
        if (pi && await savePhone(pi.value)) { S.phoneOpen = false; renderTitle(); renderContext(); toast('📞 연락처 저장됨'); }
        break;
      }
      case 'openPatient':
        await openPatient(t.getAttribute('data-chart'), t.getAttribute('data-name'));
        break;
      case 'openQuery': {
        var q = S.searchQ.trim();
        if (/^\d+$/.test(q)) await openPatient(q, ''); else await openPatient('', q);
        break;
      }
      case 'back':
        if (!(await confirmDiscard())) return;
        S.dirty = false; showView('search');
        loadRecent();
        break;
      case 'newVisit':
        if (!(await confirmDiscard())) return;
        newVisitDraft(); renderTimeline(); renderContext(); setSeg('input');
        break;
      case 'refresh':
        if (!(await confirmDiscard())) return;
        await loadPatientData();
        if (S.currentId) { var cur = findVisit(S.currentId); if (cur) loadVisitDraft(cur); else newVisitDraft(); }
        break;
      case 'seg': setSeg(id); break;
      case 'roleJump': {
        S.activeRole = id;
        if (id === 'staff' && !S.staffOpen) setStaffOpen(true);
        syncRoleNav();
        var rs = $({ doctor: 'ccRoleDoctor', consult: 'ccRoleConsult', staff: 'ccRoleStaff' }[id]); if (rs && rs.scrollIntoView) rs.scrollIntoView({ behavior: 'smooth', block: 'start' }); break;
      }
      case 'staffToggle': setStaffOpen(!S.staffOpen); break;
      case 'payAdjToggle': {
        S.payAdjOpen = !S.payAdjOpen;
        var pa = $('ccPayAdj'); if (pa) pa.style.display = S.payAdjOpen ? '' : 'none';
        if (t.setAttribute) t.setAttribute('aria-expanded', S.payAdjOpen ? 'true' : 'false');
        renderMoney();
        if (S.payAdjOpen && $('ccDisc') && $('ccDisc').focus) $('ccDisc').focus();
        break;
      }
      case 'ctxRow': S.ctxOpen = S.ctxOpen || {}; S.ctxOpen[id] = !S.ctxOpen[id]; renderContext(); break;
      case 'ctxCC': {
        setSeg('input');
        var ccIn = $('ccCC');
        if (ccIn) { if (ccIn.scrollIntoView) ccIn.scrollIntoView({ behavior: 'smooth', block: 'center' }); if (ccIn.focus) ccIn.focus(); }
        break;
      }
      case 'cautionOpen':
        S.cautionOpen = !S.cautionOpen; renderContext();
        if (S.cautionOpen && $('ccCautionIn') && $('ccCautionIn').focus) $('ccCautionIn').focus();
        break;
      case 'phoneEdit':
        S.phoneOpen = !S.phoneOpen; renderTitle(); renderContext(); setSeg('context');
        if (S.phoneOpen && $('ccPhoneIn') && $('ccPhoneIn').focus) $('ccPhoneIn').focus();
        break;
      case 'openPrep': await openPrep(); break;
      case 'ftype': S.filter.type = id; renderTimeline(); break;
      case 'pick': {
        if (id === S.currentId) { setSeg('input'); break; }
        if (!(await confirmDiscard())) return;
        var v = findVisit(id);
        if (v) { loadVisitDraft(v); renderTimeline(); renderContext(); setSeg('input'); }
        break;
      }
      case 'copyVisit': { var cv = findVisit(id); if (cv) copyText(Lib.buildVegasCopy(cv)); break; }
      case 'copyDraft': copyText(draftCopyText()); break;
      case 'save': await save(undefined); break;
      case 'payWaiting': await save('waiting'); break;
      case 'payPaid': await save('paid'); break;
      case 'tagAdd': {
        var ti = $('ccTagIn'); if (!ti || !ti.value.trim()) break;
        S.draft.doctorSection.diagnosis = Lib.addDiagTag(S.draft.doctorSection.diagnosis, ti.value);
        ti.value = ''; renderTags(); markDirty(); break;
      }
      case 'tagDel':
        S.draft.doctorSection.diagnosis.splice(Number(id), 1); renderTags(); markDirty(); break;
      case 'orderAdd': addOrder(id); break;
      case 'orderDel': {
        var l = orders();
        for (var i = 0; i < l.length; i++) if (l[i].orderId === id) { l.splice(i, 1); break; }
        renderOrders(); markDirty(); break;
      }
      case 'qtyInc': changeQty(id, 1); break;
      case 'qtyDec': changeQty(id, -1); break;
      case 'cautionAdd': {
        var ci = $('ccCautionIn'); var text = ci ? ci.value.trim() : '';
        if (!text) break;
        var base = ctxBase(); base.text = text;
        S.cautionOpen = false;
        if (await clientOp(function (doc) { return Lib.addCaution(doc, base); })) toast('⚠️ 주의 추가됨');
        else { S.cautionOpen = true; renderContext(); }
        break;
      }
      case 'cautionOff':
        if (!(await ask('이 주의사항을 해제할까요? (기록은 남아요)'))) return;
        await clientOp(function (doc) { return Lib.deactivateCaution(doc, id, ctxBase()); });
        break;
      case 'memoAdd': {
        var mi = $('ccMemoIn'); var mt = mi ? mi.value.trim() : '';
        if (!mt) break;
        var mb = ctxBase(); mb.text = mt; mb.role = G('_chartMyRole')();
        await clientOp(function (doc) { return Lib.addMemo(doc, mb); });
        break;
      }
      case 'memoPin': await clientOp(function (doc) { return Lib.toggleMemoPin(doc, id, ctxBase()); }); break;
      case 'memoDel':
        if (!(await ask('이 메모를 삭제할까요?'))) return;
        await clientOp(function (doc) { return Lib.removeMemo(doc, id, ctxBase()); });
        break;
    }
  }
  function findVisit(id) {
    for (var i = 0; i < S.visits.length; i++) if (S.visits[i].id === id) return S.visits[i];
    return null;
  }
  function onInput(ev) {
    var t = ev.target, id = t.id;
    if (id === 'ccSearch') { S.searchQ = t.value; renderPatientList(); return; }
    if (id === 'ccTlQ') { S.filter.q = t.value; renderTimeline(); return; }
    if (id === 'ccOrderQ') { renderOrderResults(); return; }
    if (!S.draft || !t.closest('#ccInput')) return;
    if (id === 'ccCC') { S.draft.chiefComplaint = t.value; var pv = $('ccCCPreview'); if (pv) pv.textContent = t.value || ''; }
    if (id === 'ccDisc' || id === 'ccDep') {
      S.draft.payment = S.draft.payment || {};
      S.draft.payment[id === 'ccDisc' ? 'discount' : 'deposit'] = Lib.toInt(t.value);
      renderMoney();
    }
    if (id === 'ccTagIn' || id === 'ccOrderQ') return;
    markDirty();
  }
  function onChange(ev) {
    var t = ev.target;
    if (t.id === 'ccMonth') { S.filter.month = t.value; renderTimeline(); return; }
    if (t.id === 'ccDate' && $('ccDay')) { $('ccDay').textContent = Lib.dateWithDay(t.value).slice(10); }
    if (t.id === 'ccDisc' || t.id === 'ccDep') t.value = Lib.won(Lib.toInt(t.value));
    var unitId = t.getAttribute && t.getAttribute('data-unit');
    if (unitId) {
      var l = orders();
      for (var i = 0; i < l.length; i++) if (l[i].orderId === unitId) l[i] = Lib.setOrderUnitPrice(l[i], t.value);
      renderOrders(); markDirty(); return;
    }
    if (t.closest && t.closest('#ccInput') && t.id !== 'ccOrderQ' && t.id !== 'ccTagIn') { absorbInputs(); markDirty(); }
  }
  function onKey(ev) {
    if (ev.key === 'Escape' && !ev.isComposing) {
      var eid = ev.target && ev.target.id;
      if (eid === 'ccCautionIn') { S.cautionOpen = false; renderContext(); }
      else if (eid === 'ccPhoneIn') { S.phoneOpen = false; renderTitle(); renderContext(); }
      return;
    }
    if (ev.key !== 'Enter' || ev.isComposing) return;
    var id = ev.target.id;
    if (id === 'ccTagIn') { ev.preventDefault(); var b = document.querySelector('#ccInput [data-act=tagAdd]'); if (b) b.click(); }
    else if (id === 'ccCautionIn') { ev.preventDefault(); var c = document.querySelector('#ccCtx [data-act=cautionAdd]'); if (c) c.click(); }
    else if (id === 'ccNewChart' || id === 'ccNewName' || id === 'ccNewPhone' || id === 'ccNewChannel') { ev.preventDefault(); newPatientFromForm(); }
    else if (id === 'ccPhoneIn') { ev.preventDefault(); var pb = document.querySelector('#ccCtx [data-act=phoneSave]'); if (pb) pb.click(); }
    else if (id === 'ccSearch' && Lib.isPhoneQuery(S.searchQ)) { ev.preventDefault(); searchByPhone(S.searchQ); }
    else if (id === 'ccOrderQ') {
      ev.preventDefault();
      var first = document.querySelector('#ccOrderRes [data-act=orderAdd]');
      if (first) first.click();
    }
  }

  // ── 진입 ─────────────────────────────────────────────────
  /** 예약판에서 연 경우: 새 방문 초안일 때만 예약 문서를 한 번 읽어 채운다 */
  async function prefillFromAppointment(apptId) {
    var dbx = G('db');
    if (!dbx || !apptId || S.currentId || S.dirty || !S.draft) return;
    var ap = null;
    try {
      var asnap = await dbx.collection('appointments').doc(apptId).get();
      if (asnap.exists) ap = Object.assign({}, asnap.data(), { id: asnap.id });
    } catch (e) { console.warn('[consult] 예약 읽기 실패(프리필 생략):', e && e.message || e); }
    if (!ap || S.currentId || S.dirty || !S.draft) return;
    var BL = G('BookingLib');
    Lib.applyAppointmentPrefill(S.draft, ap, { inferCategory: BL && BL.inferCategory ? function (t, tr) { return BL.inferCategory(t, tr); } : null });
    renderInput();
  }
  async function open(opts) {
    opts = opts || {};
    if (!Lib) return;
    injectStyle();
    if (!mount()) return;
    var ef = G('ensureFeeData');
    if (ef) Promise.resolve().then(ef).catch(function (e) { console.warn('수가표 로드 실패:', e && e.message || e); });
    if (opts.chartNo || opts.name) {
      await openPatient(String(opts.chartNo || ''), String(opts.name || ''), { seg: 'input', keepType: true });
      // 🗂 데스크 현황판: 접수 때 만든(또는 연결한) 오늘 방문이 있으면 새 초안 대신 그 방문을 연다 — 같은 날 방문 중복 방지
      if (opts.visitId && !S.dirty) {
        var vcur = findVisit(String(opts.visitId));
        if (vcur) { loadVisitDraft(vcur); renderTimeline(); return; }
      }
      if (opts.appointmentId) await prefillFromAppointment(String(opts.appointmentId));
      return;
    }
    if (S.view === 'chart' && S.patient) {
      showView('chart');
      if (!S.dirty) {
        await loadPatientData();
        if (S.currentId) { var cur = findVisit(S.currentId); if (cur) loadVisitDraft(cur); }
      }
      return;
    }
    showView('search');
    if ($('ccSearch')) $('ccSearch').value = S.searchQ;
    await loadRecent();
  }

  window.ConsultChartTab = {
    open: open,
    openPatient: openPatient,
    openFromLink: openFromLink,
    _newPatientFromForm: newPatientFromForm,   // 테스트 하네스용
    _openPrep: openPrep,                        // 테스트 하네스용 (스텝 창 → 준비 카드)
    _state: S
  };
})();
