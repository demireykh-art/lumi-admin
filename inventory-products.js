/* ===========================================================
   inventory-products.js — 재고 '대표명 ↔ 실제 구매제품' 로직 (화면 없음)
   -----------------------------------------------------------
   · 2026-12-16 재고 심화 1단계 1~3번 (주니 팀장 지시·원장 승인 12/15 21:06)
   · 품목(inventory 문서) = 대표명(name) + 별칭(aliases) + 목표재고·대체허용 …
     구매제품 연결 = 같은 문서의 products[] (품목 1 : 구매제품 N), 기본 1개(isDefault)
   · 재고 수량은 지금처럼 품목 문서(currentStock·locations) 하나 — 대표명 기준 합산.
   · 기존 필드(vendorId·purchaseLink …)는 '기본 구매제품'의 거울로 계속 채운다
     → 입고·구매요청·엑셀 등 기존 화면이 그대로 동작.
   · 통합앱 staff.html 이 window.InvProducts 로, Node 테스트가 require 로 쓴다.
   =========================================================== */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.InvProducts = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function () {
  'use strict';

  // ── 검색 ────────────────────────────────────────────────────
  // 공백·괄호·구두점을 무시하고 소문자로. "장갑 S" = "장갑(S)" = "장갑s"
  function norm(s) {
    return String(s == null ? '' : s)
      .normalize('NFC')
      .toLowerCase()
      .replace(/[\s()\[\]{}\-_.,·/\\|:;'"`~!?+*#&]+/g, '');
  }

  // 현장에서 같은 뜻으로 부르는 말 (한쪽으로 찾으면 다른 쪽도 찾음)
  var SYNONYMS = [
    ['주사기', '시린지', 'syringe'],
    ['장갑', '글러브', 'glove', 'gloves'],
    ['듀오덤', '하이드로콜로이드', 'duoderm', '메디터치'],
    ['거즈', 'gauze'],
    ['알콜솜', '알코올솜', '알콜스왑', '알코올스왑', '알콜패드', '알코올패드'],
    ['마스크', 'mask'],
    ['니들', '바늘', 'needle'],
    ['밴드', '반창고', '대일밴드']
  ].map(function (g) { return g.map(norm); });

  function productsOf(item) {
    return Array.isArray(item && item.products) ? item.products : [];
  }

  // 품목 하나가 검색에 걸리는 모든 글자 (대표명·상위품목·별칭·연결된 실제제품명·규격·거래처)
  function searchText(item) {
    if (!item) return '';
    var parts = [item.name, item.parentName];
    (Array.isArray(item.aliases) ? item.aliases : []).forEach(function (a) { parts.push(a); });
    productsOf(item).forEach(function (p) { parts.push(p.productName, p.spec, p.vendorName); });
    return parts.map(norm).join('|');
  }

  function queryVariants(q) {
    var n = norm(q);
    if (!n) return [];
    var out = [n];
    SYNONYMS.forEach(function (group) {
      group.forEach(function (word) {
        if (word && n.indexOf(word) !== -1) {
          group.forEach(function (other) {
            if (other !== word) out.push(n.split(word).join(other));
          });
        }
      });
    });
    return out.filter(function (v, i, a) { return a.indexOf(v) === i; });
  }

  function matchItem(item, query) {
    var vs = queryVariants(query);
    if (!vs.length) return true;
    var hay = searchText(item);
    for (var i = 0; i < vs.length; i++) if (hay.indexOf(vs[i]) !== -1) return true;
    return false;
  }

  // ── 단가 ────────────────────────────────────────────────────
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }

  // 포장단가 ÷ 포장수량 = 개당 환산가
  function unitPriceOf(p) {
    var q = num(p && p.packQty), pr = num(p && p.packPrice);
    return q > 0 && pr > 0 ? Math.round(pr / q) : 0;
  }

  // 기존 목록이 쓰던 낱개 단가 (unitPrice 저장값 우선, 없으면 구매총액 ÷ 수량)
  function legacyUnitPrice(item) {
    var up = num(item && item.unitPrice);
    if (up > 0) return Math.round(up);
    var q = num(item && item.purchaseQty), pr = num(item && item.purchasePrice);
    return q > 0 && pr > 0 ? Math.round(pr / q) : 0;
  }

  // ── 구매제품 ────────────────────────────────────────────────
  function uid() {
    return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  // 기존 필드 → 기본 구매제품 1개 (이관·이관 전 화면 표시 공용)
  //  · 실제제품명: 아직 모름 → 현재 품목명으로 시작 (나중에 수정)
  //  · 포장단가/포장수량: 기존 '구매 총액 / 수량'. 없으면 낱개 단가 × 1
  function productFromLegacy(item, vendorName) {
    var q = num(item.purchaseQty), pr = num(item.purchasePrice);
    var packQty = q > 0 && pr > 0 ? q : 1;
    var packPrice = q > 0 && pr > 0 ? pr : legacyUnitPrice(item);
    var hist = Array.isArray(item.priceHistory) ? item.priceHistory : [];
    var p = {
      id: 'p_legacy',
      productName: String(item.name || '').trim(),
      spec: num(item.volumeMl) > 0 ? (item.volumeMl + 'ml') : '',
      vendorId: item.vendorId || '',
      vendorName: vendorName || (hist[0] && hist[0].vendorName) || '',
      purchaseLink: item.purchaseLink || '',
      packQty: packQty,
      packPrice: packPrice,
      isDefault: true,
      lastPurchaseDate: item.lastReceiveDate || (hist[0] && hist[0].receiveDate) || '',
      lastPurchasePrice: hist[0] && hist[0].unitPrice != null ? num(hist[0].unitPrice) : 0,
      source: 'legacy'
    };
    p.unitPrice = unitPriceOf(p);
    return p;
  }

  // 화면에서 쓸 구매제품 목록 — 이관 전 품목은 기존 필드로 만든 가상 기본제품 1개
  function getProducts(item, vendorName) {
    var ps = productsOf(item);
    if (ps.length) return ps;
    return [productFromLegacy(item || {}, vendorName)];
  }

  function defaultProduct(item, vendorName) {
    var ps = getProducts(item, vendorName);
    for (var i = 0; i < ps.length; i++) if (ps[i].isDefault) return ps[i];
    return ps[0] || null;
  }

  // 목록에 표시할 거래처 — 수정 폼과 같은 기준(품목의 현재 거래처)으로.
  //  이전엔 마지막 입고 기록(priceHistory[0].vendorName)을 보여서,
  //  '단가 보정' 등으로 그 칸이 비면 폼엔 거래처가 있는데 목록엔 '거래처없음'이 떴다.
  function vendorLabel(item, vendorById) {
    if (!item) return '';
    if (item.vendorId && typeof vendorById === 'function') {
      var v = vendorById(item.vendorId);
      if (v && v.name) return v.name;
    }
    var d = productsOf(item).filter(function (p) { return p.isDefault; })[0];
    if (d && d.vendorName) return d.vendorName;
    if (item.contactName) return item.contactName;
    var hist = Array.isArray(item.priceHistory) ? item.priceHistory : [];
    return (hist[0] && hist[0].vendorName) || '';
  }

  // 기본 구매제품이 바뀌었는지 (이력 기록용)
  function defaultChange(before, after) {
    var a = before || {}, b = after || {};
    var keyA = [a.productName, a.vendorName, a.purchaseLink].join('|');
    var keyB = [b.productName, b.vendorName, b.purchaseLink].join('|');
    if (keyA === keyB) return null;
    return {
      from: { productName: a.productName || '', vendorName: a.vendorName || '', purchaseLink: a.purchaseLink || '' },
      to: { productName: b.productName || '', vendorName: b.vendorName || '', purchaseLink: b.purchaseLink || '' }
    };
  }

  // ── 이관 계획 ───────────────────────────────────────────────
  // items: inventory 문서 배열(id 포함), vendorById: id → {name}
  // 결과의 updates 만 Firestore 에 쓰면 됨 (이미 products 가 있는 품목은 건드리지 않음 = 여러 번 눌러도 안전)
  function planMigration(items, vendorById) {
    var r = { total: 0, already: 0, toMigrate: 0, withVendor: 0, withLink: 0, withPrice: 0, noVendor: [], updates: [] };
    (items || []).forEach(function (it) {
      r.total++;
      if (productsOf(it).length) { r.already++; return; }
      var vName = '';
      if (it.vendorId && typeof vendorById === 'function') { var v = vendorById(it.vendorId); vName = (v && v.name) || ''; }
      var p = productFromLegacy(it, vName);
      p.id = uid();
      delete p.source;
      if (p.vendorName) r.withVendor++; else r.noVendor.push(it.name || it.id);
      if (p.purchaseLink) r.withLink++;
      if (p.unitPrice > 0) r.withPrice++;
      r.toMigrate++;
      r.updates.push({
        id: it.id,
        data: {
          products: [p],
          aliases: Array.isArray(it.aliases) ? it.aliases : [],
          substitutable: it.substitutable === false ? false : true,
          productHistory: [{ at: new Date().toISOString(), type: 'migrate', note: '기존 거래처·링크·단가를 기본 구매제품으로 이관', to: { productName: p.productName, vendorName: p.vendorName, purchaseLink: p.purchaseLink } }],
          productsMigratedAt: new Date().toISOString()
        }
      });
    });
    return r;
  }

  // ── 단가 이상치 (값은 바꾸지 않고 목록만) ─────────────────────
  // 사이즈·용량 표기를 떼어 같은 계열로 묶기: "니트릴장갑 XS" · "니트릴장갑 S" → "니트릴장갑"
  function baseName(name) {
    var s = String(name || '').toLowerCase();
    s = s.replace(/\(([^)]*)\)/g, ' $1 ');
    s = s.replace(/\b(xxs|xs|s|m|l|xl|xxl|소|중|대|small|medium|large)\b/g, ' ');
    s = s.replace(/(^|\s)(xxs|xs|s|m|l|xl|xxl)(?=\s|$)/g, ' ');
    s = s.replace(/\d+(\.\d+)?\s*(cc|ml|mg|g|mm|cm|호|매|개입|ea|p)\b/g, ' ');
    return norm(s);
  }

  function median(a) {
    var s = a.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function findPriceOutliers(items) {
    var out = [];
    var seen = {};
    function add(it, reason, detail) {
      var k = it.id + '|' + reason;
      if (seen[k]) return; seen[k] = 1;
      out.push({ id: it.id, name: it.name || '', parentName: it.parentName || '', unitPrice: legacyUnitPrice(it), unit: it.unit || '개', reason: reason, detail: detail });
    }
    // 단종·증정품(가격 없음)은 단가 점검에서 뺀다
    var live = (items || []).filter(function (it) { return !it.discontinued && !it.isFreeGift; });

    // ① 같은 계열(사이즈·용량만 다른 품목)끼리 낱개 단가가 10배 이상 차이
    var groups = {};
    live.forEach(function (it) {
      var up = legacyUnitPrice(it); if (!(up > 0)) return;
      var key = (it.parentName ? norm(it.parentName) + '>' : '') + baseName(it.name);
      if (!key) return;
      (groups[key] = groups[key] || []).push(it);
    });
    Object.keys(groups).forEach(function (k) {
      var g = groups[k]; if (g.length < 2) return;
      var ups = g.map(legacyUnitPrice), md = median(ups);
      g.forEach(function (it) {
        var up = legacyUnitPrice(it), ratio = up / md;
        if (ratio >= 10 || ratio <= 0.1) {
          add(it, '같은 계열과 단위 혼재 의심', '같은 계열 ' + g.length + '개 중앙값 ₩' + Math.round(md).toLocaleString('ko-KR') + ' 대비 ' + (ratio >= 1 ? ratio.toFixed(1) + '배' : '1/' + (1 / ratio).toFixed(1)) + ' · 계열: ' + g.map(function (x) { return x.name + ' ₩' + legacyUnitPrice(x).toLocaleString('ko-KR'); }).join(' / '));
        }
      });
    });

    live.forEach(function (it) {
      var up = legacyUnitPrice(it);
      var q = num(it.purchaseQty), pr = num(it.purchasePrice);
      // ② 저장된 낱개 단가와 '구매총액 ÷ 수량'이 10배 이상 다름 (박스가를 낱개에 넣은 경우 등)
      if (num(it.unitPrice) > 0 && q > 0 && pr > 0) {
        var calc = pr / q, ratio = num(it.unitPrice) / calc;
        if (ratio >= 10 || ratio <= 0.1) add(it, '저장 단가 ≠ 총액÷수량', '저장 ₩' + Math.round(num(it.unitPrice)).toLocaleString('ko-KR') + ' vs 총액 ₩' + pr.toLocaleString('ko-KR') + ' ÷ ' + q + ' = ₩' + Math.round(calc).toLocaleString('ko-KR'));
      }
      // ③ 낱개 단가가 1~9원 (₩1 같은 입력 오류 의심)
      if (up > 0 && up < 10) add(it, '단가 10원 미만', '₩' + up);
      // ④ 수량 1 이상인데 낱개 단가 = 총액 (박스가를 낱개로 저장 의심)
      if (q > 1 && pr > 0 && num(it.unitPrice) > 0 && Math.round(num(it.unitPrice)) === Math.round(pr)) add(it, '낱개 단가 = 구매 총액', '총액 ₩' + pr.toLocaleString('ko-KR') + ' · 수량 ' + q);
    });
    out.sort(function (a, b) { return (a.parentName + a.name).localeCompare(b.parentName + b.name, 'ko'); });
    return out;
  }

  return {
    norm: norm,
    SYNONYMS: SYNONYMS,
    searchText: searchText,
    queryVariants: queryVariants,
    matchItem: matchItem,
    unitPriceOf: unitPriceOf,
    legacyUnitPrice: legacyUnitPrice,
    productFromLegacy: productFromLegacy,
    getProducts: getProducts,
    defaultProduct: defaultProduct,
    vendorLabel: vendorLabel,
    defaultChange: defaultChange,
    planMigration: planMigration,
    baseName: baseName,
    findPriceOutliers: findPriceOutliers,
    newProductId: uid
  };
});
