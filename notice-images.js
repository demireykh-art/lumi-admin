// 📢 공지 이미지 첨부 — 화면 연결 · window.NoticeImages (2026-12-24)
//  순수 로직은 notice-images-lib.js(NoticeImagesLib). staff.html 은 마운트 지점(#noticeAddImgs · #noticeEditImgs)과 훅만 갖는다.
//  · 선택 → 캔버스 재인코딩(긴 변 1600px · JPEG/WebP 0.85 · EXIF 제거) → 미리보기 → 저장 때 업로드(진행률) → images[] 반환
//  · 표시는 다운로드 URL(토큰) — 급여명세서(payslips)와 같은 방식: URL 은 직원만 읽는 notices 문서 안에만 있고 경로에 난수가 들어간다.
(function (root) {
  'use strict';
  const L = root.NoticeImagesLib;
  const st = {};          // ctx → {items, busy, el}
  let seq = 0;

  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
  function stor() { return (root.firebase && typeof root.firebase.storage === 'function') ? root.firebase.storage() : null; }

  function ensureStyle() {
    if (document.getElementById('niStyle')) return;
    const s = document.createElement('style');
    s.id = 'niStyle';
    s.textContent = `
      .ni-ed{margin-top:.45rem}
      .ni-pick{display:inline-flex;align-items:center;gap:.3rem;min-height:36px;padding:.3rem .75rem;font-size:.8rem;font-weight:700;background:#fff;border:1px dashed #6366f1;color:#4338ca;border-radius:var(--r-sm,8px);cursor:pointer}
      .ni-pick input{display:none}
      .ni-hint{font-size:.68rem;color:#6b7280;margin-left:.4rem}
      .ni-list{display:flex;flex-wrap:wrap;gap:.4rem;margin-top:.4rem}
      .ni-it{position:relative;width:84px;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;background:#f9fafb}
      .ni-it img{display:block;width:84px;height:84px;object-fit:cover}
      .ni-it .ni-x{position:absolute;top:2px;right:2px;width:24px;height:24px;border-radius:50%;border:none;background:rgba(17,24,39,.7);color:#fff;font-size:.8rem;line-height:24px;padding:0;cursor:pointer}
      .ni-it .ni-rep{position:absolute;top:2px;left:2px;font-size:.6rem;font-weight:800;background:#4338ca;color:#fff;border-radius:4px;padding:1px 4px}
      .ni-it .ni-mv{display:flex;justify-content:space-between;font-size:.65rem;color:#4b5563}
      .ni-it .ni-mv button{flex:1;border:none;background:#eef2ff;color:#3730a3;padding:2px 0;cursor:pointer;font-size:.7rem}
      .ni-it .ni-mv button:disabled{opacity:.35;cursor:default}
      .ni-it .ni-bar{position:absolute;left:0;bottom:22px;height:4px;background:#4f46e5;transition:width .15s}
      .ni-it.ni-fail{border-color:#ef4444}
      .ni-prog{font-size:.72rem;color:#4338ca;font-weight:700;margin-top:.3rem}
      .ni-grid{display:flex;flex-wrap:wrap;gap:.3rem;margin-top:.35rem}
      .ni-grid img{width:72px;height:72px;object-fit:cover;border-radius:6px;border:1px solid #e5e7eb;cursor:zoom-in;background:#f3f4f6}
      .ni-home{display:inline-flex;align-items:center;gap:.3rem;margin-top:.3rem;font-size:.7rem;color:#4b5563;font-weight:700}
      .ni-home img{width:44px;height:44px;object-fit:cover;border-radius:6px;border:1px solid #e5e7eb;cursor:zoom-in}
      .ni-lb{position:fixed;inset:0;z-index:99500;background:rgba(0,0,0,.88);display:flex;align-items:center;justify-content:center;touch-action:pan-y}
      .ni-lb img{max-width:96vw;max-height:86vh;object-fit:contain;user-select:none;-webkit-user-drag:none}
      .ni-lb button{position:absolute;border:none;background:rgba(255,255,255,.16);color:#fff;border-radius:50%;width:46px;height:46px;font-size:1.3rem;cursor:pointer}
      .ni-lb .ni-lb-x{top:max(12px,env(safe-area-inset-top));right:12px}
      .ni-lb .ni-lb-p{left:10px;top:50%;transform:translateY(-50%)}
      .ni-lb .ni-lb-n{right:10px;top:50%;transform:translateY(-50%)}
      .ni-lb .ni-lb-c{position:absolute;bottom:max(14px,env(safe-area-inset-bottom));left:0;right:0;text-align:center;color:#e5e7eb;font-size:.8rem}
      .ni-lb a{color:#c7d2fe;margin-left:.6rem}`;
    document.head.appendChild(s);
  }

  // ── 압축 ──
  function loadImgEl(file) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); res(img); };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('DECODE')); };
      img.src = url;
    });
  }
  function toBlob(canvas, type, q) { return new Promise((res) => canvas.toBlob((b) => res(b), type, q)); }
  async function compress(file) {
    let src;
    try { src = (typeof createImageBitmap === 'function') ? await createImageBitmap(file, { imageOrientation: 'from-image' }) : await loadImgEl(file); }
    catch (_) { src = await loadImgEl(file); }
    const sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight;
    const fit = L.fitSize(sw, sh, L.MAX_EDGE);
    const c = document.createElement('canvas');
    c.width = fit.w; c.height = fit.h;
    const g = c.getContext('2d');
    let type = L.outputType(file.type);
    if (type === 'image/jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, fit.w, fit.h); }
    g.drawImage(src, 0, 0, fit.w, fit.h);
    if (src.close) try { src.close(); } catch (_) {}
    let blob = null;
    for (const q of [L.QUALITY, 0.72, 0.6]) {
      blob = await toBlob(c, type, q);
      if (blob && blob.type !== type) { type = 'image/jpeg'; blob = await toBlob(c, type, q); }   // WebP 인코딩 미지원 브라우저
      if (blob && L.checkCompressed(blob.size)) break;
    }
    if (!blob) throw new Error('ENCODE');
    return { blob, type, w: fit.w, h: fit.h, size: blob.size };
  }

  // ── 편집기 ──
  function mountEditor(ctx, el, existing) {
    ensureStyle();
    reset(ctx);
    st[ctx] = { el, busy: false, items: L.normalizeImages(existing).map((img) => ({ key: 'e' + (++seq), kind: 'existing', img, preview: img.url })) };
    render(ctx);
  }
  function reset(ctx) {
    const s = st[ctx];
    if (s) s.items.forEach((it) => { if (it.kind === 'new' && it.preview) try { URL.revokeObjectURL(it.preview); } catch (_) {} });
    if (s) { s.items = []; render(ctx); }
  }
  function render(ctx) {
    const s = st[ctx]; if (!s || !s.el) return;
    const n = s.items.length;
    const list = s.items.map((it, i) => {
      const bar = (it.kind === 'new' && s.busy) ? `<div class="ni-bar" style="width:${Math.round((it.sent || 0) / (it.bytes || 1) * 100)}%"></div>` : '';
      return `<div class="ni-it${it.failed ? ' ni-fail' : ''}" title="${esc(it.kind === 'new' ? it.name + ' · ' + L.fmtBytes(it.size) : it.img.name)}">
        <img src="${esc(it.preview)}" alt="">
        ${i === 0 ? '<span class="ni-rep">대표</span>' : ''}
        ${s.busy ? '' : `<button type="button" class="ni-x" aria-label="이미지 빼기" onclick="NoticeImages._remove('${ctx}','${it.key}')">×</button>`}
        ${bar}
        <div class="ni-mv"><button type="button" ${i === 0 || s.busy ? 'disabled' : ''} onclick="NoticeImages._move('${ctx}','${it.key}',-1)" aria-label="앞으로">◀</button><button type="button" ${i === n - 1 || s.busy ? 'disabled' : ''} onclick="NoticeImages._move('${ctx}','${it.key}',1)" aria-label="뒤로">▶</button></div>
      </div>`;
    }).join('');
    const prog = s.busy ? `<div class="ni-prog" id="niProg_${ctx}">업로드 중… ${s.pct || 0}%</div>` : '';
    s.el.innerHTML = `<div class="ni-ed">
      <label class="ni-pick"${s.busy || n >= L.MAX_COUNT ? ' style="opacity:.5;pointer-events:none"' : ''}>🖼 이미지 첨부
        <input type="file" accept="image/png,image/jpeg,image/webp" multiple onchange="NoticeImages._pick('${ctx}',this)"></label>
      <span class="ni-hint">${n}/${L.MAX_COUNT}장 · PNG·JPG·WebP · 첫 장이 대표</span>
      ${n ? `<div class="ni-list">${list}</div>` : ''}${prog}</div>`;
  }
  async function pick(ctx, input) {
    const s = st[ctx]; if (!s || s.busy) return;
    const files = Array.from((input && input.files) || []);
    if (input) input.value = '';
    const v = L.validatePick(s.items.length, files.map((f) => ({ name: f.name, type: f.type, size: f.size, f })));
    const rejected = v.rejected.slice();
    for (const a of v.accepted) {
      try {
        const c = await compress(a.f);
        if (!L.checkCompressed(c.size)) { rejected.push({ name: a.name, reason: 'size' }); continue; }
        if (st[ctx] !== s) return;
        s.items.push({ key: 'n' + (++seq), kind: 'new', blob: c.blob, type: c.type, w: c.w, h: c.h, size: c.size, name: a.name, preview: URL.createObjectURL(c.blob) });
        render(ctx);
      } catch (_) { rejected.push({ name: a.name, reason: 'decode' }); }
    }
    if (rejected.length) alert(L.rejectMessage(rejected));
  }
  function remove(ctx, key) {
    const s = st[ctx]; if (!s || s.busy) return;
    const it = s.items.find((x) => x.key === key);
    if (it && it.kind === 'new' && it.preview) try { URL.revokeObjectURL(it.preview); } catch (_) {}
    s.items = s.items.filter((x) => x.key !== key);
    render(ctx);
  }
  function move(ctx, key, dir) {
    const s = st[ctx]; if (!s || s.busy) return;
    s.items = L.moveItem(s.items, s.items.findIndex((x) => x.key === key), dir);
    render(ctx);
  }
  function count(ctx) { return st[ctx] ? st[ctx].items.length : 0; }
  function hasNew(ctx) { return !!(st[ctx] && st[ctx].items.some((x) => x.kind === 'new')); }

  // 저장: 새 이미지를 순서대로 올리고 최종 images[] 반환. 하나라도 실패하면 이번에 올린 파일을 지우고 throw(공지는 저장하지 않음).
  async function commit(ctx, noticeId) {
    const s = st[ctx];
    if (!s) return { images: [], uploaded: [] };
    const news = s.items.filter((x) => x.kind === 'new');
    if (!news.length) return { images: s.items.map((x) => x.img), uploaded: [] };
    const fs = stor(); if (!fs) throw new Error('Storage 를 쓸 수 없습니다(새로고침 후 다시 시도).');
    s.busy = true; s.pct = 0;
    news.forEach((x) => { x.bytes = x.size; x.sent = 0; x.failed = false; });
    render(ctx);
    const uploaded = [];
    const tick = () => { s.pct = L.overallPct(news); const p = document.getElementById('niProg_' + ctx); if (p) p.textContent = `업로드 중… ${s.pct}%`; else render(ctx); };
    try {
      for (const it of news) {
        const path = L.makePath(noticeId, it.type, Date.now(), Math.random().toString(36).slice(2, 10));
        const ref = fs.ref(path);
        try {
          await new Promise((res, rej) => {
            const task = ref.put(it.blob, { contentType: it.type, cacheControl: 'private, max-age=31536000', customMetadata: { name: String(it.name || '').slice(0, 120) } });
            task.on('state_changed', (snap) => { it.sent = snap.bytesTransferred; tick(); }, rej, res);
          });
          const url = await ref.getDownloadURL();
          uploaded.push(path);
          it.done = { url, path, name: String(it.name || '').slice(0, 120), w: it.w, h: it.h, size: it.size };
        } catch (e) { it.failed = true; throw e; }
      }
      const images = s.items.map((x) => x.kind === 'existing' ? x.img : x.done);
      return { images: L.normalizeImages(images), uploaded };
    } catch (e) {
      await deletePaths(uploaded);
      news.forEach((x) => { delete x.done; });
      throw new Error('이미지 업로드 실패 — 공지는 저장하지 않았어요. 다시 시도해 주세요. (' + ((e && (e.code || e.message)) || e) + ')');
    } finally { s.busy = false; render(ctx); }
  }

  async function deletePaths(paths) {
    const fs = stor(); if (!fs || !paths || !paths.length) return;
    await Promise.all(paths.map((p) => fs.ref(p).delete().catch((e) => { if (!e || e.code !== 'storage/object-not-found') console.warn('공지 이미지 삭제 실패', p, e && e.code); })));
  }

  // ── 보기 ──
  function gridHtml(noticeId, images, home) {
    ensureStyle();
    const info = L.previewInfo(images);
    if (!info.count) return '';
    const id = esc(noticeId);
    if (home) {
      return `<div class="ni-home"><img src="${esc(info.first.url)}" alt="공지 이미지" loading="lazy" onclick="event.stopPropagation();openNoticeLightbox('${id}',0)">${info.extra ? `+${info.extra}` : ''} 이미지 ${info.count}장</div>`;
    }
    return `<div class="ni-grid">${L.normalizeImages(images).map((im, i) => `<img src="${esc(im.url)}" alt="공지 이미지 ${i + 1}" loading="lazy" onclick="event.stopPropagation();openNoticeLightbox('${id}',${i})">`).join('')}</div>`;
  }

  let lb = null;
  function openLightbox(images, idx) {
    ensureStyle();
    const list = L.normalizeImages(images); if (!list.length) return;
    closeLightbox();
    const el = document.createElement('div');
    el.className = 'ni-lb'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
    lb = { el, list, i: Math.min(Math.max(0, idx | 0), list.length - 1), x0: null };
    el.addEventListener('click', (e) => { if (e.target === el) closeLightbox(); });
    el.addEventListener('touchstart', (e) => { lb.x0 = e.touches[0].clientX; }, { passive: true });
    el.addEventListener('touchend', (e) => { if (lb.x0 == null) return; const dx = e.changedTouches[0].clientX - lb.x0; lb.x0 = null; if (Math.abs(dx) > 50) nav(dx < 0 ? 1 : -1); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(el);
    drawLb();
  }
  function drawLb() {
    if (!lb) return;
    const im = lb.list[lb.i], n = lb.list.length;
    lb.el.innerHTML = `<img src="${esc(im.url)}" alt="공지 이미지 ${lb.i + 1}">
      <button type="button" class="ni-lb-x" aria-label="닫기" onclick="NoticeImages.closeLightbox()">✕</button>
      ${n > 1 ? `<button type="button" class="ni-lb-p" aria-label="이전" onclick="NoticeImages._nav(-1)">‹</button><button type="button" class="ni-lb-n" aria-label="다음" onclick="NoticeImages._nav(1)">›</button>` : ''}
      <div class="ni-lb-c">${lb.i + 1} / ${n}<a href="${esc(im.url)}" target="_blank" rel="noopener">원본 열기</a></div>`;
  }
  function nav(d) { if (!lb) return; const n = lb.list.length; lb.i = (lb.i + d + n) % n; drawLb(); }
  function onKey(e) { if (!lb) return; if (e.key === 'Escape') closeLightbox(); else if (e.key === 'ArrowLeft') nav(-1); else if (e.key === 'ArrowRight') nav(1); }
  function closeLightbox() { if (lb && lb.el) lb.el.remove(); lb = null; document.removeEventListener('keydown', onKey); }

  root.NoticeImages = {
    mountEditor, reset, count, hasNew, commit, deletePaths, gridHtml, openLightbox, closeLightbox, compress,
    _pick: pick, _remove: remove, _move: move, _nav: nav,
    isBusy: (ctx) => !!(st[ctx] && st[ctx].busy),
  };
})(typeof window !== 'undefined' ? window : globalThis);
