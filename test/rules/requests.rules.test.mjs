/**
 * Firestore 보안 규칙 에뮬레이터 테스트 — 💡 요청사항 (staffRequests, 2026-12-17)
 *
 * 확인하는 것
 *   · 비로그인·외부 계정은 읽기·쓰기 불가
 *   · 직원은 자기 이름(byEmail = 토큰 이메일)으로만 작성, 본문 1~500자
 *   · 남의 글 본문은 못 고치고 완료 표시·메모만 가능
 *   · 삭제는 작성자 본인 또는 원장·실장(bizAdmins ∪ adminHigh)
 *
 * 실행:
 *   firebase emulators:exec --only firestore --project lumiclinic-c1a95-test "node test/rules/requests.rules.test.mjs"
 *   (사전: npm i -g firebase-tools · Java · cd test/rules && npm install)
 */

import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { setLogLevel, doc, setDoc, getDoc, updateDoc, deleteDoc, collection, addDoc, getDocs } from 'firebase/firestore';

setLogLevel('error');

const PROJECT_ID = 'lumiclinic-c1a95-test';
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf-8');

const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: RULES, host: '127.0.0.1', port: 8080 }
});

const A = 'kim@lumi.local';          // 직원 A (작성자)
const B = 'park@lumi.local';         // 직원 B
const HIGH = 'ceo@lumiclinic.co.kr'; // 원장 (adminHigh)
const BIZ = 'lee@lumi.local';        // 실장 (bizAdmins)
const OUT = 'stranger@gmail.com';    // 직원 명단에 없는 구글 계정

await testEnv.clearFirestore();
await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'settings/adminHigh'), { emails: [HIGH] });
    await setDoc(doc(db, 'settings/bizAdmins'), { emails: [BIZ] });
});

const ctxOf = (email) => testEnv.authenticatedContext(email.replace(/\W/g, '_'), { email }).firestore();
const anon = testEnv.unauthenticatedContext().firestore();
const dbA = ctxOf(A), dbB = ctxOf(B), dbHigh = ctxOf(HIGH), dbBiz = ctxOf(BIZ), dbOut = ctxOf(OUT);

const valid = (byEmail, over = {}) => Object.assign({
    text: '탕비실 종이컵 떨어졌어요',
    done: false,
    createdAt: new Date().toISOString(),
    createdBy: '김직원',
    byEmail
}, over);

// A 가 쓴 글을 규칙 없이 시드 (각 케이스가 서로 영향 없게 id 를 나눔)
async function seed(id, data = valid(A)) {
    await testEnv.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'staffRequests', id), data); });
}

const results = [];
const T = async (name, fn) => {
    try { await fn(); results.push({ name, pass: true }); console.log(`  ✅ ${name}`); }
    catch (e) { results.push({ name, pass: false, err: e.message }); console.log(`  ❌ ${name}\n     ${e.message}`); }
};

console.log('\n📜 Firestore Rules — 요청사항 (staffRequests)\n');
await seed('r0');

console.log('[비로그인 · 외부 계정]');
await T('1) 비로그인 읽기 → 거부', async () => {
    await assertFails(getDocs(collection(anon, 'staffRequests')));
    await assertFails(getDoc(doc(anon, 'staffRequests', 'r0')));
});
await T('2) 비로그인 작성 → 거부', async () => {
    await assertFails(addDoc(collection(anon, 'staffRequests'), valid(A)));
});
await T('3) 직원 명단에 없는 구글 계정 읽기·작성 → 거부', async () => {
    await assertFails(getDocs(collection(dbOut, 'staffRequests')));
    await assertFails(addDoc(collection(dbOut, 'staffRequests'), valid(OUT)));
});

