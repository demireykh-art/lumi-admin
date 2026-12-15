#!/usr/bin/env node
/**
 * 2027~2028 병원 자체휴무(원장님 확정 3일) → Firestore clinicSchedule 시드
 *
 *   2027-05-04 (화) 어린이날(5/5 수) 샌드위치
 *   2027-09-13 (월) 추석 연휴 전날
 *   2028-01-29 (토) 설 연휴 다음날
 *
 * 문서: clinicSchedule/{YYYY-MM-DD} = { date, type:'closed', label, note, updatedAt(ISO), updatedBy }
 *   — 통합앱 setClinicSched()/_staffToggleClinicClosed() 가 쓰는 형식과 같다.
 *   type 'closed' 는 annual-leave-core.js 가 재직 중인 전 직원 사용 연차에 1일씩 더한다(계산에서만).
 *
 * 사용법 (scripts/ 폴더에서, 의존성은 import-fees.mjs 와 같은 firebase-admin):
 *   node seed-clinic-schedule-2027-2028.mjs                      # 기본 = dry-run, 계획만 출력 (DB 접속 없음)
 *   node seed-clinic-schedule-2027-2028.mjs --service-account=~/lumi-svc.json
 *                                                                # dry-run + 운영 DB 현재 값 '읽기'만 해서 비교
 *   node seed-clinic-schedule-2027-2028.mjs --service-account=... --apply
 *                                                                # 실제 쓰기 (명시 플래그 필수)
 *   환경변수 대안: GOOGLE_APPLICATION_CREDENTIALS=/path/svc.json
 *
 * 안전장치
 *   · --apply 없이는 절대 쓰지 않는다(--dry-run 을 같이 주면 dry-run 이 이긴다).
 *   · 서비스 계정 project_id 가 lumiclinic-c1a95 가 아니면 중단 (--project=<id> 로 명시해야 다른 프로젝트 허용).
 *   · 이미 다른 type(공휴일·대체진료·진료일)이 지정된 날짜는 건너뛰고 목록으로 보고한다.
 *   · 이미 자체휴무(closed)인 날짜는 그대로 둔다(라벨도 덮어쓰지 않음).
 *   · 쓰기는 문서마다 트랜잭션 안에서 다시 읽고 set(..., {merge:true}) — note 등 기존 필드는 보존.
 *   · 서비스 계정 키는 저장소에 커밋하지 않는다.
 */

import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import os from 'node:os';

export const EXPECTED_PROJECT = 'lumiclinic-c1a95';
export const SEED_BY = 'seed:clinic-schedule-2027-2028';

// 원장님 확정안 (2026-12-15). dow: 0=일 … 6=토 — 날짜·요일 오타를 시드 전에 잡는다.
export const CLOSURES_2027_2028 = Object.freeze([
    { date: '2027-05-04', dow: 2, label: '병원 자체휴무', note: '어린이날(5/5 수) 샌드위치' },
    { date: '2027-09-13', dow: 1, label: '병원 자체휴무', note: '추석 연휴 전날' },
    { date: '2028-01-29', dow: 6, label: '병원 자체휴무', note: '설 연휴 다음날' },
]);

const TYPE_LABEL = { holiday: '공휴일', closed: '자체휴무', open: '대체진료', work: '진료일' };

export function validateClosures(list = CLOSURES_2027_2028) {
    const errs = [];
    for (const c of list) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(c.date)) { errs.push(`${c.date}: 형식 오류`); continue; }
        const [y, m, d] = c.date.split('-').map(Number);
        const dow = new Date(y, m - 1, d).getDay();
        if (dow !== c.dow) errs.push(`${c.date}: 요일 불일치 (기대 ${c.dow}, 실제 ${dow})`);
        if (dow === 0) errs.push(`${c.date}: 일요일은 정기휴무라 자체휴무로 지정하지 않는다`);
    }
    return errs;
}

/**
 * 현재 문서 상태 → 할 일
 *   existing: { 'YYYY-MM-DD': docData | undefined }  (undefined = 문서 없음 / 모름)
 *   반환 [{ date, action:'create'|'merge'|'skip-same'|'skip-conflict', current?, write? }]
 */
export function planSeed(existing = {}, list = CLOSURES_2027_2028, now = new Date().toISOString()) {
    return list.map(c => {
        const cur = existing[c.date];
        const write = { date: c.date, type: 'closed', label: c.label, note: c.note, updatedAt: now, updatedBy: SEED_BY };
        if (!cur) return { date: c.date, action: 'create', write };
        if (cur.type === 'closed') return { date: c.date, action: 'skip-same', current: cur };
        if (cur.type) return { date: c.date, action: 'skip-conflict', current: cur };
        // 문서는 있는데 type 이 없음(메모만 등) → 기존 필드 보존하며 type 만 채운다. note 가 이미 있으면 유지.
        const w = { ...write };
        if (cur.note) delete w.note;
        if (cur.label) delete w.label;
        return { date: c.date, action: 'merge', current: cur, write: w };
    });
}

