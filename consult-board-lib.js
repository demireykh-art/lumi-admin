/* ===========================================================
   consult-board-lib.js — 통합앱 「🗂 데스크 현황판」 순수 로직 (2026-12-22 · 상담 차트 Phase 2 1/2)
   -----------------------------------------------------------
   화면·Firestore 없음 (Node 테스트: test/consult/consult-board.test.mjs). 화면은 consult-board-tab.js.

   · 오늘(KST) 날짜 · 트랙 색/이름 · 진료의 필터
   · 3단 보드 묶기 buildBoard — 예약(appointments) / 접수·진행(visits.deskStatus) / 수납(visits.payment.status)
   · 상단 카운터 · 금액 합계(오늘 금액 | 수납 | 미수)
   · 상태 전환 patch — deskPatch(대기·상담중·마취중·시술중) · paymentPatch(waiting|paid|'')
   · 예약 → 접수 계획 arrivalPlan — appointments.status 'arrived' + 당일 visits 1건 생성/연결(차트번호+날짜 1건)
   · 카드 → 상담 차트 이동 파라미터 chartTarget

   ⚠️ 데이터는 추가 필드만: visits.deskStatus · arrivedAt · deskUpdatedAt · deskUpdatedBy (+ 생성 시 appointmentId).
      visits.status 는 기존 5값 그대로(draft 로 생성). 수납 상태는 기존 visits.payment.status.
      appointments 는 예약판과 같은 문서 — 접수 때 status·visitId·history·updatedAt/By 만 바꾼다.
      새 컬렉션 없음. 주민번호·원번호(phone)는 다루지 않는다(phoneMasked 만).
   =========================================================== */
