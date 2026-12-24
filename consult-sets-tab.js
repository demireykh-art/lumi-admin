/* ===========================================================
   consult-sets-tab.js — 「🩺 상담 차트」 세트 미리보기 패널 (2026-12-22 · Phase 2 2/2)
   -----------------------------------------------------------
   · consult-chart-tab.js 4번째 열 레일(#ccSetsRail) 안 #ccSetsMount 에 그려진다(12/24 4단 레이아웃) — render(el, host).
   · 순수 로직은 consult-sets-lib.js (window.ConsultSetsLib).
   · 기본 화면(2026-12-24 v2): **treatmentSets**(수가표 내부 오더 145건, VIP·HOT 제외) 3단 트리 — 카테고리 → 시술명 → 범위 leaf.
     where('active','==',true) 1회 읽기 · 클라이언트 정렬 · [＋] 1클릭 = 오더 1건(host.applyOrder) · 🕘 최근 사용 8개(localStorage).
     원천은 수가표 시트 하나 — 시트를 고치면 sync-price(30분) → sync-treatment-sets.mjs 가 반영한다. 이 패널은 쓰지 않는다.
   · ⚙ 관리(원장·상담 권한): 예전 세트 마스터 consultSets/{setId} — 아코디언·편집·베가스 붙여넣기 그대로(트리에서는 안 씀).
   · 단가 미입력 '가격 확인' 배지(0원 아님).
   · 편집(원장·상담 권한, host.canEdit): 이름·코드·단가·VAT·순서·활성·메모·구성(수가표 오더·진단 태그·텍스트) → consultSets 저장(updatedBy/At).
   · 📥 베가스 코드 붙여넣기 모달: ConsultSetsLib.parseFeeCodeTable → 고른 분류·하위 묶음에 **없는 ID 만** 새로 만든다(기존 세트 덮어쓰기 없음).
   ⛔ 환자 정보는 이 패널·컬렉션에 들어가지 않는다.
   =========================================================== */
