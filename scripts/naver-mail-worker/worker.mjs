#!/usr/bin/env node
/**
 * 📧 네이버 예약 알림 메일 → 예약판 appointments 워커 (2026-12-24 · Phase 1 = dry-run 검증) · docs/naver-mail-sync.md
 *
 * 사용법 (scripts/naver-mail-worker 에서)
 *   node worker.mjs --fixture=fixtures/sample-mails.json                     # 오프라인 · 메일·DB 접속 없음
 *   node worker.mjs --gmail-keychain [--days=7] [--show-parse]              # staff@ 메일 읽기 → 빈 DB 가정 미리보기
 *   node worker.mjs --gmail-sa=~/lumi/secrets/gmail-staff-sa.json ...       # (자격 A) 도메인 전체 위임
 *   ... --service-account=~/lumi-svc.json                                    # + 운영 Firestore 읽기 비교(쓰기 0건)
 *   ... --service-account=... --apply                                        # ⛔ 실제 쓰기 — naverMailSync/state.allowApply == true 일 때만
 *   --out=preview.json   전체 미리보기(가리지 않은 값)를 로컬 파일로 저장(chmod 600). 콘솔은 항상 가린 값만.
 *   --limit=N            메일 N건까지(기본 100)
 *
 * 안전장치
 *   · 기본 dry-run. --apply 와 Firestore 스위치(naverMailSync/state.allowApply === true) 둘 다 있어야 쓴다.
 *   · Gmail 은 staff@ 만(gmail.mjs assertMailbox). 발신자 naverbooking_noreply@navercorp.com 만 처리.
 *   · 서비스 계정 project_id 가 lumiclinic-c1a95 가 아니면 중단. 키·토큰은 저장소에 두지 않는다.
 *   · bookingSyncQueue·settings/bookingConfig 는 건드리지 않는다.
 */
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import os from 'node:os';
import * as L from './naver-mail-lib.mjs';

const require = createRequire(import.meta.url);
const BookingLib = require('../../booking-lib.js');

export const EXPECTED_PROJECT = 'lumiclinic-c1a95';
export const MESSAGES_COLLECTION = 'naverMailMessages';
export const STATE_DOC = ['naverMailSync', 'state'];
const home = (p) => String(p || '').replace(/^~(?=\/)/, os.homedir());

export function parseArgs(argv) {
  const a = { apply: false, fixture: '', gmailSa: '', gmailKeychain: false, serviceAccount: '', days: 7, limit: 100, out: '', showParse: false, project: EXPECTED_PROJECT };
  for (const s of argv) {
    if (s === '--apply') a.apply = true;
    else if (s === '--dry-run') a.apply = false;
    else if (s === '--gmail-keychain') a.gmailKeychain = true;
    else if (s === '--show-parse') a.showParse = true;
    else if (s.startsWith('--fixture=')) a.fixture = s.slice(10);
    else if (s.startsWith('--gmail-sa=')) a.gmailSa = home(s.slice(11));
    else if (s.startsWith('--service-account=')) a.serviceAccount = home(s.slice(18));
    else if (s.startsWith('--days=')) a.days = Math.max(1, parseInt(s.slice(7), 10) || 7);
    else if (s.startsWith('--limit=')) a.limit = Math.max(1, parseInt(s.slice(8), 10) || 1);
    else if (s.startsWith('--out=')) a.out = home(s.slice(6));
    else if (s.startsWith('--project=')) a.project = s.slice(10);
  }
  return a;
}

