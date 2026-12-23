#!/usr/bin/env node
/**
 * 🧑‍💼 업무용 공용계정 생성 — nurse@ · skin@ · dr1@ · ct1@ (Firebase Auth 전용, 메일함 없음 · 2026-12-23 원장님 22:51)
 *
 * 역할표 원본: ../role-accounts.js (desk@ 는 기존 계정 — Auth 는 건드리지 않고 목록만 확인)
 *
 * 사용법 (저장소 루트 또는 scripts/ 에서, 의존성 firebase-admin):
 *   node scripts/provision-role-accounts.mjs                                      # 기본 = dry-run, DB·Auth 접속 없이 계획만
 *   node scripts/provision-role-accounts.mjs --service-account=~/lumi-svc.json    # dry-run + 현재 Auth·목록 '읽기'만 해서 비교
 *   node scripts/provision-role-accounts.mjs --service-account=~/lumi-svc.json --apply   # 실제 생성 (비밀번호 4개를 순서대로 에코 없이 입력)
 *   비밀번호를 환경변수로 줄 수도 있다: PW_NURSE · PW_SKIN · PW_DR1 · PW_CT1 (셸 기록에 남지 않게 주의)
 *
 * 쓰기 정책 (멱등)
 *   · Auth: 이미 있는 이메일은 skip — 비밀번호·표시명 모두 바꾸지 않는다. 없는 것만 createUser({email, password, displayName, emailVerified:false}).
 *   · Firestore: settings/staff.emails 에 5개(없는 것만 arrayUnion), settings/crmAccess.emails 에 desk@·ct1@(없는 것만). 기존 항목은 지우지 않는다.
 *   · bizAdmins·adminHigh·dailySales·snsAccess 는 절대 쓰지 않는다(코드에 그 경로가 없다 + 테스트가 확인).
 *   · 비밀번호는 기본값이 없고, 화면·로그·파일 어디에도 출력하지 않는다. 입력 확인(두 번)만 한다.
 *   · 서비스 계정 project_id 가 lumiclinic-c1a95 가 아니면 중단. 키 파일은 저장소에 두지 않는다.
 */
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import os from 'node:os';

const require = createRequire(import.meta.url);
const RA = require('../role-accounts.js');

export const EXPECTED_PROJECT = 'lumiclinic-c1a95';
export const WRITE_LISTS = ['staff', 'crmAccess'];

export function parseArgs(argv) {
    const out = {};
    for (const a of argv) {
        const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
        if (m) out[m[1]] = m[2] === undefined ? true : m[2];
    }
    return out;
}

export function describePlan(plan) {
    const L = [];
    L.push('[Firebase Auth]');
    for (const a of plan.auth) L.push(`  ${a.email.padEnd(28)} ${a.action === 'create' ? '＋ 새로 만듦' : '= 이미 있음(skip, 비밀번호 안 바꿈)'} · 표시명 ${a.displayName}`);
    for (const name of WRITE_LISTS) {
        const l = plan.lists[name];
        L.push(`[settings/${name}.emails] 추가 ${l.add.length ? l.add.join(', ') : '없음'} · 유지 ${l.keep.length}`);
    }
    const s = plan.summary;
    L.push(`  요약: created ${s.create} · skipped(existing) ${s.skipped} · staff 추가 ${s.staffAdd} · crmAccess 추가 ${s.crmAdd}`);
    return L.join('\n');
}

/** 에코 없는 입력 (TTY) */
function askHidden(question) {
    return new Promise((resolve, reject) => {
        const stdin = process.stdin;
        if (!stdin.isTTY) return reject(new Error('NO_TTY — 터미널에서 실행하거나 PW_* 환경변수를 쓰세요.'));
        process.stdout.write(question);
        stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
        let buf = '';
        const onData = (ch) => {
            for (const c of ch) {
                if (c === '\r' || c === '\n') { stdin.setRawMode(false); stdin.pause(); stdin.removeListener('data', onData); process.stdout.write('\n'); return resolve(buf); }
                if (c === '\u0003') { stdin.setRawMode(false); process.stdout.write('\n'); process.exit(130); }
                if (c === '\u007f' || c === '\b') buf = buf.slice(0, -1); else buf += c;
            }
        };
        stdin.on('data', onData);
    });
}

