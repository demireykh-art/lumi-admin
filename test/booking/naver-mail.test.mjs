/**
 * 📧 네이버 예약 메일 → appointments (2026-12-24 · Phase 1). 합성 픽스처만 — 가짜 이름·예약번호·2099년.
 * 메일·Firestore·네트워크 접속 없음(가짜 DB·가짜 fetch).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = path.join(ROOT, 'scripts/naver-mail-worker');
const L = await import(path.join(DIR, 'naver-mail-lib.mjs'));
const W = await import(path.join(DIR, 'worker.mjs'));
const G = await import(path.join(DIR, 'gmail.mjs'));
const FX = JSON.parse(fs.readFileSync(path.join(DIR, 'fixtures/sample-mails.json'), 'utf8')).messages;
const NOW = '2026-12-24T08:00:00.000Z';
const SUBJ = Object.keys(L.SUBJECTS);
const FROM = '"네이버 예약" <naverbooking_noreply@navercorp.com>';

function mail(subject, lines, extra = {}) {
  return Object.assign({ messageId: 'm-' + Math.random().toString(36).slice(2), threadId: 't1', from: FROM, subject, text: lines.join('\n'), date: '2026-12-24T04:00:00Z' }, extra);
}
const base = (rid, item, use, stampLabel = '예약신청 일시', stamp = '2026.12.24. 13:28:58') =>
  ['예약자명 홍*동님', stampLabel + ' ' + stamp, '예약번호 ' + rid, '예약상품 ' + item, '이용일시 ' + use, '결제상태 -', '선택메뉴 -', '요청사항 -'];
const ev1 = (m) => { const r = L.parseNaverMail(m); assert.ok(r.ok, JSON.stringify(r.errors)); return r.events; };

// ── 파서 ────────────────────────────────────────────────────
test('제목 4종 정확 매칭 · 다른 제목 · 다른 발신자', () => {
  assert.deepEqual(SUBJ.map(s => L.subjectKind(s).kind), ['received', 'confirmed', 'changed', 'cancelled']);
  assert.ok(SUBJ.every(s => L.subjectKind(s).exact));
  assert.equal(L.subjectKind('[네이버 예약] 정산 안내').kind, '');
  assert.deepEqual(L.parseNaverMail(mail(SUBJ[0], base('123456789', '유경훈 원장님', '2099.01.16.(금) 오전 10:00'), { from: 'x@evil.example' })).errors, ['NOT_NAVER_SENDER']);
});

test('이용일시: 오전/오후 12시간제 · 오전 12시 · 오후 12시 · 요일 불일치 경고', () => {
  assert.deepEqual(L.parseUseAt('2027.01.16.(토) 오전 10:00'), { date: '2027-01-16', start: '10:00', sec: '00', dow: '토', dowOk: true });
  assert.equal(L.parseUseAt('2027.01.16.(토) 오후 3:30').start, '15:30');
  assert.equal(L.parseUseAt('2027.01.16.(토) 오후 12:30').start, '12:30');
  assert.equal(L.parseUseAt('2027.01.16.(토) 오전 12:00').start, '00:00');
  assert.equal(L.parseUseAt('2027.01.16.(월) 오전 10:00').dowOk, false);
  assert.equal(L.parseUseAt('2027.02.30.(월) 오전 10:00'), null);
  assert.equal(L.parseStamp('2026.12.24. 13:28:58'), '2026-12-24T13:28:58+09:00');
  const r = L.parseNaverMail(mail(SUBJ[0], base('123456789', '유경훈 원장님', '2099.01.16.(월) 오전 10:00')));
  assert.ok(r.warnings.some(w => /^DOW_MISMATCH/.test(w)));
});

test('접수: 필드 추출 · 예약자명 님 제거 · - 는 빈 값 · 30분 end · 문서 id naver_{번호}', () => {
  const [e] = ev1(mail(SUBJ[0], base('123456789', '유경훈 원장님', '2099.01.16.(금) 오전 10:00').concat(['요청사항 주차 문의'])));
  assert.equal(e.kind, 'received'); assert.equal(e.key, '123456789:received');
  assert.equal(e.appointmentId, 'naver_123456789');
  assert.equal(e.customerNameMasked, '홍*동');
  assert.equal(e.track, 'yoo'); assert.equal(e.needsTrack, false);
  assert.deepEqual([e.date, e.start, e.end], ['2099-01-16', '10:00', '10:30']);
  assert.equal(e.option, ''); assert.equal(e.paymentStatus, '');
  assert.equal(e.note, '', '첫 요청사항(-)을 유지');
  assert.equal(e.eventAt, '2026-12-24T13:28:58+09:00');
  assert.match(e.partnerUrl, /bizes\/597156\/booking-list-view\/bookings\/123456789$/);
});

test('라벨 다음 줄 값 · HTML 전용 표 메일', () => {
  const [a] = ev1(mail(SUBJ[1], ['예약자명', '홍*동님', '예약번호', '123456789', '예약상품', '김민정 원장님', '이용일시', '2099.01.17.(토) 오후 12:30']));
  assert.deepEqual([a.naverReservationId, a.track, a.start], ['123456789', 'kim', '12:30']);
  const [b] = ev1(FX.find(m => m.messageId === 'fx-m03'));
  assert.deepEqual([b.naverReservationId, b.track, b.date, b.start, b.customerNameMasked], ['123456780', 'kim', '2099-01-17', '12:30', '김*수']);
});

test('피부관리·항노화주사(7033917 공용) → 트랙 미정 · 모르는 상품도 미정', () => {
  const [s] = ev1(mail(SUBJ[1], base('123456781', '피부관리', '2099.01.18.(일) 오후 3:00')));
  const [i] = ev1(mail(SUBJ[1], base('123456783', '항노화주사', '2099.01.18.(일) 오후 3:00')));
  const [u] = ev1(mail(SUBJ[1], base('123456784', '새 상품', '2099.01.18.(일) 오후 3:00')));
  assert.deepEqual([s.track, s.needsTrack, s.trackReason], ['', true, 'shared_item_7033917']);
  assert.equal(i.trackReason, 'shared_item_7033917');
  assert.equal(u.trackReason, 'unknown_item');
});

test('변경: 2블록 → 기존 취소 + 신규 접수(서로 연결) · 블록 없으면 오류', () => {
  const r = L.parseNaverMail(FX.find(m => m.messageId === 'fx-m05'));
  assert.ok(r.ok);
  assert.deepEqual(r.events.map(e => [e.kind, e.naverReservationId, e.changeRole, e.linkedReservationId]),
    [['cancelled', '123456780', 'old', '123456782'], ['received', '123456782', 'new', '123456780']]);
  assert.deepEqual([r.events[1].date, r.events[1].start], ['2099-01-19', '14:00']);
  assert.equal(r.events[0].eventAt, '2026-12-24T15:00:00+09:00');
  const bad = L.parseNaverMail(mail(SUBJ[2], base('123456789', '유경훈 원장님', '2099.01.16.(금) 오전 10:00', '예약변경 일시')));
  assert.deepEqual(bad.errors, ['CHANGE_BLOCKS_NOT_FOUND']); assert.equal(bad.events.length, 0);
});

test('취소: 환불·취소사유 · 예약취소 일시가 eventAt', () => {
  const [e] = ev1(FX.find(m => m.messageId === 'fx-m06'));
  assert.equal(e.kind, 'cancelled'); assert.equal(e.cancelReason, '개인 일정');
  assert.deepEqual(e.refund, { amount: '0원', fee: '0원' });
  assert.equal(e.eventAt, '2026-12-24T16:00:00+09:00');
});

test('번호·일시 없는 메일은 오류(이벤트 없음)', () => {
  assert.deepEqual(L.parseNaverMail(mail(SUBJ[0], ['예약자명 홍*동님'])).errors, ['NO_RESERVATION_ID']);
  assert.match(L.parseNaverMail(mail(SUBJ[0], ['예약번호 123456789', '이용일시 미정'])).errors[0], /^BAD_USE_AT/);
});

// ── 계획 · 멱등 · 역순 ─────────────────────────────────────
const E = (kind, rid = '123456789', o = {}) => Object.assign({
  key: rid + ':' + kind, kind, mailKind: kind, naverReservationId: rid, appointmentId: 'naver_' + rid,
  itemName: '유경훈 원장님', option: '', track: 'yoo', needsTrack: false, date: '2099-01-16', start: '10:00', end: '10:30',
  eventAt: '2026-12-24T13:00:00+09:00', customerNameMasked: '홍*동', note: '', messageId: 'm-' + kind
}, o);

test('신규 생성 문서: newAppointment 스키마 + channel naver + sourceRef + naver 메타 · history 1건', () => {
  const p = L.planAppointment(null, E('received'), { now: NOW });
  assert.equal(p.op, 'create'); assert.equal(p.doc.status, 'requested');
  assert.equal(p.doc.channel, 'naver'); assert.equal(p.doc.sourceRef.naverReservationId, '123456789');
  assert.equal(p.doc.phone, ''); assert.equal(p.doc.name, '홍*동');
  assert.equal(p.doc.createdBy.name, L.WORKER_NAME);
  assert.equal(p.doc.history.length, 1); assert.match(p.doc.history[0].note, /네이버 메일: 접수/);
  assert.ok(p.doc.naver.events.received);
  assert.deepEqual(p.lock.need, { track: 'yoo', date: '2099-01-16', start: '10:00' }, '네이버 접수(requested)도 점유 (12/24 16:10)');
  const c = L.planAppointment(null, E('confirmed'), { now: NOW });
  assert.equal(c.doc.status, 'confirmed'); assert.deepEqual(c.lock.need, { track: 'yoo', date: '2099-01-16', start: '10:00' });
});

test('확정인데 트랙 미정 → requested + needsTrack(잠금 없음) · 데스크가 트랙을 정한 뒤 확정 메일은 기록만', () => {
  const p = L.planAppointment(null, E('confirmed', '123456781', { track: '', needsTrack: true, trackReason: 'shared_item_7033917' }), { now: NOW });
  assert.equal(p.doc.status, 'requested'); assert.equal(p.doc.naver.needsTrack, true); assert.equal(p.lock.need, null);
  const desk = Object.assign({}, p.doc, { track: 'skin', status: 'confirmed', lockId: 'skin_20990116_1000_1', naver: Object.assign({}, p.doc.naver, { events: {} }) });
  const q = L.planAppointment(desk, E('confirmed', '123456781', { track: '', messageId: 'm-dup' }), { now: NOW });
  assert.equal(q.statusChanged, false); assert.equal(q.patch.naver.needsTrack, false);
  assert.equal(q.patch.track, undefined, '데스크가 고른 트랙을 덮지 않음');
});

test('멱등: 같은 메일 두 번 · 다른 messageId 의 중복 알림 → skip', () => {
  const sim = L.simulate([E('received'), E('received'), E('received', '123456789', { messageId: 'other' })], {}, { now: NOW });
  assert.deepEqual(sim.plans.map(x => x.plan.op), ['create', 'skip', 'skip']);
});

test('역순 도착: 확정 → (늦은) 접수 = confirmed 유지 · 취소 → (늦은) 확정 = cancelled 유지 · 잠금 1개', () => {
  const s1 = L.simulate([E('confirmed', '123456789', { eventAt: '2026-12-24T13:40:00+09:00' }), E('received', '123456789', { eventAt: '2026-12-24T13:50:00+09:00' })], {}, { now: NOW });
  assert.equal(s1.docs.naver_123456789.status, 'confirmed');
  assert.equal(s1.docs.naver_123456789.history.length, 1);
  assert.deepEqual(Object.keys(s1.locks), ['yoo_20990116_1000_1']);
  assert.ok(s1.docs.naver_123456789.naver.events.received, '늦은 접수도 기록은 남김');
  const s2 = L.simulate([E('cancelled', '123456789', { eventAt: 'b' }), E('confirmed', '123456789', { eventAt: 'c' })], {}, { now: NOW });
  assert.equal(s2.docs.naver_123456789.status, 'cancelled');
  assert.equal(s2.plans[1].plan.reason, 'late_after_cancel');
  assert.deepEqual(s2.locks, {});
});

test('정렬: eventAt 순(입력 순서 무관) · 접수→확정→취소 = 잠금 생성 후 해제', () => {
  const evs = [E('cancelled', '123456789', { eventAt: '3' }), E('received', '123456789', { eventAt: '1' }), E('confirmed', '123456789', { eventAt: '2' })];
  const s = L.simulate(evs, {}, { now: NOW });
  assert.deepEqual(s.plans.map(x => x.plan.to), ['requested', 'confirmed', 'cancelled']);
  assert.equal(s.docs.naver_123456789.lockId, '');
  assert.deepEqual(s.locks, {});
  assert.deepEqual(s.docs.naver_123456789.history.map(h => h.to), ['requested', 'confirmed', 'cancelled']);
});

test('변경 메일 시뮬레이션: 기존 확정 취소(잠금 해제) + 새 예약 접수 · 기존 문서가 없으면 취소 상태로 생성', () => {
  const chg = L.parseNaverMail(FX.find(m => m.messageId === 'fx-m05')).events;
  const conf = ev1(FX.find(m => m.messageId === 'fx-m03'));
  const s = L.simulate(conf.concat(chg), {}, { now: NOW });
  assert.equal(s.docs.naver_123456780.status, 'cancelled');
  assert.equal(s.docs.naver_123456782.status, 'requested');
  assert.deepEqual(Object.keys(s.locks), ['kim_20990119_1400_1'], '옛 예약 잠금은 해제 · 새 접수는 점유');
  assert.equal(s.locks.kim_20990119_1400_1.appointmentId, 'naver_123456782');
  const only = L.simulate(chg, {}, { now: NOW });
  assert.equal(only.plans[0].plan.op, 'create'); assert.equal(only.docs.naver_123456780.status, 'cancelled');
});

test('데스크가 내원·완료로 넘긴 예약 + 네이버 취소 → 상태 그대로 · 검토 표시', () => {
  const arrived = { status: 'arrived', track: 'yoo', date: '2099-01-16', start: '10:00', history: [], naver: { events: { confirmed: {} } } };
  const p = L.planAppointment(arrived, E('cancelled'), { now: NOW });
  assert.equal(p.statusChanged, false); assert.equal(p.patch.naver.needsReview, true);
  assert.deepEqual(p.patch.naver.reviewReasons, ['naver_cancel_after_arrived']);
});

test('슬롯이 이미 다른 예약으로 찼으면 거절 대신 conflict + 검토(잠금 없음)', () => {
  const s = L.simulate([E('confirmed')], {}, { now: NOW, locks: { yoo_20990116_1000_1: { appointmentId: 'desk1' } } });
  const d = s.docs.naver_123456789;
  assert.equal(d.status, 'confirmed'); assert.equal(d.conflict, true); assert.equal(d.lockId, '');
  assert.ok(d.naver.reviewReasons.includes('slot_full'));
  assert.equal(s.locks.yoo_20990116_1000_1.appointmentId, 'desk1', '남의 잠금은 그대로');
});

test('가리기: 콘솔 요약에 예약번호·이름 원문 없음', () => {
  const s = L.simulate([E('received')], {}, { now: NOW });
  const txt = JSON.stringify(s.plans.map(L.redactPlan)) + JSON.stringify(L.redactEvent(E('received', '123456789', { note: '비밀 메모' })));
  assert.doesNotMatch(txt, /123456789|홍\*동|비밀 메모/);
  assert.match(txt, /naver_\*+6789/);
});

// ── 워커(가짜 Firestore) ───────────────────────────────────
function fakeDb(seed = {}) {
  const data = JSON.parse(JSON.stringify(seed)); let writes = 0;
  const key = (c, d) => c + '/' + d;
  const ref = (c, d) => ({
    path: key(c, d),
    async get() { const v = data[key(c, d)]; return { exists: v !== undefined, data: () => JSON.parse(JSON.stringify(v)) }; },
    async set(v, o) { writes++; data[key(c, d)] = o && o.merge ? Object.assign({}, data[key(c, d)] || {}, v) : v; }
  });
  const db = {
    collection: (c) => ({ doc: (d) => ref(c, d) }),
    async runTransaction(fn) {
      const ops = [];
      const tx = {
        get: (r) => r.get(),
        create: (r, v) => { if (data[r.path] !== undefined) throw new Error('ALREADY_EXISTS ' + r.path); ops.push(() => { data[r.path] = v; }); },
        update: (r, v) => { if (data[r.path] === undefined) throw new Error('NOT_FOUND'); ops.push(() => { data[r.path] = Object.assign({}, data[r.path], v); }); },
        delete: (r) => ops.push(() => { delete data[r.path]; })
      };
      const out = await fn(tx); ops.forEach(f => { writes++; f(); }); return out;
    },
    get writes() { return writes; }, data
  };
  return db;
}
const quiet = { log: () => {}, now: NOW };

test('워커 dry-run(픽스처, DB 없음): 쓰기 0 · 계획 7건 · 예약 메일 아님 1', async () => {
  const r = await W.run(W.parseArgs(['--fixture=' + path.join(DIR, 'fixtures/sample-mails.json')]), quiet);
  assert.equal(r.report.mode, 'dry_run'); assert.equal(r.report.writes, 0); assert.equal(r.report.firestore, 'none');
  assert.equal(r.report.plans.length, 7); assert.equal(r.report.ignored, 1); assert.equal(r.report.parseErrors.length, 0);
  assert.deepEqual(r.report.summary.byTo, { requested: 3, confirmed: 2, cancelled: 2 });
  assert.equal(r.report.summary.needsTrack, 1);
});

test('워커 dry-run(가짜 Firestore 읽기): 쓰기 0건 · --apply 여도 allowApply 꺼짐이면 dry-run', async () => {
  const db = fakeDb();
  const r = await W.run(W.parseArgs([]), { ...quiet, db, mails: FX });
  assert.equal(r.report.writes, 0); assert.equal(db.writes, 0); assert.equal(r.report.firestore, 'read');
  const r2 = await W.run(W.parseArgs(['--apply']), { ...quiet, db, mails: FX });
  assert.equal(r2.report.mode, 'dry_run'); assert.equal(r2.report.applyBlocked, 'ALLOW_APPLY_OFF'); assert.equal(db.writes, 0);
});

test('워커 --apply(가짜 Firestore · allowApply true): 문서·잠금·처리 기록 · 재실행은 0건 추가', async () => {
  const db = fakeDb({ 'naverMailSync/state': { allowApply: true } });
  const r = await W.run(W.parseArgs(['--apply']), { ...quiet, db, mails: FX });
  assert.equal(r.report.mode, 'apply');
  assert.equal(db.data['appointments/naver_123456789'].status, 'cancelled');
  assert.equal(db.data['appointments/naver_123456780'].status, 'cancelled');
  assert.equal(db.data['appointments/naver_123456782'].status, 'requested');
  assert.equal(db.data['appointments/naver_123456781'].naver.needsTrack, true);
  const lockKeys = Object.keys(db.data).filter(k => k.startsWith('slotLocks/'));
  assert.deepEqual(lockKeys.map(k => db.data[k].appointmentId), ['naver_123456782'], '취소된 잠금은 해제 · 남은 건 변경 후 새 접수 점유 1건');
  assert.equal(Object.keys(db.data).filter(k => k.startsWith('naverMailMessages/')).length, 7);
  assert.equal(db.data['naverMailMessages/fx-m07'].ignored, true);
  assert.doesNotMatch(JSON.stringify(db.data['naverMailMessages/fx-m01']), /홍\*동|주차/, '처리 기록에 환자 정보 없음');
  const before = db.writes;
  const again = await W.run(W.parseArgs(['--apply']), { ...quiet, db, mails: FX });
  assert.equal(again.report.alreadyProcessed, 7); assert.equal(again.report.events, 0);
  assert.equal(db.writes - before, 1, '상태 문서 갱신만');
});

test('워커 --apply: 처리 기록이 지워져도 문서 이벤트 키로 멱등(중복 생성·상태 되돌림 없음)', async () => {
  const db = fakeDb({ 'naverMailSync/state': { allowApply: true } });
  await W.run(W.parseArgs(['--apply']), { ...quiet, db, mails: FX.slice(0, 2) });
  Object.keys(db.data).filter(k => k.startsWith('naverMailMessages/')).forEach(k => delete db.data[k]);
  const h = db.data['appointments/naver_123456789'].history.length;
  const r = await W.run(W.parseArgs(['--apply']), { ...quiet, db, mails: FX.slice(0, 2) });
  assert.deepEqual(r.report.plans.map(p => p.op), ['skip', 'skip']);
  assert.equal(db.data['appointments/naver_123456789'].history.length, h);
  assert.ok(db.data['slotLocks/yoo_20990116_1000_1'], '확정 잠금 유지');
});

// ── Gmail 가드 ───────────────────────────────────────────────
test('Gmail: 읽기 scope 만 · JWT sub 는 staff@ 고정 · 다른 메일함이면 중단', async () => {
  assert.equal(G.SCOPE, 'https://www.googleapis.com/auth/gmail.readonly');
  const src = fs.readFileSync(path.join(DIR, 'gmail.mjs'), 'utf8');
  assert.doesNotMatch(src, /gmail\.modify|gmail\.send|mail\.google\.com\/|\/trash|\/modify|batchModify/);
  assert.doesNotMatch(src, /ceo@/);
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwt = G.buildJwt({ client_email: 'sa@x.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }, 1000);
  const claim = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
  assert.equal(claim.sub, 'staff@lumiclinic.co.kr'); assert.equal(claim.scope, G.SCOPE);
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ emailAddress: 'ceo@lumiclinic.co.kr' }) });
    await assert.rejects(G.assertMailbox('t'), /staff@ 만/);
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ emailAddress: 'Staff@lumiclinic.co.kr' }) });
    assert.equal(await G.assertMailbox('t'), 'staff@lumiclinic.co.kr');
  } finally { globalThis.fetch = orig; }
  assert.equal(G.buildQuery(5), 'from:naverbooking_noreply@navercorp.com newer_than:5d');
});

test('Gmail MIME 평탄화: text/html 파트 · base64url · 헤더', () => {
  const enc = (s) => Buffer.from(s, 'utf8').toString('base64url');
  const m = G.flattenMessage({
    id: 'g1', threadId: 'gt1', internalDate: '1798095000000',
    payload: { mimeType: 'multipart/alternative', headers: [{ name: 'Subject', value: SUBJ[0] }, { name: 'From', value: FROM }], parts: [
      { mimeType: 'text/plain', headers: [{ name: 'Content-Type', value: 'text/plain; charset="UTF-8"' }], body: { data: enc('예약번호 123456789') } },
      { mimeType: 'text/html', body: { data: enc('<p>예약번호</p><p>123456789</p>') } }
    ] }
  });
  assert.equal(m.subject, SUBJ[0]); assert.match(m.text, /123456789/); assert.match(m.html, /<p>/);
  assert.equal(m.date, new Date(1798095000000).toISOString());
});

test('픽스처·소스에 실제 개인정보 형태(전화번호)가 없다', () => {
  const all = fs.readFileSync(path.join(DIR, 'fixtures/sample-mails.json'), 'utf8');
  assert.doesNotMatch(all, /01[016789]-?\d{3,4}-?\d{4}/);
  assert.ok(FX.every(m => /^fx-/.test(m.messageId)));
});
