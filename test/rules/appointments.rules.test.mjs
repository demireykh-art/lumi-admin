/**
 * Firestore 보안 규칙 에뮬레이터 테스트 — 📅 자체 예약판 Phase 1-A 1/3 (2026-12-21)
 *
 * 확인하는 것
 *   · appointments: 직원 읽기, 편집(isBookingEditor = 관리자 ∪ crmAccess)만 create·update, delete 는 누구도 불가
 *   · slotLocks: 직원 읽기, 편집자 create·delete, update 불가
 *   · bookingSyncLogs · bookingSync: 직원 읽기만, 쓰기 불가(서버 서비스 계정 전용)
 *   · bookingSyncQueue(Phase 2 1단계): 편집자 create·update 는 dryRun:true·allowApply:false·본인 이메일·키 화이트리스트만, delete 불가
 *   · settings/bookingConfig: 쓰기 관리자만, 읽기 직원
 *   · 옛 bookings 컬렉션은 기본 거부 그대로
 *
 * 실행:
 *   firebase emulators:exec --only firestore --project lumiclinic-c1a95-test "node test/rules/appointments.rules.test.mjs"
 *   (사전: npm i -g firebase-tools · Java · cd test/rules && npm install)
 */

import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { setLogLevel, doc, setDoc, getDoc, updateDoc, deleteDoc, collection, getDocs } from 'firebase/firestore';

setLogLevel('error');

const PROJECT_ID = 'lumiclinic-c1a95-test';
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf-8');

const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: RULES, host: '127.0.0.1', port: 8080 }
});

await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'settings', 'employees'), { emails: ['plain@lumi.test', 'editor@lumi.test', 'owner@lumi.test'] });
    await setDoc(doc(db, 'settings', 'crmAccess'), { emails: ['editor@lumi.test'] });
    await setDoc(doc(db, 'settings', 'bizAdmins'), { emails: ['owner@lumi.test'] });
    await setDoc(doc(db, 'appointments', 'seed1'), sample());
    await setDoc(doc(db, 'bookingSyncLogs', 'log1'), { at: '2026-12-21T00:00:00Z', ok: true });
    await setDoc(doc(db, 'bookingSync', 'naver'), { lastRunAt: '2026-12-21T00:00:00Z' });
    await setDoc(doc(db, 'settings', 'bookingConfig'), { slotMin: 30 });
});

const anon = testEnv.unauthenticatedContext().firestore();
const plain = testEnv.authenticatedContext('plain-uid', { email: 'plain@lumi.test' }).firestore();
const editor = testEnv.authenticatedContext('editor-uid', { email: 'editor@lumi.test' }).firestore();
const owner = testEnv.authenticatedContext('owner-uid', { email: 'owner@lumi.test' }).firestore();

function sample() {
    return {
        date: '2026-12-22', start: '10:00', end: '10:30', track: 'yoo', status: 'deposit_waiting',
        name: '가나다', phone: '01000001234', phoneMasked: '010-****-1234', chartNo: '', treatment: '포다이스반',
        depositRequired: true, depositAmount: 110000, channel: 'desk',
        history: [{ at: '2026-12-21T00:00:00Z', by: '테스트', email: 'editor@lumi.test', from: '', to: 'deposit_waiting', note: '' }]
    };
}

const results = [];
const T = async (name, fn) => {
    try { await fn(); results.push({ name, pass: true }); console.log(`  ✅ ${name}`); }
    catch (e) { results.push({ name, pass: false, err: e.message }); console.log(`  ❌ ${name}\n     ${e.message}`); }
};

console.log('\n📜 Firestore Rules — 📅 자체 예약판 (appointments · slotLocks · bookingSync*)\n');