function describe(p) {
    const cur = p.current ? `${TYPE_LABEL[p.current.type] || p.current.type || '(type 없음)'}${p.current.label ? ' · ' + p.current.label : ''}` : '';
    switch (p.action) {
        case 'create': return `＋ 새로 지정 → 자체휴무 (${p.write.note})`;
        case 'merge': return `＋ 기존 문서에 type:'closed' 추가 (기존 필드 유지) — 현재: ${cur}`;
        case 'skip-same': return `= 이미 자체휴무 — 그대로 둠 (현재: ${cur})`;
        case 'skip-conflict': return `⚠ 건너뜀 — 이미 다른 진료일정 지정됨: ${cur}`;
        default: return p.action;
    }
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

    console.log(`\n🏥 clinicSchedule 시드 — 2027~2028 병원 자체휴무 ${CLOSURES_2027_2028.length}일  [${APPLY ? 'APPLY(쓰기)' : 'DRY-RUN'}]\n`);
    const errs = validateClosures();
    if (errs.length) { console.error('❌ 날짜 검증 실패:\n  ' + errs.join('\n  ')); process.exit(1); }

    if (!SVC) {
        if (APPLY) { console.error('❌ --apply 에는 --service-account=<path> 또는 GOOGLE_APPLICATION_CREDENTIALS 가 필요합니다.'); process.exit(1); }
        console.log('  (서비스 계정 없음 — DB 를 읽지 않고 계획만 출력. 기존 지정과의 충돌은 확인하지 못함)\n');
        for (const p of planSeed({})) console.log(`  ${p.date}  ${describe(p)}`);
        console.log('\n✅ dry-run: 아무것도 쓰지 않았습니다. 실제 반영은 --service-account=... --apply');
        return;
    }

    const svc = JSON.parse(await readFile(SVC, 'utf-8'));
    if (svc.project_id !== ALLOWED_PROJECT) {
        console.error(`❌ 서비스 계정 프로젝트(${svc.project_id})가 대상(${ALLOWED_PROJECT})과 다릅니다. 다른 프로젝트면 --project=${svc.project_id} 를 명시하세요.`);
        process.exit(1);
    }
    const { default: admin } = await import('firebase-admin');
    admin.initializeApp({ credential: admin.credential.cert(svc), projectId: svc.project_id });
    const db = admin.firestore();
    const col = db.collection('clinicSchedule');
    console.log(`🚀 Firebase project: ${svc.project_id}\n`);

    const existing = {};
    for (const c of CLOSURES_2027_2028) {
        const snap = await col.doc(c.date).get();
        existing[c.date] = snap.exists ? snap.data() : undefined;
    }
    const plan = planSeed(existing);
    for (const p of plan) console.log(`  ${p.date}  ${describe(p)}`);

    const conflicts = plan.filter(p => p.action === 'skip-conflict');
    const todo = plan.filter(p => p.action === 'create' || p.action === 'merge');

    if (!APPLY) {
        console.log(`\n✅ dry-run: 쓸 문서 ${todo.length}건 · 그대로 ${plan.length - todo.length - conflicts.length}건 · 충돌로 건너뜀 ${conflicts.length}건. 아무것도 쓰지 않았습니다.`);
        if (todo.length) console.log('   실제 반영: 같은 명령에 --apply 추가');
        return;
    }

    let written = 0;
    const lateSkips = [];
    for (const p of todo) {
        // 계획과 쓰기 사이에 누가 바꿨을 수 있으니 트랜잭션 안에서 다시 판정한다
        await db.runTransaction(async tx => {
            const ref = col.doc(p.date);
            const snap = await tx.get(ref);
            const again = planSeed({ [p.date]: snap.exists ? snap.data() : undefined },
                CLOSURES_2027_2028.filter(c => c.date === p.date))[0];
            if (again.action !== 'create' && again.action !== 'merge') { lateSkips.push(again); return; }
            tx.set(ref, again.write, { merge: true });
            written++;
        });
    }
    console.log(`\n✅ 완료 — 씀 ${written}건 · 이미 자체휴무 ${plan.filter(p => p.action === 'skip-same').length}건 · 충돌로 건너뜀 ${conflicts.length + lateSkips.filter(x => x.action === 'skip-conflict').length}건`);
    const allConf = [...conflicts, ...lateSkips.filter(x => x.action === 'skip-conflict')];
    if (allConf.length) {
        console.log('\n⚠ 건너뛴 날짜 (관리자가 통합앱 공지 달력에서 직접 확인·지정 필요):');
        for (const p of allConf) console.log(`  · ${p.date} — ${describe(p)}`);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch(e => { console.error('❌', e?.message || e); process.exit(1); });
}
