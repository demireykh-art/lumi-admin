'use strict';
/**
 * 영수증 OCR 파서 · 줄 복원 순수 함수 (firebase-admin 의존 없음).
 *
 * functions/index.js 의 ocrReceipt(식사 영수증) · ocrDailySales(표 OCR)에서 require 한다.
 * 단위 테스트(test/receipt/receipt-parser.test.mjs)가 이 파일을 직접 불러 검증한다.
 */

// "14,800원" / "-2,700" 같은 토큰에서 정수 금액을 뽑는다. 실패하면 null.
/**
 * 한 줄에서 금액 토큰을 순서대로 뽑는다.
 *
 * 주의 두 가지:
 *  · 공백을 먼저 지우면 "2,900 1 2,900"(단가·수량·금액) 이 하나의 거대한
 *    수로 뭉친다. 그래서 원문에서 토큰 단위로 뽑는다.
 *  · 반대로 OCR 이 천 단위 콤마 뒤를 띄워 "2, 900" 으로 읽는 일이 잦다.
 *    이때 그냥 쪼개면 900 이 금액이 되어버리므로, 콤마(+선택적 공백)로
 *    이어지는 3자리 묶음은 하나의 수로 합친다.
 */
function moneyTokens(line) {
  // ① 천 단위 구분자로 이어진 3자리 묶음  ② 그 외 연속 숫자
  // 구분자는 콤마뿐 아니라 마침표·아포스트로피까지 받는다. 감열지 영수증은
  // 콤마가 흐려 OCR 이 "2.900" / "2'900" / "2, 900" 으로 읽는 일이 잦은데,
  // 원화는 소수점을 쓰지 않으므로 전부 천 단위로 봐도 안전하다.
  const re = /-?\d{1,3}(?:[,.'，·]\s?\d{3})+|-?\d+/g;
  return String(line || '').match(re) || [];
}

function tokenToWon(tok) {
  const n = parseInt(String(tok).replace(/[^\d-]/g, ''), 10);
  return Number.isFinite(n) ? n : null;
}

function parseWon(token) {
  const tokens = moneyTokens(token);
  if (!tokens.length) return null;
  // 영수증 금액은 오른쪽 정렬이라 마지막 토큰이 우리가 찾는 값이다.
  return tokenToWon(tokens[tokens.length - 1]);
}

/**
 * 라벨 줄에서 금액을 찾는다. {value, distance} 또는 null.
 *
 * 종이 영수증은 라벨이 왼쪽, 금액이 오른쪽에 정렬돼 있어 Vision 이
 * 라벨 묶음과 금액 묶음을 따로 읽어내는 일이 있다.
 *   청구금액: / 받은금액: / 거스름돈: / 2,900 / 2,900 / 0
 * 그래서 뒤쪽 줄까지 훑되, 몇 줄 떨어져서 찾았는지(distance)를 함께 돌려
 * 호출부가 확신도를 낮출 수 있게 한다.
 */
/**
 * Vision 응답의 글자 좌표로 "실제 인쇄된 줄"을 복원한다.
 *
 * fullTextAnnotation.text 는 Vision 이 판단한 읽기 순서를 줄바꿈으로 이어붙인
 * 것이라, 사진이 기울거나 표 간격이 넓으면 한 줄이 쪼개지거나 서로 다른 줄이
 * 붙는다. 지금까지 겪은 오류가 대부분 여기서 나왔다.
 *   · 표 머리글과 품명이 한 줄로 붙음  → 품명이 통째로 사라짐
 *   · 수량과 금액이 다른 줄로 쪼개짐   → 이름이 수량과 짝지어짐
 *   · 라벨 열과 금액 열이 따로 읽힘    → 엉뚱한 금액과 짝지어짐
 *
 * 단어마다 붙어 있는 boundingBox 를 쓰면 이런 건 생기지 않는다.
 *   1) 모든 단어의 중심 좌표를 모으고
 *   2) 사진 기울기(기울어진 영수증)를 최소제곱으로 추정해 보정한 뒤
 *   3) 보정된 y 로 같은 줄을 묶고, 줄 안에서는 x 순으로 이어 붙인다.
 * Vision 호출은 그대로라 추가 비용이 없다.
 */
function _extractLayoutWords(fullTextAnnotation) {
  const words = [];
  const pages = (fullTextAnnotation && fullTextAnnotation.pages) || [];
  for (const page of pages) {
    for (const block of page.blocks || []) {
      for (const para of block.paragraphs || []) {
        for (const word of para.words || []) {
          const text = (word.symbols || []).map((sym) => sym.text || '').join('');
          const verts = (word.boundingBox && (word.boundingBox.vertices ||
            word.boundingBox.normalizedVertices)) || [];
          if (!text || verts.length < 4) continue;
          const xs = verts.map((v) => v.x || 0);
          const ys = verts.map((v) => v.y || 0);
          // 글상자의 윗변(vertices[0]→[1])이 글자가 놓인 방향이다.
          // 기울여 찍은 사진은 이 변도 같이 기울어 있으므로 여기서 각도를 얻는다.
          const dx = (verts[1].x || 0) - (verts[0].x || 0);
          const dy = (verts[1].y || 0) - (verts[0].y || 0);
          words.push({
            text,
            x: (Math.min(...xs) + Math.max(...xs)) / 2,
            x1: Math.max(...xs),   // 오른쪽 끝 — 표 파서가 열을 맞출 때 쓴다
            y: (Math.min(...ys) + Math.max(...ys)) / 2,
            h: Math.max(...ys) - Math.min(...ys),
            w: Math.max(...xs) - Math.min(...xs),
            slope: Math.abs(dx) > 4 ? dy / dx : null,
          });
        }
      }
    }
  }
  return words;
}

// 단어 상자들의 기울기 중앙값 — 글자가 놓인 각도(사진 실측).
function _medianWordSlope(words) {
  const slopes = words
    .filter((w) => w.slope !== null && w.w >= 8 && Math.abs(w.slope) <= 1)
    .map((w) => w.slope)
    .sort((a, b) => a - b);
  let slope = slopes.length ? slopes[Math.floor(slopes.length / 2)] : 0;
  if (!Number.isFinite(slope)) slope = 0;
  return slope;
}

function _layoutTolerance(words) {
  const heights = words.map((w) => w.h).filter((h) => h > 0).sort((a, b) => a - b);
  const medianH = heights.length ? heights[Math.floor(heights.length / 2)] : 10;
  return Math.max(medianH * 0.6, 4);
}

/**
 * 기울기 slope 로 보정한 y(ry = y − slope·x) 순으로 같은 줄을 묶는다.
 * (기존 방식 그대로 — 표 OCR 호환을 위해 남겨 둔 경로)
 */
function _clusterRowsBySlope(words, slope, tol) {
  const sorted = words
    .map((w) => ({w, ry: w.y - slope * w.x}))
    .sort((a, b) => a.ry - b.ry);
  const rows = [];
  let cur = [];
  let base = null;
  for (const item of sorted) {
    const w = item.w;
    if (base === null || Math.abs(item.ry - base) <= tol) {
      cur.push(w);
      base = base === null ? item.ry : (base * (cur.length - 1) + item.ry) / cur.length;
    } else {
      rows.push(cur);
      cur = [w];
      base = item.ry;
    }
  }
  if (cur.length) rows.push(cur);
  return rows.map((row) => row.sort((a, b) => a.x - b.x)).filter((row) => row.length);
}

/**
 * 기존 줄 복원 (전역 기울기 하나) — 표 OCR(ocrDailySales) 전용.
 * 표 OCR 은 이 동작을 그대로 써야 하므로 건드리지 않는다.
 */
function layoutWordRowsClassic(fullTextAnnotation) {
  const words = _extractLayoutWords(fullTextAnnotation);
  if (words.length < 2) return null;

  // 기울기 보정 — 단어 상자들의 기울기 중앙값을 빼서 수평으로 편다.
  // 단어 전체를 회귀하면 표 배치(왼쪽 라벨·오른쪽 금액)에 끌려가 값이 틀어지므로
  // 배치와 무관한 "글자가 놓인 각도"를 쓴다.
  const slope = _medianWordSlope(words);
  const tol = _layoutTolerance(words);
  return _clusterRowsBySlope(words, slope, tol);
}

// 총액 라벨 · 번호 문맥(승인번호·카드번호 등) — 줄 복원의 의미 검사용.
const RECEIPT_TOTAL_LABEL_RE = /결\s*제\s*금\s*액|청\s*구\s*금\s*액|승\s*인\s*금\s*액|받을\s*금\s*액|총\s*구\s*매\s*액|판\s*매\s*총\s*액|합\s*계|신\s*용\s*카\s*드|체\s*크\s*카\s*드|총\s*주\s*문\s*금\s*액|주\s*문\s*금\s*액|총\s*금\s*액|금\s*액\s*[:：]?$/;
const RECEIPT_NUMBER_CONTEXT_RE = /승\s*인\s*번\s*호|카\s*드\s*번\s*호|사\s*업\s*자|등\s*록\s*번\s*호|전\s*화|TEL|(?<![A-Za-z])NO\s*[:：]|할\s*부|가\s*맹\s*점|바\s*코\s*드/i;

function _rowText(row) {
  return row.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * 줄 묶음이 의미적으로 말이 되는지 점수화한다(낮을수록 좋음).
 *  · 총액 라벨과 번호 문맥(승인번호·카드번호…)이 한 줄에 섞이면 큰 벌점
 *    — CU 영수증에서 "결제금액: 승인번호: 06636298" 이 된 경우.
 *  · 총액 라벨 줄에 선행 0 · 구분자 없는 5자리 이상 번호가 붙어도 큰 벌점.
 *  · 총액 라벨만 있고 금액 표기가 없는 줄은 작은 벌점.
 */
function _rowsSemanticScore(rows) {
  let hard = 0;
  let soft = 0;
  for (const row of rows) {
    const text = _rowText(row);
    const hasTotal = RECEIPT_TOTAL_LABEL_RE.test(text);
    const hasNumCtx = RECEIPT_NUMBER_CONTEXT_RE.test(text);
    if (hasTotal && hasNumCtx) { hard += 1; continue; }
    if (!hasTotal) continue;
    if (!isMoneyLikeLine(text)) soft += 1;
    const badTok = moneyTokens(text).some((tok) =>
      /^0\d+/.test(tok) || (!/[,.'，·]/.test(tok) && /^\d{5,}$/.test(tok)));
    if (badTok) hard += 1;
  }
  return hard * 100000 + soft * 1000;
}

/**
 * 보조 방어 — 그래도 한 줄에 총액 라벨과 번호 문맥이 섞여 있으면 그 단어부터
 * 뒤쪽을 별도 줄로 나눈다. ("결제금액: 승인번호: 06636298" → 둘로 분리)
 */
function _splitMixedLabelRows(rows, slope) {
  const out = [];
  for (const row of rows) {
    const hasTotal = row.some((w) => RECEIPT_TOTAL_LABEL_RE.test(w.text));
    const hasNum = row.some((w) => RECEIPT_NUMBER_CONTEXT_RE.test(w.text));
    if (!(hasTotal && hasNum)) { out.push(row); continue; }
    const cut = row.findIndex((w) => RECEIPT_NUMBER_CONTEXT_RE.test(w.text));
    if (cut <= 0 || cut >= row.length) { out.push(row); continue; }
    out.push(row.slice(0, cut));
    out.push(row.slice(cut));
  }
  // 나눈 줄의 순서를 다시 잡는다 (줄 평균 y 기준)
  return out.sort((a, b) => {
    const ya = a.reduce((s, w) => s + (w.y - slope * w.x), 0) / a.length;
    const yb = b.reduce((s, w) => s + (w.y - slope * w.x), 0) / b.length;
    return ya - yb;
  });
}

/**
 * Vision 응답의 글자 좌표로 "실제 인쇄된 줄"을 복원한다 (영수증 경로).
 *
 * 기존(전역 기울기 하나) 방식은 사진 원근·종이 휨으로 줄마다 기울기가 다른
 * 영수증에서 서로 다른 줄을 한 줄로 합쳐 버린다. 실제 사례(CU 영수증):
 *   왼쪽 "결제금액:"(y≈1584) 과 오른쪽 윗줄 "승인번호:"(1570)·"06636298"(1588) 이
 *   한 줄로 묶여 총액이 6,636,298원으로 읽혔다.
 *
 * 그래서 단어 상자 기울기(실측)를 기준으로 ±LOCAL_SKEW 범위의 기울기 후보를
 * 훑어, 의미 규칙(총액 라벨과 번호 문맥이 섞이지 않는지)에 가장 잘 맞는 기울기를 고른다.
 * (국소 기울기 보정 — 줄마다 다른 기울기에 대응)
 */
function layoutWordRows(fullTextAnnotation) {
  const words = _extractLayoutWords(fullTextAnnotation);
  if (words.length < 2) return null;
  const tol = _layoutTolerance(words);
  const baseSlope = _medianWordSlope(words);

  const MAX_DELTA = 0.05;   // 사진 실측 자간 기울기 흔들림(≈0.01~0.04)의 여유
  const STEP = 0.005;
  let best = null;
  for (let d = -MAX_DELTA; d <= MAX_DELTA + 1e-9; d += STEP) {
    const slope = baseSlope + d;
    if (Math.abs(slope) > 0.5) continue;
    const rows = _clusterRowsBySlope(words, slope, tol);
    const score = _rowsSemanticScore(rows) + Math.abs(d) * 100 + Math.abs(d);
    if (!best || score < best.score) {
      best = {score, slope, rows};
    }
  }
  const rows = _splitMixedLabelRows(best.rows, best.slope);
  return rows.filter((row) => row.length);
}

/**
 * Vision 응답의 글자 좌표로 "실제 인쇄된 줄"을 복원한다. (문자열 버전)
 * 표 파서는 열 좌표가 필요해서 layoutWordRows() 를 직접 쓴다.
 */
function layoutLines(fullTextAnnotation) {
  const rows = layoutWordRows(fullTextAnnotation);
  if (!rows) return null;
  return rows
    .map((row) => row.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

// 금액만 적힌 줄인지 (라벨 없이 숫자만 있는 오른쪽 컬럼).
// "원"이 줄 안에 여러 번 나올 수 있다 — 배민은 할인 전/후 금액을 한 줄에
// 나란히 찍는다: "17,800원 11,700원" (앞은 취소선, 뒤가 실제 결제금액).
function isAmountOnlyLine(line) {
  const s = String(line || '');
  return /^[^\d]{0,2}(?:[\d,.'，·\s]|원|-)+$/.test(s) && /\d/.test(s);
}

/**
 * @param {string} prefer 같은 줄에 숫자가 여럿일 때 어느 것을 쓸지
 *   'last'  총액용. 오른쪽 정렬이라 맨 오른쪽이 최종 금액이다.
 *           배민 "총 결제금액  35,900원  29,880원" → 할인 후 29,880.
 *   'first' 항목용. 값 뒤에 홍보 문구가 붙는 줄이 있다.
 *           배민 "배달팁 0원! 배민클럽 6,020원 할인" → 배달팁은 0.
 */
/**
 * 금액이 확실한 줄인지 — 천 단위 구분자가 있거나 "원"이 붙어 있는 줄.
 * 주문번호(222)·수량(1)처럼 맨숫자만 있는 줄과 구분하기 위한 기준이다.
 */
function isMoneyLikeLine(line) {
  return /[,.'，·]\s?\d{3}|원/.test(String(line || ''));
}

// 단일 식사 영수증의 총액 상한.
// guessTotalByRepetition · guessSingleCommaAmount 와 같은 값이며,
// 라벨 경로(결제금액·총구매액·신용카드…)에도 똑같이 적용한다.
const MAX_TOTAL_WON = 1000000;

// 총액 후보 전용 번호 문맥 제외 — 품목 파서와 공용인 RECEIPT_EXCLUDE 는 건드리지 않는다.
// (승인번호·카드번호·사업자번호·전화번호·할부·가맹점·바코드를 총액으로 읽지 않는다)
const TOTAL_CONTEXT_EXCLUDE = [
  /승\s*인\s*번\s*호/, /카\s*드\s*번\s*호/, /사\s*업\s*자/, /등\s*록\s*번\s*호/,
  /전\s*화/, /TEL/i, /(?<![A-Za-z])NO\s*[:：]?/i, /할\s*부/, /가\s*맹\s*점/, /바\s*코\s*드/,
];

function isNumberContextLine(line) {
  return TOTAL_CONTEXT_EXCLUDE.some((re) => re.test(String(line || '')));
}

/**
 * 총액 후보로 볼 수 있는 금액 토큰만 골라낸다(같은 줄 분기에도 적용).
 *  · 바로 앞 문맥이 번호 항목이면 버린다 — "결제금액: 승인번호: 06636298" 의 06636298
 *  · 선행 0으로 시작하는 번호(06636298)는 버린다
 *  · 구분자(콤마·점)도 "원" 표기도 없는 5자리 이상 맨숫자는 버린다
 *  · 정상 금액(5,500 · 2,900원 · 2,900)은 그대로 통과한다
 */
function totalLineTokens(line) {
  const s = String(line || '');
  const re = /-?\d{1,3}(?:[,.'，·]\s?\d{3})+|-?\d+/g;
  const out = [];
  let m;
  while ((m = re.exec(s)) !== null) {
    const tok = m[0];
    const before = s.slice(0, m.index);
    const after = s.slice(m.index + tok.length);
    if (/(승\s*인\s*번\s*호|카\s*드\s*번\s*호|사\s*업\s*자|등\s*록\s*번\s*호|전\s*화|TEL|(?<![A-Za-z])NO|할\s*부|가\s*맹\s*점|바\s*코\s*드)\s*[:：]?\s*$/i.test(before)) continue;
    if (/^0\d+/.test(tok)) continue;
    const hasSep = /[,.'，·]/.test(tok);
    const hasWon = /^\s*원/.test(after);
    const digits = tok.replace(/[^\d]/g, '');
    if (!hasSep && !hasWon && digits.length >= 5) continue;
    out.push(tok);
  }
  return out;
}

function amountFromLine(line, {strict, prefer}) {
  if (!isAmountOnlyLine(line)) return null;
  if (isNumberContextLine(line)) return null;
  if (strict && !isMoneyLikeLine(line)) return null;
  const toks = totalLineTokens(line);
  if (!toks.length) return null;
  return tokenToWon(prefer === 'first' ? toks[0] : toks[toks.length - 1]);
}

/**
 * 라벨 줄 주변에서 금액을 찾는다.
 *
 * 기울어져 찍은 사진은 Vision 이 줄 순서를 뒤섞어 읽는다. 실제 예:
 *   [주문(대기)번호] / 주문내역 / 상품명 / 222 / [포장](ICE)카페라떼 /
 *   총주문금액 / [포장하기] / 수량 / 구분 / 1 / 신규 / 2,900원 / 2026-08-19
 * "총주문금액" 바로 앞줄이 주문번호 222, 뒷줄이 수량 1 이라 가까운 순서로만
 * 찾으면 엉뚱한 수를 집는다. 그래서 두 번에 나눠 훑는다.
 *   1차 — 구분자나 "원"이 붙어 금액이 확실한 줄만
 *   2차 — 그래도 없으면 맨숫자 줄까지 허용
 */
function amountNear(lines, idx, {prefer = 'last', maxAhead = 8, maxBack = 4, min = null, max = null,
  strictOnly = false} = {}) {
  const okValue = (v) => v !== null && (min === null || v >= min) && (max === null || v <= max);

  // 같은 줄에 있으면 그게 답 — 단, 번호 문맥·선행 0·구분자 없는 5자리↑ 숫자는 거른다
  // (승인번호가 라벨과 한 줄로 합쳐진 경우: "결제금액: 승인번호: 06636298")
  const ownLine = String(lines[idx] || '');
  const ownTokens = totalLineTokens(ownLine);
  if (ownTokens.length) {
    // strictOnly 1차 패스에서도 돈 표기(구분자·원) 또는 4자리 이하 금액만 통과
    const passesStrict = isMoneyLikeLine(ownLine) ||
      ownTokens.every((t) => t.replace(/[^\d]/g, '').length <= 4);
    if (!strictOnly || passesStrict) {
      const tok = prefer === 'first' ? ownTokens[0] : ownTokens[ownTokens.length - 1];
      const v = tokenToWon(tok);
      if (okValue(v)) return {value: v, distance: 0};
    }
  }

  // 금액 줄이 연달아 나오면 하나만 보고 끝내지 않는다.
  //   배민 세로 배치 : 제금액 / 17,800원 / 11,700원   → 뒤(할인 후)가 정답
  //   POS 컬럼 배치  : 청구금액·받은금액·거스름돈 / 2,900 / 2,900 / 0
  //                    → 0 은 하한선에서 걸러지고 2,900 이 남는다
  // 그래서 연속 구간을 모아 prefer 에 따라 앞/뒤를 고른다.
  const runFrom = (start, step) => {
    let k = start;
    const vals = [];
    while (k >= 0 && k < lines.length && Math.abs(k - idx) <= (step > 0 ? maxAhead : maxBack)) {
      if (!isAmountOnlyLine(lines[k]) || isNumberContextLine(lines[k])) break;
      const v = amountFromLine(lines[k], {strict: false, prefer});
      if (okValue(v)) vals.push({v, k});
      k += step;
    }
    return vals;
  };

  for (const strict of (strictOnly ? [true] : [true, false])) {
    // 아래쪽 먼저 (라벨 다음에 금액이 오는 일반적인 배치)
    const fwdEnd = Math.min(idx + maxAhead, lines.length - 1);
    for (let k = idx + 1; k <= fwdEnd; k++) {
      if (isNumberContextLine(lines[k])) continue;   // 옆 줄의 승인번호·카드번호 줄은 건너뛴다
      const v = amountFromLine(lines[k], {strict, prefer});
      if (!okValue(v)) continue;
      const run = runFrom(k, 1);
      const hit = (prefer === 'first' || !run.length) ? {v, k} : run[run.length - 1];
      return {value: hit.v, distance: hit.k - idx};
    }
    // 그다음 위쪽 (CU 처럼 "결제금액:" 라벨이 값보다 아래 찍히는 형식)
    const backEnd = Math.max(idx - maxBack, 0);
    for (let k = idx - 1; k >= backEnd; k--) {
      if (isNumberContextLine(lines[k])) continue;
      const v = amountFromLine(lines[k], {strict, prefer});
      if (okValue(v)) return {value: v, distance: idx - k};
    }
  }
  return null;
}

// 식사 영수증의 총액으로 볼 수 있는 최소 금액.
// 이보다 작으면 수량(1)·거스름돈(0)·개수 같은 다른 숫자를 집은 것이다.
const MIN_TOTAL_WON = 100;

// 품목 줄에서 걸러낼 것들 — 총액·세액·매장정보·기기번호·카드승인 등
const ITEM_SKIP = [
  /결\s*제/, /청\s*구/, /승\s*인/, /합\s*계/, /소\s*계/, /총\s*구\s*매/, /총\s*액/,
  /총\s*주\s*문/, /카\s*드/, /현\s*금/, /물품\s*가액/,
  /금\s*액/,                       // "금액" 표 머리글·"청구금액" 등
  /가\s*격/,                       // 배민 "· 가격: (11,000원)" 단가 줄
  /배달\s*팁|배달\s*비|배달\s*료|배달\s*요금/,   // 배달비는 품목이 아니다
  /주문\s*상세|주문\s*메뉴|결제\s*정보|배달\s*정보/,  // 배달앱 화면의 제목·탭
  /\d{1,2}\s*:\s*\d{2}/,           // 휴대폰 상태바의 시각("4:23")·영수증 시각
  /^\s*(신규|기존|추가|증정|취소|반품)\s*$/,   // POS 구분 칸 값만 있는 줄
  /영수증/, /사업자/, /등록번호/, /주\s*소/, /성\s*명/, /전\s*화/, /일\s*자/,
  /TEL/i, /POS/i, /KIOSK/i, /키오스크/, /가맹점/, /\bNO\b\s*[:：]?/i,
  /할부/, /담당/, /객층/, /품\s*명/, /상\s*품\s*명/, /주문\s*내역/, /번\s*호/,
  /교환|환불|방문|점포|면세 품목/,
];

// 품목 금액 후보 — 구분자 없는 큰 수는 금액이 아니라 번호다.
// (KIOSK NO 280503, 가맹점NO 0141047670, 승인번호 21257325 …)
function itemAmountTokens(line) {
  return moneyTokens(line).filter((tok) => {
    const n = tokenToWon(tok);
    if (n === null) return false;
    return /[,.'，·]/.test(tok) || Math.abs(n) < 10000;
  });
}

function cleanItemName(raw) {
  // 이름 뒤에 남은 단가·수량을 떼어낸다. 공백으로 끊긴 순수 숫자만 지우므로
  // "햇반작은공기130g" 처럼 이름에 붙은 숫자는 살아남는다.
  return String(raw || '')
    // POS 구분 칸 값 — "[포장](ICE)카페라떼 1 신규" 의 "1 신규"
    .replace(/\s+\d*\s*(신규|기존|추가|증정|취소|반품)\s*$/, '')
    .replace(/(\s+-?\d[\d,.'，·]*\s*원?)+\s*$/, '')
    .replace(/^[*\-•·\s]+/, '')
    .replace(/[\s:：]+$/, '')
    .trim();
}

/**
 * 영수증에서 "품목 이름 + 금액"을 뽑는다. 직원에게 무엇을 샀는지 보여주기 위한
 * 것이라, 확실한 줄만 담고 애매하면 아예 넣지 않는다.
 *
 * 대응하는 배치
 *   한 줄형   : "햇반작은공기130g   1   2,000"   (품명·수량·금액)
 *              "카페라떼(ICE) 2,900 1 2,900"    (품명·단가·수량·금액)
 *   품명/금액 : "[포장]바닐라라떼(ICE)" / "3,300 1 3,300"
 *   묶음형    : 품명이 먼저 몰려 나오고 금액이 뒤에 몰려 나오는 형태
 *              "아메리카노(ICE)" / "-1회용컵" / "1,800 1 1,800" / "0 1 0"
 *              → 순서대로 짝지어 준다.
 *
 * 배달앱 주문내역처럼 품목당 금액이 없는 형식은 걸러져 빈 배열이 된다.
 */
function extractItems(lines) {
  const items = [];
  const skip = (line) =>
    RECEIPT_EXCLUDE.some((re) => re.test(line)) || ITEM_SKIP.some((re) => re.test(line));
  const push = (rawName, amount) => {
    const name = cleanItemName(rawName);
    // 글자 두 자 이상이어야 품목으로 본다 — "부"·"세" 같은 조각을 걸러낸다
    if (!name || (name.match(/[가-힣A-Za-z]/g) || []).length < 2) return;
    if (amount === null || amount < MIN_TOTAL_WON) return;
    items.push({name: name.slice(0, 40), amount});
  };
  // 줄 끝에 붙은 금액 — 영수증 금액은 오른쪽 정렬이라 여기 온다.
  // 뒤에 글자가 더 있으면 금액이 아니다("컴포즈커피 1809호점"의 1809,
  // "-1회용컵"의 -1).
  const trailingAmount = (line) => {
    const toks = itemAmountTokens(line);
    if (!toks.length) return null;
    const last = toks[toks.length - 1];
    const at = line.lastIndexOf(last);
    if (!/^\s*원?\s*$/.test(line.slice(at + last.length))) return null;
    return {name: line.slice(0, at), value: tokenToWon(last)};
  };
  // 품명만 적힌 줄인지 (줄 끝에 금액이 없고 글자가 있는 줄)
  const isNameOnly = (line) =>
    !skip(line) && !isAmountOnlyLine(line) &&
    !trailingAmount(line) && /[가-힣A-Za-z]/.test(line);

  // 품목 구역은 소계·세액·청구금액 같은 정산 줄에서 끝난다. 그 아래를 계속
  // 훑으면 "부 6,910"(부가세) · "액액돈 7,600"(청구/받은금액/거스름돈이 뭉개진
  // 것) 같은 조각이 품목으로 잡힌다.
  // 안내 문구에도 "결제카드 지참" 처럼 같은 낱말이 나오므로, 정산 줄에만
  // 쓰이는 표현으로 좁혀서 경계를 잡는다.
  const end = (() => {
    for (let k = 0; k < lines.length; k++) {
      if (/소\s*계|총\s*구\s*매|합\s*계|물품\s*가액|부\s*가\s*세\s*[:：]|청\s*구\s*금\s*액|받은\s*금액|거스름|메뉴\s*금액|총\s*결제/.test(lines[k])) {
        return k;
      }
    }
    return lines.length;
  })();

  // 배달앱은 금액 뒤에 개수를 붙인다("44,000원 4개"). 품목을 볼 때만 떼어낸다.
  const stripQty = (line) => String(line).replace(/\s*\d+\s*개\s*$/, '').trim();

  // 표 머리글 낱말만 떼어낸다. "청구금액"·"총주문금액" 처럼 다른 글자에 붙은
  // "금액" 은 건드리지 않아야 총액 라벨이 품목으로 새지 않는다.
  const stripHeaderWords = (line) => String(line)
    .replace(/(?<![가-힣])(주문내역|상품명|품명|단가|수량|구분|금액)(?![가-힣])/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const looksHeader = (line) =>
    /(품\s*명|상\s*품\s*명|주문\s*내역)/.test(line) &&
    /(수\s*량|단\s*가|금\s*액|구\s*분)/.test(line);
  const hasName = (t) => (String(t).match(/[가-힣A-Za-z]/g) || []).length >= 2;

  // 표 머리글 줄부터가 품목 구역이다. 그 위(매장명 "컴포즈커피 1809호점",
  // 주문번호, 사업자 정보)를 품목으로 잡던 문제가 이걸로 사라진다.
  // 머리글만 있는 줄이면 그 다음 줄부터, 상품명이 붙어 읽혔으면 그 줄부터.
  let start = 0;
  for (let k = 0; k < end; k++) {
    if (!looksHeader(lines[k])) continue;
    start = hasName(stripHeaderWords(stripQty(lines[k]))) ? k : k + 1;
  }

  // 머리글이 상품명과 한 줄로 붙어 읽히면(구겨진 영수증에서 자주 난다)
  // 머리글 낱말만 떼고 나머지를 품목 줄로 쓴다.
  const prep = (raw) => {
    const line = stripQty(raw);
    return looksHeader(line) ? stripHeaderWords(line) : line;
  };

  let i = start;
  while (i < end && items.length < 20) {
    const line = prep(lines[i]);
    if (skip(line) || isAmountOnlyLine(line)) { i++; continue; }


    const ta = trailingAmount(line);
    if (ta) { push(ta.name, ta.value); i++; continue; }   // 한 줄형

    // 품명 묶음 → 뒤따르는 금액 묶음과 짝짓는다
    const names = [];
    let j = i;
    while (j < end && isNameOnly(prep(lines[j]))) { names.push(prep(lines[j])); j++; }
    // 품명과 금액 사이에 걸러야 할 줄이 끼기도 한다
    //   앙버터 호두과자 20알 / · 가격: (11,000원) / 44,000원 4개
    // 그런 줄은 건너뛰고 금액을 찾되, 너무 멀리 가지 않도록 3줄까지만 넘긴다.
    let hopped = 0;
    while (j < end && hopped < 3 && skip(prep(lines[j])) && !isAmountOnlyLine(prep(lines[j]))) {
      j++;
      hopped++;
    }
    const amounts = [];
    while (j < end && isAmountOnlyLine(prep(lines[j]))) {
      const t = itemAmountTokens(prep(lines[j]));
      amounts.push(t.length ? tokenToWon(t[t.length - 1]) : null);
      j++;
    }
    if (names.length && amounts.length) {
      // 금액 줄이 품명보다 많으면 한 품목이 단가·수량·금액으로 여러 줄에
      // 걸쳐 읽힌 것이다. 품목 수만큼 등분해 각 묶음의 마지막(=금액)을 쓴다.
      //   품명 1개 / 금액 "1","2,700"  → 2,700
      //   품명 2개 / 금액 1,800·0      → 각각 1,800·0
      const n = names.length;
      const per = Math.floor(amounts.length / n);
      if (per >= 1 && per * n === amounts.length) {
        for (let k = 0; k < n; k++) {
          const chunk = amounts.slice(k * per, (k + 1) * per).filter((v) => v !== null);
          push(names[k], chunk.length ? chunk[chunk.length - 1] : null);
        }
      } else {
        // 이름이 금액보다 많으면 금액에 가까운 뒤쪽부터 맞춘다.
        // 앞쪽에는 "[포장하기]" 같은 안내가 섞여 들어오기 쉽다.
        const m = Math.min(n, amounts.length);
        const offset = n - m;
        for (let k = 0; k < m; k++) push(names[offset + k], amounts[k]);
      }
      i = j;
    } else {
      i += Math.max(names.length, 1);
    }
  }
  return items;
}

/**
 * 라벨을 못 찾고 반복도 없을 때의 마지막 추정 —
 * 영수증 전체에서 천 단위 구분자가 붙은 금액이 딱 하나뿐이면 그게 총액이다.
 *
 * 주문번호표처럼 항목이 하나뿐인 간이 영수증이 여기 해당한다.
 *   [포장](ICE)카페라떼 / 2,900 원 / 총주문금액
 * 수량·주문번호·날짜는 구분자가 없으므로 자연히 걸러진다.
 */
function guessSingleCommaAmount(lines) {
  const found = new Set();
  for (const line of lines) {
    if (RECEIPT_EXCLUDE.some((re) => re.test(line))) continue;
    if (isNumberContextLine(line)) continue;
    for (const tok of moneyTokens(line)) {
      if (!/[,.'，·]/.test(tok)) continue;
      const n = tokenToWon(tok);
      if (n === null || n < MIN_TOTAL_WON || n > MAX_TOTAL_WON) continue;
      found.add(n);
    }
  }
  return found.size === 1 ? [...found][0] : null;
}

// 금액을 읽어서는 안 되는 줄 — 세부 내역·세액·거스름돈 등
// (예: "부가세 과세물품가액 2,636" 을 결제금액으로 오인하면 안 된다)
const RECEIPT_EXCLUDE = [
  /부\s*가\s*세/, /과\s*세/, /면\s*세/, /공급\s*가/, /봉사료/,
  /거스름/, /받은\s*금액/, /잔액/, /포인트/, /적립/, /마일리지/,
  /할인/, /쿠폰/, /단가/, /수량/,
];

/**
 * 라벨을 하나도 못 찾았을 때의 추정 — 같은 금액이 3번 이상 반복되면 그게 총액.
 *
 * POS 종이 영수증은 같은 값이 단가·금액·청구금액·카드승인액에 반복 인쇄된다.
 * (예: 카페라떼 2,900 → 단가/금액/청구금액/신용카드 에 각각 2,900)
 * 세액·거스름돈·받은금액 줄은 제외하고 센다. 확신이 낮으므로 호출부에서
 * confidence:'low' 로 표시해 사람이 반드시 확인하게 한다.
 */
function guessTotalByRepetition(lines) {
  const counts = new Map();
  for (const line of lines) {
    if (RECEIPT_EXCLUDE.some((re) => re.test(line))) continue;
    if (isNumberContextLine(line)) continue;
    for (const tok of moneyTokens(line)) {
      const n = tokenToWon(tok);
      // 식대로 볼 수 있는 범위만 — 전화번호·사업자번호·승인번호 배제
      if (n === null || n < 500 || n > MAX_TOTAL_WON) continue;
      if (/^0\d+/.test(tok)) continue;                // 선행 0 번호
      if (!/[,，]/.test(tok) && n >= 10000) continue;  // 콤마 없는 큰 수는 번호일 확률이 높다
      counts.set(n, (counts.get(n) || 0) + 1);
    }
  }
  // 같은 횟수라면 큰 금액을 택한다 — 총액이 항목 금액보다 작을 수 없다
  let best = null;
  let bestCount = 0;
  counts.forEach((c, n) => {
    if (c > bestCount || (c === bestCount && n > (best || 0))) {
      best = n;
      bestCount = c;
    }
  });
  return bestCount >= 3 ? best : null;
}

/**
 * 영수증 텍스트에서 음식/배달비/결제금액을 뽑는다.
 *
 * 1) 배달앱(배민 등) — 메뉴금액 / 배달팁 / 할인 / 결제금액
 *    예: 메뉴 14,500 + 배달팁 3,400 − 할인 4,400 = 결제 13,500
 *    결제금액이 실제로 나간 돈이므로 이를 기준으로 삼고
 *    배달비 = 결제금액 − 메뉴금액 으로 역산한다(할인이 반영된 실질 배달비).
 *    그래야 음식+배달 합계가 항상 결제금액과 일치한다.
 *
 * 2) POS 종이 영수증 — 합계 / 청구금액 / 신용카드 / 승인금액
 *    배달비 개념이 없으므로 전액을 음식값으로 잡는다.
 *
 * 3) 라벨을 못 찾으면 반복 금액으로 추정하고 confidence:'low' 로 알린다.
 */
function parseReceiptText(text, layoutRows) {
  // 좌표로 복원한 줄이 있으면 그걸 쓴다 (Vision 의 읽기 순서보다 정확하다)
  const lines = (Array.isArray(layoutRows) && layoutRows.length ? layoutRows
    : String(text || '').split(/\r?\n/))
    .map((s) => String(s).trim())
    .filter(Boolean);

  // 라벨에서 몇 줄 떨어진 금액을 끌어다 쓴 적이 있으면 확신도를 낮춘다
  let farMatch = false;
  let matchedLabel = null;
  let confidence = 'high';
  const warnings = [];

  // 위에서부터 첫 매치 — 메뉴금액·배달팁·할인처럼 상단에 한 번 나오는 항목용
  const pick = (patterns) => {
    for (const re of patterns) {
      for (let i = 0; i < lines.length; i++) {
        if (!re.test(lines[i])) continue;
        const hit = amountNear(lines, i, {prefer: 'first', maxAhead: 2, maxBack: 0});
        if (hit) return hit.value;
      }
    }
    return null;
  };

  // 총액은 아래에서부터 찾는다.
  // 영수증은 항목 → 소계 → 세액 → 결제금액 → 카드승인 순으로 인쇄되므로
  // 같은 라벨이 여러 번 나와도 "맨 아래 것"이 실제 결제금액이다.
  //  · 번호 문맥 줄(승인번호·카드번호…)은 총액 라벨 줄로 쓰지 않는다
  //  · 총액 상한(MAX_TOTAL_WON)을 라벨 경로에도 똑같이 건다
  //  · tier 마다 후보를 하나씩 모아 교차검증한다(같은 줄은 한 번만)
  // 총액 라벨이 아닌 금액 줄 — 메뉴금액·배달비·할인 등은 총액 후보에서 뺀다
  // (마지막 catch-all tier /금\s*액/ 이 "메뉴금액" 줄을 집지 않게)
  const TOTAL_LABEL_SKIP = [
    /메\s*뉴\s*금\s*액/, /상\s*품\s*금\s*액/, /음\s*식\s*금\s*액/,
    /배\s*달\s*(?:팁|비|요금|료)/,
    /총\s*할인|할인\s*금\s*액/,
  ];
  const collectLabelCandidates = (strictOnly) => {
    const out = [];
    const usedIdx = new Set();
    for (const {re, name, soft} of TOTAL_TIERS) {
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!re.test(lines[i])) continue;
        if (RECEIPT_EXCLUDE.some((x) => x.test(lines[i]))) continue;
        if (TOTAL_LABEL_SKIP.some((x) => x.test(lines[i]))) continue;
        if (isNumberContextLine(lines[i])) continue;
        if (usedIdx.has(i)) continue;
        const hit = amountNear(lines, i, {min: MIN_TOTAL_WON, max: MAX_TOTAL_WON, strictOnly});
        if (hit) {
          if (hit.distance >= 2) farMatch = true;
          usedIdx.add(i);
          out.push({label: name, value: hit.value, distance: hit.distance, idx: i, soft: !!soft});
          break;
        }
      }
    }
    return out;
  };

  // 총액 라벨 — 확실한 것부터. 마지막 단계는 앞글자가 잘려도 잡히도록
  // "…금액" 으로만 끝나는 줄을 본다(제외 목록이 받은금액·할인금액 등을 걸러준다).
  const TOTAL_TIERS = [
    {re: /결제\s*금\s*액/, name: '결제금액'},
    {re: /청구\s*금\s*액/, name: '청구금액'},
    {re: /승인\s*금\s*액/, name: '승인금액'},
    {re: /받을\s*금\s*액/, name: '받을금액'},
    {re: /총\s*구\s*매\s*액/, name: '총구매액'},
    {re: /판매\s*총액/, name: '판매총액'},
    {re: /총\s*합\s*계|합\s*계\s*금\s*액|^\s*합\s*계/, name: '합계'},
    {re: /신\s*용\s*카\s*드/, name: '신용카드'},
    {re: /체\s*크\s*카\s*드/, name: '체크카드'},
    {re: /현\s*금\s*(결제|승인)/, name: '현금결제'},
    // 아래 두 tier 는 보조 후보 — 할인 전 금액(총주문금액)이나 "…금액" 줄이라
    // 결제금액과 다를 수 있다. 교차검증 투표에서는 강한 라벨이 있을 때 빼고 본다.
    {re: /총\s*주문\s*금\s*액|주문\s*금\s*액|총\s*금\s*액/, name: '총주문금액', soft: true},
    {re: /금\s*액\s*[:：]?\s*$|금\s*액/, name: '금액', soft: true},
  ];

  // 1차 — 라벨 주변에서 "금액이 확실한 줄"(구분자·원 표기)만 본다.
  // 기울어진 사진처럼 줄 순서가 뒤섞여도 주문번호·수량을 집지 않는다.
  const labelHits = collectLabelCandidates(true);
  let totalAmount = null;
  if (labelHits.length) {
    const primary = labelHits[0];
    totalAmount = primary.value;
    matchedLabel = primary.label;

    // 후보 교차검증 — 라벨별 후보(결제금액·총구매액·신용카드…)와 반복 금액을
    // 투표시킨다. 서로 다르면 최빈값을 우선하고, 합의가 없거나 1순위와
    // 엇갈리면 confidence:'low' + 사유.
    const strongHits = labelHits.filter((h) => !h.soft);
    const voteHits = strongHits.length ? strongHits : labelHits;
    const distinct = new Set(voteHits.map((h) => h.value));
    if (distinct.size > 1) {
      const repeated = guessTotalByRepetition(lines);
      const votes = new Map();
      for (const h of voteHits) votes.set(h.value, (votes.get(h.value) || 0) + 1);
      if (repeated !== null) votes.set(repeated, (votes.get(repeated) || 0) + 1);
      let bestVal = null;
      let bestCnt = 0;
      votes.forEach((c, v) => {
        if (c > bestCnt || (c === bestCnt && v === primary.value)) { bestVal = v; bestCnt = c; }
      });
      if (bestVal !== null && bestCnt >= 2 && bestVal !== totalAmount) {
        totalAmount = bestVal;
        matchedLabel = primary.label + ' (후보 합의)';
        confidence = 'low';
        warnings.push('TOTAL_CANDIDATE_MISMATCH');
      } else if (bestCnt < 2) {
        confidence = 'low';
        warnings.push('TOTAL_CANDIDATE_MISMATCH');
      }
    }
  }

  const menu = pick([/메뉴\s*금액/, /메뉴금액/, /상품\s*금액/, /음식\s*금액/]);
  const tip = pick([/배달\s*팁/, /배달팁/, /배달\s*비/, /배달\s*요금/, /배달\s*료/]);
  const discount = pick([/총\s*할인\s*받은\s*금액/, /할인\s*금액/, /총\s*할인/]);

  // 결제금액 확정 — 라벨 → 메뉴+배달팁-할인 추정 → 반복 금액 추정
  if (totalAmount === null && menu !== null) {
    totalAmount = menu + (tip || 0) - Math.abs(discount || 0);
    if (totalAmount > MAX_TOTAL_WON) totalAmount = null;
  }
  // 라벨에서 멀리 떨어진 금액을 끌어온 경우(줄 순서가 뒤섞인 사진)에는
  // 인접성을 믿기 어렵다. 같은 금액이 3번 이상 인쇄된 POS 영수증이라면
  // 그쪽이 더 확실하므로 바꿔 쓴다.
  //
  // confidence 는 "값을 어떻게 얻었는가"만 본다. 총액 라벨을 찾았고 금액이
  // 확실한 줄에서 읽었다면 몇 줄 떨어져 있었는지는 따지지 않는다(high).
  // 라벨 없이 추측했거나 다른 값으로 바꿔 쓴 때만 low 로 내려 화면에
  // "확인 필요"를 띄운다.
  if (totalAmount !== null && farMatch) {
    const repeated = guessTotalByRepetition(lines);
    if (repeated !== null && repeated !== totalAmount) {
      totalAmount = repeated;
      matchedLabel = '반복 금액 추정';
      confidence = 'low';
    }
  }

  // 2차 — 영수증에 구분자 붙은 금액이 딱 하나면 그것. 항목 하나짜리 간이
  // 영수증은 라벨을 못 찾아도 이 단계에서 정확히 잡힌다.
  if (totalAmount === null || totalAmount < MIN_TOTAL_WON) {
    totalAmount = guessSingleCommaAmount(lines);
    matchedLabel = totalAmount !== null ? '유일한 금액 추정' : matchedLabel;
    confidence = 'low';
  }
  // 3차 — 같은 금액이 여러 번 인쇄된 POS 영수증
  if (totalAmount === null || totalAmount < MIN_TOTAL_WON) {
    totalAmount = guessTotalByRepetition(lines);
    matchedLabel = totalAmount !== null ? '반복 금액 추정' : matchedLabel;
    confidence = 'low';
  }
  // 4차 — 여기까지 오면 구분자 없는 맨숫자라도 라벨 옆에서 찾아본다
  if (totalAmount === null || totalAmount < MIN_TOTAL_WON) {
    const loose = collectLabelCandidates(false);
    totalAmount = loose.length ? loose[0].value : null;
    if (loose.length) matchedLabel = loose[0].label;
    confidence = 'low';
  }
  // 라벨 경로에 새어든 상한 초과 값은 총액으로 쓰지 않는다
  if (totalAmount !== null && totalAmount > MAX_TOTAL_WON) {
    totalAmount = null;
    confidence = 'low';
    warnings.push('TOTAL_OVER_LIMIT');
  }
  if (totalAmount === null || totalAmount < MIN_TOTAL_WON) {
    return {ok: false, confidence: null, matchedLabel: null, foodAmount: null,
      deliveryFee: null, totalAmount: null, menuAmount: menu, deliveryTip: tip,
      discount, items: [], warnings, lines};
  }

  // 품목 대조 — 품목 합계·개별 품목이 총액을 넘으면 위반으로 본다.
  //  · OCR 이 수량 1 과 금액 3,900 을 "13,900" 한 덩어리로 읽은 품목은
  //    앞자리 수량을 떼어낸 후보(3,900)를 시도한다.
  //  · 정확히 총액과 맞을 때만 교체하고, 아니면 확인 필요(low + warnings).
  let items = extractItems(lines);
  if (items.length) {
    const exceeds = items.some((it) => it.amount > totalAmount);
    const itemSum = items.reduce((s, it) => s + it.amount, 0);
    if (exceeds || itemSum > totalAmount) {
      let splitTried = false;
      const trial = items.map((it) => {
        if (it.amount <= totalAmount) return it;
        const digits = String(it.amount);
        if (digits.length < 3) return it;
        const stripped = Number(digits.slice(1));
        if (!Number.isFinite(stripped) || stripped < MIN_TOTAL_WON) return it;
        splitTried = true;
        return {name: it.name, amount: stripped};
      });
      const trialSum = trial.reduce((s, it) => s + it.amount, 0);
      const trialOk = splitTried &&
        trial.every((it) => it.amount <= totalAmount) && trialSum === totalAmount;
      if (trialOk) {
        items = trial;
      } else {
        const kept = items.filter((it) => it.amount <= totalAmount);
        const keptSum = kept.reduce((s, it) => s + it.amount, 0);
        if (exceeds) warnings.push('ITEM_EXCEEDS_TOTAL');
        if (keptSum > totalAmount) {
          // 품목 합이 더 크면 반복 추정값·다른 라벨 후보로 총액 대체를 시도한다
          const repeated = guessTotalByRepetition(lines);
          const alts = [repeated, ...labelHits.map((h) => h.value)]
            .filter((v) => v !== null && v !== undefined && v >= keptSum && v <= MAX_TOTAL_WON);
          if (alts.length && alts[0] !== totalAmount) {
            totalAmount = alts[0];
            matchedLabel = '품목 합계 기준 보정';
          }
          warnings.push('ITEM_SUM_MISMATCH');
          confidence = 'low';
        } else if (exceeds) {
          confidence = 'low';
        }
        items = kept;
      }
    }
  }

  // 음식/배달비 배분 — 합계가 항상 결제금액과 정확히 맞도록.
  //
  // 실질 배달비 = 결제금액 − 메뉴금액. 다만 할인이 음식값에도 걸리면
  // 메뉴금액이 결제금액보다 커져 음수가 나오므로 0 으로 깎고,
  // 원래 배달팁보다 클 수는 없으므로 배달팁으로도 한 번 더 깎는다.
  //   예) 메뉴 14,500 + 배달팁 3,400 − 할인 4,400 = 결제 13,500
  //       → 13,500 − 14,500 = −1,000 → 배달비 0, 음식 13,500
  let deliveryFee;
  if (menu !== null && menu >= 0) {
    deliveryFee = Math.max(0, totalAmount - menu);
    if (tip !== null && tip >= 0) deliveryFee = Math.min(deliveryFee, tip);
  } else if (tip !== null && tip > 0) {
    deliveryFee = tip;
  } else {
    deliveryFee = 0;
  }
  deliveryFee = Math.min(deliveryFee, totalAmount);
  const foodAmount = totalAmount - deliveryFee;

  return {ok: true, confidence, matchedLabel, foodAmount, deliveryFee, totalAmount,
    menuAmount: menu, deliveryTip: tip, discount, items, warnings, lines};
}

module.exports = {
  moneyTokens,
  tokenToWon,
  parseWon,
  layoutWordRows,
  layoutWordRowsClassic,
  layoutLines,
  isAmountOnlyLine,
  isMoneyLikeLine,
  isNumberContextLine,
  totalLineTokens,
  amountFromLine,
  amountNear,
  MIN_TOTAL_WON,
  MAX_TOTAL_WON,
  TOTAL_CONTEXT_EXCLUDE,
  ITEM_SKIP,
  RECEIPT_EXCLUDE,
  itemAmountTokens,
  cleanItemName,
  extractItems,
  guessSingleCommaAmount,
  guessTotalByRepetition,
  parseReceiptText,
};
