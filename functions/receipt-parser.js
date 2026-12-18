/**
 * 식사 영수증 OCR 파서 — 순수 함수 모음 (firebase 의존 없음).
 * functions/index.js 의 ocrReceipt 와 표 OCR(ocrDailySales)이 require 해서 쓰고,
 * test/receipt/ 에서 그대로 불러 회귀 테스트한다.
 *   실행: node --test test/receipt
 */
'use strict';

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
function layoutWordRows(fullTextAnnotation, {localSlope = false} = {}) {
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
  if (words.length < 2) return null;

  // 기울기 보정 — 단어 상자들의 기울기 중앙값을 빼서 수평으로 편다.
  // 단어 전체를 회귀하면 표 배치(왼쪽 라벨·오른쪽 금액)에 끌려가 값이 틀어지므로
  // 배치와 무관한 "글자가 놓인 각도"를 쓴다.
  const slopes = words
    .filter((w) => w.slope !== null && w.w >= 8 && Math.abs(w.slope) <= 1)
    .map((w) => w.slope)
    .sort((a, b) => a - b);
  let slope = slopes.length ? slopes[Math.floor(slopes.length / 2)] : 0;
  if (!Number.isFinite(slope)) slope = 0;
  words.forEach((w) => { w.ry = w.y - slope * w.x; });

  // 같은 줄 묶기 — 글자 높이의 60% 안이면 같은 줄로 본다
  const heights = words.map((w) => w.h).filter((h) => h > 0).sort((a, b) => a - b);
  const medianH = heights.length ? heights[Math.floor(heights.length / 2)] : 10;
  const tol = Math.max(medianH * 0.6, 4);

  if (localSlope) applyLocalSlope(words, slope, medianH);

  words.sort((a, b) => a.ry - b.ry);
  const rows = [];
  let cur = [];
  let base = null;
  for (const w of words) {
    if (base === null || Math.abs(w.ry - base) <= tol) {
      cur.push(w);
      base = base === null ? w.ry : (base * (cur.length - 1) + w.ry) / cur.length;
    } else {
      rows.push(cur);
      cur = [w];
      base = w.ry;
    }
  }
  if (cur.length) rows.push(cur);

  return rows.map((row) => row.sort((a, b) => a.x - b.x)).filter((row) => row.length);
}

/**
 * 줄 기울기를 영역별로 다시 구해 w.ry 를 고친다 (영수증 경로 전용).
 *
 * 2026-12-18 CU 영수증: 종이가 휘어 실제 줄 기울기가 위쪽 ≈0.05 → 아래쪽 ≈0.1 로 변하는데,
 * 글자 상자 윗변 기울기(전역 중앙값)는 0~0.03 이라 오른쪽 "승인번호: 06636298" 이
 * 왼쪽 아래 "결제금액:" 과 한 줄로 묶였다 → 승인번호가 총액이 됐다.
 *
 * 방법(투영 점수): 글자 높이 간격의 띠마다 위아래 ±2.5줄 안의 단어 쌍을 보고,
 * 후보 기울기 s 로 폈을 때 같은 높이에 놓이는 쌍이 가장 많은 s 를 그 띠의 기울기로 쓴다.
 * 가로로 떨어진 쌍(라벨↔금액)만 기울기를 가려 주므로 가까운 쌍은 뺀다.
 * 점수가 같으면 글자 기울기(s0)에 가까운 쪽 — 반듯한 영수증은 예전과 같은 결과가 된다.
 * 각 단어의 ry 는 페이지 가운데(xc) 기준으로 잡아, 띠마다 기울기가 달라도 어긋남이 작다.
 */
