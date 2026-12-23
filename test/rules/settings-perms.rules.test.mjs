/**
 * Firestore 보안 규칙 에뮬레이터 테스트 — settings 권한 목록 5종 isAdmin() 강화 (2026-12-23 desk 개방 2/2)
 *   실행: firebase emulators:exec --only firestore --project lumiclinic-c1a95-test "node test/rules/settings-perms.rules.test.mjs"
 *   (사전: npm i -g firebase-tools · Java · cd test/rules && npm install)
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { setLogLevel, doc, setDoc, deleteDoc } from 'firebase/firestore';

setLogLevel('error');
const testEnv = await initializeTestEnvironment({
  projectId: 'lumiclinic-c1a95-test',
  firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf-8'), host: '127.0.0.1', port: 8080 },
});

const EMP = 'emp@lumi.local', DESK = 'desk@lumi.local', HIGH = 'high@lumi.local', BOSS = 'boss@lumi.local';
const PERM_DOCS = ['bizAdmins', 'adminHigh', 'snsAccess', 'dailySales', 'crmAccess'];
const seed = async () => testEnv.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  await setDoc(doc(db, 'settings/employees'), { emails: [EMP, BOSS, HIGH] });
  await setDoc(doc(db, 'settings/staff'), { emails: [DESK] });
  await setDoc(doc(db, 'settings/crmAccess'), { emails: [DESK] });
  await setDoc(doc(db, 'settings/bizAdmins'), { emails: [BOSS] });
  await setDoc(doc(db, 'settings/adminHigh'), { emails: [HIGH] });
  await setDoc(doc(db, 'settings/snsAccess'), { emails: [] });
  await setDoc(doc(db, 'settings/dailySales'), { emails: [] });
});
await seed();
const as = (email) => testEnv.authenticatedContext(email.split('@')[0], { email }).firestore();

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('  ✓', name); };

for (const id of PERM_DOCS) {
  await t(`settings/${id}: 일반 직원·데스크 공용(crmAccess)·adminHigh 쓰기 거부`, async () => {
    for (const who of [EMP, DESK, HIGH]) {
      await assertFails(setDoc(doc(as(who), `settings/${id}`), { emails: [who] }, { merge: true }));
      await assertFails(deleteDoc(doc(as(who), `settings/${id}`)));
    }
  });
  await t(`settings/${id}: 관리자(bizAdmins) 쓰기 허용`, async () => {
    await assertSucceeds(setDoc(doc(as(BOSS), `settings/${id}`), { emails: id === 'bizAdmins' ? [BOSS] : [DESK] }, { merge: true }));
  });
}
await t('settings/chatConfig(안내문구): 데스크 공용·일반 직원 쓰기 그대로 허용', async () => {
  const p = (by) => ({ offHoursEnabled: true, offHoursStart: '18:30', offHoursEnd: '09:00', offHoursMessage: '안내', updatedAt: 'x', updatedBy: by });
  await assertSucceeds(setDoc(doc(as(DESK), 'settings/chatConfig'), p('desk'), { merge: true }));
  await assertSucceeds(setDoc(doc(as(EMP), 'settings/chatConfig'), p('emp'), { merge: true }));
});
await t('그 밖의 settings 문서(feeSchedule 등)는 기존대로 직원 쓰기 가능', async () => {
  await assertSucceeds(setDoc(doc(as(EMP), 'settings/feeSchedule'), { x: 1 }, { merge: true }));
  await assertSucceeds(setDoc(doc(as(DESK), 'settings/someOther'), { x: 1 }, { merge: true }));
});

await testEnv.cleanup();
assert.ok(n === PERM_DOCS.length * 2 + 2);
console.log(`settings-perms.rules: ${n} 묶음 통과`);
