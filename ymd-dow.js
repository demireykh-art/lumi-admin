/* 📅 날짜 옆 요일 — 'YYYY-MM-DD' → 'YYYY-MM-DD(월)' (2026-12-23, 원장님 지시)
   문자열을 직접 쪼개 로컬 Date(y, m-1, d) 로 요일을 구한다.
   new Date('YYYY-MM-DD') 는 UTC 자정으로 읽혀 타임존에 따라 하루가 밀릴 수 있어 쓰지 않는다.
   빈 값·형식이 다른 값은 원문 그대로 돌려준다. 화면 없음. */
(function (root) {
  'use strict';
  var DOW_KO = ['일', '월', '화', '수', '목', '금', '토'];
  function dowOf(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s == null ? '' : s).trim());
    if (!m) return '';
    var y = +m[1], mo = +m[2], d = +m[3];
    var dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return '';
    return DOW_KO[dt.getDay()];
  }
  function ymdWithDow(s) {
    var w = dowOf(s);
    return w ? String(s).trim() + '(' + w + ')' : (s == null ? '' : String(s));
  }
  var api = { DOW_KO: DOW_KO, dowOf: dowOf, ymdWithDow: ymdWithDow };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.YmdDow = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
