/**
 * Firestore 보안 규칙 에뮬레이터 테스트 — 수가표2
 *
 * 지시서 Section 5 요구 4개 케이스:
 *   1) 비로그인 사용자가 fee_items 읽기 → 거부
 *   2) view만 있는 계정(=editor/publisher 아님)이 가격 수정 → 거부
 *   3) editor 계정이 fee_public 쓰기 → 거부
 *   4) 누구든 fee_audit 수정·삭제 → 거부
 *
 * 실행:
 *   1. Firebase CLI 설치:  npm i -g firebase-tools
 *   2. 이 디렉터리에서:    npm install
 *   3. 에뮬레이터 기동:    firebase emulators:start --only firestore
 *   4. 다른 터미널에서:    npm test
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { setLogLevel } from 'firebase/firestore';

setLogLevel('error');

const PROJECT_ID = 'lumiclinic-c1a95-test';
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf-8');

const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
        rules: RULES,
        host: '127.0.0.1',
        port: 8080,
    },
});

// ─── 시드: fee_access/main 등록 ───────────────────────────────
// alice@ = editor, bob@ = publisher, carol@ = 로그인만 (권한 없음)
await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await db.collection('fee_access').doc('main').set({
        editors: ['alice@lumi.test'],
        publishers: ['bob@lumi.test'],
    });
    // 2026-12-16 ~ signedIn() 은 직원 명단(settings/employees)에 있어야 통과 — 테스트 계정 등록
    await db.collection('settings').doc('employees').set({
        // high@ = adminHigh 전용 관리자(연차·진료일정 잠금 테스트) — 관리자도 직원 명단에 있어야 signedIn() 통과(#255)
        emails: ['alice@lumi.test', 'bob@lumi.test', 'carol@lumi.test', 'owner@lumi.test', 'high@lumi.test'],
    });
    await db.collection('settings').doc('bizAdmins').set({
        emails: ['owner@lumi.test'],
    });
    // 감사 로그 update/delete 테스트를 위한 사전 문서
    await db.collection('fee_audit').doc('seed1').set({
        itemId: 'P001', field: 'priceRegular', before: 40000, after: 45000,
        uid: 'seed', email: 'seed@x', action: 'update', at: new Date(),
    });
    // 가격 수정 테스트를 위한 사전 fee_items 문서
    await db.collection('fee_items').doc('P001').set({
        id: 'P001', homeCategory: 'botox', name: '보톡스', priceRegular: 40000,
        showOnPrice: true, showOnEvent: false, sortOrder: 1, archived: false,
    });
});

// ─── 컨텍스트 헬퍼 ─────────────────────────────────────────────
const anon        = testEnv.unauthenticatedContext().firestore();
const alice       = testEnv.authenticatedContext('alice-uid',  { email: 'alice@lumi.test' }).firestore();  // editor
const bob         = testEnv.authenticatedContext('bob-uid',    { email: 'bob@lumi.test' }).firestore();    // publisher
const carol       = testEnv.authenticatedContext('carol-uid',  { email: 'carol@lumi.test' }).firestore(); // signedIn only
const owner       = testEnv.authenticatedContext('owner-uid',  { email: 'owner@lumi.test' }).firestore(); // bizAdmins

// ─── 실행 ──────────────────────────────────────────────────────
const results = [];
const T = async (name, fn) => {
    try { await fn(); results.push({ name, pass: true }); console.log(`  ✅ ${name}`); }
    catch (e) { results.push({ name, pass: false, err: e.message }); console.log(`  ❌ ${name}\n     ${e.message}`); }
};

console.log('\n📜 Firestore Rules — 수가표2 에뮬레이터 테스트\n');

// ── 지시서 요구 4건 ──
console.log('[지시서 Section 5 요구 케이스]');

await T('1) 비로그인이 fee_items 읽기 → 거부', async () => {
    await assertFails(anon.collection('fee_items').doc('P001').get());
});

await T('2) 편집·게시 권한 없는 로그인 계정(carol)이 fee_items 쓰기 → 거부', async () => {
    await assertFails(
        carol.collection('fee_items').doc('P001').update({ priceRegular: 999999 })
    );
});

await T('3) editor(alice)가 fee_public 쓰기 → 거부 (Cloud Function만 쓸 수 있음)', async () => {
    await assertFails(
        alice.collection('fee_public').doc('current').set({ items: [] })
    );
});

await T('4a) 누구든 fee_audit update → 거부 (editor alice)', async () => {
    await assertFails(
        alice.collection('fee_audit').doc('seed1').update({ after: 999999 })
    );
});
await T('4b) 누구든 fee_audit delete → 거부 (editor alice)', async () => {
    await assertFails(alice.collection('fee_audit').doc('seed1').delete());
});
await T('4c) 관리자(owner)도 fee_audit update → 거부', async () => {
    await assertFails(
        owner.collection('fee_audit').doc('seed1').update({ after: 999999 })
    );
});

// ── 추가 검증 ──
console.log('\n[추가 검증 — 정상 경로가 열려 있는가]');

await T('editor(alice)가 fee_items read → 허용', async () => {
    await assertSucceeds(alice.collection('fee_items').doc('P001').get());
});
await T('editor(alice)가 fee_items update → 허용', async () => {
    await assertSucceeds(
        alice.collection('fee_items').doc('P001').update({ priceRegular: 45000 })
    );
});
await T('editor(alice)가 fee_audit create → 허용', async () => {
    await assertSucceeds(alice.collection('fee_audit').add({
        itemId: 'P001', field: 'priceRegular', before: 40000, after: 45000,
        uid: 'alice-uid', email: 'alice@lumi.test', action: 'update', at: new Date(),
    }));
});
await T('publisher(bob)가 fee_settings write → 허용', async () => {
    await assertSucceeds(
        bob.collection('fee_settings').doc('main').set({ eventPriceDisplay: 'strike_regular' }, { merge: true })
    );
});
await T('editor(alice)가 fee_settings write → 거부 (publisher 전용)', async () => {
    await assertFails(
        alice.collection('fee_settings').doc('main').set({ eventPriceDisplay: 'event_only' }, { merge: true })
    );
});
await T('비로그인이 fee_public/current read → 허용 (홈페이지 소비)', async () => {
    // 먼저 시드 필요
    await testEnv.withSecurityRulesDisabled(async ctx => {
        await ctx.firestore().collection('fee_public').doc('current').set({ items: [], categories: [] });
    });
    await assertSucceeds(anon.collection('fee_public').doc('current').get());
});
await T('editor(alice)가 fee_access write → 거부 (bizAdmins 전용)', async () => {
    await assertFails(
        alice.collection('fee_access').doc('main').update({ editors: ['hack@x'] })
    );
});
await T('owner(bizAdmins)가 fee_access write → 허용', async () => {
    await assertSucceeds(
        owner.collection('fee_access').doc('main').set(
            { editors: ['alice@lumi.test', 'new@lumi.test'], publishers: ['bob@lumi.test'] }, { merge: true }
        )
    );
});

// ══════════════════════════════════════════════════════════════
//  🏥 진료일정(clinicSchedule) · 직원 연차 필드 — 관리자 전용 잠금
//   관리자 = settings/bizAdmins(owner@) ∪ settings/adminHigh(high@). carol@ = 일반 직원.
// ══════════════════════════════════════════════════════════════
const high = testEnv.authenticatedContext('high-uid', { email: 'high@lumi.test' }).firestore(); // adminHigh 만
await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await db.collection('settings').doc('adminHigh').set({ emails: ['high@lumi.test'] });
    await db.collection('clinicSchedule').doc('2027-05-04').set({ date: '2027-05-04', type: 'closed', label: '자체휴무' });
    await db.collection('employees').doc('carol').set({
        name: '캐롤', email: 'carol@lumi.test', joinDate: '2024-03-01', status: 'active',
        annualLeave: 15, annualLeaveByCycle: { 2: 15 }, usedLeave: 0, mustChangePassword: true,
    });
});

console.log('\n[clinicSchedule — 직원은 읽기만, 관리자만 지정·해제]');
await T('일반 직원(carol) clinicSchedule read → 허용', async () => {
    await assertSucceeds(carol.collection('clinicSchedule').doc('2027-05-04').get());
    await assertSucceeds(carol.collection('clinicSchedule').get());
});
await T('비로그인 clinicSchedule read → 거부', async () => {
    await assertFails(anon.collection('clinicSchedule').doc('2027-05-04').get());
});
await T('일반 직원(carol) clinicSchedule create → 거부', async () => {
    await assertFails(carol.collection('clinicSchedule').doc('2027-09-13').set({ date: '2027-09-13', type: 'closed', label: '자체휴무' }));
});
await T('일반 직원(carol) clinicSchedule update(라벨만 merge) → 거부', async () => {
    await assertFails(carol.collection('clinicSchedule').doc('2027-05-04').set({ label: '바꿈' }, { merge: true }));
});
await T('일반 직원(carol) clinicSchedule update(type 변경) → 거부', async () => {
    await assertFails(carol.collection('clinicSchedule').doc('2027-05-04').update({ type: 'open' }));
});
await T('일반 직원(carol) clinicSchedule delete → 거부', async () => {
    await assertFails(carol.collection('clinicSchedule').doc('2027-05-04').delete());
});
await T('bizAdmins(owner) clinicSchedule create·update·delete → 허용', async () => {
    const ref = owner.collection('clinicSchedule').doc('2027-09-13');
    await assertSucceeds(ref.set({ date: '2027-09-13', type: 'closed', label: '자체휴무' }, { merge: true }));
    await assertSucceeds(ref.set({ label: '추석 연휴 전날' }, { merge: true }));
    await assertSucceeds(ref.delete());
});
await T('adminHigh(high, bizAdmins 아님) clinicSchedule create·update·delete → 허용', async () => {
    const ref = high.collection('clinicSchedule').doc('2028-01-29');
    await assertSucceeds(ref.set({ date: '2028-01-29', type: 'closed', label: '자체휴무' }, { merge: true }));
    await assertSucceeds(ref.update({ label: '설 연휴 다음날' }));
    await assertSucceeds(ref.delete());
});

console.log('\n[employees 연차 필드 — annualLeave · annualLeaveByCycle · usedLeave 관리자 전용]');
await T('일반 직원(carol) employees read → 허용', async () => {
    await assertSucceeds(carol.collection('employees').doc('carol').get());
});
await T('일반 직원(carol) 본인 mustChangePassword:false update → 허용 (비밀번호 변경 후 플래그 해제)', async () => {
    await assertSucceeds(carol.collection('employees').doc('carol').update({ mustChangePassword: false }));
});
await T('일반 직원(carol) 연차 무관 필드(chartRole·updatedAt) update → 허용', async () => {
    await assertSucceeds(carol.collection('employees').doc('carol').update({ chartRole: 'nurse', updatedAt: '2026-12-16T00:00:00Z' }));
});
await T('일반 직원(carol) annualLeave update → 거부', async () => {
    await assertFails(carol.collection('employees').doc('carol').update({ annualLeave: 25 }));
});
await T('일반 직원(carol) annualLeaveByCycle merge update → 거부', async () => {
    await assertFails(carol.collection('employees').doc('carol').set({ annualLeaveByCycle: { 2: 25 } }, { merge: true }));
});
await T('일반 직원(carol) usedLeave update → 거부', async () => {
    await assertFails(carol.collection('employees').doc('carol').update({ usedLeave: 5, mustChangePassword: false }));
});
await T('일반 직원(carol) 연차 필드 삭제(FieldValue.delete 상당) → 거부', async () => {
    await assertFails(carol.collection('employees').doc('carol').set({
        name: '캐롤', email: 'carol@lumi.test', joinDate: '2024-03-01', status: 'active', mustChangePassword: false,
    }));
});
await T('일반 직원(carol) 같은 값으로 다시 쓰기(변경 없음) → 허용', async () => {
    await assertSucceeds(carol.collection('employees').doc('carol').set({ usedLeave: 0, name: '캐롤' }, { merge: true }));
});
await T('일반 직원(carol) employees create(연차 필드 포함) → 거부', async () => {
    await assertFails(carol.collection('employees').doc('x1').set({ name: 'x', annualLeave: 30 }));
});
await T('일반 직원(carol) employees create(연차 필드 없음) → 허용', async () => {
    await assertSucceeds(carol.collection('employees').doc('x2').set({ name: 'x', status: 'active' }));
});
await T('일반 직원(carol) employees delete → 거부 (삭제 후 재생성으로 연차 초기화 우회 방지)', async () => {
    await assertFails(carol.collection('employees').doc('carol').delete());
});
await T('bizAdmins(owner) 연차 필드 update · employees delete → 허용', async () => {
    await assertSucceeds(owner.collection('employees').doc('carol').set(
        { annualLeave: null, annualLeaveByCycle: { 2: 16 }, usedLeave: 1 }, { merge: true }));
    await assertSucceeds(owner.collection('employees').doc('x2').delete());
});
await T('adminHigh(high) 연차 필드 update · create(연차 포함) → 허용', async () => {
    await assertSucceeds(high.collection('employees').doc('carol').update({ annualLeaveByCycle: { 2: 17 }, usedLeave: 2 }));
    await assertSucceeds(high.collection('employees').doc('x3').set({ name: 'y', annualLeaveByCycle: { 0: 8 }, usedLeave: 0 }));
});

// ─── 리포트 ───────────────────────────────────────────────────
await testEnv.cleanup();

const fail = results.filter(r => !r.pass);
console.log(`\n${'='.repeat(60)}`);
console.log(`총 ${results.length} · 통과 ${results.length - fail.length} · 실패 ${fail.length}`);
if (fail.length) {
    console.log('\n실패한 케이스:');
    for (const r of fail) console.log(`  · ${r.name}: ${r.err}`);
    process.exit(1);
}
console.log('✅ 모든 규칙 테스트 통과');
process.exit(0);
