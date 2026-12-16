/**
 * Firestore 보안 규칙 에뮬레이터 테스트 — 💬 lumi-crm (2026-12-16, 3-3)
 *   실행: firebase emulators:exec --only firestore --project lumiclinic-c1a95-test "node test/rules/crm.rules.test.mjs"
 *   (사전: npm i -g firebase-tools · Java · cd test/rules && npm install)
 *   ⚠️ 작성 시점 맥 스튜디오에 Java 가 없어 아직 실행하지 못함 — 규칙 main 반영 전에 반드시 실행.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { setLogLevel, doc, setDoc, getDoc, deleteDoc, collection, addDoc } from 'firebase/firestore';

setLogLevel('error');
const testEnv = await initializeTestEnvironment({
  projectId: 'lumiclinic-c1a95-test',
  firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf-8'), host: '127.0.0.1', port: 8080 },
});

const EMP = 'emp@lumi.local', DESK = 'desk@lumi.local', DESK_OK = 'desk2@lumi.local', BOSS = 'boss@lumi.local', OUT = 'out@lumi.local';
await testEnv.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  // #255 병합 후 signedIn() 은 직원 명단 기준 — 관리자(BOSS)도 명단에 있어야 한다(운영 원장 계정은 고정 목록에 있음)
  await setDoc(doc(db, 'settings/employees'), { emails: [EMP, BOSS] });
  await setDoc(doc(db, 'settings/staff'), { emails: [DESK, DESK_OK] });
  await setDoc(doc(db, 'settings/crmAccess'), { emails: [DESK_OK] });
  await setDoc(doc(db, 'settings/bizAdmins'), { emails: [BOSS] });
  await setDoc(doc(db, 'inquiries/kat_1'), { name: '홍', needsStaff: true });
  await setDoc(doc(db, 'inquiries/kat_1/private/kat'), { transcript: '...' });
  await setDoc(doc(db, 'callLogs/c1'), { at: 1 });
});
const as = (email) => testEnv.authenticatedContext(email.split('@')[0], { email }).firestore();
const anon = testEnv.unauthenticatedContext().firestore();
const state = (email, over = {}) => ({ inquiryId: 'kat_1', status: 'done', memo: '확인', updatedAt: 'x', updatedBy: { email, name: 'n' }, ...over });

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('  ✓', name); };

await t('개인계정: inquiries 읽기 가능 / 쓰기 금지', async () => {
  await assertSucceeds(getDoc(doc(as(EMP), 'inquiries/kat_1')));
  await assertFails(setDoc(doc(as(EMP), 'inquiries/kat_1'), { x: 1 }, { merge: true }));
  await assertFails(deleteDoc(doc(as(EMP), 'inquiries/kat_1')));
});
await t('공용계정: crmAccess 없으면 거부, 있으면 읽기', async () => {
  await assertFails(getDoc(doc(as(DESK), 'inquiries/kat_1')));
  await assertSucceeds(getDoc(doc(as(DESK_OK), 'inquiries/kat_1')));
});
await t('비로그인·목록 밖 계정 거부', async () => {
  await assertFails(getDoc(doc(anon, 'inquiries/kat_1')));
  await assertFails(getDoc(doc(as(OUT), 'inquiries/kat_1')));
});
await t('AI 접수 원문(private)은 관리자만', async () => {
  await assertFails(getDoc(doc(as(EMP), 'inquiries/kat_1/private/kat')));
  await assertSucceeds(getDoc(doc(as(BOSS), 'inquiries/kat_1/private/kat')));
  await assertFails(getDoc(doc(as(EMP), 'callLogs/c1/private/content')));
  await assertSucceeds(getDoc(doc(as(EMP), 'callLogs/c1')));
});
await t('crmInquiryStates: 본인 이메일·허용 필드·상태값만', async () => {
  await assertSucceeds(setDoc(doc(as(EMP), 'crmInquiryStates/kat_1'), state(EMP)));
  await assertFails(setDoc(doc(as(EMP), 'crmInquiryStates/kat_1'), state(BOSS)));                 // 남의 이름으로
  await assertFails(setDoc(doc(as(EMP), 'crmInquiryStates/kat_1'), state(EMP, { status: 'x' })));
  await assertFails(setDoc(doc(as(EMP), 'crmInquiryStates/kat_1'), state(EMP, { memo: 'a'.repeat(501) })));
  await assertFails(setDoc(doc(as(EMP), 'crmInquiryStates/kat_1'), state(EMP, { extra: 1 })));
  await assertFails(setDoc(doc(as(EMP), 'crmInquiryStates/nope'), state(EMP, { inquiryId: 'nope' }))); // 원본 없는 접수
  await assertFails(deleteDoc(doc(as(EMP), 'crmInquiryStates/kat_1')));
  await assertFails(setDoc(doc(as(DESK), 'crmInquiryStates/kat_1'), state(DESK)));
});
await t('notes: append-only', async () => {
  const ref = await assertSucceeds(addDoc(collection(as(EMP), 'crmInquiryStates/kat_1/notes'), { inquiryId: 'kat_1', kind: 'memo', status: 'done', body: '메모', at: 'x', by: { email: EMP } }));
  await assertFails(setDoc(doc(as(EMP), `crmInquiryStates/kat_1/notes/${ref.id}`), { body: '수정' }, { merge: true }));
  await assertFails(deleteDoc(doc(as(EMP), `crmInquiryStates/kat_1/notes/${ref.id}`)));
});
await t('katWebhookEvents 전면 차단', async () => {
  await assertFails(getDoc(doc(as(BOSS), 'katWebhookEvents/e1')));
});

await testEnv.cleanup();
assert.ok(n === 7);
console.log(`crm.rules: ${n} 묶음 통과`);
