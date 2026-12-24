/**
 * Firestore 보안 규칙 에뮬레이터 테스트 — 📦 treatmentSets (수가표 내부 오더 · 2026-12-24)
 *   · 로그인 직원은 읽기만, 클라이언트 쓰기(create·update·delete)는 모두 거부 (쓰기는 Admin SDK 동기화만)
 *   · 비로그인은 읽기도 거부 · 동기화 상태 문서(treatmentSetsSync)는 클라이언트 접근 없음
 * 실행:
 *   firebase emulators:exec --only firestore --project lumiclinic-c1a95-test "node test/rules/treatment-sets.rules.test.mjs"
 */
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { setLogLevel, doc, setDoc, getDoc, updateDoc, deleteDoc, collection, getDocs, query, where } from 'firebase/firestore';

setLogLevel('error');
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf-8');
const testEnv = await initializeTestEnvironment({ projectId: 'lumiclinic-c1a95-test', firestore: { rules: RULES, host: '127.0.0.1', port: 8080 } });
const anon = testEnv.unauthenticatedContext().firestore();
const staff = testEnv.authenticatedContext('staff-uid', { email: 'staff@lumiclinic.co.kr' }).firestore();
const sample = { cat: '가짜 분류', name: '가짜 시술', range: '1회', label: '가짜 시술 1회', price: 10000, active: true, hash: 'x' };

await testEnv.withSecurityRulesDisabled(async ctx => {
  await setDoc(doc(ctx.firestore(), 'treatmentSets', 'ts_0000000001'), sample);
  await setDoc(doc(ctx.firestore(), 'treatmentSetsSync', 'state'), { version: 'v1', count: 1 });
});

const results = [];
const T = async (name, fn) => {
  try { await fn(); results.push(true); console.log(`  ✅ ${name}`); }
  catch (e) { results.push(false); console.log(`  ❌ ${name}\n     ${e.message}`); }
};
console.log('\n📜 Firestore Rules — 📦 treatmentSets\n');
await T('1) 직원 get · active 목록 → 허용, 클라이언트 쓰기 전부 거부 · 비로그인 거부', async () => {
  await assertSucceeds(getDoc(doc(staff, 'treatmentSets', 'ts_0000000001')));
  await assertSucceeds(getDocs(query(collection(staff, 'treatmentSets'), where('active', '==', true))));
  await assertFails(setDoc(doc(staff, 'treatmentSets', 'ts_0000000002'), sample));
  await assertFails(updateDoc(doc(staff, 'treatmentSets', 'ts_0000000001'), { price: 1 }));
  await assertFails(deleteDoc(doc(staff, 'treatmentSets', 'ts_0000000001')));
  await assertFails(getDoc(doc(anon, 'treatmentSets', 'ts_0000000001')));
  await assertFails(getDoc(doc(staff, 'treatmentSetsSync', 'state')));
});
await testEnv.cleanup();
const fail = results.filter(x => !x).length;
console.log(`\n결과: ${results.length - fail}/${results.length} 통과`);
process.exit(fail ? 1 : 0);