async function getPassword(email) {
    const envKey = 'PW_' + email.split('@')[0].toUpperCase();
    if (process.env[envKey]) {
        const err = RA.validatePassword(process.env[envKey], email);
        if (err) throw new Error(`${envKey} 형식 오류: ${err}`);
        return process.env[envKey];
    }
    for (let i = 0; i < 3; i++) {
        const p1 = await askHidden(`  ${email} 비밀번호: `);
        const err = RA.validatePassword(p1, email);
        if (err) { console.log(`  ⚠ ${err} — 다시 입력하세요 (6자 이상·공백 없음·이메일과 다르게)`); continue; }
        const p2 = await askHidden('  한 번 더: ');
        if (p1 !== p2) { console.log('  ⚠ 두 입력이 다릅니다.'); continue; }
        return p1;
    }
    throw new Error(`${email} 비밀번호 입력 3회 실패 — 중단`);
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const APPLY = !!args.apply && !args['dry-run'];
    const SVC_RAW = args['service-account'] || process.env.GOOGLE_APPLICATION_CREDENTIALS || null;
    const SVC = SVC_RAW && typeof SVC_RAW === 'string' ? SVC_RAW.replace(/^~(?=\/)/, os.homedir()) : null;

    if (!SVC) {
        if (APPLY) { console.error('❌ --apply 에는 --service-account=<path> 가 필요합니다.'); process.exit(1); }
        console.log('🧪 dry-run (DB·Auth 접속 없음 — 모두 없다고 가정한 계획)\n');
        console.log(describePlan(RA.planProvision({})));
        return;
    }
    const svc = JSON.parse(await readFile(SVC, 'utf-8'));
    if (svc.project_id !== EXPECTED_PROJECT) { console.error(`❌ 서비스 계정 프로젝트(${svc.project_id})가 ${EXPECTED_PROJECT} 가 아닙니다 — 중단`); process.exit(1); }
    const { default: admin } = await import('firebase-admin');
    admin.initializeApp({ credential: admin.credential.cert(svc), projectId: svc.project_id });
    const auth = admin.auth(), db = admin.firestore();

    const read = async () => {
        const authEmails = [];
        for (const a of Object.values(RA.ACCOUNTS)) {
            const e = RA.emailOf(a.local);
            try { await auth.getUserByEmail(e); authEmails.push(e); } catch (err) { if (err?.code !== 'auth/user-not-found') throw err; }
        }
        const lists = {};
        for (const name of WRITE_LISTS) {
            const d = await db.collection('settings').doc(name).get();
            lists[name] = d.exists && Array.isArray(d.data().emails) ? d.data().emails : [];
        }
        return { authEmails, lists };
    };
    const plan = RA.planProvision(await read());
    console.log((APPLY ? '✍️  apply' : '🧪 dry-run (읽기만)') + ` — ${svc.project_id}\n`);
    console.log(describePlan(plan));
    if (!APPLY) { console.log('\n(쓰기 없음 — 실제 생성은 --apply)'); return; }

    let created = 0, skipped = 0;
    for (const a of plan.auth) {
        if (a.action !== 'create') { skipped++; continue; }
        const password = await getPassword(a.email);
        try {
            await auth.createUser({ email: a.email, password, displayName: a.displayName, emailVerified: false, disabled: false });
            created++; console.log(`  ✅ 생성 ${a.email} (${a.displayName})`);
        } catch (err) {
            if (err?.code === 'auth/email-already-exists') { skipped++; console.log(`  = 이미 있음 ${a.email}`); }
            else throw new Error(`${a.email} 생성 실패: ${err?.code || err?.message}`);
        }
    }
    for (const name of WRITE_LISTS) {
        const add = plan.lists[name].add;
        if (!add.length) continue;
        await db.collection('settings').doc(name).set({ emails: admin.firestore.FieldValue.arrayUnion(...add) }, { merge: true });
        console.log(`  ✅ settings/${name}.emails += ${add.join(', ')}`);
    }
    console.log(`\n완료: created ${created} · skipped(existing) ${skipped}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
    main().catch((e) => { console.error('❌', e?.message || e); process.exit(1); });
}
