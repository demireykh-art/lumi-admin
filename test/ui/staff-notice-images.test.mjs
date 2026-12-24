// 📢 공지 이미지 첨부 (2026-12-24) — notice-images-lib.js 순수 로직 + staff.html·storage.rules 마커
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const L = require(join(ROOT, 'notice-images-lib.js'));
const html = readFileSync(join(ROOT, 'staff.html'), 'utf8');
const srules = readFileSync(join(ROOT, 'storage.rules'), 'utf8');

const IMG = (i) => ({ url: `https://x/${i}`, path: `notices/abc/${i}.jpg`, name: `${i}.jpg`, w: 1600, h: 900, size: 1000 + i });

test('정규화: 배열 아님·이상 항목 제거, 10장 상한, 기존 공지(images 없음) = []', () => {
  assert.deepEqual(L.normalizeImages(undefined), []);
  assert.deepEqual(L.normalizeImages(null), []);
  assert.deepEqual(L.normalizeImages('x'), []);
  assert.deepEqual(L.normalizeImages([null, { url: 'a' }, { path: 'p' }, 3]), []);
  const r = L.normalizeImages([{ ...IMG(1), w: '12.4', extra: 1 }]);
  assert.deepEqual(r, [{ url: 'https://x/1', path: 'notices/abc/1.jpg', name: '1.jpg', w: 12, h: 900, size: 1001 }]);
  assert.equal(L.normalizeImages(Array.from({ length: 14 }, (_, i) => IMG(i))).length, 10);
});

test('선택 검사: 형식(PNG/JPG/WebP) · 남은 장수', () => {
  const files = [
    { name: 'a.jpg', type: 'image/jpeg' }, { name: 'b.gif', type: 'image/gif' },
    { name: 'c.png', type: 'image/png' }, { name: 'd.webp', type: 'image/webp' }, { name: 'e.heic', type: 'image/heic' },
  ];
  const v = L.validatePick(8, files);
  assert.deepEqual(v.accepted.map((f) => f.name), ['a.jpg', 'c.png']);
  assert.deepEqual(v.rejected, [{ name: 'b.gif', reason: 'type' }, { name: 'd.webp', reason: 'count' }, { name: 'e.heic', reason: 'type' }]);
  assert.match(L.rejectMessage(v.rejected), /PNG·JPG·WebP/);
  assert.match(L.rejectMessage(v.rejected), /최대 10장/);
  assert.equal(L.rejectMessage([]), '');
});

test('용량·크기·형식', () => {
  assert.ok(L.checkCompressed(5 * 1024 * 1024));
  assert.ok(!L.checkCompressed(5 * 1024 * 1024 + 1));
  assert.ok(!L.checkCompressed(0));
  assert.deepEqual(L.fitSize(4000, 3000, 1600), { w: 1600, h: 1200, scale: 0.4 });
  assert.deepEqual(L.fitSize(1080, 1350, 1600), { w: 1080, h: 1350, scale: 1 });
  assert.equal(L.fitSize(1000, 5000).h, 1600);
  assert.equal(L.outputType('image/png'), 'image/jpeg');
  assert.equal(L.outputType('image/webp'), 'image/webp');
});

test('경로: notices/{id}/{ts}-{rand}.{ext}, 이상한 id 거부', () => {
  assert.equal(L.makePath('WQ4nvr1Pe6AlWjsXxhS1', 'image/jpeg', 1766540000000, 'ab12cd'), 'notices/WQ4nvr1Pe6AlWjsXxhS1/1766540000000-ab12cd.jpg');
  assert.match(L.makePath('id1', 'image/webp'), /^notices\/id1\/\d+-[a-z0-9]+\.webp$/);
  assert.throws(() => L.makePath('../x', 'image/jpeg'));
  assert.throws(() => L.makePath('', 'image/jpeg'));
});

test('수정: 뺀 이미지 경로만 삭제 대상(그 공지 폴더 안만), 순서 바꾸기 불변', () => {
  const old = [IMG(1), IMG(2), { ...IMG(3), path: 'other/3.jpg' }];
  assert.deepEqual(L.removedPaths(old, [IMG(2)], 'abc'), ['notices/abc/1.jpg']);
  assert.deepEqual(L.removedPaths(undefined, [], 'abc'), []);
  assert.deepEqual(L.removedPaths(old, [], 'abc'), ['notices/abc/1.jpg', 'notices/abc/2.jpg']);
  const a = [1, 2, 3];
  assert.deepEqual(L.moveItem(a, 0, 1), [2, 1, 3]);
  assert.deepEqual(L.moveItem(a, 0, -1), [1, 2, 3]);
  assert.deepEqual(a, [1, 2, 3]);
});

test('진행률 · 홈 미리보기', () => {
  assert.equal(L.overallPct([{ bytes: 100, sent: 50 }, { bytes: 100, sent: 100 }]), 75);
  assert.equal(L.overallPct([]), 0);
  assert.deepEqual(L.previewInfo(undefined), { first: null, extra: 0, count: 0 });
  const p = L.previewInfo([IMG(1), IMG(2), IMG(3)]);
  assert.equal(p.first.path, 'notices/abc/1.jpg'); assert.equal(p.extra, 2); assert.equal(p.count, 3);
});

test('staff.html 마커: 마운트·스크립트 태그·훅 · 멘션 유지', () => {
  for (const m of ['id="noticeAddImgs"', 'id="noticeEditImgs"', '<script src="notice-images-lib.js?v=', '<script src="notice-images.js?v=',
    "NoticeImages.commit('add', ref.id)", "NoticeImages.commit('edit', id)", 'NoticeImagesLib.removedPaths(n.images, up.images, id)',
    'function openNoticeLightbox(', '_noticeImgsHtml(n, home)', 'mentions:_noticeMentionsFor(text)', 'mentions:_noticeMentionsFor(t)',
    'id="noticeMentionChips"', 'id="noticeEditChips"']) {
    assert.ok(html.includes(m), m);
  }
  assert.ok(html.indexOf('notice-images-lib.js?v=') < html.indexOf('notice-images.js?v='));
});

test('storage.rules: notices/ 는 로그인 전용, 공개 와일드카드에서 제외, payslips 규칙 그대로', () => {
  assert.match(srules, /match \/notices\/\{noticeId\}\/\{fileName\} \{\s*allow read: if request\.auth != null;/);
  assert.ok(srules.includes("allow read:  if prefix != 'payslips' && prefix != 'notices';"));
  assert.ok(srules.includes("allow write: if request.auth != null && prefix != 'payslips' && prefix != 'notices';"));
  assert.ok(srules.includes("contentType.matches('image/(png|jpeg|webp)')"));
  assert.match(srules, /match \/payslips\/\{ownerEmail\}\/\{fileName\} \{\s*allow read, write: if request\.auth != null;/);
});

test('구문: 두 JS 파일 node --check', () => {
  for (const f of ['notice-images-lib.js', 'notice-images.js']) execFileSync(process.execPath, ['--check', join(ROOT, f)]);
});
