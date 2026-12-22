/**
 * scripts/naver-booking-worker — 1단계 dry-run 골격 테스트 (2026-12-22). 크롬·Firestore 접속 없음.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const W = await import(path.join(ROOT, 'scripts/naver-booking-worker/worker.mjs'));
const CHROME = fs.readFileSync(path.join(ROOT, 'scripts/naver-booking-worker/chrome.mjs'), 'utf8');
const WSRC = fs.readFileSync(path.join(ROOT, 'scripts/naver-booking-worker/worker.mjs'), 'utf8');
const FX = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/naver-booking-worker/fixture.example.json'), 'utf8'));

test('parseArgs: 기본 apply false · --current 파싱', () => {
  assert.equal(W.parseArgs([]).apply, false);
  assert.deepEqual(W.parseArgs(['--current=09:00-11:30,14:00-17:30']).current, [['09:00', '11:30'], ['14:00', '17:30']]);
  assert.equal(W.parseArgs(['--once']).limit, 1);
});

test('fixture dry-run: yoo 10:00 닫기 · kim 임시 운영 삭제 · care 수요일 진료 저장', async () => {
  const logs = []; const orig = console.log; console.log = (m) => logs.push(m);
  let out;
  try { out = await W.main(['--fixture=' + path.join(ROOT, 'scripts/naver-booking-worker/fixture.example.json')]); } finally { console.log = orig; }
  assert.deepEqual(out.map(r => r.plan.action), ['upsert_temp', 'delete_temp', 'upsert_temp']);
  assert.deepEqual(out[0].plan.diff.close, ['10:00']);
  assert.deepEqual(out[2].plan.target, [['09:00', '11:30'], ['14:30', '17:00']]);
  for (const r of out) { assert.equal(r.log.applied, false); assert.equal(r.log.mode, 'dry_run'); }
  assert.equal(logs.length, 3);
});

test('--apply 여도 1단계는 항상 거부 · 4중 조건이 모두 맞아도 applied false', () => {
  const q = { ...FX.queue[0], dryRun: false, allowApply: true };
  const r = W.planForQueue(q, { config: { naverSync: { enqueue: true, mode: 'apply' } }, ...FX.days['yoo|2099-12-22'] }, null, { apply: true });
  assert.equal(r.gate.ok, true);
  assert.equal(r.log.applied, false);
  assert.match(r.log.blockedBy[0], /APPLY_NOT_IMPLEMENTED/);
});

test('안전: chrome.mjs 에 클릭·입력·저장 코드 없음 · 워커 로그에 환자 필드 없음', () => {
  for (const bad of ['.click()', "'저장'", '"저장"', 'dispatchEvent', '.value=']) assert.ok(!CHROME.includes(bad), 'chrome.mjs 금지: ' + bad);
  assert.ok(!/console\.log\([^)]*\b(name|phone|note)\b/.test(WSRC));
  const r = W.planForQueue(FX.queue[0], FX.days['yoo|2099-12-22'], null, {});
  assert.ok(!('name' in r.log) && !('phone' in r.log));
});
