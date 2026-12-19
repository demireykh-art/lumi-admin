/* ===========================================================
   equipment.js — ERP 장비 원가(샷당 원가·소모 팁) 계산 (화면 없음)
   -----------------------------------------------------------
   · 2026-12-19 ERP Phase 1-4 (원장님 승인 12/19)
   · 데이터: erpEquipment/{eqId} — 관리자 계정(isCostAdmin)만 읽고 쓴다.
     ⚠️ equipment/{id} 컬렉션은 홈페이지 장비 소개(공개 읽기)라 별개다. 원가를 거기 넣지 않는다.
   · 스키마: { name, kind, purchasePrice, maintenance, rentalMonthly, totalShots,
              shotCost(계산값), shotCostManual(수동 보정), tip{itemId, usesPerUnit},
              active, updatedAt, updatedBy }
   · 통합앱 staff.html 이 window.ErpEquipment 로, Node 테스트가 require 로 쓴다.
   =========================================================== */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ErpEquipment = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function () {
  'use strict';

  var KINDS = ['laser', 'rft', 'ultrasound', 'other'];
  var KIND_LABELS = { laser: '레이저', rft: 'RF(고주파)', ultrasound: '초음파', other: '기타' };

  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function round2(n) { return Math.round(n * 100) / 100; }

  // 재고 단가 — staff.html _invUnitPrice 와 같은 규칙
  function invUnitPrice(item) {
    if (!item) return 0;
    if (num(item.unitPrice) > 0) return Math.round(num(item.unitPrice));
    var pq = num(item.purchaseQty), pp = num(item.purchasePrice);
    return pq > 0 ? Math.round(pp / pq) : 0;
  }

  // 원/샷 — 수동 보정값 우선, 아니면 (구입가 + 유지보수) / 정격 샷 수. 계산 불가면 null
  function calcShotCost(eq) {
    eq = eq || {};
    var manual = num(eq.shotCostManual);
    if (manual > 0) return manual;
    var shots = num(eq.totalShots);
    if (shots <= 0) return null;
    return round2((num(eq.purchasePrice) + num(eq.maintenance)) / shots);
  }

  function validateEquipment(eq) {
    eq = eq || {};
    var errors = [];
    if (!String(eq.name == null ? '' : eq.name).trim()) errors.push('장비 이름이 필요합니다');
    if (KINDS.indexOf(eq.kind) < 0) errors.push('종류는 ' + KINDS.join('·') + ' 중 하나여야 합니다');
    ['purchasePrice', 'maintenance', 'rentalMonthly', 'totalShots', 'shotCostManual'].forEach(function (k) {
      if (eq[k] == null || eq[k] === '') return;
      var n = Number(eq[k]);
      if (!isFinite(n)) errors.push(k + ' 값이 숫자가 아닙니다');
      else if (n < 0) errors.push(k + ' 값은 음수일 수 없습니다');
    });
    if (!(num(eq.totalShots) > 0) && !(num(eq.shotCostManual) > 0)) {
      errors.push('정격 샷 수 또는 수동 샷당 원가 중 하나는 0보다 커야 합니다');
    }
    if (eq.tip) {
      if (!eq.tip.itemId) errors.push('소모 팁 품목이 선택되지 않았습니다');
      if (!(num(eq.tip.usesPerUnit) > 0)) errors.push('팁 1개당 사용 횟수는 0보다 커야 합니다');
    }
    return { ok: errors.length === 0, errors: errors };
  }

  function equipmentCost(eq, shots) {
    var c = calcShotCost(eq);
    if (c == null) return 0;
    return round2(num(shots) * c);
  }

  function tipCost(tip, invItem, uses) {
    if (!tip) return 0;
    var per = num(tip.usesPerUnit);
    if (per <= 0) return 0;
    return round2((num(uses) / per) * invUnitPrice(invItem));
  }

  function buildEquipmentDoc(input, by, now) {
    input = input || {};
    var tip = null;
    if (input.tip && (input.tip.itemId || input.tip.usesPerUnit)) {
      tip = { itemId: String(input.tip.itemId || ''), usesPerUnit: num(input.tip.usesPerUnit) };
    }
    var eq = {
      name: String(input.name == null ? '' : input.name).trim(),
      kind: input.kind,
      purchasePrice: input.purchasePrice,
      maintenance: input.maintenance,
      rentalMonthly: input.rentalMonthly,
      totalShots: input.totalShots,
      shotCostManual: input.shotCostManual,
      tip: tip
    };
    var v = validateEquipment(eq);
    if (!v.ok) return { ok: false, errors: v.errors, data: null };
    var data = {
      name: eq.name,
      kind: eq.kind,
      purchasePrice: num(eq.purchasePrice),
      maintenance: num(eq.maintenance),
      rentalMonthly: num(eq.rentalMonthly),
      totalShots: num(eq.totalShots),
      shotCost: null,
      shotCostManual: num(eq.shotCostManual),
      tip: tip,
      active: input.active !== false,
      updatedAt: now,
      updatedBy: by || ''
    };
    data.shotCost = calcShotCost(data);
    return { ok: true, errors: [], data: data };
  }

  return {
    KINDS: KINDS,
    KIND_LABELS: KIND_LABELS,
    invUnitPrice: invUnitPrice,
    calcShotCost: calcShotCost,
    validateEquipment: validateEquipment,
    equipmentCost: equipmentCost,
    tipCost: tipCost,
    buildEquipmentDoc: buildEquipmentDoc
  };
});
