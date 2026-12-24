/**
 * 📧 네이버 예약 알림 메일 → 예약판(appointments) 순수 로직 (2026-12-24 · Phase 1 · docs/naver-mail-sync.md)
 *
 *   · parseNaverMail({subject, from, text, html, date, messageId, threadId}) → {ok, kind, events[], errors[], warnings[]}
 *       접수·확정·취소 = 이벤트 1개 / 변경 = 2개(예약취소내역 → cancelled · 신규예약내역 → received)
 *   · planAppointment(existing, event, opts) → 문서 하나에 무엇을 쓸지(create | update | skip) — DB 없음
 *   · resolveLocks(plan, locks) → slotLocks 생성·해제 결정(예약판 pickLock 과 같은 규칙)
 *   · simulate(events, existingById, opts) → 여러 이벤트를 eventAt 순으로 메모리에서 적용(dry-run 미리보기·테스트)
 *   · maskId / redactPlan — 콘솔에 실제 예약번호·이름을 남기지 않는다.
 *
 * ⚠️ 메일·DB·네트워크 없음. 화면에서 쓰지 않는다(워커 전용).
 * ⚠️ 이 메일에는 전화번호·이메일이 없다. 예약자명은 네이버가 이미 가린 값(홍*동)만 들어온다.
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const BookingLib = require('../../booking-lib.js');

export const SENDER = 'naverbooking_noreply@navercorp.com';
export const ALLOWED_MAILBOX = 'staff@lumiclinic.co.kr';
export const WORKER_NAME = '네이버 메일 연동';
export const WORKER_EMAIL = 'naver-mail-worker@mac-studio';
export const PARTNER_BIZ_ID = '597156';
export const DOC_PREFIX = 'naver_';

/** 제목 4종(정확히 이 문자열) → 메일 종류 */
export const SUBJECTS = Object.freeze({
  '[네이버 예약] 루미의원 새로운 예약이 접수 되었습니다.': 'received',
  '[네이버 예약] 루미의원 새로운 예약이 확정 되었습니다.': 'confirmed',
  '[네이버 예약] 루미의원 고객님이 예약을 변경 하셨습니다.': 'changed',
  '[네이버 예약] 루미의원 고객님이 예약을 취소하셨습니다.': 'cancelled'
});
export const KIND_LABELS = Object.freeze({ received: '접수', confirmed: '확정', changed: '변경', cancelled: '취소' });

/** 이벤트 → 예약판 상태. 확정이라도 트랙을 못 정하면 requested(예약대기)로 두고 데스크가 [예약 잡기]로 트랙을 고른다. */
export const EVENT_STATUS = Object.freeze({ received: 'requested', confirmed: 'confirmed', cancelled: 'cancelled' });
/** 이 상태일 때만 메일이 상태를 바꾼다(데스크가 내원·완료·노쇼로 넘긴 예약은 메일이 되돌리지 않는다) */
const NAVER_RANK = { requested: 1, deposit_waiting: 1, confirmed: 2, cancelled: 9 };
const OPEN_STATUSES = ['requested', 'deposit_waiting', 'confirmed'];

/** 예약상품 → 트랙. 피부관리·항노화주사는 같은 상품(7033917)이라 메일만으로 skin/iv 를 못 가른다 → '' + needsTrack */
export const ITEM_TRACKS = Object.freeze([
  { re: /유경훈/, track: 'yoo' },
  { re: /김민정/, track: 'kim' }
]);
const SHARED_ITEM_RE = /피부관리|항노화/;

const LABELS = [
  ['name', '예약자명'],
  ['requestedAt', '예약신청 일시'],
  ['changedAt', '예약변경 일시'],
  ['cancelledAt', '예약취소 일시'],
  ['reservationId', '예약번호'],
  ['itemName', '예약상품'],
  ['useAt', '이용일시'],
  ['paymentStatus', '결제상태'],
  ['paymentMethod', '결제수단'],
  ['option', '선택메뉴'],
  ['note', '요청사항'],
  ['refundAmount', '환불금액'],
  ['refundFee', '환불수수료'],
  ['cancelReason', '취소사유']
];
const LABEL_RES = LABELS.map(([key, label]) => ({
  key, label,
  re: new RegExp('^\\s*' + label.replace(/\s+/g, '').split('').join('\\s*') + '\\s*[:：]?\\s*(.*)$')
}));
const BLOCK_NEW_RE = /신규예약(내역|정보)|변경후예약/;
const BLOCK_OLD_RE = /예약취소(내역|정보)|취소예약(내역|정보)|변경전예약/;
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

