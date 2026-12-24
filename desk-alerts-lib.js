/* ===========================================================
   desk-alerts-lib.js — 「🗂 데스크 현황판」 대기 경과 알림 카드 피드 순수 로직 (2026-12-24 · 베가스 UI B 묶음 P1-2)
   -----------------------------------------------------------
   화면·Firestore 없음 (Node 테스트: test/consult/desk-alerts.test.mjs). 화면은 consult-board-tab.js 의 #cbAlerts.

   알림 종류 (기준 시각 = 지금, 분 단위 내림)
     · late  — 예약(예약대기·예약금대기·확정)인데 예약 시각이 지나도 접수 안 됨   "홍길동님 예약 시각 20분 경과(미도착)"
     · wait  — 접수 후 대기(deskStatus waiting)가 길어짐 (arrivedAt 기준)         "홍길동님 로비 대기 25분 경과"
     · stay  — 상담중·마취중·시술중이 기준보다 길어짐 (deskUpdatedAt 기준)       "홍길동님 마취실 45분 경과"
     · move  — 최근 10분 안에 상담/마취/시술로 바뀜(정보)                          "홍길동님 시술실 이동"
   데이터는 buildBoard 와 같은 appointments(오늘)·visits(오늘)만 쓴다. 쓰기 없음. 로비/입실 실시간 로그는 없어서
   방 번호 대신 단계 이름(로비·상담실·마취실·시술실)을 장소로 쓴다. 원번호·주민번호는 다루지 않는다.
   =========================================================== */
