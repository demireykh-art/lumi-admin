/**
 * Firestore 보안 규칙 에뮬레이터 테스트 — ERP 3-4 (2026-12-20)
 *   · isStockAdmin = 원가 관리자(clinic.lumi) ∪ adminHigh ∪ settings/erp.visibleAlert
 *   · stockCounts      : 목록·수정·삭제 isStockAdmin / 제출(create·본인 partial 누적 update·본인 문서·없는 문서 get)은 직원
 *   · stockCountDrafts : 직원 전원 읽기·쓰기
 *   · stockAlerts      : isStockAdmin 전용
 *   · erpEquipment     : 원가 관리자 전용(읽기 포함)
 *   · settings/erp     : 직원 읽기 · 쓰기는 원가 관리자 ∪ adminHigh (visibleAlert 만으로는 못 씀)
 * 실행: firebase emulators:exec --only firestore --project lumiclinic-c1a95-test "node test/rules/erp.rules.test.mjs"
 */
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { setLogLevel, doc, setDoc, getDoc, getDocs, collection, deleteDoc, updateDoc, runTransaction } from 'firebase/firestore';

setLogLevel('error');
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf-8');
const testEnv = await initializeTestEnvironment({ projectId: 'lumiclinic-c1a95-test', firestore: { rules: RULES, host: '127.0.0.1', port: 8080 } });
await testEnv.clearFirestore();

const COST = 'clinic.lumi@gmail.com';     // 원가 관리자
const HIGH = 'ceo@lumiclinic.co.kr';      // adminHigh
const VIS = 'park@lumi.local';            // settings/erp.visibleAlert
const STAFF = 'kim@lumi.local';           // 일반 직원
const STAFF2 = 'lee@lumi.local';          // 다른 일반 직원
const OUTSIDER = 'someone@gmail.com';     // 로그인했지만 직원 명단에 없음

await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'settings/adminHigh'), { emails: [HIGH] });
    await setDoc(doc(db, 'settings/erp'), { deductMode: 'charting', visibleAlert: [VIS] });
    await setDoc(doc(db, 'stockCounts/sc_done'), { type: 'spot', byEmail: STAFF, status: 'done', items: [] });
    await setDoc(doc(db, 'stockCounts/sc_other'), { type: 'spot', byEmail: STAFF2, status: 'partial', items: [] });
    await setDoc(doc(db, 'stockAlerts/sa_1'), { rule: 'single_gap', itemId: 'i1', status: 'new' });
    await setDoc(doc(db, 'erpEquipment/eq1'), { name: '포텐자', purchasePrice: 100000000 });
    await setDoc(doc(db, 'stockCountDrafts/sc_draft'), { inputs: { i1: { A: 3 } } });
});
const ctxOf = (email) => testEnv.authenticatedContext(email.replace(/\W/g, '_'), { email }).firestore();
const anon = testEnv.unauthenticatedContext().firestore();
const dbCost = ctxOf(COST), dbHigh = ctxOf(HIGH), dbVis = ctxOf(VIS), dbStaff = ctxOf(STAFF), dbOut = ctxOf(OUTSIDER);
const countDoc = (email, status) => ({ type: 'spot', date: '2026-12-20', byStaffId: 'kim', byName: '김', byEmail: email,
    items: [{ itemId: 'i1', actualBase: 3 }], txIds: [], status, createdAt: '2026-12-20T00:00:00.000Z' });

const results = [];
const T = async (name, fn) => {
    try { await fn(); results.push({ name, pass: true }); console.log(`  ✅ ${name}`); }
    catch (e) { results.push({ name, pass: false, err: e.message }); console.log(`  ❌ ${name}\n     ${e.message}`); }
};
console.log('\n📜 Firestore Rules — ERP 3-4 (stockCounts · stockCountDrafts · stockAlerts · erpEquipment · settings/erp)\n');