// ── 메일 원천 ────────────────────────────────────────────────
async function mailsFromFixture(path) {
  const j = JSON.parse(await readFile(path, 'utf8'));
  return Array.isArray(j) ? j : (j.messages || []);
}
async function mailsFromGmail(args, log) {
  const G = await import('./gmail.mjs');
  const token = args.gmailSa ? await G.tokenFromServiceAccount(args.gmailSa) : await G.tokenFromKeychain();
  await G.assertMailbox(token);
  const q = G.buildQuery(args.days);
  const ids = await G.listMessageIds(token, q, args.limit);
  const spam = await G.countSpam(token, args.days).catch(() => -1);
  log(`📬 staff@ · 검색 "${q}" → ${ids.length}건` + (spam > 0 ? ` · ⚠ 스팸함에 ${spam}건 있음(필터 확인)` : ''));
  const out = [];
  for (const x of ids) out.push(await G.getMessage(token, x.id));
  return out;
}

// ── 파싱 ─────────────────────────────────────────────────────
export function parseAll(mails) {
  const parsed = [];
  for (const m of mails) {
    const r = L.parseNaverMail(m);
    parsed.push({ messageId: m.messageId, threadId: m.threadId || '', internalDate: m.internalDate || 0, subject: m.subject, result: r });
  }
  return parsed;
}

// ── Firestore ────────────────────────────────────────────────
async function openDb(args) {
  const { default: admin } = await import('firebase-admin');
  const key = JSON.parse(await readFile(args.serviceAccount, 'utf8'));
  if (key.project_id !== args.project) throw new Error(`서비스 계정 프로젝트 ${key.project_id} ≠ ${args.project} — 중단`);
  admin.initializeApp({ credential: admin.credential.cert(key), projectId: args.project });
  return admin.firestore();
}

function capacityMap(config) {
  const c = BookingLib.normalizeConfig(config || null), out = {};
  (c.tracks || []).forEach(t => { out[t.id] = t.capacity || 1; });
  return out;
}

/** 읽기 전용 — 이미 처리한 메일 id · 관련 예약 문서 · 관련 잠금. 쓰기 없음. */
export async function readState(db, events, messageIds, capacity) {
  const processed = new Set();
  for (const id of messageIds) {
    const s = await db.collection(MESSAGES_COLLECTION).doc(id).get();
    if (s.exists) processed.add(id);
  }
  const existing = {}, locks = {};
  const apptIds = Array.from(new Set(events.map(e => e.appointmentId)));
  for (const id of apptIds) {
    const s = await db.collection('appointments').doc(id).get();
    if (s.exists) existing[id] = s.data();
  }
  const lockIds = new Set();
  events.forEach(e => {
    if (e.track) BookingLib.slotLockIds(e.track, e.date, e.start, capacity[e.track] || 1).forEach(x => lockIds.add(x));
    const ex = existing[e.appointmentId];
    if (ex && ex.lockId) lockIds.add(ex.lockId);
    if (ex && ex.track && ex.date && ex.start) BookingLib.slotLockIds(ex.track, ex.date, ex.start, capacity[ex.track] || 1).forEach(x => lockIds.add(x));
  });
  for (const id of lockIds) {
    const s = await db.collection('slotLocks').doc(id).get();
    if (s.exists) locks[id] = s.data();
  }
  const st = await db.collection(STATE_DOC[0]).doc(STATE_DOC[1]).get();
  return { processed, existing, locks, state: st.exists ? st.data() : null };
}

/** 이벤트 1건 = 트랜잭션 1번(예약판 changeStatus 와 같은 읽기→쓰기 순서). 반환: 적용된 계획 요약 */
export async function applyEvent(db, ev, opts) {
  return db.runTransaction(async (tx) => {
    const ref = db.collection('appointments').doc(ev.appointmentId);
    const snap = await tx.get(ref);
    const cur = snap.exists ? snap.data() : null;
    const plan = L.planAppointment(cur, ev, opts);
    if (plan.op === 'skip') return { plan, locks: null };
    const ids = L.lockIdsFor(plan, cur || {}, opts);
    const locks = [];
    for (const id of ids) {
      const lref = db.collection('slotLocks').doc(id);
      const ls = await tx.get(lref);
      locks.push({ id, ref: lref, exists: ls.exists, data: ls.exists ? ls.data() : null });
    }
    const dec = L.resolveLocks(plan, locks, opts);
    L.applyLockDecision(plan, dec);
    if (plan.op === 'create') tx.create(ref, plan.doc);
    else tx.update(ref, plan.patch);
    if (dec.create) tx.create(db.collection('slotLocks').doc(dec.create.id), dec.create.data);
    dec.delete.forEach(id => tx.delete(db.collection('slotLocks').doc(id)));
    plan.after = plan.op === 'create' ? plan.doc : Object.assign({}, cur, plan.patch);
    return { plan, locks: dec };
  });
}

