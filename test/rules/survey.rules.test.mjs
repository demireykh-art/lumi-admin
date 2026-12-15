/**
 * Firestore 보안 규칙 에뮬레이터 테스트 — 📝 만족도 설문 (2026-12-15)
 *
 * 확인하는 것
 *   · 환자(비로그인)가 정상 응답을 남길 수 있는가  ← 이게 깨지면 QR 설문이 전부 실패한다
 *   · 형식이 어긋난 응답(점수 범위·타입·재방문 값·코멘트 길이·개인정보 필드)은 거부되는가
 *   · 원본 응답은 직원도 고치거나 지울 수 없는가(불변)
 *   · 응답 목록·매칭 정보는 직원만 읽고 쓸 수 있는가
 *
 * 실행 (터미널 두 개 대신 한 줄로):
 *   firebase emulators:exec --only firestore --project lumiclinic-c1a95-test "node test/rules/survey.rules.test.mjs"
 *   (사전: npm i -g firebase-tools · Java · cd test/rules && npm install)
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { setLogLevel, doc, setDoc, getDoc, updateDoc, deleteDoc, collection, addDoc, serverTimestamp, getDocs } from 'firebase/firestore';

setLogLevel('error');

const PROJECT_ID = 'lumiclinic-c1a95-test';
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf-8');

const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: RULES, host: '127.0.0.1', port: 8080 }
});

// 설문 페이지(survey.html)가 만드는 것과 같은 모양 (createdAt = serverTimestamp)
const valid = (over = {}) => Object.assign({
    version: 2,
    satisfaction: 5,
    skill: 4,
    revisit: 'yes',
    createdAt: serverTimestamp()
}, over);

const anon = testEnv.unauthenticatedContext().firestore();
const staff = testEnv.authenticatedContext('staff-uid', { email: 'staff@lumiclinic.co.kr' }).firestore();

const results = [];
const T = async (name, fn) => {
    try { await fn(); results.push({ name, pass: true }); console.log(`  ✅ ${name}`); }
    catch (e) { results.push({ name, pass: false, err: e.message }); console.log(`  ❌ ${name}\n     ${e.message}`); }
};

console.log('\n📜 Firestore Rules — 만족도 설문\n');
console.log('[환자 제출 — 비로그인]');

await T('1) 정상 응답 create → 허용 (코멘트 없음)', async () => {
    await assertSucceeds(addDoc(collection(anon, 'surveys'), valid()));
});

await T('2) 정상 응답 create → 허용 (코멘트 200자)', async () => {
    await assertSucceeds(addDoc(collection(anon, 'surveys'), valid({ comment: '가'.repeat(200) })));
});

await T('3) 비로그인은 응답 목록을 읽을 수 없다 → 거부', async () => {
    await assertFails(getDocs(collection(anon, 'surveys')));
});

console.log('\n[형식 검증 — 잘못된 응답은 저장되지 않는다]');

await T('4) version 1(이전 문항) create → 거부', async () => {
    await assertFails(addDoc(collection(anon, 'surveys'), valid({ version: 1 })));
});

await T('5) satisfaction 6 → 거부 / 0 → 거부 / 3.5(실수) → 거부', async () => {
    await assertFails(addDoc(collection(anon, 'surveys'), valid({ satisfaction: 6 })));
    await assertFails(addDoc(collection(anon, 'surveys'), valid({ satisfaction: 0 })));
    await assertFails(addDoc(collection(anon, 'surveys'), valid({ satisfaction: 3.5 })));
});

await T('6) skill 이 문자열("5") → 거부', async () => {
    await assertFails(addDoc(collection(anon, 'surveys'), valid({ skill: '5' })));
});

await T('7) revisit 이 정해진 세 값이 아님("good") → 거부', async () => {
    await assertFails(addDoc(collection(anon, 'surveys'), valid({ revisit: 'good' })));
});

await T('8) comment 201자 → 거부', async () => {
    await assertFails(addDoc(collection(anon, 'surveys'), valid({ comment: '가'.repeat(201) })));
});

await T('9) 개인정보 필드(name·phone·chartNo)를 끼워 넣으면 → 거부 (무기명 원칙)', async () => {
    await assertFails(addDoc(collection(anon, 'surveys'), valid({ name: '홍길동' })));
    await assertFails(addDoc(collection(anon, 'surveys'), valid({ phone: '010-0000-0000' })));
    await assertFails(addDoc(collection(anon, 'surveys'), valid({ chartNo: '1234' })));
});

await T('10) createdAt 이 없거나 서버 시각이 아니면 → 거부', async () => {
    const noStamp = valid();
    delete noStamp.createdAt;
    await assertFails(addDoc(collection(anon, 'surveys'), noStamp));
    await assertFails(addDoc(collection(anon, 'surveys'), valid({ createdAt: new Date('2026-12-15T00:00:00Z') })));
});

await T('11) 필수 문항(skill) 누락 → 거부', async () => {
    const missing = valid();
    delete missing.skill;
    await assertFails(addDoc(collection(anon, 'surveys'), missing));
});

console.log('\n[원본 불변 · 직원 권한]');

await T('12) 직원이 응답 목록·문서를 읽는다 → 허용', async () => {
    await assertSucceeds(getDocs(collection(staff, 'surveys')));
});

await T('13) 직원도 원본 응답을 고칠 수 없다 → 거부 (update)', async () => {
    await testEnv.withSecurityRulesDisabled(async ctx => {
        await setDoc(doc(ctx.firestore(), 'surveys', 'seeded'), {
            version: 2, satisfaction: 5, skill: 5, revisit: 'yes', createdAt: new Date()
        });
    });
    await assertFails(updateDoc(doc(staff, 'surveys', 'seeded'), { satisfaction: 1 }));
});

await T('14) 직원도 원본 응답을 지울 수 없다 → 거부 (delete)', async () => {
    await assertFails(deleteDoc(doc(staff, 'surveys', 'seeded')));
});

await T('15) 비로그인이 원본 응답을 읽거나 고칠 수 없다 → 거부', async () => {
    await assertFails(getDoc(doc(anon, 'surveys', 'seeded')));
    await assertFails(updateDoc(doc(anon, 'surveys', 'seeded'), { satisfaction: 1 }));
});

console.log('\n[매칭 정보 surveyLinks — 직원 전용]');

await T('16) 직원이 매칭(이름·차트번호·메모) 저장·조회 → 허용', async () => {
    await assertSucceeds(setDoc(doc(staff, 'surveyLinks', 'seeded'), {
        name: '김하나', chartNo: '11111', memo: '압 조절 요청',
        surveyCreatedAt: new Date(), updatedAt: serverTimestamp(), updatedBy: 'staff@lumiclinic.co.kr'
    }, { merge: true }));
    await assertSucceeds(getDoc(doc(staff, 'surveyLinks', 'seeded')));
});

await T('17) 비로그인은 매칭 정보를 읽거나 쓸 수 없다 → 거부', async () => {
    await assertFails(getDoc(doc(anon, 'surveyLinks', 'seeded')));
    await assertFails(setDoc(doc(anon, 'surveyLinks', 'seeded'), { name: 'x', chartNo: '1' }));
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
    console.log('✅ 모든 설문 규칙 테스트 통과');
}
await testEnv.cleanup();
