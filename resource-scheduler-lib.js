/**
 * 자원 기반 동적 예약판 — 섀도우 수용력 계산 엔진 (순수 함수 · DOM/Firestore 없음, 2026-12-24)
 *   원장님 지시 12/23 22:28 · 12/24 00:08 승인. 표시·계산만 한다 — 예약 저장·차단·네이버 반영 없음.
 *
 *   4자원: 원장(유경훈·김민정 각 1) · 간호(근무 인원) · 피부(근무 인원) · 공간/베드(resource-recipes.js ROOMS)
 *   레시피 구간: prep → consult → anesthesia → procedure → after (분)
 *     lead doctor : 원장 = consult+procedure · 간호 = prep+after   (마취는 인력 FREE, 공간만)
 *     lead skin   : 피부 = procedure+after · 간호 = prep
 *     lead iv     : 간호 = prep+procedure+after
 *     lead aux    : 간호 = prep+after (staffless 면 인력 없음)
 *     공간 = 체류 전체. rooms 'ALL'(보톡스 단독)·[] 이면 공간 계산 안 함.
 *   근무 인원은 booking-lib.js staffingForDay(승인 연차·반차, 2/4 규칙) 를 그대로 쓴다. 반차 경계 = config.halfDaySplit(13:00).
 *
 *   evaluate(o) → { status:'가능'|'빠듯'|'마감', reason, availableRooms[], staffLoad{doctor,nurse,skin}, draft, recipe, doctor, room, anyRoom }
 *   daySlots(o) → [{ time, ...evaluate }]  (같은 날 기존 예약 점유는 한 번만 계산)
 */