// ── 텍스트 ──────────────────────────────────────────────────
function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/gi, '&');
}
/** HTML → 줄 텍스트(셀·줄바꿈 경계마다 줄을 나눈다) */
export function htmlToText(html) {
  return decodeEntities(String(html || '')
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|td|th|li|h[1-6]|table|dt|dd)>/gi, '\n')
    .replace(/<[^>]+>/g, ' '));
}
export function toLines(text) {
  return String(text || '').replace(/\r\n?/g, '\n').split('\n')
    .map(l => l.replace(/[\u00a0\u200b\t ]+/g, ' ').trim()).filter(Boolean);
}
function cleanValue(v) {
  v = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return v === '-' || v === '－' ? '' : v;
}
function labelOf(line) {
  for (const L of LABEL_RES) { const m = L.re.exec(line); if (m) return { key: L.key, rest: m[1] }; }
  return null;
}
/** 줄 목록 → {필드: 값}. '라벨 값' 한 줄 또는 '라벨' 다음 줄 '값' 둘 다 읽는다. 같은 라벨이 다시 나오면 앞의 값을 유지. */
export function parseFields(lines) {
  const out = {};
  for (let i = 0; i < lines.length; i++) {
    const hit = labelOf(lines[i]);
    if (!hit) continue;
    let v = hit.rest;
    if (!v && i + 1 < lines.length && !labelOf(lines[i + 1]) && !isBlockHeader(lines[i + 1])) { v = lines[i + 1]; i++; }
    if (!(hit.key in out)) out[hit.key] = cleanValue(v);
  }
  return out;
}
function isBlockHeader(line) { const s = line.replace(/\s/g, ''); return BLOCK_NEW_RE.test(s) || BLOCK_OLD_RE.test(s); }

