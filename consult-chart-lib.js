/* ===========================================================
   consult-chart-lib.js — 통합앱 「🩺 상담 차트」 순수 로직 (2026-12-21 · Phase 1)
   -----------------------------------------------------------
   화면·Firestore 없음 (Node 테스트 대상: test/consult/).
   화면은 consult-chart-tab.js (window.ConsultChartTab).

   · 오더 검색(searchProcs) · 오더 생성/수량(orderFromProc·setOrderQty)
   · 금액 계산(computePayment — 합계·할인·예약금·잔금·부가세 참고값)
   · 베가스 복사 텍스트(buildVegasCopy)
   · 타임라인 필터·정렬(filterTimeline·sortVisits·monthsOf) · 환자 목록 묶기(groupPatients)
   · consultClients 문서 병합(addCaution·deactivateCaution·addMemo·toggleMemoPin·removeMemo·sortMemos)
   · 저장 payload 조립(buildVisitPayload) · 수납 상태(applyPaymentStatus)

   ⚠️ visits 의 기존 필드 이름·형식은 바꾸지 않는다(추가만).
      confirmedOrders[].price 는 그 오더의 총액(원) — erp-roi.js orderRevenue 가 그대로 매출로 읽는다.
   =========================================================== */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;   // Node 테스트
  if (root) root.ConsultChartLib = api;                                     // 브라우저
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function () {
  'use strict';

  var CATEGORIES = ['시술', '수액', '주사', '검사', '보험', '상담'];
  var VISIT_TYPES = { first: '초진', revisit: '재진' };
  var WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

  // ── 기본 헬퍼 ───────────────────────────────────────────────
  function toInt(v) {
    var n = Math.round(Number(String(v == null ? '' : v).replace(/[^\d.\-]/g, '')));
    return isFinite(n) && n > 0 ? n : 0;
  }
  function won(n) {
    n = Math.round(Number(n) || 0);
    return n.toLocaleString('en-US');
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function norm(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/[\s()·\-_/\[\],.]+/g, '');
  }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function ymd(d) {
    d = d instanceof Date ? d : new Date(d);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function hm(d) {
    d = d instanceof Date ? d : new Date(d);
    if (isNaN(d.getTime())) return '';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  /** 'YYYY-MM-DD' → 'YYYY-MM-DD(요일)'. 형식이 다르면 그대로 */
  function dateWithDay(s) {
    s = String(s || '').slice(0, 10);
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return s;
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return s + '(' + WEEKDAYS[d.getDay()] + ')';
  }
  /** Firestore 가 받지 않는 undefined 를 재귀로 뺀다 (입력 불변) */
  function stripUndefined(v) {
    if (Array.isArray(v)) return v.map(stripUndefined);
    if (v && typeof v === 'object' && !(v instanceof Date) && Object.getPrototypeOf(v) === Object.prototype) {
      var out = {};
      Object.keys(v).forEach(function (k) { if (v[k] !== undefined) out[k] = stripUndefined(v[k]); });
      return out;
    }
    return v;
  }

  // ── 오더 ──────────────────────────────────────────────────
  function defaultDisplayName(p) {
    if (!p) return '';
    return (p.name && p.treatmentName && p.name !== p.treatmentName) ? (p.treatmentName + ' · ' + p.name) : (p.name || p.treatmentName || '');
  }
  /**
   * _procCache(active!==false) 에서 표시명·분류·시술명·코드·태그를 훑는다 (공백·괄호 무시).
   * 여러 단어면 모두 포함된 것만. 표시명 앞부분 일치가 위로.
   */
  function searchProcs(procs, query, displayName, limit) {
    displayName = displayName || defaultDisplayName;
    limit = limit || 30;
    var words = String(query || '').trim().split(/\s+/).map(norm).filter(Boolean);
    if (!words.length) return [];
    var scored = [];
    (procs || []).forEach(function (p) {
      if (!p || p.active === false) return;
      var name = displayName(p);
      var hay = norm([name, p.category, p.treatmentName, p.code, (p.tags || []).join(' ')].join(' '));
      for (var i = 0; i < words.length; i++) if (hay.indexOf(words[i]) < 0) return;
      var n = norm(name);
      var score = n.indexOf(words[0]) === 0 ? 0 : (n.indexOf(words[0]) > 0 ? 1 : 2);
      scored.push({ p: p, score: score, name: name });
    });
    scored.sort(function (a, b) { return a.score - b.score || a.name.localeCompare(b.name, 'ko'); });
    return scored.slice(0, limit).map(function (x) { return x.p; });
  }
  /** feeSchedule 파생 proc → confirmedOrders 항목 (기존 필드 이름 그대로 + code·qty·unitPrice·vatIncluded·depositApplied) */
  function orderFromProc(proc, orderId, displayName) {
    displayName = displayName || defaultDisplayName;
    var price = Math.round(Number(proc && proc.price) || 0);
    return {
      orderId: orderId, procId: (proc && proc.procId) || null, procName: displayName(proc), code: (proc && proc.code) || '',
      orderType: 'single', qty: 1, unitPrice: price, price: price, vatIncluded: !proc || proc.vatIncluded !== false,
      voucherRef: '', paymentStatus: 'pending', depositApplied: 0, vegasPaymentRef: '', note: ''
    };
  }
  function orderQty(o) { var q = toInt(o && o.qty); return q >= 1 ? q : 1; }
  /** 세트 오더의 단가 미입력(Phase 2) — price:null 은 0원이 아니라 '가격 확인 필요' */
  function isPricePending(o) {
    if (!o) return false;
    if (o.pricePending === true) return true;
    return o.price === null && (o.unitPrice === null || o.unitPrice === undefined);
  }
  /** 단가: unitPrice 가 있으면 그 값, 없으면(예전 오더) price ÷ qty */
  function orderUnitPrice(o) {
    if (!o) return 0;
    if (o.unitPrice != null && o.unitPrice !== '' && isFinite(Number(o.unitPrice))) return Math.round(Number(o.unitPrice));
    return Math.round((Number(o.price) || 0) / orderQty(o));
  }
  /** 수량 변경 → price = unitPrice × qty (입력 불변) */
  function setOrderQty(o, qty) {
    var q = Math.max(1, Math.floor(Number(qty) || 1));
    if (isPricePending(o)) return Object.assign({}, o, { qty: q, unitPrice: null, price: null, pricePending: true });
    var unit = orderUnitPrice(o);
    var out = Object.assign({}, o, { qty: q, unitPrice: unit, price: unit * q });
    return out;
  }
  function setOrderUnitPrice(o, unitPrice) {
    if (isPricePending(o) && String(unitPrice == null ? '' : unitPrice).trim() === '') return o;   // 빈칸 → 계속 가격 확인 필요
    var unit = toInt(unitPrice);
    var out = Object.assign({}, o, { qty: orderQty(o), unitPrice: unit, price: unit * orderQty(o) });
    delete out.pricePending;
    return out;
  }

  // ── 금액 ──────────────────────────────────────────────────
  /**
   * 합계 = 오더 price 합 · 잔금 = max(0, 합계 − 할인 − 예약금).
   * vat 참고값 = 부가세 포함(과세) 오더마다 (금액 − round(금액/1.1)) 합.
   * 단가 미입력(isPricePending) 오더는 합계에서 빼고 pendingCount 로 센다(0원으로 합산하지 않음).
   */
  function computePayment(orders, opts) {
    opts = opts || {};
    var subtotal = 0, taxable = 0, nonTaxable = 0, vat = 0, pendingCount = 0;
    (orders || []).forEach(function (o) {
      if (!o) return;
      if (isPricePending(o)) { pendingCount++; return; }
      var p = Math.max(0, Math.round(Number(o.price) || 0));
      subtotal += p;
      if (o.vatIncluded === false) nonTaxable += p;
      else { taxable += p; vat += p - Math.round(p / 1.1); }
    });
    var discount = toInt(opts.discount);
    var deposit = toInt(opts.deposit);
    var amountDue = Math.max(0, subtotal - discount - deposit);
    return { subtotal: subtotal, taxable: taxable, nonTaxable: nonTaxable, vat: vat, discount: discount, deposit: deposit, amountDue: amountDue, pendingCount: pendingCount };
  }
  /**
   * 저장용 payment 객체. status: 'waiting' | 'paid' | ''(미수납).
   * paid 는 잔금 전액(베가스 수납 확인) · method 'vegas'. waiting/'' 로 바꾸면 paid 0.
   */
  function applyPaymentStatus(prev, calc, status, nowIso) {
    prev = prev || {};
    var out = {
      subtotal: calc.subtotal, vat: calc.vat, discount: calc.discount, deposit: calc.deposit, amountDue: calc.amountDue,
      paid: 0, paidAt: '', method: '', status: ''
    };
    var st = status === undefined ? (prev.status || '') : status;
    if (st === 'paid') {
      out.status = 'paid';
      out.paid = status === 'paid' ? calc.amountDue : (toInt(prev.paid) || calc.amountDue);
      out.paidAt = status === 'paid' ? (nowIso || '') : (prev.paidAt || nowIso || '');
      out.method = 'vegas';
    } else if (st === 'waiting') {
      out.status = 'waiting';
    }
    return out;
  }
  /** 타임라인 카드 금액 줄: payment 가 있으면 그 값, 없으면 오더 합계로 계산 */
  function visitMoney(v) {
    var orders = (v && v.consultSection && v.consultSection.confirmedOrders) || [];
    var p = v && v.payment;
    var calc = computePayment(orders, p ? { discount: p.discount, deposit: p.deposit } : {});
    var subtotal = p && p.subtotal != null ? toInt(p.subtotal) : calc.subtotal;
    var discount = calc.discount, deposit = calc.deposit;
    var amountDue = p && p.amountDue != null ? toInt(p.amountDue) : calc.amountDue;
    var paid = p && p.status === 'paid' ? toInt(p.paid) : 0;
    return { subtotal: subtotal, discount: discount, deposit: deposit, amountDue: amountDue, paid: paid,
      unpaid: Math.max(0, amountDue - paid), status: (p && p.status) || '' };
  }

  // ── 방문 읽기 헬퍼 ─────────────────────────────────────────
  function visitNote(v) {
    var c = (v && v.consultSection) || {}, d = (v && v.doctorSection) || {};
    return String(c.consultNote || d.progressNote || d.freeNote || '');
  }
  function visitDoctor(v) {
    return String((v && (v.doctorName || v.consultantName || v.createdBy)) || '');
  }
  function visitTypeOf(v) {
    var t = (v && (v.visitType || (v.doctorSection && v.doctorSection.visitType))) || '';
    return t === 'first' || t === 'revisit' ? t : '';
  }
  function visitTags(v) {
    return ((v && v.doctorSection && v.doctorSection.diagnosis) || []).map(function (x) { return x && x.tag; }).filter(Boolean);
  }
  function sortVisits(visits) {
    return (visits || []).slice().sort(function (a, b) {
      return String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
  }
  function monthsOf(visits) {
    var seen = {};
    (visits || []).forEach(function (v) { var m = String(v.date || '').slice(0, 7); if (/^\d{4}-\d{2}$/.test(m)) seen[m] = 1; });
    return Object.keys(seen).sort().reverse();
  }
  /** filter: {month:'YYYY-MM'|'' , type:'all'|'first'|'revisit', q:''} → date 내림차순 */
  function filterTimeline(visits, filter) {
    filter = filter || {};
    var q = norm(filter.q);
    return sortVisits((visits || []).filter(function (v) {
      if (filter.month && String(v.date || '').slice(0, 7) !== filter.month) return false;
      if (filter.type && filter.type !== 'all' && visitTypeOf(v) !== filter.type) return false;
      if (q) {
        var orders = ((v.consultSection && v.consultSection.confirmedOrders) || []).map(function (o) { return o.procName; }).join(' ');
        var hay = norm([visitNote(v), visitTags(v).join(' '), orders, v.chiefComplaint, visitDoctor(v)].join(' '));
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    }));
  }
  /** 최근 방문 목록 → 환자(chartNo|patientName)별 묶음 (최근 방문일 내림차순) + 검색 */
  function groupPatients(visits, query) {
    var map = {}, order = [];
    sortVisits(visits).forEach(function (v) {
      var key = (v.chartNo || '') + '|' + (v.patientName || '');
      if (key === '|') return;
      if (!map[key]) {
        map[key] = { key: key, chartNo: v.chartNo || '', patientName: v.patientName || '', lastDate: v.date || '', count: 0, lastTags: visitTags(v) };
        order.push(key);
      }
      map[key].count++;
    });
    var q = norm(query);
    return order.map(function (k) { return map[k]; }).filter(function (p) {
      return !q || norm(p.chartNo).indexOf(q) >= 0 || norm(p.patientName).indexOf(q) >= 0;
    });
  }

  // ── 베가스 복사 ────────────────────────────────────────────
  /**
   * [YYYY-MM-DD 담당의]
   * 노트 원문
   * • 상병: 태그1, 태그2
   * - 오더명 (금액원, 부가세 포함|비과세)
   * 합계 … · 할인 … · 예약금 … · 잔금 …
   */
  function buildVegasCopy(v) {
    v = v || {};
    var lines = [];
    var who = v.doctorName || v.consultantName || '';
    var date = String(v.date || '').slice(0, 10);
    var head = [date, who].filter(Boolean).join(' ');
    if (head) lines.push('[' + head + ']');
    var note = visitNote(v).replace(/\s+$/, '');
    if (note) lines.push(note);
    var tags = visitTags(v);
    if (tags.length) lines.push('• 상병: ' + tags.join(', '));
    var orders = ((v.consultSection && v.consultSection.confirmedOrders) || []).filter(function (o) { return o && (o.procName || o.price); });
    orders.forEach(function (o) {
      var q = orderQty(o);
      lines.push('- ' + (o.procName || '') + (q > 1 ? ' ×' + q : '') + ' (' + won(o.price) + '원, ' + (o.vatIncluded === false ? '비과세' : '부가세 포함') + ')');
    });
    if (orders.length || v.payment) {
      var m = visitMoney(v);
      lines.push('합계 ' + won(m.subtotal) + ' · 할인 ' + won(m.discount) + ' · 예약금 ' + won(m.deposit) + ' · 잔금 ' + won(m.amountDue));
    }
    return lines.join('\n');
  }

  // ── consultClients (환자 단위: 주의·공유 메모) ───────────────
  /** 문서 id = chartNo (없으면 'name:'+이름). '/' 는 id 에 못 쓰므로 '_' 로 */
  function clientDocId(chartNo, name) {
    var cn = String(chartNo || '').trim();
    var id = cn ? cn : (String(name || '').trim() ? 'name:' + String(name).trim() : '');
    return id.replace(/\//g, '_');
  }
  function baseClient(doc, chartNo, name) {
    doc = doc || {};
    var out = {
      chartNo: doc.chartNo || String(chartNo || '').trim(),
      name: doc.name || String(name || '').trim(),
      cautions: Array.isArray(doc.cautions) ? doc.cautions.slice() : [],
      memos: Array.isArray(doc.memos) ? doc.memos.slice() : []
    };
    // Phase 3 (2/3) — 선택 필드: 있을 때만 (기존 문서·기존 테스트 모양 그대로)
    var ph = doc.phone ? normalizePhone(doc.phone) : '';
    if (ph) out.phone = ph;
    return out;
  }

  // ── 전화번호 (consultClients.phone · Phase 3 2/3, 2026-12-23) ──
  /** 숫자만 남긴다(하이픈·공백·괄호 제거). +82 / 82 국가번호는 0 으로. 숫자가 없으면 '' */
  function normalizePhone(v) {
    var d = String(v == null ? '' : v).replace(/\D/g, '');
    if (/^82(1|2|[3-6]\d|70)/.test(d) && d.length >= 10 && d.length <= 12) d = '0' + d.slice(2);
    return d.slice(0, 15);
  }
  /** 저장된 숫자 → 화면 표시(010-1234-5678 · 02-123-4567 · 070-…). 모르는 형태는 숫자 그대로 */
  function formatPhone(v) {
    var d = normalizePhone(v);
    if (!d) return '';
    if (/^02/.test(d)) {
      if (d.length === 9) return d.slice(0, 2) + '-' + d.slice(2, 5) + '-' + d.slice(5);
      if (d.length === 10) return d.slice(0, 2) + '-' + d.slice(2, 6) + '-' + d.slice(6);
      return d;
    }
    if (/^0/.test(d)) {
      if (d.length === 10) return d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6);
      if (d.length === 11) return d.slice(0, 3) + '-' + d.slice(3, 7) + '-' + d.slice(7);
    }
    return d;
  }
  /** 저장해도 되는 번호인지 (빈 값 = 지우기 허용) — 0 으로 시작 9~11자리 */
  function isValidPhone(v) {
    var d = normalizePhone(v);
    return d === '' || /^0\d{8,10}$/.test(d);
  }
  /** 검색어가 전화번호 같은지 — 01x 로 시작 10~11자리, 또는 하이픈이 들어간 0 시작 9자리 이상 */
  function isPhoneQuery(q) {
    var raw = String(q || '').trim();
    var d = normalizePhone(raw);
    if (/^01\d{8,9}$/.test(d)) return true;
    return /[-\s]/.test(raw) && /^[\d\s\-()+]+$/.test(raw) && /^0\d{8,10}$/.test(d);
  }
  /** consultClients 에 전화번호 저장(빈 값이면 지움 = null) → 새 문서 */
  /** ctx.onlyIfEmpty: 이미 번호가 있으면 그대로 둔다(자동 입력용 — 사람이 넣은 번호를 덮지 않게) */
  function setClientPhone(doc, phone, ctx) {
    ctx = ctx || {};
    var out = baseClient(doc, ctx.chartNo, ctx.name);
    var d = normalizePhone(phone);
    if (ctx.onlyIfEmpty && out.phone) return out;
    out.phone = d || null;
    out.updatedAt = ctx.now || ''; out.updatedBy = ctx.by || '';
    return out;
  }

  // ── URL 바로 열기 (?open=consult&patient= | &draft=) · Phase 3 2/3 ──
  /** 문서 id 로 쓸 수 있는 값만 (빈 값·'/'·200자 초과·'.'/'..' 거부) */
  function safeDocId(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s || s.length > 200 || s.indexOf('/') >= 0 || s === '.' || s === '..' || /^__.*__$/.test(s)) return '';
    return s;
  }
  /**
   * location.search → { open:'crm' } | { open:'consult', patient, draft } | null
   *   patient = consultClients 문서 id (chartNo 또는 'name:이름'), draft = consultLinkDrafts 문서 id(threadId).
   *   둘 다 오면 patient 우선. 값이 이상하면 '' (그냥 상담 차트 검색 화면).
   */
  function parseOpenQuery(search) {
    var p;
    try { p = new URLSearchParams(String(search || '')); } catch (_) { return null; }
    var open = String(p.get('open') || '').trim();
    if (open === 'crm') return { open: 'crm' };
    if (open !== 'consult') return null;
    var patient = safeDocId(p.get('patient'));
    var draft = patient ? '' : safeDocId(p.get('draft'));
    return { open: 'consult', patient: patient, draft: draft };
  }
  /** Firestore Timestamp | Date | ISO 문자열 | 숫자(ms) → ms (모르면 null) */
  function toMillis(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v.getTime();
    if (typeof v.toMillis === 'function') { try { return v.toMillis(); } catch (_) { return null; } }
    if (typeof v.seconds === 'number') return v.seconds * 1000 + Math.floor((v.nanoseconds || 0) / 1e6);
    if (typeof v._seconds === 'number') return v._seconds * 1000;
    var t = Date.parse(String(v));
    return isNaN(t) ? null : t;
  }
  var DRAFT_MAX_AGE_DAYS = 7;
  /**
   * consultLinkDrafts/{threadId} 문서 → 신규 환자 폼 값
   *   → { ok:true, name, phone(숫자), phoneDisplay, channel, summary, noteLine }
   *   | { ok:false, reason:'missing'|'stale'|'empty' }
   *   createdAt 이 없으면 나이를 모르므로 통과, maxAgeDays(기본 7일) 이상이면 stale.
   */
  function draftToForm(doc, now, maxAgeDays) {
    if (!doc) return { ok: false, reason: 'missing' };
    var nowMs = toMillis(now == null ? Date.now() : now);
    var maxDays = maxAgeDays == null ? DRAFT_MAX_AGE_DAYS : Number(maxAgeDays);
    var created = toMillis(doc.createdAt);
    if (created != null && nowMs != null && nowMs - created >= maxDays * 86400000) return { ok: false, reason: 'stale' };
    var name = String(doc.name || '').trim().slice(0, 40);
    if (name === '이름없음' || name === '이름 없음') name = '';
    var phone = normalizePhone(doc.phone);
    if (!isValidPhone(phone)) phone = '';
    var channel = String(doc.channel || '').trim().slice(0, 30);
    var summary = String(doc.summary || '').trim().slice(0, 1000);
    if (!name && !phone) return { ok: false, reason: 'empty' };
    return {
      ok: true, name: name, phone: phone, phoneDisplay: formatPhone(phone), channel: channel, summary: summary,
      noteLine: draftNoteLine(channel, summary)
    };
  }
  /** 상담 노트 초안 한 줄: [문의] 채널 · 요약 (둘 다 없으면 '') */
  function draftNoteLine(channel, summary) {
    channel = String(channel || '').trim(); summary = String(summary || '').trim();
    if (!channel && !summary) return '';
    return '[문의' + (channel ? ' · ' + channel : '') + '] ' + summary;
  }
  function activeCautions(doc) {
    return ((doc && doc.cautions) || []).filter(function (c) { return c && c.active !== false && String(c.text || '').trim(); });
  }
  /** 주의 추가 → 새 문서 (같은 문구가 이미 active 면 그대로) */
  function addCaution(doc, ctx) {
    var out = baseClient(doc, ctx.chartNo, ctx.name);
    var text = String(ctx.text || '').trim().slice(0, 300);
    if (!text) return out;
    if (activeCautions(out).some(function (c) { return c.text === text; })) return out;
    out.cautions.push({ id: ctx.id, text: text, active: true, updatedBy: ctx.by || '', updatedAt: ctx.now || '' });
    out.updatedAt = ctx.now || ''; out.updatedBy = ctx.by || '';
    return out;
  }
  /** 주의 삭제 = active:false (이력 보존) */
  function deactivateCaution(doc, id, ctx) {
    ctx = ctx || {};
    var out = baseClient(doc);
    out.cautions = out.cautions.map(function (c) {
      return c && c.id === id ? Object.assign({}, c, { active: false, updatedBy: ctx.by || '', updatedAt: ctx.now || '' }) : c;
    });
    out.updatedAt = ctx.now || ''; out.updatedBy = ctx.by || '';
    return out;
  }
  function addMemo(doc, ctx) {
    var out = baseClient(doc, ctx.chartNo, ctx.name);
    var text = String(ctx.text || '').trim().slice(0, 1000);
    if (!text) return out;
    out.memos.push({ id: ctx.id, text: text, author: ctx.by || '', role: ctx.role || '', at: ctx.now || '', pinned: false, color: ctx.color || '' });
    out.updatedAt = ctx.now || ''; out.updatedBy = ctx.by || '';
    return out;
  }
  function toggleMemoPin(doc, id, ctx) {
    ctx = ctx || {};
    var out = baseClient(doc);
    out.memos = out.memos.map(function (m) { return m && m.id === id ? Object.assign({}, m, { pinned: !m.pinned }) : m; });
    out.updatedAt = ctx.now || ''; out.updatedBy = ctx.by || '';
    return out;
  }
  function removeMemo(doc, id, ctx) {
    ctx = ctx || {};
    var out = baseClient(doc);
    out.memos = out.memos.filter(function (m) { return !(m && m.id === id); });
    out.updatedAt = ctx.now || ''; out.updatedBy = ctx.by || '';
    return out;
  }
  /** 핀 먼저 → 최신순 */
  function sortMemos(memos) {
    return (memos || []).filter(Boolean).slice().sort(function (a, b) {
      if (!!b.pinned !== !!a.pinned) return b.pinned ? 1 : -1;
      return String(b.at || '').localeCompare(String(a.at || ''));
    });
  }

  // ── 저장 payload ───────────────────────────────────────────
  /**
   * draft(화면 상태) → visits 문서에 쓸 payload. _chartingSaveVisit 과 같은 섹션별 편집 제한.
   * opts: {isNew, canDoctor, canConsult, canStaff, status, now, by, paymentStatus(undefined=유지)}
   *  · 신규: 3섹션 전체 + createdAt/By
   *  · 기존: 헤더 + 편집 가능한 섹션만, 스탭 섹션 권한이 없으면 'staffSection.prepCards' 만
   *  · 헤더 추가 필드(chiefComplaint·visitType·category·doctorName·consultantName·doctorId·consultantId·payment)는
   *    편집 가능한 섹션(원장·상담)이 하나라도 있을 때만
   */
  function buildVisitPayload(draft, opts) {
    var d = draft || {};
    var now = opts.now, by = opts.by;
    var orders = ((d.consultSection && d.consultSection.confirmedOrders) || []).map(function (o) {
      var q = orderQty(o);
      // 단가 미입력은 숫자로 바꾸지 않는다(0원 매출 방지) — 화면 save() 가 저장 전에 막는다
      if (isPricePending(o)) return Object.assign({}, o, { qty: q, unitPrice: null, price: null, pricePending: true, vatIncluded: o.vatIncluded !== false, depositApplied: toInt(o.depositApplied) });
      var unit = orderUnitPrice(o);
      return Object.assign({}, o, { qty: q, unitPrice: unit, price: unit * q, vatIncluded: o.vatIncluded !== false,
        depositApplied: toInt(o.depositApplied) });
    });
    var consultSection = Object.assign({}, d.consultSection || {}, { confirmedOrders: orders, updatedBy: by, updatedAt: now });
    var doctorSection = Object.assign({}, d.doctorSection || {}, { updatedBy: by, updatedAt: now });
    if (d.visitType === 'first' || d.visitType === 'revisit') doctorSection.visitType = d.visitType;
    doctorSection.diagnosis = (doctorSection.diagnosis || []).map(function (x) {
      return Object.assign({ tag: '', detail: '', kcd: '' }, x);
    });
    var staffSection = Object.assign({}, d.staffSection || {}, { updatedBy: by, updatedAt: now });
    var calc = computePayment(orders, { discount: d.payment && d.payment.discount, deposit: d.payment && d.payment.deposit });
    var payment = applyPaymentStatus(d.payment, calc, opts.paymentStatus, now);
    var header = {
      chiefComplaint: String(d.chiefComplaint || ''), visitType: d.visitType === 'revisit' ? 'revisit' : (d.visitType === 'first' ? 'first' : ''),
      category: CATEGORIES.indexOf(d.category) >= 0 ? d.category : '',
      doctorName: String(d.doctorName || ''), consultantName: String(d.consultantName || ''),
      doctorId: String(d.doctorId || ''), consultantId: String(d.consultantId || ''), payment: payment
    };
    if (String(d.appointmentId || '').trim()) header.appointmentId = String(d.appointmentId).trim();
    var base = { chartNo: String(d.chartNo || '').trim(), patientName: String(d.patientName || '').trim(), date: d.date, status: opts.status, updatedAt: now, updatedBy: by };
    var p;
    if (opts.isNew) {
      p = Object.assign(base, header, { doctorSection: doctorSection, consultSection: consultSection, staffSection: staffSection, createdAt: now, createdBy: by });
    } else {
      p = base;
      if (opts.canDoctor || opts.canConsult) Object.assign(p, header);
      if (opts.canDoctor) p.doctorSection = doctorSection;
      if (opts.canConsult) p.consultSection = consultSection;
      if (opts.canStaff) p.staffSection = staffSection;
      else p['staffSection.prepCards'] = (d.staffSection && d.staffSection.prepCards) || [];
    }
    return stripUndefined(p);
  }
  /** 빈 오늘 입력 draft */
  function newDraft(ctx) {
    ctx = ctx || {};
    return {
      chartNo: String(ctx.chartNo || '').trim(), patientName: String(ctx.patientName || '').trim(), date: ctx.date || '',
      status: 'draft', visitType: ctx.visitType || 'revisit', category: '시술', chiefComplaint: '',
      doctorName: ctx.doctorName || '', consultantName: '', doctorId: ctx.doctorId || '', consultantId: '',
      doctorSection: { visitType: ctx.visitType || 'revisit', diagnosis: [], treatmentPlan: [], todayProcedures: [], progressNote: '', freeNote: '' },
      consultSection: { consultNote: '', confirmedOrders: [], extraMemo: '' },
      staffSection: { photos: [], prepCards: [], generalMemo: '' },
      payment: { discount: 0, deposit: 0, status: '' },
      appointmentId: String(ctx.appointmentId || '')
    };
  }
  // ── 예약판 → 새 방문 초안 프리필 (자체 예약판 Phase 1-A 3/3) ──
  var TRACK_DOCTOR = { yoo: '유경훈', kim: '김민정', care: '' };
  var TRACK_LABEL = { yoo: '유경훈', kim: '김민정', care: '관리·수액' };
  /** BookingLib.inferCategory 와 같은 규칙의 폴백 */
  function inferCategoryLocal(treatment, trackId) {
    var t = String(treatment || '').replace(/\s+/g, '');
    if (/검사/.test(t)) return '검사';
    if (/수액|항노화|백옥|신데렐라|마늘주사|비타민주사|태반/.test(t)) return '수액';
    if (/주사|보톡스|보톨|필러|스킨부스터|리쥬란|쥬베룩|엑소좀|윤곽주사/.test(t)) return '주사';
    if (!t && trackId === 'care') return '수액';
    return '시술';
  }
  /** 예약 메모 한 줄: [예약] 날짜 시작 트랙 · 시술 · 메모: … */
  function appointmentNoteLine(ap, trackLabel) {
    ap = ap || {};
    var tl = trackLabel != null ? trackLabel : (TRACK_LABEL[ap.track] || String(ap.track || ''));
    return '[예약] ' + (ap.date || '') + ' ' + (ap.start || '') + ' ' + tl + ' · ' + (ap.treatment || '') + (ap.note ? ' · 메모: ' + ap.note : '');
  }
  /**
   * 새 방문 초안에 예약 정보를 채운다 (draft 를 직접 고치고 돌려줌).
   * opts.inferCategory(treatment, track) 가 있으면 그것을(BookingLib), 없으면 로컬 규칙.
   */
  function applyAppointmentPrefill(draft, ap, opts) {
    if (!draft || !ap) return draft;
    opts = opts || {};
    var infer = typeof opts.inferCategory === 'function' ? opts.inferCategory : inferCategoryLocal;
    draft.appointmentId = String(ap.id || '');
    draft.visitType = 'revisit';
    draft.doctorSection = draft.doctorSection || {};
    draft.doctorSection.visitType = 'revisit';
    draft.chiefComplaint = '';
    var cat = infer(ap.treatment, ap.track);
    draft.category = CATEGORIES.indexOf(cat) >= 0 ? cat : '시술';
    if (Object.prototype.hasOwnProperty.call(TRACK_DOCTOR, ap.track)) draft.doctorName = TRACK_DOCTOR[ap.track];
    draft.payment = draft.payment || { discount: 0, deposit: 0, status: '' };
    draft.payment.deposit = ap.deposit && ap.deposit.matched ? (Number(ap.depositAmount) || 0) : 0;
    draft.consultSection = draft.consultSection || { consultNote: '', confirmedOrders: [], extraMemo: '' };
    draft.consultSection.consultNote = appointmentNoteLine(ap, opts.trackLabel);
    return draft;
  }
  // ── 담당의 기본값·선택지 (2026-12-23 IMG_6019 — 공용계정 이름이 담당의로 들어가던 문제) ──
  var DOCTORS = ['유경훈', '김민정'];
  /** 새 방문 담당의 기본값: 공용계정(role 'shared')·이름 '공용계정' 은 빈값, 개인계정은 예전처럼 본인 이름 */
  function defaultDoctorName(user) {
    var u = user || {};
    var nm = String(u.name || '').trim();
    // 업무용 원장 공용계정(dr1@ → 김민정, role-accounts.js)은 역할표의 원장 이름
    if (u.defaultDoctorName && DOCTORS.indexOf(u.defaultDoctorName) >= 0) return u.defaultDoctorName;
    if (u.role === 'shared' || nm === '공용계정') return '';
    return nm;
  }
  /** 담당의 select 선택지 — 원장 목록 + (목록에 없는) 지금 값은 그대로 보존 */
  function doctorOptions(current) {
    var cur = String(current || '').trim();
    var list = DOCTORS.slice();
    if (cur && list.indexOf(cur) < 0) list.push(cur);
    return list;
  }
  var PREP_LABEL = { waiting: '대기', preparing: '준비중', prepared: '준비완료', done: '시술완료' };
  /** 스텝 창 요약: 준비 카드 상태별 건수 */
  function prepSummary(cards) {
    var out = { total: 0, waiting: 0, preparing: 0, prepared: 0, done: 0 };
    (cards || []).forEach(function (c) {
      if (!c) return;
      var st = PREP_LABEL[c.status] ? c.status : 'waiting';
      out.total++; out[st]++;
    });
    return out;
  }
  /** 진단 태그 추가 (중복 무시) → 새 배열 */
  function addDiagTag(list, tag) {
    var t = String(tag || '').trim().slice(0, 60);
    list = (list || []).slice();
    if (!t || list.some(function (x) { return x && x.tag === t; })) return list;
    list.push({ tag: t, detail: '', kcd: '' });
    return list;
  }

  return {
    CATEGORIES: CATEGORIES, VISIT_TYPES: VISIT_TYPES,
    applyAppointmentPrefill: applyAppointmentPrefill, appointmentNoteLine: appointmentNoteLine, inferCategoryLocal: inferCategoryLocal,
    toInt: toInt, won: won, esc: esc, norm: norm, ymd: ymd, hm: hm, dateWithDay: dateWithDay, stripUndefined: stripUndefined,
    searchProcs: searchProcs, orderFromProc: orderFromProc, orderQty: orderQty, isPricePending: isPricePending, orderUnitPrice: orderUnitPrice,
    setOrderQty: setOrderQty, setOrderUnitPrice: setOrderUnitPrice,
    computePayment: computePayment, applyPaymentStatus: applyPaymentStatus, visitMoney: visitMoney,
    visitNote: visitNote, visitDoctor: visitDoctor, visitTypeOf: visitTypeOf, visitTags: visitTags,
    sortVisits: sortVisits, monthsOf: monthsOf, filterTimeline: filterTimeline, groupPatients: groupPatients,
    buildVegasCopy: buildVegasCopy,
    clientDocId: clientDocId, activeCautions: activeCautions, addCaution: addCaution, deactivateCaution: deactivateCaution,
    addMemo: addMemo, toggleMemoPin: toggleMemoPin, removeMemo: removeMemo, sortMemos: sortMemos,
    buildVisitPayload: buildVisitPayload, newDraft: newDraft, addDiagTag: addDiagTag,
    normalizePhone: normalizePhone, formatPhone: formatPhone, isValidPhone: isValidPhone, isPhoneQuery: isPhoneQuery, setClientPhone: setClientPhone,
    safeDocId: safeDocId, parseOpenQuery: parseOpenQuery, toMillis: toMillis, draftToForm: draftToForm, draftNoteLine: draftNoteLine,
    DRAFT_MAX_AGE_DAYS: DRAFT_MAX_AGE_DAYS,
    DOCTORS: DOCTORS, defaultDoctorName: defaultDoctorName, doctorOptions: doctorOptions, PREP_LABEL: PREP_LABEL, prepSummary: prepSummary
  };
});
