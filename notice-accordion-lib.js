/* ===========================================================
   notice-accordion-lib.js — 📢 공지 목록 접이식 아코디언 순수 로직 (2026-12-24 · 베가스 UI B 묶음 P1-3)
   -----------------------------------------------------------
   화면·Firestore 없음 (Node 테스트: test/ui/staff-notice-accordion.test.mjs). 화면은 staff.html _noticeAccRowHtml.

   · 헤더 메타: "2026.09.08(화) 09:30 · 실장 김직원" — 날짜 = 공지 날짜(n.date), 시각 = 작성 시각(createdAt, KST).
     작성일이 공지 날짜와 다르면 "2026.09.08(화) · 작성 09.05 14:10 · …" 로 둘 다 보여 준다(시각을 다른 날에 붙이지 않게).
   · 제목: 본문 첫 줄(라벨 줄 제외). 화면은 2줄까지 말줄임.
   · 펼침 라벨-값 3행: 일시 / 장소 / 대상 — 값이 있는 것만.
       본문에 "일시: …" "장소: …" "대상: …" 줄이 있으면 그 값(일정·시간 → 일시, 위치 → 장소).
       일시가 없으면 공지 날짜, 대상이 없으면 본문의 @멘션 이름.
   · 펼침 상태: 사용자가 누른 적 있는 공지는 그 값, 아니면 목록 첫 항목만 펼침(베가스 05).
   데이터 변경 없음(notices 스키마 그대로).
   =========================================================== */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.NoticeAccLib = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function () {
  'use strict';

  var DOW = ['일', '월', '화', '수', '목', '금', '토'];
  var ROLE_LABELS = { doctor: '원장', nurse: '간호사', coordinator: '코디네이터', marketing: '마케팅', manager: '실장', esthetician: '피부관리사', desk: '데스크' };
  var INFO_KEYS = { '일시': '일시', '일정': '일시', '시간': '일시', '장소': '장소', '위치': '장소', '대상': '대상' };
  var INFO_RE = /^\s*[-•·*]?\s*(일시|일정|시간|장소|위치|대상)\s*[:：]\s*(.+?)\s*$/;

  function pad2(n) { return String(n).padStart(2, '0'); }
  /** 'YYYY-MM-DD' → '2026.09.08(화)' · 형식이 아니면 원문 */
  function fmtYmdDow(ymd) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
    if (!m) return String(ymd || '');
    var dow = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay();
    return m[1] + '.' + m[2] + '.' + m[3] + '(' + DOW[dow] + ')';
  }
  /** ISO → KST {ymd, md:'MM.DD', hm:'HH:MM'} · 잘못된 값 null */
  function kstParts(iso) {
    if (!iso) return null;
    var t = new Date(iso).getTime();
    if (!isFinite(t)) return null;
    var d = new Date(t + 9 * 3600 * 1000);
    var ymd = d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
    return { ymd: ymd, md: pad2(d.getUTCMonth() + 1) + '.' + pad2(d.getUTCDate()), hm: pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) };
  }
  function roleLabel(role) {
    var r = String(role || '').trim();
    return ROLE_LABELS[r] || r;
  }
  /** 작성자 "직책 이름" — dir = [{name, role}] (NoticeLib.buildDirectory). 이름에 이미 직책이 들어 있으면 그대로 */
  function authorLabel(createdBy, dir) {
    var name = String(createdBy || '').trim();
    if (!name) return '';
    var hit = null;
    (dir || []).forEach(function (d) { if (!hit && d && d.name === name) hit = d; });
    var role = hit ? roleLabel(hit.role) : '';
    if (!role || name.indexOf(role) >= 0) return name;
    return role + ' ' + name;
  }
  function metaLine(n, dir) {
    n = n || {};
    var date = fmtYmdDow(n.date);
    var c = kstParts(n.createdAt);
    var when = date;
    if (c) when = (c.ymd === n.date) ? (date + ' ' + c.hm) : (date + ' · 작성 ' + c.md + ' ' + c.hm);
    var who = authorLabel(n.createdBy, dir);
    return [when, who].filter(Boolean).join(' · ');
  }

  /** 본문 → {title, info{일시,장소,대상}, rest} */
  function splitNotice(text) {
    var lines = String(text == null ? '' : text).split(/\r?\n/);
    var info = {}, rest = [], title = '', titleIdx = -1;
    lines.forEach(function (ln, i) {
      var m = INFO_RE.exec(ln);
      if (m) { var k = INFO_KEYS[m[1]]; if (!info[k]) info[k] = m[2]; return; }
      if (titleIdx < 0 && ln.trim()) { title = ln.trim(); titleIdx = i; return; }
      rest.push(ln);
    });
    // 앞뒤 빈 줄 정리
    while (rest.length && !rest[0].trim()) rest.shift();
    while (rest.length && !rest[rest.length - 1].trim()) rest.pop();
    if (!title) title = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();   // 라벨 줄만 있는 공지
    return { title: title, info: info, rest: rest.join('\n') };
  }
  /** 펼침 라벨-값 행 (값이 있는 것만) — mentionNames: 본문에 들어 있는 @이름 목록 */
  function infoRows(n, mentionNames) {
    n = n || {};
    var s = splitNotice(n.text);
    var rows = [];
    var when = s.info['일시'] || fmtYmdDow(n.date);
    if (when) rows.push({ label: '일시', value: when });
    if (s.info['장소']) rows.push({ label: '장소', value: s.info['장소'] });
    var who = s.info['대상'] || ((mentionNames || []).length ? mentionNames.map(function (x) { return '@' + x; }).join(', ') : '');
    if (who) rows.push({ label: '대상', value: who });
    return rows;
  }
  /** 펼침 여부 — state: {id: bool} (사용자가 누른 값). 없으면 목록 첫 항목(idx 0)만 펼침 */
  function isOpen(id, idx, state) {
    if (state && Object.prototype.hasOwnProperty.call(state, id)) return !!state[id];
    return idx === 0;
  }
  /** 토글 후 새 상태(입력 불변) */
  function toggle(state, id, idx) {
    var next = Object.assign({}, state || {});
    next[id] = !isOpen(id, idx, state);
    return next;
  }

  return {
    DOW: DOW, ROLE_LABELS: ROLE_LABELS,
    fmtYmdDow: fmtYmdDow, kstParts: kstParts, roleLabel: roleLabel, authorLabel: authorLabel, metaLine: metaLine,
    splitNotice: splitNotice, infoRows: infoRows, isOpen: isOpen, toggle: toggle
  };
});