function applyLocalSlope(words, s0, medianH) {
  const H = Math.max(medianH, 4);
  const win = H * 2.5;
  const sig = H * 0.25;
  const xs = words.map((w) => w.x).sort((a, b) => a - b);
  const xc = xs[Math.floor(xs.length / 2)];
  const ys = words.map((w) => w.y);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const byY = [...words].sort((a, b) => a.y - b.y);
  const bandSlopes = [];
  for (let c = minY; c <= maxY + H; c += H) {
    const nb = byY.filter((w) => Math.abs(w.y - c) <= win);
    let best = s0;
    if (nb.length >= 3) {
      let bestScore = -1;
      for (let k = -24; k <= 24; k++) {
        const s = s0 + k * 0.005;
        let sc = 0;
        for (let a = 0; a < nb.length; a++) {
          for (let b = a + 1; b < nb.length; b++) {
            const dx = nb[b].x - nb[a].x;
            if (Math.abs(dx) < H) continue;
            const r = ((nb[b].y - nb[a].y) - s * dx) / sig;
            sc += Math.exp(-(r * r));
          }
        }
        if (sc > bestScore + 1e-6 ||
          (Math.abs(sc - bestScore) <= 1e-6 && Math.abs(s - s0) < Math.abs(best - s0))) {
          best = s;
          bestScore = sc;
        }
      }
    }
    bandSlopes.push(best);
  }
  for (const w of words) {
    const bi = Math.min(bandSlopes.length - 1, Math.max(0, Math.round((w.y - minY) / H)));
    w.ry = w.y - bandSlopes[bi] * (w.x - xc);
  }
}

/**
 * Vision 응답의 글자 좌표로 "실제 인쇄된 줄"을 복원한다. (문자열 버전)
 * 표 파서는 열 좌표가 필요해서 layoutWordRows() 를 직접 쓴다.
 */