(function () {
  'use strict';
  if (window.ConsultSetsTab) return;
  var SL = window.ConsultSetsLib;
  var CL = window.ConsultChartLib;

  var S = {
    sets: [], loaded: false, loading: null, err: '',
    q: '', open: { '시그니처': true }, selId: '', edit: null, manage: false,
    el: null, host: null, imp: null,
    // 📦 treatmentSets (수가표 내부 오더)
    ts: [], tsLoaded: false, tsLoading: null, tsErr: '', tsOpen: {}, recent: null
  };
  var TS_EMPTY = '수가표 연동 대기 중 — 시트 동기화 후 나타납니다';

  /* eslint-disable no-undef */
  function dbx() { try { return typeof db !== 'undefined' ? db : null; } catch (_) { return null; } }
  /* eslint-enable no-undef */
  function esc(s) { return CL ? CL.esc(s) : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function won(n) { return CL ? CL.won(n) : String(n); }
  function H() { return S.host || {}; }
  function toast(m) { if (H().toast) H().toast(m); }
  async function ask(m) { return H().ask ? H().ask(m) : window.confirm(m); }
  function byName() { return H().by ? H().by() : 'staff'; }
  function findSet(id) { for (var i = 0; i < S.sets.length; i++) if (S.sets[i].id === id) return S.sets[i]; return null; }
  /** 같은 베가스 코드를 쓰는 다른 세트 (코드 비교는 대소문자 무시) */
  function findByCode(code, exceptId) {
    var c = String(code || '').trim().toLowerCase();
    if (!c) return null;
    for (var i = 0; i < S.sets.length; i++) if (S.sets[i].id !== exceptId && String(S.sets[i].code || '').trim().toLowerCase() === c) return S.sets[i];
    return null;
  }

  function injectStyle() {
    if (document.getElementById('csStyle')) return;
    var st = document.createElement('style');
    st.id = 'csStyle';
    st.textContent = ''
      // 3층 하이라키(12/24): 패널 = 흰 카드 · 차콜 글자 · 3층 정보(개수·가격·배지·footer)는 --text-muted 작은 글씨 — staff.html :root 토큰만
      + '.cs-panel{border:1px solid var(--border,#e8e4df);border-radius:var(--r-sm,8px);padding:8px;margin:0 0 12px;background:var(--bg-card,#fff);color:var(--text,#2c2c2c)}'
      + '.cs-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap}'
      + '.cs-head b{font-size:.9rem}'
      + '.cs-in{flex:1;min-width:120px;padding:6px 8px;border:1px solid #d1d5db;border-radius:8px;font-size:.85rem;box-sizing:border-box}'
      + '.cs-btn{padding:5px 10px;border:1px solid #d1d5db;border-radius:8px;background:#fff;font-size:.8rem;cursor:pointer}'
      + '.cs-btn.pri{background:#2563eb;border-color:#2563eb;color:#fff}'
      + '.cs-btn.on{background:#eef2ff;border-color:#6366f1}'
      + '.cs-cat,.cs-sub{display:flex;width:100%;justify-content:space-between;align-items:center;border:0;background:none;padding:6px 4px;font-size:.85rem;font-weight:700;cursor:pointer;text-align:left}'
      + '.cs-sub{font-weight:600;padding-left:14px;color:#374151}'
      + '.cs-list{padding-left:6px}'
      + '.cs-row{display:flex;gap:6px;align-items:center;padding:3px 0}'
      + '.cs-name{flex:1;min-width:0;border:0;background:none;text-align:left;padding:4px;font-size:.84rem;cursor:pointer;border-radius:6px}'
      + '.cs-name.sel{background:#eef2ff}'
      + '.cs-code{color:#6b7280;font-size:.75rem;margin-left:4px}'
      + '.cs-pend{display:inline-block;background:#fef3c7;color:#92400e;border-radius:6px;padding:0 6px;font-size:.72rem;margin-left:4px;font-weight:600}'
      + '.cs-off{display:inline-block;background:#e5e7eb;color:#4b5563;border-radius:6px;padding:0 6px;font-size:.72rem;margin-left:4px}'
      + '.cs-empty{color:#9ca3af;font-size:.8rem;padding:4px 18px}'
      + '.cs-tree .cs-cat{font-size:12px;font-weight:800;padding:6px 2px;border-top:1px solid #f1eee9;color:var(--text,#2c2c2c);font-family:inherit}'
      + '.cs-tree .cs-cat:first-child{border-top:0}'
      + '.cs-tree .cs-sub{font-size:12px;font-weight:600;padding:4px 2px 4px 10px;color:var(--text,#2c2c2c);font-family:inherit}'
      + '.cs-tree .cs-cat,.cs-tree .cs-sub{justify-content:flex-start;gap:5px}'
      + '.cs-car{flex:0 0 auto;width:10px;color:var(--text-muted,#9a9a9a);font-size:10px}'
      + '.cs-lb{flex:1;min-width:0;text-align:left}'
      + '.cs-cn{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;min-width:21px;height:21px;box-sizing:border-box;padding:0 6px;border-radius:999px;background:#f1eee9;color:var(--text,#2c2c2c);font-size:11.5px;font-weight:800;font-variant-numeric:tabular-nums}'
      + '.cs-pn{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 4px;color:var(--text-muted,#9a9a9a);font-size:11px;font-weight:700;font-variant-numeric:tabular-nums}'
      + '.cs-n{color:var(--text-muted,#9a9a9a);font-size:10px;font-weight:600;margin-left:4px;font-variant-numeric:tabular-nums}'
      + '.cs-ts{display:flex;align-items:center;gap:6px;min-height:26px;padding:1px 2px 1px 10px}'
      + '.cs-ts.leaf{padding-left:22px}'
      + '.cs-ts.leaf .nm{font-size:11px}'
      + '.cs-ts .nm{flex:1;min-width:0;font-size:12px;line-height:1.3;word-break:keep-all;overflow-wrap:anywhere}'
      + '.cs-ts .nm .rg{color:var(--text-secondary,#6b6b6b);font-size:11px;margin-left:3px}'
      + '.cs-ts .nm .path{display:block;color:var(--text-muted,#9a9a9a);font-size:10px}'
      + '.cs-price{color:var(--text-secondary,#6b6b6b);font-size:11px;white-space:nowrap;font-variant-numeric:tabular-nums}'
      + '.cs-pp{color:var(--orange,#c4956a);font-size:10px;font-weight:700;white-space:nowrap}'
      + '.cs-int{display:inline-block;background:#f1ede7;color:var(--primary-dark,#7a6b5a);border-radius:4px;padding:0 4px;font-size:9.5px;font-weight:700;margin-left:4px;vertical-align:1px}'
      + '.cs-plus{flex:0 0 auto;width:20px;height:20px;padding:0;border:1px solid var(--border,#e8e4df);border-radius:5px;background:#fff;color:var(--text,#2c2c2c);font-size:13px;line-height:1;font-weight:700;cursor:pointer;font-family:inherit}'
      + '.cs-plus:hover{background:var(--text,#2c2c2c);border-color:var(--text,#2c2c2c);color:#fff}'
      + '.cs-sec{font-size:10.5px;font-weight:700;color:var(--text-muted,#9a9a9a);margin:6px 2px 2px}'
      + '.cs-recent{margin:0 0 6px;padding-bottom:4px;border-bottom:1px solid #f1eee9}'
      + '.cs-foot{margin-top:8px;padding-top:6px;border-top:1px solid #f1eee9;font-size:10px;color:var(--text-muted,#9a9a9a);line-height:1.4}'
      + '.cs-head .cs-cnt{font-size:10px;color:var(--text-muted,#9a9a9a);font-weight:600;flex:1}'
      + '.cs-head .cs-in{flex-basis:100%;order:3}'
      + '.cs-box{border:1px solid #e5e7eb;background:#fff;border-radius:8px;padding:8px;margin:6px 0}'
      + '.cs-box .ln{font-size:.82rem;margin:2px 0}'
      + '.cs-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}'
      + '.cs-lbl{display:block;font-size:.72rem;color:#6b7280;margin-bottom:2px}'
      + '.cs-muted{color:#6b7280;font-size:.78rem}'
      + '.cs-modal{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:10050;display:flex;align-items:center;justify-content:center;padding:16px}'
      + '.cs-modal .card{background:#fff;border-radius:12px;max-width:720px;width:100%;max-height:90vh;overflow:auto;padding:16px}'
      + '.cs-modal textarea{width:100%;min-height:140px;box-sizing:border-box;font-family:monospace;font-size:.78rem}'
      + '.cs-modal table{width:100%;border-collapse:collapse;font-size:.78rem}.cs-modal td,.cs-modal th{border-bottom:1px solid #eee;padding:3px 4px;text-align:left}'
      + '@media (max-width:767.98px){'
      +   '.cs-panel{padding:8px}'
      +   '.cs-btn,.cs-cat,.cs-sub,.cs-name,.cs-in{min-height:48px}'
      +   '.cs-in{font-size:16px}.cs-ts{min-height:48px}.cs-plus{width:40px;height:40px;font-size:18px}'
      +   '.cs-row{gap:8px}'
      +   '.cs-grid{grid-template-columns:1fr}'
      +   '.cs-modal{padding:8px}.cs-modal .card{padding:16px;max-height:94vh}'
      + '}';
    document.head.appendChild(st);
  }

  // ── 데이터 ──
  /** 📦 treatmentSets — 수가표 내부 오더 (active 만, 클라이언트에서 showInSetTree·VIP/HOT 방어 필터 + 정렬) */
  async function load(force) {
    if (S.tsLoaded && !force) return;
    if (S.tsLoading && !force) return S.tsLoading;
    var d = dbx();
    if (!d) { S.tsErr = 'DB 없음'; return; }
    S.tsLoading = (async function () {
      try {
        var snap = await d.collection('treatmentSets').where('active', '==', true).get();
        S.ts = SL.visibleOrders(snap.docs.map(function (x) { var o = x.data() || {}; o.id = x.id; return o; }));
        S.tsErr = '';
        S.tsLoaded = true;
      } catch (e) {
        S.tsErr = (e && e.code === 'permission-denied') ? '세트 규칙 미배포(treatmentSets) — 잠시 뒤 다시 시도' : ('수가표 오더 불러오기 실패: ' + (e && e.message || e));
        console.warn('[treatmentSets]', e && e.message || e);
      } finally { S.tsLoading = null; }
    })();
    await S.tsLoading;
    draw();
  }
  /** ⚙ 관리 — 예전 세트 마스터 consultSets (편집 UI 보존용) */
  async function loadSets(force) {
    if (S.loaded && !force) return;
    if (S.loading && !force) return S.loading;
    var d = dbx();
    if (!d) { S.err = 'DB 없음'; return; }
    S.loading = (async function () {
      try {
        var snap = await d.collection('consultSets').get();
        S.sets = snap.docs.map(function (x) { return SL.normalizeSet(x.data(), x.id); });
        S.err = '';
        S.loaded = true;
      } catch (e) {
        S.err = (e && e.code === 'permission-denied') ? '세트 규칙 미배포(consultSets) — 잠시 뒤 다시 시도' : ('세트 불러오기 실패: ' + (e && e.message || e));
        console.warn('[consultSets]', e && e.message || e);
      } finally { S.loading = null; }
    })();
    await S.loading;
    draw();
  }

  // ── 그리기 ──
  function badges(s) {
    return (SL.setNeedsPrice(s) ? '<span class="cs-pend">가격 확인</span>' : '<span class="cs-code">' + (s.price != null && !s.items.some(function (i) { return i.kind === 'order'; }) ? won(s.price) + '원' : '') + '</span>')
      + (s.active === false ? '<span class="cs-off">꺼짐</span>' : '');
  }
  function rowHtml(s) {
    var h = H();
    return '<div class="cs-row"><button type="button" class="cs-name' + (S.selId === s.id ? ' sel' : '') + '" data-cs="pick" data-id="' + esc(s.id) + '">'
      + esc(s.name) + (s.code ? '<span class="cs-code">' + esc(s.code) + '</span>' : '') + badges(s) + '</button>'
      + (h.canOrder && s.active !== false ? '<button type="button" class="cs-btn pri" data-cs="add" data-id="' + esc(s.id) + '" title="오더에 추가">＋ 오더</button>' : '')
      + '</div>' + (S.selId === s.id ? detailHtml(s) : '');
  }
  function detailHtml(s) {
    if (S.edit && S.edit.id === s.id) return editHtml();
    var items = s.items || [];
    var h = '<div class="cs-box">';
    h += '<div class="ln"><b>' + esc(s.name) + '</b> ' + (s.code ? '<span class="cs-code">' + esc(s.code) + '</span>' : '') + '</div>';
    h += '<div class="ln">단가: ' + (s.price == null ? '<span class="cs-pend">가격 확인</span>' : won(s.price) + '원') + ' · ' + (s.vatIncluded === false ? '비과세' : (s.vatIncluded === true ? '과세(VAT 포함)' : 'VAT 미정')) + '</div>';
    h += items.length ? items.map(function (it) {
      if (it.kind === 'order') return '<div class="ln">· 오더 ' + esc(it.procName || it.code || '(이름 없음)') + (it.qty > 1 ? ' ×' + it.qty : '') + ' — ' + (it.price == null ? '<span class="cs-pend">가격 확인</span>' : won(it.price) + '원') + '</div>';
      if (it.kind === 'diagnosis') return '<div class="ln">· 진단 #' + esc(it.tag) + '</div>';
      return '<div class="ln">· 노트 ' + esc(it.text.split('\n')[0]) + '</div>';
    }).join('') : '<div class="cs-muted">구성 없음 — 세트 자체가 오더 1건으로 들어갑니다</div>';
    if (s.memo) h += '<div class="ln cs-muted">📝 ' + esc(s.memo) + '</div>';
    if (s.feeScheduleRef) h += '<div class="ln cs-muted">수가표 참고: ' + esc(s.feeScheduleRef) + '</div>';
    h += '<div class="cs-row" style="justify-content:flex-end">'
      + (H().canOrder && s.active !== false ? '<button type="button" class="cs-btn pri" data-cs="add" data-id="' + esc(s.id) + '">＋ 오더 추가</button>' : '')
      + (H().canEdit ? '<button type="button" class="cs-btn" data-cs="edit" data-id="' + esc(s.id) + '">✏️ 편집</button>' : '')
      + '</div></div>';
    return h;
  }
  function opt(v, label, cur) { return '<option value="' + esc(v) + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + esc(label) + '</option>'; }
  function editHtml() {
    var e = S.edit;
    var info = SL.catInfo(e.cat);
    var h = '<div class="cs-box" data-cs-edit="1">';
    h += '<div class="cs-grid">'
      + '<div><label class="cs-lbl">세트명</label><input class="cs-in" data-f="name" value="' + esc(e.name) + '"></div>'
      + '<div><label class="cs-lbl">코드(20자)</label><input class="cs-in" data-f="code" maxlength="20" value="' + esc(e.code) + '"' + (e.isNew ? '' : ' readonly title="문서 ID 가 고정이라 코드는 새 세트로 만드세요"') + '></div>'
      + '<div><label class="cs-lbl">분류</label><select class="cs-in" data-f="cat"' + (e.isNew ? '' : ' disabled') + '>' + SL.CATEGORIES.map(function (c) { return opt(c.cat, c.cat, e.cat); }).join('') + '</select></div>'
      + '<div><label class="cs-lbl">하위 묶음</label><select class="cs-in" data-f="sub">' + opt('', '(없음)', e.sub) + (info ? info.subs.map(function (x) { return opt(x, x, e.sub); }).join('') : '') + '</select></div>'
      + '<div><label class="cs-lbl">단가(원, VAT 포함 합계 · 비우면 가격 확인)</label><input class="cs-in" data-f="price" inputmode="numeric" value="' + (e.price == null ? '' : won(e.price)) + '" placeholder="가격 확인"></div>'
      + '<div><label class="cs-lbl">과세</label><select class="cs-in" data-f="vatIncluded">' + opt('', '미정', e.vatIncluded == null ? '' : String(e.vatIncluded)) + opt('true', '과세(VAT 포함)', String(e.vatIncluded)) + opt('false', '비과세', String(e.vatIncluded)) + '</select></div>'
      + '<div><label class="cs-lbl">순서</label><input class="cs-in" data-f="order" inputmode="numeric" value="' + esc(e.order) + '"></div>'
      + '<div><label class="cs-lbl">활성</label><select class="cs-in" data-f="active">' + opt('true', '켜짐', String(e.active)) + opt('false', '꺼짐(목록에서 숨김)', String(e.active)) + '</select></div>'
      + '</div>';
    h += '<div style="margin-top:6px"><label class="cs-lbl">메모</label><input class="cs-in" style="width:100%" data-f="memo" value="' + esc(e.memo) + '"></div>';
    h += '<div style="margin-top:6px"><label class="cs-lbl">구성 (비우면 세트 자체가 오더 1건)</label>';
    h += e.items.length ? e.items.map(function (it, i) {
      var label = it.kind === 'order' ? '오더 ' + (it.procName || it.code) : (it.kind === 'diagnosis' ? '진단 #' + it.tag : '노트 ' + it.text.split('\n')[0]);
      return '<div class="cs-row"><span style="flex:1;font-size:.82rem">' + esc(label) + '</span>'
        + (it.kind === 'order' ? '<input class="cs-in" style="max-width:120px" data-item-price="' + i + '" inputmode="numeric" value="' + (it.price == null ? '' : won(it.price)) + '" placeholder="가격 확인">' : '')
        + '<button type="button" class="cs-btn" data-cs="itemDel" data-id="' + i + '">×</button></div>';
    }).join('') : '<div class="cs-muted">구성 없음</div>';
    h += '<div class="cs-row"><input class="cs-in" id="csItemQ" placeholder="🔍 수가표에서 오더 추가" autocomplete="off"></div><div id="csItemRes"></div>';
    h += '<div class="cs-row"><input class="cs-in" id="csItemText" placeholder="노트 줄 또는 #진단태그" autocomplete="off"><button type="button" class="cs-btn" data-cs="itemText">추가</button></div>';
    h += '</div>';
    h += '<div class="cs-row" style="justify-content:flex-end;margin-top:6px"><button type="button" class="cs-btn" data-cs="editCancel">취소</button><button type="button" class="cs-btn pri" data-cs="editSave">💾 세트 저장</button></div>';
    h += '</div>';
    return h;
  }
  function groupHtml(g) {
    var open = !!S.open[g.cat];
    var h = '<button type="button" class="cs-cat" data-cs="toggle" data-id="' + esc(g.cat) + '"><span>' + esc(g.cat) + ' <span class="cs-code">' + g.count + '</span></span><span>' + (open ? '▾' : '▸') + '</span></button>';
    if (!open) return h;
    h += '<div class="cs-list">';
    h += g.direct.map(rowHtml).join('');
    g.subs.forEach(function (sg) {
      var key = g.cat + '|' + sg.sub, so = !!S.open[key];
      h += '<button type="button" class="cs-sub" data-cs="toggle" data-id="' + esc(key) + '"><span>' + esc(sg.sub) + ' <span class="cs-code">' + sg.sets.length + '</span></span><span>' + (so ? '▾' : '▸') + '</span></button>';
      if (!so) return;
      h += sg.sets.length ? sg.sets.map(rowHtml).join('') : '<div class="cs-empty">비어 있음' + (H().canEdit ? ' — 원장·실장이 채워 주세요' : '') + '</div>';
      if (S.manage && H().canEdit) h += '<div class="cs-row" style="padding-left:18px"><button type="button" class="cs-btn" data-cs="new" data-cat="' + esc(g.cat) + '" data-sub="' + esc(sg.sub) + '">＋ 세트 추가</button></div>';
    });
    if (!g.direct.length && !g.subs.length) h += '<div class="cs-empty">비어 있음</div>';
    if (S.manage && H().canEdit && g.cat !== '기타') h += '<div class="cs-row"><button type="button" class="cs-btn" data-cs="new" data-cat="' + esc(g.cat) + '" data-sub="">＋ ' + esc(g.cat) + ' 세트 추가</button></div>';
    h += '</div>';
    return h;
  }
  // ── 📦 수가표 오더 트리 ──
  function recentIds() {
    if (S.recent) return S.recent;
    var raw = null;
    try { raw = window.localStorage.getItem(SL.RECENT_KEY); } catch (_) { raw = null; }
    S.recent = SL.parseRecent(raw);
    return S.recent;
  }
  function rememberRecent(id) {
    S.recent = SL.pushRecent(recentIds(), id);
    try { window.localStorage.setItem(SL.RECENT_KEY, JSON.stringify(S.recent)); } catch (_) { /* 저장 못 해도 오더는 들어감 */ }
  }
  function findTs(id) { for (var i = 0; i < S.ts.length; i++) if (S.ts[i].id === id) return S.ts[i]; return null; }
  function tsPrice(o) {
    var t = SL.orderPriceText(o);
    return t ? '<span class="cs-price">' + esc(t) + '</span>' : '<span class="cs-pp">가격 확인</span>';
  }
  /** 미세 배지: 원내만 → 원내 · 숨김 → 숨김 (홈페이지 비노출). VIP·HOT 은 트리에 없다 */
  function tsBadges(o) {
    return (o.visibility === '원내만' ? '<span class="cs-int" title="원내 전용 · 홈페이지 비노출">원내</span>' : '')
      + (o.visibility === '숨김' ? '<span class="cs-int" title="홈페이지 숨김 · 내부 오더">숨김</span>' : '');
  }
  function tsAddBtn(o) {
    return H().canOrder ? '<button type="button" class="cs-plus" data-cs="tsAdd" data-id="' + esc(o.id) + '" title="' + esc(SL.tsLabel(o)) + ' 오더 추가" aria-label="추가">＋</button>' : '';
  }
  /** 한 줄: 이름(+범위) · 배지 · 가격 · ＋ */
  function tsLine(o, nameHtml, cls) {
    return '<div class="cs-ts' + (cls ? ' ' + cls : '') + '"><span class="nm">' + nameHtml + tsBadges(o) + '</span>' + tsPrice(o) + tsAddBtn(o) + '</div>';
  }
  function tsLeafRow(o, text) { return tsLine(o, esc(text), 'leaf'); }
  function tsCounts() {
    var internal = 0;
    S.ts.forEach(function (o) { if (o.visibility === '숨김' || o.visibility === '원내만') internal++; });
    return { total: S.ts.length, shown: S.ts.length - internal, internal: internal };
  }
  function tsFootHtml() {
    var c = tsCounts();
    return '<div class="cs-foot">수가표 자동 연동 · 노출 ' + c.shown + ' + 내부 ' + c.internal + ' · 30분 내 반영</div>';
  }
  function tsTreeHtml() {
    var h = '';
    var rec = recentIds().map(findTs).filter(Boolean);
    if (rec.length && H().canOrder) {
      h += '<div class="cs-recent"><div class="cs-sec">⭐ 최근 사용</div>' + rec.map(function (o) {
        return tsLine(o, esc(o.name) + (o.range ? '<span class="rg">' + esc(o.range) + '</span>' : ''), '');
      }).join('') + '</div>';
    }
    h += '<div class="cs-tree">';
    SL.buildOrderTree(S.ts).forEach(function (c) {
      var open = !!S.tsOpen[c.cat];
      h += '<button type="button" class="cs-cat" data-cs="tsToggle" data-id="' + esc(c.cat) + '" aria-expanded="' + (open ? 'true' : 'false') + '"><span class="cs-car" aria-hidden="true">' + (open ? '▾' : '▸') + '</span><span class="cs-lb">' + esc(c.cat) + '</span><span class="cs-cn">' + c.count + '</span></button>';
      if (!open) return;
      c.names.forEach(function (n) {
        if (n.leaves.length === 1) {                   // 범위 1개 = 시술명 줄에서 바로 ＋
          var o = n.leaves[0];
          h += tsLine(o, esc(n.name) + (SL.tsLeaf(o) !== '(기본)' ? '<span class="rg">' + esc(SL.tsLeaf(o)) + '</span>' : ''), '');
          return;
        }
        var key = c.cat + '|' + n.name, no = !!S.tsOpen[key];
        h += '<button type="button" class="cs-sub" data-cs="tsToggle" data-id="' + esc(key) + '" aria-expanded="' + (no ? 'true' : 'false') + '"><span class="cs-car" aria-hidden="true">' + (no ? '▾' : '▸') + '</span><span class="cs-lb">' + esc(n.name) + '</span><span class="cs-pn">' + n.count + '</span></button>';
        if (no) n.leaves.forEach(function (o) { h += tsLeafRow(o, SL.tsLeaf(o)); });
      });
    });
    h += '</div>';
    return h;
  }
  function tsBodyHtml() {
    if (S.tsErr) return '<div class="cs-muted" style="color:var(--orange,#c4956a)">⚠ ' + esc(S.tsErr) + '</div>';
    if (!S.tsLoaded) return '<div class="cs-muted">수가표 오더 불러오는 중…</div>';
    if (!S.ts.length) return '<div class="cs-muted" id="csEmpty">' + TS_EMPTY + '</div>';
    if (S.q.trim()) {
      var res = SL.searchOrders(S.ts, S.q, 40);
      return (res.length ? res.map(function (o) {
        return tsLine(o, '<span class="path">' + esc(o.cat) + '</span>' + esc(o.name) + (o.range ? '<span class="rg">' + esc(o.range) + '</span>' : ''), '');
      }).join('') : '<div class="cs-muted">검색 결과 없음</div>') + tsFootHtml();
    }
    return tsTreeHtml() + tsFootHtml();
  }
  function bodyHtml() {
    if (!S.manage) return tsBodyHtml();
    if (S.err) return '<div class="cs-muted" style="color:#b45309">⚠ ' + esc(S.err) + '</div>';
    if (!S.loaded) return '<div class="cs-muted">세트 불러오는 중…</div>';
    var list = S.sets.slice();
    if (S.edit && S.edit.isNew && !findSet(S.edit.id)) list.push(SL.normalizeSet(S.edit, S.edit.id));
    if (S.q.trim()) {
      var res = SL.searchSets(list, S.q, 30);
      return res.length ? res.map(function (s) { return '<div class="cs-muted" style="margin-top:4px">' + esc(s.cat) + (s.sub ? ' › ' + esc(s.sub) : '') + '</div>' + rowHtml(s); }).join('') : '<div class="cs-muted">검색 결과 없음</div>';
    }
    var empty = !list.length ? '<div class="cs-muted" id="csEmpty" style="margin:4px 0 8px">세트가 아직 등록되지 않았습니다.' + (H().canEdit ? ' ⚙ 관리에서 추가하거나 베가스 코드를 붙여넣어 주세요.' : '') + '</div>' : '';
    return empty + SL.buildAccordion(list, { includeInactive: S.manage }).map(groupHtml).join('');
  }
  function draw() {
    var el = S.el;
    if (!el || !el.isConnected) return;
    var body = el.querySelector('#csBody');
    if (body) body.innerHTML = bodyHtml();
    var cnt = el.querySelector('#csCount');           // 검색창은 다시 만들지 않는다(타이핑 중 포커스 유지)
    if (cnt) cnt.textContent = S.manage ? '' : (S.tsLoaded ? '수가표 ' + S.ts.length + '개 오더' : '');
  }
  function shell() {
    var h = H();
    return '<div class="cs-panel">'
      + '<div class="cs-head"><b>📦 ' + (S.manage ? '세트 마스터' : '세트') + '</b><span class="cs-cnt" id="csCount"></span>'
      // ⚙ 관리 · 📥 베가스 붙여넣기는 트리에서 뺐다(12/24 3층 하이라키). 예전 consultSets 편집 UI 는 ConsultSetsTab.manage(true) 로만 연다(보존)
      + (h.canEdit && S.manage ? '<button type="button" class="cs-btn on" data-cs="manage">⚙ 관리 닫기</button><button type="button" class="cs-btn" data-cs="import">📥 베가스 코드 붙여넣기</button>' : '')
      + '<button type="button" class="cs-btn" data-cs="reload" title="수가표 오더 다시 불러오기" aria-label="다시 불러오기">↻</button>'
      + '<input type="search" class="cs-in" id="csQ" placeholder="' + (S.manage ? '세트명·코드·분류 검색' : '🔍 시술명·범위·분류 검색') + '" autocomplete="off" value="' + esc(S.q) + '"></div>'
      + '<div id="csBody"></div></div>';
  }

  // ── 편집 ──
  function startEdit(s, isNew) {
    S.edit = JSON.parse(JSON.stringify(s));
    S.edit.isNew = !!isNew;
    S.selId = s.id;
  }
  function absorbEdit() {
    var e = S.edit, box = S.el && S.el.querySelector('[data-cs-edit]');
    if (!e || !box) return;
    var f = function (k) { var x = box.querySelector('[data-f="' + k + '"]'); return x ? x.value : undefined; };
    if (f('name') !== undefined) e.name = f('name').trim();
    if (e.isNew && f('code') !== undefined) e.code = f('code').trim();
    if (e.isNew && f('cat') !== undefined) e.cat = f('cat');
    if (f('sub') !== undefined) e.sub = f('sub');
    var p = f('price');
    if (p !== undefined) { var n = SL.parseMoney(p); e.price = n == null || isNaN(n) ? null : n; }
    var v = f('vatIncluded'); e.vatIncluded = v === 'true' ? true : (v === 'false' ? false : null);
    if (f('order') !== undefined) e.order = Number(String(f('order')).replace(/[^\d.\-]/g, '')) || 0;
    e.active = f('active') !== 'false';
    if (f('memo') !== undefined) e.memo = f('memo');
    var ips = box.querySelectorAll('[data-item-price]');
    for (var i = 0; i < ips.length; i++) {
      var idx = Number(ips[i].getAttribute('data-item-price')), m = SL.parseMoney(ips[i].value);
      if (e.items[idx]) e.items[idx].price = m == null || isNaN(m) ? null : m;
    }
  }
  async function saveEdit() {
    absorbEdit();
    var e = S.edit; if (!e) return;
    var d = dbx(); if (!d) return;
    var s = SL.normalizeSet(e, e.isNew ? SL.setIdFor(e.cat, e.code, e.name, e.sub) : e.id);
    var errs = SL.validateSet(s);
    if (errs.length) { alert('세트를 저장할 수 없어요: ' + errs.join(', ')); return; }
    if (e.isNew && findSet(s.id)) { alert('같은 ID 의 세트가 이미 있어요(' + s.id + '). 코드를 바꾸거나 기존 세트를 편집하세요.'); return; }
    var dup = e.isNew ? findByCode(s.code, s.id) : null;
    if (dup) { alert('코드 ' + s.code + ' 는 이미 「' + dup.cat + ' › ' + dup.name + '」 세트가 쓰고 있어요.'); return; }
    var docData = { cat: s.cat, sub: s.sub, name: s.name, code: s.code, order: s.order, active: s.active, price: s.price, vatIncluded: s.vatIncluded,
      feeScheduleRef: s.feeScheduleRef, items: s.items, memo: s.memo, updatedAt: new Date().toISOString(), updatedBy: byName() };
    try {
      await d.collection('consultSets').doc(s.id).set(docData, { merge: true });
      var cur = findSet(s.id);
      var saved = SL.normalizeSet(docData, s.id);
      if (cur) S.sets[S.sets.indexOf(cur)] = saved; else S.sets.push(saved);
      S.edit = null; S.selId = s.id;
      toast('📦 세트 저장됨');
      draw();
    } catch (err) { alert('세트 저장 실패: ' + (err && err.message || err)); }
  }
  function renderItemResults() {
    var res = S.el && S.el.querySelector('#csItemRes'), inp = S.el && S.el.querySelector('#csItemQ');
    if (!res || !inp) return;
    var q = inp.value.trim();
    var procs = (H().procs && H().procs()) || [];
    if (!q) { res.innerHTML = ''; return; }
    var list = CL ? CL.searchProcs(procs, q, H().displayName, 8) : [];
    res.innerHTML = list.length ? list.map(function (p) {
      return '<button type="button" class="cs-btn" style="display:block;width:100%;text-align:left;margin:2px 0" data-cs="itemProc" data-id="' + esc(p.procId) + '">' + esc(H().displayName ? H().displayName(p) : p.name) + ' · ' + won(p.price) + '원</button>';
    }).join('') : '<div class="cs-muted">수가표 결과 없음</div>';
  }

  // ── 베가스 코드 붙여넣기 ──
  function openImport() {
    closeImport();
    S.imp = { result: null, cat: '운영', sub: '' };
    var m = document.createElement('div');
    m.className = 'cs-modal'; m.id = 'csImportModal';
    m.innerHTML = '<div class="card" role="dialog" aria-label="베가스 코드 붙여넣기">'
      + '<b>📥 베가스 기타비급여코드 붙여넣기</b>'
      + '<div class="cs-muted" style="margin:6px 0">베가스 설정 › 기타비급여코드 목록을 엑셀로 내려받아 표를 복사해 붙여넣거나 CSV 를 붙여넣으세요. 헤더(코드·명칭·단가·VAT·과세 …)가 있어야 합니다. '
      + '단가 = 공급가, VAT = 부가세액 → 세트 단가 = 합계. 이미 있는 세트(같은 ID)는 건드리지 않습니다. 환자 정보는 붙여넣지 마세요.</div>'
      + '<textarea id="csImpText" placeholder="코드\t명칭\t단가\tVAT\t과세"></textarea>'
      + '<div class="cs-grid" style="margin-top:6px"><div><label class="cs-lbl">분류</label><select class="cs-in" id="csImpCat">' + SL.CATEGORIES.map(function (c) { return opt(c.cat, c.cat, '운영'); }).join('') + '</select></div>'
      + '<div><label class="cs-lbl">하위 묶음</label><select class="cs-in" id="csImpSub"></select></div></div>'
      + '<div id="csImpPrev" style="margin-top:8px"></div>'
      + '<div class="cs-row" style="justify-content:flex-end;margin-top:8px"><button type="button" class="cs-btn" data-csi="close">닫기</button><button type="button" class="cs-btn" data-csi="parse">미리보기</button><button type="button" class="cs-btn pri" data-csi="apply">새 세트로 가져오기</button></div>'
      + '</div>';
    document.body.appendChild(m);
    fillImpSub();
    m.addEventListener('click', onImportClick);
    m.querySelector('#csImpCat').addEventListener('change', function () { fillImpSub(); previewImport(); });
    m.querySelector('#csImpSub').addEventListener('change', previewImport);
  }
  function closeImport() { var m = document.getElementById('csImportModal'); if (m) m.remove(); S.imp = null; }
  function fillImpSub() {
    var cat = document.getElementById('csImpCat').value, info = SL.catInfo(cat);
    document.getElementById('csImpSub').innerHTML = opt('', '(없음)', '') + (info ? info.subs.map(function (x) { return opt(x, x, ''); }).join('') : '');
  }
  function importPlan() {
    var text = document.getElementById('csImpText').value;
    var cat = document.getElementById('csImpCat').value, sub = document.getElementById('csImpSub').value;
    var r = SL.parseFeeCodeTable(text);
    var base = 0;
    S.sets.forEach(function (s) { if (s.cat === cat && s.sub === sub && s.order > base) base = s.order; });
    var rows = r.items.map(function (it, i) {
      var s = SL.feeItemToSet(it, cat, sub, base + (i + 1) * 10);
      return { item: it, set: s, exists: !!(findSet(s.id) || findByCode(s.code)) };
    });
    return { r: r, rows: rows, cat: cat, sub: sub };
  }
  function previewImport() {
    var p = importPlan(), el = document.getElementById('csImpPrev');
    if (!el) return p;
    var fresh = p.rows.filter(function (x) { return !x.exists; });
    var h = '<div class="cs-muted">읽은 행 ' + p.r.items.length + ' · 새 세트 ' + fresh.length + ' · 이미 있음(건너뜀) ' + (p.rows.length - fresh.length) + ' · 오류 ' + p.r.errors.length + ' · 단가 미입력 ' + fresh.filter(function (x) { return x.set.price == null; }).length + '</div>';
    if (p.rows.length) h += '<table><tr><th>코드</th><th>명칭</th><th>공급가</th><th>VAT</th><th>합계</th><th></th></tr>' + p.rows.slice(0, 200).map(function (x) {
      var it = x.item;
      return '<tr><td>' + esc(it.code) + '</td><td>' + esc(it.name) + '</td><td>' + (it.supplyPrice == null ? '' : won(it.supplyPrice)) + '</td><td>' + (it.vatAmount == null ? '' : won(it.vatAmount)) + (it.vatComputed ? '*' : '') + '</td><td>' + (it.price == null ? '<span class="cs-pend">가격 확인</span>' : won(it.price)) + '</td><td>' + (x.exists ? '건너뜀' : (it.taxable === false ? '비과세' : '')) + '</td></tr>';
    }).join('') + '</table>';
    if (p.r.errors.length) h += '<div style="color:#b91c1c;font-size:.78rem;margin-top:6px">' + p.r.errors.slice(0, 50).map(function (e) { return (e.row ? e.row + '행 ' : '') + esc(e.message); }).join('<br>') + '</div>';
    el.innerHTML = h;
    return p;
  }
  async function applyImport() {
    var p = previewImport();
    var fresh = p.rows.filter(function (x) { return !x.exists; });
    if (!fresh.length) { alert('새로 만들 세트가 없어요.'); return; }
    if (!(await ask('「' + p.cat + (p.sub ? ' › ' + p.sub : '') + '」에 새 세트 ' + fresh.length + '건을 만들까요? (기존 세트는 그대로)'))) return;
    var d = dbx(); if (!d) return;
    var now = new Date().toISOString(), by = byName();
    try {
      for (var i = 0; i < fresh.length; i += 400) {
        var batch = d.batch();
        fresh.slice(i, i + 400).forEach(function (x) {
          var s = x.set;
          batch.set(d.collection('consultSets').doc(s.id), { cat: s.cat, sub: s.sub, name: s.name, code: s.code, order: s.order, active: true,
            price: s.price, vatIncluded: s.vatIncluded, feeScheduleRef: '', items: [], memo: '', updatedAt: now, updatedBy: by }, { merge: true });
        });
        await batch.commit();
      }
      toast('📥 세트 ' + fresh.length + '건 가져옴');
      closeImport();
      S.open[p.cat] = true; if (p.sub) S.open[p.cat + '|' + p.sub] = true;
      await loadSets(true);
    } catch (e) { alert('가져오기 실패: ' + (e && e.message || e)); }
  }
  function onImportClick(ev) {
    var t = ev.target.closest('[data-csi]');
    if (ev.target.id === 'csImportModal') { closeImport(); return; }
    if (!t) return;
    var a = t.getAttribute('data-csi');
    if (a === 'close') closeImport();
    else if (a === 'parse') previewImport();
    else if (a === 'apply') applyImport();
  }

  // ── 이벤트 ──
  async function onClick(ev) {
    var t = ev.target.closest('[data-cs]');
    if (!t) return;
    ev.stopPropagation();
    var a = t.getAttribute('data-cs'), id = t.getAttribute('data-id');
    switch (a) {
      case 'toggle': S.open[id] = !S.open[id]; draw(); break;
      case 'tsToggle': S.tsOpen[id] = !S.tsOpen[id]; draw(); break;
      case 'tsAdd': {
        var ts = findTs(id);
        if (!ts || !H().canOrder || !H().applyOrder) break;
        H().applyOrder(ts);
        rememberRecent(ts.id);
        if (!S.q.trim()) draw();                     // 검색 중이면 결과 목록을 그대로 둔다
        break;
      }
      case 'pick':
        if (S.edit && S.edit.id !== id && !(await ask('편집 중인 세트를 저장하지 않고 닫을까요?'))) break;
        if (S.edit) S.edit = null;
        S.selId = S.selId === id ? '' : id; draw(); break;
      case 'add': { var s = findSet(id); if (s && H().applySet) H().applySet(s); break; }
      case 'edit': { var se = findSet(id); if (se) { startEdit(se, false); draw(); } break; }
      case 'editCancel': S.edit = null; draw(); break;
      case 'editSave': await saveEdit(); break;
      case 'new': {
        var cat = t.getAttribute('data-cat'), sub = t.getAttribute('data-sub') || '';
        var base = 0; S.sets.forEach(function (x) { if (x.cat === cat && x.sub === sub && x.order > base) base = x.order; });
        var ns = SL.normalizeSet({ cat: cat, sub: sub, name: '', code: '', order: base + 10 }, 'new_' + Date.now().toString(36));
        startEdit(ns, true); S.q = ''; var qi = S.el.querySelector('#csQ'); if (qi) qi.value = '';
        S.open[cat] = true; if (sub) S.open[cat + '|' + sub] = true;
        draw(); break;
      }
      case 'itemDel': absorbEdit(); S.edit.items.splice(Number(id), 1); draw(); break;
      case 'itemText': {
        absorbEdit();
        var ti = S.el.querySelector('#csItemText'), v = ti ? ti.value.trim() : '';
        if (!v) break;
        if (/^#\S/.test(v) && v.indexOf('\n') < 0 && v.length <= 61) S.edit.items.push({ kind: 'diagnosis', tag: v.slice(1).trim(), kcd: '' });
        else S.edit.items.push({ kind: 'text', text: v });
        draw(); break;
      }
      case 'itemProc': {
        absorbEdit();
        var procs = (H().procs && H().procs()) || [], p = null;
        for (var i = 0; i < procs.length; i++) if (procs[i].procId === id) p = procs[i];
        if (p) S.edit.items.push({ kind: 'order', procId: p.procId, procName: H().displayName ? H().displayName(p) : (p.name || ''), code: p.code || '', qty: 1,
          price: p.price != null && isFinite(Number(p.price)) ? Math.round(Number(p.price)) : null, vatIncluded: p.vatIncluded !== false });
        draw(); break;
      }
      case 'manage': S.manage = !S.manage; S.el.innerHTML = shell(); draw(); if (S.manage && !S.loaded) loadSets(false); break;
      case 'import': openImport(); break;
      case 'reload': if (S.manage) await loadSets(true); else await load(true); break;
    }
  }
  function onInput(ev) {
    ev.stopPropagation();                              // 상담 차트 draft 를 '미저장' 으로 만들지 않게
    if (ev.target.id === 'csQ') { S.q = ev.target.value; draw(); }
    else if (ev.target.id === 'csItemQ') renderItemResults();
  }
  function stop(ev) { ev.stopPropagation(); }
  function onKey(ev) {
    ev.stopPropagation();
    if (ev.key !== 'Enter' || ev.isComposing) return;
    if (ev.target.id === 'csItemText') { ev.preventDefault(); var b = S.el.querySelector('[data-cs=itemText]'); if (b) b.click(); }
  }

  /**
   * host: { canOrder, canEdit, applyOrder(treatmentSet), applySet(set), procs(), displayName(p), by(), toast(m), ask(m) }
   */
  function render(el, host) {
    if (!el || !SL) return;
    injectStyle();
    S.el = el; S.host = host || {};
    el.innerHTML = shell();
    el.addEventListener('click', onClick);
    el.addEventListener('input', onInput);
    el.addEventListener('change', stop);
    el.addEventListener('keydown', onKey);
    draw();
    if (!S.tsLoaded) load(false);
    if (S.manage && !S.loaded) loadSets(false);
  }

  /** 예전 세트 마스터(consultSets) 편집 화면 — 트리 헤더에서 뺀 뒤 복구·관리용 진입점 (원장·상담 권한일 때만) */
  function manage(on) {
    if (!S.el || !H().canEdit) return false;
    S.manage = on !== false; S.el.innerHTML = shell(); draw();
    if (S.manage && !S.loaded) loadSets(false);
    return true;
  }
  window.ConsultSetsTab = { render: render, manage: manage, reload: function () { return S.manage ? loadSets(true) : load(true); }, _state: S };
})();