(function (root, factory) {
  'use strict';
  var ccl = (root && root.ConsultChartLib) || null;
  if (!ccl && typeof module === 'object' && module.exports && typeof require === 'function') {
    try { ccl = require('./consult-chart-lib.js'); } catch (_) { ccl = null; }
  }
  var api = factory(ccl);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ConsultBoardLib = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function (CCL) {
  'use strict';

  var DESK_STATUSES = ['waiting', 'consulting', 'anesthesia', 'procedure'];
  var DESK_LABELS = { waiting: '대기', consulting: '상담중', anesthesia: '마취중', procedure: '시술중' };
  /** 예약 열에 남는 예약 상태 (내원 arrived 는 접수·진행 열로 옮겨 간다 · 취소·노쇼·완료 제외) */
  var RESERVE_STATUSES = ['requested', 'deposit_waiting', 'confirmed'];
  var APPT_LABELS = { requested: '예약대기', deposit_waiting: '예약금대기', confirmed: '확정', arrived: '내원', done: '완료', cancelled: '취소', noshow: '노쇼' };
  /** 트랙 색 — 현황판·예약판 공용 기준 (예약판은 상태색만 쓰고 트랙색이 없어 여기서 정함) */
  var TRACKS = [
    { id: 'yoo', label: '유경훈', doctor: '유경훈', color: '#2563eb' },
    { id: 'kim', label: '김민정', doctor: '김민정', color: '#db2777' },
    { id: 'care', label: '관리·수액', doctor: '', color: '#059669' }
  ];
  var FILTERS = [{ id: 'all', label: '전체' }].concat(TRACKS.map(function (t) { return { id: t.id, label: t.label }; }));
  var COUNTERS = [
    { key: 'reserve', label: '예약', col: 'reserve' },
    { key: 'received', label: '접수', col: 'progress' },
    { key: 'inCare', label: '상담/마취', col: 'progress' },
    { key: 'payWaiting', label: '수납대기', col: 'pay' },
    { key: 'paid', label: '수납완료', col: 'pay' }
  ];

  function pad2(n) { return String(n).padStart(2, '0'); }
  function toInt(v) { var n = Math.round(Number(v) || 0); return n > 0 ? n : 0; }
  function minutesOf(hhmm) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : 99999;
  }
  /** 한국 날짜 YYYY-MM-DD */
  function kstToday(now) {
    var t = now == null ? Date.now() : (now instanceof Date ? now.getTime() : new Date(now).getTime());
    return new Date(t + 9 * 3600 * 1000).toISOString().slice(0, 10);
  }
  /** ISO → 한국 시각 HH:MM ('' 이면 '') */
  function kstHm(iso) {
    if (!iso) return '';
    var t = new Date(iso).getTime();
    if (!isFinite(t)) return '';
    var d = new Date(t + 9 * 3600 * 1000);
    return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
  }
  function trackById(id) { for (var i = 0; i < TRACKS.length; i++) if (TRACKS[i].id === id) return TRACKS[i]; return null; }
  function trackColor(id) { var t = trackById(id); return t ? t.color : '#6b7280'; }
  function trackLabel(id) { var t = trackById(id); return t ? t.label : ''; }
  /** 방문의 트랙: visits.track → 연결 예약의 track → doctorName(유경훈/김민정) → '' */
  function trackOfVisit(v, appt) {
    if (v && trackById(v.track)) return v.track;
    if (appt && trackById(appt.track)) return appt.track;
    var dn = String((v && v.doctorName) || '').replace(/\s+/g, '');
    for (var i = 0; i < TRACKS.length; i++) if (TRACKS[i].doctor && dn.indexOf(TRACKS[i].doctor) >= 0) return TRACKS[i].id;
    return '';
  }
  function deskStatusOf(v) { return v && DESK_STATUSES.indexOf(v.deskStatus) >= 0 ? v.deskStatus : 'waiting'; }
  /** 방문의 열: paid → 'paid' · waiting → 'payWaiting' · 그 외 → 'progress' */
  function stageOfVisit(v) {
    var s = v && v.payment && v.payment.status;
    return s === 'paid' ? 'paid' : (s === 'waiting' ? 'payWaiting' : 'progress');
  }
  /** 방문 금액 — ConsultChartLib.visitMoney 와 같은 규칙(있으면 그대로 위임) */
  function moneyOf(v) {
    if (CCL && typeof CCL.visitMoney === 'function') return CCL.visitMoney(v);
    var p = (v && v.payment) || {};
    var due = toInt(p.amountDue), paid = p.status === 'paid' ? toInt(p.paid) : 0;
    return { subtotal: toInt(p.subtotal), discount: toInt(p.discount), deposit: toInt(p.deposit), amountDue: due, paid: paid, unpaid: Math.max(0, due - paid), status: p.status || '' };
  }
  /** visits 의 updatedBy/createdBy 는 상담 차트와 같이 이름 문자열 */
  function byName(ctx) { ctx = ctx || {}; return String(ctx.name || ctx.id || 'staff'); }
  function short(s, n) { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

  function apptItem(a) {
    return {
      key: 'a:' + a.id, kind: 'appt', apptId: a.id, visitId: a.visitId || '',
      name: String(a.name || ''), chartNo: String(a.chartNo || ''), track: trackById(a.track) ? a.track : '',
      start: String(a.start || ''), treatment: String(a.treatment || ''), note: short(a.note, 40),
      phoneMasked: String(a.phoneMasked || ''), apptStatus: a.status || '', apptLabel: APPT_LABELS[a.status] || a.status || '',
      deskStatus: 'waiting', arrivedAt: '', money: null, stage: a.status === 'arrived' ? 'progress' : 'reserve'
    };
  }
  function visitItem(v, a) {
    return {
      key: 'v:' + v.id, kind: 'visit', visitId: v.id, apptId: (a && a.id) || String(v.appointmentId || ''),
      name: String(v.patientName || (a && a.name) || ''), chartNo: String(v.chartNo || (a && a.chartNo) || ''),
      track: trackOfVisit(v, a), start: String((a && a.start) || ''),
      treatment: String((a && a.treatment) || v.category || ''), note: short(a && a.note, 40),
      phoneMasked: String((a && a.phoneMasked) || ''), apptStatus: (a && a.status) || '', apptLabel: a ? (APPT_LABELS[a.status] || '') : '',
      deskStatus: deskStatusOf(v), arrivedAt: String(v.arrivedAt || ''), money: moneyOf(v), stage: stageOfVisit(v)
    };
  }
  function byTime(x, y) {
    var a = minutesOf(x.start), b = minutesOf(y.start);
    if (a !== b) return a - b;
    return String(x.arrivedAt || '').localeCompare(String(y.arrivedAt || '')) || String(x.name).localeCompare(String(y.name));
  }

  /**
   * 3단 보드.
   * @param o {appointments, visits, date, track:'all'|'yoo'|'kim'|'care'}
   * @returns {date, track, reserve[], progress[], payWaiting[], paid[], counts{reserve, received, inCare, procedure, payWaiting, paid, total}, money{total, paid, unpaid, pendingVisits}}
   */
  function buildBoard(o) {
    o = o || {};
    var date = o.date || kstToday(o.now);
    var track = trackById(o.track) ? o.track : 'all';
    var appts = (o.appointments || []).filter(function (a) { return a && a.id && a.date === date; });
    var visits = (o.visits || []).filter(function (v) { return v && v.id && v.date === date; });
    var apptById = {};
    appts.forEach(function (a) { apptById[a.id] = a; });
    var linked = {};   // 방문과 이어진 예약 id
    var items = [];
    visits.forEach(function (v) {
      var a = null;
      if (v.appointmentId && apptById[v.appointmentId]) a = apptById[v.appointmentId];
      if (!a) for (var k in apptById) if (apptById[k].visitId === v.id) { a = apptById[k]; break; }
      if (a) linked[a.id] = true;
      // 접수하지 않은(데스크 필드 없음) 방문은 수납 단계일 때만 보드에 올린다 — 예전 상담 차팅 기록이 '대기'로 쌓이지 않게
      var st = stageOfVisit(v);
      if (!a && !v.deskStatus && !v.arrivedAt && st === 'progress') return;
      items.push(visitItem(v, a));
    });
    appts.forEach(function (a) {
      if (linked[a.id]) return;
      if (RESERVE_STATUSES.indexOf(a.status) >= 0 || a.status === 'arrived') items.push(apptItem(a));
    });
    var shown = track === 'all' ? items : items.filter(function (it) { return it.track === track; });
    var out = { date: date, track: track, reserve: [], progress: [], payWaiting: [], paid: [] };
    shown.forEach(function (it) { out[it.stage].push(it); });
    ['reserve', 'progress', 'payWaiting', 'paid'].forEach(function (k) { out[k].sort(byTime); });
    var c = { reserve: out.reserve.length, received: 0, inCare: 0, procedure: 0, payWaiting: out.payWaiting.length, paid: out.paid.length };
    out.progress.forEach(function (it) {
      if (it.deskStatus === 'consulting' || it.deskStatus === 'anesthesia') c.inCare++;
      else if (it.deskStatus === 'procedure') c.procedure++;
      else c.received++;
    });
    c.total = c.reserve + out.progress.length + c.payWaiting + c.paid;
    out.counts = c;
    out.money = moneySummary(shown.filter(function (it) { return it.kind === 'visit'; }).map(function (it) { return it.money; }));
    return out;
  }
  /** 오늘 금액 | 수납 | 미수 — 오늘 금액 = 방문별 잔금(amountDue) 합, 수납 = paid 합, 미수 = 차액 */
  function moneySummary(list) {
    var total = 0, paid = 0, pending = 0;
    (list || []).forEach(function (m) {
      if (!m) return;
      total += toInt(m.amountDue); paid += toInt(m.paid);
      if (m.status !== 'paid' && toInt(m.amountDue) > 0) pending++;
    });
    return { total: total, paid: paid, unpaid: Math.max(0, total - paid), pendingVisits: pending };
  }
  /**
   * 상단 카운터 탭 → 그 카운터에 해당하는 카드만 (같은 키를 다시 누르면 화면이 해제).
   * reserve·payWaiting·paid 는 열/묶음 자체 · received = 대기(+예약만 내원) · inCare = 상담중·마취중.
   * 알 수 없는 키·빈 키 → 전부 true.
   */
  function counterMatch(item, key) {
    if (!item || !key) return true;
    switch (key) {
      case 'reserve': return item.stage === 'reserve';
      case 'received': return item.stage === 'progress' && item.deskStatus !== 'consulting' && item.deskStatus !== 'anesthesia' && item.deskStatus !== 'procedure';
      case 'inCare': return item.stage === 'progress' && (item.deskStatus === 'consulting' || item.deskStatus === 'anesthesia');
      case 'payWaiting': return item.stage === 'payWaiting';
      case 'paid': return item.stage === 'paid';
    }
    return true;
  }
  function counterCol(key) { for (var i = 0; i < COUNTERS.length; i++) if (COUNTERS[i].key === key) return COUNTERS[i].col; return ''; }
  function fmtWon(n) { return (Math.round(Number(n) || 0)).toLocaleString('ko-KR'); }

  // ── 상태 전환 ───────────────────────────────────────────────
  function canDeskTransit(from, to) {
    if (DESK_STATUSES.indexOf(to) < 0) return false;
    return (from || 'waiting') !== to;
  }
  /** visits update patch (데스크 진행 상태). 같은 상태·잘못된 값 → null */
  function deskPatch(v, to, ctx) {
    ctx = ctx || {};
    if (!canDeskTransit(deskStatusOf(v), to)) return null;
    var now = ctx.now || new Date().toISOString();
    var p = { deskStatus: to, deskUpdatedAt: now, deskUpdatedBy: byName(ctx) };
    if (!v || !v.arrivedAt) p.arrivedAt = now;
    return p;
  }
  /**
   * 수납 상태 patch — 상담 차트 save(paymentStatus) 와 같은 계산(ConsultChartLib.applyPaymentStatus).
   * status: 'waiting' | 'paid' | ''(진행으로 되돌림). 단가 미입력 오더가 있으면 paid 거부.
   * → { ok, reason?, patch? }
   */
  function paymentPatch(v, status, ctx) {
    ctx = ctx || {};
    if (['waiting', 'paid', ''].indexOf(status) < 0) return { ok: false, reason: 'BAD_STATUS' };
    if (!CCL) return { ok: false, reason: 'NO_LIB' };
    var cur = (v && v.payment && v.payment.status) || '';
    if (cur === status) return { ok: false, reason: 'SAME' };
    var orders = (v && v.consultSection && v.consultSection.confirmedOrders) || [];
    var p = (v && v.payment) || {};
    var calc = CCL.computePayment(orders, { discount: p.discount, deposit: p.deposit });
    if (status === 'paid' && calc.pendingCount > 0) return { ok: false, reason: 'PRICE_PENDING', pendingCount: calc.pendingCount };
    var now = ctx.now || new Date().toISOString();
    return { ok: true, patch: { payment: CCL.applyPaymentStatus(p, calc, status, now), updatedAt: now, updatedBy: byName(ctx) } };
  }
  var PAY_MESSAGES = {
    PRICE_PENDING: '가격 확인이 필요한 오더가 있어요 — 상담 차트에서 단가를 넣은 뒤 수납완료로 바꿔 주세요.',
    SAME: '이미 그 상태예요.', BAD_STATUS: '알 수 없는 수납 상태예요.', NO_LIB: '상담 차트 모듈을 찾을 수 없어요.'
  };

  /** 당일 방문 결정적 ID — 차트번호 우선, 없으면 예약 id (같은 차트번호+날짜 1건) */
  function deskVisitId(date, chartNo, apptId) {
    var d = String(date || '').replace(/-/g, '');
    var c = String(chartNo || '').trim().replace(/[^0-9A-Za-z가-힣_-]/g, '');
    return 'desk_' + d + '_' + (c ? 'c' + c : 'a' + String(apptId || '').replace(/[^0-9A-Za-z_-]/g, ''));
  }
  /** 오늘 방문 중 이 예약과 이어 붙일 것: appointmentId 일치 → 예약 visitId → 같은 차트번호(날짜 같음) */
  function findTodayVisit(appt, visits) {
    if (!appt) return null;
    var list = (visits || []).filter(function (v) { return v && v.id && v.date === appt.date; });
    var i;
    for (i = 0; i < list.length; i++) if (list[i].appointmentId === appt.id) return list[i];
    if (appt.visitId) for (i = 0; i < list.length; i++) if (list[i].id === appt.visitId) return list[i];
    var cn = String(appt.chartNo || '').trim();
    if (cn) for (i = 0; i < list.length; i++) if (String(list[i].chartNo || '').trim() === cn) return list[i];
    return null;
  }
  /** 접수 가능한 예약 상태: 확정(예약판 STATUS_ACTIONS confirmed → arrived) · 이미 내원(방문 연결만) */
  function canArrive(appt) { return !!appt && (appt.status === 'confirmed' || appt.status === 'arrived'); }
  /**
   * 예약 → 접수 계획.
   * @returns {ok, reason?, visitId, createVisit:boolean, visitPayload?, visitPatch?, apptPatch}
   *   createVisit=true 면 visitPayload 로 새 문서(결정적 ID — 트랜잭션에서 이미 있으면 연결만),
   *   false 면 기존 방문에 visitPatch(데스크 필드가 비어 있을 때만 채움).
   */
  function arrivalPlan(appt, visitsToday, ctx) {
    ctx = ctx || {};
    if (!appt || !appt.id) return { ok: false, reason: 'NOTFOUND' };
    if (!canArrive(appt)) return { ok: false, reason: 'NOT_CONFIRMED' };
    var now = ctx.now || new Date().toISOString();
    var by = { name: ctx.name || '', email: ctx.email || '' };
    var existing = findTodayVisit(appt, visitsToday);
    var visitId = existing ? existing.id : deskVisitId(appt.date, appt.chartNo, appt.id);
    var apptPatch = { visitId: visitId, updatedAt: now, updatedBy: by };
    if (appt.status !== 'arrived') {
      apptPatch.status = 'arrived';
      apptPatch.history = (appt.history || []).concat([{ at: now, by: by.name, email: by.email, from: appt.status || '', to: 'arrived', note: '현황판 접수' }]);
    }
    var desk = { deskStatus: 'waiting', arrivedAt: now, deskUpdatedAt: now, deskUpdatedBy: byName(ctx) };
    if (existing) {
      var vp = {};
      if (!existing.deskStatus) { vp.deskStatus = 'waiting'; vp.deskUpdatedAt = now; vp.deskUpdatedBy = byName(ctx); }
      if (!existing.arrivedAt) vp.arrivedAt = now;
      if (!existing.appointmentId) vp.appointmentId = appt.id;
      return { ok: true, visitId: visitId, createVisit: false, visitPatch: vp, apptPatch: apptPatch };
    }
    return { ok: true, visitId: visitId, createVisit: true, visitPayload: newVisitPayload(appt, ctx, desk), apptPatch: apptPatch };
  }
  /** 접수 때 만드는 방문 문서 — 상담 차트 새 방문과 같은 모양(newDraft + 예약 프리필 + buildVisitPayload) + 데스크 필드 */
  function newVisitPayload(appt, ctx, desk) {
    var now = ctx.now || new Date().toISOString();
    var by = byName(ctx);
    var base;
    if (CCL && typeof CCL.newDraft === 'function') {
      var d = CCL.newDraft({ chartNo: appt.chartNo, patientName: appt.name, date: appt.date, appointmentId: appt.id });
      CCL.applyAppointmentPrefill(d, appt, { inferCategory: ctx.inferCategory || null });
      d.doctorId = '';
      base = CCL.buildVisitPayload(d, { isNew: true, status: 'draft', now: now, by: by });
    } else {
      base = { chartNo: String(appt.chartNo || '').trim(), patientName: String(appt.name || '').trim(), date: appt.date, status: 'draft',
        appointmentId: appt.id, createdAt: now, createdBy: by, updatedAt: now, updatedBy: by };
    }
    if (trackById(appt.track)) base.track = appt.track;
    return Object.assign(base, desk);
  }
  var ARRIVE_MESSAGES = {
    NOT_CONFIRMED: '확정된 예약만 접수할 수 있어요 — 예약판에서 먼저 확정(예약금 확인)해 주세요.',
    NOTFOUND: '예약을 찾을 수 없어요.', CHANGED: '그 사이 예약이 바뀌었어요 — 화면을 다시 확인해 주세요.'
  };

  /** 카드 → 상담 차트 이동 인자. 차트번호가 없으면 needsConfirm(이름으로 새 방문 열기 안내) */
  function chartTarget(item) {
    if (!item) return { ok: false, reason: 'NOITEM' };
    var chartNo = String(item.chartNo || '').trim(), name = String(item.name || '').trim();
    if (!chartNo && !name) return { ok: false, reason: 'NONAME', message: '차트번호·이름이 없는 카드예요.' };
    var args = { chartNo: chartNo, name: name };
    if (item.apptId) args.appointmentId = item.apptId;
    if (item.visitId) args.visitId = item.visitId;
    return { ok: true, args: args, needsConfirm: !chartNo, message: chartNo ? '' : '차트번호 없음 — 상담 차트에서 「' + name + '」 이름으로 새 방문을 열까요?' };
  }

  return {
    DESK_STATUSES: DESK_STATUSES, DESK_LABELS: DESK_LABELS, RESERVE_STATUSES: RESERVE_STATUSES, APPT_LABELS: APPT_LABELS,
    TRACKS: TRACKS, FILTERS: FILTERS, COUNTERS: COUNTERS, PAY_MESSAGES: PAY_MESSAGES, ARRIVE_MESSAGES: ARRIVE_MESSAGES,
    kstToday: kstToday, kstHm: kstHm, minutesOf: minutesOf, trackById: trackById, trackColor: trackColor, trackLabel: trackLabel,
    trackOfVisit: trackOfVisit, deskStatusOf: deskStatusOf, stageOfVisit: stageOfVisit, moneyOf: moneyOf, moneySummary: moneySummary, fmtWon: fmtWon,
    buildBoard: buildBoard, counterMatch: counterMatch, counterCol: counterCol, canDeskTransit: canDeskTransit, deskPatch: deskPatch, paymentPatch: paymentPatch,
    deskVisitId: deskVisitId, findTodayVisit: findTodayVisit, canArrive: canArrive, arrivalPlan: arrivalPlan, chartTarget: chartTarget
  };
});
