// 📢 공지 이미지 첨부 — 순수 로직 (화면·DB 없음) · window.NoticeImagesLib (2026-12-24)
//  · notices/{id}.images = [{url, path, name, w, h, size}] (옵셔널 — 없으면 예전 공지 그대로)
//  · Storage 경로 notices/{noticeId}/{timestamp}-{rand}.{ext} — 새 공지는 db.collection('notices').doc() 로 id 를 먼저 만든 뒤 올린다.
//  · 제한: PNG/JPG/WebP · 압축 후 장당 5MB · 공지당 10장 · 긴 변 1600px
(function (root) {
  'use strict';

  const MAX_COUNT = 10;
  const MAX_BYTES = 5 * 1024 * 1024;
  const MAX_EDGE = 1600;
  const QUALITY = 0.85;
  const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
  const EXT_BY_TYPE = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

  function isAllowedType(type) { return ALLOWED_TYPES.indexOf(String(type || '').toLowerCase()) >= 0; }

  // 저장된 배열 정규화 — 이상한 항목(path·url 없음)은 버린다. 입력 불변.
  function normalizeImages(arr) {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const it of arr) {
      if (!it || typeof it !== 'object') continue;
      const url = typeof it.url === 'string' ? it.url : '';
      const path = typeof it.path === 'string' ? it.path : '';
      if (!url || !path) continue;
      out.push({
        url, path,
        name: typeof it.name === 'string' ? it.name.slice(0, 120) : '',
        w: Number.isFinite(+it.w) ? Math.round(+it.w) : 0,
        h: Number.isFinite(+it.h) ? Math.round(+it.h) : 0,
        size: Number.isFinite(+it.size) ? Math.round(+it.size) : 0,
      });
      if (out.length >= MAX_COUNT) break;
    }
    return out;
  }

  // 고른 파일 1차 검사(형식·장수). files = [{name, type, size}]
  function validatePick(existingCount, files, max) {
    const limit = max || MAX_COUNT;
    let room = Math.max(0, limit - (existingCount | 0));
    const accepted = [], rejected = [];
    for (const f of (files || [])) {
      const name = String((f && f.name) || '이미지');
      if (!isAllowedType(f && f.type)) { rejected.push({ name, reason: 'type' }); continue; }
      if (room <= 0) { rejected.push({ name, reason: 'count' }); continue; }
      accepted.push(f); room--;
    }
    return { accepted, rejected };
  }

  // 압축 결과 검사
  function checkCompressed(size) { return (size | 0) > 0 && size <= MAX_BYTES; }

  function rejectMessage(rejected) {
    if (!rejected || !rejected.length) return '';
    const by = { type: [], count: [], size: [], decode: [] };
    rejected.forEach((r) => { (by[r.reason] || (by[r.reason] = [])).push(r.name); });
    const lines = [];
    if (by.type.length) lines.push(`PNG·JPG·WebP 만 올릴 수 있어요: ${by.type.join(', ')}`);
    if (by.count.length) lines.push(`공지당 최대 ${MAX_COUNT}장이에요 — 빠진 파일: ${by.count.join(', ')}`);
    if (by.size.length) lines.push(`압축 후에도 5MB를 넘어요: ${by.size.join(', ')}`);
    if (by.decode.length) lines.push(`이미지를 읽지 못했어요: ${by.decode.join(', ')}`);
    return lines.join('\n');
  }

  // 긴 변 max 로 축소(확대하지 않음)
  function fitSize(w, h, max) {
    const m = max || MAX_EDGE;
    w = Math.max(1, Math.round(+w || 1)); h = Math.max(1, Math.round(+h || 1));
    const long = Math.max(w, h);
    if (long <= m) return { w, h, scale: 1 };
    const s = m / long;
    return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)), scale: s };
  }

  // 출력 형식: WebP 는 WebP, 그 외(JPG·PNG)는 JPEG(PNG 투명 배경은 흰색으로)
  function outputType(inType) { return String(inType || '').toLowerCase() === 'image/webp' ? 'image/webp' : 'image/jpeg'; }

  function safeId(id) { return /^[A-Za-z0-9_-]{1,64}$/.test(String(id || '')); }

  function makePath(noticeId, type, now, rand) {
    if (!safeId(noticeId)) throw new Error('BAD_NOTICE_ID');
    const ext = EXT_BY_TYPE[String(type || '').toLowerCase()] || 'jpg';
    const ts = Number.isFinite(+now) ? Math.round(+now) : Date.now();
    const r = String(rand || Math.random().toString(36).slice(2, 10)).replace(/[^a-z0-9]/gi, '').slice(0, 12) || 'x';
    return `notices/${noticeId}/${ts}-${r}.${ext}`;
  }

  // 수정 저장 후 Storage 에서 지울 경로 = 예전에 있었는데 새 배열에 없는 것(그 공지 폴더 안만)
  function removedPaths(oldImgs, newImgs, noticeId) {
    const keep = new Set(normalizeImages(newImgs).map((i) => i.path));
    const pre = noticeId ? `notices/${noticeId}/` : 'notices/';
    return normalizeImages(oldImgs).map((i) => i.path).filter((p) => !keep.has(p) && p.indexOf(pre) === 0);
  }

  // 순서 바꾸기(입력 불변). dir = -1 | +1
  function moveItem(arr, i, dir) {
    const a = (arr || []).slice();
    const j = i + dir;
    if (i < 0 || i >= a.length || j < 0 || j >= a.length) return a;
    const t = a[i]; a[i] = a[j]; a[j] = t;
    return a;
  }

  // 전체 진행률(%) — items = [{bytes, sent}]
  function overallPct(items) {
    let total = 0, sent = 0;
    (items || []).forEach((it) => { total += +it.bytes || 0; sent += Math.min(+it.sent || 0, +it.bytes || 0); });
    return total > 0 ? Math.round((sent / total) * 100) : 0;
  }

  // 홈 미리보기: 첫 장 + 나머지 장수
  function previewInfo(images) {
    const list = normalizeImages(images);
    return { first: list[0] || null, extra: Math.max(0, list.length - 1), count: list.length };
  }

  function fmtBytes(n) {
    n = +n || 0;
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + 'MB';
    if (n >= 1024) return Math.round(n / 1024) + 'KB';
    return n + 'B';
  }

  const api = {
    MAX_COUNT, MAX_BYTES, MAX_EDGE, QUALITY, ALLOWED_TYPES,
    isAllowedType, normalizeImages, validatePick, checkCompressed, rejectMessage, fitSize, outputType,
    safeId, makePath, removedPaths, moveItem, overallPct, previewInfo, fmtBytes,
  };
  root.NoticeImagesLib = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
