/* ===========================================================
   survey-lib.js — 만족도 설문 집계·검색 로직 (화면 없음)
   -----------------------------------------------------------
   · 통합앱 staff.html 의 📝 만족도 설문 탭(survey-tab.js)이 쓴다.
   · Node 단위 테스트(test/surveys/survey-lib.test.mjs)도 같은 파일을 require 한다.
   · 원본 surveys 문서는 손대지 않는다. 이름·차트번호 매칭은 surveyLinks 에만.
   =========================================================== */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;   // Node 테스트
  if (root) root.SurveyLib = api;                                           // 브라우저
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function () {
  'use strict';

  var REVISIT_LABELS = { yes: '꼭 다시 오고 싶어요', maybe: '고민 중이에요', no: '잘 모르겠어요' };
  var REVISIT_SHORT = { yes: '꼭 다시', maybe: '고민 중', no: '모르겠음' };
  var SCALE_LABELS = ['많이 아쉬워요', '조금 아쉬워요', '보통이에요', '좋았어요', '아주 좋았어요'];

  // Firestore Timestamp · Date · 초 단위 숫자 · ISO 문자열을 모두 Date 로
  function asDate(v) {
    if (!v) return null;
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
    if (typeof v.toDate === 'function') { try { return v.toDate(); } catch (e) { return null; } }
    if (typeof v === 'object' && typeof v.seconds === 'number') return new Date(v.seconds * 1000);
    if (typeof v === 'number') return new Date(v);
    if (typeof v === 'string') {
      var d = new Date(v);
      return isNaN(d.getTime()) ? null : d;
    }
    return null;
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  // 'YYYY-MM-DD' (로컬 시각)
  function ymd(v) {
    var d = asDate(v);
    if (!d) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  // 'MM.DD HH:MM'
  function stamp(v) {
    var d = asDate(v);
    if (!d) return '-';
    return pad2(d.getMonth() + 1) + '.' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function scoreText(n) {
    var v = Number(n);
    return (Number.isInteger(v) && v >= 1 && v <= 5) ? v + '점' : '-';
  }

  function revisitText(v) { return REVISIT_LABELS[v] || '-'; }

  function isVersion2(s) { return !!(s && Number(s.version) === 2); }

  // 최근 N일 요약 — 평균은 version 2 응답만(문항이 같은 응답), 이전 문항은 개수만 센다.
  function summarize(surveys, opts) {
    opts = opts || {};
    var days = (typeof opts.days === 'number') ? opts.days : 30;
    var now = asDate(opts.now) || new Date();
    var from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

    var list = Array.isArray(surveys) ? surveys : [];
    var sumS = 0, sumK = 0, nS = 0, nK = 0, yes = 0, revisit = 0;
    var v2 = 0, v1 = 0, unmatched = 0;

    list.forEach(function (s) {
      var d = asDate(s && s.createdAt);
      var inWindow = d ? (d.getTime() >= from.getTime() && d.getTime() <= now.getTime()) : false;
      if (isVersion2(s)) {
        if (inWindow) {
          v2++;
          if (Number.isInteger(Number(s.satisfaction)) && s.satisfaction !== null && s.satisfaction !== '') {
            sumS += Number(s.satisfaction); nS++;
          }
          if (Number.isInteger(Number(s.skill)) && s.skill !== null && s.skill !== '') {
            sumK += Number(s.skill); nK++;
          }
          revisit++;
          if (s.revisit === 'yes') yes++;
        }
      } else if (inWindow) {
        v1++;
      }
      if (!opts.links || !opts.links[s.id]) unmatched++;
    });

    return {
      days: days,
      count: v2 + v1,
      v2: v2,
      v1: v1,
      avgSatisfaction: nS ? Math.round((sumS / nS) * 10) / 10 : null,
      avgSkill: nK ? Math.round((sumK / nK) * 10) / 10 : null,
      yesRate: revisit ? Math.round((yes / revisit) * 100) : null,
      yesCount: yes,
      revisitCount: revisit,
      unmatched: unmatched,
      total: list.length
    };
  }

  // 목록 필터 — 모드(전체/미매칭/매칭됨) + 기간 + 차트번호 + 이름
  function filterSurveys(surveys, links, opts) {
    links = links || {};
    opts = opts || {};
    var mode = opts.mode || 'all';
    var from = opts.from ? String(opts.from) : '';
    var to = opts.to ? String(opts.to) : '';
    var chartNo = String(opts.chartNo || '').trim().toLowerCase();
    var name = String(opts.name || '').trim().toLowerCase();
    var q = String(opts.search || '').trim().toLowerCase();   // 이름·차트번호를 한 칸에서 같이 찾는다(OR)

    return (Array.isArray(surveys) ? surveys : []).filter(function (s) {
      var link = links[s.id] || null;
      if (mode === 'matched' && !link) return false;
      if (mode === 'unmatched' && link) return false;

      var day = ymd(s.createdAt);
      if (from && day && day < from) return false;
      if (to && day && day > to) return false;

      var c = link && link.chartNo ? String(link.chartNo).toLowerCase() : '';
      var n = link && link.name ? String(link.name).toLowerCase() : '';

      if (chartNo && c.indexOf(chartNo) < 0) return false;
      if (name && n.indexOf(name) < 0) return false;
      if (q && n.indexOf(q) < 0 && c.indexOf(q) < 0) return false;
      return true;
    });
  }

  // 같은 차트번호 응답만 모으기
  function byChartNo(surveys, links, chartNo) {
    return filterSurveys(surveys, links, { mode: 'matched', chartNo: String(chartNo || '') });
  }

  function sortNewest(surveys) {
    return (Array.isArray(surveys) ? surveys.slice() : []).sort(function (a, b) {
      var da = asDate(a.createdAt), dbb = asDate(b.createdAt);
      var ta = da ? da.getTime() : 0, tb = dbb ? dbb.getTime() : 0;
      return tb - ta;
    });
  }

  return {
    REVISIT_LABELS: REVISIT_LABELS,
    REVISIT_SHORT: REVISIT_SHORT,
    SCALE_LABELS: SCALE_LABELS,
    asDate: asDate,
    ymd: ymd,
    stamp: stamp,
    esc: esc,
    scoreText: scoreText,
    revisitText: revisitText,
    isVersion2: isVersion2,
    summarize: summarize,
    filterSurveys: filterSurveys,
    byChartNo: byChartNo,
    sortNewest: sortNewest
  };
});
