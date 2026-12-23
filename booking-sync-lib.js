/* ===========================================================
   booking-sync-lib.js — 📅 예약판 → 네이버 예약 슬롯 자동 열고 닫기 (Phase 2 · 1단계, 2026-12-22)
   -----------------------------------------------------------
   화면·Firestore·브라우저 제어 없음 (Node 테스트: test/booking/booking-sync.test.mjs).
   통합앱(booking-board-tab.js)은 큐 문서 payload 만 쓰고, 맥 워커(scripts/naver-booking-worker/)는 계획 계산에 쓴다.
   설계: docs/booking-sync.md

   흐름: 운영시간 + 예약 점유 + slotLocks → 열린 30분 슬롯 → 네이버 임시 운영 구간(끝 = 마지막 시작 슬롯)
        → 현재 네이버 구간과 비교(양쪽 모두 병합 정규화) → 계획(none | upsert_temp | delete_temp | close_day)

   ⚠️ 네이버 규칙(2026-12-22 스파이크): 구간 끝 시각 = 마지막 예약 '시작' 슬롯(09:00~11:30 = 11:30 예약 가능),
      시작=끝 단일 슬롯 저장 가능, 맞닿은 구간(끝 + 30분 = 다음 시작)은 저장 시 자동 병합.
   ⚠️ 큐 문서는 클라이언트가 쓰면 항상 dryRun:true · allowApply:false (규칙도 강제).
   =========================================================== */
