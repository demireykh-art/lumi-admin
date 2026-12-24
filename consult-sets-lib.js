/* ===========================================================
   consult-sets-lib.js — 「🩺 상담 차트」 세트 마스터(consultSets) 순수 로직 (2026-12-22 · Phase 2 2/2)
   -----------------------------------------------------------
   화면·Firestore 없음 (Node 테스트: test/consult/consult-sets.test.mjs).
   화면은 consult-sets-tab.js (window.ConsultSetsTab), 시드는 scripts/seed-consult-sets.mjs.

   · 카테고리 트리(CATEGORIES — consult-sets-master.json 과 같아야 함, 테스트가 확인)
   · 문서 ID(setIdFor) · 정규화(normalizeSet) · 정렬·아코디언(buildAccordion) · 검색(searchSets)
   · 세트 → 오더(setToOrders — ConsultChartLib.orderFromProc 와 같은 필드 + setId·setName·pricePending)
   · 단가 미입력(isPricePending·pendingCount) — price:null 은 0원이 아니다. 합계에서 빼고 저장 전에 채운다.
   · 시드 계획(planSeedSets — 비어 있는 필드만 채움, 멱등)
   · 베가스 기타비급여코드 CSV/TSV 파서(parseFeeCodeTable·parseFeeCodeRows)
   · v2 (2026-12-24): 수가표 내부 오더 treatmentSets 3단 트리(buildOrderTree) · 검색(searchOrders) ·
     오더 변환(orderFromTreatmentSet) · 최근 사용(pushRecent) — 세트 패널 기본 화면은 이것을 읽는다(consultSets 는 ⚙ 관리에만).

   ⛔ 환자 정보 없음. 세트·코드 카탈로그(코드·명칭·단가·VAT·과세·카테고리·메모)만 다룬다.
   =========================================================== */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ConsultSetsLib = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function () {
  'use strict';

  var CATEGORIES = [
    { cat: '시그니처', order: 10, prefix: 'sig', subs: [] },
    { cat: '클리어밸런스', order: 20, prefix: 'cb', subs: [] },
    { cat: '피부시술', order: 30, prefix: 'skin', subs: ['파인샷', '포디이스반·워너·피지선', '돌출', '색소·홍터', '보톡스', '볼륨'] },
    { cat: '여드름·관리', order: 40, prefix: 'acne', subs: ['관리', '여드름'] },
    { cat: '운영', order: 50, prefix: 'ops', subs: ['예약금', '진료·처방', '수액·주사', '검사'] }
  ];
  var CODE_MAX = 20;
  var SET_FIELDS = ['cat', 'sub', 'name', 'code', 'order', 'active', 'price', 'vatIncluded', 'feeScheduleRef', 'items', 'memo'];

  // ── 헬퍼 ──
  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[\s()·\-_/\[\],.]+/g, ''); }
  function djb2(s) {
    var h = 5381; s = String(s || '');
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }
  function catInfo(cat) {
    for (var i = 0; i < CATEGORIES.length; i++) if (CATEGORIES[i].cat === cat) return CATEGORIES[i];
    return null;
  }
  function isEmpty(v) { return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0); }
  /** 숫자 또는 null (빈칸·null → null, 음수·NaN → null) */
  function priceOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = typeof v === 'number' ? v : parseMoney(v);
    return n == null || !isFinite(n) || n < 0 ? null : Math.round(n);
  }

  /** 문서 ID: {카테고리 접두사}_{코드 소문자} — 코드가 없으면 {접두사}_n{djb2(하위묶음|이름)} */
  function setIdFor(cat, code, name, sub) {
    var info = catInfo(cat);
    var pre = info ? info.prefix : 'etc';
    var c = String(code || '').trim().toLowerCase().replace(/[^0-9a-z가-힣]+/g, '');
    return pre + '_' + (c || ('n' + djb2((sub || '') + '|' + (name || ''))));
  }

  /** 세트 문서 → 화면·시드가 쓰는 형태 (입력 불변, 없는 필드는 기본값) */
  function normalizeSet(raw, id) {
    raw = raw || {};
    var items = Array.isArray(raw.items) ? raw.items.filter(Boolean).map(function (it) {
      if (it.kind === 'diagnosis') return { kind: 'diagnosis', tag: String(it.tag || ''), kcd: String(it.kcd || '') };
      if (it.kind === 'text') return { kind: 'text', text: String(it.text || '') };
      return { kind: 'order', procId: it.procId || null, procName: String(it.procName || ''), code: String(it.code || ''),
        qty: Math.max(1, Math.floor(Number(it.qty) || 1)), price: priceOrNull(it.price),
        vatIncluded: it.vatIncluded === false ? false : (it.vatIncluded === true ? true : null) };
    }) : [];
    return {
      id: id || raw.id || setIdFor(raw.cat, raw.code, raw.name, raw.sub),
      cat: String(raw.cat || ''), sub: String(raw.sub || ''), name: String(raw.name || ''), code: String(raw.code || '').trim(),
      order: isFinite(Number(raw.order)) ? Number(raw.order) : 999, active: raw.active !== false,
      price: priceOrNull(raw.price), vatIncluded: raw.vatIncluded === false ? false : (raw.vatIncluded === true ? true : null),
      feeScheduleRef: String(raw.feeScheduleRef || ''), items: items, memo: String(raw.memo || ''),
      updatedBy: raw.updatedBy || '', updatedAt: raw.updatedAt || ''
    };
  }
  function validateSet(s) {
    var errs = [];
    if (!s || !String(s.name || '').trim()) errs.push('NAME_REQUIRED');
    if (!catInfo(s && s.cat)) errs.push('UNKNOWN_CAT');
    else if (s.sub && catInfo(s.cat).subs.indexOf(s.sub) < 0) errs.push('UNKNOWN_SUB');
    if (s && String(s.code || '').length > CODE_MAX) errs.push('CODE_TOO_LONG');
    if (s && s.price != null && !(typeof s.price === 'number' && s.price >= 0)) errs.push('BAD_PRICE');
    return errs;
  }

  // ── 정렬 · 아코디언 · 검색 ──
  function catOrder(cat) { var i = catInfo(cat); return i ? i.order : 900; }
  function subOrder(cat, sub) { var i = catInfo(cat); if (!sub) return -1; var k = i ? i.subs.indexOf(sub) : -1; return k < 0 ? 900 : k; }
  function sortSets(list) {
    return (list || []).slice().sort(function (a, b) {
      return catOrder(a.cat) - catOrder(b.cat) || subOrder(a.cat, a.sub) - subOrder(b.cat, b.sub)
        || (a.order - b.order) || String(a.name).localeCompare(String(b.name), 'ko');
    });
  }
  /**
   * 카테고리 → 하위 묶음 → 세트 (빈 하위 묶음도 보인다 — 앱에서 채울 자리).
   * opts.includeInactive: 비활성 세트도 포함 (관리 화면). 알 수 없는 카테고리 세트는 '기타' 로.
   */
  function buildAccordion(sets, opts) {
    opts = opts || {};
    var list = sortSets((sets || []).filter(function (s) { return s && (opts.includeInactive || s.active !== false); }));
    var out = CATEGORIES.map(function (c) {
      return { cat: c.cat, direct: [], subs: c.subs.map(function (s) { return { sub: s, sets: [] }; }), count: 0 };
    });
    var etc = { cat: '기타', direct: [], subs: [], count: 0 };
    list.forEach(function (s) {
      var g = null;
      for (var i = 0; i < out.length; i++) if (out[i].cat === s.cat) g = out[i];
      if (!g) { etc.direct.push(s); etc.count++; return; }
      g.count++;
      if (!s.sub) { g.direct.push(s); return; }
      var sg = null;
      for (var j = 0; j < g.subs.length; j++) if (g.subs[j].sub === s.sub) sg = g.subs[j];
      if (!sg) { sg = { sub: s.sub, sets: [] }; g.subs.push(sg); }
      sg.sets.push(s);
    });
    if (etc.count) out.push(etc);
    return out;
  }
  /** 세트명·코드·카테고리·하위 묶음·구성 오더명 (공백·괄호 무시, 여러 단어 AND). 비활성 제외 */
  function searchSets(sets, query, limit) {
    var words = String(query || '').trim().split(/\s+/).map(norm).filter(Boolean);
    if (!words.length) return [];
    var res = sortSets((sets || []).filter(function (s) {
      if (!s || s.active === false) return false;
      var hay = norm([s.name, s.code, s.cat, s.sub, (s.items || []).map(function (it) { return it.procName || it.tag || ''; }).join(' ')].join(' '));
      for (var i = 0; i < words.length; i++) if (hay.indexOf(words[i]) < 0) return false;
      return true;
    }));
    return res.slice(0, limit || 30);
  }

  // ── 단가 미입력 ──
  /** price:null = 가격 확인 필요 (0원 아님) */
  function isPricePending(o) {
    if (!o) return false;
    if (o.pricePending === true) return true;
    return o.price === null && (o.unitPrice === null || o.unitPrice === undefined);
  }
  function pendingCount(orders) { return (orders || []).filter(isPricePending).length; }
  /** 세트 자체 또는 구성 오더 중 단가 미입력이 있으면 true */
  function setNeedsPrice(s) {
    if (!s) return false;
    var ords = (s.items || []).filter(function (it) { return it.kind === 'order'; });
    if (!ords.length) return s.price == null;
    return ords.some(function (it) { return it.price == null; });
  }

  // ── 세트 → 오더 ──
  function findProc(procs, procId) {
    if (!procId) return null;
    for (var i = 0; i < (procs || []).length; i++) if (procs[i] && procs[i].procId === procId) return procs[i];
    return null;
  }
  function makeOrder(base, newId) {
    var qty = Math.max(1, Math.floor(Number(base.qty) || 1));
    var unit = priceOrNull(base.price);
    var o = {
      orderId: newId(), procId: base.procId || null, procName: base.procName || '', code: base.code || '',
      orderType: 'single', qty: qty, unitPrice: unit, price: unit == null ? null : unit * qty,
      vatIncluded: base.vatIncluded !== false, voucherRef: '', paymentStatus: 'pending', depositApplied: 0,
      vegasPaymentRef: '', note: '', setId: base.setId || '', setName: base.setName || ''
    };
    if (unit == null) o.pricePending = true;
    return o;
  }
  /**
   * 세트 → { orders[], texts[], tags[] }.
   *  · 구성에 order 가 있으면 그것들, 없으면 세트 자체 1건(세트명·코드·세트 단가).
   *  · 구성 단가가 null 이고 procId 가 수가표(procs)에 있으면 수가표 단가 · 과세를 쓴다.
   *  · 단가를 끝내 모르면 unitPrice:null · price:null · pricePending:true (0원 합산 금지).
   *  opts: { newId(), procs, displayName(proc) }
   */
  function setToOrders(set, opts) {
    opts = opts || {};
    var n = 0;
    var newId = typeof opts.newId === 'function' ? opts.newId : function () { n++; return 'set' + Date.now().toString(36) + n; };
    var s = normalizeSet(set, set && set.id);
    var ref = { setId: s.id, setName: s.name };
    var orders = [], texts = [], tags = [];
    var ords = s.items.filter(function (it) { return it.kind === 'order'; });
    if (!ords.length) {
      orders.push(makeOrder({ procId: null, procName: s.name, code: s.code, qty: 1, price: s.price, vatIncluded: s.vatIncluded, setId: ref.setId, setName: ref.setName }, newId));
    } else {
      ords.forEach(function (it) {
        var p = findProc(opts.procs, it.procId);
        var price = it.price != null ? it.price : (p && p.price != null && isFinite(Number(p.price)) ? Number(p.price) : null);
        var vat = it.vatIncluded != null ? it.vatIncluded : (p ? p.vatIncluded !== false : true);
        var name = it.procName || (p ? (opts.displayName ? opts.displayName(p) : (p.name || p.treatmentName || '')) : '');
        orders.push(makeOrder({ procId: it.procId, procName: name, code: it.code || (p && p.code) || '', qty: it.qty, price: price, vatIncluded: vat, setId: ref.setId, setName: ref.setName }, newId));
      });
    }
    s.items.forEach(function (it) {
      if (it.kind === 'text' && it.text.trim()) texts.push(it.text);
      if (it.kind === 'diagnosis' && it.tag.trim()) tags.push(it.tag.trim());
    });
    return { orders: orders, texts: texts, tags: tags, pending: pendingCount(orders) };
  }
  /** 노트 끝에 세트 텍스트를 붙인다 (이미 같은 블록이 있으면 그대로) */
  function appendNoteText(note, texts) {
    var out = String(note || '');
    (texts || []).forEach(function (t) {
      t = String(t || '').trim();
      if (!t || out.indexOf(t) >= 0) return;
      out = out ? out.replace(/\s+$/, '') + '\n' + t : t;
    });
    return out;
  }

  // ── 시드 계획 ──
  /** master JSON 의 sets → 문서 (id 고정, 단가·구성 null/빈칸) */
  function masterToDocs(master) {
    return ((master && master.sets) || []).map(function (raw) {
      var s = normalizeSet(raw);
      return { id: s.id, doc: { cat: s.cat, sub: s.sub, name: s.name, code: s.code, order: s.order, active: true,
        price: s.price, vatIncluded: s.vatIncluded, feeScheduleRef: s.feeScheduleRef, items: s.items, memo: s.memo } };
    });
  }
  /**
   * existing: { id: docData | undefined }
   * 정책: 문서가 없으면 create(전체). 있으면 **비어 있는 필드만** 채운다(fill) — 사용자가 넣은 단가·구성·메모·활성·순서는 그대로.
   *   비어 있음 = undefined·null·''·[]. price/vatIncluded 는 시드 값도 null 이라 사실상 안 건드린다.
   *   채울 게 없으면 keep. updatedAt/updatedBy 는 create·fill 일 때만.
   */
  function planSeedSets(master, existing, opts) {
    opts = opts || {};
    existing = existing || {};
    var now = opts.now || new Date().toISOString(), by = opts.by || 'seed:consult-sets';
    var docs = masterToDocs(master);
    var seen = {}, errors = [];
    var plan = docs.map(function (d) {
      var errs = validateSet(d.doc);
      if (seen[d.id]) errs.push('DUP_ID');
      seen[d.id] = true;
      if (errs.length) { errors.push({ id: d.id, errors: errs }); return { id: d.id, action: 'error', errors: errs }; }
      var cur = existing[d.id];
      if (!cur) return { id: d.id, action: 'create', write: Object.assign({}, d.doc, { updatedAt: now, updatedBy: by }), result: d.doc };
      var w = {};
      SET_FIELDS.forEach(function (k) { if (isEmpty(cur[k]) && !isEmpty(d.doc[k])) w[k] = d.doc[k]; });
      if (!Object.keys(w).length) return { id: d.id, action: 'keep', result: cur };
      w.updatedAt = now; w.updatedBy = by;
      return { id: d.id, action: 'fill', write: w, fields: Object.keys(w).filter(function (k) { return k !== 'updatedAt' && k !== 'updatedBy'; }), result: Object.assign({}, cur, w) };
    });
    var summary = { total: plan.length, create: 0, fill: 0, keep: 0, error: errors.length, pricePending: 0, byCategory: {} };
    plan.forEach(function (p) {
      if (p.action !== 'error') summary[p.action]++;
      var r = p.result;
      if (!r) return;
      var c = summary.byCategory[r.cat] = summary.byCategory[r.cat] || { total: 0, pricePending: 0 };
      c.total++;
      if (setNeedsPrice(normalizeSet(r, p.id))) { c.pricePending++; summary.pricePending++; }
    });
    return { plan: plan, summary: summary, errors: errors, writes: plan.filter(function (p) { return p.action === 'create' || p.action === 'fill'; }).length };
  }

  // ── 베가스 기타비급여코드 CSV/TSV 파서 ──
  /**
   * 금액 표기 → 정수 원. '1,100,000' · '1100000' · '110만' · '110만원' · '1.5만' · '₩90,000' · '81,818원'
   * 빈칸 → null, 해석 불가 → NaN
   */
  function parseMoney(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'number') return isFinite(v) ? Math.round(v) : NaN;
    var s = String(v).replace(/[\s₩￦]|원$/g, '').replace(/원/g, '');
    if (!s || s === '-') return null;
    var m = /^(-?[\d,]*\.?\d+)만(?:([\d,]+)천)?$/.exec(s);
    if (m) return Math.round(Number(m[1].replace(/,/g, '')) * 10000 + (m[2] ? Number(m[2].replace(/,/g, '')) * 1000 : 0));
    if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) || /^-?\d+(\.\d+)?$/.test(s)) return Math.round(Number(s.replace(/,/g, '')));
    return NaN;
  }
  /** CSV(콤마) 또는 TSV(엑셀 복사) → 2차원 배열. 따옴표 안 콤마·줄바꿈·"" 이스케이프·BOM 처리 */
  function parseDelimited(text, delim) {
    text = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    if (!delim) {
      var firstLines = text.split('\n').slice(0, 5).join('\n');
      delim = firstLines.indexOf('\t') >= 0 ? '\t' : ',';
    }
    var rows = [], row = [], cell = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += ch;
      } else if (ch === '"' && cell === '') q = true;
      else if (ch === delim) { row.push(cell); cell = ''; }
      else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }
  var HEADER_MAP = {
    code: ['코드', '오더코드', '비급여코드', 'code'],
    name: ['명칭', '오더명', '이름', '품명', '항목명', 'name'],
    price: ['단가', '금액', '가격', '공급가', 'price'],
    vat: ['vat', '부가세', '부가세액', 'vat금액'],
    category: ['구분', '분류', 'category'],
    taxable: ['과세', '과세여부', '과세구분', 'tax', 'taxable'],
    vendor: ['제약회사', '제조사'],
    pickup: ['픽업'],
    pod: ['pod'],
    report: ['보고대상']
  };
  function mapHeader(cells) {
    var map = {}, hits = 0;
    (cells || []).forEach(function (c, idx) {
      var k = norm(c);
      if (!k) return;
      Object.keys(HEADER_MAP).forEach(function (f) {
        if (map[f] === undefined && HEADER_MAP[f].map(norm).indexOf(k) >= 0) { map[f] = idx; hits++; }
      });
    });
    return { map: map, hits: hits, ok: hits >= 2 && (map.name !== undefined || map.code !== undefined) };
  }
  function parseTaxable(v) {
    var s = norm(v);
    if (!s) return null;
    if (/^(과세|과|y|yes|o|예|true|1|vat포함|포함)$/.test(s)) return true;
    if (/^(비과세|비|면세|n|no|x|아니오|false|0|해당없음)$/.test(s)) return false;
    return undefined;
  }
  /**
   * rows(2차원) → { ok, items[], errors[], header }
   * 베가스 단가 구조: **단가 = 공급가(VAT 별도), VAT = 부가세액** → 환자 부담 합계 price = 단가 + VAT.
   *   예) 단가 81,818 · VAT 8,182 → supplyPrice 81,818 · vatAmount 8,182 · price 90,000 · vatIncluded true.
   *   VAT 칸이 비어 있고 과세면 vatAmount = round(단가 × 0.1) (vatComputed:true), 비과세면 0.
   *   단가가 빈칸이면 price:null (가격 확인 필요). 앱 오더 규칙과 같이 vatIncluded:false = 비과세.
   * 잘못된 행은 throw 하지 않고 errors[{row, code, message}] 로 모은다. row 는 1부터(원본 줄 번호).
   */
  function parseFeeCodeRows(rows) {
    rows = rows || [];
    var items = [], errors = [], hdr = null, hdrRow = -1, seen = {};
    for (var i = 0; i < rows.length; i++) {
      var cells = (rows[i] || []).map(function (c) { return String(c == null ? '' : c).trim(); });
      if (!cells.some(Boolean)) continue;                          // 빈 행
      var h = mapHeader(cells);
      if (!hdr) { if (h.ok) { hdr = h; hdrRow = i; } continue; }     // 헤더 전 안내 줄은 건너뜀
      if (h.ok && h.hits >= hdr.hits) continue;                    // 헤더 반복
      var M = hdr.map;
      var get = function (f) { return M[f] === undefined ? '' : (cells[M[f]] || ''); };
      var line = i + 1;
      var code = get('code'), name = get('name');
      if (!name) { errors.push({ row: line, code: 'NAME_REQUIRED', message: '명칭이 비어 있음' }); continue; }
      if (code.length > CODE_MAX) { errors.push({ row: line, code: 'CODE_TOO_LONG', message: '코드 ' + CODE_MAX + '자 초과: ' + code }); continue; }
      if (code && seen[code]) { errors.push({ row: line, code: 'DUP_CODE', message: '코드 중복: ' + code + ' (' + seen[code] + '행)' }); continue; }
      var supply = parseMoney(get('price'));
      if (supply !== null && (isNaN(supply) || supply < 0)) { errors.push({ row: line, code: 'BAD_PRICE', message: '단가 해석 불가: ' + get('price') }); continue; }
      var vatRaw = get('vat');
      var vat = parseMoney(vatRaw);
      if (vat !== null && (isNaN(vat) || vat < 0)) { errors.push({ row: line, code: 'BAD_VAT', message: 'VAT 해석 불가: ' + vatRaw }); continue; }
      var taxable = parseTaxable(get('taxable'));
      if (taxable === undefined) { errors.push({ row: line, code: 'BAD_TAXABLE', message: '과세 구분 해석 불가: ' + get('taxable') }); continue; }
      if (taxable === null) taxable = vat != null ? vat > 0 : (M.taxable === undefined && M.vat === undefined ? true : null);
      var vatComputed = false;
      if (taxable === false) vat = vat || 0;
      else if (vat == null && supply != null && taxable === true) { vat = Math.round(supply * 0.1); vatComputed = true; }
      var price = supply == null ? null : supply + (vat || 0);
      var raw = {};
      Object.keys(M).forEach(function (f) { raw[f] = get(f); });
      items.push({ code: code, name: name, supplyPrice: supply, vatAmount: vat == null ? null : vat, price: price,
        vatIncluded: taxable !== false, taxable: taxable, vatComputed: vatComputed, category: get('category'),
        vendor: get('vendor'), row: line, raw: raw });
      if (code) seen[code] = line;
    }
    if (!hdr) errors.push({ row: 0, code: 'NO_HEADER', message: '헤더(코드·명칭·단가 …)를 찾지 못함' });
    return { ok: !!hdr && items.length > 0, items: items, errors: errors, header: hdr ? { row: hdrRow + 1, map: hdr.map } : null };
  }
  function parseFeeCodeTable(text, opts) {
    return parseFeeCodeRows(parseDelimited(text, opts && opts.delimiter));
  }
  // ── 📦 수가표 내부 오더 트리 (treatmentSets · 2026-12-24 v2) ──
  // 원천: 수가표 시트 → sync-price(build-internal-orders.py) → scripts/sync-treatment-sets.mjs → treatmentSets/{ts_…}
  // 3단 트리: 카테고리(카테고리 탭 순서) → 시술명(시트 등장 순) → 범위 leaf. VIP PROGRAM·HOT PROGRAM 은 넣지 않는다.
  var TS_EXCLUDED_CATS = ['VIP PROGRAM', 'HOT PROGRAM'];
  var RECENT_KEY = 'staff_chart_recent_orders_v1';
  var RECENT_MAX = 8;
  function tsVisible(o) {
    return !!o && o.active !== false && o.showInSetTree !== false && TS_EXCLUDED_CATS.indexOf(String(o.cat || '').trim()) < 0;
  }
  function tsNum(v, dflt) { var n = Number(v); return isFinite(n) ? n : dflt; }
  function tsSort(a, b) {
    return tsNum(a.catOrder, 999) - tsNum(b.catOrder, 999) || tsNum(a.order, 1e6) - tsNum(b.order, 1e6) || String(a.id || '').localeCompare(String(b.id || ''));
  }
  /** 정렬된 화면용 목록 (보이는 것만, 입력 불변) */
  function visibleOrders(orders) { return (orders || []).filter(tsVisible).slice().sort(tsSort); }
  function tsLeaf(o) { return o.leaf || o.range || '(기본)'; }
  function tsLabel(o) { return o.label || ((o.name || '') + (o.range ? ' ' + o.range : '')); }
  /**
   * treatmentSets 문서 목록 → [{cat, catOrder, grp, count, names:[{name, count, leaves:[doc]}]}]
   */
  function buildOrderTree(orders) {
    var cats = [], byCat = {};
    visibleOrders(orders).forEach(function (o) {
      var c = byCat[o.cat];
      if (!c) { c = byCat[o.cat] = { cat: o.cat, catOrder: tsNum(o.catOrder, 999), grp: o.catGrp || '', count: 0, names: [], _n: {} }; cats.push(c); }
      var n = c._n[o.name];
      if (!n) { n = c._n[o.name] = { name: o.name, count: 0, leaves: [] }; c.names.push(n); }
      n.leaves.push(o); n.count++; c.count++;
    });
    cats.forEach(function (c) { delete c._n; });
    return cats;
  }
  /** 카테고리·시술명·범위·설명·라벨 검색 (공백·괄호·가운뎃점 무시, 모든 낱말 포함) */
  function searchOrders(orders, query, limit) {
    var words = String(query || '').trim().split(/\s+/).map(norm).filter(Boolean);
    if (!words.length) return [];
    var res = [];
    visibleOrders(orders).forEach(function (o) {
      var hay = norm([o.cat, o.name, o.range, o.desc, o.label].join(' '));
      for (var i = 0; i < words.length; i++) if (hay.indexOf(words[i]) < 0) return;
      var nn = norm(o.name);
      res.push({ o: o, score: nn.indexOf(words[0]) === 0 ? 0 : (nn.indexOf(words[0]) > 0 ? 1 : 2) });
    });
    res.sort(function (a, b) { return a.score - b.score || tsSort(a.o, b.o); });
    return res.slice(0, limit || 30).map(function (x) { return x.o; });
  }
  /** 가격 표시: priceDisplay(시트 F열, 예 700,000원~) → 숫자 → null(가격 확인) */
  function orderPriceText(o) {
    if (o && o.priceDisplay && /\d/.test(o.priceDisplay)) return o.priceDisplay;
    var p = priceOrNull(o && o.price);
    return p == null ? '' : String(p).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '원';
  }
  /** treatmentSets 문서 → confirmedOrders 1건 (ConsultChartLib.orderFromProc 와 같은 필드 + sourceSetId, 단가 없으면 pricePending) */
  function orderFromTreatmentSet(ts, orderId) {
    var unit = priceOrNull(ts && ts.price);
    var o = {
      orderId: orderId, procId: null, procName: tsLabel(ts || {}), code: '',
      orderType: 'single', qty: 1, unitPrice: unit, price: unit,
      vatIncluded: !ts || ts.vatIncluded !== false, voucherRef: '', paymentStatus: 'pending', depositApplied: 0,
      vegasPaymentRef: '', note: '', sourceSetId: (ts && ts.id) || '', category: (ts && ts.cat) || ''
    };
    if (unit == null) o.pricePending = true;
    return o;
  }
  /** 최근 사용(앞이 최신, 중복 제거, 최대 8개) — 입력 불변 */
  function pushRecent(list, id, max) {
    max = max || RECENT_MAX;
    var out = [String(id)];
    (Array.isArray(list) ? list : []).forEach(function (x) { if (typeof x === 'string' && x && x !== String(id) && out.length < max) out.push(x); });
    return out;
  }
  function parseRecent(raw) {
    try { var a = JSON.parse(raw || '[]'); return Array.isArray(a) ? a.filter(function (x) { return typeof x === 'string' && x; }).slice(0, RECENT_MAX) : []; } catch (_) { return []; }
  }

  /** 파서 결과 1건 → 세트 문서 (가져오기 화면용) */
  function feeItemToSet(item, cat, sub, order) {
    return normalizeSet({ cat: cat, sub: sub || '', name: item.name, code: item.code, order: order,
      price: item.price, vatIncluded: item.price == null ? null : item.vatIncluded, items: [], memo: '' });
  }

  return {
    CATEGORIES: CATEGORIES, CODE_MAX: CODE_MAX,
    norm: norm, djb2: djb2, catInfo: catInfo, setIdFor: setIdFor, normalizeSet: normalizeSet, validateSet: validateSet,
    sortSets: sortSets, buildAccordion: buildAccordion, searchSets: searchSets,
    isPricePending: isPricePending, pendingCount: pendingCount, setNeedsPrice: setNeedsPrice,
    setToOrders: setToOrders, appendNoteText: appendNoteText,
    masterToDocs: masterToDocs, planSeedSets: planSeedSets,
    parseMoney: parseMoney, parseDelimited: parseDelimited, mapHeader: mapHeader, parseTaxable: parseTaxable,
    parseFeeCodeRows: parseFeeCodeRows, parseFeeCodeTable: parseFeeCodeTable, feeItemToSet: feeItemToSet,
    TS_EXCLUDED_CATS: TS_EXCLUDED_CATS, RECENT_KEY: RECENT_KEY, RECENT_MAX: RECENT_MAX,
    tsVisible: tsVisible, visibleOrders: visibleOrders, buildOrderTree: buildOrderTree, searchOrders: searchOrders,
    orderPriceText: orderPriceText, orderFromTreatmentSet: orderFromTreatmentSet, tsLeaf: tsLeaf, tsLabel: tsLabel,
    pushRecent: pushRecent, parseRecent: parseRecent
  };
});
