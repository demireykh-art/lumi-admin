/* ===========================================================
   booking-callback-lib.js — 📅 예약판 「📞 재예약 콜백 요청 · 통화 결과 로그」 순수 로직 (2026-12-22)
   -----------------------------------------------------------
   화면·Firestore 없음 (Node 테스트: test/booking/booking-callback.test.mjs). 화면은 booking-board-tab.js.
   배경: 신청 시간대가 이미 마감됐을 때 Slack #예약슬롯보고 한 줄 + 스레드로 적던 통화 결과를
        예약 문서(appointments/{id}) 한 곳에 모은다(원장님 12/22 22:24 "모든 예약관련을 한곳으로").

   저장 — 예약 문서의 **추가 필드만** (기존 status·STATUS_LABELS·history 형식은 건드리지 않는다):
     callback     = { status, requestedAt, requestedBy(email), requestedByName, memo, nextAt, updatedAt, updatedBy(email), updatedByName }
     callbackLogs = [{ id, at, by(email), byName, from, status, memo, nextAt }]   (append-only · 오래된 순 저장, 화면은 최신순)
   콜백 상태 5종: pending 요청대기 · changed 통화완료(변경희망) · no_answer 부재중 · hold 보류 · closed 취소완료
   규칙: appointments update = isBookingEditor() 그대로(필드 제한 없음) → 규칙 변경 없음.
   ⚠️ 메모에 주민등록번호 형태가 있으면 저장 거부(민감정보 최소화).
   =========================================================== */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BookingCallbackLib = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  var STATUSES = ['pending', 'changed', 'no_answer', 'hold', 'closed'];
  var LABELS = {
    pending: '요청대기',
    changed: '통화완료(변경희망)',
    no_answer: '부재중',
    hold: '보류',
    closed: '취소완료'
  };
  var BADGE_SHORT = { pending: '요청대기', changed: '변경희망', no_answer: '부재중', hold: '보류', closed: '취소완료' };
  var MEMO_MAX = 300;
  var LOG_MAX = 100;

  /** 통화 안내 기준 문구 — '일방적'·'취소' 단어 금지(원장님 12/22 22:23) */
  var CALL_SCRIPT = '신청해 주신 시간대에 이미 예약이 차 있어, 편하신 다른 시간으로 먼저 도와드리려 연락드렸습니다.';
  var SCRIPT_BANNED = ['일방적', '취소'];
  var SENSITIVE_NOTE = '주민등록번호·증상·병력 등 민감한 의료정보는 적지 마세요. 이름·연락처·원래 일시·담당·사유만 적어 주세요.';

  var RRN_RE = /(^|[^0-9])\d{6}\s*-?\s*[1-8]\d{6}([^0-9]|$)/;

  function isStatus(s) { return STATUSES.indexOf(s) >= 0; }
  function label(s) { return LABELS[s] || ''; }
  function badgeText(cb) { return cb && isStatus(cb.status) ? '📞 ' + BADGE_SHORT[cb.status] : ''; }

  /** 안내 문구에 금지 단어가 있으면 그 단어 목록 */
  function bannedWordsIn(text) {
    var t = String(text == null ? '' : text);
    return SCRIPT_BANNED.filter(function (w) { return t.indexOf(w) >= 0; });
  }
  function hasSensitive(memo) { return RRN_RE.test(String(memo == null ? '' : memo)); }

  /** 허용 전이: 없음 → pending 만 / closed → pending(다시 요청) 만 / 그 밖에는 5종 모두(같은 상태 = 추가 통화 기록) */
  function canTransition(from, to) {
    if (!isStatus(to)) return false;
    if (!from) return to === 'pending';
    if (!isStatus(from)) return to === 'pending';
    if (from === 'closed') return to === 'pending';
    return true;
  }
  /** 드로어 select 에 보여 줄 다음 상태 */
  function nextOptions(from) { return STATUSES.filter(function (s) { return canTransition(from, s); }); }

  function cleanMemo(m) { return String(m == null ? '' : m).replace(/\r\n?/g, '\n').trim(); }
  function cleanNextAt(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '';
    return /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(s) ? s : null;
  }

  /**
   * 상태 기록 계획 — 입력 불변.
   * appt: 현재 예약 문서 · input {status, memo, nextAt} · ctx {now(ISO), email, name, logId?}
   * → {ok:true, patch:{callback, callbackLogs, updatedAt, updatedBy}, log} | {ok:false, code, message}
   */
  function planCallback(appt, input, ctx) {
    var a = appt || {};
    var inp = input || {};
    var c = ctx || {};
    var cur = (a.callback && typeof a.callback === 'object') ? a.callback : null;
    var from = cur && isStatus(cur.status) ? cur.status : '';
    var to = inp.status;
    if (!isStatus(to)) return { ok: false, code: 'BAD_STATUS', message: '콜백 상태를 고르세요.' };
    if (!canTransition(from, to)) {
      return { ok: false, code: 'BAD_TRANSITION', message: (from ? label(from) : '요청 전') + ' → ' + label(to) + ' 로는 바꿀 수 없습니다.' + (from === 'closed' ? ' 다시 요청대기로 올려 주세요.' : '') };
    }
    var memo = cleanMemo(inp.memo);
    if (memo.length > MEMO_MAX) return { ok: false, code: 'MEMO_TOO_LONG', message: '메모는 ' + MEMO_MAX + '자까지 적을 수 있어요.' };
    if (hasSensitive(memo)) return { ok: false, code: 'SENSITIVE', message: '주민등록번호처럼 보이는 숫자가 있어 저장하지 않았습니다. ' + SENSITIVE_NOTE };
    var nextAt = cleanNextAt(inp.nextAt);
    if (nextAt === null) return { ok: false, code: 'BAD_NEXT_AT', message: '다음 연락 일시 형식이 올바르지 않습니다.' };
    var now = c.now || new Date().toISOString();
    var email = String(c.email || '').toLowerCase();
    var name = String(c.name || '');
    var logs = Array.isArray(a.callbackLogs) ? a.callbackLogs.slice() : [];
    var log = {
      id: c.logId || ('cb_' + now.replace(/[^0-9]/g, '').slice(0, 17) + '_' + logs.length),
      at: now, by: email, byName: name, from: from, status: to, memo: memo, nextAt: nextAt
    };
    logs.push(log);
    if (logs.length > LOG_MAX) logs = logs.slice(logs.length - LOG_MAX);
    var fresh = !cur || from === 'closed' && to === 'pending';
    var cb = {
      status: to,
      requestedAt: fresh ? now : (cur.requestedAt || now),
      requestedBy: fresh ? email : (cur.requestedBy || email),
      requestedByName: fresh ? name : (cur.requestedByName || name),
      memo: memo || (fresh ? '' : (cur.memo || '')),
      nextAt: nextAt,
      updatedAt: now, updatedBy: email, updatedByName: name
    };
    return { ok: true, log: log, patch: { callback: cb, callbackLogs: logs, updatedAt: now, updatedBy: { name: name, email: email } } };
  }

  /** 화면용 — 최신순 복사본 */
  function logsNewestFirst(appt) {
    var logs = appt && Array.isArray(appt.callbackLogs) ? appt.callbackLogs.slice() : [];
    return logs.sort(function (x, y) { return String(y && y.at || '').localeCompare(String(x && x.at || '')); });
  }

  /** 열린 콜백(요청대기·부재중·보류·변경희망 — 취소완료 제외) 건수 */
  function openCount(appts) {
    return (appts || []).filter(function (a) { return a && a.callback && isStatus(a.callback.status) && a.callback.status !== 'closed'; }).length;
  }

  return {
    STATUSES: STATUSES, LABELS: LABELS, BADGE_SHORT: BADGE_SHORT, MEMO_MAX: MEMO_MAX, LOG_MAX: LOG_MAX,
    CALL_SCRIPT: CALL_SCRIPT, SCRIPT_BANNED: SCRIPT_BANNED, SENSITIVE_NOTE: SENSITIVE_NOTE,
    isStatus: isStatus, label: label, badgeText: badgeText, bannedWordsIn: bannedWordsIn, hasSensitive: hasSensitive,
    canTransition: canTransition, nextOptions: nextOptions, planCallback: planCallback,
    logsNewestFirst: logsNewestFirst, openCount: openCount
  };
});