console.log('[appointments]');
await T('1) plain get · list → 허용', async () => {
    await assertSucceeds(getDoc(doc(plain, 'appointments', 'seed1')));
    await assertSucceeds(getDocs(collection(plain, 'appointments')));
});
await T('2) plain create · update → 거부', async () => {
    await assertFails(setDoc(doc(plain, 'appointments', 'p1'), sample()));
    await assertFails(updateDoc(doc(plain, 'appointments', 'seed1'), { status: 'confirmed' }));
});
await T('3) editor(crmAccess) create · update → 허용', async () => {
    await assertSucceeds(setDoc(doc(editor, 'appointments', 'e1'), sample()));
    await assertSucceeds(updateDoc(doc(editor, 'appointments', 'e1'), { status: 'confirmed' }));
});
await T('4) editor delete → 거부', async () => {
    await assertFails(deleteDoc(doc(editor, 'appointments', 'e1')));
});
await T('5) owner(bizAdmins) create · update 허용, delete 거부', async () => {
    await assertSucceeds(setDoc(doc(owner, 'appointments', 'o1'), sample()));
    await assertSucceeds(updateDoc(doc(owner, 'appointments', 'o1'), { status: 'arrived' }));
    await assertFails(deleteDoc(doc(owner, 'appointments', 'o1')));
});
await T('6) anon read · create · update · delete → 전부 거부', async () => {
    await assertFails(getDoc(doc(anon, 'appointments', 'seed1')));
    await assertFails(getDocs(collection(anon, 'appointments')));
    await assertFails(setDoc(doc(anon, 'appointments', 'a1'), sample()));
    await assertFails(updateDoc(doc(anon, 'appointments', 'seed1'), { status: 'cancelled' }));
    await assertFails(deleteDoc(doc(anon, 'appointments', 'seed1')));
});

console.log('[slotLocks]');
const LOCK = 'yoo_20261222_1000_1';
await T('7) editor create → 허용', async () => {
    await assertSucceeds(setDoc(doc(editor, 'slotLocks', LOCK), { apptId: 'e1', at: '2026-12-21T00:00:00Z' }));
});
await T('8) editor update → 거부', async () => {
    await assertFails(updateDoc(doc(editor, 'slotLocks', LOCK), { apptId: 'x' }));
});
await T('9) plain read 허용 · create 거부', async () => {
    await assertSucceeds(getDoc(doc(plain, 'slotLocks', LOCK)));
    await assertFails(setDoc(doc(plain, 'slotLocks', 'yoo_20261222_1030_1'), { apptId: 'p1' }));
});
await T('10) anon read · write → 거부', async () => {
    await assertFails(getDoc(doc(anon, 'slotLocks', LOCK)));
    await assertFails(setDoc(doc(anon, 'slotLocks', 'yoo_20261222_1100_1'), { apptId: 'a1' }));
});
await T('11) editor delete → 허용', async () => {
    await assertSucceeds(deleteDoc(doc(editor, 'slotLocks', LOCK)));
});

console.log('[bookingSyncLogs · bookingSync]');
await T('12) plain · editor read → 허용', async () => {
    for (const db of [plain, editor]) {
        await assertSucceeds(getDoc(doc(db, 'bookingSyncLogs', 'log1')));
        await assertSucceeds(getDoc(doc(db, 'bookingSync', 'naver')));
    }
});
await T('13) editor create · update → 거부', async () => {
    await assertFails(setDoc(doc(editor, 'bookingSyncLogs', 'log2'), { ok: true }));
    await assertFails(updateDoc(doc(editor, 'bookingSyncLogs', 'log1'), { ok: false }));
    await assertFails(setDoc(doc(editor, 'bookingSync', 'naver2'), { x: 1 }));
    await assertFails(updateDoc(doc(editor, 'bookingSync', 'naver'), { x: 1 }));
});
await T('14) anon read → 거부', async () => {
    await assertFails(getDoc(doc(anon, 'bookingSyncLogs', 'log1')));
    await assertFails(getDoc(doc(anon, 'bookingSync', 'naver')));
});