// ── 실행 ─────────────────────────────────────────────────────
export async function run(args, deps = {}) {
  const log = deps.log || ((m) => console.log(m));
  const now = deps.now || new Date().toISOString();
  const mails = deps.mails || (args.fixture ? await mailsFromFixture(args.fixture)
    : (args.gmailSa || args.gmailKeychain) ? await mailsFromGmail(args, log) : null);
  if (!mails) { log('사용법: node worker.mjs --fixture=<json> | --gmail-keychain | --gmail-sa=<key.json>  [--service-account=<key.json>] [--apply]'); return null; }

  const parsed = parseAll(mails);
  const db = deps.db || (args.serviceAccount ? await openDb(args) : null);
  let config = null;
  if (db) { const c = await db.collection('settings').doc('bookingConfig').get(); config = c.exists ? c.data() : null; }   // 읽기만
  const capacity = capacityMap(config);
  const opts = { now, capacity };

  const allEvents = [];
  parsed.forEach(p => p.result.events.forEach(e => allEvents.push(e)));
  const st = db ? await readState(db, allEvents, parsed.map(p => p.messageId), capacity) : { processed: new Set(), existing: {}, locks: {}, state: null };

  const fresh = parsed.filter(p => !st.processed.has(p.messageId));
  const events = [];
  fresh.forEach(p => p.result.events.forEach(e => events.push(e)));

  const report = {
    mode: args.apply ? 'apply' : 'dry_run', at: now,
    source: deps.mails ? 'injected' : (args.fixture ? 'fixture' : 'gmail:' + L.ALLOWED_MAILBOX),
    firestore: db ? 'read' : 'none',
    mails: parsed.length, alreadyProcessed: parsed.length - fresh.length,
    byKind: {}, parseErrors: [], warnings: [], events: events.length,
    plans: [], writes: 0
  };
  parsed.forEach(p => {
    report.byKind[p.result.kind || 'unknown'] = (report.byKind[p.result.kind || 'unknown'] || 0) + 1;
    if (!p.result.kind || p.result.errors.includes('NOT_NAVER_SENDER')) { report.ignored = (report.ignored || 0) + 1; return; }
    p.result.errors.forEach(e => report.parseErrors.push({ messageId: L.maskId(p.messageId), error: e }));
    p.result.warnings.forEach(w => report.warnings.push(w));
  });

  if (args.showParse) fresh.forEach(p => p.result.events.forEach(e => log('  · 파싱 ' + JSON.stringify(L.redactEvent(e)))));

  let detail;
  if (args.apply) {
    if (!db) throw new Error('--apply 는 --service-account 가 필요합니다');
    if (!st.state || st.state.allowApply !== true) {
      log('⛔ --apply 거부: naverMailSync/state.allowApply 가 true 가 아닙니다(원장님 확인 후 콘솔에서 켬). dry-run 으로 계속합니다.');
      report.mode = 'dry_run'; report.applyBlocked = 'ALLOW_APPLY_OFF';
    }
  }
  if (report.mode === 'apply') {
    detail = [];
    const byMsg = new Map();
    for (const ev of L.sortEvents(events)) {
      const r = await applyEvent(db, ev, opts);
      const w = r.plan.op === 'skip' ? 0 : 1 + (r.locks && r.locks.create ? 1 : 0) + (r.locks ? r.locks.delete.length : 0);
      report.writes += w;
      detail.push({ plan: r.plan, locks: r.locks || { create: null, delete: [] }, eventKey: ev.key, messageId: ev.messageId });
      if (!byMsg.has(ev.messageId)) byMsg.set(ev.messageId, []);
      byMsg.get(ev.messageId).push({ key: ev.key, appointmentId: ev.appointmentId, op: r.plan.op, reason: r.plan.reason, to: r.plan.to });
    }
    // 처리 기록(환자 정보 없음) — 파싱 실패 메일도 남겨 다음 실행에서 다시 집지 않게(errors 로 확인)
    // 파싱 실패(알려진 제목인데 형식이 깨짐)는 기록하지 않는다 → 다음 실행에서 다시 보고. 예약 메일이 아닌 것(제목·발신자 불일치)은 '무시'로 기록.
    for (const p of fresh) {
      const ignorable = !p.result.kind || p.result.errors.includes('NOT_NAVER_SENDER');
      if (!p.result.ok && !ignorable) continue;
      await db.collection(MESSAGES_COLLECTION).doc(p.messageId).set({
        threadId: p.threadId, internalDate: p.internalDate || 0, kind: p.result.kind || '', processedAt: now, mode: 'apply',
        ok: p.result.ok, ignored: ignorable, errors: p.result.errors, warnings: p.result.warnings, results: byMsg.get(p.messageId) || []
      });
      report.writes++;
    }
    await db.collection(STATE_DOC[0]).doc(STATE_DOC[1]).set({
      lastRunAt: now, lastMode: 'apply', mailbox: L.ALLOWED_MAILBOX,
      lastCounts: { mails: report.mails, fresh: fresh.length, events: events.length, errors: report.parseErrors.length }
    }, { merge: true });
    report.writes++;
  } else {
    detail = L.simulate(events, st.existing, Object.assign({ locks: st.locks }, opts)).plans;
  }
  report.plans = detail.map(L.redactPlan);
  report.summary = summarize(report.plans);

  log(`[${report.mode}] 메일 ${report.mails}건(이미 처리 ${report.alreadyProcessed}) · 종류 ${JSON.stringify(report.byKind)} · 이벤트 ${report.events} · 예약 메일 아님 ${report.ignored || 0} · 파싱 실패 ${report.parseErrors.length} · Firestore 쓰기 ${report.writes}건`);
  report.plans.forEach(p => log(`  ${p.op.padEnd(6)} ${p.doc} ${p.from || '∅'}→${p.to} ${p.date} ${p.start} ${p.track || '(트랙 미정)'} · ${p.reason}`
    + (p.conflict ? ' ⚠슬롯 충돌' : '') + (p.needsReview ? ' 🔎검토' : '') + (p.lockCreate ? ' 🔒+' : '') + (p.lockDelete.length ? ' 🔓-' : '')));
  report.parseErrors.forEach(e => log(`  ✖ 파싱 실패 ${e.messageId}: ${e.error}`));

  if (args.out) {
    await writeFile(args.out, JSON.stringify({ report, detail }, null, 2));
    await chmod(args.out, 0o600);
    log('  ↳ 전체 미리보기(가리지 않은 값): ' + args.out + ' (chmod 600 · 공유 금지)');
  }
  return { report, detail };
}

export function summarize(plans) {
  const s = { create: 0, update: 0, skip: 0, needsTrack: 0, needsReview: 0, conflict: 0, byTo: {} };
  plans.forEach(p => {
    s[p.op]++;
    if (p.op !== 'skip') s.byTo[p.to] = (s.byTo[p.to] || 0) + 1;
    if (p.needsTrack) s.needsTrack++;
    if (p.needsReview) s.needsReview++;
    if (p.conflict) s.conflict++;
  });
  return s;
}

export async function main(argv = process.argv.slice(2)) { return run(parseArgs(argv)); }

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(e => { console.error('워커 오류:', e && e.message || e); process.exitCode = 1; });
}
