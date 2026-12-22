#!/usr/bin/env node
/**
 * 🩺 상담 차트 세트 마스터 → Firestore consultSets 시드 (2026-12-22 · Phase 2 2/2)
 *
 * 원본: ../consult-sets-master.json (병원 비급여 세트·코드 카탈로그 — 환자 데이터 없음)
 * 문서: consultSets/{setId}  — setId = {카테고리 접두사}_{코드 소문자}  (예 sig_lm110, cb_cb030)
 *   { cat, sub, name, code, order, active, price(null=가격 확인 필요), vatIncluded(null), feeScheduleRef, items[], memo, updatedAt, updatedBy }
 *
 * 사용법 (scripts/ 폴더에서, 의존성은 다른 시드와 같은 firebase-admin):
 *   node seed-consult-sets.mjs                                   # 기본 = dry-run, DB 접속 없이 계획만 출력
 *   node seed-consult-sets.mjs --out=/tmp/consult-sets-plan.json # dry-run 계획을 JSON 으로 저장
 *   node seed-consult-sets.mjs --service-account=~/lumi-svc.json # dry-run + 현재 문서 '읽기'만 해서 비교
 *   node seed-consult-sets.mjs --service-account=... --apply     # 실제 쓰기 (명시 플래그 필수)
 *   에뮬레이터: FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node seed-consult-sets.mjs --project=lumiclinic-c1a95-test [--apply]
 *   환경변수 대안: GOOGLE_APPLICATION_CREDENTIALS=/path/svc.json
 *
 * 쓰기 정책 (멱등)
 *   · 문서가 없으면 create(전체). 있으면 **비어 있는 필드만** 채운다(undefined·null·''·[]) —
 *     원장·실장이 앱에서 넣은 단가·VAT·구성·메모·활성·순서는 절대 덮어쓰지 않는다. 채울 게 없으면 keep.
 *   · 단가는 시드에 없다(null). 숫자를 만들지 않는다.
 *   · 문서마다 트랜잭션에서 다시 읽고 다시 계획한 뒤 set(..., {merge:true}).
 *   · --apply 없이는 절대 쓰지 않는다(--dry-run 을 같이 주면 dry-run 이 이긴다).
 *   · 서비스 계정 project_id 가 lumiclinic-c1a95 가 아니면 중단(--project=<id> 로 명시해야 허용).
 *   · 서비스 계정 키는 저장소에 커밋하지 않는다. 새 시크릿 없음.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import os from 'node:os';

const require = createRequire(import.meta.url);
const Lib = require('../consult-sets-lib.js');

export const EXPECTED_PROJECT = 'lumiclinic-c1a95';
export const SEED_BY = 'seed:consult-sets';
export const COLLECTION = 'consultSets';
const MASTER_URL = new URL('../consult-sets-master.json', import.meta.url);

export async function loadMaster(path) {
    return JSON.parse(await readFile(path || MASTER_URL, 'utf-8'));
}

/** 계획 → 사람이 읽는 줄 */
export function describePlan(result) {
    const lines = [];
    for (const p of result.plan) {
        const r = p.result || {};
        const tag = { create: '＋ 새로 만듦', fill: '＋ 빈 필드 채움', keep: '= 그대로', error: '⚠ 오류' }[p.action];
        const extra = p.action === 'fill' ? ` (${p.fields.join(', ')})` : p.action === 'error' ? ` (${p.errors.join(', ')})` : '';
        const price = r.price == null ? '단가 미입력' : `${Number(r.price).toLocaleString('en-US')}원`;
        lines.push(`  ${p.id.padEnd(12)} ${tag}${extra} — [${r.cat || ''}${r.sub ? ' › ' + r.sub : ''}] ${r.code || ''} ${r.name || ''} · ${price}`);
    }
    const s = result.summary;
    lines.push('');
    lines.push(`  대상 ${s.total}건 · 신규 ${s.create} · 빈 필드 채움 ${s.fill} · 유지 ${s.keep} · 오류 ${s.error} · 단가 미입력 ${s.pricePending}건`);
    for (const [cat, c] of Object.entries(s.byCategory)) lines.push(`    - ${cat}: ${c.total}건 (단가 미입력 ${c.pricePending})`);
    return lines.join('\n');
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
    const EMU = process.env.FIRESTORE_EMULATOR_HOST || '';
    const SVC_RAW = args['service-account'] || process.env.GOOGLE_APPLICATION_CREDENTIALS || null;
    const SVC = SVC_RAW && typeof SVC_RAW === 'string' ? SVC_RAW.replace(/^~(?=\/)/, os.homedir()) : null;
    const ALLOWED_PROJECT = typeof args.project === 'string' ? args.project : EXPECTED_PROJECT;
    const now = new Date().toISOString();

    const master = await loadMaster(typeof args.master === 'string' ? args.master : undefined);
    console.log(`\n🩺 consultSets 시드 — 세트 ${master.sets.length}건  [${APPLY ? 'APPLY(쓰기)' : 'DRY-RUN'}]${EMU ? '  (에뮬레이터 ' + EMU + ')' : ''}\n`);

    const writeOut = async (result) => {
        if (typeof args.out !== 'string') return;
        await writeFile(args.out, JSON.stringify({ generatedAt: now, apply: APPLY, ...result }, null, 2));
        console.log(`\n📝 계획 JSON: ${args.out}`);
    };

    if (!SVC && !EMU) {
        if (APPLY) { console.error('❌ --apply 에는 --service-account=<path>(또는 GOOGLE_APPLICATION_CREDENTIALS) 나 FIRESTORE_EMULATOR_HOST 가 필요합니다.'); process.exit(1); }
        console.log('  (서비스 계정 없음 — DB 를 읽지 않고 빈 DB 기준 계획만 출력. 기존 문서와의 비교는 하지 않음)\n');
        const result = Lib.planSeedSets(master, {}, { now, by: SEED_BY });
        console.log(describePlan(result));
        await writeOut(result);
        console.log('\n✅ dry-run: 아무것도 쓰지 않았습니다(쓰기 0건).');
        return;
    }

    const { default: admin } = await import('firebase-admin');
    let projectId;
    if (EMU) {
        projectId = ALLOWED_PROJECT;
        if (projectId === EXPECTED_PROJECT) { console.error('❌ 에뮬레이터는 --project=lumiclinic-c1a95-test 처럼 운영과 다른 프로젝트 ID 로 실행하세요.'); process.exit(1); }
        admin.initializeApp({ projectId });
    } else {
        const svc = JSON.parse(await readFile(SVC, 'utf-8'));
        if (svc.project_id !== ALLOWED_PROJECT) {
            console.error(`❌ 서비스 계정 프로젝트(${svc.project_id})가 대상(${ALLOWED_PROJECT})과 다릅니다. 다른 프로젝트면 --project=${svc.project_id} 를 명시하세요.`);
            process.exit(1);
        }
        projectId = svc.project_id;
        admin.initializeApp({ credential: admin.credential.cert(svc), projectId });
    }
    const db = admin.firestore();
    const col = db.collection(COLLECTION);
    console.log(`🚀 Firebase project: ${projectId}\n`);

    const docs = Lib.masterToDocs(master);
    const existing = {};
    for (const d of docs) {
        const snap = await col.doc(d.id).get();
        existing[d.id] = snap.exists ? snap.data() : undefined;
    }
    const result = Lib.planSeedSets(master, existing, { now, by: SEED_BY });
    console.log(describePlan(result));
    await writeOut(result);

    if (!APPLY) {
        console.log(`\n✅ dry-run: 쓸 문서 ${result.writes}건. 아무것도 쓰지 않았습니다. 실제 반영은 같은 명령에 --apply`);
        return;
    }
    let written = 0;
    for (const p of result.plan.filter(x => x.action === 'create' || x.action === 'fill')) {
        await db.runTransaction(async tx => {
            const ref = col.doc(p.id);
            const snap = await tx.get(ref);
            const one = { ...master, sets: master.sets.filter(s => Lib.normalizeSet(s).id === p.id) };
            const again = Lib.planSeedSets(one, { [p.id]: snap.exists ? snap.data() : undefined }, { now, by: SEED_BY }).plan[0];
            if (!again || (again.action !== 'create' && again.action !== 'fill')) return;
            tx.set(ref, again.write, { merge: true });
            written++;
        });
    }
    console.log(`\n✅ 완료 — 씀 ${written}건 (사용자 입력값은 덮어쓰지 않음)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch(e => { console.error('❌', e?.message || e); process.exit(1); });
}
