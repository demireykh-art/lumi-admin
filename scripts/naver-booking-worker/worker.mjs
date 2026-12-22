#!/usr/bin/env node
/**
 * 🔄 네이버 예약 슬롯 동기화 워커 — Phase 2 · 1단계 골격 (2026-12-22) · 설계 docs/booking-sync.md
 *
 * 하는 일(1단계 = dry-run 전용)
 *   큐 문서(bookingSyncQueue/{track}_{YYYYMMDD}, status pending) 하나씩 →
 *   그날 예약판 상태(appointments · slotLocks · clinicSchedule · settings/bookingConfig)로 목표 구간 계산 →
 *   네이버 현재 구간(크롬 '읽기' 또는 --current) 과 비교 → 계획(none|upsert_temp|delete_temp|close_day) →
 *   "저장 예정 구간 vs 현재 구간" 로그 → (Firestore 모드면) bookingSyncLogs 기록 + 큐 status 'dry_run_done'.
 *   네이버에는 아무것도 저장하지 않는다.
 *
 * 사용법 (scripts/naver-booking-worker 에서)
 *   node worker.mjs --fixture=fixture.example.json                  # 오프라인 목 데이터 · DB·크롬 접속 없음
 *   node worker.mjs --fixture=... --naver=chrome                      # + 크롬 파트너센터 '임시 운영' 목록 읽기(읽기 전용 JS)
 *   node worker.mjs --service-account=~/svc.json [--naver=chrome]     # 운영 큐 처리(dry-run) — 로그·큐 상태만 씀
 *   --current=09:00-11:30,14:00-17:30   네이버 현재 구간 수동 지정(임시 운영 없음 = 요일 기본으로 간주하려면 생략)
 *   --once / --limit=N                  큐 N건만
 *   --apply                             ⛔ 1단계에서는 계획을 세운 뒤 항상 거부(APPLY_NOT_IMPLEMENTED). canApply 4중 조건도 함께 기록.
 *
 * 안전장치
 *   · 기본 dry-run. 실제 저장 코드는 이 파일에 없다(다음 단계에서 chrome.mjs 의 쓰기 함수 + 1건 실연동 검증 후 추가).
 *   · 서비스 계정 project_id 가 lumiclinic-c1a95 가 아니면 중단. 키는 저장소에 커밋하지 않는다.
 *   · 로그에 환자 정보(이름·전화·메모)를 남기지 않는다 — 시각·구간만.
 */
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import os from 'node:os';

const require = createRequire(import.meta.url);
const BookingLib = require('../../booking-lib.js');
const Sync = require('../../booking-sync-lib.js');

export const EXPECTED_PROJECT = 'lumiclinic-c1a95';
export const WORKER_ID = 'naver-booking-worker@mac-studio';

export function parseArgs(argv) {
  const a = { apply: false, naver: '', fixture: '', serviceAccount: '', current: null, limit: 20, project: EXPECTED_PROJECT };
  for (const s of argv) {
    if (s === '--apply') a.apply = true;
    else if (s === '--once') a.limit = 1;
    else if (s.startsWith('--limit=')) a.limit = Math.max(1, parseInt(s.slice(8), 10) || 1);
    else if (s.startsWith('--naver=')) a.naver = s.slice(8);
    else if (s.startsWith('--fixture=')) a.fixture = s.slice(10);
    else if (s.startsWith('--service-account=')) a.serviceAccount = s.slice(18).replace(/^~(?=\/)/, os.homedir());
    else if (s.startsWith('--project=')) a.project = s.slice(10);
    else if (s.startsWith('--current=')) a.current = s.slice(10).split(',').filter(Boolean).map(x => x.split('-'));
  }
  return a;
}

/** 큐 1건 → 계획 + 로그 문서. 순수(입력: 그날 상태 · 네이버 현재값). */
export function planForQueue(q, state, naver, opts = {}) {
  const config = BookingLib.normalizeConfig(state.config || null);
  const raw = state.clinicSchedule || null;
  const sched = raw && raw.type ? { type: raw.type, label: raw.label || '' } : null;
  const tgt = Sync.targetRangesForDay({
    config, trackId: q.track, date: q.date, sched, rawSched: raw,
    appointments: state.appointments || [], slotLocks: state.slotLocks || []
  });
  const base = Sync.naverBaseRanges({ config, trackId: q.track, date: q.date });
  // 네이버 현재: 임시 운영 항목이 있으면 그것, 없으면 요일 기본(네이버 휴무일 목록은 1단계에서 읽지 않음 — docs 참고)
  const temp = naver && naver.temp ? naver.temp[q.date] : null;
  const current = naver && naver.current ? naver.current : (temp || base);
  const plan = Sync.planNaverSync({
    date: q.date, trackId: q.track, current, currentIsTemp: !!temp, target: tgt.ranges, base, slotMin: config.slotMin
  });
  const gate = Sync.canApply({ cliApply: !!opts.apply, config, doc: q });
  const blockedBy = ['1단계: 실저장 미구현(APPLY_NOT_IMPLEMENTED)'].concat(gate.reasons);
  const log = Sync.buildSyncLog(plan, {
    now: opts.now, queueId: q.id || Sync.syncQueueId(q.track, q.date), applied: false, verified: null,
    blockedBy, worker: WORKER_ID
  });
  log.naverSource = naver && naver.source ? naver.source : 'base_assumed';
  return { plan, log, gate };
}

