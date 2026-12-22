// 🩺 상담 차트 Phase 2 (2-A) — consultSets 시드 계획 순수 함수 · dry-run 스크립트 전용 테스트
// 마스터 JSON 자체(환자 정보 없음 · 단가 추측 없음 · 고정 ID)와 scripts/seed-consult-sets.mjs 의 dry-run 계약만 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const L = require('../../consult-sets-lib.js');
const MASTER = require('../../consult-sets-master.json');
const SCRIPT = new URL('../../scripts/seed-consult-sets.mjs', import.meta.url).pathname;

test('마스터: 시그니처 4 · 클리어밸런스 7 · 하위 묶음 카테고리는 빈 세트', () => {
  const byCat = {};
  for (const s of MASTER.sets) byCat[s.cat] = (byCat[s.cat] || 0) + 1;
  assert.deepEqual(byCat, { '시그니처': 4, '클리어밸런스': 7 });
  assert.deepEqual(MASTER.sets.filter(s => s.cat === '시그니처').map(s => s.code), ['LM110', 'LM111', 'LM210', 'LM310']);
  assert.deepEqual(MASTER.sets.filter(s => s.cat === '클리어밸런스').map(s => s.code),
    ['CB030', 'CB031', 'CB020', 'CB021', 'CB010', 'CB011', 'CB022']);
  const subs = Object.fromEntries(MASTER.categories.map(c => [c.cat, c.subs]));
  assert.deepEqual(subs['피부시술'], ['파인샷', '포디이스반·워너·피지선', '돌출', '색소·홍터', '보톡스', '볼륨']);
  assert.deepEqual(subs['여드름·관리'], ['관리', '여드름']);
  assert.deepEqual(subs['운영'], ['예약금', '진료·처방', '수액·주사', '검사']);
});

test('마스터: 단가·VAT 숫자 없음(null) · 구성 비어 있음 · 환자 정보 흔적 없음', () => {
  for (const s of MASTER.sets) {
    const n = L.normalizeSet(s);
    assert.equal(n.price, null, s.code);
    assert.equal(n.vatIncluded, null, s.code);
    assert.deepEqual(n.items, [], s.code);
  }
  const raw = JSON.stringify(MASTER);
  assert.doesNotMatch(raw, /\d{6}-?\d{7}/, '주민번호 형태');
  assert.doesNotMatch(raw, /01[016789]-?\d{3,4}-?\d{4}/, '휴대폰 형태');
  assert.doesNotMatch(raw, /chartNo|patient|phone/i);
  assert.doesNotMatch(raw, /600,?000|81,?818|18,?182/, '스크린샷 예시 단가');
});

test('planSeedSets: 고정 ID(sig_/cb_ + 코드 소문자) · 빈 DB 신규 11 · 같은 결과로 재실행하면 전부 유지', () => {
  const p1 = L.planSeedSets(MASTER, {}, { now: 'T1', by: 'seed' });
  assert.equal(p1.summary.total, 11);
  assert.equal(p1.summary.create, 11);
  assert.equal(p1.summary.pricePending, 11);
  assert.ok(p1.plan.every(p => /^(sig|cb)_[a-z0-9]+$/.test(p.id)));
  assert.ok(p1.plan.some(p => p.id === 'sig_lm110') && p1.plan.some(p => p.id === 'cb_cb030'));
  const existing = Object.fromEntries(p1.plan.map(p => [p.id, p.write]));
  const p2 = L.planSeedSets(MASTER, existing, { now: 'T2', by: 'seed' });
  assert.equal(p2.summary.keep, 11);
  assert.equal(p2.writes, 0);
});

test('planSeedSets: 사용자 입력(단가·VAT·메모·구성·활성) 보존 · 빈 필드만 채움', () => {
  const p1 = L.planSeedSets(MASTER, {}, { now: 'T1', by: 'seed' });
  const existing = Object.fromEntries(p1.plan.map(p => [p.id, { ...p.write }]));
  existing.sig_lm110 = { ...existing.sig_lm110, price: 330000, vatIncluded: true, memo: '원장님 확인', active: false,
    items: [{ kind: 'text', text: '# 메모' }] };
  delete existing.cb_cb030.name;
  const p2 = L.planSeedSets(MASTER, existing, { now: 'T2', by: 'seed' });
  const a = p2.plan.find(p => p.id === 'sig_lm110');
  assert.equal(a.action, 'keep');
  assert.equal(a.result.price, 330000);
  assert.equal(a.result.memo, '원장님 확인');
  assert.equal(a.result.active, false);
  const b = p2.plan.find(p => p.id === 'cb_cb030');
  assert.equal(b.action, 'fill');
  assert.ok(b.fields.includes('name'));
  assert.ok(!('price' in b.write) || b.write.price == null);
});

test('seed 스크립트: 기본 dry-run 쓰기 0건 · --out 계획 JSON · 자격 없이 --apply 거부', () => {
  const env = { ...process.env };
  delete env.GOOGLE_APPLICATION_CREDENTIALS; delete env.FIRESTORE_EMULATOR_HOST;
  const out = join(mkdtempSync(join(tmpdir(), 'cs-seed-')), 'plan.json');
  const log = execFileSync(process.execPath, [SCRIPT, `--out=${out}`], { env, encoding: 'utf-8' });
  assert.match(log, /DRY-RUN/);
  assert.match(log, /쓰기 0건/);
  const plan = JSON.parse(readFileSync(out, 'utf-8'));
  assert.equal(plan.apply, false);
  assert.equal(plan.summary.total, 11);
  assert.throws(() => execFileSync(process.execPath, [SCRIPT, '--apply'], { env, encoding: 'utf-8', stdio: 'pipe' }));
});