console.log('[비로그인 · 외부 계정]');
await T('1) 비로그인 → 다섯 곳 모두 읽기·쓰기 거부', async () => {
    await assertFails(getDoc(doc(anon, 'stockCounts/sc_done')));
    await assertFails(setDoc(doc(anon, 'stockCounts/x'), countDoc('', 'done')));
    await assertFails(getDoc(doc(anon, 'stockCountDrafts/sc_draft')));
    await assertFails(setDoc(doc(anon, 'stockCountDrafts/x'), { inputs: {} }));
    await assertFails(getDoc(doc(anon, 'stockAlerts/sa_1')));
    await assertFails(getDoc(doc(anon, 'erpEquipment/eq1')));
    await assertFails(getDoc(doc(anon, 'settings/erp')));
    await assertFails(setDoc(doc(anon, 'settings/erp'), { deductMode: 'legacy' }));
});
await T('2) 직원 명단에 없는 로그인 계정 → 실사·임시저장·알림 거부', async () => {
    await assertFails(setDoc(doc(dbOut, 'stockCounts/x'), countDoc(OUTSIDER, 'done')));
    await assertFails(setDoc(doc(dbOut, 'stockCountDrafts/x'), { inputs: {} }));
    await assertFails(getDoc(doc(dbOut, 'stockAlerts/sa_1')));
});

console.log('\n[일반 직원]');
await T('3) 직원 stockCounts create(byEmail=본인) → 허용, 남의 이메일·누락 → 거부', async () => {
    await assertSucceeds(setDoc(doc(dbStaff, 'stockCounts/sc_new'), countDoc(STAFF, 'done')));
    await assertFails(setDoc(doc(dbStaff, 'stockCounts/sc_fake'), countDoc(STAFF2, 'done')));
    const { byEmail, ...noEmail } = countDoc(STAFF, 'done');
    await assertFails(setDoc(doc(dbStaff, 'stockCounts/sc_noemail'), noEmail));
});
await T('4) 직원 실사 제출 트랜잭션(없는 문서 get → set) → 허용', async () => {
    await assertSucceeds(runTransaction(dbStaff, async t => {
        const ref = doc(dbStaff, 'stockCounts/sc_tx');
        const snap = await t.get(ref);
        if (snap.exists()) throw new Error('should not exist');
        t.set(ref, countDoc(STAFF, 'partial'));
    }));
});
await T('5) 분할 제출: 본인 partial 문서 get·update(→ done) 허용, 그 뒤 done 은 수정 거부', async () => {
    await assertSucceeds(runTransaction(dbStaff, async t => {
        const ref = doc(dbStaff, 'stockCounts/sc_tx');
        const snap = await t.get(ref);
        t.set(ref, { ...snap.data(), items: [...snap.data().items, { itemId: 'i2', actualBase: 1 }], status: 'done' });
    }));
    await assertFails(updateDoc(doc(dbStaff, 'stockCounts/sc_tx'), { notes: '수정' }));
    await assertFails(updateDoc(doc(dbStaff, 'stockCounts/sc_done'), { notes: '수정' }));
});
await T('6) 직원: 남의 실사 읽기·수정, 목록 조회, 삭제 → 거부', async () => {
    await assertFails(getDoc(doc(dbStaff, 'stockCounts/sc_other')));
    await assertFails(updateDoc(doc(dbStaff, 'stockCounts/sc_other'), { status: 'done', byEmail: STAFF }));
    await assertFails(getDocs(collection(dbStaff, 'stockCounts')));
    await assertFails(deleteDoc(doc(dbStaff, 'stockCounts/sc_done')));
});
await T('7) 직원 stockCountDrafts 읽기·쓰기·삭제 → 허용', async () => {
    await assertSucceeds(getDoc(doc(dbStaff, 'stockCountDrafts/sc_draft')));
    await assertSucceeds(setDoc(doc(dbStaff, 'stockCountDrafts/sc_d2'), { countId: 'sc_d2', inputs: { i1: { A: 2 } } }));
    await assertSucceeds(deleteDoc(doc(dbStaff, 'stockCountDrafts/sc_d2')));
});
await T('8) 직원 stockAlerts 읽기·목록·쓰기·상태변경 → 거부', async () => {
    await assertFails(getDoc(doc(dbStaff, 'stockAlerts/sa_1')));
    await assertFails(getDocs(collection(dbStaff, 'stockAlerts')));
    await assertFails(setDoc(doc(dbStaff, 'stockAlerts/sa_2'), { rule: 'trend', status: 'new' }));
    await assertFails(updateDoc(doc(dbStaff, 'stockAlerts/sa_1'), { status: 'dismissed' }));
});
await T('9) 직원 erpEquipment 읽기·쓰기 → 거부 (원가 데이터)', async () => {
    await assertFails(getDoc(doc(dbStaff, 'erpEquipment/eq1')));
    await assertFails(setDoc(doc(dbStaff, 'erpEquipment/eq2'), { name: 'x' }));
});
await T('10) 직원 settings/erp 읽기 허용 · 쓰기 거부, 다른 settings 문서 쓰기는 예전처럼 허용', async () => {
    await assertSucceeds(getDoc(doc(dbStaff, 'settings/erp')));
    await assertFails(setDoc(doc(dbStaff, 'settings/erp'), { deductMode: 'legacy' }));
    await assertFails(updateDoc(doc(dbStaff, 'settings/erp'), { visibleAlert: [STAFF] }));
    await assertSucceeds(setDoc(doc(dbStaff, 'settings/someOther'), { v: 1 }));
});