console.log('[bookingSyncQueue — Phase 2 1단계]');
const Q = (o = {}) => ({ track: 'yoo', date: '2099-12-22', naverItemId: '4466706', reason: 'create', appointmentId: 'a1',
    status: 'pending', dryRun: true, allowApply: false, requestedAt: '2026-12-22T00:00:00Z', requestedByEmail: 'editor@lumi.test', ...o });
await T('Q1) editor 큐 create · update(dryRun·본인 이메일) → 허용, plain read 허용', async () => {
    await assertSucceeds(setDoc(doc(editor, 'bookingSyncQueue', 'yoo_20991222'), Q()));
    await assertSucceeds(setDoc(doc(editor, 'bookingSyncQueue', 'yoo_20991222'), Q({ reason: 'move' })));
    await assertSucceeds(getDoc(doc(plain, 'bookingSyncQueue', 'yoo_20991222')));
});
await T('Q2) dryRun:false · allowApply:true · 다른 상태 · 남의 이메일 · 추가 필드 · 엉뚱한 id → 거부', async () => {
    await assertFails(setDoc(doc(editor, 'bookingSyncQueue', 'yoo_20991222'), Q({ dryRun: false })));
    await assertFails(setDoc(doc(editor, 'bookingSyncQueue', 'yoo_20991222'), Q({ allowApply: true })));
    await assertFails(setDoc(doc(editor, 'bookingSyncQueue', 'yoo_20991222'), Q({ status: 'done' })));
    await assertFails(setDoc(doc(editor, 'bookingSyncQueue', 'yoo_20991222'), Q({ requestedByEmail: 'owner@lumi.test' })));
    await assertFails(setDoc(doc(editor, 'bookingSyncQueue', 'yoo_20991222'), Q({ name: '홍길동' })));
    await assertFails(setDoc(doc(editor, 'bookingSyncQueue', 'kim_20991222'), Q()));
    await assertFails(setDoc(doc(editor, 'bookingSyncQueue', 'x_20991222'), Q({ track: 'x' })));
});
await T('Q3) plain 쓰기 · editor 삭제 · anon 읽기 → 거부', async () => {
    await assertFails(setDoc(doc(plain, 'bookingSyncQueue', 'yoo_20991223'), Q({ date: '2099-12-23', requestedByEmail: 'plain@lumi.test' })));
    await assertFails(deleteDoc(doc(editor, 'bookingSyncQueue', 'yoo_20991222')));
    await assertFails(getDoc(doc(anon, 'bookingSyncQueue', 'yoo_20991222')));
});

console.log('[settings/bookingConfig]');
await T('15) owner set → 허용', async () => {
    await assertSucceeds(setDoc(doc(owner, 'settings', 'bookingConfig'), { slotMin: 30, updatedBy: 'owner' }, { merge: true }));
});
await T('16) editor · plain set → 거부', async () => {
    await assertFails(setDoc(doc(editor, 'settings', 'bookingConfig'), { slotMin: 60 }, { merge: true }));
    await assertFails(setDoc(doc(plain, 'settings', 'bookingConfig'), { slotMin: 60 }, { merge: true }));
});
await T('17) plain get 허용 · anon get 거부', async () => {
    await assertSucceeds(getDoc(doc(plain, 'settings', 'bookingConfig')));
    await assertFails(getDoc(doc(anon, 'settings', 'bookingConfig')));
});
await T('18) 다른 settings 문서는 예전처럼 직원 쓰기 허용(feeSchedule)', async () => {
    await assertSucceeds(setDoc(doc(plain, 'settings', 'feeSchedule'), { x: 1 }, { merge: true }));
});

console.log('[옛 bookings]');
await T('19) editor · owner bookings create → 거부(되살리지 않음)', async () => {
    await assertFails(setDoc(doc(editor, 'bookings', 'b1'), sample()));
    await assertFails(setDoc(doc(owner, 'bookings', 'b2'), sample()));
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
    console.log('✅ 모든 예약판 규칙 테스트 통과');
}
await testEnv.cleanup();
