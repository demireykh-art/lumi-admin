/**
 * Firestore 보안 규칙 에뮬레이터 테스트 — 🩺 상담 차트 consultClients (2026-12-21 · Phase 1) + consultSets (2026-12-22 · Phase 2)
 *   + consultLinkDrafts · consultClients.phone (2026-12-23 · Phase 3 2/3)
 *
 * 확인하는 것
 *   · 로그인 직원은 환자 단위 주의·공유 메모(consultClients)를 만들고·읽고·고치고·지울 수 있다
 *   · 비로그인은 consultClients 를 생성·조회·수정·삭제할 수 없다
 *
 * 실행:
 *   firebase emulators:exec --only firestore --project lumiclinic-c1a95-test "node test/rules/consult.rules.test.mjs"
 *   (사전: npm i -g firebase-tools · Java · cd test/rules && npm install)
 */

import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { setLogLevel, doc, setDoc, getDoc, updateDoc, deleteDoc, collection, getDocs, query, where } from 'firebase/firestore';

setLogLevel('error');

const PROJECT_ID = 'lumiclinic-c1a95-test';
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf-8');

const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: RULES, host: '127.0.0.1', port: 8080 }
});

const anon = testEnv.unauthenticatedContext().firestore();
const staff = testEnv.authenticatedContext('staff-uid', { email: 'staff@lumiclinic.co.kr' }).firestore();

const sample = () => ({
    chartNo: '12345', name: '김하나',
    cautions: [{ id: 'c1', text: '리도카인 알러지', active: true, updatedBy: '유경훈', updatedAt: '2026-12-21T00:00:00Z' }],
    memos: [{ id: 'm1', text: '통증 민감', author: '김실장', role: 'consultant', at: '2026-12-21T00:00:00Z', pinned: false, color: '' }],
    updatedAt: '2026-12-21T00:00:00Z', updatedBy: '유경훈'
});

const results = [];
const T = async (name, fn) => {
    try { await fn(); results.push({ name, pass: true }); console.log(`  ✅ ${name}`); }
    catch (e) { results.push({ name, pass: false, err: e.message }); console.log(`  ❌ ${name}\n     ${e.message}`); }
};

console.log('\n📜 Firestore Rules — 🩺 상담 차트 consultClients\n');
console.log('[로그인 직원]');

await T('1) 직원 create → 허용', async () => {
    await assertSucceeds(setDoc(doc(staff, 'consultClients', '12345'), sample()));
});
await T('2) 직원 get · list → 허용', async () => {
    await assertSucceeds(getDoc(doc(staff, 'consultClients', '12345')));
    await assertSucceeds(getDocs(collection(staff, 'consultClients')));
});
await T('3) 직원 update(주의 비활성·메모 추가) → 허용', async () => {
    const d = sample();
    d.cautions[0].active = false;
    d.memos.push({ id: 'm2', text: '다음 방문 때 사진', author: '유경훈', role: 'doctor', at: '2026-12-21T01:00:00Z', pinned: true, color: '' });
    await assertSucceeds(updateDoc(doc(staff, 'consultClients', '12345'), { cautions: d.cautions, memos: d.memos }));
});
await T('4) 직원 차트번호 없는 환자(name:이름) 문서 create → 허용', async () => {
    await assertSucceeds(setDoc(doc(staff, 'consultClients', 'name:이둘'), { chartNo: '', name: '이둘', cautions: [], memos: [] }));
});

console.log('[비로그인]');
await T('5) 비로그인 create → 거부', async () => {
    await assertFails(setDoc(doc(anon, 'consultClients', '99999'), sample()));
});
await T('6) 비로그인 get · list → 거부', async () => {
    await assertFails(getDoc(doc(anon, 'consultClients', '12345')));
    await assertFails(getDocs(collection(anon, 'consultClients')));
});
await T('7) 비로그인 update → 거부', async () => {
    await assertFails(updateDoc(doc(anon, 'consultClients', '12345'), { memos: [] }));
});
await T('8) 비로그인 delete → 거부', async () => {
    await assertFails(deleteDoc(doc(anon, 'consultClients', '12345')));
});