(function (root) {
  'use strict';
  var isNode = typeof module === 'object' && module.exports;
  var RR = isNode ? require('./resource-recipes.js') : root.ResourceRecipes;
  function BL(o) { return (o && o.bookingLib) || (isNode ? require('./booking-lib.js') : root.BookingLib); }

  var DOCTORS = ['유경훈', '김민정'];
  var TRACK_DOCTOR = { yoo: '유경훈', kim: '김민정' };
  var BLOCKING = ['deposit_waiting', 'confirmed', 'arrived'];
  var DAY = 24 * 60;

  function mins(hhmm) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    return m ? (+m[1]) * 60 + (+m[2]) : NaN;
  }
  function hhmm(n) { n = Math.max(0, Math.round(n)); return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0'); }
  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[\s()\[\]·,./\-_]+/g, ''); }

  var BY_ID = {};
  RR.RECIPES.forEach(function (r) { BY_ID[r.id] = r; });
  var ROOM_BY_ID = {};
  RR.ROOMS.forEach(function (r) { ROOM_BY_ID[r.id] = r; });

  function recipeById(id) { return BY_ID[id] || (RR.ALIAS_NO[id] ? BY_ID[RR.ALIAS_NO[id]] : null) || null; }

  /** 시술명(회차 포함) → 레시피. 클리어밸런스는 회차로 나눈다(회차 없으면 1회차 — 원장 포함이라 보수적). 별칭은 가장 긴 일치. */
  function matchRecipe(text) {
    var t = norm(text);
    if (!t) return null;
    if (t.indexOf('클리어밸런스') >= 0 || /^cb\d/.test(t) || t.indexOf('clearbalance') >= 0) {
      var m = /([1-4])회/.exec(t) || /([1-4])차/.exec(t);
      var s = m ? m[1] : '1';
      return BY_ID[s === '2' || s === '4' ? 'cb24' : (s === '3' ? 'cb3' : 'cb1')];
    }
    var best = null, bestLen = 0;
    RR.RECIPES.forEach(function (r) {
      (r.aliases || []).concat([r.name]).forEach(function (a) {
        var n = norm(a);
        if (n && n.length > bestLen && t.indexOf(n) >= 0) { best = r; bestLen = n.length; }
      });
    });
    return best;
  }

  /** 레시피 → 구간 [{res:'doctor'|'nurse'|'skin', from, to}] (시작 기준 분) + 체류 총 */
  function segmentsOf(r) {
    var p = r.phases, o = 0, at = {};
    ['prep', 'consult', 'anesthesia', 'procedure', 'after'].forEach(function (k) { at[k] = [o, o + (p[k] || 0)]; o += p[k] || 0; });
    var map = { doctor: { doctor: ['consult', 'procedure'], nurse: ['prep', 'after'] },
      skin: { skin: ['procedure', 'after'], nurse: ['prep'] },
      iv: { nurse: ['prep', 'procedure', 'after'] },
      aux: r.staffless ? {} : { nurse: ['prep', 'after'] } }[r.lead] || {};
    var segs = [];
    Object.keys(map).forEach(function (res) {
      map[res].forEach(function (k) { if (at[k][1] > at[k][0]) segs.push({ res: res, phase: k, from: at[k][0], to: at[k][1] }); });
    });
    return { segs: segs, total: o };
  }
  /** 실점유(분) — 시트 occ 와 같아야 한다(테스트) */
  function occupancyOf(r) {
    var out = { doctor: 0, nurse: 0, skin: 0 };
    segmentsOf(r).segs.forEach(function (s) { out[s.res] += s.to - s.from; });
    return out;
  }

  // ── 근무 인원 ────────────────────────────────────────────
  /** o = { date, staff:{employees, leaveRequests}, config, bookingLib } → { known, split, doctors{이름:{am,pm}}, nurse{am,pm}, skin{am,pm}, offNames[] } */
  function staffPools(o) {
    o = o || {};
    var B = BL(o);
    var cfg = B.normalizeConfig(o.config || null);
    var split = mins(cfg.halfDaySplit || '13:00');
    var out = { known: false, split: split, doctors: {}, nurse: { am: 0, pm: 0 }, skin: { am: 0, pm: 0 }, offNames: [], pendingNames: [] };
    if (!o.staff || !Array.isArray(o.staff.employees)) {
      // 직원 목록을 못 읽음 — 원장 2 · 간호 1 · 피부 1 로 보수적으로 가정(결과에 '근무 미확인')
      DOCTORS.forEach(function (d) { out.doctors[d] = { am: 1, pm: 1 }; });
      out.nurse = { am: 1, pm: 1 }; out.skin = { am: 1, pm: 1 };
      return out;
    }
    out.known = true;
    function sf(trackId) { return B.staffingForDay({ config: cfg, trackId: trackId, date: o.date, staff: o.staff }); }
    [['yoo', '유경훈'], ['kim', '김민정']].forEach(function (x) {
      var s = sf(x[0]);
      out.doctors[x[1]] = { am: s.am > 0 ? 1 : 0, pm: s.pm > 0 ? 1 : 0 };
      out.offNames = out.offNames.concat(s.offNames || []); out.pendingNames = out.pendingNames.concat(s.pendingNames || []);
    });
    [['iv', 'nurse'], ['skin', 'skin']].forEach(function (x) {
      var s = sf(x[0]);
      out[x[1]] = { am: s.am, pm: s.pm };
      out.offNames = out.offNames.concat(s.offNames || []); out.pendingNames = out.pendingNames.concat(s.pendingNames || []);
    });
    return out;
  }
  function capAt(pool, t, split) { return t < split ? (pool.am || 0) : (pool.pm || 0); }

  // ── 점유표 ───────────────────────────────────────────────
  function newOcc() {
    var o = { doctor: {}, nurse: new Array(DAY).fill(0), skin: new Array(DAY).fill(0), room: {} };
    DOCTORS.forEach(function (d) { o.doctor[d] = new Array(DAY).fill(0); });
    RR.ROOMS.forEach(function (r) { o.room[r.id] = new Array(DAY).fill(0); });
    return o;
  }
  function roomIdsOf(r) { return r.rooms === 'ALL' || !Array.isArray(r.rooms) ? [] : r.rooms; }

  /**
   * 한 건 배치 시도. → { ok, kind('doctor'|'nurse'|'skin'|'room'|'time'), reason, doctor, room, availableRooms, tight[], staffLoad }
   *   o = { recipe, start(분), doctor(선호, 선택), occ, pools, closeAt(분, 선택) }
   */
  function tryPlace(o) {
    var r = o.recipe, t0 = o.start, occ = o.occ, pools = o.pools, split = pools.split;
    var sg = segmentsOf(r), total = sg.total, tight = [];
    var res = { ok: false, kind: '', reason: '', doctor: '', room: '', availableRooms: [], tight: tight, staffLoad: {} };
    if (!isFinite(t0)) { res.kind = 'time'; res.reason = '시각 오류'; return res; }
    if (isFinite(o.closeAt) && t0 + total > o.closeAt) { res.kind = 'time'; res.reason = '진료시간: ' + hhmm(t0 + total) + ' 종료(마감 ' + hhmm(o.closeAt) + ' 넘김)'; return res; }
    function segsOf(kind) { return sg.segs.filter(function (s) { return s.res === kind; }); }
    // ① 원장
    var dSegs = segsOf('doctor');
    if (dSegs.length) {
      var cands = r.doctorOnly ? [r.doctorOnly] : (o.doctor && DOCTORS.indexOf(o.doctor) >= 0 ? [o.doctor] : DOCTORS.slice());
      var why = [];
      for (var i = 0; i < cands.length && !res.doctor; i++) {
        var d = cands[i], pool = pools.doctors[d] || { am: 0, pm: 0 }, bad = '';
        for (var k = 0; k < dSegs.length && !bad; k++) {
          for (var t = t0 + dSegs[k].from; t < t0 + dSegs[k].to; t++) {
            if (capAt(pool, t, split) < 1) { bad = d + ' 휴무' + (pool.am || pool.pm ? '(' + (pool.am ? '오후' : '오전') + ' 반차)' : ''); break; }
            if (occ.doctor[d][t] >= 1) { bad = d + ' 다른 시술 중(' + hhmm(t) + ')'; break; }
          }
        }
        if (bad) why.push(bad); else res.doctor = d;
      }
      if (!res.doctor) {
        res.kind = 'doctor';
        res.reason = '원장: ' + why.join(' · ') + (r.doctorOnly ? ' — ' + r.doctorOnly + ' 전담' : '');
        return res;
      }
      res.staffLoad.doctor = { name: res.doctor, busyMin: occupancyOf(r).doctor };
    }
    // ② 간호 · ③ 피부
    var labels = { nurse: '간호', skin: '피부' };
    for (var q = 0; q < 2; q++) {
      var kind = q ? 'skin' : 'nurse', segs = segsOf(kind);
      if (!segs.length) continue;
      var peak = 0, capMin = Infinity, fail = '';
      segs.forEach(function (s) {
        for (var t = t0 + s.from; t < t0 + s.to && !fail; t++) {
          var cap = capAt(pools[kind], t, split), used = occ[kind][t];
          if (cap < 1) { fail = labels[kind] + ': 근무 없음(' + hhmm(t) + (t < split ? ' 오전' : ' 오후') + ')'; break; }
          if (used + 1 > cap) { fail = labels[kind] + ': 근무 ' + cap + '명 모두 사용 중(' + hhmm(t) + ')'; break; }
          peak = Math.max(peak, used + 1); capMin = Math.min(capMin, cap);
        }
      });
      if (fail) { res.kind = kind; res.reason = fail; return res; }
      res.staffLoad[kind] = { cap: capMin, peak: peak };
      if (peak >= capMin) tight.push(labels[kind] + ' 여유 0');
    }
    // ④ 공간
    var ids = roomIdsOf(r);
    if (r.rooms === 'ALL') {
      res.anyRoom = true;
      res.availableRooms = RR.ROOMS.map(function (x) { return x.name; });
    } else if (ids.length) {
      var left = 0;
      ids.forEach(function (id) {
        var rm = ROOM_BY_ID[id]; if (!rm) return;
        var mx = 0;
        for (var t = t0; t < t0 + total; t++) mx = Math.max(mx, occ.room[id][t]);
        if (mx < rm.count) { res.availableRooms.push(rm.name + (rm.count > 1 ? '(' + (rm.count - mx) + '/' + rm.count + ')' : '')); if (!res.room) res.room = id; left += rm.count - mx; }
      });
      if (!res.room) {
        res.kind = 'room';
        res.reason = '공간: ' + ids.map(function (id) { return (ROOM_BY_ID[id] || {}).name || id; }).join('·') + ' 사용 중';
        return res;
      }
      if (left - 1 <= 0) tight.push('공간 마지막 1자리');
    }
    res.ok = true;
    return res;
  }
  function commit(occ, recipe, start, placed) {
    segmentsOf(recipe).segs.forEach(function (s) {
      for (var t = start + s.from; t < start + s.to && t < DAY; t++) {
        if (s.res === 'doctor') { if (placed.doctor) occ.doctor[placed.doctor][t]++; }
        else occ[s.res][t]++;
      }
    });
    if (placed.room) { var total = segmentsOf(recipe).total; for (var t = start; t < start + total && t < DAY; t++) occ.room[placed.room][t]++; }
  }

  /** 네이버 접수 점유 — booking-lib isNaverHold 와 같은 기준(channel 'naver' · requested · 트랙·날짜·시작 있음) */
  function isNaverHoldAppt(a) { return !!(a && a.channel === 'naver' && a.status === 'requested' && a.track && a.date && a.start); }
  /** 같은 날 기존 예약(점유 상태만)을 시작 순으로 점유표에 올린다. 못 붙인 예약도 강제로 올리고 conflicts 에 남긴다. */
  function buildOccupancy(o) {
    var occ = newOcc(), pools = o.pools, placed = [], conflicts = [];
    var blocking = BLOCKING;
    try { var B = BL(o); if (B && B.normalizeConfig) blocking = B.normalizeConfig(o.config || null).blockingStatuses || BLOCKING; } catch (_) {}
    (o.appointments || []).filter(function (a) { return a && a.start && (blocking.indexOf(a.status) >= 0 || isNaverHoldAppt(a)) && (!o.date || !a.date || a.date === o.date); })
      .slice().sort(function (a, b) { return mins(a.start) - mins(b.start); })
      .forEach(function (a) {
        var rec = matchRecipe(a.treatment || a.procName || '') || RR.FALLBACK[a.track] || RR.FALLBACK.yoo;
        var start = mins(a.start);
        var p = tryPlace({ recipe: rec, start: start, doctor: TRACK_DOCTOR[a.track] || '', occ: occ, pools: pools });
        if (!p.ok) {
          conflicts.push({ id: a.id || '', start: a.start, recipe: rec.name, reason: p.reason });
          var ids = roomIdsOf(rec);
          p = { doctor: rec.doctorOnly || TRACK_DOCTOR[a.track] || (segmentsOf(rec).segs.some(function (s) { return s.res === 'doctor'; }) ? DOCTORS[0] : ''), room: ids[0] || '' };
        }
        commit(occ, rec, start, p);
        placed.push({ id: a.id || '', start: a.start, track: a.track || '', recipe: rec.id, recipeName: rec.name, estimated: !!rec.fallback, doctor: p.doctor, room: p.room });
      });
    return { occ: occ, placed: placed, conflicts: conflicts };
  }

  function resolveRecipe(o) {
    if (o.recipe && o.recipe.phases) return o.recipe;
    return recipeById(o.recipeId) || matchRecipe(o.treatment || '') || null;
  }
  function cloneOcc(occ) {
    var c = { doctor: {}, nurse: occ.nurse.slice(), skin: occ.skin.slice(), room: {} };
    Object.keys(occ.doctor).forEach(function (k) { c.doctor[k] = occ.doctor[k].slice(); });
    Object.keys(occ.room).forEach(function (k) { c.room[k] = occ.room[k].slice(); });
    return c;
  }

  /**
   * o = { recipeId | treatment, start('HH:MM'), count(인원, 기본 1), doctor(선호 원장 이름, 선택), date,
   *       appointments[], staff{employees, leaveRequests}, config, closeAt('HH:MM', 선택), _base(daySlots 내부) }
   */
  function evaluate(o) {
    o = o || {};
    var r = resolveRecipe(o);
    if (!r) return { status: '마감', reason: '레시피 없음 — 시술명을 확인하세요', availableRooms: [], staffLoad: {}, draft: false, recipe: null };
    var base = o._base || (function () { var pools = staffPools(o); return Object.assign({ pools: pools }, buildOccupancy(Object.assign({}, o, { pools: pools }))); })();
    var occ = cloneOcc(base.occ), start = mins(o.start), n = Math.max(1, Math.floor(Number(o.count) || 1));
    var first = null, tight = [], last = null;
    for (var i = 0; i < n; i++) {
      var p = tryPlace({ recipe: r, start: start, doctor: o.doctor || '', occ: occ, pools: base.pools, closeAt: mins(o.closeAt) });
      if (!p.ok) {
        return finish('마감', (n > 1 ? (i + 1) + '번째: ' : '') + p.reason, first || p, p.kind);
      }
      if (!first) first = p;
      last = p;
      tight = tight.concat(p.tight);
      commit(occ, r, start, p);
    }
    return finish(tight.length ? '빠듯' : '가능', tight.length ? tight.filter(function (x, j, a) { return a.indexOf(x) === j; }).join(' · ') : '', first, '', last);

    function finish(status, reason, p, kind, lastP) {
      var notes = [];
      if (r.draft) notes.push('초안');
      if (!base.pools.known) notes.push('근무 미확인');
      return {
        status: status,
        reason: reason + (notes.length ? (reason ? ' · ' : '') + notes.join(' · ') : ''),
        blockedBy: kind || '',
        availableRooms: (p && p.availableRooms) || [],
        anyRoom: !!(p && p.anyRoom),
        staffLoad: ((lastP || p) && (lastP || p).staffLoad) || {},
        draft: !!r.draft,
        recipe: { id: r.id, no: r.no, name: r.name, total: segmentsOf(r).total },
        doctor: (p && p.doctor) || '',
        room: (p && p.room) ? (ROOM_BY_ID[p.room] || {}).name || p.room : ''
      };
    }
  }

  /** o = evaluate 입력 + times['HH:MM'] → [{time, ...}] */
  function daySlots(o) {
    o = o || {};
    var pools = staffPools(o);
    var base = Object.assign({ pools: pools }, buildOccupancy(Object.assign({}, o, { pools: pools })));
    return (o.times || []).map(function (tm) {
      return Object.assign({ time: tm }, evaluate(Object.assign({}, o, { start: tm, _base: base })));
    });
  }

  var api = {
    DOCTORS: DOCTORS, ROOMS: RR.ROOMS, RECIPES: RR.RECIPES,
    matchRecipe: matchRecipe, recipeById: recipeById, segmentsOf: segmentsOf, occupancyOf: occupancyOf,
    staffPools: staffPools, buildOccupancy: buildOccupancy, evaluate: evaluate, daySlots: daySlots,
    minutesOf: mins, hhmmOf: hhmm
  };
  if (isNode) module.exports = api;
  else root.ResourceScheduler = api;
})(typeof window !== 'undefined' ? window : this);
