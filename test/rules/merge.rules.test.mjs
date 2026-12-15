// 2026-12-16 규칙 통합 회귀 테스트 — 직원 판별(signedIn) + 홈페이지 컬렉션 복구
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { setLogLevel, doc, getDoc, getDocs, collection, setDoc } from 'firebase/firestore';
setLogLevel('error');
const env = await initializeTestEnvironment({ projectId: 'lumiclinic-c1a95-merge',
  firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf-8'), host: '127.0.0.1', port: 8080 } });
await env.withSecurityRulesDisabled(async c => {
  const db = c.firestore();
  await setDoc(doc(db, 'settings/employees'), { emails: ['newbie@lumi.local'] });
  await setDoc(doc(db, 'settings/staff'), { emails: ['desk2@lumi.local'] });
  await setDoc(doc(db, 'inventory/i1'), { name: '듀오덤' });
});
const as = (email) => env.authenticatedContext('u_' + email, { email, email_verified: true }).firestore();
let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); console.log('  ✅', name); pass++; } catch (e) { console.log('  ❌', name, e.message); fail++; } }
await t('외부 구글 계정 → inventory 읽기 거부', () => assertFails(getDoc(doc(as('random@gmail.com'), 'inventory/i1'))));
await t('비로그인 → inventory 읽기 거부', () => assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'inventory/i1'))));
await t('고정 목록 직원 → inventory 읽기', () => assertSucceeds(getDoc(doc(as('kim@lumi.local'), 'inventory/i1'))));
await t('6kk@naver.com → 읽기', () => assertSucceeds(getDoc(doc(as('6kk@naver.com'), 'inventory/i1'))));
await t('settings/employees 등록 신규 직원 → 읽기(규칙 수정 없이)', () => assertSucceeds(getDoc(doc(as('newbie@lumi.local'), 'inventory/i1'))));
await t('settings/staff 등록 계정 → 읽기', () => assertSucceeds(getDoc(doc(as('desk2@lumi.local'), 'inventory/i1'))));
await t('외부 계정 → settings/employees 읽기 거부', () => assertFails(getDoc(doc(as('random@gmail.com'), 'settings/employees'))));
await t('신규 직원 → settings/employees 읽기(로그인 직후 권한 확인)', () => assertSucceeds(getDoc(doc(as('newbie@lumi.local'), 'settings/employees'))));
await t('consultRequests — 외부 계정 목록 조회 거부(단건 get 은 설계상 공개)', () => assertFails(getDocs(collection(as('random@gmail.com'), 'consultRequests'))));
await t('consultRequests — 데스크(ceo@) 읽기 허용', () => assertSucceeds(getDoc(doc(as('ceo@lumiclinic.co.kr'), 'consultRequests/x'))));
await t('bookings 규칙 존재 — 데스크 읽기 허용', () => assertSucceeds(getDoc(doc(as('ceo@lumiclinic.co.kr'), 'bookings/x'))));
console.log(`\n${pass} passed, ${fail} failed`);
await env.cleanup(); process.exit(fail ? 1 : 0);