(function (root, factory) {
  'use strict';
  var Lib = (typeof module === 'object' && module.exports) ? require('./booking-lib.js') : (root && root.BookingLib);
  var api = factory(Lib);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BookingSyncLib = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function (B) {
  'use strict';

  var SLOT_MIN = 30;
  var QUEUE_COLLECTION = 'bookingSyncQueue';
  var LOG_COLLECTION = 'bookingSyncLogs';
  var NAVER_BIZ_ID = '597156';
  /** 실운영 상품 — 워커 apply 경로의 허용 목록(이 셋 밖은 거부) */
  // skin = 기존 7033917(1/4 에서 '피부관리'로 이름 변경 예정) · iv(항노화주사) 상품 ID 는 1/4 확정 후 채운다(빈 값 = 큐 검증에서 거부)
  var NAVER_ITEMS = { yoo: '4466706', kim: '7381072', skin: '7033917', iv: '', care: '7033917' };

  function pad2(n) { return String(n).padStart(2, '0'); }
  function toMin(hhmm) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    if (!m) return -1;
    var h = +m[1], mi = +m[2];
    if (h > 23 || mi > 59) return -1;
    return h * 60 + mi;
  }
  function toHhmm(min) { return pad2(Math.floor(min / 60)) + ':' + pad2(min % 60); }
  function step(slotMin) { return Number(slotMin) > 0 ? Number(slotMin) : SLOT_MIN; }

  // ── 구간 ↔ 슬롯 ─────────────────────────────────────────────
  /** 구간 목록(끝 = 마지막 시작 슬롯, 끝 포함) → 정렬·중복 제거된 시작 슬롯 목록 */
  function rangesToSlots(ranges, slotMin) {
    var s = step(slotMin), seen = {}, out = [];
    (ranges || []).forEach(function (r) {
      if (!r) return;
      var a = toMin(Array.isArray(r) ? r[0] : r.start), b = toMin(Array.isArray(r) ? r[1] : r.end);
      if (a < 0 || b < 0 || b < a) return;
      for (var m = a; m <= b; m += s) if (!seen[m]) { seen[m] = true; out.push(m); }
    });
    return out.sort(function (x, y) { return x - y; }).map(toHhmm);
  }
  /** 열린 시작 슬롯 목록 → 연속 구간 [['09:00','11:30'], ...] (단일 슬롯 = ['10:00','10:00']) */
  function slotsToRanges(slots, slotMin) {
    var s = step(slotMin);
    var mins = [], seen = {};
    (slots || []).forEach(function (x) { var m = toMin(x); if (m >= 0 && !seen[m]) { seen[m] = true; mins.push(m); } });
    mins.sort(function (a, b) { return a - b; });
    var out = [];
    mins.forEach(function (m) {
      var last = out[out.length - 1];
      if (last && m === last[1] + s) last[1] = m;
      else out.push([m, m]);
    });
    return out.map(function (r) { return [toHhmm(r[0]), toHhmm(r[1])]; });
  }
  /** 네이버 저장 결과와 같은 병합 형태(맞닿은·겹친 구간 합침, 정렬) */
  function normalizeRanges(ranges, slotMin) { return slotsToRanges(rangesToSlots(ranges, slotMin), slotMin); }
  function rangesEqual(a, b, slotMin) {
    return JSON.stringify(normalizeRanges(a, slotMin)) === JSON.stringify(normalizeRanges(b, slotMin));
  }
  function rangesText(ranges) {
    var r = ranges || [];
    return r.length ? r.map(function (x) { return x[0] + '~' + x[1]; }).join(' / ') : '(없음)';
  }

  // ── 예약판 상태 → 열린 슬롯 ──────────────────────────────────
  /**
   * 그날 트랙에서 네이버에 '열어 둘' 시작 슬롯.
   *   운영시간(BookingLib.resolveDayHours) 슬롯 중 → 예약 점유(blockingStatuses) 또는 slotLocks 수가 정원 이상이면 닫음.
   *   지난 슬롯 판정은 하지 않는다(네이버가 지난 시간은 알아서 막음 · 이미 지난 구간을 고치지 않게).
   * o = { config, trackId, date, sched, rawSched, appointments, slotLocks, staff? }  (staff = { employees, leaveRequests } — 승인 연차·반차 반영)
   */
  function openSlotsForDay(o) {
    o = o || {};
    var c = B.normalizeConfig(o.config);
    var r = B.slotsForDay({ config: c, trackId: o.trackId, date: o.date, sched: o.sched, rawSched: o.rawSched, appointments: o.appointments || [], staff: o.staff });
    var track = null;
    c.tracks.forEach(function (t) { if (t.id === o.trackId) track = t; });
    var cap = track ? track.capacity : 1;
    var lockCount = {};
    (o.slotLocks || []).forEach(function (l) {
      if (!l || l.track !== o.trackId || l.date !== o.date || !l.start) return;
      lockCount[l.start] = (lockCount[l.start] || 0) + 1;
    });
    var open = [], closed = [];
    r.slots.forEach(function (s) {
      var blocked = s.full || (lockCount[s.start] || 0) >= cap;
      (blocked ? closed : open).push(s.start);
    });
    return { dayOpen: r.open, hours: r.hours, offReason: r.offReason, open: open, closed: closed, slotMin: c.slotMin };
  }
  /** 예약판 상태 → 네이버 목표 구간 */
  function targetRangesForDay(o) {
    var r = openSlotsForDay(o);
    return { dayOpen: r.dayOpen, ranges: slotsToRanges(r.open, r.slotMin), open: r.open, closed: r.closed, hours: r.hours, offReason: r.offReason, slotMin: r.slotMin };
  }
  /** 네이버 상품의 요일 기본 운영 구간(임시 운영이 없을 때 네이버가 쓰는 값) = 설정의 요일 기본 */
  function naverBaseRanges(o) {
    o = o || {};
    var r = B.resolveDayHours({ config: o.config, trackId: o.trackId, date: o.date });
    return r.open ? normalizeRanges(r.hours, B.normalizeConfig(o.config).slotMin) : [];
  }

  // ── diff · 계획 ─────────────────────────────────────────────
  /** 현재 ↔ 목표: 닫을 슬롯 · 열 슬롯 · 병합 구간 */
  function diffRanges(current, target, slotMin) {
    var cur = rangesToSlots(current, slotMin), tgt = rangesToSlots(target, slotMin);
    var cs = {}, ts = {};
    cur.forEach(function (x) { cs[x] = true; });
    tgt.forEach(function (x) { ts[x] = true; });
    var close = cur.filter(function (x) { return !ts[x]; });
    var open = tgt.filter(function (x) { return !cs[x]; });
    return {
      same: !close.length && !open.length,
      close: close, open: open,
      closeRanges: slotsToRanges(close, slotMin), openRanges: slotsToRanges(open, slotMin),
      current: normalizeRanges(current, slotMin), target: normalizeRanges(target, slotMin)
    };
  }

  /**
   * 네이버에 할 일 하나.
   *   o = { date, trackId, current(네이버의 지금 실효 구간), currentIsTemp(그날 임시 운영 항목이 있는가),
   *         target(예약판 목표 구간), base(요일 기본 구간), dayOpen, slotMin }
   *   action
   *     none        — 이미 같음
   *     delete_temp — 목표 = 요일 기본이고 임시 운영 항목이 있음 → 항목 삭제로 원래 구간 복원
   *     upsert_temp — 임시 운영 항목을 목표 구간으로 추가/수정
   *     close_day   — 목표 구간 0개(전부 예약됨/휴무) → 네이버 '휴무일' 처리 필요(1단계 워커는 계획만, 실행 안 함)
   */
  function planNaverSync(o) {
    o = o || {};
    var sm = step(o.slotMin);
    var target = normalizeRanges(o.target, sm);
    var current = normalizeRanges(o.current, sm);
    var base = normalizeRanges(o.base, sm);
    var diff = diffRanges(current, target, sm);
    var action;
    if (diff.same) action = 'none';
    else if (!target.length) action = 'close_day';
    else if (o.currentIsTemp && rangesEqual(target, base, sm)) action = 'delete_temp';
    else action = 'upsert_temp';
    return {
      date: o.date || '', trackId: o.trackId || '', naverItemId: NAVER_ITEMS[o.trackId] || '',
      action: action, ranges: action === 'upsert_temp' ? target : [],
      current: current, target: target, base: base, diff: diff,
      summary: summaryText(action, current, target, diff)
    };
  }
  function summaryText(action, current, target, diff) {
    var lab = { none: '변경 없음', delete_temp: '임시 운영 삭제(기본 복원)', upsert_temp: '임시 운영 저장', close_day: '하루 전체 닫힘(휴무 처리 필요)' }[action];
    var s = lab + ' · 현재 ' + rangesText(current) + ' → 목표 ' + rangesText(target);
    if (diff.close.length) s += ' · 닫기 ' + diff.close.join(',');
    if (diff.open.length) s += ' · 열기 ' + diff.open.join(',');
    return s;
  }

  // ── 네이버 화면 텍스트 파싱 ──────────────────────────────────
  /**
   * 파트너센터 '임시 운영' 목록 텍스트 → { 'YYYY-MM-DD': [[s,e],...] }
   *   한 줄 예: "28.2.1(화) 09:00 ~ 11:30 14:00 ~ 17:00"  (연도 2자리 → 20YY)
   */
  function parseNaverTempList(text) {
    var out = {};
    var re = /(\d{2})\.(\d{1,2})\.(\d{1,2})\([일월화수목금토]\)((?:\s*\d{1,2}:\d{2}\s*~\s*\d{1,2}:\d{2})+)/g;
    var m;
    var src = String(text || '');
    while ((m = re.exec(src))) {
      var date = '20' + m[1] + '-' + pad2(+m[2]) + '-' + pad2(+m[3]);
      var rs = [], rr = /(\d{1,2}:\d{2})\s*~\s*(\d{1,2}:\d{2})/g, k;
      while ((k = rr.exec(m[4]))) rs.push([toHhmm(toMin(k[1])), toHhmm(toMin(k[2]))]);
      out[date] = (out[date] || []).concat(rs);
    }
    return out;
  }
  /** 공개 예약창 슬롯 글자("9:00 9:30 … 2:00 2:30 …", 오후 12시간제) → 24시간 시작 슬롯 */
  function parsePublicSlots(text) {
    var out = [], pm = false, prev = -1;
    String(text || '').replace(/(오전|오후)|(\d{1,2}):(\d{2})/g, function (all, ap, h, mi) {
      if (ap) { pm = ap === '오후'; prev = -1; return all; }
      var hh = +h;
      if (pm && hh < 12) hh += 12;
      else if (!pm && prev >= 0 && hh * 60 + (+mi) < prev && hh < 12) hh += 12;   // 오전/오후 표기 없이 넘어간 경우
      var m = hh * 60 + (+mi);
      prev = m;
      out.push(toHhmm(m));
      return all;
    });
    return rangesToSlots(out.map(function (x) { return [x, x]; }));
  }

  // ── 큐 문서 ──────────────────────────────────────────────────
  /** settings/bookingConfig.naverSync → { enqueue(기본 false), mode('dry_run' 기본 | 'apply') } */
  function syncOptions(config) {
    var ns = config && config.naverSync && typeof config.naverSync === 'object' ? config.naverSync : {};
    return { enqueue: ns.enqueue === true, mode: ns.mode === 'apply' ? 'apply' : 'dry_run' };
  }
  function syncQueueId(trackId, date) { return String(trackId) + '_' + String(date || '').replace(/-/g, ''); }
  /** 큐 문서 payload(트랙·날짜 1건 — 같은 날 여러 변경은 한 문서로 합쳐지고 워커가 그날 전체를 다시 계산). 환자 정보 없음. */
  function buildQueueDoc(o, ctx) {
    o = o || {}; ctx = ctx || {};
    return {
      track: String(o.trackId || ''), date: String(o.date || ''), naverItemId: NAVER_ITEMS[o.trackId] || '',
      reason: String(o.reason || '').slice(0, 40), appointmentId: String(o.appointmentId || ''),
      status: 'pending', dryRun: true, allowApply: false,
      requestedAt: ctx.now || new Date().toISOString(), requestedByEmail: String(ctx.email || '').toLowerCase()
    };
  }
  /** 실제 저장 허용: 워커 --apply + 설정 mode 'apply' + 큐 문서 allowApply(관리자만 켬) + dryRun false + 허용 상품 — 하나라도 빠지면 dry-run */
  function canApply(o) {
    o = o || {};
    var reasons = [];
    if (o.cliApply !== true) reasons.push('워커 --apply 없음');
    if (!o.config || syncOptions(o.config).mode !== 'apply') reasons.push("settings/bookingConfig.naverSync.mode ≠ 'apply'");
    var d = o.doc || {};
    if (d.allowApply !== true) reasons.push('큐 문서 allowApply 아님');
    if (d.dryRun !== false) reasons.push('큐 문서 dryRun');
    var okItem = Object.keys(NAVER_ITEMS).some(function (k) { return k === d.track && NAVER_ITEMS[k] === d.naverItemId; });
    if (!okItem) reasons.push('허용 상품 아님');
    return { ok: !reasons.length, reasons: reasons };
  }
  /** bookingSyncLogs 한 건(환자 정보 없음) */
  function buildSyncLog(plan, o) {
    o = o || {};
    return {
      at: o.now || new Date().toISOString(), queueId: o.queueId || '', track: plan.trackId, date: plan.date, naverItemId: plan.naverItemId,
      mode: o.applied ? 'apply' : 'dry_run', applied: !!o.applied, action: plan.action,
      current: B.encodeRanges(plan.current), target: B.encodeRanges(plan.target), base: B.encodeRanges(plan.base),
      close: plan.diff.close, open: plan.diff.open, summary: plan.summary,
      verified: o.verified == null ? null : !!o.verified, error: o.error ? String(o.error).slice(0, 300) : '',
      blockedBy: o.blockedBy || [], worker: o.worker || 'naver-booking-worker'
    };
  }

  return {
    SLOT_MIN: SLOT_MIN, QUEUE_COLLECTION: QUEUE_COLLECTION, LOG_COLLECTION: LOG_COLLECTION,
    NAVER_BIZ_ID: NAVER_BIZ_ID, NAVER_ITEMS: NAVER_ITEMS,
    rangesToSlots: rangesToSlots, slotsToRanges: slotsToRanges, normalizeRanges: normalizeRanges, rangesEqual: rangesEqual, rangesText: rangesText,
    openSlotsForDay: openSlotsForDay, targetRangesForDay: targetRangesForDay, naverBaseRanges: naverBaseRanges,
    diffRanges: diffRanges, planNaverSync: planNaverSync,
    parseNaverTempList: parseNaverTempList, parsePublicSlots: parsePublicSlots,
    syncOptions: syncOptions, syncQueueId: syncQueueId, buildQueueDoc: buildQueueDoc, canApply: canApply, buildSyncLog: buildSyncLog
  };
});