console.log('[로그인 직원 — 삭제]');
await T('9) 직원 delete → 허용', async () => {
    await assertSucceeds(deleteDoc(doc(staff, 'consultClients', 'name:이둘')));
});

console.log('[consultSets — 세트 마스터 (Phase 2)]');
const setDoc1 = () => ({ cat: '시그니처', sub: '', name: '포인트콜라겐', code: 'LM110', order: 10, active: true,
    price: null, vatIncluded: null, feeScheduleRef: '', items: [], memo: '', updatedAt: '2026-12-22T00:00:00Z', updatedBy: '유경훈' });
await T('10) 직원 consultSets create · get · list → 허용', async () => {
    await assertSucceeds(setDoc(doc(staff, 'consultSets', 'sig_lm110'), setDoc1()));
    await assertSucceeds(getDoc(doc(staff, 'consultSets', 'sig_lm110')));
    await assertSucceeds(getDocs(collection(staff, 'consultSets')));
});
await T('11) 직원 consultSets update(단가·메모) → 허용', async () => {
    await assertSucceeds(updateDoc(doc(staff, 'consultSets', 'sig_lm110'), { price: 330000, vatIncluded: true, memo: '원장님 확인' }));
});
await T('12) 비로그인 consultSets get · list · create · update → 거부', async () => {
    await assertFails(getDoc(doc(anon, 'consultSets', 'sig_lm110')));
    await assertFails(getDocs(collection(anon, 'consultSets')));
    await assertFails(setDoc(doc(anon, 'consultSets', 'x'), setDoc1()));
    await assertFails(updateDoc(doc(anon, 'consultSets', 'sig_lm110'), { price: 1 }));
});
await T('13) 비로그인 consultSets delete → 거부 · 직원 delete → 허용', async () => {
    await assertFails(deleteDoc(doc(anon, 'consultSets', 'sig_lm110')));
    await assertSucceeds(deleteDoc(doc(staff, 'consultSets', 'sig_lm110')));
});

console.log('[consultLinkDrafts — CRM 신규 차트 초안 (Phase 3 2/3)]');
const draft1 = () => ({ name: '박셋', phone: '01022223333', channel: '네이버 톡톡', summary: '토닝 문의',
    createdAt: '2026-12-23T00:00:00Z', createdBy: 'lumi-crm' });
await T('14) 직원 consultLinkDrafts get(있는·없는 문서) → 허용', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'consultLinkDrafts', 'th1'), draft1()); });
    await assertSucceeds(getDoc(doc(staff, 'consultLinkDrafts', 'th1')));
    await assertSucceeds(getDoc(doc(staff, 'consultLinkDrafts', 'none')));
});
await T('15) 비로그인 consultLinkDrafts get · list · create · update · delete → 거부', async () => {
    await assertFails(getDoc(doc(anon, 'consultLinkDrafts', 'th1')));
    await assertFails(getDocs(collection(anon, 'consultLinkDrafts')));
    await assertFails(setDoc(doc(anon, 'consultLinkDrafts', 'x'), draft1()));
    await assertFails(updateDoc(doc(anon, 'consultLinkDrafts', 'th1'), { name: 'x' }));
    await assertFails(deleteDoc(doc(anon, 'consultLinkDrafts', 'th1')));
});
await T('16) 직원 consultClients phone 필드 저장·전화번호 조회(where phone ==) → 허용', async () => {
    await assertSucceeds(setDoc(doc(staff, 'consultClients', '777'), { chartNo: '777', name: '박셋', phone: '01022223333', cautions: [], memos: [] }, { merge: true }));
    await assertSucceeds(getDocs(query(collection(staff, 'consultClients'), where('phone', '==', '01022223333'))));
    await assertFails(getDocs(query(collection(anon, 'consultClients'), where('phone', '==', '01022223333'))));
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
    console.log('✅ 모든 상담 차트 규칙 테스트 통과');
}
await testEnv.cleanup();
