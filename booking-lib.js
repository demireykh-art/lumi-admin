/* ===========================================================
   booking-lib.js — 통합앱 「📅 자체 예약판」 순수 로직 (2026-12-21 · Phase 1-A 1/3)
   -----------------------------------------------------------
   화면·Firestore 없음 (Node 테스트 대상: test/booking/).
   화면은 booking-board-tab.js (2/3), 탭 연결은 staff.html (3/3).

   · 설정(DEFAULT_CONFIG · normalizeConfig) — settings/bookingConfig 가 없거나 일부만 있어도 동작
   · 날짜·시간 헬퍼(ymd·parseYmd·addDays·dowOf·minutesOf·hhmmOf·fmtDateKo·expandRange·timeRangeOf)
   · 슬롯 계산(resolveDayHours · slotsForDay · isSlotAvailable)
   · 슬롯 잠금 ID(slotLockId · slotLockIds) — slotLocks/{track}_{YYYYMMDD}_{HHMM}_{n}
   · 상태(STATUS_* · isBlockingStatus · statusActions · revertTarget · historyEntry)
   · 예약금(requiresDeposit · depositInfo) · 전화(normalizePhone · maskPhone)
   · 문서 payload(newAppointment) · 요약(summaryCounts) · 트랙(tracksSorted · doctorNameForTrack) · inferCategory

   ⚠️ 예약 단일 원천 = appointments. 옛 bookings 컬렉션은 쓰지 않는다.
   ⚠️ 주민번호 저장 금지 · phone 은 숫자만 + phoneMasked 별도.
   ⚠️ 운영시간 구간은 코드에선 ['09:00','11:30'] 쌍, Firestore 문서에선 '09:00-11:30' 문자열(배열 중첩 불가).
   =========================================================== */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;   // Node 테스트
  if (root) root.BookingLib = api;                                          // 브라우저
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function () {
  'use strict';

  // ── 상수 ────────────────────────────────────────────────────
  var STD_HOURS = {
    1: [['09:00', '11:30'], ['14:00', '17:30']],
    2: [['09:00', '11:30'], ['14:00', '17:30']],
    4: [['09:00', '11:30'], ['14:00', '17:00']],
    5: [['09:00', '11:30'], ['14:00', '17:30']],
    6: [['09:00', '14:00']]
  };
  function cloneHours(h) {
    var out = {};
    Object.keys(h || {}).forEach(function (k) {
      out[k] = (h[k] || []).map(function (r) { return [r[0], r[1]]; });
    });
    return out;
  }
  function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }

  var DEFAULT_CONFIG = deepFreeze({
    slotMin: 30,
    tracks: [
      // 4트랙(2026-12-23 · 원장님 2/4): 담당 = staffRole(employees.role) [+ staffName(원장 트랙은 그 원장 한 명)]
      { id: 'yoo',  name: '유경훈',    kind: 'doctor', staffRole: 'doctor', staffName: '유경훈', naverItemId: '4466706', capacity: 1, sort: 1 },
      { id: 'kim',  name: '김민정',    kind: 'doctor', staffRole: 'doctor', staffName: '김민정', naverItemId: '7381072', capacity: 1, sort: 2 },
      { id: 'skin', name: '피부관리',  kind: 'care',   staffRole: 'esthetician', naverItemId: '7033917', capacity: 1, sort: 3 },
      { id: 'iv',   name: '항노화',    kind: 'care',   staffRole: 'nurse',       naverItemId: '',        capacity: 1, sort: 4 },
      // 예전 3트랙의 '관리·수액' — 기존 예약 표시용(새 예약 금지). 그날 care 예약이 있을 때만 예약판에 열로 보인다.
      { id: 'care', name: '관리·수액(이전)', kind: 'care', legacy: true, naverItemId: '', capacity: 1, sort: 9 }
    ],
    hours: { yoo: cloneHours(STD_HOURS), kim: cloneHours(STD_HOURS), skin: cloneHours(STD_HOURS), iv: cloneHours(STD_HOURS), care: cloneHours(STD_HOURS) },
    halfDaySplit: '13:00',   // 반차 경계 — 시작 시각 < 13:00 = 오전 슬롯, 그 이후 = 오후 슬롯
    specialTemplates: {
      weekday:  [['09:00', '11:30'], ['14:00', '17:00']],
      saturday: [['09:00', '11:30'], ['14:00', '17:30']]
    },
    deposit: { requiredTreatments: ['파인샷', '위너확장구멍', '피지선증식증', '포다이스반'], amount: 110000 },
    blockingStatuses: ['deposit_waiting', 'confirmed', 'arrived']
  });

  var STATUS_LABELS = { requested: '예약대기', deposit_waiting: '예약금대기', confirmed: '확정', arrived: '내원', done: '완료', cancelled: '취소', noshow: '노쇼' };
  var STATUS_ORDER = ['requested', 'deposit_waiting', 'confirmed', 'arrived', 'done', 'cancelled', 'noshow'];
  var CHANNEL_LABELS = { naver: '네이버', phone070: '070 AI', talktalk: '톡톡', kakao: '카톡', line: 'LINE', desk: '데스크', walkin: '방문' };
  var CHANNEL_BADGES = { naver: 'N', phone070: 'P', talktalk: 'T', kakao: 'K', line: 'L', desk: 'D', walkin: 'W' };
  var CHANNELS = Object.keys(CHANNEL_LABELS);
  var TRACK_IDS = ['yoo', 'kim', 'skin', 'iv'];
  var LEGACY_TRACK_IDS = ['care'];
  var WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

  var STATUS_ACTIONS = {
    requested: [{ to: 'confirmed', label: '예약 확정' }, { to: 'deposit_waiting', label: '예약금대기로' }, { to: 'cancelled', label: '취소' }],
    deposit_waiting: [{ to: 'confirmed', label: '예약 확정' }, { to: 'cancelled', label: '취소' }],
    confirmed: [{ to: 'arrived', label: '내원' }, { to: 'noshow', label: '노쇼' }, { to: 'cancelled', label: '취소' }],
    arrived: [{ to: 'done', label: '완료' }],
    done: [], cancelled: [], noshow: []
  };

  function deepFreeze(o) {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      Object.keys(o).forEach(function (k) { deepFreeze(o[k]); });
    }
    return o;
  }

  // ── 기본 헬퍼 ───────────────────────────────────────────────
  function pad2(n) { return String(n).padStart(2, '0'); }
  function isPlainObj(v) { return v != null && typeof v === 'object' && !Array.isArray(v); }
  function normText(s) { return String(s == null ? '' : s).replace(/\s+/g, '').toLowerCase(); }

  // ── 날짜·시간 ───────────────────────────────────────────────
  /** Date → 'YYYY-MM-DD'(로컬 시간). 잘못된 값은 '' */
  function ymd(d) {
    d = d instanceof Date ? d : new Date(d);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  /** 'YYYY-MM-DD' → 로컬 자정 Date. 형식 오류 null */
  function parseYmd(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').slice(0, 10));
    if (!m) return null;
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return isNaN(d.getTime()) ? null : d;
  }
  function addDays(dateStr, n) {
    var d = parseYmd(dateStr);
    if (!d) return '';
    d.setDate(d.getDate() + (Number(n) || 0));
    return ymd(d);
  }
  function dowOf(dateStr) { var d = parseYmd(dateStr); return d ? d.getDay() : -1; }
  function minutesOf(hhmm) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    if (!m) return NaN;
    return Number(m[1]) * 60 + Number(m[2]);
  }
  function hhmmOf(min) {
    min = Math.round(Number(min));
    if (!isFinite(min) || min < 0) return '';
    return pad2(Math.floor(min / 60)) + ':' + pad2(min % 60);
  }
  /** '2026-12-22' → '2026-12-22(화)' */
  function fmtDateKo(dateStr) {
    var s = String(dateStr || '').slice(0, 10);
    var d = parseYmd(s);
    return d ? s + '(' + WEEKDAYS[d.getDay()] + ')' : s;
  }
  /**
   * 구간 → 시작 슬롯 목록. 마지막 시각(end)도 시작 슬롯으로 포함(네이버 공개창 실측).
   *   09:00~11:30 → 6개, 14:00~17:30 → 8개. end 가 경계가 아니면 end 이하까지만.
   */
  function expandRange(start, end, slotMin) {
    slotMin = Number(slotMin) > 0 ? Number(slotMin) : 30;
    var a = minutesOf(start), b = minutesOf(end);
    if (!isFinite(a) || !isFinite(b) || b < a) return [];
    var out = [];
    for (var t = a; t <= b; t += slotMin) out.push(hhmmOf(t));
    return out;
  }
  function timeRangeOf(start, slotMin) {
    slotMin = Number(slotMin) > 0 ? Number(slotMin) : 30;
    var a = minutesOf(start);
    return isFinite(a) ? hhmmOf(a + slotMin) : '';
  }
  /** 구간 배열 여러 개를 펼쳐 정렬·중복 제거 */
  function expandHours(hours, slotMin) {
    var seen = {}, out = [];
    (hours || []).forEach(function (r) {
      expandRange(r && r[0], r && r[1], slotMin).forEach(function (s) {
        if (!seen[s]) { seen[s] = true; out.push(s); }
      });
    });
    return out.sort(function (x, y) { return minutesOf(x) - minutesOf(y); });
  }
  /**
   * 구간 하나 → ['HH:MM','HH:MM'] | null.
   *   ['09:00','11:30'] · '09:00-11:30'(또는 '~') · {start,end} 모두 받는다.
   *   ⚠️ Firestore 는 배열 안의 배열을 저장하지 못한다 → 저장 문서(settings/bookingConfig·clinicSchedule.hours)는
   *      문자열 '09:00-11:30' 형식을 쓰고(encodeRanges), 코드 안에서는 쌍 배열로 다룬다.
   */
  function rangeOf(r) {
    var a, b;
    if (Array.isArray(r)) { a = r[0]; b = r[1]; }
    else if (typeof r === 'string') { var m = /^\s*(\d{1,2}:\d{2})\s*[-~]\s*(\d{1,2}:\d{2})\s*$/.exec(r); if (!m) return null; a = m[1]; b = m[2]; }
    else if (isPlainObj(r)) { a = r.start; b = r.end; }
    else return null;
    if (!isFinite(minutesOf(a)) || !isFinite(minutesOf(b)) || minutesOf(b) < minutesOf(a)) return null;
    return [hhmmOf(minutesOf(a)), hhmmOf(minutesOf(b))];
  }
  function validRanges(v) {
    if (!Array.isArray(v) || !v.length) return null;
    var out = v.map(rangeOf);
    return out.every(Boolean) ? out : null;
  }
  /** 쌍 배열 → Firestore 저장용 문자열 배열 ['09:00-11:30', …] */
  function encodeRanges(v) { return (validRanges(v) || []).map(function (r) { return r[0] + '-' + r[1]; }); }
  /** 설정 전체를 Firestore 에 쓸 수 있는 형태로(hours·specialTemplates 구간을 문자열로). 입력 불변 */
  function encodeConfigForFirestore(cfg) {
    var c = normalizeConfig(cfg), out = clone(c);
    Object.keys(out.hours).forEach(function (t) {
      Object.keys(out.hours[t]).forEach(function (d) { out.hours[t][d] = encodeRanges(c.hours[t][d]); });
    });
    out.specialTemplates = { weekday: encodeRanges(c.specialTemplates.weekday), saturday: encodeRanges(c.specialTemplates.saturday) };
    return out;
  }
  /** now: 'YYYY-MM-DD' | Date | ISO 문자열 → { date, min } (로컬 시간) */
  function nowParts(now) {
    if (now == null || now === '') return null;
    if (typeof now === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(now)) return { date: now, min: -1 };
    var d = now instanceof Date ? now : new Date(now);
    if (isNaN(d.getTime())) return null;
    return { date: ymd(d), min: d.getHours() * 60 + d.getMinutes() };
  }
  function nowIsoOf(now) {
    if (now == null || now === '') return new Date().toISOString();
    if (now instanceof Date) return now.toISOString();
    return String(now);
  }

  // ── 설정 ────────────────────────────────────────────────────
  /** settings/bookingConfig 와 DEFAULT_CONFIG 병합. 입력 불변. */
  function normalizeConfig(cfg) {
    cfg = isPlainObj(cfg) ? cfg : {};
    var base = clone(DEFAULT_CONFIG);
    var out = { slotMin: Number(cfg.slotMin) > 0 ? Number(cfg.slotMin) : base.slotMin };

    // tracks: id 기준 병합 → sort 정렬
    var byId = {}, order = [];
    base.tracks.forEach(function (t) { byId[t.id] = t; order.push(t.id); });
    (Array.isArray(cfg.tracks) ? cfg.tracks : []).forEach(function (t) {
      if (!isPlainObj(t) || !t.id) return;
      var id = String(t.id);
      if (!byId[id]) { byId[id] = { id: id, name: id, kind: 'care', naverItemId: '', capacity: 1, sort: 99 }; order.push(id); }
      var m = Object.assign({}, byId[id], clone(t), { id: id });
      m.capacity = Math.max(1, Math.floor(Number(m.capacity) || 1));
      m.sort = isFinite(Number(m.sort)) ? Number(m.sort) : 99;
      byId[id] = m;
    });
    out.tracks = order.map(function (id) { return byId[id]; }).sort(function (a, b) { return a.sort - b.sort; });

    // hours: 트랙별 · 요일별 보완(설정에 있는 요일만 덮어쓰기, 빈 배열 [] 은 그 요일 닫힘)
    out.hours = {};
    out.tracks.forEach(function (t) {
      var h = cloneHours(base.hours[t.id] || {});
      var src = isPlainObj(cfg.hours) && isPlainObj(cfg.hours[t.id]) ? cfg.hours[t.id] : null;
      if (src) Object.keys(src).forEach(function (dow) {
        if (Array.isArray(src[dow]) && !src[dow].length) { h[dow] = []; return; }   // 빈 배열 = 그 요일 닫힘(멱등 유지)
        var r = validRanges(src[dow]);
        if (r) h[dow] = r;
      });
      out.hours[t.id] = h;
    });

    var st = isPlainObj(cfg.specialTemplates) ? cfg.specialTemplates : {};
    out.specialTemplates = {
      weekday: validRanges(st.weekday) || base.specialTemplates.weekday,
      saturday: validRanges(st.saturday) || base.specialTemplates.saturday
    };

    out.halfDaySplit = isFinite(minutesOf(cfg.halfDaySplit)) ? hhmmOf(minutesOf(cfg.halfDaySplit)) : base.halfDaySplit;

    var dp = isPlainObj(cfg.deposit) ? cfg.deposit : {};
    var req = Array.isArray(dp.requiredTreatments) ? dp.requiredTreatments.map(String).filter(Boolean) : null;
    out.deposit = {
      requiredTreatments: req && req.length ? req : base.deposit.requiredTreatments,
      amount: Number(dp.amount) > 0 ? Math.round(Number(dp.amount)) : base.deposit.amount
    };

    var bs = Array.isArray(cfg.blockingStatuses) ? cfg.blockingStatuses.filter(function (s) { return STATUS_ORDER.indexOf(s) >= 0; }) : null;
    out.blockingStatuses = bs && bs.length ? bs : base.blockingStatuses;

    // naverSync (Phase 2, 2026-12-22): 네이버 슬롯 자동 동기화 — 기본 꺼짐 · dry-run. 'apply' 는 문자열 정확히 일치할 때만
    var ns = isPlainObj(cfg.naverSync) ? cfg.naverSync : {};
    out.naverSync = { enqueue: ns.enqueue === true, mode: ns.mode === 'apply' ? 'apply' : 'dry_run' };
    return out;
  }
  function cfgOf(config) { return normalizeConfig(config); }   // 멱등 — 정규화된 설정을 다시 넣어도 같다
  function trackOf(trackId, config) {
    var c = cfgOf(config);
    for (var i = 0; i < c.tracks.length; i++) if (c.tracks[i].id === trackId) return c.tracks[i];
    return null;
  }
  function tracksSorted(config) { return cfgOf(config).tracks.slice(); }
  function doctorNameForTrack(trackId, config) {
    var t = trackOf(trackId, config);
    return t && t.kind === 'doctor' ? t.name : '';
  }

  // ── 슬롯 계산 ───────────────────────────────────────────────
  /**
   * 그날 트랙의 운영 구간
   *   ① sched.type holiday/closed → 닫힘(label)
   *   ② rawSched.trackOff 에 trackId → 그 트랙만 닫힘(offReason 'trackOff')
   *   ③ rawSched.hours 가 유효한 구간 배열 → 그 구간(모든 트랙 공통)
   *   ④ sched.type open/work 인데 요일 기본이 닫힌 날(수·일) 또는 토요일 → specialTemplates
   *      (토요일 → saturday, 그 외 → weekday)
   *   ⑤ 요일 기본 config.hours[trackId][dow] · 없으면 닫힘
   */
  function baseDayHours(o) {
    o = o || {};
    var c = cfgOf(o.config);
    var sched = o.sched || null, raw = o.rawSched || null;
    var label = sched && sched.label ? String(sched.label) : '';
    var dow = dowOf(o.date);
    var closed = function (reason) { return { open: false, hours: [], label: label, offReason: reason }; };
    if (dow < 0) return closed('invalidDate');
    if (!trackOf(o.trackId, c)) return closed('unknownTrack');
    if (sched && (sched.type === 'holiday' || sched.type === 'closed')) return closed(sched.type);
    if (raw && Array.isArray(raw.trackOff) && raw.trackOff.indexOf(o.trackId) >= 0) return closed('trackOff');
    var custom = raw ? validRanges(raw.hours) : null;
    if (custom) return { open: true, hours: custom, label: label, offReason: '' };
    var def = (c.hours[o.trackId] || {})[dow];
    var hasDef = Array.isArray(def) && def.length > 0;
    var special = sched && (sched.type === 'open' || sched.type === 'work');
    if (special && (!hasDef || dow === 6)) {
      var tpl = dow === 6 ? c.specialTemplates.saturday : c.specialTemplates.weekday;
      return { open: true, hours: tpl.map(function (r) { return [r[0], r[1]]; }), label: label, offReason: '' };
    }
    if (hasDef) return { open: true, hours: def.map(function (r) { return [r[0], r[1]]; }), label: label, offReason: '' };
    return closed('weekly');
  }

  // ── 담당 직군 근무 판정 (2026-12-23 · 2/4) ───────────────────
  /** 신청 r 의 날짜 d 상태: dateStatuses[d].status 우선, 없으면 신청 status (annual-leave-core 와 같음) */
  function leaveStatusOn(r, d) {
    var ds = (r && r.dateStatuses) || {};
    if (ds[d] && ds[d].status) return ds[d].status;
    return (r && r.status) || 'pending';
  }
  /** 신청 종류 → 쉬는 구간 { am, pm }. 반차(오전)=am · 반차(오후)=pm · 연차·오프·그 밖 = 종일.
   *  오전/오후 구분이 없는 '반차'(예전 데이터)는 안전하게 종일로 본다. */
  function leavePart(type) {
    var t = String(type || '');
    if (/반차/.test(t) && /오전|AM/i.test(t)) return { am: true, pm: false };
    if (/반차/.test(t) && /오후|PM/i.test(t)) return { am: false, pm: true };
    return { am: true, pm: true };
  }
  function isActiveEmployee(e, date) {
    if (!e || e.isTestAccount) return false;
    if (e.status && e.status !== 'active') return false;              // 퇴사·비활성
    if (e.resignDate && String(date) > String(e.resignDate)) return false;  // 퇴사일 다음날부터 제외(퇴사일 당일은 근무)
    var join = e.joinDate || e.hireDate || e.startDate || '';
    if (join && /^\d{4}-\d{2}-\d{2}/.test(String(join)) && String(date) < String(join).slice(0, 10)) return false;
    return true;
  }
  /** 트랙 담당자(재직) — staffRole 일치 + (staffName 있으면 이름 포함 일치) */
  function trackMembers(track, employees, date) {
    if (!track || !track.staffRole) return null;
    var nm = track.staffName ? normText(track.staffName) : '';
    return (employees || []).filter(function (e) {
      if (!isActiveEmployee(e, date)) return false;
      if (String(e.role || '') !== track.staffRole) return false;
      return !nm || normText(e.name).indexOf(nm) >= 0;
    });
  }
  /**
   * 그날 트랙 담당자 근무 현황
   *   o = { config, trackId, date, staff: { employees, leaveRequests } }
   *   → { applies, members[{id,name}], am, pm(근무 인원), offNames, pendingNames }
   *   승인(approved)된 날만 쉬는 것으로 본다. pending 은 pendingNames(경고)만, rejected·cancelled 는 무시.
   */
  function staffingForDay(o) {
    o = o || {};
    var t = trackOf(o.trackId, o.config);
    var st = o.staff;
    if (!t || !t.staffRole || !st || !Array.isArray(st.employees)) return { applies: false, members: [], am: 0, pm: 0, offNames: [], pendingNames: [] };
    var members = trackMembers(t, st.employees, o.date);
    var ids = {}; members.forEach(function (e) { ids[e.id] = { am: false, pm: false, pending: false, e: e }; });
    (st.leaveRequests || []).forEach(function (r) {
      if (!r || !ids[r.employeeId] || !Array.isArray(r.dates) || r.dates.map(String).indexOf(String(o.date)) < 0) return;
      var s = leaveStatusOn(r, String(o.date));
      var m = ids[r.employeeId];
      if (s === 'approved') { var p = leavePart(r.type); m.am = m.am || p.am; m.pm = m.pm || p.pm; }
      else if (s === 'pending') m.pending = true;
    });
    var out = { applies: true, members: members.map(function (e) { return { id: e.id, name: e.name || e.id }; }), am: 0, pm: 0, offNames: [], pendingNames: [] };
    Object.keys(ids).forEach(function (id) {
      var m = ids[id];
      if (!m.am) out.am++;
      if (!m.pm) out.pm++;
      if (m.am || m.pm) out.offNames.push((m.e.name || id) + (m.am && m.pm ? '' : (m.am ? '(오전 반차)' : '(오후 반차)')));
      if (m.pending) out.pendingNames.push(m.e.name || id);
    });
    return out;
  }
  /** 구간 [[s,e]](e = 마지막 시작 슬롯) 을 반차 경계로 자른다 — part 'am' 은 split 전, 'pm' 은 split 부터 */
  function clipRanges(ranges, part, split, slotMin) {
    var sp = minutesOf(split), out = [];
    (ranges || []).forEach(function (r) {
      var a = minutesOf(r[0]), b = minutesOf(r[1]);
      if (part === 'am') b = Math.min(b, sp - slotMin);
      else a = Math.max(a, sp);
      if (isFinite(a) && isFinite(b) && a <= b) out.push([hhmmOf(a), hhmmOf(b)]);
    });
    return out;
  }
  /**
   * 그날 트랙의 운영 구간 (+ 담당 직군 근무 판정)
   *   baseDayHours(①~⑤) 가 열림이고 o.staff 가 있으면:
   *     담당자 0명(미등록 포함) → 닫힘 'noStaff' / 오전·오후 근무 0명 → 그 구간만 뺀다(모두 빠지면 'noStaff').
   *   o.staff 가 없으면(직원 목록을 못 읽음) 예전과 같다 — staffing.applies false.
   *   예전 트랙(legacy)은 o.forBooking 일 때 닫힘 'legacyTrack'.
   */
  function resolveDayHours(o) {
    o = o || {};
    var c = cfgOf(o.config);
    var r = baseDayHours(Object.assign({}, o, { config: c }));
    var t = trackOf(o.trackId, c);
    if (r.open && t && t.legacy && o.forBooking) return { open: false, hours: [], label: r.label, offReason: 'legacyTrack' };
    var sf = staffingForDay({ config: c, trackId: o.trackId, date: o.date, staff: o.staff });
    r.staffing = sf;
    if (!r.open || !sf.applies) return r;
    var hours = r.hours;
    if (!sf.am) hours = clipRanges(hours, 'pm', c.halfDaySplit, c.slotMin);
    if (!sf.pm) hours = clipRanges(hours, 'am', c.halfDaySplit, c.slotMin);
    if (!sf.am && !sf.pm) hours = [];
    if (!hours.length) return { open: false, hours: [], label: r.label, offReason: 'noStaff', staffing: sf };
    return { open: true, hours: hours, label: r.label, offReason: '', staffing: sf, halfDay: !sf.am ? 'am_off' : (!sf.pm ? 'pm_off' : '') };
  }

  function isBlockingStatus(status, config) { return cfgOf(config).blockingStatuses.indexOf(status) >= 0; }
  /** 🔒 네이버 접수 점유(2026-12-24 원장님 16:10) — 네이버 메일로 들어온(channel 'naver') 예약대기(requested)는
   *  네이버가 이미 그 슬롯을 막고 있으므로 예약판에서도 점유로 친다. 트랙·날짜·시작 시각이 모두 있을 때만
   *  (공용 상품 7033917 처럼 트랙 미정 needsTrack 이면 점유 아님 → 데스크가 [예약 잡기]로 트랙을 고를 때 잠금).
   *  전화·직접·CRM 등 다른 채널의 requested 는 예전처럼 점유 아님. */
  function isNaverHold(a) {
    return !!(a && a.channel === 'naver' && a.status === 'requested' && a.track && a.date && a.start);
  }
  /** 예약 문서 기준 점유 판정 = 점유 상태(blockingStatuses) ∪ 네이버 접수 점유 */
  function isBlockingAppt(a, config) { return !!a && (isBlockingStatus(a.status, config) || isNaverHold(a)); }

  function sortAppts(list) {
    return list.slice().sort(function (a, b) {
      var sa = STATUS_ORDER.indexOf(a.status), sb = STATUS_ORDER.indexOf(b.status);
      if (sa !== sb) return sa - sb;
      return String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id || '').localeCompare(String(b.id || ''));
    });
  }

  /** 그날 트랙의 슬롯 목록 + 각 슬롯의 예약·점유 수 */
  function slotsForDay(o) {
    o = o || {};
    var c = cfgOf(o.config);
    var day = resolveDayHours(Object.assign({}, o, { config: c }));
    var t = trackOf(o.trackId, c);
    var cap = t ? t.capacity : 1;
    var np = nowParts(o.now);
    var appts = (o.appointments || []).filter(function (a) { return a && a.date === o.date && a.track === o.trackId; });
    var starts = day.open ? expandHours(day.hours, c.slotMin) : [];
    var slots = starts.map(function (s) {
      var here = sortAppts(appts.filter(function (a) { return a.start === s; }));
      var blocking = here.filter(function (a) { return isBlockingAppt(a, c); }).length;
      var past = false;
      if (np) {
        if (o.date < np.date) past = true;
        else if (o.date === np.date && np.min >= 0) past = minutesOf(s) < np.min;
      }
      return { start: s, end: timeRangeOf(s, c.slotMin), past: past, full: blocking >= cap, blockingCount: blocking, appointments: here };
    });
    return { open: day.open, hours: day.hours, label: day.label, offReason: day.offReason, staffing: day.staffing, halfDay: day.halfDay || '', slots: slots };
  }

  /** 신규 등록 가능 여부 → { ok, reason: ''|'closed'|'noSlot'|'past'|'full' } */
  function isSlotAvailable(o) {
    o = o || {};
    var r = slotsForDay(Object.assign({}, o, { forBooking: true }));
    if (!r.open) return { ok: false, reason: 'closed', offReason: r.offReason };
    var s = null;
    for (var i = 0; i < r.slots.length; i++) if (r.slots[i].start === o.start) { s = r.slots[i]; break; }
    if (!s) return { ok: false, reason: 'noSlot' };
    if (s.past) return { ok: false, reason: 'past' };
    if (s.full) return { ok: false, reason: 'full' };
    return { ok: true, reason: '' };
  }

  // ── 슬롯 잠금 ───────────────────────────────────────────────
  function slotLockId(trackId, date, start, n) {
    return String(trackId) + '_' + String(date || '').replace(/-/g, '') + '_' + String(start || '').replace(':', '') + '_' + (Number(n) || 1);
  }
  function slotLockIds(trackId, date, start, capacity) {
    var cap = Math.max(1, Math.floor(Number(capacity) || 1)), out = [];
    for (var n = 1; n <= cap; n++) out.push(slotLockId(trackId, date, start, n));
    return out;
  }

  // ── 상태 ────────────────────────────────────────────────────
  function statusActions(status) {
    return (STATUS_ACTIONS[status] || []).map(function (a) { return { to: a.to, label: a.label }; });
  }
  function revertTarget(history) {
    if (!Array.isArray(history) || !history.length) return null;
    var last = history[history.length - 1];
    return last && last.from ? last.from : null;
  }
  function historyEntry(e, ctx) {
    e = e || {}; ctx = ctx || {};
    return { at: nowIsoOf(ctx.now), by: ctx.name || '', email: ctx.email || '', from: e.from || '', to: e.to || '', note: e.note || '' };
  }

  // ── 예약금 ──────────────────────────────────────────────────
  function requiresDeposit(treatment, config) {
    var t = normText(treatment);
    if (!t) return false;
    return cfgOf(config).deposit.requiredTreatments.some(function (n) { var k = normText(n); return k && t.indexOf(k) >= 0; });
  }
  function depositInfo(treatment, config) {
    var req = requiresDeposit(treatment, config);
    return { required: req, amount: req ? cfgOf(config).deposit.amount : 0 };
  }

  // ── 전화 ────────────────────────────────────────────────────
  function normalizePhone(v) { return String(v == null ? '' : v).replace(/\D/g, ''); }
  function maskPhone(v) {
    var d = normalizePhone(v);
    if (!d) return '';
    if (d.length === 11) return d.slice(0, 3) + '-****-' + d.slice(7);
    if (d.length === 10) return d.slice(0, d.startsWith('02') ? 2 : 3) + '-***' + (d.startsWith('02') ? '*' : '') + '-' + d.slice(6);
    if (d.length <= 4) return '****';
    return '****-' + d.slice(-4);
  }

  // ── 상담 차트 분류 추정 ─────────────────────────────────────
  function inferCategory(treatment, trackId) {
    var t = normText(treatment);
    if (/검사/.test(t)) return '검사';
    if (/수액|항노화|백옥|신데렐라|마늘주사|비타민주사|태반/.test(t)) return '수액';
    if (/주사|보톡스|보톨|필러|스킨부스터|리쥬란|쥬베룩|엑소좀|윤곽주사/.test(t)) return '주사';
    if (!t && (trackId === 'care' || trackId === 'iv')) return '수액';
    if (!t && trackId === 'skin') return '관리';
    return '시술';
  }

  // ── 문서 payload ────────────────────────────────────────────
  function newAppointment(input, ctx) {
    input = input || {}; ctx = ctx || {};
    var c = cfgOf(input.config || ctx.config);
    var at = nowIsoOf(ctx.now);
    var start = input.start || '';
    var dep = depositInfo(input.treatment, c);
    var depositRequired = typeof input.depositRequired === 'boolean' ? input.depositRequired : dep.required;
    var depositAmount = input.depositAmount != null && input.depositAmount !== ''
      ? Math.max(0, Math.round(Number(input.depositAmount) || 0))
      : (depositRequired ? c.deposit.amount : 0);
    var status = STATUS_ORDER.indexOf(input.status) >= 0 ? input.status
      : (start ? (depositRequired ? 'deposit_waiting' : 'confirmed') : 'requested');
    var phone = normalizePhone(input.phone);
    var by = { name: ctx.name || '', email: ctx.email || '' };
    var sr = isPlainObj(input.sourceRef) ? input.sourceRef : {};
    return {
      date: input.date || '',
      start: start,
      end: input.end || (start ? timeRangeOf(start, c.slotMin) : ''),
      track: input.track || '',
      status: status,
      name: String(input.name || '').trim(),
      phone: phone,
      phoneMasked: maskPhone(phone),
      chartNo: String(input.chartNo || '').trim(),
      treatment: String(input.treatment || '').trim(),
      procId: input.procId || '', procName: input.procName || '',
      depositRequired: depositRequired,
      depositAmount: depositAmount,
      deposit: { matched: false, depositId: '', matchedAt: null, matchedBy: '' },
      note: String(input.note || ''),
      channel: CHANNELS.indexOf(input.channel) >= 0 ? input.channel : 'desk',
      sourceRef: {
        inquiryId: sr.inquiryId || '', crmThreadId: sr.crmThreadId || '',
        naverReservationId: sr.naverReservationId || '', depositId: sr.depositId || ''
      },
      visitId: '',
      conflict: false,
      lockId: input.lockId || '',
      history: [historyEntry({ from: '', to: status }, { now: at, name: by.name, email: by.email })],
      createdBy: by, createdAt: at,
      updatedBy: { name: by.name, email: by.email }, updatedAt: at
    };
  }

  function summaryCounts(appointments) {
    var out = { total: 0 };
    STATUS_ORDER.forEach(function (s) { out[s] = 0; });
    (appointments || []).forEach(function (a) {
      if (!a) return;
      out.total++;
      if (out[a.status] != null && a.status !== 'total') out[a.status]++;
    });
    return out;
  }

  return {
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    STATUS_LABELS: STATUS_LABELS, STATUS_ORDER: STATUS_ORDER,
    CHANNEL_LABELS: CHANNEL_LABELS, CHANNEL_BADGES: CHANNEL_BADGES, CHANNELS: CHANNELS, TRACK_IDS: TRACK_IDS, LEGACY_TRACK_IDS: LEGACY_TRACK_IDS,
    normalizeConfig: normalizeConfig, encodeConfigForFirestore: encodeConfigForFirestore, encodeRanges: encodeRanges,
    tracksSorted: tracksSorted, doctorNameForTrack: doctorNameForTrack,
    ymd: ymd, parseYmd: parseYmd, addDays: addDays, dowOf: dowOf, minutesOf: minutesOf, hhmmOf: hhmmOf,
    fmtDateKo: fmtDateKo, expandRange: expandRange, timeRangeOf: timeRangeOf,
    resolveDayHours: resolveDayHours, staffingForDay: staffingForDay, leavePart: leavePart, leaveStatusOn: leaveStatusOn,
    isActiveEmployee: isActiveEmployee, clipRanges: clipRanges, isLegacyTrack: function (id, cfg) { var t = trackOf(id, cfg); return !!(t && t.legacy); }, slotsForDay: slotsForDay, isSlotAvailable: isSlotAvailable,
    slotLockId: slotLockId, slotLockIds: slotLockIds,
    isBlockingStatus: isBlockingStatus, isNaverHold: isNaverHold, isBlockingAppt: isBlockingAppt, statusActions: statusActions, revertTarget: revertTarget, historyEntry: historyEntry,
    requiresDeposit: requiresDeposit, depositInfo: depositInfo,
    normalizePhone: normalizePhone, maskPhone: maskPhone, inferCategory: inferCategory,
    newAppointment: newAppointment, summaryCounts: summaryCounts
  };
});