console.log('\n[isStockAdmin · isCostAdmin]');
await T('11) 원가 관리자: stockCounts·stockAlerts·erpEquipment·settings/erp 전체 허용', async () => {
    await assertSucceeds(getDocs(collection(dbCost, 'stockCounts')));
    await assertSucceeds(updateDoc(doc(dbCost, 'stockCounts/sc_done'), { notes: '검토' }));
    await assertSucceeds(getDocs(collection(dbCost, 'stockAlerts')));
    await assertSucceeds(setDoc(doc(dbCost, 'stockAlerts/sa_c'), { rule: 'trend', status: 'new' }));
    await assertSucceeds(updateDoc(doc(dbCost, 'stockAlerts/sa_1'), { status: 'reviewed' }));
    await assertSucceeds(getDocs(collection(dbCost, 'erpEquipment')));
    await assertSucceeds(setDoc(doc(dbCost, 'erpEquipment/eq2'), { name: '울쎄라' }));
    await assertSucceeds(setDoc(doc(dbCost, 'settings/erp'), { deductMode: 'charting', visibleAlert: [VIS] }));
    await assertSucceeds(deleteDoc(doc(dbCost, 'stockAlerts/sa_c')));
});
await T('12) adminHigh: stockCounts·stockAlerts 허용 · settings/erp 쓰기 허용 · erpEquipment 거부', async () => {
    await assertSucceeds(getDocs(collection(dbHigh, 'stockCounts')));
    await assertSucceeds(getDoc(doc(dbHigh, 'stockCounts/sc_other')));
    await assertSucceeds(getDocs(collection(dbHigh, 'stockAlerts')));
    await assertSucceeds(setDoc(doc(dbHigh, 'stockAlerts/sa_h'), { rule: 'pattern', status: 'new' }));
    await assertSucceeds(updateDoc(doc(dbHigh, 'settings/erp'), { minLossWon: 30000 }));
    await assertFails(getDoc(doc(dbHigh, 'erpEquipment/eq1')));
    await assertFails(setDoc(doc(dbHigh, 'erpEquipment/eq3'), { name: 'x' }));
});
await T('13) settings/erp.visibleAlert 계정: stockAlerts·stockCounts 허용 · settings/erp 쓰기 거부', async () => {
    await assertSucceeds(getDocs(collection(dbVis, 'stockAlerts')));
    await assertSucceeds(updateDoc(doc(dbVis, 'stockAlerts/sa_1'), { status: 'dismissed', memo: '오입력' }));
    await assertSucceeds(getDocs(collection(dbVis, 'stockCounts')));
    await assertFails(updateDoc(doc(dbVis, 'settings/erp'), { visibleAlert: [VIS, STAFF] }));
});
await T('14) settings/erp·adminHigh 문서가 없어도 규칙 예외 없음(관리자 허용·직원 거부 유지)', async () => {
    await testEnv.withSecurityRulesDisabled(async ctx => {
        await deleteDoc(doc(ctx.firestore(), 'settings/erp'));
        await deleteDoc(doc(ctx.firestore(), 'settings/adminHigh'));
    });
    await assertSucceeds(getDoc(doc(dbCost, 'stockAlerts/sa_1')));
    await assertFails(getDoc(doc(dbStaff, 'stockAlerts/sa_1')));
    await assertFails(getDoc(doc(dbVis, 'stockAlerts/sa_1')));
    await assertFails(getDoc(doc(dbHigh, 'stockAlerts/sa_1')));
    await assertFails(setDoc(doc(dbStaff, 'settings/erp'), { deductMode: 'legacy' }));
    await assertSucceeds(setDoc(doc(dbCost, 'settings/erp'), { deductMode: 'charting' }));
});

const pass = results.filter(r => r.pass).length, fail = results.length - pass;
console.log('\n' + '='.repeat(60));
console.log(`총 ${results.length} · 통과 ${pass} · 실패 ${fail}`);
if (fail) process.exitCode = 1; else console.log('✅ 모든 ERP 규칙 테스트 통과');
await testEnv.cleanup();