(function (root, factory) {
  'use strict';
  var cbl = (root && root.ConsultBoardLib) || null;
  if (!cbl && typeof module === 'object' && module.exports && typeof require === 'function') {
    try { cbl = require('./consult-board-lib.js'); } catch (_) { cbl = null; }
  }
  var api = factory(cbl);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.DeskAlertsLib = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function (CBL) {
  'use strict';

  /** 기준(분) — late/wait 는 이 값부터 알림, urgent 부터 빨간 강조 · stay 는 단계별 기준 · move 는 최근 N분 */
  var THRESHOLDS = {
    late: 10, lateUrgent: 30,
    wait: 15, waitUrgent: 30,
    stay: { consulting: 30, anesthesia: 40, procedure: 60 },
    moveRecent: 10
  };
  var PLACES = { waiting: '로비', consulting: '상담실', anesthesia: '마취실', procedure: '시술실' };
  var LEVEL_RANK = { urgent: 0, warn: 1, info: 2 };
  var DEFAULT_LIMIT = 5;

  function pad2(n) { return String(n).padStart(2, '0'); }
  function nowMs(now) { return now == null ? Date.now() : (now instanceof Date ? now.getTime() : new Date(now).getTime()); }
  /** 'YYYY-MM-DD' + 'HH:MM' (KST) → epoch ms */
  function kstMs(ymd, hhmm) {
    var d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
    var t = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    if (!d || !t) return NaN;
    return Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1] - 9, +t[2]);
  }
  function isoMs(iso) { if (!iso) return NaN; var t = new Date(iso).getTime(); return isFinite(t) ? t : NaN; }
  function minsBetween(fromMs, toMs) { return Math.floor((toMs - fromMs) / 60000); }
  function hm(ms) { if (!isFinite(ms)) return ''; var d = new Date(ms + 9 * 3600 * 1000); return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()); }

  /** 만 나이 — birth 'YYYY-MM-DD' | 'YYYYMMDD' | 'YYMMDD'(6자리는 판단 불가라 null) */
  function manAge(birth, todayYmd) {
    var s = String(birth || '').replace(/[^0-9]/g, '');
    if (s.length !== 8) return null;
    var by = +s.slice(0, 4), bm = +s.slice(4, 6), bd = +s.slice(6, 8);
    var t = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(todayYmd || ''));
    if (!t || !by || !bm || !bd) return null;
    var age = +t[1] - by;
    if (+t[2] < bm || (+t[2] === bm && +t[3] < bd)) age--;
    return age >= 0 && age < 130 ? age : null;
  }
  function genderLabel(g) {
    var s = String(g || '').trim().toLowerCase();
    if (!s) return '';
    if (s === 'm' || s === 'male' || s === '남' || s === '남성') return '남';
    if (s === 'f' || s === 'female' || s === '여' || s === '여성') return '여';
    return String(g);
  }
  function pick(a, b, keys) {
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (a && a[k] != null && a[k] !== '') return a[k];
      if (b && b[k] != null && b[k] !== '') return b[k];
    }
    return null;
  }

  /** 펼침 3행 — 값이 있는 칸만. 차트#는 없으면 '없음'으로 늘 보인다 */
  function detailRows(it, visit, appt, place, timeLabel, timeText, todayYmd) {
    var patient = [{ label: '차트#', value: it.chartNo ? '#' + it.chartNo : '없음' }];
    var g = genderLabel(pick(visit, appt, ['gender', 'sex']));
    if (g) patient.push({ label: '성별', value: g });
    var age = manAge(pick(visit, appt, ['birthDate', 'birth', 'birthday']), todayYmd);
    if (age != null) patient.push({ label: '만나이', value: '만 ' + age + '세' });
    var vip = pick(visit, appt, ['vip', 'isVip']);
    if (vip === true || vip === 'Y' || vip === 'y') patient.push({ label: 'VIP', value: 'VIP' });
    var nat = pick(visit, appt, ['nationality', 'country']);
    if (nat) patient.push({ label: '국적', value: String(nat) });
    var doctor = String(pick(visit, null, ['doctorName']) || (CBL ? CBL.trackLabel(it.track) : '') || '');
    var treatment = [];
    if (doctor) treatment.push({ label: '담당', value: doctor });
    if (it.treatment) treatment.push({ label: '시술', value: it.treatment });
    var room = [];
    if (place) room.push({ label: '자원', value: place });
    if (timeText) room.push({ label: timeLabel, value: timeText });
    return [
      { key: 'patient', title: '환자 정보', cells: patient },
      { key: 'treatment', title: '시술 정보', cells: treatment },
      { key: 'room', title: place ? '입실 정보' : '예약 정보', cells: room }
    ].filter(function (r) { return r.cells.length; });
  }

  function mk(o) {
    return {
      id: o.kind + ':' + o.it.key, kind: o.kind, level: o.level, minutes: o.minutes, time: o.time,
      itemKey: o.it.key, name: o.it.name || '(이름 없음)', chartNo: o.it.chartNo || '', track: o.it.track || '',
      parts: o.parts, detail: o.detail
    };
  }

  /**
   * 알림 목록 (긴급 → 주의 → 정보, 같은 등급은 경과 분이 긴 순).
   * @param o {appointments, visits, date?, now?, track?, thresholds?}
   * @returns [{id, kind, level:'urgent'|'warn'|'info', minutes, time, itemKey, name, chartNo, track,
   *            parts:[{type:'name'|'text'|'place'|'num', text}], detail:[{key,title,cells:[{label,value}]}]}]
   */
  function buildAlerts(o) {
    o = o || {};
    if (!CBL) return [];
    var T = Object.assign({}, THRESHOLDS, o.thresholds || {});
    T.stay = Object.assign({}, THRESHOLDS.stay, (o.thresholds && o.thresholds.stay) || {});
    var now = nowMs(o.now);
    var date = o.date || CBL.kstToday(now);
    var b = CBL.buildBoard({ appointments: o.appointments, visits: o.visits, date: date, track: o.track || 'all' });
    var vById = {}, aById = {};
    (o.visits || []).forEach(function (v) { if (v && v.id) vById[v.id] = v; });
    (o.appointments || []).forEach(function (a) { if (a && a.id) aById[a.id] = a; });
    var out = [];

    b.reserve.forEach(function (it) {
      var at = kstMs(date, it.start);
      if (!isFinite(at)) return;
      var m = minsBetween(at, now);
      if (m < T.late) return;
      var appt = aById[it.apptId];
      out.push(mk({
        kind: 'late', it: it, minutes: m, time: it.start, level: m >= T.lateUrgent ? 'urgent' : 'warn',
        parts: [{ type: 'name', text: it.name + '님' }, { type: 'text', text: ' 예약 시각 ' }, { type: 'num', text: m + '분' }, { type: 'text', text: ' 경과(미도착)' }],
        detail: detailRows(it, null, appt, '', '예약', it.start + (it.apptLabel ? ' · ' + it.apptLabel : ''), date)
      }));
    });

    b.progress.forEach(function (it) {
      if (it.kind !== 'visit') return;
      var v = vById[it.visitId], appt = aById[it.apptId];
      var st = it.deskStatus, place = PLACES[st] || '';
      if (st === 'waiting') {
        var arr = isoMs(it.arrivedAt);
        if (!isFinite(arr)) return;
        var wm = minsBetween(arr, now);
        if (wm < T.wait) return;
        out.push(mk({
          kind: 'wait', it: it, minutes: wm, time: hm(arr), level: wm >= T.waitUrgent ? 'urgent' : 'warn',
          parts: [{ type: 'name', text: it.name + '님' }, { type: 'text', text: ' ' }, { type: 'place', text: place }, { type: 'text', text: ' 대기 ' }, { type: 'num', text: wm + '분' }, { type: 'text', text: ' 경과' }],
          detail: detailRows(it, v, appt, place, '접수', hm(arr), date)
        }));
        return;
      }
      var since = isoMs(v && v.deskUpdatedAt);
      if (!isFinite(since)) since = isoMs(it.arrivedAt);
      if (!isFinite(since)) return;
      var sm = minsBetween(since, now);
      var lim = T.stay[st];
      if (lim != null && sm >= lim) {
        out.push(mk({
          kind: 'stay', it: it, minutes: sm, time: hm(since), level: 'warn',
          parts: [{ type: 'name', text: it.name + '님' }, { type: 'text', text: ' ' }, { type: 'place', text: place }, { type: 'text', text: ' ' }, { type: 'num', text: sm + '분' }, { type: 'text', text: ' 경과' }],
          detail: detailRows(it, v, appt, place, '입실', hm(since), date)
        }));
      } else if (sm >= 0 && sm < T.moveRecent) {
        out.push(mk({
          kind: 'move', it: it, minutes: sm, time: hm(since), level: 'info',
          parts: [{ type: 'name', text: it.name + '님' }, { type: 'text', text: ' ' }, { type: 'place', text: place }, { type: 'text', text: ' 이동' }],
          detail: detailRows(it, v, appt, place, '입실', hm(since), date)
        }));
      }
    });

    out.sort(function (x, y) {
      var r = LEVEL_RANK[x.level] - LEVEL_RANK[y.level];
      if (r) return r;
      if (x.level === 'info') return x.minutes - y.minutes;   // 정보(이동)는 최신 순
      return (y.minutes - x.minutes) || String(x.name).localeCompare(String(y.name));
    });
    return out;
  }

  /** 화면 표시분 — 접힘이면 0건, 아니면 limit(기본 5)건 + 숨긴 수 */
  function visibleAlerts(list, opt) {
    opt = opt || {};
    list = list || [];
    if (opt.collapsed) return { shown: [], hidden: list.length };
    var lim = opt.showAll ? list.length : (opt.limit || DEFAULT_LIMIT);
    return { shown: list.slice(0, lim), hidden: Math.max(0, list.length - lim) };
  }
  function summaryCounts(list) {
    var c = { total: 0, urgent: 0, warn: 0, info: 0 };
    (list || []).forEach(function (a) { c.total++; c[a.level] = (c[a.level] || 0) + 1; });
    return c;
  }

  return {
    THRESHOLDS: THRESHOLDS, PLACES: PLACES, DEFAULT_LIMIT: DEFAULT_LIMIT,
    kstMs: kstMs, manAge: manAge, genderLabel: genderLabel,
    buildAlerts: buildAlerts, visibleAlerts: visibleAlerts, summaryCounts: summaryCounts
  };
});
