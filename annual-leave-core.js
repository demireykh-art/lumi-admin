/* ===========================================================
   annual-leave-core.js — 입사일 주기 연차 계산 (화면·Firestore 없음)
   -----------------------------------------------------------
   · 통합앱 staff.html 은 <script> 로, 관리자앱 hr-attendance.js 는 전역 AnnualLeaveCore 로 쓴다.
   · Node 단위 테스트(test/leave/annual-cycle.test.mjs)도 같은 파일을 require 한다.
   · 두 앱이 반드시 같은 값을 내야 하므로 계산 규칙은 이 파일에만 둔다.

   규칙
   · 주기 = [입사기념일, 다음 기념일). 0번째 주기(1년 미만) 법정 T=11,
     k번째(k≥1) 법정 T=min(15+floor((k-1)/2), 25).
   · 주기별 (이월 + 사용) − 부여 초과분을 다음 주기로 이월(끌어쓰기).
   · 사용일 = 개인 신청(승인+대기, 오프 제외, 반차 0.5, 날짜별 상태 dateStatuses 우선)
            + 병원 자체휴무(clinicSchedule type 'closed') — 하루 1일.
     - 그날 개인 연차·반차가 이미 있으면 자체휴무를 더하지 않는다. 하루 상한 1일.
     - 입사일 이전 · 퇴사일(resignDate) 이후 날짜 제외. 테스트 계정(isTestAccount) 제외.
     - 일요일(정기휴무)에 잘못 지정된 자체휴무는 근무일이 아니므로 제외.
     - 자체휴무는 계산에서만 더한다(leaveRequests 에 가짜 신청을 만들지 않는다).
   · 부여일수: annualLeaveByCycle[k] 가 있으면 그 주기만 덮어쓴다. 없으면 법정 T.
     예전 단일 값 emp.annualLeave 는 LEGACY_ANCHOR 날짜가 속한 주기 한 곳에만 적용된다
     (= 이 기능 배포 시점의 '현재 주기'). 다음 주기로 새지 않는다.
   · 수동 사용일수(usedLeave)는 지금처럼 '오늘이 속한 주기'의 이월 기준점으로만 더한다.
   =========================================================== */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;   // Node 테스트
  if (root) root.AnnualLeaveCore = api;                                     // 브라우저
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function () {
  'use strict';

  // 예전 단일 emp.annualLeave 가 어느 주기 값인지 정하는 기준일 (이 기능 도입일).
  var LEGACY_ANCHOR = '2026-12-15';

  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function ymdOfDate(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  // Date · 'YYYY-MM-DD' · 없음(=오늘) → 'YYYY-MM-DD' (로컬 시각)
  function toYmd(v) {
    if (v == null || v === '') return ymdOfDate(new Date());
    if (v instanceof Date) return ymdOfDate(v);
    return String(v).slice(0, 10);
  }
  function parseYmd(s) {
    var p = String(s).split('-').map(Number);
    return new Date(p[0], (p[1] || 1) - 1, p[2] || 1);
  }
  function round1(x) { return Math.round(x * 10) / 10; }

  // k번째 입사기념일 'YYYY-MM-DD' (기존 구현과 같이 new Date(y+k, m, d) — 2/29 입사는 3/1 로 넘어감)
  function anchorYmd(joinDate, k) {
    var jd = parseYmd(joinDate);
    return ymdOfDate(new Date(jd.getFullYear() + k, jd.getMonth(), jd.getDate()));
  }
  // date 가 속한 입사 주기 번호. 입사일 이전이면 -1. 입사일이 없으면 0(단일 주기).
  function cycleIndexOf(joinDate, date) {
    if (!joinDate) return 0;
    var d = toYmd(date);
    if (d < anchorYmd(joinDate, 0)) return -1;
    var k = 0;
    while (anchorYmd(joinDate, k + 1) <= d) k++;
    return k;
  }
  function legalT(k) { return k === 0 ? 11 : Math.min(15 + Math.floor((k - 1) / 2), 25); }

  function _positive(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return (isFinite(n) && n > 0) ? n : null;
  }
  // 예전 단일 annualLeave 가 적용되는 주기
  function legacyCycleOf(emp) {
    if (!emp || !emp.joinDate) return 0;
    return Math.max(0, cycleIndexOf(emp.joinDate, LEGACY_ANCHOR));
  }
  // k번째 주기 부여일수 { T, source:'cycle'|'legacy'|'legal', legalT }
  function grantOf(emp, k) {
    var base = (emp && emp.joinDate) ? legalT(k) : 15;
    var by = emp && emp.annualLeaveByCycle;
    if (by && typeof by === 'object' && Object.prototype.hasOwnProperty.call(by, String(k))) {
      var v = _positive(by[String(k)]);
      // 키가 있고 값이 비어 있으면 '이 주기는 법정 자동'으로 명시한 것 → 예전 단일 값도 무시
      return v != null ? { T: v, source: 'cycle', legalT: base } : { T: base, source: 'legal', legalT: base };
    }
    var legacy = _positive(emp && emp.annualLeave);
    if (legacy != null && legacyCycleOf(emp) === k) return { T: legacy, source: 'legacy', legalT: base };
    return { T: base, source: 'legal', legalT: base };
  }

  // ── 개인 신청 → 날짜 목록 ──
  // 날짜별 상태: dateStatuses[d].status 우선, 없으면 신청 전체 status (관리자앱 getLeaveDateStatus 와 같음)
  function dateStatusOf(r, d) {
    var ds = (r && r.dateStatuses) || {};
    if (ds[d] && ds[d].status) return ds[d].status;
    return (r && r.status) || 'pending';
  }
  function isCountedStatus(st) { return st === 'approved' || st === 'pending'; }
  // 한 직원의 신청들 → [{dt, w}] (오프 제외 · 승인+대기 · 반차 0.5). 같은 날 여러 건은 그대로 둔다.
  function personalDays(requests) {
    var out = [];
    (requests || []).forEach(function (r) {
      if (!r || r.type === '오프') return;
      var w = (r.type && String(r.type).indexOf('반차') >= 0) ? 0.5 : 1;
      (r.dates || []).forEach(function (d) {
        d = String(d);
        if (isCountedStatus(dateStatusOf(r, d))) out.push({ dt: d, w: w });
      });
    });
    return out;
  }
  // 이 신청에서 실제로 차감 대상인 날짜들 (정렬)
  function countedDatesOf(r) {
    if (!r || r.type === '오프') return [];
    return (r.dates || []).map(String).filter(function (d) { return isCountedStatus(dateStatusOf(r, d)); }).sort();
  }

  // clinicSchedule 문서들(배열 또는 {id: doc} 맵) → 자체휴무 날짜 목록 (정렬·중복 제거)
  function closedDatesFrom(sched) {
    var set = {};
    var list = Array.isArray(sched) ? sched : Object.keys(sched || {}).map(function (id) {
      var v = sched[id] || {}; return Object.assign({ id: id }, v);
    });
    list.forEach(function (doc) {
      if (!doc || doc.type !== 'closed') return;
      var d = String(doc.date || doc.id || '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) set[d] = true;
    });
    return Object.keys(set).sort();
  }

  function isTestEmp(emp) { return !!(emp && emp.isTestAccount); }

  // 이 직원에게 차감할 자체휴무 날짜들 (개인 연차·반차와 겹친 날 · 입사 전 · 퇴사 후 · 일요일 · 테스트 계정 제외)
  function closureDaysFor(emp, closedDates, pDays) {
    if (!emp || isTestEmp(emp)) return [];
    var join = emp.joinDate ? toYmd(emp.joinDate) : '';
    var resign = emp.resignDate ? toYmd(emp.resignDate) : '';
    var mine = {};
    (pDays || []).forEach(function (x) { mine[x.dt] = true; });
    var out = [], seen = {};
    (closedDates || []).forEach(function (d) {
      d = String(d).slice(0, 10);
      if (seen[d]) return; seen[d] = true;
      if (join && d < join) return;
      if (resign && d > resign) return;
      if (mine[d]) return;
      if (parseYmd(d).getDay() === 0) return;
      out.push(d);
    });
    return out.sort();
  }

  // 계산에 쓰는 최종 날짜 목록 [{dt, w, closure}] — 날짜별로 합치고 하루 상한 1일
  function effectiveDays(emp, requests, closedDates) {
    var pDays = personalDays(requests);
    var byDate = {};
    pDays.forEach(function (x) { byDate[x.dt] = (byDate[x.dt] || 0) + x.w; });
    var out = Object.keys(byDate).map(function (d) { return { dt: d, w: Math.min(1, byDate[d]), closure: false }; });
    closureDaysFor(emp, closedDates, pDays).forEach(function (d) { out.push({ dt: d, w: 1, closure: true }); });
    out.sort(function (a, b) { return a.dt < b.dt ? -1 : a.dt > b.dt ? 1 : 0; });
    return out;
  }

  // k번째 주기 정보 { cycleIndex, cycleStart, cycleEnd, T, legalT, grantSource, carryIn }
  //   carryIn = 이전 주기 초과분 이월 (+ k 가 오늘 주기면 수동 사용일수)
  function cycleInfo(emp, days, k, opts) {
    var today = toYmd(opts && opts.today);
    var manual = Number(emp && emp.usedLeave) || 0;
    if (!emp || !emp.joinDate) {
      var g0 = grantOf(emp, 0);
      return { cycleIndex: 0, cycleStart: '0000-01-01', cycleEnd: '9999-12-31', T: g0.T, legalT: g0.legalT,
               grantSource: g0.source, carryIn: manual, todayCycle: 0 };
    }
    var jd = emp.joinDate;
    var kNow = Math.max(0, cycleIndexOf(jd, today));
    k = Math.max(0, k);
    var carry = 0;
    for (var j = 0; j < k; j++) {
      var s = anchorYmd(jd, j), e = anchorYmd(jd, j + 1);
      var used = (j === kNow) ? manual : 0;
      (days || []).forEach(function (x) { if (x.dt >= s && x.dt < e) used += x.w; });
      carry = Math.max(0, carry + used - grantOf(emp, j).T);
    }
    var g = grantOf(emp, k);
    return { cycleIndex: k, cycleStart: anchorYmd(jd, k), cycleEnd: anchorYmd(jd, k + 1), T: g.T, legalT: g.legalT,
             grantSource: g.source, carryIn: round1(carry + (k === kNow ? manual : 0)), todayCycle: kNow };
  }

  function _sumIn(days, from, toExcl, uptoIncl) {
    var t = 0;
    (days || []).forEach(function (x) {
      if (x.dt < from || x.dt >= toExcl) return;
      if (uptoIncl && x.dt > uptoIncl) return;
      t += x.w;
    });
    return t;
  }

  // 오늘이 속한 주기의 연차 현황
  //   { total, used, remain(음수=초과), closureUsed, cycleIndex, cycleStart, cycleEnd, carryIn, earnedUnder1yr, grantSource, legalT }
  //   used = 이월+수동 + 이 주기 안의 사용(개인+자체휴무). 다음 주기 날짜는 다음 주기에서 센다.
  function status(emp, requests, closedDates, opts) {
    var today = toYmd(opts && opts.today);
    var days = effectiveDays(emp, requests, closedDates);
    var k = (emp && emp.joinDate) ? Math.max(0, cycleIndexOf(emp.joinDate, today)) : 0;
    var c = cycleInfo(emp, days, k, { today: today });
    var cur = _sumIn(days, c.cycleStart, c.cycleEnd);
    var clo = _sumIn(days.filter(function (x) { return x.closure; }), c.cycleStart, c.cycleEnd);
    var used = round1(c.carryIn + cur);
    var earned = null;
    if (emp && emp.joinDate && k === 0) {
      var months = Math.floor(Math.floor((parseYmd(today) - parseYmd(emp.joinDate)) / 86400000) / 30);
      earned = Math.min(Math.max(0, months), 11);
    }
    return { total: c.T, used: used, remain: round1(c.T - used), closureUsed: round1(clo),
             cycleIndex: c.cycleIndex, cycleStart: c.cycleStart, cycleEnd: c.cycleEnd, carryIn: c.carryIn,
             earnedUnder1yr: earned, grantSource: c.grantSource, legalT: c.legalT, T: c.T };
  }

  // date 까지의 누적 사용 — date 가 속한 주기 기준(그 주기의 시작·부여·이월)
  //   { through, total, cycleIndex, cycleStart, cycleEnd, carryIn }
  function seqThrough(emp, requests, closedDates, date, opts) {
    var today = toYmd(opts && opts.today);
    var d = toYmd(date);
    var days = effectiveDays(emp, requests, closedDates);
    var k = (emp && emp.joinDate) ? Math.max(0, cycleIndexOf(emp.joinDate, d)) : 0;
    var c = cycleInfo(emp, days, k, { today: today });
    var through = round1(c.carryIn + _sumIn(days, c.cycleStart, c.cycleEnd, d));
    return { through: through, total: c.T, cycleIndex: k, cycleStart: c.cycleStart, cycleEnd: c.cycleEnd, carryIn: c.carryIn };
  }

  // 배지용 요약 { kind:'off'|'over'|'ok', total, through, over, remain, cycleIndex }
  //   date 생략 시 신청 r 의 마지막 차감 날짜 기준
  function seqBadgeInfo(emp, requests, closedDates, r, date, opts) {
    if (r && r.type === '오프') return { kind: 'off' };
    var d = date;
    if (!d) { var ds = countedDatesOf(r); d = ds.length ? ds[ds.length - 1] : ((r && r.dates && r.dates.slice().sort().pop()) || null); }
    if (!d) return { kind: 'none' };
    var s = seqThrough(emp, requests, closedDates, d, opts);
    if (s.through > s.total) return { kind: 'over', total: s.total, through: s.through, over: round1(s.through - s.total), remain: 0, cycleIndex: s.cycleIndex, cycleStart: s.cycleStart };
    return { kind: 'ok', total: s.total, through: s.through, over: 0, remain: round1(s.total - s.through), cycleIndex: s.cycleIndex, cycleStart: s.cycleStart };
  }

  // ── 직원 수정 화면: '이번 주기 부여일수' 입력칸 ──
  // 입력칸에 보여줄 값 (비어 있으면 '' = 법정 자동)
  function grantInputValue(emp, opts) {
    var k = (emp && emp.joinDate) ? Math.max(0, cycleIndexOf(emp.joinDate, toYmd(opts && opts.today))) : 0;
    var g = grantOf(emp, k);
    return g.source === 'legal' ? '' : g.T;
  }
  // 저장할 필드 { annualLeave:null, annualLeaveByCycle:{...} } — set(...,{merge:true}) 로 써도 안전하게
  //   이번 주기 키만 바꾸고, 예전 단일 값은 원래 주기 키로 옮겨 보존한다. 빈 입력 = null(법정 자동).
  //   prevEmp: 저장 전 직원 문서(신규면 null), nextJoinDate: 화면의 입사일, inputValue: 입력칸 값
  function grantPatch(prevEmp, nextJoinDate, inputValue, opts) {
    var today = toYmd(opts && opts.today);
    var by = {};
    var prevBy = prevEmp && prevEmp.annualLeaveByCycle;
    if (prevBy && typeof prevBy === 'object') Object.keys(prevBy).forEach(function (key) { by[key] = prevBy[key]; });
    var legacy = _positive(prevEmp && prevEmp.annualLeave);
    if (legacy != null) {
      var lk = String(legacyCycleOf(prevEmp));
      if (!Object.prototype.hasOwnProperty.call(by, lk)) by[lk] = legacy;
    }
    var k = nextJoinDate ? Math.max(0, cycleIndexOf(nextJoinDate, today)) : 0;
    var v = _positive(inputValue);
    by[String(k)] = (v != null) ? v : null;
    return { annualLeave: null, annualLeaveByCycle: by };
  }

  return {
    LEGACY_ANCHOR: LEGACY_ANCHOR,
    toYmd: toYmd, anchorYmd: anchorYmd, cycleIndexOf: cycleIndexOf, legalT: legalT,
    legacyCycleOf: legacyCycleOf, grantOf: grantOf,
    dateStatusOf: dateStatusOf, personalDays: personalDays, countedDatesOf: countedDatesOf,
    closedDatesFrom: closedDatesFrom, closureDaysFor: closureDaysFor, effectiveDays: effectiveDays,
    cycleInfo: cycleInfo, status: status, seqThrough: seqThrough, seqBadgeInfo: seqBadgeInfo,
    grantInputValue: grantInputValue, grantPatch: grantPatch
  };
});
