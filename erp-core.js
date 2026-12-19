/* ===========================================================
   erp-core.js — ERP 재고 계산 기반 (순수 함수, 화면·DB 없음)
   -----------------------------------------------------------
   · 2026-12-19 ERP Phase 1-1 (원장님 승인 12/19 — 추천 기본값)
   · ① 3층 단위 환산: 구매단위(products[].packUnit) → baseUnit → 사용단위(contentUnit)
     ② 품목 등급별 허용 오차(high_value ±1개 / portion ±7% / consumable ±15% / general ±10%)
     ③ 개봉 잔량(openUnits) 선소진 계획 planConsume — item 을 바꾸지 않고 계획만 돌려준다
     ③-2 차감 엔진 v2 buildDeductionPlanV2 · 환원 buildRefundPlanV2 (ERP 2-2)
     ④ 이론재고 theoretical = ledgerStart.qty + 이후 거래(tx.qty, 부호 포함) 합
     ⑤ 비정상 재고 탐지 룰 evalSingleGap · evalTrend · evalUnrecorded · evalPattern (ERP 3-1)
     ⑥ 실사 v2 정산 계획 buildStockCountPlan · stockCountRow · errorBar (ERP 3-2)
     ⑦ stockAlerts 알림 계획 buildStockAlertsPlan · 24h 중복 방지 · 확인/무시 전이 · isStockAdmin (ERP 3-3)
     ⑧ 주간 고가 스팟 실사 buildWeeklyErrorSeries · mergeWeeklyHighSeries · lastWeeklySpotInfo (ERP 3-5)
   · 새 필드(baseUnit·contentQty·contentUnit·itemClass·openPolicy·openValidHours·openUnits·
     ledgerStart·products[].packUnit)가 없는 기존 품목에서도 동작한다(unit·volumeMl 폴백).
   · 단위가 안 맞으면 null — 절대 1:1 로 빼지 않는다.
   · 통합앱 staff.html 이 window.ErpCore 로, Node 테스트가 require 로 쓴다.
   =========================================================== */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ErpCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function () {
  'use strict';

  var EPS = 1e-6;

  function r4(x) {
    var n = Number(x);
    if (!isFinite(n)) return n;
    var v = Math.round((n + (n >= 0 ? Number.EPSILON : -Number.EPSILON)) * 1e4) / 1e4;
    return v === 0 ? 0 : v; // -0 방지
  }

  // ---------- 시간 ----------
  // Date · ISO 문자열 · ms 숫자 · Firestore Timestamp({toDate} / {seconds}) 허용
  function toMs(v) {
    if (v == null || v === '') return NaN;
    if (v instanceof Date) return v.getTime();
    if (typeof v === 'number') return v;
    if (typeof v.toDate === 'function') return v.toDate().getTime();
    if (typeof v === 'object' && v.seconds != null) return Number(v.seconds) * 1000 + Math.floor(Number(v.nanoseconds || 0) / 1e6);
    return new Date(v).getTime();
  }
  function nowMs(now) {
    var t = toMs(now);
    return isFinite(t) ? t : Date.now();
  }

  // ---------- 1) 단위 ----------
  var UNIT_SYNONYMS = {
    'cc': 'cc', 'ml': 'cc', '㎖': 'cc', '㏄': 'cc', '㎤': 'cc',
    '개': '개', 'ea': '개', 'vial': '개', '바이알': '개', '병': '개', 'syringe': '개', '시린지': '개',
    'u': 'u', 'iu': 'u', 'unit': 'u',
    '샷': '샷', 'shot': '샷',
    '회': '회', '회차': '회',
    '스틱': '스틱', 'stick': '스틱'
  };

  function normalizeUnit(unit) {
    if (unit == null) return '';
    var s = String(unit).trim().toLowerCase();
    if (!s) return '';
    return Object.prototype.hasOwnProperty.call(UNIT_SYNONYMS, s) ? UNIT_SYNONYMS[s] : s;
  }

  function baseUnitOf(item) {
    item = item || {};
    var b = item.baseUnit != null ? item.baseUnit : item.unit;
    return normalizeUnit(b != null ? b : '개') || '개';
  }

  // 대표 함량 { qty, unit } — contentQty 우선, 없으면 volumeMl(cc)
  function contentOf(item) {
    item = item || {};
    var cq = Number(item.contentQty);
    var hasVol = Number(item.volumeMl) > 0;
    if (!(cq > 0)) cq = hasVol ? Number(item.volumeMl) : 0;
    var cu = normalizeUnit(item.contentUnit != null ? item.contentUnit : (hasVol ? 'cc' : ''));
    return { qty: cq, unit: cu };
  }

  // 사용단위 후보 목록: 대표 함량 + contentUnits[{unit, qty}]
  function contentList(item) {
    var list = [];
    var c = contentOf(item);
    if (c.unit && c.qty > 0) list.push(c);
    var extra = Array.isArray(item && item.contentUnits) ? item.contentUnits : [];
    extra.forEach(function (x) {
      var u = normalizeUnit(x && x.unit), q = Number(x && x.qty);
      if (u && q > 0) list.push({ qty: q, unit: u });
    });
    return list;
  }

  function findPack(item, u) {
    var prods = Array.isArray(item && item.products) ? item.products : [];
    for (var i = 0; i < prods.length; i++) {
      var p = prods[i] || {};
      if (normalizeUnit(p.packUnit) === u && Number(p.packQty) > 0) return Number(p.packQty);
    }
    return 0;
  }

  // qty(unit) → base 수량. 환산 불가면 null
  function toBase(item, qty, unit) {
    item = item || {};
    if (qty === null || qty === undefined || qty === '') return null;
    var q = Number(qty);
    if (!isFinite(q)) return null;
    if (q === 0) return 0;
    var u = normalizeUnit(unit), base = baseUnitOf(item);
    if (u === '' || u === base) return r4(q);
    var cl = contentList(item);
    for (var i = 0; i < cl.length; i++) if (cl[i].unit === u) return r4(q / cl[i].qty);
    var pq = findPack(item, u);
    if (pq > 0) return r4(q * pq);
    return null;
  }

  // base 수량 → unit 수량. 환산 불가면 null
  function fromBase(item, baseQty, unit) {
    item = item || {};
    if (baseQty === null || baseQty === undefined || baseQty === '') return null;
    var q = Number(baseQty);
    if (!isFinite(q)) return null;
    if (q === 0) return 0;
    var u = normalizeUnit(unit), base = baseUnitOf(item);
    if (u === '' || u === base) return r4(q);
    var cl = contentList(item);
    for (var i = 0; i < cl.length; i++) if (cl[i].unit === u) return r4(q * cl[i].qty);
    var pq = findPack(item, u);
    if (pq > 0) return r4(q / pq);
    return null;
  }

  // ---------- 2) 허용 오차 ----------
  var DEFAULT_SETTINGS = {
    classes: {
      high_value: { pct: 0, absCount: 1, absCostWon: 0 },
      portion: { pct: 0.07, absCount: 0, absCostWon: 0 },
      consumable: { pct: 0.15, absCount: 0, absCostWon: 3000 },
      general: { pct: 0.10, absCount: 0, absCostWon: 3000 }
    }
  };

  // ---------- settings/erp 설정 문서 (ERP 2-1) ----------
  // 허용오차 등급표는 DEFAULT_SETTINGS.classes 를 그대로 쓴다(중복 정의 금지).
  var ERP_SETTINGS_DEFAULTS = {
    deductMode: 'charting',
    classes: DEFAULT_SETTINGS.classes,
    minLossWon: 30000,
    trend: { weeks: 4, absCountMultiplier: 2, pctOfTheory: 0.05 },
    hygieneCostPerCase: 1000,
    leadDays: 3
  };

  function cloneJson(v) {
    if (v == null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(cloneJson);
    var o = {};
    for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) o[k] = cloneJson(v[k]);
    return o;
  }
  function isPlainObj(v) { return v != null && typeof v === 'object' && !Array.isArray(v); }

  // null/빈 객체도 받아서 기본값으로 채운 새 객체를 돌려준다(입력 불변). 모르는 필드는 그대로 둔다.
  function normalizeErpSettings(data) {
    var src = isPlainObj(data) ? cloneJson(data) : {};
    var out = src;
    var mode = src.deductMode;
    out.deductMode = (typeof mode === 'string' && mode.trim() !== '') ? mode.trim() : ERP_SETTINGS_DEFAULTS.deductMode;
    var givenClasses = isPlainObj(src.classes) ? src.classes : {};
    var classes = {};
    for (var gk in givenClasses) if (Object.prototype.hasOwnProperty.call(givenClasses, gk)) classes[gk] = givenClasses[gk];
    var defC = ERP_SETTINGS_DEFAULTS.classes;
    for (var ck in defC) {
      if (!Object.prototype.hasOwnProperty.call(defC, ck)) continue;
      var g = isPlainObj(givenClasses[ck]) ? givenClasses[ck] : {};
      var merged = {};
      for (var gf in g) if (Object.prototype.hasOwnProperty.call(g, gf)) merged[gf] = g[gf];
      ['pct', 'absCount', 'absCostWon'].forEach(function (f) {
        merged[f] = (g[f] != null && g[f] !== '' && isFinite(Number(g[f]))) ? Number(g[f]) : defC[ck][f];
      });
      classes[ck] = merged;
    }
    out.classes = classes;
    ['minLossWon', 'hygieneCostPerCase', 'leadDays'].forEach(function (f) {
      out[f] = (src[f] != null && src[f] !== '' && isFinite(Number(src[f]))) ? Number(src[f]) : ERP_SETTINGS_DEFAULTS[f];
    });
    var gt = isPlainObj(src.trend) ? src.trend : {};
    var trend = {};
    for (var tk in gt) if (Object.prototype.hasOwnProperty.call(gt, tk)) trend[tk] = gt[tk];
    var defT = ERP_SETTINGS_DEFAULTS.trend;
    for (var tf in defT) {
      trend[tf] = (gt[tf] != null && gt[tf] !== '' && isFinite(Number(gt[tf]))) ? Number(gt[tf]) : defT[tf];
    }
    out.trend = trend;
    return out;
  }

  // deductMode 가 없으면 charting 으로 본다 → 월 업로드 일괄 차감(legacy)은 명시적으로 켰을 때만.
  function isLegacyAutoDeduct(settings) {
    var m = settings && typeof settings.deductMode === 'string' && settings.deductMode.trim() !== ''
      ? settings.deductMode.trim() : 'charting';
    return m !== 'charting';
  }

  function classSetting(cls, settings) {
    var def = DEFAULT_SETTINGS.classes[cls] || DEFAULT_SETTINGS.classes.general;
    var given = settings && settings.classes && settings.classes[cls];
    if (!given) return def;
    return {
      pct: given.pct != null ? Number(given.pct) : def.pct,
      absCount: given.absCount != null ? Number(given.absCount) : def.absCount,
      absCostWon: given.absCostWon != null ? Number(given.absCostWon) : def.absCostWon
    };
  }

  function allowedError(item, theoretical, unitCost, settings) {
    item = item || {};
    var cls = item.itemClass != null ? item.itemClass : 'general';
    var c = classSetting(cls, settings);
    var vp = item.variancePolicy || {};
    var pct = vp.pct != null ? Number(vp.pct) : c.pct;
    var absCount = vp.absCount != null ? Number(vp.absCount) : c.absCount;
    var absCostWon = c.absCostWon;
    var th = Number(theoretical);
    if (!isFinite(th)) th = 0;
    var t = Math.max(th, 1);
    var uc = Number(unitCost);
    var byCost = uc > 0 ? absCostWon / uc : 0;
    return r4(Math.max(pct * t, absCount, byCost));
  }

  // ---------- 3) 개봉 잔량 선소진 계획 ----------
  var _seq = 0;
  function newOpenId(ms) {
    _seq = (_seq + 1) % 1679616;
    return 'ou_' + ms.toString(36) + '_' + _seq.toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function clone(o) {
    if (Array.isArray(o)) return o.map(clone);
    if (o && typeof o === 'object' && !(o instanceof Date) && typeof o.toDate !== 'function') {
      var out = {};
      for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = clone(o[k]);
      return out;
    }
    return o;
  }

  function sealedList(item) {
    var locs = (item && item.locations) || {};
    return Object.keys(locs).map(function (loc) { return { loc: loc, q: Number(locs[loc]) || 0 }; })
      .filter(function (x) { return x.q > 0; });
  }

  function isUsableOpen(ou, tNow) {
    if (!ou || (ou.status || 'active') !== 'active') return false;
    if (!(Number(ou.remainingQty) > 0)) return false;
    var exp = toMs(ou.expiresAt);
    if (isFinite(exp) && exp <= tNow) return false;
    return true;
  }

  function planConsume(item, needBase, now) {
    item = item || {};
    var tNow = nowMs(now);
    var policy = item.openPolicy || 'none';
    var c = contentOf(item);
    var cq = c.qty > 0 ? c.qty : 1;
    var cu = c.unit;
    var need = Number(needBase);
    if (!isFinite(need)) need = 0;
    var inOpen = Array.isArray(item.openUnits) ? item.openUnits : [];
    var openUnits = clone(inOpen);
    var sealed = sealedList(item);
    var sealedTotal = sealed.reduce(function (s, x) { return s + x.q; }, 0);

    var plan = {
      ok: true,
      needBase: r4(Math.max(need, 0)),
      needUsage: r4(Math.max(need, 0) * cq),
      contentQty: cq,
      fromOpen: [],
      closeOpen: [],
      newOpen: [],
      fromSealed: {},
      disposal: [],
      openUnits: openUnits,
      sealedRemainBase: r4(sealedTotal),
      shortageBase: 0
    };
    if (need <= 0) return plan;

    var usePolicyOpen = policy === 'reuse_until_expiry' || policy === 'single_use_dispose';
    // 이 정책에서 쓸 수 있는 개봉 잔량(오래 연 것부터)
    var usable = [];
    if (usePolicyOpen) {
      openUnits.forEach(function (ou, idx) { if (isUsableOpen(ou, tNow)) usable.push({ ou: ou, idx: idx }); });
      usable.sort(function (a, b) {
        var ta = toMs(a.ou.openedAt), tb = toMs(b.ou.openedAt);
        ta = isFinite(ta) ? ta : 0; tb = isFinite(tb) ? tb : 0;
        return ta - tb || a.idx - b.idx;
      });
    }
    var openAvailBase = usable.reduce(function (s, x) { return s + Number(x.ou.remainingQty) / cq; }, 0);

    if (openAvailBase + sealedTotal + EPS < need) {
      plan.ok = false;
      plan.openUnits = inOpen.slice();
      plan.shortageBase = r4(need - openAvailBase - sealedTotal);
      return plan;
    }

    if (!usePolicyOpen) {
      // 'none' — 재고 많은 장소부터 base 단위로 차감 (_planDeduction 과 같은 방식)
      sealed.sort(function (a, b) { return b.q - a.q; });
      var rem = need;
      sealed.forEach(function (x) {
        if (rem <= EPS) return;
        var take = Math.min(x.q, rem);
        plan.fromSealed[x.loc] = r4(take);
        rem -= take;
      });
      plan.sealedRemainBase = r4(sealedTotal - need);
      return plan;
    }

    // ① 개봉 잔량 FIFO 소진 (사용단위)
    var remU = need * cq;
    usable.forEach(function (x) {
      if (remU <= EPS) return;
      var have = Number(x.ou.remainingQty);
      var use = Math.min(have, remU);
      var after = have - use;
      remU -= use;
      var closed = after <= EPS;
      x.ou.remainingQty = closed ? 0 : r4(after);
      if (closed) { x.ou.status = 'empty'; plan.closeOpen.push(x.ou.openId); }
      plan.fromOpen.push({ openId: x.ou.openId, loc: x.ou.loc, usageUsed: r4(use), remainAfter: x.ou.remainingQty });
    });

    // ② 모자라면 sealed 낱개를 연다 (가장 많은 장소부터, 낱개 1개 = cq 사용단위)
    var taken = 0;
    while (remU > EPS) {
      sealed.sort(function (a, b) { return b.q - a.q; });
      var src = sealed[0];
      if (!src || src.q <= EPS) break; // SHORT 검사를 통과했으므로 오지 않는다
      var chunk = Math.min(1, src.q);         // 장소에 낱개 일부만 남은 경우 대비
      src.q -= chunk;
      taken += chunk;
      plan.fromSealed[src.loc] = r4((plan.fromSealed[src.loc] || 0) + chunk);
      var supply = chunk * cq;
      var use2 = Math.min(supply, remU);
      remU -= use2;
      var left = supply - use2;
      if (left <= EPS) continue; // 딱 떨어지면 openUnit 을 남기지 않는다
      var id = newOpenId(tNow);
      var openedAt = new Date(tNow).toISOString();
      if (policy === 'reuse_until_expiry') {
        var hrs = Number(item.openValidHours) > 0 ? Number(item.openValidHours) : 24;
        var expiresAt = new Date(tNow + hrs * 3600 * 1000).toISOString();
        var nu = { openId: id, status: 'active', loc: src.loc, contentQty: cq, contentUnit: cu,
          remainingQty: r4(left), openedAt: openedAt, expiresAt: expiresAt };
        openUnits.push(nu);
        plan.newOpen.push({ loc: src.loc, contentQty: cq, contentUnit: cu, remainingQty: r4(left), expiresAt: expiresAt });
      } else {
        openUnits.push({ openId: id, status: 'disposed', loc: src.loc, contentQty: cq, contentUnit: cu,
          remainingQty: 0, openedAt: openedAt, disposedAt: openedAt });
        plan.disposal.push({ usageQty: r4(left), baseQty: r4(left / cq), reason: 'residual_single_use' });
      }
    }
    plan.sealedRemainBase = r4(sealedTotal - taken);
    return plan;
  }

  // ---------- 3-2) 차감 엔진 v2 계획 (ERP 2-2) ----------
  // planConsume 을 확장: 개봉 생성·닫기 원장 tx(qty 0)·single_use 잔량 폐기 tx·원가 스냅샷.
  // 순수 함수 — item·openUnits·locations 를 바꾸지 않고 "적용할 계획"만 돌려준다.
  // 재고 단가 — staff.html _invUnitPrice / equipment.js invUnitPrice 와 같은 규칙(base 단위 1개 원가)
  function invUnitCost(item) {
    if (!item) return 0;
    if (Number(item.unitPrice) > 0) return Math.round(Number(item.unitPrice));
    var pq = Number(item.purchaseQty) || 0, pp = Number(item.purchasePrice) || 0;
    return pq > 0 ? Math.round(pp / pq) : 0;
  }

  function sortedUsableOpen(openUnits, tNow) {
    var usable = [];
    openUnits.forEach(function (ou, idx) { if (isUsableOpen(ou, tNow)) usable.push({ ou: ou, idx: idx }); });
    usable.sort(function (a, b) {
      var ta = toMs(a.ou.openedAt), tb = toMs(b.ou.openedAt);
      ta = isFinite(ta) ? ta : 0; tb = isFinite(tb) ? tb : 0;
      return ta - tb || a.idx - b.idx;
    });
    return usable;
  }

  function buildDeductionPlanV2(item, needBase, now) {
    item = item || {};
    var tNow = nowMs(now);
    var nowIso = new Date(tNow).toISOString();
    var policy = item.openPolicy || 'none';
    if (policy !== 'reuse_until_expiry' && policy !== 'single_use_dispose') policy = 'none';
    var c = contentOf(item);
    var hasContent = c.qty > 0 && !!c.unit;
    var cq = c.qty > 0 ? c.qty : 1;
    var cu = c.unit;
    var need = Number(needBase);
    if (!isFinite(need) || need < 0) need = 0;
    var inOpen = Array.isArray(item.openUnits) ? item.openUnits : [];
    var openUnits = clone(inOpen);
    var sealed = sealedList(item);
    var sealedTotal = sealed.reduce(function (s, x) { return s + x.q; }, 0);
    var unitCost = invUnitCost(item);

    var plan = {
      ok: true,
      policy: policy,
      needBase: r4(need),
      needUsage: r4(need * cq),
      contentQty: cq,
      // 스냅샷
      baseUnit: baseUnitOf(item),
      usageQty: hasContent ? r4(need * cq) : r4(need),
      usageUnit: hasContent ? cu : baseUnitOf(item),
      unitCost: unitCost,
      costWon: Math.round(need * unitCost),
      // planConsume 호환 필드
      fromOpen: [],
      closeOpen: [],
      newOpen: [],
      fromSealed: {},
      disposal: [],
      openUnits: openUnits,
      sealedRemainBase: r4(sealedTotal),
      shortageBase: 0,
      // v2 추가 필드
      openBreakdown: {},      // { openId: 사용단위 사용량 }
      locBreakdown: {},       // = fromSealed (원장 tx 에 그대로 넣는 이름)
      openCreated: [],        // 새로 만든 openUnit 전체 문서 (status active|disposed)
      openClosed: [],         // [{ openId, closeReason:'empty' }]
      expiredOpen: [],        // 만료라 건너뛴 active openUnit id (폐기 처리는 2-4/2-5)
      openTx: [],             // 원장 open tx 계획 (qty 0)
      disposeTx: []           // 원장 dispose tx 계획 (residual_single_use)
    };
    plan.locBreakdown = plan.fromSealed;
    if (need <= 0) return plan;

    var usePolicyOpen = policy !== 'none';
    var usable = usePolicyOpen ? sortedUsableOpen(openUnits, tNow) : [];
    if (usePolicyOpen) {
      openUnits.forEach(function (ou) {
        if (ou && (ou.status || 'active') === 'active' && Number(ou.remainingQty) > 0) {
          var exp = toMs(ou.expiresAt);
          if (isFinite(exp) && exp <= tNow) plan.expiredOpen.push(ou.openId);
        }
      });
    }
    var openAvailBase = usable.reduce(function (s, x) { return s + Number(x.ou.remainingQty) / cq; }, 0);

    // 재고 부족 — 부분 적용 계획을 내지 않는다
    if (openAvailBase + sealedTotal + EPS < need) {
      plan.ok = false;
      plan.openUnits = clone(inOpen);
      plan.shortageBase = r4(need - openAvailBase - sealedTotal);
      plan.usableOpenBase = r4(openAvailBase);
      plan.sealedTotalBase = r4(sealedTotal);
      return plan;
    }

    function takeSealed(amount) {
      // 재고 많은 장소부터 그리디 (_planDeduction 과 같은 방식). 실제로 뺀 [{loc,q}] 반환
      var out = [];
      var rem = amount;
      while (rem > EPS) {
        sealed.sort(function (a, b) { return b.q - a.q; });
        var src = sealed[0];
        if (!src || src.q <= EPS) break;
        var take = Math.min(src.q, rem);
        src.q -= take;
        rem -= take;
        plan.fromSealed[src.loc] = r4((plan.fromSealed[src.loc] || 0) + take);
        out.push({ loc: src.loc, q: take });
      }
      return out;
    }

    if (!usePolicyOpen) {
      takeSealed(need);
      plan.sealedRemainBase = r4(sealedTotal - need);
      return plan;
    }

    // ① 개봉 잔량 선소진 (openedAt 오래된 순, 사용단위)
    var remU = need * cq;
    usable.forEach(function (x) {
      if (remU <= EPS) return;
      var have = Number(x.ou.remainingQty);
      var use = Math.min(have, remU);
      var after = have - use;
      remU -= use;
      var closed = after <= EPS;
      x.ou.remainingQty = closed ? 0 : r4(after);
      plan.openBreakdown[x.ou.openId] = r4((plan.openBreakdown[x.ou.openId] || 0) + use);
      plan.fromOpen.push({ openId: x.ou.openId, loc: x.ou.loc, usageUsed: r4(use), remainAfter: x.ou.remainingQty });
      if (closed) {
        x.ou.status = 'empty';
        x.ou.closeReason = 'empty';
        x.ou.closedAt = nowIso;
        plan.closeOpen.push(x.ou.openId);
        plan.openClosed.push({ openId: x.ou.openId, closeReason: 'empty' });
        plan.openTx.push({ type: 'open', action: 'close', qty: 0, openId: x.ou.openId, loc: x.ou.loc,
          closeReason: 'empty', usageUnit: cu });
      }
    });

    // ② 남은 양: 정수 개는 그대로 sealed 차감, 끝자리(1개 미만)만 1개 개봉
    var remBase = remU / cq;
    if (remBase <= EPS) { plan.sealedRemainBase = r4(sealedTotal); return plan; }
    var whole = Math.floor(remBase + EPS);
    var frac = remBase - whole;
    if (frac <= EPS) frac = 0;
    var taken = 0;
    if (whole > 0) {
      takeSealed(whole).forEach(function (t) { taken += t.q; });
    }
    if (frac > 0) {
      var got = takeSealed(1); // 1개를 연다 (장소에 낱개 일부만 남았으면 여러 장소에서 채움)
      var supplyBase = 0;
      got.forEach(function (t) { supplyBase += t.q; });
      taken += supplyBase;
      var loc = got.length ? got[got.length - 1].loc : null;
      var supply = supplyBase * cq;
      var useU = Math.min(supply, frac * cq);
      var left = supply - useU;
      if (left > EPS) {
        var id = newOpenId(tNow);
        if (policy === 'reuse_until_expiry') {
          var hrs = Number(item.openValidHours) > 0 ? Number(item.openValidHours) : 24;
          var expiresAt = new Date(tNow + hrs * 3600 * 1000).toISOString();
          var nu = { openId: id, status: 'active', loc: loc, contentQty: cq, contentUnit: cu,
            remainingQty: r4(left), openedAt: nowIso, expiresAt: expiresAt };
          openUnits.push(nu);
          plan.openCreated.push(clone(nu));
          plan.newOpen.push({ openId: id, loc: loc, contentQty: cq, contentUnit: cu, remainingQty: r4(left), expiresAt: expiresAt });
          plan.openTx.push({ type: 'open', action: 'open', qty: 0, openId: id, loc: loc,
            remainingQty: r4(left), expiresAt: expiresAt, usageUnit: cu });
        } else {
          var du = { openId: id, status: 'disposed', loc: loc, contentQty: cq, contentUnit: cu,
            remainingQty: 0, openedAt: nowIso, disposedAt: nowIso, closeReason: 'residual_single_use' };
          openUnits.push(du);
          plan.openCreated.push(clone(du));
          var qtyBase = r4(left / cq);
          plan.disposal.push({ openId: id, loc: loc, usageQty: r4(left), baseQty: qtyBase, reason: 'residual_single_use' });
          plan.disposeTx.push({ type: 'dispose', reason: 'residual_single_use', openId: id, loc: loc,
            qtyBase: qtyBase, qty: -qtyBase, usageQty: r4(left), usageUnit: cu,
            unitCost: unitCost, costWon: Math.round(qtyBase * unitCost) });
          plan.openTx.push({ type: 'open', action: 'open', qty: 0, openId: id, loc: loc, usageUnit: cu });
          plan.openTx.push({ type: 'open', action: 'close', qty: 0, openId: id, loc: loc,
            closeReason: 'residual_single_use', usageUnit: cu });
        }
      }
    }
    plan.sealedRemainBase = r4(sealedTotal - taken);
    return plan;
  }

  // ---------- 3-3) 환원 계획 v2 (되돌리기 · 차액 양수 adjust) ----------
  // 환원량 = |tx.qty| (없으면 tx.qtyBase · tx.needBase), base 단위.
  // ① reuse_until_expiry 품목에 쓸 수 있는 active openUnit 이 있으면 그 잔량으로 복원
  //    (tx.openBreakdown 에 있던 openUnit 먼저 → 가장 최근 개봉 순, 함량 상한까지)
  // ② 나머지는 sealed 로 — tx.locBreakdown(없으면 fromSealed) 역순으로 차감됐던 만큼까지, 남으면 기본 장소
  function buildRefundPlanV2(item, txToRefund, now) {
    item = item || {};
    var tx = txToRefund || {};
    var tNow = nowMs(now);
    var c = contentOf(item);
    var cq = c.qty > 0 ? c.qty : 1;
    var policy = item.openPolicy || 'none';
    var raw = tx.qty != null ? Math.abs(Number(tx.qty))
      : (tx.qtyBase != null ? Math.abs(Number(tx.qtyBase)) : Math.abs(Number(tx.needBase)));
    var refund = isFinite(raw) ? raw : 0;
    var openUnits = clone(Array.isArray(item.openUnits) ? item.openUnits : []);
    var locations = clone(item.locations || {});

    var plan = {
      ok: true,
      refundBase: r4(refund),
      refundUsage: r4(refund * cq),
      toOpen: [],            // [{ openId, usageAdded, remainAfter }]
      openBreakdown: {},     // { openId: 사용단위 복원량 }
      toSealed: {},          // { loc: base 수량 }
      openUnits: openUnits,
      locationsAfter: locations,
      mode: 'none',          // 'open' | 'sealed' | 'mixed' | 'none'
      refTxId: tx.id || null
    };
    if (refund <= EPS) return plan;

    var remU = refund * cq;
    if (policy === 'reuse_until_expiry') {
      var usable = openUnits.filter(function (ou) {
        if (!ou || (ou.status || 'active') !== 'active') return false;
        var exp = toMs(ou.expiresAt);
        return !(isFinite(exp) && exp <= tNow);
      });
      var ob = tx.openBreakdown && typeof tx.openBreakdown === 'object' ? tx.openBreakdown : {};
      usable.sort(function (a, b) {
        var ia = Object.prototype.hasOwnProperty.call(ob, a.openId) ? 0 : 1;
        var ib = Object.prototype.hasOwnProperty.call(ob, b.openId) ? 0 : 1;
        if (ia !== ib) return ia - ib;
        var ta = toMs(a.openedAt), tb = toMs(b.openedAt);
        return (isFinite(tb) ? tb : 0) - (isFinite(ta) ? ta : 0); // 최근 개봉 먼저
      });
      usable.forEach(function (ou) {
        if (remU <= EPS) return;
        var cap = (Number(ou.contentQty) > 0 ? Number(ou.contentQty) : cq) - (Number(ou.remainingQty) || 0);
        if (cap <= EPS) return;
        var add = Math.min(cap, remU);
        remU -= add;
        ou.remainingQty = r4((Number(ou.remainingQty) || 0) + add);
        plan.openBreakdown[ou.openId] = r4((plan.openBreakdown[ou.openId] || 0) + add);
        plan.toOpen.push({ openId: ou.openId, usageAdded: r4(add), remainAfter: ou.remainingQty });
      });
    }

    var remBase = remU / cq;
    if (remBase > EPS) {
      var lb = tx.locBreakdown && typeof tx.locBreakdown === 'object' ? tx.locBreakdown
        : (tx.fromSealed && typeof tx.fromSealed === 'object' ? tx.fromSealed : {});
      var keys = Object.keys(lb).reverse();
      keys.forEach(function (loc) {
        if (remBase <= EPS) return;
        var q = Math.abs(Number(lb[loc]) || 0);
        if (q <= EPS) return;
        var put = Math.min(q, remBase);
        remBase -= put;
        plan.toSealed[loc] = r4((plan.toSealed[loc] || 0) + put);
      });
      if (remBase > EPS) {
        var def = item.defaultLocation || keys[keys.length - 1] || Object.keys(item.locations || {})[0] || '기본';
        plan.toSealed[def] = r4((plan.toSealed[def] || 0) + remBase);
      }
      Object.keys(plan.toSealed).forEach(function (loc) {
        locations[loc] = r4((Number(locations[loc]) || 0) + plan.toSealed[loc]);
      });
    }
    var hasOpen = plan.toOpen.length > 0, hasSealed = Object.keys(plan.toSealed).length > 0;
    plan.mode = hasOpen && hasSealed ? 'mixed' : (hasOpen ? 'open' : (hasSealed ? 'sealed' : 'none'));
    plan.tx = { type: 'refund', qty: plan.refundBase, locBreakdown: plan.toSealed,
      openBreakdown: plan.openBreakdown, refTxId: plan.refTxId };
    return plan;
  }

  // ---------- 3-5) 개봉 잔량 현황 · 폐기 계획 (ERP 2-4) ----------
  // summarizeOpenUnits — openUnits 를 active(만료 전) / expired(만료, 아직 active) 로 나눈다.
  //   닫힌 것(status ≠ 'active' 또는 잔량 0)은 closed 에만(최근 닫힌 순). 입력 불변.
  function openClosedAt(ou) {
    var t = toMs(ou && (ou.closedAt || ou.disposedAt));
    return isFinite(t) ? t : 0;
  }
  function summarizeOpenUnits(item, now) {
    var tNow = nowMs(now);
    var list = item && Array.isArray(item.openUnits) ? item.openUnits : [];
    var active = [], expired = [], closed = [];
    var sorted = list.map(function (ou, idx) { return { ou: ou, idx: idx }; })
      .filter(function (x) { return x.ou && typeof x.ou === 'object'; });
    sorted.sort(function (a, b) {
      var ta = toMs(a.ou.openedAt), tb = toMs(b.ou.openedAt);
      ta = isFinite(ta) ? ta : 0; tb = isFinite(tb) ? tb : 0;
      return ta - tb || a.idx - b.idx;
    });
    sorted.forEach(function (x) {
      var ou = x.ou;
      var isActive = (ou.status || 'active') === 'active' && Number(ou.remainingQty) > EPS;
      if (!isActive) { closed.push(clone(ou)); return; }
      var exp = toMs(ou.expiresAt);
      if (isFinite(exp) && exp <= tNow) expired.push(clone(ou));
      else active.push(clone(ou));
    });
    closed.sort(function (a, b) { return openClosedAt(b) - openClosedAt(a); });
    function sum(arr) { return r4(arr.reduce(function (s, ou) { return s + (Number(ou.remainingQty) || 0); }, 0)); }
    return {
      active: active,
      expired: expired,
      closed: closed,
      totalActiveUsage: sum(active),
      totalExpiredUsage: sum(expired),
      hasExpired: expired.length > 0
    };
  }

  // buildDisposeOpenPlan — openId 의 개봉 잔량을 폐기하는 계획. 닫힘 규칙은 buildDeductionPlanV2 와 같다:
  //   배열에서 지우지 않고 status 'disposed' + remainingQty 0 + disposedAt/closedAt + closeReason 으로 남긴다.
  //   sealed(locations)·currentStock 은 건드리지 않는다(개봉 때 이미 차감됨).
  function buildDisposeOpenPlan(item, openId, now, reason) {
    item = item || {};
    var tNow = nowMs(now);
    var nowIso = new Date(tNow).toISOString();
    var why = reason || 'expired_open';
    var inOpen = Array.isArray(item.openUnits) ? item.openUnits : [];
    var idx = -1;
    for (var i = 0; i < inOpen.length; i++) {
      if (inOpen[i] && openId != null && inOpen[i].openId === openId) { idx = i; break; }
    }
    if (idx < 0) return { ok: false, error: 'OPEN_NOT_FOUND', message: '개봉 잔량을 찾을 수 없습니다(이미 정리됐을 수 있습니다).', openUnitId: openId };
    var src = inOpen[idx];
    var remaining = Number(src.remainingQty) || 0;
    if ((src.status || 'active') !== 'active' || remaining <= EPS) {
      return { ok: false, error: 'OPEN_NOT_ACTIVE', message: '이미 닫힌 개봉 잔량입니다(' + (src.status || 'empty') + ').', openUnitId: openId };
    }
    var c = contentOf(item);
    var cq = Number(src.contentQty) > 0 ? Number(src.contentQty) : (c.qty > 0 ? c.qty : 1);
    var cu = src.contentUnit || c.unit || baseUnitOf(item);
    var qtyBase = r4(remaining / cq);
    var unitCost = invUnitCost(item);
    var costWon = Math.round(qtyBase * unitCost);
    var openUnits = clone(inOpen);
    var ou = openUnits[idx];
    ou.status = 'disposed';
    ou.remainingQty = 0;
    ou.disposedQty = r4(remaining);
    ou.disposedAt = nowIso;
    ou.closedAt = nowIso;
    ou.closeReason = why;
    var disposeTx = {
      type: 'dispose', reason: why, openId: openId, openUnitId: openId, loc: src.loc != null ? src.loc : null,
      qtyBase: qtyBase, qty: -qtyBase, usageQty: -r4(remaining), usageUnit: cu,
      unitCost: unitCost, costWon: costWon
    };
    return {
      ok: true,
      openUnitId: openId,
      loc: disposeTx.loc,
      contentQty: cq,
      remainingQty: r4(remaining),
      qtyBase: qtyBase,
      qty: -qtyBase,
      usageQty: -r4(remaining),
      usageUnit: cu,
      unitCost: unitCost,
      costWon: costWon,
      reason: why,
      expired: (function () { var e = toMs(src.expiresAt); return isFinite(e) && e <= tNow; })(),
      openUnits: openUnits,
      openClosed: [{ openId: openId, closeReason: why }],
      disposeTx: disposeTx
    };
  }

  // ---------- 3-6) 실사용 차액 · 당일 잠금 (ERP 2-5) ----------
  // 한국 시간(Asia/Seoul, UTC+9·서머타임 없음) 날짜 'YYYY-MM-DD'. 'YYYY-MM-DD' 문자열은 그대로(방문 date 필드).
  var KST_OFFSET_MS = 9 * 3600 * 1000;
  function kstDateOf(v) {
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim())) return v.trim();
    var t = toMs(v);
    if (!isFinite(t)) return '';
    return new Date(t + KST_OFFSET_MS).toISOString().slice(0, 10);
  }
  // 기준 시각: card.doneAt → card.preparedAt → visit.visitDate → visit.date → visit.createdAt.
  // 기준 날짜(KST) ≠ 오늘(KST) 이면 잠김(true). 기준이 없으면 보수적으로 잠김. 입력 불변.
  function prepAdjustRefOf(card, visit) {
    card = card || {}; visit = visit || {};
    var cands = [card.doneAt, card.preparedAt, visit.visitDate, visit.date, visit.createdAt];
    for (var i = 0; i < cands.length; i++) {
      var d = kstDateOf(cands[i]);
      if (d) return d;
    }
    return '';
  }
  function isPrepAdjustLocked(card, visit, now) {
    var ref = prepAdjustRefOf(card, visit);
    if (!ref) return true;
    return ref !== kstDateOf(nowMs(now));
  }

  // buildAdjustPlanV2 — 이미 차감된 deductedBase 와 실사용 actualBase 의 차액만 adjust 로 계획.
  //   diff > 0 (더 씀) : buildDeductionPlanV2(item, diff) — 개봉 잔량 선소진·소분 개봉·single_use 폐기 규칙 그대로. qty 음수.
  //   diff < 0 (덜 씀) : buildRefundPlanV2(item, {...prevTx, qty: diff}) — openUnits 먼저 복원 → prevTx.locBreakdown 역순 sealed. qty 양수.
  //   tx 부호: qty·baseQty·usageQty 는 재고 증감 방향(차감 −, 환원 +), costWon 은 원가 증감(추가 사용 +, 환원 −) — procedure_use 와 합하면 총 원가.
  function buildAdjustPlanV2(item, deductedBase, actualBase, prevTx, now) {
    item = item || {};
    var ded = Number(deductedBase), act = Number(actualBase);
    if (!isFinite(ded)) ded = 0;
    if (!isFinite(act) || act < 0) {
      return { ok: false, error: 'BAD_ACTUAL', message: '실사용 수량이 올바르지 않습니다.', diffBase: null };
    }
    var diff = r4(act - ded);
    var adjustsTxId = (prevTx && prevTx.id) || null;
    var base = { ok: true, noop: false, deductedBase: r4(ded), actualBase: r4(act), diffBase: diff, adjustsTxId: adjustsTxId,
      baseUnit: baseUnitOf(item) };
    if (Math.abs(diff) < EPS) {
      base.noop = true; base.diffBase = 0; base.qty = 0; base.openTx = []; base.disposeTx = [];
      return base;
    }
    var c = contentOf(item);
    var hasContent = c.qty > 0 && !!c.unit;
    var cq = c.qty > 0 ? c.qty : 1;
    var usageUnit = hasContent ? c.unit : baseUnitOf(item);
    var locations = clone(item.locations || {});

    if (diff > 0) {
      var p = buildDeductionPlanV2(item, diff, now);
      if (!p.ok) {
        base.ok = false; base.error = 'SHORT'; base.shortageBase = p.shortageBase;
        base.usableOpenBase = p.usableOpenBase; base.sealedTotalBase = p.sealedTotalBase; base.plan = p;
        return base;
      }
      Object.keys(p.fromSealed || {}).forEach(function (loc) {
        locations[loc] = r4((Number(locations[loc]) || 0) - p.fromSealed[loc]);
      });
      base.direction = 'deduct';
      base.qty = -diff;
      base.usageQty = -p.usageQty;
      base.usageUnit = p.usageUnit;
      base.unitCost = p.unitCost;
      base.costWon = p.costWon;
      base.plan = p;
      base.locationsAfter = locations;
      base.openUnits = p.openUnits;
      base.locBreakdown = p.locBreakdown || {};
      base.openBreakdown = p.openBreakdown || {};
      base.openTx = p.openTx || [];
      base.disposeTx = p.disposeTx || [];
    } else {
      var amt = r4(-diff);
      var refTx = {};
      if (prevTx) for (var k in prevTx) if (Object.prototype.hasOwnProperty.call(prevTx, k)) refTx[k] = prevTx[k];
      refTx.qty = -amt; // buildRefundPlanV2 는 |qty| 를 환원량으로 쓴다
      delete refTx.qtyBase; delete refTx.needBase;
      var rp = buildRefundPlanV2(item, refTx, now);
      var uc = prevTx && Number(prevTx.unitCost) > 0 ? Number(prevTx.unitCost) : invUnitCost(item);
      base.direction = 'refund';
      base.qty = amt;
      base.usageQty = hasContent ? r4(amt * cq) : amt;
      base.usageUnit = usageUnit;
      base.unitCost = uc;
      base.costWon = -Math.round(amt * uc);
      base.plan = rp;
      base.locationsAfter = rp.locationsAfter;
      base.openUnits = rp.openUnits;
      base.locBreakdown = rp.toSealed || {};
      base.openBreakdown = rp.openBreakdown || {};
      base.openTx = [];
      base.disposeTx = [];
    }
    base.tx = { type: 'adjust', reason: 'actual_diff', adjustsTxId: adjustsTxId, qty: base.qty, baseQty: base.qty,
      usageQty: base.usageQty, usageUnit: base.usageUnit, unitCost: base.unitCost, costWon: base.costWon,
      locBreakdown: base.locBreakdown, openBreakdown: base.openBreakdown, deductedBase: base.deductedBase, actualBase: base.actualBase };
    return base;
  }

  // ---------- 3-4) 준비카드 recipeSnapshot → 품목별 필요량(base) (ERP 2-3) ----------
  // 행 우선순위: actualBase(숫자) → 실사용 입력(actualQty ≠ plannedQty)이면 toBase(actualQty)
  //            → plannedBase(숫자, 시술 마스터 baseQty) → toBase(actualQty ?? plannedQty).
  // 환산 불가(null)는 1:1 로 바꾸지 않고 오류로 돌려준다.
  function isNum(v) { return v !== null && v !== undefined && v !== '' && isFinite(Number(v)); }
  function prepRowNeedBase(row, item) {
    row = row || {};
    var planned = isNum(row.plannedQty) ? Number(row.plannedQty) : null;
    var actual = isNum(row.actualQty) ? Number(row.actualQty) : planned;
    var actualInput = actual !== null && planned !== null ? Math.abs(actual - planned) > EPS : false;
    if (isNum(row.actualBase)) return { needBase: r4(Number(row.actualBase)), actualInput: true, source: 'actualBase' };
    if (actualInput) return { needBase: toBase(item, actual, row.unit), actualInput: true, source: 'actualQty' };
    if (isNum(row.plannedBase)) return { needBase: r4(Number(row.plannedBase)), actualInput: false, source: 'plannedBase' };
    return { needBase: toBase(item, actual, row.unit), actualInput: false, source: 'toBase' };
  }
  // rows: recipeSnapshot, itemsById: { itemId: inventory 문서 데이터 }
  // → { needs:[{itemId,itemName,needBase,plannedBase,actualInput}], unitErrors:[...], plannedBaseSnapshot:{itemId:base} }
  function aggregatePrepNeeds(rows, itemsById) {
    itemsById = itemsById || {};
    var byId = {}, order = [], unitErrors = [];
    (Array.isArray(rows) ? rows : []).forEach(function (r) {
      if (!r || !r.itemId) return;
      var item = itemsById[r.itemId] || {};
      var res = prepRowNeedBase(r, item);
      var plannedRow = isNum(r.plannedBase) ? Number(r.plannedBase)
        : (isNum(r.plannedQty) ? toBase(item, Number(r.plannedQty), r.unit) : null);
      if (res.needBase === null || !isFinite(res.needBase)) {
        var c = contentOf(item);
        unitErrors.push({ itemId: r.itemId, itemName: item.name || r.itemName || r.itemId,
          qty: isNum(r.actualQty) ? Number(r.actualQty) : Number(r.plannedQty) || 0, unit: r.unit || '',
          baseUnit: baseUnitOf(item), contentQty: c.qty || 0, contentUnit: c.unit || '' });
        return;
      }
      if (!(res.needBase > 0)) return;
      if (!byId[r.itemId]) {
        byId[r.itemId] = { itemId: r.itemId, itemName: item.name || r.itemName || '', needBase: 0, plannedBase: 0, actualInput: false };
        order.push(r.itemId);
      }
      var x = byId[r.itemId];
      x.needBase = r4(x.needBase + res.needBase);
      if (plannedRow !== null && isFinite(plannedRow)) x.plannedBase = r4(x.plannedBase + plannedRow);
      if (res.actualInput) x.actualInput = true;
    });
    var needs = order.map(function (id) { return byId[id]; });
    var snap = {};
    needs.forEach(function (n) { snap[n.itemId] = n.plannedBase; });
    return { needs: needs, unitErrors: unitErrors, plannedBaseSnapshot: snap,
      actualRecorded: needs.some(function (n) { return n.actualInput; }) };
  }
  function unitErrorMessage(e) {
    e = e || {};
    var content = e.contentQty > 0 && e.contentUnit
      ? ('함량 ' + e.contentQty + e.contentUnit + ' — 레시피 단위 확인 필요')
      : ('함량 ' + (e.unit || '') + ' 등록 필요');
    return '단위 불일치: ' + (e.itemName || '') + ' 레시피 ' + e.qty + (e.unit || '') +
      ' / 품목 단위 ' + (e.baseUnit || '') + '(' + content + ')';
  }

  // ---------- 4) 이론재고 ----------
  function theoretical(item, txList, at) {
    item = item || {};
    var ls = item.ledgerStart;
    if (!ls) return null;
    var t0 = toMs(ls.at);
    var t1 = at == null ? Date.now() : toMs(at);
    var sum = Number(ls.qty) || 0;
    (Array.isArray(txList) ? txList : []).forEach(function (tx) {
      if (!tx) return;
      if (tx.itemId && item.id && tx.itemId !== item.id) return;
      var t = toMs(tx.createdAt);
      if (!(t > t0 && t <= t1)) return;
      sum += Number(tx.qty) || 0;
    });
    return r4(sum);
  }

  // ---------- 가격 헬퍼 ----------
  // procedures 가격: priceWon(원) 이 있으면 그 값, 없으면 price(만원) × 10000
  function procPriceWon(proc) {
    proc = proc || {};
    if (proc.priceWon != null && proc.priceWon !== '' && isFinite(Number(proc.priceWon))) return Number(proc.priceWon);
    var p = Number(proc.price);
    return isFinite(p) ? Math.round(p * 10000) : 0;
  }

  // ---------- 레시피 단위 점검 (ERP 1-3) ----------
  function fmt2(x) {
    var n = Math.round(Number(x) * 100) / 100;
    return String(n === 0 ? 0 : n);
  }
  function findRecipeItem(r, invItems) {
    var list = Array.isArray(invItems) ? invItems : [];
    var id = r && r.itemId;
    if (id) {
      for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === id) return list[i];
    }
    var nm = String((r && r.itemName) != null ? r.itemName : '').trim();
    if (!nm) return null;
    for (var j = 0; j < list.length; j++) {
      if (list[j] && String(list[j].name != null ? list[j].name : '').trim() === nm) return list[j];
    }
    return null;
  }
  // 레시피 행별 환산 미리보기 — [{ index, itemId, itemName, qty, unit, baseQty, baseUnit, ok, label, reason }]
  function recipePreview(recipeRows, invItems) {
    var rows = Array.isArray(recipeRows) ? recipeRows : [];
    return rows.map(function (r, index) {
      r = r || {};
      var qty = Number(r.qty) || 0;
      var unit = r.unit != null ? String(r.unit) : '';
      var out = { index: index, itemId: r.itemId || '', itemName: r.itemName || '', qty: qty, unit: unit,
        baseQty: null, baseUnit: '', ok: false, label: '', reason: '' };
      var item = findRecipeItem(r, invItems);
      if (!item) {
        out.reason = '재고 품목 없음';
        out.label = '⚠ 품목 없음';
        return out;
      }
      out.itemId = item.id || out.itemId;
      var bu = item.baseUnit != null && item.baseUnit !== '' ? item.baseUnit
        : (item.unit != null && item.unit !== '' ? item.unit : '개');
      out.baseUnit = String(bu);
      var b = toBase(item, qty, unit);
      if (b === null) {
        out.reason = '단위 불일치';
        out.label = '⚠ ' + fmt2(qty) + unit + ' ≠ ' + out.baseUnit;
        return out;
      }
      out.baseQty = b;
      out.ok = true;
      out.label = fmt2(qty) + unit + ' = ' + fmt2(b) + ' ' + out.baseUnit;
      return out;
    });
  }
  // 전체 시술의 불일치 행 — [{ procId, procName, itemName, qty, unit, reason }]
  function recipeMismatches(procMeta, invItems, procList) {
    procMeta = procMeta || {};
    var procs = Array.isArray(procList) ? procList
      : Object.keys(procMeta).map(function (k) { return { procId: k, name: k }; });
    var out = [];
    procs.forEach(function (p) {
      if (!p) return;
      var m = procMeta[p.procId];
      if (!m || !Array.isArray(m.recipe) || !m.recipe.length) return;
      recipePreview(m.recipe, invItems).forEach(function (x) {
        if (x.ok) return;
        out.push({ procId: p.procId, procName: p.name || '', itemName: x.itemName, qty: x.qty, unit: x.unit, reason: x.reason });
      });
    });
    return out;
  }

  // ---------- 5) 비정상 재고 탐지 룰 (ERP 3-1) ----------
  // 4계열 순수 판정: ① single_gap ② trend ③ unrecorded_out(+ missing_deduction info) ④ pattern.
  // 입력(item·weeklySeries·events·tx 배열)은 읽기만 한다. settings 는 부분 객체여도 normalizeErpSettings 로 채운다.
  // 저장(stockAlerts upsert)·화면은 3-3 범위 — 여기는 판정 결과 객체만 돌려준다.
  var LEVEL_RANK = { info: 0, medium: 1, high: 2 };
  // 기록 없는 출고 — 차감 스킵 급증 기본 기준(설계서에 수치 없음 → 상수, settings.unrecorded 로 덮어씀).
  // 3건 미만은 한두 번의 품목 미등록·단위 불일치로도 생기는 정상 잡음이라 제외, 10% 는 단발 스킵과 습관적 스킵을 가르는 선.
  var UNRECORDED_DEFAULTS = { skippedMinCount: 3, skippedMinRatio: 0.10, recordedDiffPct: 0.10 };
  // 편중 패턴 기본값: 8주 창, 표본 3건 이상, 비율 배수(요일·시간 2.5배, 담당·시술자 2배), 진료 시간 10–20시.
  var PATTERN_DEFAULTS = {
    weeks: 8, minSample: 3, minCount: 2,
    weekdayExpected: 0.2, weekdayMultiplier: 2.5,
    timeBucketMultiplier: 2.5, personMultiplier: 2,
    clinicBuckets: ['10-12', '12-14', '14-16', '16-18', '18-20']
  };
  var WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'];
  var DAY_MS = 86400000;

  function numOr(v, d) { return (v != null && v !== '' && isFinite(Number(v))) ? Number(v) : d; }
  function itemClassOf(item) { return (item && item.itemClass != null) ? item.itemClass : 'general'; }
  function alertLevelOf(item) { return itemClassOf(item) === 'high_value' ? 'high' : 'medium'; }
  function maxLevel(a, b) { return (LEVEL_RANK[b] || 0) > (LEVEL_RANK[a] || 0) ? b : a; }
  // 메시지용 단위 표기 — 품목에 적힌 그대로(vial 등). 계산 단위 정규화(baseUnitOf)와 별개.
  function unitLabel(item) {
    var u = item && (item.baseUnit != null && item.baseUnit !== '' ? item.baseUnit : item.unit);
    return u != null && String(u).trim() !== '' ? String(u).trim() : baseUnitOf(item);
  }
  function itemLabel(item) { return (item && (item.name || item.itemName || item.id)) || '품목'; }
  function groupDigits(s) { return s.replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  // 사람이 읽는 숫자: 소수 4자리까지, 음수는 '−'(U+2212), signed 면 양수에 '+'.
  function fmtNum(x, signed) {
    var n = r4(Number(x) || 0);
    var a = Math.abs(n);
    var parts = String(a).split('.');
    var s = groupDigits(parts[0]) + (parts[1] ? '.' + parts[1] : '');
    if (n < 0) return '−' + s;
    return (signed && n > 0 ? '+' : '') + s;
  }
  function fmtWon(x, signed) {
    var n = Math.round(Number(x) || 0);
    var s = groupDigits(String(Math.abs(n))) + '원';
    if (n < 0) return '−' + s;
    return (signed && n > 0 ? '+' : '') + s;
  }
  function pct(x) { return Math.round((Number(x) || 0) * 100) + '%'; }
  function unitCostOf(v) { var n = Number(v); return n > 0 && isFinite(n) ? n : 0; }

  // ① 단발성 큰 오차. 부족은 |오차| > 허용이면 금액과 무관하게, 과잉은 금액 ≥ minLossWon 일 때만.
  function evalSingleGap(args) {
    args = args || {};
    var item = args.item || {};
    var s = normalizeErpSettings(args.settings);
    var uc = unitCostOf(args.unitCost);
    var th = numOr(args.theoreticalBase, 0);
    var ac = numOr(args.actualBase, 0);
    var error = r4(ac - th);
    var allowed = allowedError(item, th, uc, s);
    var absErr = Math.abs(error);
    var estLoss = r4(absErr * uc);
    var triggered = absErr > allowed + EPS && (error < -allowed || estLoss >= s.minLossWon);
    var direction = error < 0 ? 'shortage' : 'surplus';
    var unit = unitLabel(item);
    var head = itemLabel(item) + ' — 이론 ' + fmtNum(th) + ' ' + unit + ' vs 실사 ' + fmtNum(ac) + ' ' + unit +
      ', 오차 ' + fmtNum(error, true) + ' ' + unit + '(' + fmtWon(direction === 'shortage' ? -estLoss : estLoss, true) +
      ', 허용 ±' + fmtNum(allowed) + ')';
    var tail = !triggered ? ' — 허용 범위 안' :
      (direction === 'shortage' ? ' — 부족: 누출 의심' : ' — 과잉: 기록 누락·입고 오류 의심');
    return {
      triggered: !!triggered,
      rule: 'single_gap',
      level: alertLevelOf(item),
      direction: direction,
      errorBase: error,
      allowedBase: allowed,
      errorPct: th > 0 ? r4(error / th) : 0,
      estLossWon: estLoss,
      message: head + tail
    };
  }

  // ② 누적 오차 추세. 최근 N주(settings.trend.weeks) 모두 부족 AND 누적 ≤ −임계치.
  // 임계치 = max(absCountMultiplier × absCount, pctOfTheory × baselineTheoretical).
  // absCount 0 품목(portion·consumable·general)은 앞 항이 0 이라 5% 항이 임계치가 된다.
  // baselineTheoretical 까지 0 이면 임계치가 0 → 아주 작은 부족 4주에도 울리므로,
  // 그 경우는 allowedError(최근 주 이론값) 를 최소 임계치로 쓴다(단발 허용오차보다 작은 누적은 추세로 보지 않음).
  function evalTrend(weeklySeries, opts) {
    opts = opts || {};
    var item = opts.item || {};
    var s = normalizeErpSettings(opts.settings);
    var uc = unitCostOf(opts.unitCost);
    var N = Math.max(1, Math.floor(s.trend.weeks) || 4);
    var all = Array.isArray(weeklySeries) ? weeklySeries.filter(function (w) { return w && typeof w === 'object'; }) : [];
    var level = alertLevelOf(item);
    var unit = unitLabel(item);
    if (all.length < N) {
      return {
        triggered: false, rule: 'trend', level: level, weeks: all.length,
        cumulativeErrorBase: r4(all.reduce(function (a, w) { return a + numOr(w.errorBase, 0); }, 0)),
        avgErrorBase: 0, estLossWon: 0, thresholdBase: null,
        message: itemLabel(item) + ' — 표본 부족(' + all.length + '/' + N + '주), 추세 판정 안 함'
      };
    }
    var recent = all.slice(all.length - N);
    var errs = recent.map(function (w) { return numOr(w.errorBase, 0); });
    var sum = r4(errs.reduce(function (a, b) { return a + b; }, 0));
    var allShort = errs.every(function (e) { return e < 0; });
    var cls = itemClassOf(item);
    var vp = item.variancePolicy || {};
    var absCount = numOr(vp.absCount, numOr(s.classes[cls] && s.classes[cls].absCount, 0));
    var baseline = numOr(opts.baselineTheoretical, numOr(recent[0].theoreticalBase, 0));
    var threshold = r4(Math.max(s.trend.absCountMultiplier * absCount, s.trend.pctOfTheory * baseline));
    if (!(threshold > 0)) {
      threshold = allowedError(item, numOr(recent[N - 1].theoreticalBase, 0), uc, s);
    }
    var triggered = allShort && sum <= -threshold + EPS;
    var avg = r4(sum / N);
    var estLoss = r4(Math.abs(sum) * uc);
    var msg;
    if (triggered) {
      msg = itemLabel(item) + ' — ' + N + '주 연속 부족, 누적 ' + fmtNum(sum) + ' ' + unit + '(' + fmtWon(-estLoss) +
        '). 주당 평균 ' + fmtNum(avg) + ' ' + unit + '.';
    } else {
      msg = itemLabel(item) + ' — 최근 ' + N + '주 누적 ' + fmtNum(sum, true) + ' ' + unit + ', 임계 −' + fmtNum(threshold) +
        ' ' + unit + (allShort ? ' 미만' : ' · 부족이 연속되지 않음') + ' — 추세 아님';
    }
    return {
      triggered: !!triggered, rule: 'trend', level: level, weeks: N,
      cumulativeErrorBase: sum, avgErrorBase: avg, estLossWon: estLoss, thresholdBase: threshold,
      message: msg
    };
  }

  // ③ 기록 없는 출고. 신호 5종을 reasons[] 에 담는다. missing_deduction 은 info(triggered 에 안 셈).
  function evalUnrecorded(args) {
    args = args || {};
    var item = args.item || {};
    var s = normalizeErpSettings(args.settings);
    var ur = isPlainObj(s.unrecorded) ? s.unrecorded : {};
    var minCount = numOr(ur.skippedMinCount, UNRECORDED_DEFAULTS.skippedMinCount);
    var minRatio = numOr(ur.skippedMinRatio, UNRECORDED_DEFAULTS.skippedMinRatio);
    var diffPct = numOr(ur.recordedDiffPct, UNRECORDED_DEFAULTS.recordedDiffPct);
    var uc = unitCostOf(args.unitCost);
    var name = itemLabel(item);
    var unit = unitLabel(item);
    var lvl = alertLevelOf(item);
    var ledgerTh = numOr(args.ledgerTheoreticalBase, NaN);
    var allowed = numOr(args.allowedBase, NaN);
    if (!isFinite(allowed)) allowed = allowedError(item, isFinite(ledgerTh) ? ledgerTh : 0, uc, s);
    var reasons = [];

    // 1) 원장 없는 재고 변동
    var cur = numOr(args.currentStockBase, NaN);
    if (isFinite(cur) && isFinite(ledgerTh)) {
      var diff = r4(cur - ledgerTh);
      if (Math.abs(diff) > allowed + EPS) {
        var dLoss = r4(Math.abs(diff) * uc);
        reasons.push({
          code: 'ledger_mismatch', level: lvl, diffBase: diff, allowedBase: allowed, estLossWon: dLoss,
          ledgerTheoreticalBase: ledgerTh, currentStockBase: cur,
          message: name + ' — 원장 이론 ' + fmtNum(ledgerTh) + ' ' + unit + ' vs 현재 재고 ' + fmtNum(cur) + ' ' + unit +
            ' — 원장 없는 재고 변동 ' + fmtNum(diff, true) + ' ' + unit + '(' + fmtWon(diff < 0 ? -dLoss : dLoss, true) + ')'
        });
      }
    }

    // 2) 기대 소진(차트·레시피) vs 기록 소진(procedure_use·adjust |qty| 합)
    var exp = numOr(args.expectedBase, NaN);
    var rec = numOr(args.recordedBase, NaN);
    if (isFinite(exp) && isFinite(rec)) {
      var limit = r4(Math.max(exp * diffPct, allowed));
      var over = r4(rec - exp);
      if (over > limit + EPS) {
        var oLoss = r4(over * uc);
        reasons.push({
          code: 'excess_recorded_use', level: lvl, expectedBase: exp, recordedBase: rec, unexplainedBase: over,
          limitBase: limit, estLossWon: oLoss,
          message: name + ' — 차트 대비 기록 소진 과다: 기대 ' + fmtNum(exp) + ' ' + unit + ' vs 기록 ' + fmtNum(rec) + ' ' + unit +
            ' (설명 안 되는 ' + fmtNum(over) + ' ' + unit + ', ' + fmtWon(oLoss) + ')'
        });
      } else if (-over > limit + EPS) {
        reasons.push({
          code: 'missing_deduction', level: 'info', expectedBase: exp, recordedBase: rec, missingBase: r4(-over),
          limitBase: limit, estLossWon: r4(-over * uc),
          message: name + ' — 차트는 있는데 차감 안 됨: 기대 ' + fmtNum(exp) + ' ' + unit + ' vs 기록 ' + fmtNum(rec) + ' ' + unit +
            ' (미차감 ' + fmtNum(-over) + ' ' + unit + ')'
        });
      }
    }

    // 3-a) 무단 조정: actual_diff + visitId 가 있는 정상 차액 tx 외의 조정
    var adj = Array.isArray(args.unreasonedAdjustTxs) ? args.unreasonedAdjustTxs : [];
    var bad = adj.filter(function (tx) {
      if (!tx) return false;
      var reason = tx.reason == null ? '' : String(tx.reason).trim();
      var visit = tx.visitId == null ? '' : String(tx.visitId).trim();
      return !visit || !reason || reason !== 'actual_diff';
    });
    if (bad.length) {
      var badSum = r4(bad.reduce(function (a, tx) { return a + numOr(tx.qty, 0); }, 0));
      reasons.push({
        code: 'unreasoned_adjust', level: lvl, count: bad.length, qtyBase: badSum,
        txIds: bad.map(function (tx) { return tx.id || tx.txId || null; }).filter(function (x) { return x; }),
        message: name + ' — 사유·방문 없는 조정 ' + bad.length + '건(합 ' + fmtNum(badSum, true) + ' ' + unit + ')'
      });
    }

    // 3-b) 차감 스킵 급증
    var skipped = numOr(args.skippedCardsCount, 0);
    var total = numOr(args.totalCardsCount, 0);
    var ratio = total > 0 ? r4(skipped / total) : 0;
    if (skipped >= minCount && ratio >= minRatio - EPS) {
      reasons.push({
        code: 'deduction_skipped', level: lvl, skippedCardsCount: skipped, totalCardsCount: total, skippedRatio: ratio,
        message: name + ' — 차감 없이 준비 완료 ' + skipped + '/' + total + '건(' + pct(ratio) + ', 기준 ' + minCount + '건·' + pct(minRatio) + ' 이상)'
      });
    }

    var level = reasons.reduce(function (m, r) { return maxLevel(m, r.level); }, 'info');
    var triggered = reasons.some(function (r) { return r.level !== 'info'; });
    return {
      triggered: triggered,
      rule: 'unrecorded_out',
      level: level,
      reasons: reasons,
      allowedBase: allowed,
      message: reasons.length ? reasons.map(function (r) { return r.message; }).join(' / ') : (name + ' — 기록 없는 출고 신호 없음')
    };
  }

  // ④ 편중 패턴(단정 금지 — "패턴 신호"). 최근 opts.weeks(8)주 순수 부족 이벤트를 차원별로 집계.
  // 'YYYY-MM-DD' 날짜만 있으면 한국 자정으로 보고 시간 버킷은 계산하지 않는다(hour 를 따로 주면 사용).
  function eventMs(ev) {
    var v = ev.date != null ? ev.date : ev.createdAt;
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim())) {
      var p = v.trim().split('-');
      return { t: Date.UTC(+p[0], +p[1] - 1, +p[2]) - KST_OFFSET_MS, dateOnly: true };
    }
    return { t: toMs(v), dateOnly: false };
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function bucketOfHour(h) { var b = Math.floor(h / 2) * 2; return pad2(b) + '-' + pad2(b + 2); }
  function kstWeekKey(t) {
    var d = new Date(t + KST_OFFSET_MS);
    var dow = (d.getUTCDay() + 6) % 7; // 월=0
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow)).toISOString().slice(0, 10);
  }
  function weekdayLabel(v) {
    if (typeof v === 'number' && v >= 0 && v <= 6) return WEEKDAY_KO[v];
    if (typeof v === 'string' && /^[0-6]$/.test(v.trim())) return WEEKDAY_KO[Number(v)];
    return v == null || v === '' ? '' : String(v);
  }

  function evalPattern(events, opts) {
    opts = opts || {};
    var s = normalizeErpSettings(opts.settings);
    var ps = isPlainObj(s.pattern) ? s.pattern : {};
    var weeks = numOr(opts.weeks, numOr(ps.weeks, PATTERN_DEFAULTS.weeks));
    var minSample = numOr(opts.minSample, numOr(ps.minSample, PATTERN_DEFAULTS.minSample));
    var minCount = numOr(opts.minCount, numOr(ps.minCount, PATTERN_DEFAULTS.minCount));
    var excludeDispose = opts.excludeDispose !== false;
    var excludeActualDiff = opts.excludeActualDiff !== false;
    var expected = isPlainObj(opts.expected) ? opts.expected : {};
    var tNow = nowMs(opts.now);
    var tStart = tNow - weeks * 7 * DAY_MS;

    var sample = [];
    (Array.isArray(events) ? events : []).forEach(function (ev) {
      if (!ev || typeof ev !== 'object') return;
      if (excludeDispose && ev.type === 'dispose') return;
      var tm = eventMs(ev);
      if (!isFinite(tm.t) || !(tm.t > tStart && tm.t <= tNow)) return;
      var pure = numOr(ev.shortageBase, 0) -
        (excludeDispose ? numOr(ev.disposeBase, 0) : 0) -
        (excludeActualDiff ? numOr(ev.actualDiffBase, 0) : 0);
      pure = r4(pure);
      if (!(pure > EPS)) return;
      var hour = numOr(ev.hour, NaN);
      if (!isFinite(hour) && !tm.dateOnly) hour = new Date(tm.t + KST_OFFSET_MS).getUTCHours();
      var wd = ev.weekday != null && ev.weekday !== '' ? weekdayLabel(ev.weekday) : WEEKDAY_KO[new Date(tm.t + KST_OFFSET_MS).getUTCDay()];
      sample.push({
        t: tm.t, pureBase: pure, weekday: wd,
        timeBucket: isFinite(hour) ? bucketOfHour(Math.max(0, Math.min(23, Math.floor(hour)))) : '',
        preparedBy: ev.preparedBy == null ? '' : String(ev.preparedBy),
        practitioner: ev.practitioner == null ? '' : String(ev.practitioner),
        brandGroup: ev.brandGroup == null ? '' : String(ev.brandGroup),
        itemId: ev.itemId == null ? '' : String(ev.itemId),
        itemName: ev.itemName == null ? '' : String(ev.itemName)
      });
    });
    var n = sample.length;
    var base = { rule: 'pattern', weeks: weeks, sampleSize: n };
    if (n < minSample) {
      return Object.assign(base, { triggered: false, signals: [],
        message: '최근 ' + weeks + '주 부족 ' + n + '건 — 표본 부족(' + minSample + '건 미만), 패턴 판정 안 함' });
    }

    var signals = [];
    function countBy(dim) {
      var c = {}, tot = 0;
      sample.forEach(function (e) { var k = e[dim]; if (!k) return; c[k] = (c[k] || 0) + 1; tot++; });
      return { counts: c, total: tot };
    }
    function sortedKeys(counts) {
      return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || (a < b ? -1 : a > b ? 1 : 0); });
    }
    function push(dim, key, count, total, exp, level, message, extra) {
      var sig = { dim: dim, key: key, count: count, total: total, share: r4(count / total), expected: r4(exp), level: level, message: message };
      if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) sig[k] = extra[k];
      signals.push(sig);
    }
    var head = '최근 ' + weeks + '주 부족 ';

    // weekday — 진료일 5일 균등(0.2) 기대, share ≥ 2.5 × 기대(=0.5)
    var wdc = countBy('weekday');
    if (wdc.total >= minSample) {
      sortedKeys(wdc.counts).forEach(function (k) {
        var c = wdc.counts[k], share = c / wdc.total;
        var exp = numOr(expected.weekday && expected.weekday[k], PATTERN_DEFAULTS.weekdayExpected);
        if (c >= minCount && exp > 0 && share >= PATTERN_DEFAULTS.weekdayMultiplier * exp - EPS) {
          push('weekday', k, c, wdc.total, exp, 'medium',
            head + wdc.total + '건 중 ' + c + '건이 ' + k + '요일(' + pct(share) + ', 기대 ' + pct(exp) + ')');
        }
      });
    }

    // timeBucket — 기대 opts.expected.timeBucket, 없으면 진료 5버킷 균등 0.2.
    // 진료 시간 밖(20–24·00–10) 버킷은 비율과 무관하게 1건이라도 있으면 별도 주의 신호(offHours).
    var tbc = countBy('timeBucket');
    if (tbc.total >= minSample) {
      var clinic = PATTERN_DEFAULTS.clinicBuckets;
      var tbExp = isPlainObj(expected.timeBucket) ? expected.timeBucket : null;
      sortedKeys(tbc.counts).forEach(function (k) {
        var c = tbc.counts[k], share = c / tbc.total;
        if (clinic.indexOf(k) < 0) {
          push('timeBucket', k, c, tbc.total, tbExp ? numOr(tbExp[k], 0) : 0, 'medium',
            head + tbc.total + '건 중 ' + c + '건이 진료 시간 외 ' + k + '시(' + pct(share) + ') — 주의', { offHours: true });
          return;
        }
        var exp = tbExp ? numOr(tbExp[k], 0) : 1 / clinic.length;
        if (c >= minCount && exp > 0 && share >= PATTERN_DEFAULTS.timeBucketMultiplier * exp - EPS) {
          push('timeBucket', k, c, tbc.total, exp, 'medium',
            head + tbc.total + '건 중 ' + c + '건이 ' + k + '시(' + pct(share) + ', 기대 ' + pct(exp) + ')');
        }
      });
    }

    // preparedBy / practitioner — 기대 비중 opts.expected[dim], 없으면 등장한 키 균등. share ≥ 2 × 기대.
    [['preparedBy', '준비'], ['practitioner', '시술']].forEach(function (pair) {
      var dim = pair[0];
      var cc = countBy(dim);
      if (cc.total < minSample) return;
      var keys = sortedKeys(cc.counts);
      var em = isPlainObj(expected[dim]) ? expected[dim] : null;
      keys.forEach(function (k) {
        var c = cc.counts[k], share = c / cc.total;
        var exp = em ? numOr(em[k], 0) : 1 / keys.length;
        if (c >= minCount && exp > 0 && share >= PATTERN_DEFAULTS.personMultiplier * exp - EPS) {
          push(dim, k, c, cc.total, exp, 'medium',
            head + cc.total + '건 중 ' + c + '건이 ' + k + ' ' + pair[1] + ' 건(' + pct(share) + ', 기대 ' + pct(exp) + ')');
        }
      });
    });

    // brandGroup — 같은 한국 시간 주에 같은 계열 서로 다른 품목 2종 이상 동시 부족 → high
    var bg = {};
    sample.forEach(function (e) {
      if (!e.brandGroup || !e.itemId) return;
      var key = kstWeekKey(e.t) + '|' + e.brandGroup;
      if (!bg[key]) bg[key] = { week: kstWeekKey(e.t), brandGroup: e.brandGroup, items: {}, names: [] };
      if (!bg[key].items[e.itemId]) { bg[key].items[e.itemId] = 1; bg[key].names.push(e.itemName || e.itemId); }
    });
    Object.keys(bg).sort().forEach(function (k) {
      var g = bg[k], cnt = Object.keys(g.items).length;
      if (cnt < 2) return;
      push('brandGroup', g.brandGroup, cnt, cnt, 0, 'high',
        g.week + ' 주 ' + g.brandGroup + ' 계열 ' + cnt + '종 동시 부족(' + g.names.join('·') + ')',
        { week: g.week, itemIds: Object.keys(g.items) });
    });

    return Object.assign(base, {
      triggered: signals.length > 0,
      signals: signals,
      message: signals.length ? signals.map(function (x) { return x.message; }).join(' / ')
        : head + n + '건 — 편중 신호 없음'
    });
  }

  // ---------- 6) 실사 v2 정산 계획 (ERP 3-2) ----------
  // 실재고 = 봉인(sealed) 장소별 수량 + 개봉 잔량(active·만료 포함, 폐기 전이므로 아직 실물이 있다)을 base 로 환산.
  // 이론재고 = theoretical(ledgerStart + 이후 tx 합). ledgerStart 가 없으면 시스템 재고(currentStock + 개봉 잔량)로 대신하고
  // source:'system' 으로 표시한다(화면 배지 "기초점 없음"). 입력은 읽기만 한다.
  var STOCK_COUNT_TYPES = ['monthly_all', 'weekly_high', 'spot'];

  function openRemainBase(item, now) {
    var c = contentOf(item);
    var cq = c.qty > 0 ? c.qty : 0;
    if (!cq) return 0;
    var s = summarizeOpenUnits(item, now);
    return r4((s.totalActiveUsage + s.totalExpiredUsage) / cq);
  }
  function sumLocs(locs) {
    var t = 0;
    Object.keys(locs || {}).forEach(function (k) { t += Number(locs[k]) || 0; });
    return r4(t);
  }
  // 이론재고·기간 정보 — { theoreticalBase, source:'ledger'|'system', firstPeriod, windowFrom(ISO|null), systemBase }
  function stockCountTheory(item, txList, now) {
    item = item || {};
    var tNow = nowMs(now);
    var systemBase = r4((Number(item.currentStock) || 0) + openRemainBase(item, tNow));
    var th = theoretical(item, txList, tNow);
    var lsMs = item.ledgerStart ? toMs(item.ledgerStart.at) : NaN;
    var lastMs = toMs(item.lastStockCountAt);
    if (th === null || !isFinite(th)) {
      return { theoreticalBase: systemBase, source: 'system', firstPeriod: true,
        windowFrom: isFinite(lastMs) ? new Date(lastMs).toISOString() : null, systemBase: systemBase };
    }
    var firstPeriod = !(isFinite(lastMs) && (!isFinite(lsMs) || lastMs > lsMs));
    var fromMs = firstPeriod ? lsMs : lastMs;
    return { theoreticalBase: th, source: 'ledger', firstPeriod: firstPeriod,
      windowFrom: isFinite(fromMs) ? new Date(fromMs).toISOString() : null, systemBase: systemBase };
  }

  // 오차 막대 모델 — 허용 범위 대비 비율. fillPct 는 허용치 2배를 100% 로 본다(막대 가운데 = 허용 경계).
  function errorBar(errorBase, allowedBase) {
    var e = r4(Number(errorBase) || 0);
    var a = Math.abs(Number(allowedBase) || 0);
    var side = Math.abs(e) < EPS ? 'zero' : (e < 0 ? 'loss' : 'gain');
    var ratio = side === 'zero' ? 0 : (a > EPS ? r4(Math.abs(e) / a) : Infinity);
    var fill = ratio === Infinity ? 100 : Math.round(Math.min(ratio, 2) / 2 * 100);
    return { side: side, ratio: ratio, fillPct: fill, within: ratio <= 1 + EPS };
  }

  // 품목 1건의 실사 행. entry = { item, locInputs?{loc: qty}, actualBase?, txList?, unitCost? }
  // locInputs 가 있으면 입력한 장소만 덮어쓰고 나머지 장소는 시스템 값 그대로 → 봉인 합 + 개봉 잔량 = actualBase.
  // locInputs 가 없으면 actualBase(필수)를 그대로 쓰고 장소는 바꾸지 않는다(locationsAfter null).
  function stockCountRow(entry, opts) {
    entry = entry || {};
    opts = opts || {};
    var item = entry.item || {};
    var tNow = nowMs(opts.now);
    var s = normalizeErpSettings(opts.settings);
    var theory = stockCountTheory(item, entry.txList, tNow);
    var openBase = openRemainBase(item, tNow);
    var locsBefore = (item.locations && typeof item.locations === 'object') ? item.locations : {};
    var locationsAfter = null, locBreakdown = {}, sealedAfter, actual;
    var inputs = entry.locInputs && typeof entry.locInputs === 'object' ? entry.locInputs : null;
    if (inputs && Object.keys(inputs).length) {
      locationsAfter = clone(locsBefore);
      Object.keys(inputs).forEach(function (loc) {
        var q = Number(inputs[loc]);
        if (!isFinite(q)) return;
        q = r4(q);
        var prev = Number(locsBefore[loc]) || 0;
        locationsAfter[loc] = q;
        var d = r4(q - prev);
        if (Math.abs(d) > EPS) locBreakdown[loc] = d;
      });
      sealedAfter = sumLocs(locationsAfter);
      actual = r4(sealedAfter + openBase);
    } else {
      actual = r4(Number(entry.actualBase) || 0);
      sealedAfter = r4(Math.max(0, actual - openBase));
    }
    var uc = entry.unitCost != null && isFinite(Number(entry.unitCost)) && Number(entry.unitCost) > 0
      ? Number(entry.unitCost) : invUnitCost(item);
    var th = theory.theoreticalBase;
    var gap = evalSingleGap({ item: item, theoreticalBase: th, actualBase: actual, unitCost: uc, settings: s });
    var err = gap.errorBase;
    return {
      itemId: item.id || '',
      itemName: item.name || '',
      baseUnit: unitLabel(item),
      itemClass: itemClassOf(item),
      theoreticalBase: th,
      actualBase: actual,
      errorBase: err,
      allowedBase: gap.allowedBase,
      errorPct: gap.errorPct,
      unitCost: uc,
      lossWon: Math.round(-err * uc) || 0,
      flagged: gap.triggered,
      direction: Math.abs(err) < EPS ? 'none' : gap.direction,
      message: gap.message,
      source: theory.source,
      firstPeriod: theory.firstPeriod,
      windowFrom: theory.windowFrom,
      openBase: openBase,
      systemBase: theory.systemBase,
      sealedBefore: Object.keys(locsBefore).length ? sumLocs(locsBefore) : r4(Number(item.currentStock) || 0),
      sealedAfter: sealedAfter,
      locationsAfter: locationsAfter,
      locBreakdown: locBreakdown,
      bar: errorBar(err, gap.allowedBase)
    };
  }

  // 실사 종류 자동 판정 — 활성 품목의 80% 이상을 세면 monthly_all, 센 품목이 모두 high_value 면 weekly_high, 그 외 spot.
  function stockCountTypeOf(countedItems, activeTotal) {
    var list = Array.isArray(countedItems) ? countedItems : [];
    var n = list.length, total = Number(activeTotal) || 0;
    if (n && total > 0 && n >= total * 0.8) return 'monthly_all';
    if (n && list.every(function (it) { return itemClassOf(it) === 'high_value'; })) return 'weekly_high';
    return 'spot';
  }

  // 실사 제출 계획. entries = stockCountRow 입력 배열.
  // opts = { now, settings, countId, type, staffId, staffName, role, notes }
  // 반환 { countDoc(stockCounts 문서), rows, txs(audit_loss|audit_gain payload, 오차 0 품목은 없음), inventoryUpdates[], summary }
  // countDoc.createdAt·tx.createdAt 은 now 의 ISO 문자열(기존 원장과 같은 형식).
  function buildStockCountPlan(entries, opts) {
    opts = opts || {};
    var tNow = nowMs(opts.now);
    var iso = new Date(tNow).toISOString();
    var type = STOCK_COUNT_TYPES.indexOf(opts.type) >= 0 ? opts.type : 'spot';
    var list = Array.isArray(entries) ? entries : [];
    var rows = [], txs = [], updates = [];
    list.forEach(function (entry) {
      if (!entry || !entry.item) return;
      var row = stockCountRow(entry, { now: tNow, settings: opts.settings });
      rows.push(row);
      var item = entry.item;
      var currentAfter = row.sealedAfter;
      if (Math.abs(row.errorBase) > EPS) {
        txs.push({
          itemId: row.itemId, itemName: row.itemName,
          type: row.errorBase < 0 ? 'audit_loss' : 'audit_gain',
          reason: 'stock_count',
          qty: row.errorBase, baseQty: row.errorBase, usageUnit: row.baseUnit,
          unitCost: row.unitCost, costWon: row.lossWon,
          balanceAfter: currentAfter,
          locBreakdown: clone(row.locBreakdown),
          theoreticalBase: row.theoreticalBase, actualBase: row.actualBase,
          errorBase: row.errorBase, allowedBase: row.allowedBase, errorPct: row.errorPct,
          flagged: row.flagged, theorySource: row.source,
          countId: opts.countId || '', countType: type,
          staffId: opts.staffId || '', staffName: opts.staffName || '', role: opts.role || '',
          createdBy: opts.staffId || '', createdAt: iso
        });
      }
      var upd = {
        itemId: row.itemId,
        currentStock: currentAfter,
        lastAuditAt: iso, lastStockCountAt: iso, lastStockCountId: opts.countId || ''
      };
      if (row.locationsAfter) upd.locations = row.locationsAfter;
      // 기초점이 없던 품목은 이번 실사를 기초점으로 삼는다. at 이 tx.createdAt 과 같아 이번 audit tx 는 이후 이론재고에 다시 더해지지 않는다.
      if (!item.ledgerStart) {
        upd.ledgerStart = { at: iso, qty: row.actualBase,
          locSnapshot: clone(row.locationsAfter || item.locations || {}),
          by: opts.staffName || opts.staffId || '', source: 'stock_count' };
      }
      updates.push(upd);
    });
    var froms = rows.map(function (r) { return toMs(r.windowFrom); }).filter(isFinite);
    var countDoc = {
      type: type,
      date: kstDateOf(tNow),
      byStaffId: opts.staffId || '',
      byName: opts.staffName || '',
      windowFrom: froms.length ? new Date(Math.min.apply(null, froms)).toISOString() : null,
      items: rows.map(function (r) {
        return { itemId: r.itemId, itemName: r.itemName, baseUnit: r.baseUnit,
          theoreticalBase: r.theoreticalBase, actualBase: r.actualBase, errorBase: r.errorBase,
          allowedBase: r.allowedBase, errorPct: r.errorPct, unitCost: r.unitCost, lossWon: r.lossWon,
          flagged: r.flagged, theorySource: r.source, firstPeriod: r.firstPeriod };
      }),
      notes: opts.notes != null ? String(opts.notes) : '',
      createdAt: iso
    };
    var summary = {
      items: rows.length,
      txCount: txs.length,
      lossCount: txs.filter(function (t) { return t.type === 'audit_loss'; }).length,
      gainCount: txs.filter(function (t) { return t.type === 'audit_gain'; }).length,
      flaggedCount: rows.filter(function (r) { return r.flagged; }).length,
      lossWon: rows.reduce(function (s, r) { return s + (r.lossWon > 0 ? r.lossWon : 0); }, 0),
      gainWon: rows.reduce(function (s, r) { return s + (r.lossWon < 0 ? -r.lossWon : 0); }, 0)
    };
    return { countDoc: countDoc, rows: rows, txs: txs, inventoryUpdates: updates, summary: summary };
  }

  // ---------- 7) stockAlerts 알림 계획 (ERP 3-3) ----------
  // 탐지 룰 4계열 결과를 stockAlerts/{id} 문서 계획으로 바꾼다. 저장은 통합앱이 트랜잭션으로(read → write).
  // 중복 방지: alertKey = rule|itemId. 같은 alertKey 문서가 24시간 안에 만들어졌으면 새로 만들지 않고 그 문서를 갱신한다.
  // 문서 id = sa_{rule}_{itemId}_{KST YYYYMMDD} — 트랜잭션은 [오늘, 24시간 전 날짜] 두 id 만 읽으면 24시간 창을 다 덮는다
  // (어제 문서가 24시간 안이면 그걸 갱신, 지났으면 오늘 id 로 새로 만든다 → 오늘 id 문서는 항상 24시간 안).
  var STOCK_ALERT_RULES = ['single_gap', 'trend', 'unrecorded_out', 'pattern', 'missing_deduction'];
  var STOCK_ALERT_LEVELS = ['high', 'medium', 'info'];
  var STOCK_ALERT_STATUSES = ['new', 'reviewed', 'dismissed'];
  var STOCK_ALERT_DEDUP_MS = 24 * 3600 * 1000;
  var STOCK_ALERT_HISTORY_MAX = 20;
  // 원가 관리자 기본 목록 — treat-prep.js COST_ADMIN_EMAILS·firestore.rules isCostAdmin() 와 같은 값.
  // 통합앱은 staff.isCostAdmin(TreatPrep.isCostAdmin 결과)을 넘기므로 이 목록은 그 값이 없을 때만 쓴다.
  var COST_ADMIN_EMAILS_DEFAULT = ['clinic.lumi@gmail.com'];

  function lowerEmail(v) { return v == null ? '' : String(v).trim().toLowerCase(); }
  function emailListOf(v) {
    if (Array.isArray(v)) return v.map(lowerEmail).filter(Boolean);
    if (isPlainObj(v) && Array.isArray(v.emails)) return v.emails.map(lowerEmail).filter(Boolean);
    if (typeof v === 'string' && v.trim()) return v.split(/[,\s]+/).map(lowerEmail).filter(Boolean);
    return [];
  }

  // 🚨 알림 탭을 볼 수 있는 계정: 원가 관리자(isCostAdmin) ∪ adminHigh ∪ settings/erp.visibleAlert.
  // staff = { email, isCostAdmin?, isAdminHigh?, costAdminEmails?, adminHighEmails? } — 입력 불변.
  function isStockAdmin(staff, erpSettings) {
    staff = staff || {};
    if (staff.isCostAdmin === true || staff.isAdminHigh === true) return true;
    var em = lowerEmail(staff.email);
    if (!em) return false;
    var cost = staff.costAdminEmails != null ? emailListOf(staff.costAdminEmails) : COST_ADMIN_EMAILS_DEFAULT;
    if (cost.indexOf(em) >= 0) return true;
    if (emailListOf(staff.adminHighEmails).indexOf(em) >= 0) return true;
    return emailListOf(erpSettings && erpSettings.visibleAlert).indexOf(em) >= 0;
  }

  function djb2(s) {
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }
  // 문서 id 조각 — 영숫자·_·- 만 남기고, 바뀐 글자가 있으면 원문 해시를 붙여 충돌을 막는다(한글 계열명 등).
  function idPart(v) {
    var raw = String(v == null ? '' : v);
    var s = raw.replace(/[^0-9A-Za-z_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    if (s !== raw) s = (s ? s + '-' : '') + djb2(raw);
    return s || 'x';
  }
  function stockAlertKey(rule, itemId) { return String(rule || '') + '|' + String(itemId == null ? '' : itemId); }
  function stockAlertDocId(alertKey, at) {
    var k = String(alertKey || '');
    var i = k.indexOf('|');
    var rule = i >= 0 ? k.slice(0, i) : k;
    var item = i >= 0 ? k.slice(i + 1) : '';
    return 'sa_' + idPart(rule) + '_' + idPart(item) + '_' + kstDateOf(nowMs(at)).replace(/-/g, '');
  }
  // 트랜잭션에서 읽을 후보 id — [오늘(KST), 24시간 전 날짜]. 같은 날이면 1개.
  function stockAlertCandidateIds(alertKey, now) {
    var t = nowMs(now);
    var a = stockAlertDocId(alertKey, t);
    var b = stockAlertDocId(alertKey, t - STOCK_ALERT_DEDUP_MS);
    return a === b ? [a] : [a, b];
  }
  function isoOrNull(v) { var t = toMs(v); return isFinite(t) ? new Date(t).toISOString() : null; }
  function numOrNull(v) { return (v != null && v !== '' && isFinite(Number(v))) ? r4(Number(v)) : null; }

  function baseAlert(rule, level, item, fields) {
    item = item || {};
    var itemId = item.id != null ? String(item.id) : '';
    var f = fields || {};
    var w = f.window || {};
    var ev = f.evidence || {};
    return {
      alertId: null,
      alertKey: stockAlertKey(rule, itemId),
      createdAt: null,
      rule: rule,
      level: STOCK_ALERT_LEVELS.indexOf(level) >= 0 ? level : 'medium',
      itemId: itemId,
      itemName: itemLabel(item),
      itemClass: item.itemClass != null ? String(item.itemClass) : '',
      window: { from: isoOrNull(w.from), to: isoOrNull(w.to) },
      observedBase: numOrNull(f.observedBase),
      expectedBase: numOrNull(f.expectedBase),
      errorBase: numOrNull(f.errorBase),
      allowedBase: numOrNull(f.allowedBase),
      errorPct: numOrNull(f.errorPct),
      estLossWon: Math.round(Number(f.estLossWon) || 0),
      evidence: {
        countId: ev.countId != null && ev.countId !== '' ? String(ev.countId) : null,
        weeks: Array.isArray(ev.weeks) ? cloneJson(ev.weeks) : [],
        pattern: ev.pattern ? cloneJson(ev.pattern) : null,
        reasons: Array.isArray(ev.reasons) ? cloneJson(ev.reasons) : [],
        tx: ev.tx ? cloneJson(ev.tx) : null
      },
      message: f.message != null ? String(f.message) : '',
      baseUnit: unitLabel(item),
      status: 'new',
      reviewedBy: '',
      reviewedAt: null,
      memo: '',
      hits: 1
    };
  }

  function mapById(v) {
    if (Array.isArray(v)) {
      var m = {};
      v.forEach(function (x) { if (x && x.id != null) m[String(x.id)] = x; });
      return m;
    }
    return isPlainObj(v) ? v : {};
  }

  // 편중 패턴 근거용 분포 — evalPattern 과 같은 표본 규칙(창 안, 순수 부족 > 0)으로 요일·시간대·합계만 센다.
  function patternDistribution(events, opts) {
    opts = opts || {};
    var s = normalizeErpSettings(opts.settings);
    var ps = isPlainObj(s.pattern) ? s.pattern : {};
    var weeks = numOr(opts.weeks, numOr(ps.weeks, PATTERN_DEFAULTS.weeks));
    var tNow = nowMs(opts.now);
    var tStart = tNow - weeks * 7 * DAY_MS;
    var weekday = {}, timeBucket = {}, total = 0, n = 0;
    (Array.isArray(events) ? events : []).forEach(function (ev) {
      if (!ev || typeof ev !== 'object' || ev.type === 'dispose') return;
      var tm = eventMs(ev);
      if (!isFinite(tm.t) || !(tm.t > tStart && tm.t <= tNow)) return;
      var pure = r4(numOr(ev.shortageBase, 0) - numOr(ev.disposeBase, 0) - numOr(ev.actualDiffBase, 0));
      if (!(pure > EPS)) return;
      n++; total += pure;
      var wd = ev.weekday != null && ev.weekday !== '' ? weekdayLabel(ev.weekday) : WEEKDAY_KO[new Date(tm.t + KST_OFFSET_MS).getUTCDay()];
      weekday[wd] = (weekday[wd] || 0) + 1;
      var hour = numOr(ev.hour, NaN);
      if (!isFinite(hour) && !tm.dateOnly) hour = new Date(tm.t + KST_OFFSET_MS).getUTCHours();
      if (isFinite(hour)) {
        var b = bucketOfHour(Math.max(0, Math.min(23, Math.floor(hour))));
        timeBucket[b] = (timeBucket[b] || 0) + 1;
      }
    });
    return { sampleSize: n, shortageBase: r4(total), weekday: weekday, timeBucket: timeBucket,
      from: new Date(tStart).toISOString(), to: new Date(tNow).toISOString(), weeks: weeks };
  }
  function signalLite(sig) {
    var o = { dim: sig.dim, key: sig.key, count: sig.count, total: sig.total, share: sig.share, expected: sig.expected,
      level: sig.level, message: sig.message };
    if (sig.offHours) o.offHours = true;
    if (sig.week) o.week = sig.week;
    if (sig.itemIds) o.itemIds = sig.itemIds.slice();
    return o;
  }

  // 같은 alertKey 문서가 24시간 안에 있으면 갱신 대상으로 고른다(가장 최근 것).
  function findRecentStockAlert(alertKey, existing, now) {
    var t = nowMs(now);
    var best = null, bestT = -Infinity;
    var list = Array.isArray(existing) ? existing : Object.keys(mapById(existing)).map(function (k) {
      var d = existing[k]; return d && d.id == null ? Object.assign({ id: k }, d) : d;
    });
    list.forEach(function (d) {
      if (!d || d.alertKey !== alertKey) return;
      var c = toMs(d.createdAt);
      if (!isFinite(c) || t - c >= STOCK_ALERT_DEDUP_MS || c > t + STOCK_ALERT_DEDUP_MS) return;
      if (c > bestT) { best = d; bestT = c; }
    });
    return best;
  }

  // 기존 문서 + 새 판정 → 갱신 문서. 처리 상태(status·reviewedBy·reviewedAt·memo·history)와 alertId·createdAt 은 보존.
  function mergeStockAlert(existing, fresh, now) {
    var iso = new Date(nowMs(now)).toISOString();
    var out = cloneJson(fresh);
    var ex = existing || {};
    out.alertId = ex.alertId || ex.id || fresh.alertId;
    out.createdAt = isoOrNull(ex.createdAt) || iso;
    out.status = STOCK_ALERT_STATUSES.indexOf(ex.status) >= 0 ? ex.status : 'new';
    out.reviewedBy = ex.reviewedBy != null ? ex.reviewedBy : '';
    out.reviewedAt = ex.reviewedAt != null ? ex.reviewedAt : null;
    out.memo = ex.memo != null ? ex.memo : '';
    if (Array.isArray(ex.history)) out.history = cloneJson(ex.history);
    out.hits = (Number(ex.hits) || 1) + 1;
    out.updatedAt = iso;
    delete out.id;
    return out;
  }

  // 새 판정 1건의 upsert 결정. existing = 트랜잭션에서 읽은 후보 문서(+ 화면이 이미 받은 목록), 배열 또는 {id: doc}.
  // 반환 { id, op:'create'|'update', doc }
  function resolveStockAlertUpsert(fresh, existing, now) {
    var t = nowMs(now);
    var iso = new Date(t).toISOString();
    var hit = findRecentStockAlert(fresh.alertKey, existing, t);
    if (hit) {
      var hid = hit.alertId || hit.id;
      return { id: hid, op: 'update', doc: mergeStockAlert(Object.assign({}, hit, { alertId: hid }), fresh, t) };
    }
    var id = stockAlertDocId(fresh.alertKey, t);
    var doc = cloneJson(fresh);
    doc.alertId = id; doc.createdAt = iso; doc.updatedAt = iso;
    doc.status = 'new'; doc.reviewedBy = ''; doc.reviewedAt = null; doc.memo = ''; doc.hits = 1;
    return { id: id, op: 'create', doc: doc };
  }

  // 탐지 룰 4계열 실행 → stockAlerts upsert 계획.
  // input = {
  //   items: [item] | {id: item},
  //   countRows: [stockCountRow | stockCounts.items[] 행 (+countId, windowFrom)], countId, countAt,
  //   weeklyByItem: { itemId: [{week, errorBase, theoreticalBase, ...}] },
  //   unrecordedByItem: { itemId: evalUnrecorded 인자(item·settings 제외) + windowFrom/windowTo },
  //   patternEvents: [evalPattern 이벤트(itemId·itemName·brandGroup 포함)],
  //   txSummaryByItem: { itemId: {type: {count, qtyBase, costWon}} } (근거 표시용, 선택),
  //   existing: 기존 stockAlerts 문서(배열 또는 {id: doc}), settings, now }
  // 반환 { alerts(새 판정, id 미정), upserts[{id, op, doc}], evaluations, summary }
  function buildStockAlertsPlan(input) {
    input = input || {};
    var tNow = nowMs(input.now);
    var iso = new Date(tNow).toISOString();
    var s = normalizeErpSettings(input.settings);
    var items = mapById(input.items);
    var txSum = isPlainObj(input.txSummaryByItem) ? input.txSummaryByItem : {};
    var alerts = [];
    var evaluations = [];
    function itemOf(id, row) {
      var it = items[id];
      if (it) return it.id != null ? it : Object.assign({ id: id }, it);
      row = row || {};
      return { id: id, name: row.itemName || id, itemClass: row.itemClass, baseUnit: row.baseUnit };
    }
    function ucOf(item, given) {
      var n = Number(given);
      return n > 0 && isFinite(n) ? n : invUnitCost(item);
    }
    function txOf(id) { return txSum[id] ? cloneJson(txSum[id]) : null; }

    // ① single_gap — 실사 행
    var countAt = isoOrNull(input.countAt) || iso;
    (Array.isArray(input.countRows) ? input.countRows : []).forEach(function (row) {
      if (!row || row.itemId == null || row.itemId === '') return;
      if (!isFinite(Number(row.theoreticalBase)) || !isFinite(Number(row.actualBase))) return;
      var id = String(row.itemId);
      var item = itemOf(id, row);
      var uc = ucOf(item, row.unitCost);
      var r = evalSingleGap({ item: item, theoreticalBase: row.theoreticalBase, actualBase: row.actualBase, unitCost: uc, settings: s });
      evaluations.push({ rule: 'single_gap', itemId: id, triggered: r.triggered });
      if (!r.triggered) return;
      alerts.push(baseAlert('single_gap', r.level, item, {
        window: { from: row.windowFrom, to: row.countAt || countAt },
        observedBase: row.actualBase, expectedBase: row.theoreticalBase, errorBase: r.errorBase, allowedBase: r.allowedBase,
        errorPct: r.errorPct, estLossWon: r.estLossWon, message: r.message,
        evidence: { countId: row.countId || input.countId, tx: txOf(id) }
      }));
    });

    // ② trend — 주별 시계열
    var weekly = isPlainObj(input.weeklyByItem) ? input.weeklyByItem : {};
    Object.keys(weekly).forEach(function (id) {
      var series = Array.isArray(weekly[id]) ? weekly[id] : [];
      var item = itemOf(id);
      var r = evalTrend(series, { item: item, unitCost: ucOf(item), settings: s });
      evaluations.push({ rule: 'trend', itemId: id, triggered: r.triggered });
      if (!r.triggered) return;
      var recent = series.slice(series.length - r.weeks);
      var first = recent[0] || {}, last = recent[recent.length - 1] || {};
      var baseline = numOr(first.theoreticalBase, 0);
      alerts.push(baseAlert('trend', r.level, item, {
        window: { from: first.from || first.week, to: last.to || last.week },
        errorBase: r.cumulativeErrorBase, allowedBase: r.thresholdBase,
        errorPct: baseline > 0 ? r4(r.cumulativeErrorBase / baseline) : null,
        estLossWon: r.estLossWon, message: r.message,
        evidence: { countId: last.countId || (Array.isArray(last.countIds) ? last.countIds[last.countIds.length - 1] : null),
          weeks: series.slice(-12), tx: txOf(id) }
      }));
    });

    // ③ unrecorded_out (+ missing_deduction info 는 별도 알림)
    var unrec = isPlainObj(input.unrecordedByItem) ? input.unrecordedByItem : {};
    Object.keys(unrec).forEach(function (id) {
      var a = unrec[id] || {};
      var item = itemOf(id);
      var args = Object.assign({}, a, { item: item, settings: s, unitCost: ucOf(item, a.unitCost) });
      var r = evalUnrecorded(args);
      evaluations.push({ rule: 'unrecorded_out', itemId: id, triggered: r.triggered });
      var win = { from: a.windowFrom, to: a.windowTo || iso };
      var main = r.reasons.filter(function (x) { return x.level !== 'info'; });
      if (r.triggered && main.length) {
        var lm = main.filter(function (x) { return x.code === 'ledger_mismatch'; })[0];
        var ex = main.filter(function (x) { return x.code === 'excess_recorded_use'; })[0];
        var f = { window: win, allowedBase: r.allowedBase, message: main.map(function (x) { return x.message; }).join(' / '),
          estLossWon: main.reduce(function (t, x) { return t + (Number(x.estLossWon) || 0); }, 0),
          evidence: { reasons: main, tx: txOf(id) } };
        if (lm) { f.observedBase = lm.currentStockBase; f.expectedBase = lm.ledgerTheoreticalBase; f.errorBase = lm.diffBase;
          f.errorPct = lm.ledgerTheoreticalBase > 0 ? r4(lm.diffBase / lm.ledgerTheoreticalBase) : null; }
        else if (ex) { f.observedBase = ex.recordedBase; f.expectedBase = ex.expectedBase; f.errorBase = -ex.unexplainedBase;
          f.allowedBase = ex.limitBase; f.errorPct = ex.expectedBase > 0 ? r4(-ex.unexplainedBase / ex.expectedBase) : null; }
        alerts.push(baseAlert('unrecorded_out', r.level, item, f));
      }
      r.reasons.filter(function (x) { return x.code === 'missing_deduction'; }).forEach(function (md) {
        evaluations.push({ rule: 'missing_deduction', itemId: id, triggered: true });
        alerts.push(baseAlert('missing_deduction', 'info', item, {
          window: win, observedBase: md.recordedBase, expectedBase: md.expectedBase, errorBase: -md.missingBase,
          allowedBase: md.limitBase, errorPct: md.expectedBase > 0 ? r4(-md.missingBase / md.expectedBase) : null,
          estLossWon: md.estLossWon, message: md.message,
          evidence: { reasons: [md], tx: txOf(id) }
        }));
      });
    });

    // ④ pattern — 품목별(요일·시간대·준비자·시술자) + 전체(같은 주 같은 계열 동시 부족 → brand:{계열})
    var events = Array.isArray(input.patternEvents) ? input.patternEvents.filter(function (e) { return e && typeof e === 'object'; }) : [];
    var byItem = {};
    events.forEach(function (e) { var k = e.itemId == null ? '' : String(e.itemId); if (!k) return; (byItem[k] = byItem[k] || []).push(e); });
    Object.keys(byItem).forEach(function (id) {
      var r = evalPattern(byItem[id], { now: tNow, settings: s });
      var sigs = (r.signals || []).filter(function (x) { return x.dim !== 'brandGroup'; });
      evaluations.push({ rule: 'pattern', itemId: id, triggered: sigs.length > 0 });
      if (!sigs.length) return;
      var item = itemOf(id, { itemName: byItem[id][0].itemName });
      var dist = patternDistribution(byItem[id], { now: tNow, settings: s, weeks: r.weeks });
      var lvl = sigs.reduce(function (m, x) { return maxLevel(m, x.level); }, 'info');
      alerts.push(baseAlert('pattern', lvl === 'info' ? 'medium' : lvl, item, {
        window: { from: dist.from, to: dist.to }, errorBase: -dist.shortageBase,
        estLossWon: 0, // 패턴은 신호일 뿐 — 같은 부족이 single_gap·trend 손실에 이미 들어가 이중 합산하지 않는다
        message: '패턴 신호(단정 아님) — ' + sigs.map(function (x) { return x.message; }).join(' / '),
        evidence: { pattern: { weeks: r.weeks, sampleSize: r.sampleSize, signals: sigs.map(signalLite),
          weekday: dist.weekday, timeBucket: dist.timeBucket }, tx: txOf(id) }
      }));
    });
    if (events.length) {
      var g = evalPattern(events, { now: tNow, settings: s });
      (g.signals || []).filter(function (x) { return x.dim === 'brandGroup'; }).forEach(function (sig) {
        var pseudo = { id: 'brand:' + sig.key, name: sig.key + ' 계열', itemClass: '' };
        var w0 = toMs(sig.week + 'T00:00:00+09:00');
        evaluations.push({ rule: 'pattern', itemId: pseudo.id, triggered: true });
        var dup = alerts.filter(function (x) { return x.alertKey === stockAlertKey('pattern', pseudo.id); })[0];
        var sl = signalLite(sig);
        if (dup) { dup.evidence.pattern.signals.push(sl); dup.message += ' / ' + sig.message; return; }
        alerts.push(baseAlert('pattern', 'high', pseudo, {
          window: { from: isFinite(w0) ? w0 : null, to: isFinite(w0) ? w0 + 7 * DAY_MS : null },
          message: '패턴 신호(단정 아님) — ' + sig.message,
          evidence: { pattern: { weeks: g.weeks, sampleSize: g.sampleSize, signals: [sl] } }
        }));
      });
    }

    // 같은 계획 안에서 alertKey 가 겹치면(같은 품목 실사 행이 두 번 등) 마지막 판정만 남긴다.
    var seen = {}, uniq = [];
    for (var i = alerts.length - 1; i >= 0; i--) {
      if (seen[alerts[i].alertKey]) continue;
      seen[alerts[i].alertKey] = 1; uniq.unshift(alerts[i]);
    }
    var existing = input.existing || [];
    var upserts = uniq.map(function (a) { return resolveStockAlertUpsert(a, existing, tNow); });
    var summary = { total: uniq.length, created: 0, updated: 0, byRule: {}, byLevel: { high: 0, medium: 0, info: 0 }, estLossWon: 0 };
    upserts.forEach(function (u) {
      summary[u.op === 'create' ? 'created' : 'updated']++;
      summary.byRule[u.doc.rule] = (summary.byRule[u.doc.rule] || 0) + 1;
      summary.byLevel[u.doc.level] = (summary.byLevel[u.doc.level] || 0) + 1;
      if (u.doc.level !== 'info') summary.estLossWon += u.doc.estLossWon || 0;
    });
    return { alerts: uniq, upserts: upserts, evaluations: evaluations, summary: summary };
  }

  // 원시 데이터 → buildStockAlertsPlan 입력. 통합앱이 Firestore 에서 읽은 그대로 넘긴다(입력 불변).
  // args = { items, windowTxs(최근 창의 inventoryTransactions, id 포함), ledgerTxByItem({itemId:[tx]}, 이론재고용),
  //          countDocs(stockCounts 문서, id 포함), visits(최근 visits 문서 — staffSection.prepCards), now, settings,
  //          windowDays(기록 없는 출고 창, 기본 trend.weeks×7), countMaxAgeMs(single_gap 대상 실사 나이, 기본 24h) }
  function weekKeyOf(v) { var t = toMs(v); return isFinite(t) ? kstWeekKey(t) : ''; }
  function weeklySeriesFromCounts(countDocs) {
    var by = {};
    (Array.isArray(countDocs) ? countDocs : []).slice().sort(function (a, b) {
      return (toMs(a && a.createdAt) || 0) - (toMs(b && b.createdAt) || 0);
    }).forEach(function (d) {
      if (!d || !Array.isArray(d.items)) return;
      var wk = weekKeyOf(d.createdAt);
      if (!wk) return;
      d.items.forEach(function (row) {
        if (!row || !row.itemId || !isFinite(Number(row.errorBase))) return;
        var m = by[row.itemId] = by[row.itemId] || {};
        var w0 = Date.parse(wk + 'T00:00:00+09:00');
        var w = m[wk] = m[wk] || { week: wk, from: new Date(w0).toISOString(), to: new Date(w0 + 7 * DAY_MS).toISOString(),
          errorBase: 0, theoreticalBase: 0, actualBase: 0, countIds: [] };
        w.errorBase = r4(w.errorBase + Number(row.errorBase));
        w.theoreticalBase = numOr(row.theoreticalBase, w.theoreticalBase);
        w.actualBase = numOr(row.actualBase, w.actualBase);
        if (d.id && w.countIds.indexOf(d.id) < 0) w.countIds.push(d.id);
      });
    });
    var out = {};
    Object.keys(by).forEach(function (id) {
      out[id] = Object.keys(by[id]).sort().map(function (k) { return by[id][k]; });
    });
    return out;
  }
  function collectStockAlertInputs(args) {
    args = args || {};
    var tNow = nowMs(args.now);
    var iso = new Date(tNow).toISOString();
    var s = normalizeErpSettings(args.settings);
    var items = mapById(args.items);
    var windowDays = numOr(args.windowDays, Math.max(1, s.trend.weeks) * 7);
    var winFrom = tNow - windowDays * DAY_MS;
    var countMaxAge = numOr(args.countMaxAgeMs, STOCK_ALERT_DEDUP_MS);
    var ledger = isPlainObj(args.ledgerTxByItem) ? args.ledgerTxByItem : {};
    var txs = (Array.isArray(args.windowTxs) ? args.windowTxs : []).filter(function (t) { return t && t.itemId; });
    var countDocs = Array.isArray(args.countDocs) ? args.countDocs : [];

    // ① 최근 실사(24시간) 행 — 품목별 가장 최근 행
    var latest = {}, countAt = null, countId = null;
    countDocs.forEach(function (d) {
      if (!d || !Array.isArray(d.items)) return;
      var c = toMs(d.updatedAt || d.createdAt);
      if (!isFinite(c) || tNow - c > countMaxAge || c > tNow + DAY_MS) return;
      if (countAt == null || c > countAt) { countAt = c; countId = d.id || null; }
      d.items.forEach(function (row) {
        if (!row || !row.itemId) return;
        var prev = latest[row.itemId];
        if (prev && prev._t > c) return;
        latest[row.itemId] = Object.assign({}, row, { countId: d.id || null, windowFrom: d.windowFrom || null,
          countAt: new Date(c).toISOString(), _t: c });
      });
    });
    var countRows = Object.keys(latest).map(function (k) { var r = Object.assign({}, latest[k]); delete r._t; return r; });

    // tx 요약 (근거 표시)
    var txSummaryByItem = {};
    txs.forEach(function (t) {
      var c = toMs(t.createdAt);
      if (!isFinite(c) || c < winFrom || c > tNow) return;
      var m = txSummaryByItem[t.itemId] = txSummaryByItem[t.itemId] || {};
      var ty = t.type || 'unknown';
      var e = m[ty] = m[ty] || { count: 0, qtyBase: 0, costWon: 0 };
      e.count++; e.qtyBase = r4(e.qtyBase + (Number(t.qty) || 0)); e.costWon += Math.round(Number(t.costWon) || 0);
    });

    // ③ 기록 없는 출고 입력 — 카드 집합 기준으로 기대(레시피)·기록(원장) 양쪽을 같은 카드에서 센다
    var cardStats = {}; // itemId → {expected, total, skipped, cardIds{}}
    var cardItemTx = {}; // cardId|itemId → [-qty]
    txs.forEach(function (t) {
      if (!t.cardId || (t.type !== 'procedure_use' && t.type !== 'adjust')) return;
      var k = t.cardId + '|' + t.itemId;
      cardItemTx[k] = r4((cardItemTx[k] || 0) - (Number(t.qty) || 0));
    });
    var hasVisits = Array.isArray(args.visits);
    (hasVisits ? args.visits : []).forEach(function (v) {
      var cards = v && v.staffSection && Array.isArray(v.staffSection.prepCards) ? v.staffSection.prepCards : [];
      cards.forEach(function (pc) {
        if (!pc || (pc.status !== 'prepared' && pc.status !== 'done')) return;
        var ref = toMs(pc.preparedAt || pc.doneAt || v.date || v.createdAt);
        if (typeof (pc.preparedAt || pc.doneAt || v.date) === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(String(pc.preparedAt || pc.doneAt || v.date))) {
          ref = eventMs({ date: pc.preparedAt || pc.doneAt || v.date }).t;
        }
        if (!isFinite(ref) || ref < winFrom || ref > tNow) return;
        var per = {};
        (Array.isArray(pc.recipeSnapshot) ? pc.recipeSnapshot : []).forEach(function (row) {
          if (!row || !row.itemId) return;
          var b = numOr(row.actualBase, numOr(row.plannedBase, NaN));
          if (!isFinite(b) && pc.cardId && cardItemTx[pc.cardId + '|' + row.itemId] != null) b = cardItemTx[pc.cardId + '|' + row.itemId];
          if (!isFinite(b)) b = 0;
          per[row.itemId] = r4((per[row.itemId] || 0) + b);
        });
        Object.keys(per).forEach(function (id) {
          var st = cardStats[id] = cardStats[id] || { expected: 0, recorded: 0, total: 0, skipped: 0 };
          st.expected = r4(st.expected + per[id]);
          st.total++;
          if (pc.deductionSkipped) st.skipped++;
          if (pc.cardId && cardItemTx[pc.cardId + '|' + id] != null) st.recorded = r4(st.recorded + cardItemTx[pc.cardId + '|' + id]);
        });
      });
    });
    var unrecordedByItem = {};
    var ids = {};
    Object.keys(items).forEach(function (id) { var it = items[id]; if (it && !it.discontinued) ids[id] = 1; });
    Object.keys(cardStats).forEach(function (id) { ids[id] = 1; });
    Object.keys(ids).forEach(function (id) {
      var item = items[id] || { id: id };
      if (item.id == null) item = Object.assign({ id: id }, item);
      var a = { windowFrom: new Date(winFrom).toISOString(), windowTo: iso };
      var used = false;
      if (item.ledgerStart) {
        var th = stockCountTheory(item, ledger[id] || [], tNow);
        if (th.source === 'ledger') { a.ledgerTheoreticalBase = th.theoreticalBase; a.currentStockBase = th.systemBase; used = true; }
      }
      var st = cardStats[id];
      if (st) {
        a.expectedBase = st.expected; a.recordedBase = st.recorded;
        a.skippedCardsCount = st.skipped; a.totalCardsCount = st.total; used = true;
      }
      var adj = txs.filter(function (t) {
        var c = toMs(t.createdAt);
        return t.itemId === id && t.type === 'adjust' && isFinite(c) && c >= winFrom && c <= tNow;
      });
      if (adj.length) { a.unreasonedAdjustTxs = adj; used = true; }
      if (used) unrecordedByItem[id] = a;
    });

    // ④ 패턴 이벤트 — 실사 부족(audit_loss) 원장 tx
    var patternEvents = txs.filter(function (t) { return t.type === 'audit_loss' && Number(t.qty) < 0; }).map(function (t) {
      var it = items[t.itemId] || {};
      return { createdAt: t.createdAt, shortageBase: r4(-Number(t.qty)), itemId: t.itemId, itemName: t.itemName || it.name || '',
        brandGroup: it.brandGroup || t.brandGroup || '', preparedBy: t.preparedBy || '', practitioner: t.practitioner || '' };
    });

    return {
      items: args.items, countRows: countRows, countId: countId, countAt: countAt != null ? new Date(countAt).toISOString() : null,
      weeklyByItem: weeklySeriesFromCounts(countDocs), unrecordedByItem: unrecordedByItem,
      patternEvents: patternEvents, txSummaryByItem: txSummaryByItem, settings: args.settings, now: tNow
    };
  }

  // 확인/무시 상태 전이. action: 'review' | 'dismiss' | 'reopen'. opts = { by, memo, now }
  //  new → reviewed (memo 선택, 비우면 '') · new|reviewed → dismissed (memo 사유 필수) · reviewed|dismissed → new (reopen, 처리 칸 비움)
  //  같은 상태로 다시 가거나 dismissed → reviewed 는 거부(먼저 reopen). 반환 { ok, alert, patch } 또는 { ok:false, error, message }.
  function applyStockAlertAction(alert, action, opts) {
    opts = opts || {};
    var a = alert || {};
    var from = STOCK_ALERT_STATUSES.indexOf(a.status) >= 0 ? a.status : 'new';
    var by = opts.by != null ? String(opts.by).trim() : '';
    var memo = opts.memo != null ? String(opts.memo).trim().slice(0, 500) : '';
    var iso = new Date(nowMs(opts.now)).toISOString();
    function fail(code, msg) { return { ok: false, error: code, message: msg }; }
    var to;
    if (action === 'review') {
      if (from === 'reviewed') return fail('ALREADY_REVIEWED', '이미 확인한 알림입니다.');
      if (from === 'dismissed') return fail('ALREADY_DISMISSED', '무시한 알림입니다. 되돌린 뒤 확인하세요.');
      to = 'reviewed';
    } else if (action === 'dismiss') {
      if (from === 'dismissed') return fail('ALREADY_DISMISSED', '이미 무시한 알림입니다.');
      if (!memo) return fail('MEMO_REQUIRED', '무시 사유를 적어 주세요.');
      to = 'dismissed';
    } else if (action === 'reopen') {
      if (from === 'new') return fail('ALREADY_NEW', '아직 처리하지 않은 알림입니다.');
      to = 'new';
    } else {
      return fail('BAD_ACTION', '알 수 없는 동작: ' + action);
    }
    if (to !== 'new' && !by) return fail('BY_REQUIRED', '처리자 이름이 필요합니다.');
    var hist = Array.isArray(a.history) ? cloneJson(a.history) : [];
    hist.push({ from: from, to: to, by: by, at: iso, memo: memo });
    if (hist.length > STOCK_ALERT_HISTORY_MAX) hist = hist.slice(hist.length - STOCK_ALERT_HISTORY_MAX);
    var patch = to === 'new'
      ? { status: 'new', reviewedBy: '', reviewedAt: null, memo: '', history: hist, updatedAt: iso }
      : { status: to, reviewedBy: by, reviewedAt: iso, memo: memo, history: hist, updatedAt: iso };
    var out = cloneJson(a);
    Object.keys(patch).forEach(function (k) { out[k] = cloneJson(patch[k]); });
    return { ok: true, alert: out, patch: patch };
  }

  // 화면 요약 — 기간(days, 기본 30일, createdAt 기준) 안 high/medium/info 건수 · 추정 손실 합(무시·info 제외) · new 건수(전체 기간).
  function summarizeStockAlerts(alerts, opts) {
    opts = opts || {};
    var tNow = nowMs(opts.now);
    var from = tNow - numOr(opts.days, 30) * DAY_MS;
    var out = { high: 0, medium: 0, info: 0, estLossWon: 0, newCount: 0, total: 0 };
    (Array.isArray(alerts) ? alerts : []).forEach(function (a) {
      if (!a) return;
      if (a.status === 'new' || a.status == null) out.newCount++;
      var c = toMs(a.createdAt);
      if (!isFinite(c) || c < from || c > tNow + DAY_MS) return;
      out.total++;
      if (out[a.level] != null) out[a.level]++;
      if (a.level !== 'info' && a.status !== 'dismissed') out.estLossWon += Math.round(Number(a.estLossWon) || 0);
    });
    return out;
  }

  // ---------- 8) 주간 고가 스팟 실사 · weekly_high 시계열 (ERP 3-5) ----------
  // 주 1회 고가 품목(itemClass 'high_value')만 10분 실사 → stockCounts.type 'weekly_high' 로 쌓고,
  // 그 기록만으로 품목별 주간 오차 시계열을 만들어 evalTrend(→ stockAlerts rule 'trend') 에 넘긴다.
  var WEEKLY_SPOT_DEFAULT_WEEKS = 8;
  var WEEKLY_SPOT_INTERVAL_DAYS = 7;

  // 주간 고가 스팟 대상 품목 — itemClass 'high_value' 이고 단종이 아닌 것. (등급은 ERP 1-2 메타 정리 도구가 채운다)
  function isHighValueItem(item) {
    return !!item && itemClassOf(item) === 'high_value' && !item.discontinued;
  }

  // 제출할 실사 유형. mode 'weekly_high'(💎 주간 고가 스팟을 켠 상태) 면 그대로 weekly_high.
  // 그 외는 stockCountTypeOf 자동 판정(monthly_all | spot)을 쓰되, 자동 판정이 weekly_high 여도 spot 으로 낮춘다
  // — 고가 품목 1~2개 수시 점검이 주간 시계열(buildWeeklyErrorSeries)에 섞이지 않게, weekly_high 는 명시적으로만.
  function resolveStockCountType(mode, countedItems, activeTotal) {
    if (mode === 'weekly_high') return 'weekly_high';
    var t = stockCountTypeOf(countedItems, activeTotal);
    return t === 'weekly_high' ? 'spot' : t;
  }

  // 품목 하나의 주간 오차 시계열. countDocs = stockCounts 문서(id 포함) 배열.
  // opts = { weeks(기본 8: 이번 주 포함 최근 8주), types(기본 ['weekly_high'], 'all'·[] 이면 유형 무관), now }
  // 반환 [{ week(KST 월요일 YYYY-MM-DD), from, to, date(그 주 마지막 실사 KST 날짜), errorBase(같은 주 여러 번이면 합),
  //        theoreticalBase·actualBase(그 주 마지막 실사 값), countId(마지막), countIds, counts, source }] — 시간 오름차순(최신이 끝).
  // 그 품목을 세지 않은 주는 0 으로 채우지 않고 뺀다: 실사 사이 부족분은 다음 실사 오차에 그대로 들어오므로(이론재고가 직전 실사에서
  // 다시 시작) 빈 주를 0 으로 넣으면 "연속 부족"이 끊긴 것처럼 보이고 누적도 줄지 않는다. 대신 gapWeeks(직전 표본과의 주 간격 − 1)를 남긴다.
  // 표본이 trend.weeks(기본 4) 미만이면 evalTrend 가 '표본 부족'으로 판정하지 않는다. 입력 불변.
  function buildWeeklyErrorSeries(countDocs, itemId, opts) {
    opts = opts || {};
    var tNow = nowMs(opts.now);
    var weeks = Math.max(1, Math.min(52, Math.floor(numOr(opts.weeks, WEEKLY_SPOT_DEFAULT_WEEKS)) || WEEKLY_SPOT_DEFAULT_WEEKS));
    var types = opts.types === 'all' ? [] : (Array.isArray(opts.types) ? opts.types : ['weekly_high']);
    var id = itemId == null ? '' : String(itemId);
    if (!id) return [];
    var curWeek = kstWeekKey(tNow);
    var w0 = Date.parse(curWeek + 'T00:00:00+09:00');
    var fromMs = w0 - (weeks - 1) * 7 * DAY_MS;
    var by = {};
    (Array.isArray(countDocs) ? countDocs : []).filter(function (d) {
      if (!d || !Array.isArray(d.items)) return false;
      if (types.length && types.indexOf(d.type) < 0) return false;
      var c = toMs(d.createdAt);
      return isFinite(c) && c >= fromMs && c <= tNow + DAY_MS;
    }).slice().sort(function (a, b) {
      return (toMs(a.createdAt) || 0) - (toMs(b.createdAt) || 0);
    }).forEach(function (d) {
      var c = toMs(d.createdAt);
      d.items.forEach(function (row) {
        if (!row || String(row.itemId) !== id || !isFinite(Number(row.errorBase))) return;
        var wk = kstWeekKey(c);
        var ws = Date.parse(wk + 'T00:00:00+09:00');
        var w = by[wk] = by[wk] || { week: wk, from: new Date(ws).toISOString(), to: new Date(ws + 7 * DAY_MS).toISOString(),
          date: '', errorBase: 0, theoreticalBase: 0, actualBase: 0, countId: null, countIds: [], counts: 0,
          source: types.length === 1 ? types[0] : (types.length ? types.join('|') : 'all') };
        w.errorBase = r4(w.errorBase + Number(row.errorBase));
        w.theoreticalBase = numOr(row.theoreticalBase, w.theoreticalBase);
        w.actualBase = numOr(row.actualBase, w.actualBase);
        w.date = kstDateOf(c);
        w.counts++;
        if (d.id) { w.countId = d.id; if (w.countIds.indexOf(d.id) < 0) w.countIds.push(d.id); }
      });
    });
    var out = Object.keys(by).sort().map(function (k) { return by[k]; });
    out.forEach(function (w, i) {
      w.gapWeeks = i ? Math.max(0, Math.round((Date.parse(w.week) - Date.parse(out[i - 1].week)) / (7 * DAY_MS)) - 1) : 0;
    });
    return out;
  }

  // 모든 고가 품목의 weekly_high 시계열 { itemId: series } (표본 없는 품목은 뺌).
  // opts = { items(있으면 isHighValueItem 인 품목만), weeks, types, now }. items 가 없으면 weekly_high 실사에 나온 품목 전부.
  function buildWeeklyHighSeriesByItem(countDocs, opts) {
    opts = opts || {};
    var ids = {};
    var restrict = opts.items != null;
    if (restrict) {
      var m = mapById(opts.items);
      Object.keys(m).forEach(function (k) { if (isHighValueItem(m[k])) ids[k] = 1; });
    } else {
      var types = opts.types === 'all' ? [] : (Array.isArray(opts.types) ? opts.types : ['weekly_high']);
      (Array.isArray(countDocs) ? countDocs : []).forEach(function (d) {
        if (!d || !Array.isArray(d.items) || (types.length && types.indexOf(d.type) < 0)) return;
        d.items.forEach(function (r) { if (r && r.itemId != null && r.itemId !== '') ids[String(r.itemId)] = 1; });
      });
    }
    var out = {};
    Object.keys(ids).forEach(function (id) {
      var s = buildWeeklyErrorSeries(countDocs, id, opts);
      if (s.length) out[id] = s;
    });
    return out;
  }

  // collectStockAlertInputs().weeklyByItem(유형 무관 주별 합) 에 weekly_high 시계열을 얹는다 → 새 객체(입력 불변).
  // 고가 품목의 weekly_high 표본이 trend.weeks 이상이면 그 시계열을 쓴다(주 1회 같은 방식으로 센 값이라 추세 판정에 더 맞다).
  // 표본이 모자라면 예전(ERP 3-3) 시계열을 그대로 둔다 → 월간 실사만 하던 품목의 추세 판정은 바뀌지 않는다.
  function mergeWeeklyHighSeries(weeklyByItem, highByItem, opts) {
    opts = opts || {};
    var N = Math.max(1, Math.floor(normalizeErpSettings(opts.settings).trend.weeks) || 4);
    var out = {};
    var base = isPlainObj(weeklyByItem) ? weeklyByItem : {};
    Object.keys(base).forEach(function (k) { out[k] = cloneJson(base[k]); });
    var hi = isPlainObj(highByItem) ? highByItem : {};
    Object.keys(hi).forEach(function (k) {
      if (Array.isArray(hi[k]) && hi[k].length >= N) out[k] = cloneJson(hi[k]);
    });
    return out;
  }

  // 직전 주간 고가 스팟 실사일. items 의 lastWeeklySpotAt(실사 제출 때 inventory 에 남김 — 일반 직원도 읽을 수 있음)과
  // stockCounts type 'weekly_high' 문서(관리자만 목록 조회 가능, 없으면 생략) 중 가장 최근.
  // 반환 { at(ISO|null), date(KST|null), daysAgo(|null), due(7일 지났거나 미실시면 true), countId }
  function lastWeeklySpotInfo(items, countDocs, now) {
    var tNow = nowMs(now);
    var best = NaN, countId = null;
    var m = mapById(items);
    Object.keys(m).forEach(function (k) {
      var it = m[k];
      if (!it || itemClassOf(it) !== 'high_value') return;
      var t = toMs(it.lastWeeklySpotAt);
      if (isFinite(t) && t <= tNow + DAY_MS && !(t <= best)) { best = t; countId = it.lastWeeklySpotId || it.lastStockCountId || null; }
    });
    (Array.isArray(countDocs) ? countDocs : []).forEach(function (d) {
      if (!d || d.type !== 'weekly_high') return;
      var t = toMs(d.updatedAt || d.createdAt);
      if (isFinite(t) && t <= tNow + DAY_MS && !(t <= best)) { best = t; countId = d.id || null; }
    });
    if (!isFinite(best)) return { at: null, date: null, daysAgo: null, due: true, countId: null };
    var days = Math.floor((Date.parse(kstDateOf(tNow)) - Date.parse(kstDateOf(best))) / DAY_MS);
    return { at: new Date(best).toISOString(), date: kstDateOf(best), daysAgo: days,
      due: days >= WEEKLY_SPOT_INTERVAL_DAYS, countId: countId };
  }

  return {
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    ERP_SETTINGS_DEFAULTS: ERP_SETTINGS_DEFAULTS,
    normalizeErpSettings: normalizeErpSettings,
    isLegacyAutoDeduct: isLegacyAutoDeduct,
    normalizeUnit: normalizeUnit,
    baseUnitOf: baseUnitOf,
    contentOf: contentOf,
    toBase: toBase,
    fromBase: fromBase,
    allowedError: allowedError,
    planConsume: planConsume,
    buildDeductionPlanV2: buildDeductionPlanV2,
    buildRefundPlanV2: buildRefundPlanV2,
    invUnitCost: invUnitCost,
    summarizeOpenUnits: summarizeOpenUnits,
    buildDisposeOpenPlan: buildDisposeOpenPlan,
    kstDateOf: kstDateOf,
    prepAdjustRefOf: prepAdjustRefOf,
    isPrepAdjustLocked: isPrepAdjustLocked,
    buildAdjustPlanV2: buildAdjustPlanV2,
    prepRowNeedBase: prepRowNeedBase,
    aggregatePrepNeeds: aggregatePrepNeeds,
    unitErrorMessage: unitErrorMessage,
    theoretical: theoretical,
    procPriceWon: procPriceWon,
    findRecipeItem: findRecipeItem,
    recipePreview: recipePreview,
    recipeMismatches: recipeMismatches,
    evalSingleGap: evalSingleGap,
    evalTrend: evalTrend,
    evalUnrecorded: evalUnrecorded,
    evalPattern: evalPattern,
    STOCK_COUNT_TYPES: STOCK_COUNT_TYPES,
    stockCountTheory: stockCountTheory,
    stockCountRow: stockCountRow,
    errorBar: errorBar,
    stockCountTypeOf: stockCountTypeOf,
    buildStockCountPlan: buildStockCountPlan,
    STOCK_ALERT_RULES: STOCK_ALERT_RULES,
    STOCK_ALERT_LEVELS: STOCK_ALERT_LEVELS,
    STOCK_ALERT_STATUSES: STOCK_ALERT_STATUSES,
    STOCK_ALERT_DEDUP_MS: STOCK_ALERT_DEDUP_MS,
    isStockAdmin: isStockAdmin,
    stockAlertKey: stockAlertKey,
    stockAlertDocId: stockAlertDocId,
    stockAlertCandidateIds: stockAlertCandidateIds,
    findRecentStockAlert: findRecentStockAlert,
    mergeStockAlert: mergeStockAlert,
    resolveStockAlertUpsert: resolveStockAlertUpsert,
    buildStockAlertsPlan: buildStockAlertsPlan,
    weeklySeriesFromCounts: weeklySeriesFromCounts,
    collectStockAlertInputs: collectStockAlertInputs,
    applyStockAlertAction: applyStockAlertAction,
    summarizeStockAlerts: summarizeStockAlerts,
    isHighValueItem: isHighValueItem,
    resolveStockCountType: resolveStockCountType,
    buildWeeklyErrorSeries: buildWeeklyErrorSeries,
    buildWeeklyHighSeriesByItem: buildWeeklyHighSeriesByItem,
    mergeWeeklyHighSeries: mergeWeeklyHighSeries,
    lastWeeklySpotInfo: lastWeeklySpotInfo,
    toMs: toMs,
    round4: r4
  };
});