// ── 날짜 ────────────────────────────────────────────────────
const pad2 = n => String(n).padStart(2, '0');
/** '2027.01.16.(토) 오전 10:00' → {date:'2027-01-16', start:'10:00', dow, dowOk} | null */
export function parseUseAt(s) {
  const m = /(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?\s*(?:\(\s*([일월화수목금토])\s*\))?\s*(오전|오후|AM|PM)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/i.exec(String(s || ''));
  if (!m) return null;
  let h = Number(m[6]); const min = Number(m[7]);
  const ap = (m[5] || '').toUpperCase();
  if (ap === '오전' || ap === 'AM') { if (h === 12) h = 0; } else if (ap === '오후' || ap === 'PM') { if (h < 12) h += 12; }
  if (h > 23 || min > 59) return null;
  const date = m[1] + '-' + pad2(m[2]) + '-' + pad2(m[3]);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
  const dow = WEEKDAYS[d.getDay()];
  return { date, start: pad2(h) + ':' + pad2(min), sec: m[8] ? pad2(m[8]) : '00', dow, dowOk: !m[4] || m[4] === dow };
}
/** '2026.12.24. 13:28:58' → '2026-12-24T13:28:58+09:00' (KST) | '' */
export function parseStamp(s) {
  const p = parseUseAt(s);
  return p ? p.date + 'T' + p.start + ':' + p.sec + '+09:00' : '';
}

// ── 파서 ────────────────────────────────────────────────────
export function subjectKind(subject) {
  const s = String(subject || '').replace(/\s+/g, ' ').trim();
  if (SUBJECTS[s]) return { kind: SUBJECTS[s], exact: true };
  if (!/^\[네이버 예약\]/.test(s)) return { kind: '', exact: false };
  const t = s.replace(/\s/g, '');
  if (/예약을?변경/.test(t)) return { kind: 'changed', exact: false };
  if (/예약을?취소/.test(t)) return { kind: 'cancelled', exact: false };
  if (/확정/.test(t)) return { kind: 'confirmed', exact: false };
  if (/접수/.test(t)) return { kind: 'received', exact: false };
  return { kind: '', exact: false };
}
export function trackForItem(itemName) {
  const t = String(itemName || '');
  for (const x of ITEM_TRACKS) if (x.re.test(t)) return { track: x.track, needsTrack: false, trackReason: '' };
  return { track: '', needsTrack: true, trackReason: SHARED_ITEM_RE.test(t) ? 'shared_item_7033917' : 'unknown_item' };
}
export function partnerUrl(id) {
  return id ? `https://partner.booking.naver.com/bizes/${PARTNER_BIZ_ID}/booking-list-view/bookings/${id}` : '';
}
function mailBody(m) {
  const t = String(m.text || '');
  const fromHtml = m.html ? htmlToText(m.html) : '';
  // 텍스트 파트에 예약번호가 없으면(요약만 있는 경우) HTML 을 쓴다
  return /예\s*약\s*번\s*호/.test(t) ? t : (fromHtml || t);
}

/** 블록 하나(필드) → 이벤트. 실패하면 {error} */
function buildEvent(kind, f, common, m, extra) {
  const g = Object.assign({}, common, f);
  const rid = String(g.reservationId || '').replace(/\D/g, '');
  if (!/^\d{6,12}$/.test(rid)) return { error: 'NO_RESERVATION_ID' };
  const use = parseUseAt(g.useAt);
  if (!use) return { error: 'BAD_USE_AT', reservationId: rid };
  const tr = trackForItem(g.itemName);
  const stamp = parseStamp(kind === 'cancelled' ? (g.cancelledAt || g.changedAt) : (g.changedAt || g.requestedAt));
  const ev = {
    key: rid + ':' + kind,
    kind,
    mailKind: extra.mailKind,
    changeRole: extra.changeRole || '',
    linkedReservationId: extra.linked || '',
    naverReservationId: rid,
    appointmentId: DOC_PREFIX + rid,
    itemName: g.itemName || '',
    option: g.option || '',
    track: tr.track, needsTrack: tr.needsTrack, trackReason: tr.trackReason,
    date: use.date, start: use.start, end: BookingLib.timeRangeOf(use.start, 30),
    eventAt: stamp || (m.date ? new Date(m.date).toISOString() : ''),
    requestedAt: parseStamp(g.requestedAt), changedAt: parseStamp(g.changedAt), cancelledAt: parseStamp(g.cancelledAt),
    customerNameMasked: String(g.name || '').replace(/\s*님$/, ''),
    note: g.note || '',
    paymentStatus: g.paymentStatus || '', paymentMethod: g.paymentMethod || '',
    cancelReason: g.cancelReason || extra.cancelReason || '',
    refund: (g.refundAmount || g.refundFee) ? { amount: g.refundAmount || '', fee: g.refundFee || '' } : null,
    partnerUrl: partnerUrl(rid),
    messageId: m.messageId || '', threadId: m.threadId || '', mailDate: m.date || ''
  };
  const warnings = [];
  if (!use.dowOk) warnings.push('DOW_MISMATCH:' + rid.slice(-4));
  if (!stamp) warnings.push('NO_EVENT_STAMP:' + rid.slice(-4));
  return { ev, warnings };
}

export function parseNaverMail(m) {
  m = m || {};
  const res = { ok: false, kind: '', events: [], errors: [], warnings: [], messageId: m.messageId || '', threadId: m.threadId || '' };
  if (m.from != null && String(m.from).toLowerCase().indexOf(SENDER) < 0) { res.errors.push('NOT_NAVER_SENDER'); return res; }
  const sk = subjectKind(m.subject);
  if (!sk.kind) { res.errors.push('UNKNOWN_SUBJECT'); return res; }
  if (!sk.exact) res.warnings.push('SUBJECT_FALLBACK');
  res.kind = sk.kind;
  const lines = toLines(mailBody(m));
  const push = (r) => {
    if (r.error) res.errors.push(r.error + (r.reservationId ? ':' + r.reservationId.slice(-4) : ''));
    else { res.events.push(r.ev); res.warnings.push(...r.warnings); }
  };
  if (sk.kind !== 'changed') {
    push(buildEvent(sk.kind, parseFields(lines), {}, m, { mailKind: sk.kind }));
  } else {
    let iNew = -1, iOld = -1;
    lines.forEach((l, i) => {
      const s = l.replace(/\s/g, '');
      if (iNew < 0 && BLOCK_NEW_RE.test(s)) iNew = i;
      else if (iOld < 0 && BLOCK_OLD_RE.test(s)) iOld = i;
    });
    if (iNew < 0 || iOld < 0) { res.errors.push('CHANGE_BLOCKS_NOT_FOUND'); return res; }
    const first = Math.min(iNew, iOld);
    const common = parseFields(lines.slice(0, first));
    delete common.reservationId; delete common.useAt;   // 블록 밖 번호·일시는 어느 쪽인지 모르므로 쓰지 않는다
    const newF = parseFields(lines.slice(iNew + 1, iNew < iOld ? iOld : lines.length));
    const oldF = parseFields(lines.slice(iOld + 1, iOld < iNew ? iNew : lines.length));
    const newId = String(newF.reservationId || '').replace(/\D/g, '');
    const oldId = String(oldF.reservationId || '').replace(/\D/g, '');
    // 순서: 기존 취소 → 신규 접수 (같은 시각 슬롯으로 옮기는 변경도 잠금이 먼저 풀린다)
    push(buildEvent('cancelled', oldF, common, m, { mailKind: 'changed', changeRole: 'old', linked: newId, cancelReason: '고객 예약 변경' }));
    push(buildEvent('received', newF, common, m, { mailKind: 'changed', changeRole: 'new', linked: oldId }));
    if (newId && newId === oldId) res.warnings.push('CHANGE_SAME_ID');
  }
  res.ok = res.errors.length === 0 && res.events.length > 0;
  return res;
}

// ── 문서 계획 ────────────────────────────────────────────────
function ctxOf(opts) { return { now: (opts && opts.now) || new Date().toISOString(), name: WORKER_NAME, email: WORKER_EMAIL }; }
/** 이 이벤트가 만들 목표 상태 */
export function targetStatus(ev) {
  if (ev.kind === 'confirmed' && !ev.track) return 'requested';   // 트랙 미정 확정 → 예약대기에 두고 데스크가 트랙 지정
  return EVENT_STATUS[ev.kind] || '';
}
function eventRecord(ev) {
  return { at: ev.eventAt || '', messageId: ev.messageId || '', mailKind: ev.mailKind || ev.kind };
}
function naverMeta(prev, ev, extra) {
  const p = prev && typeof prev === 'object' ? prev : {};
  const events = Object.assign({}, p.events || {});
  events[ev.kind] = eventRecord(ev);
  const out = {
    reservationId: ev.naverReservationId,
    itemName: ev.itemName || p.itemName || '',
    option: ev.option || p.option || '',
    statusRaw: KIND_LABELS[ev.mailKind] || p.statusRaw || '',
    paymentStatus: ev.paymentStatus || p.paymentStatus || '',
    paymentMethod: ev.paymentMethod || p.paymentMethod || '',
    customerNameMasked: ev.customerNameMasked || p.customerNameMasked || '',
    partnerUrl: ev.partnerUrl || p.partnerUrl || '',
    needsTrack: extra.needsTrack,
    trackReason: extra.needsTrack ? (ev.trackReason || p.trackReason || '') : '',
    needsReview: !!(extra.review || p.needsReview),
    reviewReasons: Array.from(new Set([].concat(p.reviewReasons || [], extra.review ? [extra.review] : []))),
    linkedReservationId: ev.linkedReservationId || p.linkedReservationId || '',
    events,
    lastMessageId: ev.messageId || p.lastMessageId || '',
    lastEventAt: ev.eventAt || p.lastEventAt || ''
  };
  if (ev.cancelReason) out.cancelReason = ev.cancelReason;
  else if (p.cancelReason) out.cancelReason = p.cancelReason;
  if (ev.refund) out.refund = ev.refund;
  else if (p.refund) out.refund = p.refund;
  return out;
}
function historyNote(ev) {
  const base = '네이버 메일: ' + (KIND_LABELS[ev.kind] || ev.kind);
  if (ev.changeRole === 'old') return base + '(예약 변경 · 새 예약 ' + maskId(ev.linkedReservationId) + ')';
  if (ev.changeRole === 'new') return base + '(예약 변경 · 이전 예약 ' + maskId(ev.linkedReservationId) + ')';
  if (ev.kind === 'confirmed' && !ev.track) return base + ' — 트랙 미정이라 예약대기로 둠';
  return base;
}

/**
 * 문서 하나에 대한 계획.
 *  → { op:'create'|'update'|'skip', id, reason, doc?(create), patch?(update), from, to, statusChanged,
 *      lock: {need:{track,date,start}|null, release: bool} }
 *  · 멱등: existing.naver.events[kind] 가 있으면 skip(같은 메일 재처리·중복 알림).
 *  · 역순: 취소된 예약에 늦게 온 접수/확정 → 상태 그대로(이벤트만 기록). 확정 뒤 접수 → 상태 그대로.
 *  · 데스크가 내원·완료·노쇼로 넘긴 예약은 메일이 상태를 바꾸지 않는다(취소면 검토 표시).
 */
export function planAppointment(existing, ev, opts) {
  const ctx = ctxOf(opts);
  const id = ev.appointmentId || DOC_PREFIX + ev.naverReservationId;
  const want = targetStatus(ev);
  if (!existing) {
    const a = BookingLib.newAppointment({
      date: ev.date, start: ev.start, end: ev.end, track: ev.track, status: want,
      name: ev.customerNameMasked, treatment: ev.option, note: ev.note, channel: 'naver',
      sourceRef: { naverReservationId: ev.naverReservationId }
    }, ctx);
    a.history[0].note = historyNote(ev);
    if (want === 'cancelled' && ev.cancelReason) a.cancelReason = ev.cancelReason;
    a.naver = naverMeta(null, ev, { needsTrack: !ev.track });
    const blocking = BookingLib.isBlockingAppt(a);   // 확정 + 네이버 접수(requested·트랙 있음) 점유
    return {
      op: 'create', id, reason: 'new', doc: a, from: '', to: want, statusChanged: true,
      lock: { need: blocking && ev.track ? { track: ev.track, date: ev.date, start: ev.start } : null, release: false }
    };
  }
  const prevNaver = existing.naver || {};
  if (prevNaver.events && prevNaver.events[ev.kind]) {
    return { op: 'skip', id, reason: 'duplicate', from: existing.status, to: existing.status, statusChanged: false, lock: { need: null, release: false } };
  }
  const cur = existing.status || '';
  const wantU = ev.kind === 'confirmed' && !(existing.track || ev.track) ? 'requested' : (EVENT_STATUS[ev.kind] || '');
  let to = cur, review = '', reason = 'record_only';
  if (ev.kind === 'cancelled') {
    if (OPEN_STATUSES.indexOf(cur) >= 0) { to = 'cancelled'; reason = 'cancel'; }
    else if (cur === 'cancelled') reason = 'already_cancelled';
    else { review = 'naver_cancel_after_' + cur; reason = 'cancel_after_visit'; }
  } else if (cur === 'cancelled') {
    reason = 'late_after_cancel';
  } else if (cur === 'requested' && NAVER_RANK[wantU] > NAVER_RANK[cur]) {
    to = wantU; reason = 'upgrade';
  } else {
    reason = NAVER_RANK[wantU] != null && NAVER_RANK[cur] != null && NAVER_RANK[wantU] < NAVER_RANK[cur] ? 'late_lower' : 'record_only';
  }
  // 비어 있는 칸만 채운다(데스크가 고른 트랙·시간은 덮지 않는다)
  const fill = {};
  if (!existing.track && ev.track) fill.track = ev.track;
  if (!existing.date && ev.date) fill.date = ev.date;
  if (!existing.start && ev.start) { fill.start = ev.start; fill.end = ev.end; }
  if (!existing.treatment && ev.option) fill.treatment = ev.option;
  if (!existing.note && ev.note) fill.note = ev.note;
  if (!existing.name && ev.customerNameMasked) fill.name = ev.customerNameMasked;
  const track = fill.track || existing.track || '';
  const patch = Object.assign(fill, {
    naver: naverMeta(prevNaver, ev, { needsTrack: !track, review }),
    updatedAt: ctx.now, updatedBy: { name: ctx.name, email: ctx.email }
  });
  const statusChanged = to !== cur;
  if (statusChanged) {
    patch.status = to;
    patch.history = (existing.history || []).concat([BookingLib.historyEntry({ from: cur, to, note: historyNote(ev) }, ctx)]);
    if (to === 'cancelled' && ev.cancelReason) patch.cancelReason = ev.cancelReason;
  }
  const date = fill.date || existing.date, start = fill.start || existing.start;
  // 점유 = 확정 계열 ∪ 네이버 접수(requested·트랙 있음). 트랙 미정(7033917)은 점유 아님 → 데스크가 트랙을 정할 때 잠금
  const wasB = BookingLib.isBlockingAppt(existing), isB = BookingLib.isBlockingAppt(Object.assign({}, existing, { status: to, track, date, start }));
  return {
    op: 'update', id, reason, patch, from: cur, to, statusChanged,
    lock: {
      // 점유로 바뀌거나, 점유인데 잠금이 없으면(예전 conflict) 다시 잡아 본다. resolveLocks 가 내 잠금이면 그대로 둔다
      need: isB && (!wasB || !existing.lockId) && track && date && start ? { track, date, start } : null,
      release: wasB && !isB
    }
  };
}

/**
 * 잠금 결정 — locks = 트랜잭션에서 읽은 [{id, exists, data}] (slotLockIds 순서 + 저장된 lockId).
 *  need 가 있으면 이미 내 잠금 → 그대로, 빈 칸 → 생성, 꽉 찼으면 conflict(네이버는 이미 받은 예약이라 거절하지 않고 ⚠ 표시).
 *  release 면 appointmentId 가 나인 잠금만 지운다.
 */
export function resolveLocks(plan, locks, opts) {
  const out = { create: null, delete: [], lockId: null, conflict: false };
  const apptId = plan.id;
  locks = locks || [];
  if (plan.lock && plan.lock.need) {
    const n = plan.lock.need;
    const mine = locks.find(l => l.exists && l.data && l.data.appointmentId === apptId);
    const free = locks.find(l => !l.exists);
    if (mine) out.lockId = mine.id;
    else if (free) {
      out.lockId = free.id;
      out.create = { id: free.id, data: { appointmentId: apptId, date: n.date, track: n.track, start: n.start, dateKey: n.date, createdAt: (opts && opts.now) || new Date().toISOString() } };
    } else { out.conflict = true; out.lockId = ''; }
  }
  if (plan.lock && plan.lock.release) {
    locks.forEach(l => { if (l.exists && l.data && l.data.appointmentId === apptId) out.delete.push(l.id); });
    out.lockId = '';
  }
  return out;
}
/** 이 계획이 트랜잭션에서 읽어야 할 slotLocks id — 필요 슬롯(정원만큼) 또는 현재 슬롯 + 저장된 lockId */
export function lockIdsFor(plan, cur, opts) {
  cur = cur || {};
  const capOf = (t) => { const c = opts && opts.capacity && opts.capacity[t]; return Number(c) > 0 ? Number(c) : 1; };
  const need = plan.lock && plan.lock.need;
  let ids = [];
  if (need) ids = BookingLib.slotLockIds(need.track, need.date, need.start, capOf(need.track));
  else if (plan.lock && plan.lock.release && cur.track && cur.date && cur.start) ids = BookingLib.slotLockIds(cur.track, cur.date, cur.start, capOf(cur.track));
  if (plan.lock && plan.lock.release && cur.lockId && ids.indexOf(cur.lockId) < 0) ids.push(cur.lockId);
  return ids;
}
/** 계획 + 잠금 결정 → 최종 문서(create) 또는 patch(update)에 lockId·conflict 반영 */
export function applyLockDecision(plan, dec) {
  const body = plan.op === 'create' ? plan.doc : plan.patch;
  if (!body || dec.lockId == null) return plan;
  body.lockId = dec.lockId;
  if (dec.conflict) {
    body.conflict = true;
    body.naver = Object.assign({}, body.naver, {
      needsReview: true,
      reviewReasons: Array.from(new Set([].concat((body.naver && body.naver.reviewReasons) || [], ['slot_full'])))
    });
  }
  return plan;
}

/** 이벤트 정렬: eventAt → (같은 메일이면 원래 순서) */
export function sortEvents(events) {
  return events.map((e, i) => ({ e, i })).sort((a, b) =>
    String(a.e.eventAt || '').localeCompare(String(b.e.eventAt || '')) || a.i - b.i).map(x => x.e);
}

/**
 * 메모리 시뮬레이션(dry-run 미리보기·테스트). existingById = {apptId: doc}, locksById = {lockId: data}.
 *  → { plans:[{plan, locks}], docs, locks }  — 입력은 바꾸지 않는다.
 */
export function simulate(events, existingById, opts) {
  opts = opts || {};
  const docs = JSON.parse(JSON.stringify(existingById || {}));
  const locks = JSON.parse(JSON.stringify(opts.locks || {}));
  const plans = [];
  for (const ev of sortEvents(events || [])) {
    const plan = planAppointment(docs[ev.appointmentId] || null, ev, opts);
    let dec = { create: null, delete: [], lockId: null, conflict: false };
    if (plan.op !== 'skip') {
      const cur = docs[plan.id] || {};
      const need = plan.lock.need;
      const ids = lockIdsFor(plan, cur, opts);
      dec = resolveLocks(plan, ids.map(id => ({ id, exists: !!locks[id], data: locks[id] || null })), opts);
      applyLockDecision(plan, dec);
      if (dec.create) locks[dec.create.id] = dec.create.data;
      dec.delete.forEach(id => { delete locks[id]; });
      docs[plan.id] = plan.op === 'create' ? plan.doc : Object.assign({}, cur, plan.patch);
      plan.after = docs[plan.id];
    }
    plans.push({ plan, locks: dec, eventKey: ev.key, messageId: ev.messageId });
  }
  return { plans, docs, locks };
}

// ── 가리기 ──────────────────────────────────────────────────
export function maskId(id) {
  const s = String(id || '');
  if (!s) return '';
  return s.length <= 4 ? '****' : '*'.repeat(Math.max(1, s.length - 4)) + s.slice(-4);
}
function maskDocId(id) { return String(id || '').startsWith(DOC_PREFIX) ? DOC_PREFIX + maskId(String(id).slice(DOC_PREFIX.length)) : maskId(id); }
/** 콘솔 출력용 한 줄 요약(이름·메모·예약번호 원문 없음) */
export function redactPlan(p) {
  const plan = p.plan || p;
  const body = plan.op === 'create' ? plan.doc : (plan.patch || {});
  const src = plan.after || (plan.op === 'create' ? plan.doc : body);
  return {
    doc: 'appointments/' + maskDocId(plan.id),
    op: plan.op, reason: plan.reason, from: plan.from, to: plan.to,
    date: src.date || '', start: src.start || '', track: src.track || '',
    needsTrack: !!(body.naver && body.naver.needsTrack),
    needsReview: !!(body.naver && body.naver.needsReview),
    conflict: !!body.conflict,
    lockCreate: p.locks && p.locks.create ? p.locks.create.id : '',
    lockDelete: p.locks && p.locks.delete ? p.locks.delete : [],
    fields: plan.op === 'skip' ? [] : Object.keys(body).sort()
  };
}
/** 파싱 결과 확인용(실제 메일 점검) — 이름·요청사항·예약번호를 가린다 */
export function redactEvent(ev) {
  return {
    kind: ev.kind, mailKind: ev.mailKind, changeRole: ev.changeRole,
    reservationId: maskId(ev.naverReservationId), linked: maskId(ev.linkedReservationId),
    itemName: ev.itemName, track: ev.track || '(미정)', trackReason: ev.trackReason,
    date: ev.date, start: ev.start, end: ev.end, eventAt: ev.eventAt,
    name: ev.customerNameMasked ? ev.customerNameMasked.slice(0, 1) + '**' : '',
    option: ev.option ? '(있음)' : '', note: ev.note ? '(있음 ' + ev.note.length + '자)' : '',
    paymentStatus: ev.paymentStatus, cancelReason: ev.cancelReason ? '(있음)' : '', refund: ev.refund ? '(있음)' : ''
  };
}
