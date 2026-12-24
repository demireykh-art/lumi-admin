/* ===========================================================
   consult-board-tab.js — 통합앱 「🗂 데스크 현황판」 화면 (2026-12-22 · 상담 차트 Phase 2 1/2)
   -----------------------------------------------------------
   순수 로직은 consult-board-lib.js (window.ConsultBoardLib). staff.html 은 홈 행·#tab-consultBoard 마운트·라우터·스크립트 태그만.

   · 읽기: appointments(date == 오늘 KST, 예약판과 같은 문서) + visits(date == 오늘) 실시간 구독 — 탭이 안 보이면 구독을 끊는다.
   · 쓰기(전부 기존 컬렉션 · 추가 필드만):
       접수   = appointments.status 'arrived' + visitId/history · visits 1건 생성(결정적 ID desk_YYYYMMDD_c차트번호) 또는 연결 — 트랜잭션
       진행   = visits.deskStatus(waiting|consulting|anesthesia|procedure) · arrivedAt · deskUpdatedAt/By
       수납   = visits.payment(상담 차트와 같은 applyPaymentStatus) — 원장·상담 권한일 때만
   · 권한: 보기·진행 전환 = 예약판 편집 권한(bizAdmins·adminHigh·crmAccess — 규칙 isBookingEditor 와 같은 대상).
           수납 전환 = 위 + _chartCanEdit('doctor'|'consult'). 권한 확대 없음.
   · 개인정보: 이름·차트번호·담당·시간·시술·예약 메모·phoneMasked 만. 원번호(phone)·주민번호 표시 없음.
   · 🔔 대기 경과 알림 카드(2026-12-24 · 베가스 01): 3단 보드 위 #cbAlerts — 계산은 desk-alerts-lib.js(window.DeskAlertsLib).
       한 줄 요약(장소 보라·경과 분 빨강·시각·[차트]) → ▸ 누르면 4px 강조선 3행(환자/시술/입실 정보). 긴급·주의·정보 순, 기본 5건 + 더 보기,
       피드 전체 접기(localStorage lumi_cb_alerts_v1). 30초마다 다시 계산(쓰기 없음).
   =========================================================== */
