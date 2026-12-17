/* ===========================================================
   treat-prep.js — 재고 「🧪 시술준비」 데이터 로직 (화면 없음)
   -----------------------------------------------------------
   · 원본: 홈페이지 가격안내 https://www.lumiclinic.co.kr/data/price.json
     (홈페이지 저장소 demireykh-art/lumiclinic 의 lumiclinic/data/price.json).
     통합앱 수가표(settings/feeSchedule)와는 다른 데이터라 섞지 않는다.
   · items[] 를 cat + name 으로 묶어 '시술' 하나에 옵션(범위·가격) 여러 줄로 만든다.
     분류 순서는 catOrder 를 따른다(홈페이지 price.html 과 같은 순서).
   · 시술별 준비방법은 Firestore treatmentProtocols/{keyFor(cat,name)} 에 둔다.
   · 화면은 treat-prep-tab.js. Node 단위 테스트(test/treatprep/)도 이 파일을 require 한다.
   =========================================================== */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;   // Node 테스트
  if (root) root.TreatPrep = api;                                           // 브라우저
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function () {
  'use strict';

  var PRICE_URL = 'https://www.lumiclinic.co.kr/data/price.json';
  var CACHE_KEY = 'staff_price_v1';
  var COLLECTION = 'treatmentProtocols';
  // 원가는 관리자만 — 별도 컬렉션(규칙: firestore.rules isCostAdmin). 화면도 이 목록으로 숨긴다.
  var COST_COLLECTION = 'treatmentCosts';
  var COST_ADMIN_EMAILS = ['clinic.lumi@gmail.com'];
  function isCostAdmin(email) { return COST_ADMIN_EMAILS.indexOf(String(email || '').trim().toLowerCase()) >= 0; }

  function str(v) { return v == null ? '' : String(v).trim(); }

  // djb2 → base36. 같은 분류+시술명이면 언제나 같은 문서 키.
  function djb2(s) {
    var h = 5381;
    s = String(s);
    for (var i = 0; i < s.length; i++) h = (((h << 5) + h) + s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }
  function keyFor(cat, name) { return 'tp_' + djb2(str(cat) + '|' + str(name)); }

  // price.json → 화면용 묶음
  //   { version, generatedAt, foot[], cats:[{cat, desc, treatments:[{key,cat,name,desc,options:[{uid,range,display,price,from,ask}]}]}] }
  function normalize(data) {
    data = data || {};
    var items = Array.isArray(data.items) ? data.items : [];
    var catDesc = (data.catDesc && typeof data.catDesc === 'object') ? data.catDesc : {};
    var order = Array.isArray(data.catOrder) ? data.catOrder.map(str).filter(Boolean) : [];
    // catOrder 에 없는 분류가 items 에 있으면 맨 뒤에 나온 순서대로 붙인다(안 보이게 빠지지 않도록)
    items.forEach(function (it) {
      var c = str(it && it.cat);
      if (c && order.indexOf(c) < 0) order.push(c);
    });
    var byCat = {};
    order.forEach(function (c) { byCat[c] = { cat: c, desc: str(catDesc[c]), treatments: [], _idx: {} }; });
    items.forEach(function (it) {
      if (!it) return;
      var c = str(it.cat), n = str(it.name);
      if (!c || !n) return;
      var bucket = byCat[c];
      var t = bucket._idx[n];
      if (!t) {
        t = { key: keyFor(c, n), cat: c, name: n, desc: str(it.desc), options: [] };
        bucket._idx[n] = t;
        bucket.treatments.push(t);
      } else if (!t.desc && str(it.desc)) {
        t.desc = str(it.desc);
      }
      t.options.push({
        uid: str(it.uid),
        range: str(it.range),
        display: str(it.display),
        price: (typeof it.price === 'number' ? it.price : null),
        from: !!it.from,
        ask: !!it.ask
      });
    });
    var cats = order.map(function (c) { var b = byCat[c]; delete b._idx; return b; })
      .filter(function (b) { return b.treatments.length > 0; });
    return {
      version: str(data.version),
      generatedAt: str(data.generatedAt),
      foot: Array.isArray(data.foot) ? data.foot.map(str).filter(Boolean) : [],
      cats: cats
    };
  }

  // 가격 칸 문구 (홈페이지 표시값 우선)
  function priceLabel(opt) {
    if (!opt) return '';
    if (opt.ask) return opt.display || '상담 후 안내';
    if (opt.display) return opt.display;
    if (typeof opt.price === 'number') return opt.price.toLocaleString('ko-KR') + '원' + (opt.from ? '~' : '');
    return '';
  }

  // 검색어 정규화: 공백·가운뎃점·괄호 무시, 소문자
  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[\s·・()\[\]（）]/g, ''); }

  // 검색: 분류명이 맞으면 그 분류 전체, 아니면 시술명·설명·옵션 범위(+ 기록된 준비방법)로 거른다.
  //   protos: { key: {protocol, note} } (선택)
  function filter(model, q, protos) {
    var nq = norm(q);
    if (!model || !nq) return model ? model.cats : [];
    protos = protos || {};
    var out = [];
    model.cats.forEach(function (c) {
      if (norm(c.cat).indexOf(nq) >= 0) { out.push(c); return; }
      var ts = c.treatments.filter(function (t) {
        var p = protos[t.key] || {};
        var hay = [t.name, t.desc, p.protocol, p.note].concat(t.options.map(function (o) { return o.range; })).join(' ');
        return norm(hay).indexOf(nq) >= 0;
      });
      if (ts.length) out.push({ cat: c.cat, desc: c.desc, treatments: ts });
    });
    return out;
  }

  function hasRecord(p) { return !!(p && (str(p.protocol) || str(p.note))); }
  function countRecorded(protos) {
    var n = 0;
    Object.keys(protos || {}).forEach(function (k) { if (hasRecord(protos[k])) n++; });
    return n;
  }

  // 'YYYY-MM-DD HH:mm' (로컬)
  function fmtTime(v) {
    if (!v) return '';
    var d = (v instanceof Date) ? v : (typeof v.toDate === 'function' ? v.toDate() : new Date(v));
    if (!d || isNaN(d.getTime())) return '';
    var p = function (n) { return n < 10 ? '0' + n : String(n); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function readCache(storage) {
    try {
      var raw = storage && storage.getItem(CACHE_KEY);
      if (!raw) return null;
      var c = JSON.parse(raw);
      return (c && Array.isArray(c.items)) ? c : null;
    } catch (e) { return null; }
  }
  function writeCache(storage, data) {
    try {
      if (!storage) return;
      storage.setItem(CACHE_KEY, JSON.stringify({
        version: data.version || '', generatedAt: data.generatedAt || '',
        items: data.items || [], catOrder: data.catOrder || [], catDesc: data.catDesc || {},
        foot: data.foot || [], savedAt: new Date().toISOString()
      }));
    } catch (e) { /* 저장 공간 부족 등은 무시 */ }
  }

  // price.json 로드: 네트워크(no-store) → 실패 시 localStorage 캐시.
  //   반환 { model, source:'network'|'cache', savedAt, error }
  function load(fetchFn, storage) {
    fetchFn = fetchFn || (typeof fetch === 'function' ? fetch : null);
    var fallback = function (err) {
      var c = readCache(storage);
      if (!c) throw (err || new Error('가격안내를 불러오지 못했습니다'));
      return { model: normalize(c), source: 'cache', savedAt: c.savedAt || '', error: err ? String(err.message || err) : '' };
    };
    if (!fetchFn) return Promise.resolve().then(function () { return fallback(new Error('fetch 없음')); });
    return Promise.resolve()
      .then(function () { return fetchFn(PRICE_URL, { cache: 'no-store' }); })
      .then(function (r) {
        if (!r || !r.ok) throw new Error('HTTP ' + (r && r.status));
        return r.json();
      })
      .then(function (data) {
        if (!data || !Array.isArray(data.items)) throw new Error('형식 오류');
        writeCache(storage, data);
        return { model: normalize(data), source: 'network', savedAt: new Date().toISOString(), error: '' };
      })
      .catch(fallback);
  }

  // ── 원가 (시술 1회에 들어가는 재고 품목 × 수량) ──
  //   행: {itemId, name, unit, qty, unitPrice}. qty 는 소수 허용(0.5, 2.5 …).
  //   '1,5' 처럼 쉼표로 쓴 소수도 받는다. 음수·숫자 아님 → 0.
  function parseQty(v) {
    if (typeof v === 'number') return (isFinite(v) && v > 0) ? v : 0;
    var s = String(v == null ? '' : v).trim().replace(/\s/g, '');
    if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');   // 2,5 → 2.5 (1,000 은 천 단위)
    s = s.replace(/,/g, '');
    var n = Number(s);
    return (isFinite(n) && n > 0) ? n : 0;
  }
  function rowCost(row) {
    if (!row) return 0;
    var u = Number(row.unitPrice) || 0, q = parseQty(row.qty);
    return Math.round(u * q);
  }
  function costTotal(rows) {
    return (Array.isArray(rows) ? rows : []).reduce(function (s, r) { return s + rowCost(r); }, 0);
  }
  // 저장용으로 정리: 이름 없는 행 제거, 숫자 정규화
  function cleanCostRows(rows) {
    return (Array.isArray(rows) ? rows : []).filter(function (r) { return r && str(r.name); }).map(function (r) {
      return { itemId: str(r.itemId), name: str(r.name), unit: str(r.unit) || '개',
        qty: parseQty(r.qty), unitPrice: Math.max(0, Number(r.unitPrice) || 0) };
    });
  }
  function hasCost(p) { return !!(p && Array.isArray(p.costItems) && p.costItems.length); }

  return {
    COST_COLLECTION: COST_COLLECTION, COST_ADMIN_EMAILS: COST_ADMIN_EMAILS, isCostAdmin: isCostAdmin,
    parseQty: parseQty, rowCost: rowCost, costTotal: costTotal, cleanCostRows: cleanCostRows, hasCost: hasCost,
    PRICE_URL: PRICE_URL, CACHE_KEY: CACHE_KEY, COLLECTION: COLLECTION,
    djb2: djb2, keyFor: keyFor, normalize: normalize, priceLabel: priceLabel,
    norm: norm, filter: filter, hasRecord: hasRecord, countRecorded: countRecorded,
    fmtTime: fmtTime, readCache: readCache, writeCache: writeCache, load: load
  };
});
