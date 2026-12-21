#!/usr/bin/env node
/**
 * 📅 자체 예약판 설정 시드 — settings/bookingConfig (2026-12-21 · Phase 1-A 1/3)
 *
 * 쓰는 값 = booking-lib.js 의 DEFAULT_CONFIG(운영시간 구간은 Firestore 용 '09:00-11:30' 문자열)(3트랙 yoo·kim·care · 요일별 운영시간 · 특별진료 템플릿 ·
 *           예약금 대상 4개 시술 110,000원 · blockingStatuses) + updatedAt(ISO) · updatedBy:'seed:booking-config'.
 *   문서가 없어도 통합앱은 booking-lib.js normalizeConfig 기본값으로 동작한다 — 이 시드는 운영 값을 눈에 보이게 고정할 때만.
 *
 * 사용법 (scripts/ 폴더에서, 의존성은 import-fees.mjs 와 같은 firebase-admin):
 *   node seed-booking-config.mjs                                   # 기본 = dry-run, 쓸 JSON 만 출력 (DB 접속 없음)
 *   node seed-booking-config.mjs --service-account=~/lumi-svc.json # dry-run + 운영 문서 '읽기'만 해서 다른 점 요약
 *   node seed-booking-config.mjs --service-account=... --apply     # 실제 쓰기 (명시 플래그 필수, set merge:true)
 *   환경변수 대안: GOOGLE_APPLICATION_CREDENTIALS=/path/svc.json
 *
 * 안전장치
 *   · --apply 없이는 절대 쓰지 않는다(--dry-run 을 같이 주면 dry-run 이 이긴다).
 *   · 서비스 계정 project_id 가 lumiclinic-c1a95 가 아니면 중단 (--project=<id> 로 명시해야 다른 프로젝트 허용).
 *   · 서비스 계정 키는 저장소에 커밋하지 않는다.
 */

import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import os from 'node:os';

const require = createRequire(import.meta.url);
const BookingLib = require('../booking-lib.js');

export const EXPECTED_PROJECT = 'lumiclinic-c1a95';
export const SEED_BY = 'seed:booking-config';
export const DOC_PATH = 'settings/bookingConfig';

/** 쓸 문서 = DEFAULT_CONFIG 사본 + 메타 */
export function buildSeedDoc(now = new Date().toISOString()) {
    // Firestore 는 배열 안의 배열을 못 쓰므로 운영시간 구간을 '09:00-11:30' 문자열로 바꿔 쓴다(normalizeConfig 가 그대로 읽음)
    return { ...BookingLib.encodeConfigForFirestore(BookingLib.DEFAULT_CONFIG), updatedAt: now, updatedBy: SEED_BY };
}

/** 기존 문서와 쓸 문서의 최상위 키별 차이 */
export function diffConfig(current, seed) {
    const out = [];
    const keys = new Set([...Object.keys(seed), ...Object.keys(current || {})]);
    for (const k of keys) {
        if (k === 'updatedAt' || k === 'updatedBy') continue;
        const a = current ? current[k] : undefined, b = seed[k];
        if (a === undefined) out.push(`＋ ${k}: 새로 씀`);
        else if (b === undefined) out.push(`= ${k}: 기존 값 유지(시드에 없음 · merge)`);
        else if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`~ ${k}: 기존 ${JSON.stringify(a).slice(0, 80)} → 시드 값으로 덮어씀`);
    }
    return out;
}

function parseArgs(argv) {
    return Object.fromEntries(argv.map(a => {
        const [k, ...v] = a.replace(/^--/, '').split('=');
        return [k, v.join('=') || true];
    }));
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const APPLY = !!args.apply && !args['dry-run'];
    const SVC_RAW = args['service-account'] || process.env.GOOGLE_APPLICATION_CREDENTIALS || null;
    const SVC = SVC_RAW && typeof SVC_RAW === 'string' ? SVC_RAW.replace(/^~(?=\/)/, os.homedir()) : null;
    const ALLOWED_PROJECT = typeof args.project === 'string' ? args.project : EXPECTED_PROJECT;

    const seed = buildSeedDoc();
    const tracks = seed.tracks.map(t => `${t.id}(${t.name}·네이버 ${t.naverItemId}·정원 ${t.capacity})`).join(', ');
    console.log(`\n📅 ${DOC_PATH} 시드  [${APPLY ? 'APPLY(쓰기)' : 'DRY-RUN'}]`);
    console.log(`  트랙 ${seed.tracks.length}개: ${tracks}`);
    console.log(`  화요일 yoo 슬롯 ${BookingLib.slotsForDay({ config: seed, date: '2026-12-22', trackId: 'yoo' }).slots.length}개 · 예약금 ${seed.deposit.amount.toLocaleString('en-US')}원 (${seed.deposit.requiredTreatments.join('·')})`);
    console.log(`  슬롯 점유 상태: ${seed.blockingStatuses.join(', ')}\n`);
    console.log(JSON.stringify(seed, null, 2));

    if (!SVC) {
        if (APPLY) { console.error('❌ --apply 에는 --service-account=<path> 또는 GOOGLE_APPLICATION_CREDENTIALS 가 필요합니다.'); process.exit(1); }
        console.log('\n  (서비스 계정 없음 — DB 를 읽지 않고 쓸 값만 출력. 기존 문서와의 차이는 확인하지 못함)');
        console.log('✅ dry-run: 아무것도 쓰지 않았습니다. 실제 반영은 --service-account=... --apply');
        return;
    }

    const svc = JSON.parse(await readFile(SVC, 'utf-8'));
    if (svc.project_id !== ALLOWED_PROJECT) {
        console.error(`❌ 서비스 계정 프로젝트(${svc.project_id})가 대상(${ALLOWED_PROJECT})과 다릅니다. 다른 프로젝트면 --project=${svc.project_id} 를 명시하세요.`);
        process.exit(1);
    }
    const { default: admin } = await import('firebase-admin');
    admin.initializeApp({ credential: admin.credential.cert(svc), projectId: svc.project_id });
    const ref = admin.firestore().doc(DOC_PATH);
    console.log(`\n🚀 Firebase project: ${svc.project_id}`);

    const snap = await ref.get();
    if (snap.exists) {
        const diff = diffConfig(snap.data(), seed);
        console.log(`  기존 문서 있음 — 다른 점 ${diff.length}건${diff.length ? ':\n    ' + diff.join('\n    ') : ''}`);
    } else {
        console.log('  기존 문서 없음 — 새로 만듦');
    }
    if (!APPLY) { console.log('\n✅ dry-run: 아무것도 쓰지 않았습니다. 실제 반영: 같은 명령에 --apply 추가'); return; }
    await ref.set(seed, { merge: true });
    console.log(`\n✅ 완료 — ${DOC_PATH} set(merge:true)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch(e => { console.error('❌', e?.message || e); process.exit(1); });
}
