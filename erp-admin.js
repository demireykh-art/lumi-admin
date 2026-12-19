/* ===========================================================
   erp-admin.js — 재고 품목 ERP 메타데이터 정리 계획 (순수 함수, 화면·DB 없음)
   -----------------------------------------------------------
   · 2026-12-19 ERP Phase 1-2 (원장님 승인 12/19 — 추천 기본값)
   · planErpMeta(items, opts) → 품목별로 "비어 있는 필드만" 채울 부분 업데이트 계획.
     이미 값이 있는 필드는 data 에 넣지 않는다 → 여러 번 실행해도 안전(멱등).
   · 대상: baseUnit · contentQty/contentUnit · itemClass · openPolicy · openValidHours ·
     ledgerStart · products[].packUnit. variancePolicy 는 자동으로 쓰지 않는다(등급 기본표 사용).
   · 단위 판정은 erp-core.js(ErpCore.normalizeUnit·toBase)를 쓴다.
   · 통합앱 staff.html 이 window.ErpAdmin 으로, Node 테스트가 require 로 쓴다.
   =========================================================== */
(function (root, factory) {
  'use strict';
  var core = null;
  if (typeof module === 'object' && module.exports) {
    try { core = require('./erp-core.js'); } catch (e) { core = null; }
  }
  var api = factory(function () { return core || (root && root.ErpCore) || null; });
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ErpAdmin = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function (getCore) {
  'use strict';

  var KW = {
    consumable: ['주사기', '시린지', '니들', '바늘', '거즈', '장갑', '글러브', '알콜솜', '알코올솜', '알콜스왑', '솜',
      '마스크', '밴드', '듀오덤', '패드', '니트릴'],
    portion: ['믹스', '리도카인', '리도케인', '마취', '생리식염수', '주사마취'],
    high_value: ['보톡스', '코어톡스', '제오민', '비톡스', '필러', '쥬비덤', '벨로테로', '레스틸렌', '리쥬란', '물광',
      '스킨보톡스', '스킨부스터', '스컬트라', '쥬베룩', '엘란쎄']
  };
  var FILLER_KW = ['필러', '쥬비덤', '벨로테로', '레스틸렌', '스컬트라', '쥬베룩', '엘란쎄'];
  var BOTOX_KW = ['보톡스', '코어톡스', '제오민', '비톡스'];

  var CLASSES = ['high_value', 'portion', 'consumable', 'general'];
  var POLICIES = ['reuse_until_expiry', 'single_use_dispose', 'none'];
  var VARIANCE_DEFAULTS = {
    high_value: '±1개',
    portion: '±7%',
    consumable: '±15% (3,000원 미만 무시)',
    general: '±10% (3,000원 미만 무시)'
  };

  function has(v) { return v !== null && v !== undefined && v !== ''; }
  function textOf(item) {
    var al = Array.isArray(item.aliases) ? item.aliases.join(' ') : (item.aliases || '');
    return [item.parentName, item.name, item.category, al]
      .filter(function (x) { return has(x); }).join(' ').toLowerCase();
  }
  function hit(text, list) {
    for (var i = 0; i < list.length; i++) if (text.indexOf(list[i].toLowerCase()) >= 0) return true;
    return false;
  }

  function guessClass(item) {
    var t = textOf(item || {});
    if (hit(t, KW.consumable)) return 'consumable';
    if (hit(t, KW.portion)) return 'portion';
    if (hit(t, KW.high_value)) return 'high_value';
    return 'general';
  }
  function guessOpenPolicy(item, itemClass) {
    var t = textOf(item || {});
    if (itemClass === 'high_value' && hit(t, FILLER_KW)) return 'single_use_dispose';
    if (itemClass === 'high_value' && hit(t, BOTOX_KW)) return 'reuse_until_expiry';
    return 'none';
  }
  function hoursFor(policy) { return policy === 'reuse_until_expiry' ? 24 : 0; }

  function clone(o) {
    if (o === null || o === undefined) return o;
    try { return JSON.parse(JSON.stringify(o)); } catch (e) { return o; }
  }

  // procedures 문서 배열 → [{ procName, row }]
  function recipeRowsFor(recipes, item) {
    var out = [];
    (Array.isArray(recipes) ? recipes : []).forEach(function (p) {
      if (!p || !Array.isArray(p.recipe)) return;
      p.recipe.forEach(function (r) {
        if (!r) return;
        var byId = r.itemId && r.itemId === item.id;
        var byName = !r.itemId && has(r.itemName) && String(r.itemName).trim() === String(item.name || '').trim();
        if (byId || byName) out.push({ procName: p.name || p.procId || p.id || '', row: r });
      });
    });
    return out;
  }

  function planErpMeta(items, opts) {
    opts = opts || {};
    var now = opts.now || new Date().toISOString();
    var by = opts.by || 'erp-meta-tool';
    var recipes = Array.isArray(opts.recipes) ? opts.recipes : null;
    var core = getCore();
    var list = Array.isArray(items) ? items : [];

    var counts = { baseUnit: 0, content: 0, itemClass: 0, openPolicy: 0, openValidHours: 0, ledgerStart: 0, packUnit: 0 };
    var dist = { itemClass: {}, openPolicy: {} };
    CLASSES.forEach(function (c) { dist.itemClass[c] = 0; });
    POLICIES.forEach(function (p) { dist.openPolicy[p] = 0; });
    var updates = [], warnings = [], rows = [], noChange = 0;

    list.forEach(function (item) {
      if (!item) return;
      var data = {}, notes = [];
      var name = item.name || item.id || '';

      // 1) baseUnit
      if (!has(item.baseUnit)) {
        data.baseUnit = has(item.unit) ? item.unit : '개';
        counts.baseUnit++;
      }
      // 2) 함량
      var cq = item.contentQty, cu = item.contentUnit;
      var vol = Number(item.volumeMl);
      if (!has(cq) && !has(cu)) {
        if (vol > 0) {
          data.contentQty = vol; data.contentUnit = 'cc';
          counts.content++;
          notes.push('함량 volumeMl ' + vol + 'cc 에서 추정');
        }
      } else if (!has(cq) || !has(cu)) {
        warnings.push({ id: item.id, name: name, msg: '함량 일부만 등록 (contentQty/contentUnit 중 하나 없음)' });
      }
      // 3) itemClass
      var cls = has(item.itemClass) ? item.itemClass : guessClass(item);
      if (!has(item.itemClass)) { data.itemClass = cls; counts.itemClass++; }
      dist.itemClass[cls] = (dist.itemClass[cls] || 0) + 1;
      // 4) openPolicy / openValidHours
      var pol = has(item.openPolicy) ? item.openPolicy : guessOpenPolicy(item, cls);
      if (!has(item.openPolicy)) { data.openPolicy = pol; counts.openPolicy++; }
      var hrs = has(item.openValidHours) ? Number(item.openValidHours) : hoursFor(pol);
      if (!has(item.openValidHours)) { data.openValidHours = hrs; counts.openValidHours++; }
      dist.openPolicy[pol] = (dist.openPolicy[pol] || 0) + 1;
      // 6) ledgerStart
      if (!item.ledgerStart) {
        var qty = Number(item.currentStock);
        data.ledgerStart = {
          at: now,
          qty: isFinite(qty) ? qty : 0,
          locSnapshot: (item.locations && typeof item.locations === 'object') ? clone(item.locations) : {},
          by: by
        };
        counts.ledgerStart++;
      }
      // 7) products[].packUnit
      var packAdded = 0;
      if (Array.isArray(item.products) && item.products.length) {
        var merged = item.products.map(function (p) {
          if (p && !has(p.packUnit) && Number(p.packQty) > 1) {
            packAdded++;
            var q = {};
            Object.keys(p).forEach(function (k) { q[k] = p[k]; });
            q.packUnit = '박스';
            return q;
          }
          return p;
        });
        if (packAdded) { data.products = merged; counts.packUnit += packAdded; }
      }

      // 적용 후 모습(경고 판정용)
      var after = {};
      Object.keys(item).forEach(function (k) { after[k] = item[k]; });
      Object.keys(data).forEach(function (k) { after[k] = data[k]; });
      var hasContent = has(after.contentQty) && has(after.contentUnit);

      if (!hasContent && !(has(cq) || has(cu))) {
        warnings.push({ id: item.id, name: name,
          msg: cls === 'high_value' ? '고가 품목인데 함량(contentQty/contentUnit) 미등록' : '함량 미등록' });
      }
      if (recipes && core && typeof core.toBase === 'function') {
        recipeRowsFor(recipes, item).forEach(function (x) {
          var r = x.row, q = Number(r.qty) || 0;
          if (!q) return;
          if (core.toBase(after, q, r.unit) === null) {
            warnings.push({ id: item.id, name: name,
              msg: '레시피 단위 불일치 — ' + (x.procName || '시술') + ': ' + q + (r.unit || '') +
                ' (품목 단위 ' + (after.baseUnit || after.unit || '개') + ')' });
          }
        });
      }

      var keys = Object.keys(data);
      if (keys.length) {
        if (packAdded) notes.push('구매제품 ' + packAdded + '개에 packUnit 박스');
        updates.push({ id: item.id, name: name, data: data, notes: notes });
      } else noChange++;

      rows.push({
        id: item.id, name: name,
        baseUnit: after.baseUnit,
        content: hasContent ? (after.contentQty + String(after.contentUnit)) : '',
        itemClass: cls, openPolicy: pol, openValidHours: hrs,
        ledgerStart: item.ledgerStart ? '있음' : '추가',
        packUnits: (Array.isArray(after.products) ? after.products : [])
          .map(function (p) { return p && has(p.packUnit) ? p.packUnit : null; })
          .filter(function (x) { return x; }),
        changed: keys
      });
    });

    return { total: list.length, updates: updates, counts: counts, dist: dist, warnings: warnings,
      noChange: noChange, rows: rows, generatedAt: now };
  }

  function buildErpMetaReport(plan, title) {
    plan = plan || {};
    var c = plan.counts || {}, d = plan.dist || { itemClass: {}, openPolicy: {} };
    var at = plan.generatedAt || new Date().toISOString();
    var L = [];
    L.push('[' + (title || '점검') + '] 재고 ERP 품목 메타 정리 · ' + at);
    L.push('■ 전체 ' + (plan.total || 0) + '건 · 바뀔 품목 ' + (plan.updates || []).length + '건 · 변경 없음 ' + (plan.noChange || 0) + '건');
    L.push('■ 항목별 대상: baseUnit ' + (c.baseUnit || 0) + ' · 함량 ' + (c.content || 0) + ' · itemClass ' + (c.itemClass || 0) +
      ' · openPolicy ' + (c.openPolicy || 0) + ' · openValidHours ' + (c.openValidHours || 0) +
      ' · ledgerStart ' + (c.ledgerStart || 0) + ' · packUnit(제품) ' + (c.packUnit || 0));
    L.push('■ 등급 분포: ' + Object.keys(d.itemClass).map(function (k) { return k + ' ' + d.itemClass[k]; }).join(' · '));
    L.push('■ 개봉정책 분포: ' + Object.keys(d.openPolicy).map(function (k) { return k + ' ' + d.openPolicy[k]; }).join(' · '));
    L.push('■ 허용 오차(variancePolicy 자동 기록 안 함 · 등급 기본표): ' +
      CLASSES.map(function (k) { return k + ' ' + VARIANCE_DEFAULTS[k]; }).join(' / '));
    L.push('');
    L.push('■ 품목별');
    (plan.rows || []).forEach(function (r, i) {
      L.push((i + 1) + '. ' + r.name + ' — ' + (r.baseUnit || '개') + ' · ' + (r.content ? '함량 ' + r.content : '함량 없음') +
        ' · ' + r.itemClass + ' · ' + r.openPolicy + '(' + r.openValidHours + 'h)' +
        ' · ledgerStart ' + r.ledgerStart +
        ' · packUnit ' + (r.packUnits.length ? r.packUnits.join('/') : '-') +
        (r.changed.length ? ' → 바뀔 필드: ' + r.changed.join(', ') : ' (변경 없음)'));
    });
    var w = plan.warnings || [];
    L.push('');
    L.push('■ 경고 ' + w.length + '건');
    w.forEach(function (x, i) { L.push('  ' + (i + 1) + '. ' + x.name + ' — ' + x.msg); });
    L.push('');
    L.push('적용 시 updates ' + (plan.updates || []).length + '건만 배치 업데이트하며 이미 값이 있는 필드는 바꾸지 않습니다.');
    return L.join('\n');
  }

  return {
    KEYWORDS: KW,
    VARIANCE_DEFAULTS: VARIANCE_DEFAULTS,
    guessClass: guessClass,
    guessOpenPolicy: guessOpenPolicy,
    planErpMeta: planErpMeta,
    buildErpMetaReport: buildErpMetaReport
  };
});