console.log('\n[작성]');
await T('4) 직원 정상 작성 (1자 · 500자) → 허용, 목록 읽기 → 허용', async () => {
    await assertSucceeds(addDoc(collection(dbA, 'staffRequests'), valid(A, { text: '가' })));
    await assertSucceeds(addDoc(collection(dbA, 'staffRequests'), valid(A, { text: '가'.repeat(500) })));
    await assertSucceeds(getDocs(collection(dbB, 'staffRequests')));
});
await T('5) byEmail 을 남의 이메일로 위조 → 거부', async () => {
    await assertFails(addDoc(collection(dbA, 'staffRequests'), valid(B)));
});
await T('6) 빈 text · 501자 · 문자열 아님 → 거부', async () => {
    await assertFails(addDoc(collection(dbA, 'staffRequests'), valid(A, { text: '' })));
    await assertFails(addDoc(collection(dbA, 'staffRequests'), valid(A, { text: '가'.repeat(501) })));
    await assertFails(addDoc(collection(dbA, 'staffRequests'), valid(A, { text: 123 })));
});
await T('7) 완료 상태로 바로 작성 · 정해지지 않은 필드 → 거부', async () => {
    await assertFails(addDoc(collection(dbA, 'staffRequests'), valid(A, { done: true })));
    await assertFails(addDoc(collection(dbA, 'staffRequests'), valid(A, { priority: 'high' })));
});

console.log('\n[수정]');
await T('8) 작성자 본인 본문 수정 → 허용 / 빈 본문으로 수정 → 거부', async () => {
    await seed('r8');
    await assertSucceeds(updateDoc(doc(dbA, 'staffRequests', 'r8'), { text: '종이컵 2박스 부탁드려요' }));
    await assertFails(updateDoc(doc(dbA, 'staffRequests', 'r8'), { text: '' }));
});
await T('9) 작성자 본인도 byEmail·createdBy 는 못 바꿈 → 거부', async () => {
    await seed('r9');
    await assertFails(updateDoc(doc(dbA, 'staffRequests', 'r9'), { byEmail: B }));
    await assertFails(updateDoc(doc(dbA, 'staffRequests', 'r9'), { createdBy: '다른사람' }));
});
await T('10) 다른 직원이 남의 글 text 수정 → 거부', async () => {
    await seed('r10');
    await assertFails(updateDoc(doc(dbB, 'staffRequests', 'r10'), { text: '바꿔치기' }));
});
await T('11) 다른 직원이 done·doneAt·doneBy·note 만 변경 → 허용', async () => {
    await seed('r11');
    await assertSucceeds(updateDoc(doc(dbB, 'staffRequests', 'r11'),
        { done: true, doneAt: new Date().toISOString(), doneBy: '박직원', note: '' }));
    await assertSucceeds(updateDoc(doc(dbB, 'staffRequests', 'r11'), { done: false, doneAt: null, doneBy: null }));
});
await T('12) 원장(adminHigh)이 남의 글 완료 + 처리 메모 → 허용', async () => {
    await seed('r12');
    await assertSucceeds(updateDoc(doc(dbHigh, 'staffRequests', 'r12'),
        { done: true, doneAt: new Date().toISOString(), doneBy: '원장', note: '월요일 주문함' }));
});

console.log('\n[삭제]');
await T('13) 작성자 본인 삭제 → 허용', async () => {
    await seed('r13');
    await assertSucceeds(deleteDoc(doc(dbA, 'staffRequests', 'r13')));
});
await T('14) 다른 직원 삭제 → 거부', async () => {
    await seed('r14');
    await assertFails(deleteDoc(doc(dbB, 'staffRequests', 'r14')));
});
await T('15) 원장(adminHigh) 남의 글 삭제 → 허용', async () => {
    await seed('r15');
    await assertSucceeds(deleteDoc(doc(dbHigh, 'staffRequests', 'r15')));
});
await T('16) 실장(bizAdmins) 남의 글 삭제 → 허용', async () => {
    await seed('r16');
    await assertSucceeds(deleteDoc(doc(dbBiz, 'staffRequests', 'r16')));
});
await T('17) 비로그인 수정·삭제 → 거부', async () => {
    await seed('r17');
    await assertFails(updateDoc(doc(anon, 'staffRequests', 'r17'), { done: true }));
    await assertFails(deleteDoc(doc(anon, 'staffRequests', 'r17')));
});

const pass = results.filter(r => r.pass).length;
const fail = results.length - pass;
console.log('\n' + '='.repeat(60));
console.log(`총 ${results.length} · 통과 ${pass} · 실패 ${fail}`);
if (fail) {
    console.log('❌ 실패한 케이스:');
    results.filter(r => !r.pass).forEach(r => console.log('  - ' + r.name + ' :: ' + r.err));
    process.exitCode = 1;
} else {
    console.log('✅ 모든 요청사항 규칙 테스트 통과');
}
await testEnv.cleanup();