(function () {
  'use strict';
  if (window.ConsultBoardTab) return;
  var Lib = window.ConsultBoardLib;
  var AL = window.DeskAlertsLib || null;
  var ALERT_LS = 'lumi_cb_alerts_v1';
  function alertsCollapsedInit() { try { return localStorage.getItem(ALERT_LS) === 'collapsed'; } catch (_) { return false; } }

  /* eslint-disable no-undef */
  function G(name) {
    try {
      switch (name) {
        case 'db': return typeof db !== 'undefined' ? db : null;
        case 'currentUser': return typeof currentUser !== 'undefined' ? currentUser : null;
        case 'isBizAdmin': return typeof isBizAdmin !== 'undefined' ? isBizAdmin : false;
        case 'isAdminHigh': return typeof isAdminHigh !== 'undefined' ? isAdminHigh : false;
        case 'canCrm': return typeof canCrm !== 'undefined' ? canCrm : false;
        case '_chartCanEdit': return typeof _chartCanEdit === 'function' ? _chartCanEdit : null;
        case '_migrateVisit': return typeof _migrateVisit === 'function' ? _migrateVisit : function (v) { return v; };
        case '_chartToast': return typeof _chartToast === 'function' ? _chartToast : null;
        case '_uiConfirm': return typeof _uiConfirm === 'function' ? _uiConfirm : null;
        case 'ConsultChartTab': return window.ConsultChartTab || null;
        case 'BookingLib': return window.BookingLib || null;
      }
    } catch (_) {}
    return null;
  }
  /* eslint-enable no-undef */

  var S = { date: '', track: 'all', col: 'reserve', counter: '', appts: [], visits: [], unsubA: null, unsubV: null, timer: null, busy: false, err: '',
    alertsCollapsed: alertsCollapsedInit(), alertOpen: {}, alertsAll: false };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function me() { var u = G('currentUser') || {}; return { name: u.name || u.id || 'staff', id: u.id || '', email: String(u.email || '').toLowerCase() }; }
  function canEdit() { return !!G('isBizAdmin') || !!G('isAdminHigh') || !!G('canCrm'); }
  function canPay() {
    if (!canEdit()) return false;
    var f = G('_chartCanEdit');
    if (!f) return true;
    try { return !!(f('doctor') || f('consult')); } catch (_) { return true; }
  }
  function toast(msg) { var t = G('_chartToast'); if (t) t(msg); }
  async function ask(msg) { var c = G('_uiConfirm'); if (c) return !!(await c(msg)); return window.confirm(msg); }
  function isVisible() { var b = $('consultBoardBody'); return !!(b && b.offsetParent !== null); }

  function injectStyle() {
    if ($('cbStyle')) return;
    var R = '#tab-consultBoard ';
    var css = ''
      + R + '.cb-root{font-size:.85rem;color:var(--text)}'
      + R + '.cb-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}'
      + R + '.cb-muted{font-size:.72rem;color:var(--text-secondary,#6b7280)}'
      + R + '.cb-btn{min-height:36px;padding:.4rem .75rem;font-size:.8rem;font-weight:600;font-family:inherit;border:1px solid var(--border);border-radius:var(--r-sm,8px);background:#fff;color:var(--text);cursor:pointer;white-space:nowrap}'
      + R + '.cb-btn.pri{background:var(--text);border-color:var(--text);color:#fff}'
      + R + '.cb-btn.on{background:#111827;border-color:#111827;color:#fff}'
      + R + '.cb-btn:disabled{opacity:.45;cursor:default}'
      + R + '.cb-chipf{min-height:32px;padding:.3rem .7rem;border:1px solid var(--border);border-radius:999px;background:#fff;font-size:.78rem;font-family:inherit;cursor:pointer;color:var(--text);display:inline-flex;align-items:center;gap:6px}'
      + R + '.cb-chipf.on{background:var(--text);border-color:var(--text);color:#fff}'
      + R + '.cb-dot{width:9px;height:9px;border-radius:50%;background:var(--tc,#9ca3af);display:inline-block}'
      + R + '.cb-counters{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin:.6rem 0}'
      + R + '.cb-cnt{border:1px solid var(--border);border-radius:10px;background:#fff;padding:.5rem .4rem;text-align:center;cursor:pointer;font-family:inherit;color:var(--text)}'
      + R + '.cb-cnt b{display:block;font-size:1.35rem;font-variant-numeric:tabular-nums;line-height:1.2}'
      + R + '.cb-cnt span{font-size:.72rem;color:var(--text-secondary,#6b7280)}'
      + R + '.cb-cnt.on{background:#111827;border-color:#111827;color:#fff}' + R + '.cb-cnt.on span{color:#e5e7eb}'
      + R + '.cb-phone{font-variant-numeric:tabular-nums}'
      + R + '.cb-seg{display:none}'
      + R + '.cb-cols{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;align-items:start}'
      + R + '.cb-col{background:#f9fafb;border:1px solid var(--border);border-radius:12px;padding:8px;min-height:200px}'
      + R + '.cb-col.focus{box-shadow:0 0 0 2px #111827 inset}'
      + R + '.cb-colh{display:flex;justify-content:space-between;align-items:center;font-weight:700;padding:.2rem .3rem .5rem}'
      + R + '.cb-sub{font-size:.75rem;font-weight:700;color:var(--text-secondary,#6b7280);margin:.4rem .2rem}'
      + R + '.cb-card{background:#fff;border:1px solid var(--border);border-left:5px solid var(--tc,#9ca3af);border-radius:10px;padding:.55rem .6rem;margin-bottom:8px}'
      + R + '.cb-main{cursor:pointer}'
      + R + '.cb-name{font-weight:700;font-size:.92rem}'
      + R + '.cb-time{font-variant-numeric:tabular-nums;font-weight:700;margin-right:4px}'
      + R + '.cb-tchip{display:inline-flex;align-items:center;gap:4px;padding:.05rem .45rem;border-radius:999px;font-size:.68rem;font-weight:700;color:#fff;background:var(--tc,#9ca3af)}'
      + R + '.cb-badge{display:inline-block;padding:.05rem .4rem;border-radius:999px;font-size:.66rem;font-weight:700;background:#f3f4f6;color:#374151}'
      + R + '.cb-badge.deposit_waiting{background:#fef3c7;color:#92400e}' + R + '.cb-badge.confirmed{background:#dbeafe;color:#1e40af}'
      + R + '.cb-badge.arrived{background:#d1fae5;color:#065f46}' + R + '.cb-badge.requested{background:#f3f4f6;color:#4b5563}'
      + R + '.cb-big{font-size:1.25rem;font-weight:800;letter-spacing:-.02em}'
      + R + '.cb-big.waiting{color:#6b7280}' + R + '.cb-big.consulting{color:#2563eb}' + R + '.cb-big.anesthesia{color:#d97706}' + R + '.cb-big.procedure{color:#059669}'
      + R + '.cb-acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:.45rem}'
      + R + '.cb-money{display:flex;gap:8px;flex-wrap:wrap;font-variant-numeric:tabular-nums;background:#fff;border:1px solid var(--border);border-radius:10px;padding:.45rem .6rem;margin-bottom:8px;font-size:.8rem}'
      + R + '.cb-money b{font-size:.92rem}'
      + R + '.cb-money .unpaid b{color:#dc2626}'
      + R + '.cb-empty{text-align:center;color:var(--text-secondary,#6b7280);font-size:.78rem;padding:1rem 0}'
      + R + '.cb-err{background:#fef2f2;color:#991b1b;border:1px solid #fecaca;border-radius:8px;padding:.45rem .6rem;margin:.4rem 0;font-size:.78rem}'
      // 🔔 대기 경과 알림 카드 (베가스 01)
      + R + '.cb-alerts{background:#fff;border:1px solid var(--border);border-radius:12px;margin:.6rem 0 0;overflow:hidden}'
      + R + '.cb-alh{display:flex;align-items:center;gap:8px;width:100%;padding:.5rem .7rem;background:none;border:none;font-family:inherit;font-size:.82rem;font-weight:700;color:var(--text);cursor:pointer;text-align:left}'
      + R + '.cb-alh .n{display:inline-block;min-width:20px;padding:0 .4rem;border-radius:999px;background:#f3f4f6;font-size:.72rem;text-align:center}'
      + R + '.cb-alh .n.urgent{background:#fee2e2;color:#b91c1c}'
      + R + '.cb-al{border-top:1px solid #f1f5f9}'
      + R + '.cb-alr{display:flex;align-items:center;gap:8px;padding:.4rem .7rem;cursor:pointer}'
      + R + '.cb-alchev{flex-shrink:0;width:22px;height:22px;border:none;background:none;color:#6b7280;font-size:.8rem;cursor:pointer;padding:0}'
      + R + '.cb-altx{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:.84rem}'
      + R + '.cb-altx .nm{font-weight:700}'
      + R + '.cb-altx .pl{color:#7c3aed;font-weight:700}'
      + R + '.cb-altx .num{color:#dc2626;font-weight:800;font-variant-numeric:tabular-nums}'
      + R + '.cb-alt{flex-shrink:0;font-size:.72rem;color:var(--text-secondary,#6b7280);font-variant-numeric:tabular-nums}'
      + R + '.cb-alc{flex-shrink:0;min-height:30px;padding:.2rem .7rem;font-size:.76rem;font-weight:700;font-family:inherit;border:none;border-radius:8px;background:#2563eb;color:#fff;cursor:pointer}'
      + R + '.cb-al.lv-urgent .cb-alr{background:#fef2f2}'
      + R + '.cb-al.lv-info .cb-altx .num{color:inherit}'
      + R + '.cb-ald{margin:0 .7rem .5rem 2.4rem;padding:.35rem .6rem;border-left:4px solid var(--alc,#2563eb);background:#f9fafb;border-radius:0 8px 8px 0;font-size:.76rem;display:grid;gap:3px}'
      + R + '.cb-ald b{display:inline-block;min-width:62px;color:var(--text-secondary,#6b7280);font-weight:700}'
      + R + '.cb-ald .sep{color:#d1d5db;margin:0 .35rem}'
      + R + '.cb-almore{display:block;width:100%;padding:.4rem;border:none;border-top:1px solid #f1f5f9;background:#fff;font-family:inherit;font-size:.76rem;font-weight:700;color:#2563eb;cursor:pointer}'
      + R + '.cb-alempty{padding:.4rem .7rem .55rem;font-size:.76rem;color:var(--text-secondary,#6b7280)}'
      // 📱 모바일(767.98px 이하) — 열 하나씩 탭 전환 · 터치 48px · 간격 8px
      + '@media (max-width:767.98px){'
      +   R + '.cb-counters{grid-template-columns:repeat(5,minmax(0,1fr));gap:var(--tap-gap,8px)}'
      +   R + '.cb-cnt{min-height:var(--tap-min,48px);padding:.35rem .15rem}'
      +   R + '.cb-cnt b{font-size:1.1rem}'
      +   R + '.cb-cnt span{font-size:.64rem}'
      +   R + '.cb-seg{display:grid;grid-template-columns:repeat(3,1fr);gap:var(--tap-gap,8px);margin-bottom:var(--sp-1,8px)}'
      +   R + '.cb-seg button{min-height:var(--tap-min,48px)}'
      +   R + '.cb-cols{display:block}'
      +   R + '.cb-col{display:none;padding:var(--sp-1,8px)}'
      +   R + '.cb-col.on{display:block}'
      +   R + '.cb-col.focus{box-shadow:none}'
      +   R + '.cb-btn,' + R + '.cb-chipf{min-height:var(--tap-min,48px)}'
      +   R + '.cb-acts{gap:var(--tap-gap,8px)}'
      +   R + '.cb-alh,' + R + '.cb-alr{min-height:var(--tap-min,48px)}'
      +   R + '.cb-alc{min-height:40px}'
      +   R + '.cb-ald{margin-left:.7rem}'
      + '}';
    var st = document.createElement('style');
    st.id = 'cbStyle';
    st.textContent = css;
    document.head.appendChild(st);
  }

  function mount() {
    var body = $('consultBoardBody');
    if (!body) return false;
    if ($('cbCols')) return true;
    body.innerHTML = '<div class="cb-root">'
      + '<div class="cb-row" style="margin-top:.5rem;justify-content:space-between">'
      +   '<div class="cb-row" id="cbFilters"></div>'
      +   '<div class="cb-row"><span class="cb-muted" id="cbDate"></span><button type="button" class="cb-btn" data-act="refresh">↻</button></div>'
      + '</div>'
      + '<div id="cbErr"></div>'
      + '<div id="cbAlerts"></div>'
      + '<div class="cb-counters" id="cbCounters"></div>'
      + '<div class="cb-seg" id="cbSeg"></div>'
      + '<div id="cbCf"></div>'
      + '<div class="cb-cols" id="cbCols"></div>'
      + '<div class="cb-muted" style="margin-top:.5rem">카드를 누르면 🩺 상담 차트로 이동해요. 금액은 상담 차트 수납 정보(visits.payment) 기준 · 실제 결제는 베가스.</div>'
      + '</div>';
    body.addEventListener('click', onClick);
    return true;
  }

  // ── 구독 ────────────────────────────────────────────────
  function unsubscribe() {
    if (S.unsubA) { try { S.unsubA(); } catch (_) {} S.unsubA = null; }
    if (S.unsubV) { try { S.unsubV(); } catch (_) {} S.unsubV = null; }
  }
  function subscribe() {
    var d = G('db');
    unsubscribe();
    if (!d) { S.err = 'DB 연결 없음'; render(); return; }
    var date = S.date, mig = G('_migrateVisit');
    S.unsubA = d.collection('appointments').where('date', '==', date).onSnapshot(function (snap) {
      if (S.date !== date) return;
      S.appts = snap.docs.map(function (doc) { return Object.assign({}, doc.data(), { id: doc.id }); });
      render();
    }, function (err) { S.err = '예약 불러오기 실패: ' + (err && (err.code || err.message)); render(); });
    S.unsubV = d.collection('visits').where('date', '==', date).onSnapshot(function (snap) {
      if (S.date !== date) return;
      S.visits = snap.docs.map(function (doc) { return mig(Object.assign({}, doc.data(), { id: doc.id })); });
      render();
    }, function (err) { S.err = '방문 불러오기 실패: ' + (err && (err.code || err.message)); render(); });
  }
  function startWatch() {
    if (S.timer) return;
    S.timer = setInterval(function () {
      if (!isVisible()) { unsubscribe(); clearInterval(S.timer); S.timer = null; return; }   // 다른 화면 — 읽기 중단(다시 열면 재구독)
      var t = Lib.kstToday();
      if (t !== S.date) { S.date = t; S.appts = []; S.visits = []; subscribe(); }
      render();   // 🔔 경과 분 갱신 (쓰기 없음)
    }, 30000);
  }

  // ── 렌더 ────────────────────────────────────────────────
  function board() { return Lib.buildBoard({ appointments: S.appts, visits: S.visits, date: S.date, track: S.track }); }
  function render() {
    if (!$('cbCols')) return;
    var b = board();
    $('cbDate').textContent = S.date + ' · 오늘';
    $('cbErr').innerHTML = S.err ? '<div class="cb-err">' + esc(S.err) + '</div>' : '';
    if ($('cbAlerts')) $('cbAlerts').innerHTML = alertsHtml();
    $('cbFilters').innerHTML = Lib.FILTERS.map(function (f) {
      var dot = f.id === 'all' ? '' : '<span class="cb-dot" style="--tc:' + Lib.trackColor(f.id) + '"></span>';
      return '<button type="button" class="cb-chipf' + (S.track === f.id ? ' on' : '') + '" data-act="track" data-id="' + f.id + '">' + dot + esc(f.label) + '</button>';
    }).join('');
    $('cbCounters').innerHTML = Lib.COUNTERS.map(function (c) {
      return '<button type="button" class="cb-cnt' + (S.counter === c.key ? ' on' : '') + '" data-act="counter" data-col="' + c.col + '" data-counter="' + c.key + '" aria-pressed="' + (S.counter === c.key) + '"><b>' + (b.counts[c.key] || 0) + '</b><span>' + esc(c.label) + '</span></button>';
    }).join('');
    var cols = [
      { id: 'reserve', title: '📅 예약', n: b.reserve.length },
      { id: 'progress', title: '🩺 접수·진행', n: b.progress.length },
      { id: 'pay', title: '💳 수납', n: b.payWaiting.length + b.paid.length }
    ];
    $('cbSeg').innerHTML = cols.map(function (c) {
      return '<button type="button" class="cb-btn' + (S.col === c.id ? ' on' : '') + '" data-act="col" data-col="' + c.id + '">' + esc(c.title.replace(/^\S+\s/, '')) + ' ' + c.n + '</button>';
    }).join('');
    var cf = S.counter, keep = function (arr) { return cf ? arr.filter(function (it) { return Lib.counterMatch(it, cf); }) : arr; };
    var cLabel = '';
    Lib.COUNTERS.forEach(function (c) { if (c.key === cf) cLabel = c.label; });
    var cfBar = cf ? '<div class="cb-row" style="margin:-.2rem 0 .5rem"><span class="cb-muted">필터: <b>' + esc(cLabel) + '</b></span><button type="button" class="cb-chipf" data-act="counter" data-counter="">✕ 필터 해제</button></div>' : '';
    var colHtml = {
      reserve: list(keep(b.reserve), cardReserve, '오늘 남은 예약이 없어요.'),
      progress: list(keep(b.progress), cardProgress, '접수한 환자가 없어요.'),
      pay: moneyHtml(b.money)
        + (cf === 'paid' ? '' : '<div class="cb-sub">수납대기 ' + b.payWaiting.length + '</div>' + list(keep(b.payWaiting), cardPay, '수납대기 없음'))
        + (cf === 'payWaiting' ? '' : '<div class="cb-sub">수납완료 ' + b.paid.length + '</div>' + list(keep(b.paid), cardPay, '수납완료 없음'))
    };
    if ($('cbCf')) $('cbCf').innerHTML = cfBar;
    $('cbCols').innerHTML = cols.map(function (c) {
      return '<section class="cb-col' + (S.col === c.id ? ' on focus' : '') + '" id="cbCol-' + c.id + '" data-col="' + c.id + '">'
        + '<div class="cb-colh"><span>' + esc(c.title) + '</span><span class="cb-muted">' + c.n + '건</span></div>' + colHtml[c.id] + '</section>';
    }).join('');
  }
  // ── 🔔 대기 경과 알림 카드 ─────────────────────────────
  function alerts() { return AL ? AL.buildAlerts({ appointments: S.appts, visits: S.visits, date: S.date, track: S.track }) : []; }
  function alertsHtml() {
    if (!AL) return '';
    var all = alerts(), c = AL.summaryCounts(all);
    var v = AL.visibleAlerts(all, { collapsed: S.alertsCollapsed, showAll: S.alertsAll });
    var head = '<button type="button" class="cb-alh" data-act="alertFeed" aria-expanded="' + (!S.alertsCollapsed) + '">'
      + '<span>' + (S.alertsCollapsed ? '▸' : '▾') + '</span><span>🔔 알림</span>'
      + '<span class="n' + (c.urgent ? ' urgent' : '') + '">' + c.total + '</span>'
      + (c.urgent ? '<span class="cb-muted" style="color:#b91c1c">긴급 ' + c.urgent + '</span>' : '')
      + '<span class="cb-muted" style="margin-left:auto">' + (S.alertsCollapsed ? '펼치기' : '접기') + '</span></button>';
    if (S.alertsCollapsed) return '<div class="cb-alerts" id="cbAlertFeed">' + head + '</div>';
    var rows = v.shown.map(alertRow).join('');
    if (!all.length) rows = '<div class="cb-alempty">지금 오래 기다리는 환자가 없어요.</div>';
    var more = v.hidden ? '<button type="button" class="cb-almore" data-act="alertMore">＋ ' + v.hidden + '건 더 보기</button>'
      : (S.alertsAll && all.length > AL.DEFAULT_LIMIT ? '<button type="button" class="cb-almore" data-act="alertMore">접기</button>' : '');
    return '<div class="cb-alerts" id="cbAlertFeed">' + head + rows + more + '</div>';
  }
  function alertRow(a) {
    var open = !!S.alertOpen[a.id];
    var tx = a.parts.map(function (p) {
      var cls = p.type === 'name' ? 'nm' : p.type === 'place' ? 'pl' : p.type === 'num' ? 'num' : '';
      return cls ? '<span class="' + cls + '">' + esc(p.text) + '</span>' : esc(p.text);
    }).join('');
    var color = a.level === 'urgent' ? '#dc2626' : (a.level === 'warn' ? '#d97706' : Lib.trackColor(a.track));
    var detail = open ? '<div class="cb-ald" style="--alc:' + color + '">' + a.detail.map(function (r) {
      return '<div><b>' + esc(r.title) + '</b>' + r.cells.map(function (c) { return esc(c.value); }).join('<span class="sep">│</span>') + '</div>';
    }).join('') + '</div>' : '';
    return '<div class="cb-al lv-' + a.level + '" data-alert="' + esc(a.id) + '">'
      + '<div class="cb-alr" data-act="alertToggle" data-id="' + esc(a.id) + '">'
      +   '<button type="button" class="cb-alchev" data-act="alertToggle" data-id="' + esc(a.id) + '" aria-expanded="' + open + '" aria-label="' + (open ? '접기' : '펼치기') + '">' + (open ? '▾' : '▸') + '</button>'
      +   '<span class="cb-altx">' + tx + '</span>'
      +   (a.time ? '<span class="cb-alt">' + esc(a.time) + '</span>' : '')
      +   '<button type="button" class="cb-alc" data-act="chart" data-key="' + esc(a.itemKey) + '">차트</button>'
      + '</div>' + detail + '</div>';
  }
  function list(items, fn, empty) { return items.length ? items.map(fn).join('') : '<div class="cb-empty">' + esc(empty) + '</div>'; }
  function moneyHtml(m) {
    return '<div class="cb-money" id="cbMoney"><span>오늘 금액 <b>' + Lib.fmtWon(m.total) + '</b></span><span>|</span>'
      + '<span>수납 <b>' + Lib.fmtWon(m.paid) + '</b></span><span>|</span><span class="unpaid">미수 <b>' + Lib.fmtWon(m.unpaid) + '</b></span></div>';
  }
  function head(it) {
    var tl = Lib.trackLabel(it.track);
    return '<div class="cb-main" data-act="chart" data-key="' + esc(it.key) + '">'
      + '<div class="cb-row" style="gap:6px">'
      +   (it.start ? '<span class="cb-time">' + esc(it.start) + '</span>' : '')
      +   '<span class="cb-name">' + esc(it.name || '(이름 없음)') + '</span>'
      +   (it.chartNo ? '<span class="cb-muted">#' + esc(it.chartNo) + '</span>' : '<span class="cb-muted">차트번호 없음</span>')
      +   (tl ? '<span class="cb-tchip" style="--tc:' + Lib.trackColor(it.track) + '">' + esc(tl) + '</span>' : '')
      +   (it.apptLabel ? '<span class="cb-badge ' + esc(it.apptStatus) + '">' + esc(it.apptLabel) + '</span>' : '')
      + '</div>'
      + (it.phoneMasked ? '<div class="cb-muted cb-phone" style="margin-top:2px">📞 ' + esc(it.phoneMasked) + '</div>' : '')
      + (it.treatment || it.note ? '<div class="cb-muted" style="margin-top:2px">' + esc(it.treatment) + (it.note ? ' · ' + esc(it.note) : '') + '</div>' : '')
      + '</div>';
  }
  function btn(act, key, label, extra) {
    return '<button type="button" class="cb-btn' + (extra && extra.cls ? ' ' + extra.cls : '') + '" data-act="' + act + '" data-key="' + esc(key) + '"'
      + (extra && extra.to != null ? ' data-to="' + esc(extra.to) + '"' : '') + (extra && extra.disabled ? ' disabled' : '') + '>' + esc(label) + '</button>';
  }
  function cardOpen(it) { return '<div class="cb-card" data-key="' + esc(it.key) + '" style="--tc:' + Lib.trackColor(it.track) + '">'; }
  function cardReserve(it) {
    var acts = '';
    if (canEdit()) {
      acts = Lib.canArrive({ status: it.apptStatus })
        ? btn('arrive', it.key, '✓ 접수', { cls: 'pri' })
        : '<span class="cb-muted">예약판에서 확정 후 접수</span>';
    }
    return cardOpen(it) + head(it) + (acts ? '<div class="cb-acts">' + acts + '</div>' : '') + '</div>';
  }
  function cardProgress(it) {
    var arrived = Lib.kstHm(it.arrivedAt);
    var top = '<div class="cb-row" style="justify-content:space-between;margin-top:.3rem"><span class="cb-big ' + it.deskStatus + '">' + esc(Lib.DESK_LABELS[it.deskStatus]) + '</span>'
      + '<span class="cb-muted">' + (arrived ? '접수 ' + esc(arrived) : '') + '</span></div>';
    var acts = '';
    if (canEdit()) {
      if (it.kind === 'appt') acts = btn('arrive', it.key, '방문 연결', { cls: 'pri' });
      else {
        acts = Lib.DESK_STATUSES.map(function (s) { return btn('desk', it.key, Lib.DESK_LABELS[s], { to: s, cls: s === it.deskStatus ? 'on' : '' }); }).join('');
        if (canPay()) acts += btn('pay', it.key, '수납대기로 →', { to: 'waiting' });
      }
    }
    return cardOpen(it) + head(it) + top + (acts ? '<div class="cb-acts">' + acts + '</div>' : '') + '</div>';
  }
  function cardPay(it) {
    var m = it.money || {};
    var line = '<div class="cb-row" style="justify-content:space-between;margin-top:.3rem;font-variant-numeric:tabular-nums">'
      + '<span>잔금 <b>' + Lib.fmtWon(m.amountDue) + '</b>원</span>'
      + (it.stage === 'paid' ? '<span class="cb-badge arrived">수납완료</span>' : '<span class="cb-badge deposit_waiting">수납대기</span>') + '</div>';
    var acts = '';
    if (canPay()) {
      acts = it.stage === 'paid'
        ? btn('pay', it.key, '↩ 수납대기로', { to: 'waiting' })
        : btn('pay', it.key, '✓ 수납완료', { to: 'paid', cls: 'pri' }) + btn('pay', it.key, '↩ 진행으로', { to: '' });
    }
    return cardOpen(it) + head(it) + line + (acts ? '<div class="cb-acts">' + acts + '</div>' : '') + '</div>';
  }

  // ── 동작 ────────────────────────────────────────────────
  function itemByKey(key) {
    var b = Lib.buildBoard({ appointments: S.appts, visits: S.visits, date: S.date, track: 'all' });
    var all = b.reserve.concat(b.progress, b.payWaiting, b.paid);
    for (var i = 0; i < all.length; i++) if (all[i].key === key) return all[i];
    return null;
  }
  function visitById(id) { for (var i = 0; i < S.visits.length; i++) if (S.visits[i].id === id) return S.visits[i]; return null; }
  function apptById(id) { for (var i = 0; i < S.appts.length; i++) if (S.appts[i].id === id) return S.appts[i]; return null; }
  function ctx() { var u = me(); var BL = G('BookingLib'); return { now: new Date().toISOString(), name: u.name, id: u.id, email: u.email, inferCategory: BL && BL.inferCategory ? BL.inferCategory : null }; }

  function cbErr(code) { var e = new Error(code); e.cbCode = code; return e; }
  async function arrive(apptId) {
    var d = G('db');
    if (!canEdit()) { alert('접수 권한이 없습니다(예약판 편집 권한 필요).'); return; }
    var a0 = apptById(apptId);
    if (!a0) return;
    if (!(await ask('「' + (a0.name || '') + '」 ' + (a0.start || '') + ' 예약을 접수할까요?\n(예약 상태 → 내원 · 오늘 방문 기록 생성/연결)'))) return;
    if (S.busy) return;
    S.busy = true;
    try {
      var vid = await d.runTransaction(async function (tx) {
        var aref = d.collection('appointments').doc(apptId);
        var asnap = await tx.get(aref);
        if (!asnap.exists) throw cbErr('NOTFOUND');
        var appt = Object.assign({}, asnap.data(), { id: apptId });
        var c = ctx();
        var plan = Lib.arrivalPlan(appt, S.visits, c);
        if (!plan.ok) throw cbErr(plan.reason);
        var vref = d.collection('visits').doc(plan.visitId);
        var vsnap = await tx.get(vref);
        if (plan.createVisit) {
          if (vsnap.exists) {
            // 같은 차트번호·날짜 방문이 이미 있음(다른 기기에서 먼저 접수) — 덮어쓰지 않고 연결만
            var ex = Object.assign({}, vsnap.data(), { id: plan.visitId });
            var re = Lib.arrivalPlan(appt, [ex], c);
            if (re.ok && re.visitPatch && Object.keys(re.visitPatch).length) tx.update(vref, re.visitPatch);
          } else {
            tx.set(vref, plan.visitPayload);
          }
        } else {
          if (!vsnap.exists) throw cbErr('CHANGED');
          if (Object.keys(plan.visitPatch).length) tx.update(vref, plan.visitPatch);
        }
        tx.update(aref, plan.apptPatch);
        return plan.visitId;
      });
      toast('✅ 접수 — 대기');
      S.col = 'progress';
      render();
      return vid;
    } catch (e) {
      var code = e && (e.cbCode || e.code);
      console.warn('[consult-board] 접수 실패:', code || (e && e.message));
      alert(Lib.ARRIVE_MESSAGES[code] || ('접수 실패: ' + ((e && e.message) || code)));
    } finally { S.busy = false; }
  }
  async function setDesk(visitId, to) {
    var d = G('db');
    if (!canEdit()) { alert('진행 상태를 바꿀 권한이 없습니다.'); return; }
    var v = visitById(visitId);
    var patch = Lib.deskPatch(v, to, ctx());
    if (!patch) return;
    try { await d.collection('visits').doc(visitId).update(patch); toast('✅ ' + Lib.DESK_LABELS[to]); }
    catch (e) { console.warn('[consult-board] 진행 상태 실패:', e && (e.code || e.message)); alert('진행 상태 저장 실패: ' + ((e && e.message) || e)); }
  }
  async function setPay(visitId, status) {
    var d = G('db');
    if (!canPay()) { alert('수납 상태는 원장·상담 권한이 있어야 바꿀 수 있어요.'); return; }
    if (status === 'paid' && !(await ask('수납완료로 표시할까요? (베가스 수납 확인 후)'))) return;
    try {
      await d.runTransaction(async function (tx) {
        var ref = d.collection('visits').doc(visitId);
        var snap = await tx.get(ref);
        if (!snap.exists) throw cbErr('NOTFOUND');
        var r = Lib.paymentPatch(Object.assign({}, snap.data(), { id: visitId }), status, ctx());
        if (!r.ok) throw cbErr(r.reason);
        tx.update(ref, r.patch);
      });
      toast(status === 'paid' ? '✅ 수납완료' : (status === 'waiting' ? '✅ 수납대기' : '✅ 진행으로'));
    } catch (e) {
      var code = e && (e.cbCode || e.code);
      if (code === 'SAME') return;
      console.warn('[consult-board] 수납 상태 실패:', code || (e && e.message));
      alert(Lib.PAY_MESSAGES[code] || ('수납 상태 저장 실패: ' + ((e && e.message) || code)));
    }
  }
  async function openChart(key) {
    var it = itemByKey(key);
    var t = Lib.chartTarget(it);
    if (!t.ok) { alert(t.message || '카드를 찾을 수 없어요.'); return; }
    if (t.needsConfirm && !(await ask(t.message))) return;
    var cc = G('ConsultChartTab');
    if (!cc || typeof cc.open !== 'function') { alert('상담 차트 화면을 찾을 수 없습니다.'); return; }
    var routed;
    try { if (typeof window.showTop === 'function') routed = await window.showTop('consultChart'); } catch (_) {}
    if (routed === false) return;
    cc.open(t.args);
  }

  function onClick(ev) {
    var el = ev.target.closest('[data-act]');
    if (!el || !$('consultBoardBody').contains(el)) return;
    var act = el.getAttribute('data-act'), key = el.getAttribute('data-key') || '';
    var it = key ? itemByKey(key) : null;
    switch (act) {
      case 'track': S.track = el.getAttribute('data-id') || 'all'; render(); break;
      case 'col': {
        S.col = el.getAttribute('data-col') || 'reserve'; render();
        var c = $('cbCol-' + S.col); if (c && c.scrollIntoView && window.innerWidth >= 768) c.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        break;
      }
      case 'counter': {
        var ck = el.getAttribute('data-counter') || '';
        S.counter = (ck && S.counter !== ck) ? ck : '';
        if (S.counter) S.col = Lib.counterCol(S.counter) || S.col;
        render();
        var cc2 = $('cbCol-' + S.col); if (S.counter && cc2 && cc2.scrollIntoView && window.innerWidth >= 768) cc2.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        break;
      }
      case 'refresh': S.err = ''; subscribe(); break;
      case 'alertFeed':
        S.alertsCollapsed = !S.alertsCollapsed;
        try { localStorage.setItem(ALERT_LS, S.alertsCollapsed ? 'collapsed' : 'open'); } catch (_) {}
        render(); break;
      case 'alertToggle': { var aid = el.getAttribute('data-id'); if (aid) { S.alertOpen[aid] = !S.alertOpen[aid]; render(); } break; }
      case 'alertMore': S.alertsAll = !S.alertsAll; render(); break;
      case 'chart': openChart(key); break;
      case 'arrive': if (it && it.apptId) arrive(it.apptId); break;
      case 'desk': if (it && it.visitId) setDesk(it.visitId, el.getAttribute('data-to')); break;
      case 'pay': if (it && it.visitId) setPay(it.visitId, el.getAttribute('data-to') || ''); break;
    }
  }

  function open() {
    if (!Lib) return;
    injectStyle();
    if (!mount()) return;
    var t = Lib.kstToday();
    var needSub = !S.unsubA || S.date !== t;
    S.date = t;
    if (needSub) { S.appts = []; S.visits = []; S.err = ''; subscribe(); }
    startWatch();
    render();
  }

  window.ConsultBoardTab = {
    open: open,
    _state: S,
    _render: render,
    _alerts: alerts,
    _ops: { arrive: arrive, setDesk: setDesk, setPay: setPay, openChart: openChart }   // 테스트용
  };
})();