function line(plan, log) {
  return `[${log.mode}] ${plan.date} ${plan.trackId}(${plan.naverItemId}) ${plan.summary}`;
}

async function readNaverFromChrome(itemId) {
  const chrome = await import('./chrome.mjs');
  const text = await chrome.readTempList(itemId);
  return { temp: Sync.parseNaverTempList(text), source: 'chrome_temp_list' };
}

async function runFixture(args) {
  const fx = JSON.parse(await readFile(args.fixture, 'utf8'));
  const out = [];
  for (const q of (fx.queue || []).filter(x => x.status === 'pending').slice(0, args.limit)) {
    const st = (fx.days || {})[q.track + '|' + q.date] || {};
    let naver = args.current ? { current: args.current, source: 'cli' }
      : st.naverTempText != null ? { temp: Sync.parseNaverTempList(st.naverTempText), source: 'fixture_text' } : null;
    if (args.naver === 'chrome') naver = await readNaverFromChrome(Sync.NAVER_ITEMS[q.track]);
    const r = planForQueue(q, { config: fx.config, ...st }, naver, { apply: args.apply, now: new Date().toISOString() });
    console.log(line(r.plan, r.log));
    if (args.apply) console.log('  ⛔ --apply 거부: ' + r.log.blockedBy.join(' · '));
    out.push(r);
  }
  if (!out.length) console.log('대기 중인 큐 없음');
  return out;
}

async function runFirestore(args) {
  const { default: admin } = await import('firebase-admin');
  const key = JSON.parse(await readFile(args.serviceAccount, 'utf8'));
  if (key.project_id !== args.project) throw new Error(`서비스 계정 프로젝트 ${key.project_id} ≠ ${args.project} — 중단`);
  admin.initializeApp({ credential: admin.credential.cert(key), projectId: args.project });
  const db = admin.firestore();
  const cfgSnap = await db.collection('settings').doc('bookingConfig').get();
  const config = cfgSnap.exists ? cfgSnap.data() : null;
  const qs = await db.collection(Sync.QUEUE_COLLECTION).where('status', '==', 'pending').limit(args.limit).get();
  if (qs.empty) { console.log('대기 중인 큐 없음'); return []; }
  const out = [];
  for (const d of qs.docs) {
    const q = { id: d.id, ...d.data() };
    const [ap, lk, cs] = await Promise.all([
      db.collection('appointments').where('date', '==', q.date).get(),
      db.collection('slotLocks').where('date', '==', q.date).get(),
      db.collection('clinicSchedule').doc(q.date).get()
    ]);
    // 환자 정보는 메모리에서도 계산에 필요한 필드만 남긴다
    const appointments = ap.docs.map(x => { const v = x.data(); return { date: v.date, track: v.track, start: v.start, status: v.status }; });
    const slotLocks = lk.docs.map(x => { const v = x.data(); return { date: v.date, track: v.track, start: v.start }; });
    let naver = args.current ? { current: args.current, source: 'cli' } : null;
    if (args.naver === 'chrome') naver = await readNaverFromChrome(q.naverItemId);
    const r = planForQueue(q, { config, appointments, slotLocks, clinicSchedule: cs.exists ? cs.data() : null }, naver,
      { apply: args.apply, now: new Date().toISOString() });
    console.log(line(r.plan, r.log));
    // 쓰기는 워커 결과 기록뿐(네이버 저장 없음). 큐 문서는 처리 표시만 — 원문 요청 필드는 그대로.
    await db.collection(Sync.LOG_COLLECTION).add(r.log);
    await d.ref.update({ status: 'dry_run_done', processedAt: r.log.at, lastAction: r.plan.action, lastSummary: r.plan.summary });
    out.push(r);
  }
  return out;
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.fixture) return runFixture(args);
  if (args.serviceAccount) return runFirestore(args);
  console.log('사용법: node worker.mjs --fixture=fixture.example.json | --service-account=<key.json>  [--naver=chrome] [--current=..] [--limit=N]');
  return [];
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(e => { console.error('워커 오류:', e && e.message || e); process.exitCode = 1; });
}
