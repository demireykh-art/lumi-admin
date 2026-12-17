/**
 * Firestore 보안 규칙 에뮬레이터 테스트 — 💰 시술준비 원가 (treatmentCosts, 2026-12-17)
 *   · 관리자 계정(clinic.lumi@gmail.com)만 읽기·쓰기. 다른 직원·원장급·비로그인은 거부.
 *   · 준비방법(treatmentProtocols)은 그대로 직원 전원.
 * 실행: firebase emulators:exec --only firestore --project lumiclinic-c1a95-test "node test/rules/treatcost.rules.test.mjs"
 */
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { setLogLevel, doc, setDoc, getDoc, getDocs, collection, deleteDoc } from 'firebase/firestore';

setLogLevel('error');
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf-8');
const testEnv = await initializeTestEnvironment({ projectId: 'lumiclinic-c1a95-test', firestore: { rules: RULES, host: '127.0.0.1', port: 8080 } });
await testEnv.clearFirestore();

const ADMIN = 'clinic.lumi@gmail.com', STAFF = 'kim@lumi.local', HIGH = 'ceo@lumiclinic.co.kr';
await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'settings/adminHigh'), { emails: [HIGH] });
    await setDoc(doc(db, 'treatmentCosts/tp_x'), { costItems: [{ name: '듀오덤', qty: 1, unitPrice: 1780 }], costTotal: 1780 });
});
const ctxOf = (email) => testEnv.authenticatedContext(email.replace(/\W/g, '_'), { email }).firestore();
const anon = testEnv.unauthenticatedContext().firestore();
const dbAdmin = ctxOf(ADMIN), dbStaff = ctxOf(STAFF), dbHigh = ctxOf(HIGH);
const row = { costItems: [{ name: '장갑 S', qty: 0.5, unitPrice: 73 }], costTotal: 37 };

const results = [];
const T = async (name, fn) => {
    try { await fn(); results.push({ name, pass: true }); console.log(`  ✅ ${name}`); }
    catch (e) { results.push({ name, pass: false, err: e.message }); console.log(`  ❌ ${name}\n     ${e.message}`); }
};
console.log('\n📜 Firestore Rules — 시술준비 원가 (treatmentCosts)\n');
await T('1) 관리자(clinic.lumi) 읽기·쓰기·삭제 → 허용', async () => {
    await assertSucceeds(getDocs(collection(dbAdmin, 'treatmentCosts')));
    await assertSucceeds(setDoc(doc(dbAdmin, 'treatmentCosts/tp_y'), row));
    await assertSucceeds(deleteDoc(doc(dbAdmin, 'treatmentCosts/tp_y')));
});
await T('3) 일반 직원 읽기·쓰기 → 거부', async () => {
    await assertFails(getDoc(doc(dbStaff, 'treatmentCosts/tp_x')));
    await assertFails(getDocs(collection(dbStaff, 'treatmentCosts')));
    await assertFails(setDoc(doc(dbStaff, 'treatmentCosts/tp_z'), row));
});
await T('4) 원장급(adminHigh) 다른 계정도 → 거부', async () => {
    await assertFails(getDoc(doc(dbHigh, 'treatmentCosts/tp_x')));
    await assertFails(setDoc(doc(dbHigh, 'treatmentCosts/tp_z'), row));
});
await T('5) 비로그인 → 거부', async () => {
    await assertFails(getDoc(doc(anon, 'treatmentCosts/tp_x')));
});
await T('6) 준비방법(treatmentProtocols)은 직원도 읽기·쓰기 → 허용', async () => {
    await assertSucceeds(setDoc(doc(dbStaff, 'treatmentProtocols/tp_x'), { protocol: '마취크림 30분' }));
    await assertSucceeds(getDoc(doc(dbStaff, 'treatmentProtocols/tp_x')));
});
await T('6) 주사제 믹스: 직원 읽기 허용 · 쓰기 거부, 관리자 쓰기 허용', async () => {
    await testEnv.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'injectionMixes/m1'), { name: '마취믹스' }); });
    await assertSucceeds(getDoc(doc(dbStaff, 'injectionMixes/m1')));
    await assertFails(setDoc(doc(dbStaff, 'injectionMixes/m2'), { name: 'x' }));
    await assertFails(deleteDoc(doc(dbStaff, 'injectionMixes/m1')));
    await assertSucceeds(setDoc(doc(dbAdmin, 'injectionMixes/m2'), { name: 'x' }));
});
const pass = results.filter(r => r.pass).length, fail = results.length - pass;
console.log('\n' + '='.repeat(60));
console.log(`총 ${results.length} · 통과 ${pass} · 실패 ${fail}`);
if (fail) process.exitCode = 1; else console.log('✅ 모든 원가 규칙 테스트 통과');
await testEnv.cleanup();