function layoutLines(fullTextAnnotation) {
  // 영수증은 종이가 휘어 줄마다 기울기가 달라서 띠별 기울기 보정을 켠다.
  // (표 OCR 은 layoutWordRows 를 기본값으로 불러 예전 동작 그대로)
  const rows = layoutWordRows(fullTextAnnotation, {localSlope: true});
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

function amountFromLine(line, {strict, prefer, tokOk = null}) {
  if (!isAmountOnlyLine(line)) return null;
  if (strict && !isMoneyLikeLine(line)) return null;
  const toks = moneyTokens(line);
  if (!toks.length) return null;
  const tok = prefer === 'first' ? toks[0] : toks[toks.length - 1];
  if (tokOk && !tokOk(tok)) return null;
  return tokenToWon(tok);
}

// ── 총액 전용 방어 (2026-12-18 CU 영수증 ₩6,636,298 사고) ──
// 승인번호 06636298 이 "결제금액:" 라벨과 한 줄로 묶여 총액이 됐다.
// 품목 파서와 같이 쓰는 RECEIPT_EXCLUDE 는 건드리지 않고 총액에만 따로 적용한다.

// 식사 영수증 한 장의 총액 상한 — guessTotalByRepetition·guessSingleCommaAmount 와 같은 값
const MAX_TOTAL_WON = 1000000;

// 번호 문맥 — 이 낱말 뒤의 숫자는 금액이 아니라 번호다
const TOTAL_NUMBER_CONTEXT =
  /승\s*인\s*번\s*호|카\s*드\s*번\s*호|사\s*업\s*자|등\s*록\s*번\s*호|전\s*화|TEL|\bNO\b|할\s*부|가\s*맹\s*점|바\s*코\s*드/i;

/**
 * 총액 후보로 쓸 수 있는 금액 토큰인지.
 *   · 0 으로 시작하는 번호(06636298, 005)      → 아니다
 *   · 구분자 없는 5자리 이상 맨숫자(21257325)  → 번호일 확률이 높다
 *   · 상한(100만 원) 초과                       → 식사 영수증 총액이 아니다
 * "5,500" · "2,900" · "2900" 처럼 구분자가 있거나 4자리 이하인 금액은 통과.
 */
function isTotalToken(tok) {
  const s = String(tok || '').replace(/^-/, '');
  if (/^0\d/.test(s)) return false;
  const hasSep = /[,.'，·]/.test(s);
  if (!hasSep && /^\d{5,}$/.test(s)) return false;
  const n = tokenToWon(s);
  if (n === null || n > MAX_TOTAL_WON) return false;
  return true;
}

/**
 * 총액 라벨 줄에서 금액을 찾을 부분만 잘라낸다.
 * 라벨 뒤만 보고, 그 뒤에 번호 문맥(승인번호: 등)이 붙어 오면 거기서 끊는다.
 *   "결제금액: 승인번호: 06636298" → ": "      (금액 없음 → 이웃 줄에서 찾는다)
 *   "총 구 매 액 2 5,500"          → " 2 5,500"
 */
function totalLabelTail(line, labelRe) {
  let s = String(line || '');
  if (labelRe) {
    const m = s.match(labelRe);
    if (m) s = s.slice(m.index + m[0].length);
  }
  const c = s.match(TOTAL_NUMBER_CONTEXT);
  if (c) s = s.slice(0, c.index);
  return s;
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
function amountNear(lines, idx, {prefer = 'last', maxAhead = 8, maxBack = 4, min = null,
  strictOnly = false, forTotal = false, labelRe = null} = {}) {
  const okValue = (v) => v !== null && (min === null || v >= min);
  // 총액을 찾을 때는 번호처럼 생긴 토큰(선행 0·구분자 없는 5자리+·상한 초과)을 버린다
  const tokOk = forTotal ? isTotalToken : null;

  // 같은 줄에 있으면 그게 답.
  // 총액이면 라벨 뒤만, 번호 문맥(승인번호: …) 앞까지만 본다 — 줄 복원이 윗줄의
  // "승인번호: 06636298" 을 라벨 줄에 붙여도 그 번호를 집지 않게.
  const own = forTotal ? totalLabelTail(lines[idx], labelRe) : lines[idx];
  const ownTokens = moneyTokens(own);
  if (ownTokens.length) {
    const tok = prefer === 'first' ? ownTokens[0] : ownTokens[ownTokens.length - 1];
    const v = tokenToWon(tok);
    if (okValue(v) && (!tokOk || tokOk(tok))) return {value: v, distance: 0};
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
      if (!isAmountOnlyLine(lines[k])) break;
      const v = amountFromLine(lines[k], {strict: false, prefer, tokOk});
      if (okValue(v)) vals.push({v, k});
      k += step;
    }
    return vals;
  };

  for (const strict of (strictOnly ? [true] : [true, false])) {
    // 아래쪽 먼저 (라벨 다음에 금액이 오는 일반적인 배치)
    const fwdEnd = Math.min(idx + maxAhead, lines.length - 1);
    for (let k = idx + 1; k <= fwdEnd; k++) {
      const v = amountFromLine(lines[k], {strict, prefer, tokOk});
      if (!okValue(v)) continue;
      const run = runFrom(k, 1);
      const hit = (prefer === 'first' || !run.length) ? {v, k} : run[run.length - 1];
      return {value: hit.v, distance: hit.k - idx};
    }
    // 그다음 위쪽 (CU 처럼 "결제금액:" 라벨이 값보다 아래 찍히는 형식)
    const backEnd = Math.max(idx - maxBack, 0);
    for (let k = idx - 1; k >= backEnd; k--) {
      const v = amountFromLine(lines[k], {strict, prefer, tokOk});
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
    for (const tok of moneyTokens(line)) {
      if (!/[,.'，·]/.test(tok)) continue;
      const n = tokenToWon(tok);
      if (n === null || n < MIN_TOTAL_WON || n > 1000000) continue;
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
    for (const tok of moneyTokens(line)) {
      const n = tokenToWon(tok);
      // 식대로 볼 수 있는 범위만 — 전화번호·사업자번호·승인번호 배제
      if (n === null || n < 500 || n > 1000000) continue;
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
  const pickBottomUp = (tiers, {strictOnly = false} = {}) => {
    for (const {re, name} of tiers) {
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!re.test(lines[i])) continue;
        if (RECEIPT_EXCLUDE.some((x) => x.test(lines[i]))) continue;
        const hit = amountNear(lines, i, {min: MIN_TOTAL_WON, strictOnly, forTotal: true, labelRe: re});
        if (hit) {
          if (hit.distance >= 2) farMatch = true;
          matchedLabel = name;
          return hit.value;
        }
      }
    }
    return null;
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
    {re: /총\s*주문\s*금\s*액|주문\s*금\s*액|총\s*금\s*액/, name: '총주문금액'},
    {re: /금\s*액\s*[:：]?\s*$|금\s*액/, name: '금액'},
  ];

  // 1차 — 라벨 주변에서 "금액이 확실한 줄"(구분자·원 표기)만 본다.
  // 기울어진 사진처럼 줄 순서가 뒤섞여도 주문번호·수량을 집지 않는다.
  const total = pickBottomUp(TOTAL_TIERS, {strictOnly: true});

  // 교차검증용 — 라벨마다 맨 아래 것 하나씩, 금액이 확실한 줄에서 읽은 후보.
  // (총액 결정 자체는 위 1순위 규칙 그대로. 이 목록은 검증·대체에만 쓴다.)
  const tierCandidates = [];
  for (const {re, name} of TOTAL_TIERS) {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!re.test(lines[i])) continue;
      if (RECEIPT_EXCLUDE.some((x) => x.test(lines[i]))) continue;
      const hit = amountNear(lines, i, {min: MIN_TOTAL_WON, strictOnly: true, forTotal: true, labelRe: re});
      if (hit) { tierCandidates.push({name, value: hit.value}); break; }
    }
  }

  const menu = pick([/메뉴\s*금액/, /메뉴금액/, /상품\s*금액/, /음식\s*금액/]);
  const tip = pick([/배달\s*팁/, /배달팁/, /배달\s*비/, /배달\s*요금/, /배달\s*료/]);
  const discount = pick([/총\s*할인\s*받은\s*금액/, /할인\s*금액/, /총\s*할인/]);

  // 결제금액 확정 — 라벨 → 메뉴+배달팁-할인 추정 → 반복 금액 추정
  let confidence = 'high';
  let totalAmount = total;
  if (totalAmount === null && menu !== null) {
    totalAmount = menu + (tip || 0) - Math.abs(discount || 0);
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
    totalAmount = pickBottomUp(TOTAL_TIERS);
    confidence = 'low';
  }
  // 상한 — 라벨 경로·메뉴 합산 경로 모두. 100만 원을 넘으면 번호를 금액으로 읽은 것이다.
  if (totalAmount !== null && totalAmount > MAX_TOTAL_WON) totalAmount = null;
  if (totalAmount === null || totalAmount < MIN_TOTAL_WON) {
    return {ok: false, warnings: [], confidence: null, matchedLabel: null, foodAmount: null,
      deliveryFee: null, totalAmount: null, menuAmount: menu, deliveryTip: tip,
      discount, lines};
  }

  // ── 교차검증 — 총액 · 품목 · 다른 라벨 후보 ──
  const warnings = [];
  const repeated = guessTotalByRepetition(lines);
  // 할인·메뉴금액이 있으면 품목 합이 결제금액보다 클 수 있다(배달앱 할인)
  const itemLimit = (t) => Math.max(t + Math.abs(discount || 0), menu || 0);
  let items = extractItems(lines);
  let chk = reconcileItems(items, totalAmount, itemLimit(totalAmount));
  if (chk.violation) {
    // 품목과 맞지 않으면 다른 후보(라벨별 금액·반복 금액) 중 품목과 정확히 맞는 값이 있는지 본다
    const alts = [...new Set([...tierCandidates.map((c) => c.value), repeated]
      .filter((v) => v !== null && v !== totalAmount && v >= MIN_TOTAL_WON && v <= MAX_TOTAL_WON))];
    const alt = alts.map((v) => ({v, r: reconcileItems(items, v, itemLimit(v))}))
      .find((a) => !a.r.violation && a.r.sum === a.v);
    if (alt) {
      totalAmount = alt.v;
      matchedLabel = (tierCandidates.find((c) => c.value === alt.v) || {name: '반복 금액 추정'}).name;
      confidence = 'low';
      warnings.push('TOTAL_REPLACED_BY_ITEMS');
      chk = alt.r;
    }
  }
  items = chk.items;
  if (chk.violation) {
    confidence = 'low';
    warnings.push(...chk.warnings);
  }
  // 1순위 라벨 값이 다른 어떤 라벨과도 맞지 않는데, 영수증에 3번 이상 찍힌 금액은
  // 따로 있고 품목 합으로도 확인되지 않으면 사람이 봐야 한다(값은 그대로 둔다).
  if (menu === null && repeated !== null && repeated !== totalAmount &&
      !tierCandidates.some((c) => c.value === totalAmount && c.name !== matchedLabel) &&
      chk.sum !== totalAmount) {
    confidence = 'low';
    warnings.push('TOTAL_CANDIDATES_DISAGREE');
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

/**
 * 품목 금액이 총액과 맞는지 보고, OCR 이 수량과 금액을 붙여 읽은 품목을 바로잡는다.
 *
 * 불변식: 개별 품목 ≤ 총액, 품목 합 ≤ 총액 (limit = 할인·메뉴금액을 감안한 상한)
 * CU 사례: "얼큰 오뎅 한그릇 1 3,900" 을 Vision 이 "13,900" 한 단어로 읽었다.
 *   → 앞자리(수량 1)를 떼어 3,900 으로 바꿨을 때 품목 합이 총액과 정확히 맞으면 채택.
 *   → 맞지 않으면 총액보다 큰 품목만 버리고 경고를 남긴다(확신 없음).
 * 반환: {items, sum, violation, warnings}
 */
function reconcileItems(items, total, limit = total) {
  const list = (items || []).map((it) => ({...it}));
  const sumOf = (arr) => arr.reduce((s, it) => s + (Number(it.amount) || 0), 0);
  const bad = (arr) => arr.some((it) => it.amount > limit) || sumOf(arr) > limit;
  if (!list.length || total === null) return {items: list, sum: sumOf(list), violation: false, warnings: []};
  if (!bad(list)) return {items: list, sum: sumOf(list), violation: false, warnings: []};

  // 앞 1~2자리를 수량으로 떼어낸 후보 (13900 → 3900 / 900)
  const splits = (n) => {
    const d = String(n);
    const out = [];
    for (let k = 1; k <= 2 && d.length - k >= 3; k++) {
      const rest = d.slice(k);
      if (/^0/.test(rest)) continue;
      const v = parseInt(rest, 10);
      if (v >= MIN_TOTAL_WON) out.push(v);
    }
    return out;
  };
  // 총액보다 큰 품목 → 그것만 고쳐 본다. 없으면(합만 넘침) 모든 품목을 고쳐 본다.
  const over = list.map((it, i) => (it.amount > limit ? i : -1)).filter((i) => i >= 0);
  const targets = over.length ? over : list.map((_, i) => i);
  // 고칠 품목(최대 4개)마다 "그대로 / 앞자리 뗀 값" 을 조합해 보고,
  // 품목 합이 총액과 정확히 맞는 조합이 딱 하나일 때만 채택한다.
  const pool = targets.slice(0, 4);
  const found = [];
  const walk = (k, cur) => {
    if (found.length > 1) return;
    if (k === pool.length) {
      if (cur.some((it, i) => it.amount !== list[i].amount) && !bad(cur) && sumOf(cur) === total) {
        found.push(cur);
      }
      return;
    }
    const i = pool[k];
    for (const v of [list[i].amount, ...splits(list[i].amount)]) {
      walk(k + 1, cur.map((it, j) => (j === i ? {...it, amount: v} : it)));
    }
  };
  walk(0, list);
  if (found.length === 1) {
    return {items: found[0], sum: total, violation: false, warnings: [], split: true};
  }

  // 확신 없음 — 총액보다 큰 품목은 버리고 경고
  const warnings = [];
  const kept = list.filter((it) => it.amount <= limit);
  if (kept.length !== list.length) warnings.push('ITEM_EXCEEDS_TOTAL');
  if (sumOf(list) > limit) warnings.push('ITEM_SUM_MISMATCH');
  return {items: kept, sum: sumOf(kept), violation: true, warnings};
}

module.exports = {
  moneyTokens, tokenToWon, parseWon, layoutWordRows, layoutLines,
  isAmountOnlyLine, isMoneyLikeLine, amountFromLine, amountNear,
  MIN_TOTAL_WON, ITEM_SKIP, itemAmountTokens, cleanItemName, extractItems,
  guessSingleCommaAmount, RECEIPT_EXCLUDE, guessTotalByRepetition, parseReceiptText,
  applyLocalSlope, MAX_TOTAL_WON, TOTAL_NUMBER_CONTEXT, isTotalToken, totalLabelTail, reconcileItems,
};
