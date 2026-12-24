# CLAUDE.md

이 저장소(`lumi-admin`)에서 작업할 때 참고할 프로젝트 메모입니다.

## 앱 이름 규칙 (중요)

이 저장소는 하나의 코드베이스로 두 개의 앱을 배포합니다. 대화에서 아래 이름으로 부릅니다.

| 이름 | URL | 진입 파일 |
| --- | --- | --- |
| **통합앱** | https://staff.lumiclinic.co.kr/staff.html | `staff.html` |
| **관리자앱** | https://lumi-staff.vercel.app/ | `index.html` |

- "통합앱"이라고 하면 `staff.html`(직원·공용계정용 통합 앱)을 의미합니다.
- "관리자앱"이라고 하면 `index.html`(관리자 웹)을 의미합니다.

## 배포 모델

- **호스팅**: Vercel(프로젝트 `lumi-staff`). `main` 브랜치에 push/merge되면 자동 재배포됩니다.
  PR을 열면 브랜치별 **프리뷰 배포**가 생성되므로, 병합 전에 프리뷰 URL로 확인할 수 있습니다.
- **Firestore 규칙**: `firestore.rules`. `main`에 push되면 GitHub Actions
  워크플로우(`.github/workflows/deploy-firestore-rules.yml`)가 자동 배포합니다.
- 따라서 새 기능은 **`main`에 병합·재배포되기 전까지 통합앱/관리자앱에 나타나지 않습니다.**

## 데이터

- Firebase 프로젝트: `lumiclinic-c1a95` (Firestore + Functions). 로그인한 직원만 접근하도록
  `firestore.rules`에서 컬렉션별 화이트리스트로 제어합니다. 새 컬렉션을 쓰면 규칙에 추가해야 합니다.
- 통합앱(`staff.html`)은 큰 단일 HTML 파일이며, 대부분의 로직이 인라인 `<script>`에 들어 있습니다
  (일부만 `supplies-catalog.js` 등 외부 파일). 탭 추가 등은 이 인라인 스크립트에 함께 작성합니다.

## 📝 만족도 설문 탭 (QR 응답 · 이름/차트번호 매칭)

- 위치: 통합앱 홈 → `상담` 섹션 → **만족도 설문** (`tab-survey`, `showTop('survey')`).
  상담 화면(`tab-consult`) 우상단 `📝 설문` 버튼으로도 들어간다.
  홈 줄은 개인계정·관리자에만 보인다(`_chartVisible` 과 같은 조건 — 공용 재고계정은 숨김).
- 화면 코드는 **`survey-lib.js`**(집계·검색, 화면 없음) + **`survey-tab.js`**(탭 UI) 두 파일이고,
  `staff.html` 은 `#tab-survey` 마운트 지점과 스크립트 태그만 갖는다(인라인 스크립트 비대화 방지).
- 환자가 보는 페이지는 **다른 저장소** `demireykh-art/lumiclinic` 의 `lumiclinic/survey.html`
  (+ `survey-core.js`) 이고 주소는 `https://www.lumiclinic.co.kr/survey.html` (QR·인쇄 카드가 이 주소).
  그 페이지는 검색에 노출하지 않는다(`noindex` + `robots.txt Disallow: /survey.html`).
- 데이터
  - `surveys/{autoId}` — 환자가 남긴 원본. `{version, satisfaction(1~5 int), skill(1~5 int),
    revisit('yes'|'maybe'|'no'), comment(선택·200자), createdAt=serverTimestamp}`.
    **이름·차트번호는 절대 여기 저장하지 않는다(무기명).** 규칙이 `create` 만 허용하고
    `update`/`delete` 는 막는다 — 통계 원본이 나중에 바뀌지 않게.
  - `surveyLinks/{= surveys 문서 id}` — 직원이 붙이는 매칭. `{name, chartNo, memo, surveyCreatedAt,
    updatedAt, updatedBy}`. 직원만 읽고 쓴다. 원본은 건드리지 않고 여기에만 붙이는 구조라
    "응답은 익명, 상담 기록은 이름으로" 둘 다 지켜진다.
- 요약 카드의 평균은 **최근 30일 · `version === 2` 응답만** 센다. 예전 3문항 이전 응답(`version` 없음/1)은
  "이전 문항" 배지로 표시하고 평균에서 뺀다(문항이 달라 평균이 왜곡된다).
- 문항 문구는 `lumiclinic` 저장소의 `survey.html` 과 `survey-core.js` 가 원본이다. 문항을 바꾸면
  `version` 을 올리고 이 앱의 `survey-lib.js`(요약·배지)와 규칙 검증식을 같이 맞춘다.
- 테스트
  - `node --test test/` — 집계·필터·이스케이프 단위 테스트(`test/surveys/`).
  - `firebase emulators:exec --only firestore --project lumiclinic-c1a95-test "node test/rules/survey.rules.test.mjs"`
    — 규칙(익명 제출 허용·형식 거부·원본 불변·직원 전용) 17케이스.

## 📦 재고 — 대표명 · 실제 구매제품 (2026-12-16 ~ 재고 심화 1단계 1~3)

- 품목(`inventory/{id}`) = **대표명**(`name`, 직원이 부르는 이름·재고/구매요청 기준) + `aliases[]`(별칭·동의어)
  + `targetStock`(목표재고) + `substitutable`(대체 허용) + 기존 필드(카테고리·단위·안전재고·장소별 수량).
- 구매제품 연결 = 같은 문서의 **`products[]`** (품목 1 : 구매제품 N). 항목: `id, productName(실제 제품명), spec, vendorId, vendorName,
  purchaseLink, packQty(포장수량), packPrice(포장단가), unitPrice(=packPrice÷packQty 자동), isDefault, lastPurchaseDate, lastPurchasePrice`.
  기본 제품(`isDefault`)이 바뀌면 `productHistory[]`(최근 50개)에 from/to 기록. **재고 수량은 대표명(품목 문서) 기준 하나**.
- 기존 필드 `vendorId`·`purchaseLink` 는 **기본 구매제품의 거울**로 계속 채운다 → 입고·구매요청·엑셀 등 기존 화면 그대로 동작.
  구매요청은 대표명(`name`)으로, 기본 제품명은 `productName` 으로 같이 남는다.
- 로직은 **`inventory-products.js`**(`window.InvProducts`, 화면 없음): 검색(공백·괄호 무시 + 별칭 + 동의어 `SYNONYMS` + 실제제품명),
  이관 계획 `planMigration`, 단가 이상치 `findPriceOutliers`, 목록 거래처 `vendorLabel`.
  · 목록 거래처는 **수정 폼과 같은 기준(`vendorId`)** 으로 표시한다. 예전엔 마지막 입고기록(`priceHistory[0].vendorName`)을 써서
    '단가 보정'으로 그 칸이 비면 폼엔 거래처가 있는데 목록엔 '거래처없음'이 떴다(장갑 S·리빌드 사례).
  · 이관 전 품목은 기존 필드로 만든 가상 기본제품으로 표시되고, 수정 저장하거나 관리자 도구로 이관하면 `products[]` 가 생긴다.
- 관리자 도구: 재고 홈 맨 아래 **🧾 구매제품 이관 · 데이터 점검** (bizAdmins·adminHigh 만 보임).
  이관(이미 연결된 품목은 건너뜀 → 여러 번 눌러도 안전) + 검증 리포트(이관 건수·검색 '듀오덤/주사기/장갑 S'·거래처 표시·단가 이상치 목록) 복사.
  **단가 값은 자동으로 바꾸지 않는다** (이상치는 목록만).
- 단가 기준: 수정 화면에서 **기본 구매제품의 포장수량·포장단가를 바꾸면 그 값이 낱개 단가**(=포장단가÷포장수량)가 되어
  `unitPrice`·`purchasePrice`·`purchaseQty` 에 반영된다(안 바꾸면 기존 '구매 정보' 칸 기준). 예: 장갑 S 100개/박스 7,260원 → 73원.
- 🎁 증정품(`isFreeGift`): 가격 없이 들어오는 품목(덴써티 팁 구매 시 가스 등) — 단가 0 저장, 목록 '🎁 증정' 배지, 단가 이상치 점검 제외.
  품목 메모(`memo`)는 수정 화면 아래 칸, 목록에 📝 로 표시.
- ⚠️ 중요한 확인창은 `confirm()/prompt()` 대신 **`_uiConfirm`/`_uiPrompt`(화면 안 창)** 를 쓴다. iOS Safari 에서 '대화상자 차단'을
  한 번 누르면 confirm 이 창 없이 false 를 돌려줘 저장이 조용히 멈추고(폼 안 닫힘) 단가 보정 버튼이 무반응이 된다(12/16 장갑 S 사례).
- 테스트: `node --test "test/**/*.test.mjs"` (`test/inventory/`).

## 🧪 시술준비 (재고 홈 카드, 예전 '주사제 믹스' · 2026-12-17)

- 위치: 재고 홈 → **🧪 시술준비** 카드 → `#invPrepView`(`showInvPrep()`). 카드 건수 = 준비방법이 기록된 시술 수.
- 코드: **`treat-prep.js`**(`window.TreatPrep`, 화면 없음 — price.json 로드·캐시·묶음·검색·문서 키) +
  **`treat-prep-tab.js`**(화면). `staff.html` 은 마운트 지점·카드·`showInvPrep`·스크립트 태그만.
- 목록 원본은 **홈페이지 가격안내** `https://www.lumiclinic.co.kr/data/price.json`(홈페이지 저장소 `lumiclinic/data/price.json`).
  `cat+name` 으로 묶어 홈페이지처럼 분류 → 시술 / 범위 / 가격 표로 보여 준다. 캐시 `localStorage.staff_price_v1`(오프라인 폴백),
  화면 하단에 `가격안내 v{version} · 시각` 표시. ⚠️ 통합앱 수가표(`settings/feeSchedule`)와 섞지 않는다.
- 준비방법: `treatmentProtocols/{tp_+djb2(분류|시술명)}` — `{cat, name, protocol, note, updatedAt, updatedBy}`.
  칸을 벗어나면(blur) 자동 저장 + 저장 버튼, 실패하면 저장돼 있던 값으로 되돌린다. 분류명·시술명이 바뀌면 키가 바뀐다(이전 기록은 남지만 연결이 끊김).
  규칙은 믹스와 같이 직원 전원 읽기·쓰기(`signedIn()`). 원장·실장만 수정하게 하려면 write 를 `isLeaveAdmin()` 으로.
- 시술을 누르면 아래에 **🧰 준비 / 💰 원가** 두 탭(2026-12-17 ~).
  · 준비 = 위 준비방법. 💰 원가 = 재고 품목 검색 선택(`openItemPicker('inv')`) + 수량(소수 가능, `step=any`·`inputmode=decimal`) →
    **재고 단가(`_invUnitPrice`) × 수량** 을 행마다·합계로 표시. '＋ 품목 추가'로 행 추가, '원가 저장' 때 같은 문서에
    `costItems[{itemId,name,unit,qty,unitPrice}]`·`costTotal`·`costUpdatedAt/By` 를 저장.
  · 🔒 **원가는 관리자 계정(clinic.lumi@gmail.com)만** (원장님 결정 12/17). 별도 컬렉션 **`treatmentCosts/{같은 키}`** —
    규칙 `isCostAdmin()` 이 읽기·쓰기를 막고, 화면은 `TreatPrep.COST_ADMIN_EMAILS` 로 원가 탭·💰 표시를 숨긴다(다른 계정은 준비 탭만).
    관리자를 더하려면 규칙의 목록과 `treat-prep.js` 의 `COST_ADMIN_EMAILS` 두 곳을 같이 고친다.
    배포 직후 잠깐 treatmentProtocols 에 들어간 원가는 관리자가 화면을 열 때 treatmentCosts 로 옮기고 원래 칸은 지운다.
    테스트: `test/rules/treatcost.rules.test.mjs`.
  · 다시 열면 재고에 있는 품목은 지금 재고 단가로 다시 계산(저장된 단가는 재고에서 지워진 품목의 대체값). 계산 함수는 `treat-prep.js`(`parseQty`·`rowCost`·`costTotal`).
  · 기존 주사제 믹스(`_mixCost`·`_supplyLookup`)·수가표 원가 연동은 그대로다(이 탭은 별도 계산).
- 믹스(제품 선택·원가)는 화면 상단 **🧪 주사제 믹스(제품·원가)** 버튼 → 기존 `openMixManager()`(수가표 헤더 🧪 도 같음).
  🔒 **관리자 계정만** (12/18): 두 버튼은 `_applyCostAdminUi()` 가 숨기고 `openMixManager()` 진입부도 막는다.
  규칙 `injectionMixes` 는 읽기 직원 전원(수가표 소모품·분당수익 계산이 씀) · 쓰기 `isCostAdmin()`.
- 테스트: `node --test test/treatprep`.

## 📣 SNS 탭 (관리자 전용) — 촬영 슬레이트

- 위치: 통합앱 홈 → `관리` 섹션 → **SNS** (`tab-sns`, `showTop('sns')`).
  서브탭 3개 — 📅 일정(기본 진입) / 🎬 촬영 슬레이트 / 📋 영상 대장.
- 노출 조건은 `isSnsAdmin()` = `settings/bizAdmins` ∪ `settings/adminHigh` ∪ `settings/snsAccess`.
  `snsAccess` 는 ⚙ 관리자 설정 → **📣 SNS 탭 권한** 에서 계정별 스위치로 켜고 끈다
  (💵 매출 결산 권한과 같은 방식).
  통합앱은 정적 파일이라 화면 숨김만으로는 못 막는다. 실제 차단은
  `firestore.rules` 의 `snsSeries`·`snsSlateLog` 규칙(`isSnsAdmin()`)이 한다.
- 데이터
  - `snsSeries/{suffix}` — `{no, name, order, active}`. 문서ID가 **파일명 접미사**다.
    오프라인 대비로 `localStorage(lumi_sns_series_v1)` 에 캐시한다.
  - `snsSlateLog/{autoId}` — 영상 대장. `{ymd, createdAt, seriesSuffix, seriesNo, seriesName,
    content, uploadDate, status, filename, captions{caption,firstComment,dm,cta}, byName}`. 슬레이트를 저장하면 `촬영` 으로 한 건 쌓이고
    (같은 시리즈·내용을 10분 안에 다시 저장하면 새 줄 대신 갱신), 편집완료·업로드완료·보류로
    상태를 올린다. "밀린 것" = 상태가 `촬영` 에서 멈춘 것.
- 📅 일정 달력은 **별도 컬렉션이 아니라** `snsSlateLog.uploadDate` 를 월별로 펼친 뷰다.
  일정용 컬렉션을 따로 두면 같은 영상이 두 곳에 생겨 반드시 어긋나므로 대장 하나만 쓴다.
  · 달력 칸은 공지 달력과 같은 `.nc-*` 클래스를 쓴다.
  · 칩 색: 업로드완료 = 초록·취소선 / 예정일이 지난 미완료 = 빨강(밀림) / 그 외 = 노랑.
  · 달력에서 바로 만든 행은 아직 촬영 전이라 상태가 `예정` 이다(상태는 예정·촬영·편집완료·
    업로드완료·보류 5단계). 📅 탭 배지 = 밀린 업로드 건수.
  · `+ 업로드 예정 추가` 는 인라인 폼(날짜·시리즈·내용)이다. **날짜를 폼에서 직접 고른다** —
    선택한 날짜로 고정하면 늘 오늘로만 들어간다.
- 📝 업로드 문구(`captions`): 올릴 때 실제로 쓰는 네 덩어리를 칸으로 나눠 둔다 —
  `caption`(게시물 본문) · `firstComment`(올린 직후 다는 댓글) · `dm`(문의 오면 보낼 정리 내용) ·
  `cta`(DM 보낸 뒤 이어서 보낼 예약 안내).
  칸마다 복사 버튼이 있어 폰에서 버튼만 누르면 된다.
  · 문구는 **기획 세션에서 작성해 이 칸에 직접 넣는다.** 맥 편집 파이프라인은 영상·썸네일·
    파일명까지만 담당하고 문구를 만들지 않는다. 입력은 blur(`change`) 때 저장한다
  (타이핑 중 실시간 구독이 끼어들면 커서가 튄다). 펼쳐 둔 행은 `_snsCapOpen` 으로 기억해
  저장해도 접히지 않는다.
  · 예전에 맥 문구를 통째로 넣던 `captionsRaw` 는 캡션 칸의 초기값으로만 살려 읽고,
    캡션을 따로 저장하는 순간 비운다.
- ✂️ 자주 쓰는 문구 메모장(`snsMemos/{autoId}` — `{title, body, order, createdAt, byName}`):
  📋 영상 대장 옆에 두는 상용구 모음(예약 안내·주의문구 등). 제목·본문 모두 그 자리에서
  고치고(blur 때 저장) 복사 버튼으로 본문을 클립보드에 넣는다. 메모별로 본문을 접었다 펼 수
  있고(`_snsMemoOpen`), 접힌 상태에서도 복사된다.
  · 폰에서는 대장 목록 위에 접이식으로, 화면이 720px 이상이면 대장 오른쪽 칸으로 간다.
  · ↑↓ 로 순서를 바꾼다. 바꿀 때 보이는 순서대로 `order` 를 0..n-1 로 다시 매겨 batch 저장한다.
    쿼리는 `createdAt` 순으로 받고 **정렬은 클라이언트에서** 한다 — `orderBy('order')` 로
    쿼리하면 `order` 필드가 없는 기존 문서가 결과에서 통째로 빠진다.
- 🔎 검색: 영상 대장과 메모장에 각각 있다. 대장은 내용·시리즈·접미사·파일명·상태·예정일 +
  업로드 문구 네 칸까지 훑고, 메모는 제목·본문을 훑는다(모두 클라이언트 필터).
  · 검색창은 목록을 다시 그릴 때 **건드리지 않는 자리**에 둔다 — 목록과 같이 다시 만들면
    타이핑 중 포커스가 날아간다.
  · 검색 중에는 메모 ↑↓ 를 잠근다. 보이는 목록이 전체가 아니라서 순서가 어긋난다.
- 업로드 예약·발행 자체는 앱이 하지 않는다(Meta Business Suite 등 외부 도구). 앱은
  "무엇을 찍었나 · 어디까지 갔나 · 언제 올릴 계획인가" 기록만 맡는다.
- 슬레이트 이미지(1200×1600 · JPEG 0.94 · 레이아웃)는 **맥 편집 파이프라인이 읽어 파싱**한다.
  규격을 바꾸면 자동화가 깨지므로 임의 변경 금지.
- ⚠️ 접미사 목록은 이 탭과 **맥의 `CLAUDE.md` 두 곳**에 존재한다. 시리즈를 추가하면
  맥 쪽 규칙 파일도 같이 갱신해야 한다.

## 💵 수가표 (Google 시트)

- 가격의 원본은 Google 시트 「루미의원 수가표 (원본)」 하나다. 홈페이지 `price.html` 과
  원내 출력물(`apps-script/fee-print/`, 시트에 붙여 쓰는 Apps Script)이 모두 여기서 나온다.
  통합앱 홈의 **💵 수가표** 줄은 이 시트를 새 창으로 여는 링크일 뿐이다.
- 노출 규칙: 줄 노출이 비면 카테고리 값, 채워져 있으면 **카테고리 ∩ 줄(좁은 쪽 우선)**.
  자세한 표는 `apps-script/fee-print/README.md`.
- 예전 **수가표2**(Firestore `fee_*` + `publishFees`·`regenerateFeePages`)는 폐지했고, 두 함수는
  콘솔에서 삭제한 뒤 코드에서도 뺐다. Firestore `fee_*` 데이터는 백업으로 남아 있다.
  ⚠️ `lumiclinic/price.html` 을 서버에서 다시 쓰는 기능을 만들면 시트로 만든 홈페이지 가격표를 덮어쓴다.
- 홈의 **💊 시술 수가표** 줄은 뺐지만 화면(`tab-feeschedule`)과 데이터(`settings/feeSchedule`)는 그대로다.
  시술시간 탭·차팅 오더 자동완성·시술 마스터(`_procCache`)·재고 소모 연결이 이 목록을 쓰므로
  지우면 안 된다. 진입은 상담 화면의 '수가표 보기'로만 된다. 공개 가격(시트)과는 별개의 내부 목록이다.

## 🏖 연차 계산 (입사일 주기 + 병원 자체휴무 자동 차감)

- 계산 규칙은 **`annual-leave-core.js`(전역 `AnnualLeaveCore`) 한 파일에만** 있다. 통합앱(`staff.html`)은
  `<script>` 로, 관리자앱(`index.html` → `hr-attendance.js`)도 같은 파일을 읽는다. 규칙을 바꾸면 여기만 고치고
  `node --test test/leave` 로 두 앱 래퍼(실제 소스를 잘라 실행)가 같은 값을 내는지 확인한다.
- 주기 = [입사기념일, 다음 기념일). 법정 T: 1년 미만 11, k년차 min(15+floor((k-1)/2), 25). 주기별 초과분은 다음 주기로 이월.
- 사용일 = 개인 신청(승인+대기, `오프` 제외, 반차 0.5, `dateStatuses` 우선) + **병원 자체휴무**.
  - 자체휴무 = `clinicSchedule/{YYYY-MM-DD}` 의 `type:'closed'` (공지 달력 진료일정과 **같은 문서**. 새 컬렉션 없음).
    STAFF 관리 › 📅 캘린더에서 날짜를 누르면 나오는 패널의 `⛔ 병원 자체 휴무` 버튼으로도 지정·해제한다.
  - 계산에서만 더한다 — `leaveRequests` 에 가짜 신청을 만들지 않는다.
  - 그날 개인 연차·반차가 있으면 더하지 않음(하루 상한 1) · 입사일 전/퇴사일(`resignDate`) 후 제외 ·
    `isTestAccount` 제외 · 일요일(정기휴무)에 지정된 값은 제외.
- 부여일수: `annualLeaveByCycle[k]`(그 주기만 덮어씀, 값이 null 이면 법정) → 예전 단일 `annualLeave` 는
  `LEGACY_ANCHOR`(2026-12-15)가 속한 주기 한 곳에만 적용 → 법정. 직원 수정 화면의 입력칸은 "이번 주기 부여일수"이고,
  저장 시 `annualLeave:null` + `annualLeaveByCycle` 로 바뀐다(예전 값은 원래 주기 키로 옮겨 보존).
- `usedLeave`(수동 사용일수)는 오늘 주기의 이월 기준점으로만 더한다(예전과 같음).
- 🔒 **관리자 전용 편집**: 자체휴무·진료일정(`clinicSchedule`)과 직원 연차 필드(`annualLeave`·`annualLeaveByCycle`·`usedLeave`)는
  `bizAdmins ∪ adminHigh` 만 바꾼다. 규칙 `isLeaveAdmin()`(firestore.rules)이 실제 차단, 통합앱은 `_canEditClinicSched()`로
  버튼·입력칸을 숨기고 함수 진입부에서도 막는다. 일반 직원은 `clinicSchedule` 읽기만, `employees` 는 연차 필드 외 쓰기(예: 본인
  `mustChangePassword` 해제)만 되고 문서 삭제는 관리자만. ⚠️ 두 목록의 이메일은 **소문자**로 넣어야 규칙과 맞는다.
- 2027~2028 확정 자체휴무 3일(2027-05-04·2027-09-13·2028-01-29) 시드: `scripts/seed-clinic-schedule-2027-2028.mjs`
  (기본 dry-run, `--service-account=... --apply` 일 때만 쓰기, 다른 type 지정일은 건너뛰고 보고).
- 현황(총/사용/잔여)은 **오늘 주기 안의 날짜만** 센다. 신청 배지(승인·대기 탭, 직원 본인 신청 내역)는
  **그 신청 날짜가 속한 주기**의 부여·이월 기준으로 계산한다.

## 💬 상담 CRM 탭 (lumi-crm 임베드, 2026-12-16 · 브랜치 `claude/crm-consult-tab`)

- 위치: 홈 → `상담 CRM`(`topHomeCrmBtn`) 또는 상담 화면 우상단 `💬 CRM` → `tab-crm`(`showTop('crm')`).
- 코드: **`crm-tab.js`** (iframe·토큰 전달·노출 조건) — `staff.html` 은 마운트 지점·버튼·라우터 두 줄만.
- 화면 본체는 별도 앱 **lumi-crm**(`~/lumi/lumi-crm`, 배포는 그쪽 `DEPLOY.md`). `/inquiries`(070 AI 접수) ⇄ `/`(통합 수신함).
- 로그인: 통합앱 Firebase ID 토큰을 postMessage 로 넘김(`lumi-crm:need-token` → `lumi-crm:id-token`).
  `crm-tab.js` 의 `CRM_ORIGIN_DEFAULT` 와 정확히 같은 출처 + 우리가 띄운 iframe 에만 응답한다. **비어 있으면 버튼이 안 보인다**(배포 주소 확정 후 한 줄 수정).
  프리뷰 확인: 브라우저 콘솔에서 `localStorage.lumiCrmOrigin='http://localhost:3000'` (허용 형태만 — `ALLOWED_ORIGIN_RE`).
- 노출 대상: 개인계정 ∥ 관리자 ∥ **`settings/crmAccess` 로 켠 공용계정**(`canCrm`). 실제 권한은 lumi-crm 서버가 같은 목록으로 다시 판정.
  · 공용계정 허용은 ⚙ 관리자 설정 → **💬 상담 CRM 권한** 스위치(`loadCrmPerms`·`toggleCrmPerm`, 대상은 `settings/staff` 공용계정만).
  · 이유(원장님 12/18): 데스크·시술실·피부실 PC는 여러 직원이 같이 써서 개인계정(급여 표시)으로 로그인하면 안 된다 → 공용계정(staff@·nurse@·skin@·desk@ 등)에 CRM 을 연다.
    공용계정에서 남긴 메모는 계정 이름으로만 남아 처리자 구분이 안 된다(실발송 켤 때 데스크 전용 계정 분리 검토).
- 규칙: `firestore.rules` 의 `💬 lumi-crm` 블록 — `inquiries`·`callLogs` 읽기 전용, 원문(private) 관리자만, `crmInquiryStates`(+`notes` append-only).
- 테스트: `node --test test/crm` · `firebase emulators:exec --only firestore --project lumiclinic-c1a95-test "node test/rules/crm.rules.test.mjs"`

## 🕘 출퇴근 누락 신청 (지난 날짜, 2026-12-17 ~)

- 직원: 통합앱 출퇴근 화면 **📝 출퇴근 누락 신청** — 어제~62일 전, 그날 기록이 아예 없을 때만. 출근·퇴근 시간 + 사유.
- 저장: `attendance` 새 문서에 `checkIn/checkOut` 없이 `pendingCheckIn/pendingCheckOut` + `checkinStatus/checkoutStatus:'pending'` + `missingDay:true, missingReason`.
  승인 전엔 `checkIn` 이 없어서 출근일·식대·OT 계산에 안 들어간다(전부 `checkIn`/`checkOut` 기준).
- 승인: 통합앱 STAFF 관리 근태 목록 맨 위 **✓ 출근·퇴근 승인**(한 번에 확정, 지각·조퇴 계산) / 관리자앱은 기존 출근승인·퇴근승인 버튼 두 번.
  반려하면 기록이 남아 직원 화면에 사유가 보이고 직원이 '지우기'.
- 기록이 이미 있는 날은 이 신청이 막힌다 → 기존 '출근 시간 정정 요청' / 퇴근 누락 정정을 쓴다.

## 🕘 출퇴근 안정화 (2026-12-22 · "5번 이상 들어가야 된다")

- `loadAttendance` 는 타임아웃 12초(`_attWithTimeout`) + 1회 자동 재시도. **실패해도 `attendance` 를 빈 배열로 덮지 않는다**(덮으면 근무 중인데 '출근 전' 화면 → 중복 출근).
  실패는 `_attLoadState` + 출퇴근 탭 맨 위 `#attErrBanner`(오프라인/권한/시간 초과/서버 `_attErrKind` · [다시 시도] `retryAttendanceLoad`).
- `checkIn`/`checkOut` 은 **누르는 즉시** `_checkInBusy` 잠금(위치 확인 9초 전에). 확인창은 `_attAsk`(=_uiConfirm).
  출근 문서는 고정 ID **`att_{employeeId}_{YYYY-MM-DD}`** 를 트랜잭션으로 만든다(예전 자동 ID 문서가 있으면 그걸로 판정 · 기록 없는 오늘 문서는 갱신) — `_attPlanCheckIn`.
  퇴근은 트랜잭션으로 다시 읽어 이미 퇴근이면 안 덮고, 대기 중 퇴근 정정(`pendingCheckOut`·`checkoutStatus` pending/rejected)을 지운다 — `_attCheckOutUpdate`.
- ⛔ **위치 확인 실패 시 즉시 출근 확정 금지**(원장님 12/22 19:38 "1. 차단 (사유 적고 승인요청)") — 위치 못 받음(권한 거부·시간 초과·신호 없음)·범위 밖·오차 초과(±1km 초과)면
  화면 안 사유 창(`_attAskLocReason`, confirm/prompt 금지, 빈 사유는 창이 안 닫힘 `_attValidateLocReason` 2~300자) → `_attSubmitLocRequest` 가 고정 ID 문서에 트랜잭션으로
  `pendingCheckIn(=출근 누른 시각), checkinStatus:'pending', checkinNote:'위치 미확인(원인) — 사유: …', checkinRequestedBy/At, checkinRequestedClientAt, locationRequest:true,
  locationReason, locationFailKind(denied|timeout|no_signal|accuracy|out_of_range), locationFailReason, locationDist/Acc` (계획 `_attPlanLocRequest` — 대기 중이면 dup, 반려면 같은 문서 재요청).
  취소하면 기록 없음. 승인은 STAFF 관리 근태의 기존 ✓ 출근 승인(`_staffApproveCheckin` — checkIn 없는 문서도 확정·지각 계산)·반려, 행 태그 `📍 위치 미확인 출근 승인대기` + 원인·사유 표시.
  승인 대기 중 퇴근은 막고, 그 뒤 위치가 확인돼 정상 출근하면 대기 요청 필드를 지운다. 예전 `locationUnverified` 즉시 출근 경로는 제거.
- 테스트: `node --test test/attendance`.

## 💡 수정요청사항 (홈 공지 아래, 2026-12-17 ~)

- 홈 공지 카드 바로 아래 파란 카드 **💡 수정요청사항** → `#tab-request`(`showTop('request')`). 공지(notices)와 별개 컬렉션 **`staffRequests`**.
- 입력 안내: "요청사항을 적어주면 빨리 반영됩니다". 미완료/전체/완료 필터, 완료 체크(원장·실장은 처리 메모), 삭제는 작성자·원장·실장.
- 규칙: `firestore.rules` `staffRequests` 블록(작성 byEmail=토큰 이메일, 1~500자). 테스트 `test/rules/requests.rules.test.mjs` 17케이스(에뮬레이터).


## 🧾 식사 영수증 OCR (`ocrReceipt`, 2026-12-18 승인번호 오인식 수정)

- 파서·줄 복원 순수 함수는 **`functions/receipt-parser.js`** (index.js 의 `ocrReceipt`·`ocrDailySales` 가 require). Vision DOCUMENT_TEXT_DETECTION + 정규식, LLM 없음.
- 총액 방어: 라벨 뒤·번호 문맥(승인번호·카드번호·TEL·NO·할부·가맹점 등) 앞만 보고, 선행 0 번호·구분자 없는 5자리+·100만 원 초과(`MAX_TOTAL_WON`)는 총액 후보 아님.
  `RECEIPT_EXCLUDE` 는 품목 파서와 공용이라 건드리지 않고 총액 전용 `TOTAL_NUMBER_CONTEXT`/`isTotalToken` 을 따로 둔다.
- 교차검증 `reconcileItems`: 품목 > 총액이면 앞자리 수량 분리(13,900→3,900)로 합이 정확히 맞을 때만 채택, 아니면 큰 품목 제외 + `confidence:'low'` + `parsed.warnings`.
- 줄 복원: 영수증 경로(`layoutLines`)만 띠별 국소 기울기 보정(`applyLocalSlope`) — 표 OCR 은 예전 전역 기울기 그대로.
- 통합앱(`staff.html` `_mealOcrIssues`): 총액 ≥ 100만·품목 > 총액·품목합 > 총액·warnings 이면 금액 칸 자동 채움 없이 빨간 "확인 필요"(잔액 검사와 무관).
- 테스트: `node --test test/receipt` (CU 사고 영수증 좌표·26줄, 정상 영수증 회귀, 화면 하네스).
- `functions/**` 변경은 main push 시 GitHub Actions `Deploy Cloud Functions` 로 배포(수동: Run workflow → only: `ocrReceipt`).

## 🔧 ERP 장비 원가 (`erpEquipment`, 2026-12-19 ERP 1-4)

- ⚠️ `equipment/{id}` 는 **홈페이지 장비 소개(공개 읽기)** 컬렉션이다(about.html·potenza.html 등이 읽음). 원가를 거기 넣거나 규칙을 조이면 홈페이지가 깨진다.
  → 장비 원가는 별도 컬렉션 **`erpEquipment/{eqId}`** — 규칙 `isCostAdmin()`(읽기·쓰기 모두 관리자 계정만).
- 스키마: `{name, kind(laser|rft|ultrasound|other), purchasePrice, maintenance, rentalMonthly, totalShots, shotCost, shotCostManual, tip{itemId, usesPerUnit}, active, updatedAt, updatedBy}`.
- 계산은 **`equipment.js`**(`window.ErpEquipment`, 화면 없음): `calcShotCost`(수동값 우선, 아니면 (구입가+유지보수)÷정격샷, 소수 2자리) ·
  `equipmentCost` · `tipCost`(재고 단가는 `_invUnitPrice` 와 같은 규칙) · `validateEquipment` · `buildEquipmentDoc`.
- 화면: 재고 홈 맨 아래 **🔧 장비 원가 관리 (관리자)**(`equipToolBtn`, `_isCostAdminUser()` 일 때만) → `openEquipmentTool()` 모달(목록 + 등록/수정, 삭제 없음).
  로더 `_loadEquipment(force)` 는 관리자 아니면 Firestore 를 읽지 않는다. 시술별 사용량(equipmentUsage)·ROI 는 Phase 4-4.
- 테스트: `node --test test/erp`.

## 🧾 ERP 시술 마스터 레시피 단위 점검 (2026-12-19 ERP 1-3)

- 시술 마스터(`openProcMaster`) 레시피 행마다 **환산 배지**(`ErpCore.recipePreview` — 예 `30U = 0.3 개`, 실패는 빨강 `⚠ 단위 불일치`/`⚠ 재고 품목 없음`)
  + 모달 상단 `#procMasterMismatchBox`(`ErpCore.recipeMismatches`, 활성 시술 전체) + 시술 줄 `⚠ N`.
- 레시피 행 새 필드: `optional`(선택 사용) · `variancePct`(허용 변동 %) · `baseQty`(저장 시 `toBase` 결과, 환산 불가·품목 없음이면 null).
  시술 문서 새 필드 `doctorInvolved`(👨‍⚕️ 원장 개입, 없으면 true). 기존 행은 false·0·true 로 읽는다.
- 차감 엔진은 ERP 2-3 부터 `baseQty` 를 준비카드 `recipeSnapshot[].plannedBase` 로 받아 쓴다. `optional`·`variancePct`·`doctorInvolved` 는 아직 안 쓴다.
- 테스트: `node --test test/erp` (`test/erp/recipe.test.mjs`).

## 🧪 ERP 품목 메타 정리 도구 (2026-12-19 ERP 1-2)

- 위치: 재고 홈 맨 아래 **🧪 ERP 품목 메타 정리 (관리자)**(`erpMetaToolBtn`, `invProductToolBtn` 과 같은 조건 bizAdmins·adminHigh) →
  `openErpMetaTool()` 모달(`erpMetaToolModal`) — dry-run 리포트 + `runErpMetaApply()`(`_uiConfirm` 후 400건 batch.update) + `copyErpMetaReport()`.
- 계산은 **`erp-admin.js`**(`window.ErpAdmin`, 화면 없음): `planErpMeta(items, {now, by, recipes})` · `buildErpMetaReport(plan, title)`.
  **비어 있는 필드만** 채운다(baseUnit·contentQty/Unit(volumeMl→cc)·itemClass·openPolicy·openValidHours·ledgerStart·products[].packUnit(packQty>1 → '박스')) → 멱등.
  variancePolicy 는 쓰지 않는다(등급 기본표). 등급·개봉정책은 품목명·분류·별칭 키워드 추정(`KEYWORDS`).
- 레시피 단위 점검은 `procedures` 문서의 `recipe[]` 를 적용 후 품목 기준 `ErpCore.toBase` 로 확인해 경고만 낸다.
- 테스트: `node --test test/erp` (`test/erp/admin.test.mjs`).

## 📒 ERP 2-1 원장 통합 쓰기 (2026-12-19)

- 입고(`saveReceiveItem`)는 `inventory` update + `receiveHistory` set + **`inventoryTransactions` set(type:'receive')** 를 한 `db.batch()` 로 commit 한다.
  tx 필드: `itemId, itemName, type, qty(=baseQty, 부호 포함 base 단위·입고 +), unitCost(이번 lot 단가 ?? 기존 단가 ?? 0), balanceAfter, locBreakdown,
  vendorId, vendorName, receiveDate, expiryDate, staffId, staffName, role, createdBy, createdAt(ISO 문자열)`.
- 설정 문서 `settings/erp`: `ErpCore.normalizeErpSettings(data)`(기본값 `ERP_SETTINGS_DEFAULTS` — deductMode 'charting', 등급표 = `DEFAULT_SETTINGS.classes`,
  minLossWon 30000, trend {4, 2, 0.05}, hygieneCostPerCase 1000, leadDays 3). 통합앱 로더 `loadErpSettings(force)` → 캐시 `_erpSettings`, 실패해도 기본값.
  운영 문서는 아직 없다(없으면 기본값).
- 관리자앱 월 업로드 일괄 차감(`revenue.js deductInventoryByRecipes`)은 `_erpDeductMode()` 가 'charting'(문서·필드 없음·읽기 실패 포함)이면
  재고를 건드리지 않고 `inventoryLogs` 에 `auto_deduct_skipped` 만 남긴다. `deductMode:'legacy'` 일 때만 예전 차감.
- 테스트: `node --test test/erp` (`settings`·`deduct-guard`·`receive-tx`).

## ⚙️ ERP 2-2 차감 엔진 v2 순수 로직 (2026-12-20)

- `erp-core.js` 의 **`buildDeductionPlanV2(item, needBase, now)`** · **`buildRefundPlanV2(item, tx, now)`** (+ `invUnitCost`) — 화면·DB 없음, 입력 불변.
  planConsume 필드(fromOpen·closeOpen·newOpen·fromSealed·disposal·openUnits·sealedRemainBase·shortageBase)와 호환 +
  `openBreakdown{openId:사용량}`·`locBreakdown(=fromSealed)`·`openCreated[]`·`openClosed[]`·`expiredOpen[]`·`openTx[](qty 0, action open|close)`·
  `disposeTx[](reason 'residual_single_use', qtyBase, qty=-qtyBase)`·스냅샷 `usageQty/usageUnit/unitCost/costWon`.
- 정책: reuse = 정수 개는 그대로 sealed 차감, 끝자리만 1개 개봉(openValidHours, 기본 24h) / single_use = 개봉 1개의 남은 함량 즉시 dispose, openUnit `disposed` /
  none = base 그리디(재고 많은 장소 우선). 만료(expiresAt<=now) openUnit 은 안 쓴다. 부족하면 `ok:false`+`shortageBase`, 부분 계획 없음.
- 환원: reuse 품목의 active·미만료 openUnit(원 tx openBreakdown 먼저 → 최근 개봉 순, 함량 상한)에 먼저, 나머지는 tx.locBreakdown 역순 → 기본 장소(`defaultLocation`).
- 통합앱 차감 경로는 2-3 에서 교체(아래). 개봉 잔량·폐기 UI 는 2-4, 실사용 차액(chartingPrepAdjust)은 2-5. 테스트: `test/erp/deduct-v2.test.mjs`.

## 🩺 ERP 2-3 차팅 준비완료 v2 차감 · 되돌리기 openUnits 복원 (2026-12-20)

- `chartingPrepComplete(cardId)` 는 **`chartingPrepCompleteV2` 를 부르는 한 줄 래퍼**다. 이상 시 그 줄을 `chartingPrepCompleteV1`(예전 1:1 차감, 남겨 둠)로 바꾸면 롤백.
- 필요량(base): `ErpCore.aggregatePrepNeeds(recipeSnapshot, itemsById)` — 행마다 `actualBase` → 실사용 입력(actualQty≠plannedQty)이면 `toBase(actualQty)`
  → `plannedBase`(시술 마스터 baseQty, `_makeRecipeSnapshot` 이 채움) → `toBase`. 같은 itemId 합산. 환산 불가는 **1:1 로 바꾸지 않고**
  `UNIT:` 오류(`ErpCore.unitErrorMessage`) → "재고 차감 없이 준비 완료로 표시할까요?"(SHORT·NOITEM 과 같은 deductionSkipped 흐름). 확인창은 `_prepAsk`(=`_uiConfirm` 우선).
- 트랜잭션: read(visit → inventory) → `buildDeductionPlanV2` (하나라도 ok:false 면 전체 중단, 부분 쓰기 없음) → write
  inventory `{locations, currentStock=_sumLoc, openUnits(정책 있거나 기존 필드 있을 때만), updatedAt}` +
  `inventoryTransactions`: `procedure_use`(qty·baseQty 음수 base, usageQty/Unit, unitCost, costWon, balanceAfter, locBreakdown, openBreakdown,
  plannedBase, reason 'planned'|'actual_at_prep', visitId/procId/cardId/orderId, staffId/staffName/role, createdBy/At) +
  `plan.openTx[]` → type `open`(qty 0, action open|close, useTxId) + `plan.disposeTx[]` → type `dispose`(reason residual_single_use, qtyBase, qty 음수, unitCost).
  카드에 `deductionTxIds`(모든 tx id)·`plannedBaseSnapshot{itemId:base}`·`actualRecorded`. 쓰기 전 `_erpPlain`(undefined 제거).
- 되돌리기(`chartingPrepRevert`)·방문 삭제(`_refundVisitDeductions`): `procedure_use` tx 마다 `buildRefundPlanV2` 를 품목별로 누적(`_erpPlanRefunds`) →
  openUnits·locations 복원, **원본 tx 1건당 refund tx 1건**(qty 양수, balanceAfter, locBreakdown=toSealed, openBreakdown, refundedFrom=원본 tx id, refundReason prep_revert|visit_delete).
  open·dispose tx 는 예외 없이 건너뜀(폐기분은 환원하지 않음). 개봉 잔량이 함량만큼 꽉 차도 openUnit 은 active 로 남는다(정리 UI 는 2-4).
- 테스트: `node --test test/erp` (`test/erp/prep-v2.test.mjs` — 가짜 트랜잭션: 소분·잔량 선소진·SHORT 무쓰기·단위 불일치·dispose·refund·방문 삭제).

## 🧪 ERP 2-4 개봉 잔량 · 만료 폐기 UI (2026-12-20)

- 순수 헬퍼(`erp-core.js`): **`summarizeOpenUnits(item, now?)`** → `{active, expired, closed, totalActiveUsage, totalExpiredUsage, hasExpired}`
  (active = status 'active'·잔량>0·만료 전(expiresAt 없으면 만료 전), expired = active 인데 expiresAt<=now, 닫힌 것은 `closed` 에만 · openedAt 오래된 순 · 입력 불변) ·
  **`buildDisposeOpenPlan(item, openId, now?, reason='expired_open')`** — 없으면 `OPEN_NOT_FOUND`, 닫힘/잔량 0 이면 `OPEN_NOT_ACTIVE`.
  닫힘 규칙은 엔진과 같이 **배열에서 지우지 않고** `status:'disposed', remainingQty:0, disposedQty, disposedAt, closedAt, closeReason(=reason)` 로 남긴다.
  `disposeTx{type:'dispose', reason, openId, openUnitId, loc, qtyBase, qty:-qtyBase, usageQty:-잔량, usageUnit, unitCost:invUnitCost, costWon}`.
- 화면(`staff.html`): 품목 수정 모달 `#invOpenUnitsSection` ← `renderInvOpenUnitsCard(itemId)`(openPolicy 'none' 이고 openUnits 없으면 숨김, 만료 🔴 → 사용 가능 🟢, 최근 닫힘 3건 회색).
  [🗑 폐기 기록] → `disposeInvOpenUnit(itemId, openId, reason)`: `_uiConfirm` → `db.runTransaction`(inventory 재읽기 → plan → inventory `{openUnits, updatedAt}` +
  `inventoryTransactions` dispose 1건 `{itemId, itemName, type, reason, qty, qtyBase, baseQty, usageQty, usageUnit, unitCost, costWon, balanceAfter(=currentStock), openUnitId, openId, loc, staff*, createdBy, createdAt}`).
  **sealed locations·currentStock 은 건드리지 않는다.** 미만료 잔량 수동 폐기는 reason `manual_dispose`.
- 재고 홈: 만료 건수 ≥1 이면 **⏰ 만료 개봉 잔량** 카드(`_invExpiredOpenCount`, 배지 속성 `data-expired-open-badge` — 구매요청 배지와 분리) → `showInvListExpiredOpen()`(필터 `_invForceExpiredOpen`).
  품목 행 칩 `_invOpenChip`: ⏰ 만료 N / 🧪 개봉 N → `openEditItemModal(id,{focusOpen:true})`.
- 2-3 의 single_use 잔량 dispose tx 는 usageQty 가 양수로 남아 있다(2-4 dispose 는 음수). 집계 시 qty(base, 음수)를 기준으로 쓴다.
- 테스트: `node --test test/erp` (`test/erp/open-ui.test.mjs`).

## 📝 ERP 2-5 실사용 차액 기록 · 당일 잠금 (2026-12-20)

- 순수 헬퍼(`erp-core.js`): **`isPrepAdjustLocked(card, visit, now?)`** — 기준 시각 `card.doneAt → card.preparedAt → visit.visitDate → visit.date → visit.createdAt`
  를 한국 시간 날짜(`kstDateOf`, UTC+9)로 바꿔 오늘(KST)과 다르면 잠김. 기준이 없으면 잠김. (원장님 확정 전 기본값: 당일 자정까지 수정, 익일 잠금)
  **`buildAdjustPlanV2(item, deductedBase, actualBase, prevTx, now?)`** — diff = round4(actual − deducted). |diff|<1e-6 → `noop`.
  diff>0 → `buildDeductionPlanV2(item, diff)` (개봉 잔량 선소진·소분 개봉·single_use 폐기 그대로, SHORT 면 `ok:false, shortageBase`) /
  diff<0 → `buildRefundPlanV2(item, {...prevTx, qty: diff})` (openUnits 먼저 → prevTx.locBreakdown 역순 sealed).
  반환 `qty`(부호 base: 차감 −, 환원 +)·`usageQty`(같은 부호)·`costWon`(추가 사용 +, 환원 −)·`locationsAfter`·`openUnits`·`openTx[]`·`disposeTx[]`·`tx`.
- 화면(`staff.html`): 준비카드 `_cePrepCardHtml` — prepared/done · 차감된 카드(`deductionTxIds` 있음, `deductionSkipped` 아님)에 **📝 실사용 기록**
  (기록 후 `📝 실사용 수정` + 머리 `📝실사용` 배지), 잠기면 **🔒 당일 마감**. → `openPrepAdjustModal(cardId)`(화면 안 창, 행별 수량) → `chartingPrepAdjust(cardId, [{idx, qty}])`.
  준비 전 수량칸(`chartingPrepUpdateQty`)은 예전처럼 prepared/done 에서 잠겨 있다.
- `chartingPrepAdjust`: ① 트랜잭션 밖에서 읽어 미리보기 → `_prepAsk` 로 차액 요약(예 `보톡스 100U: 0.3 → 0.2 개, +0.1개 환원`) →
  ② `db.runTransaction` 에서 visit → 카드 원장 tx → inventory 를 다시 읽고 다시 계산, 미리보기와 차액이 다르면 `CHANGED` 로 중단, 잠금도 서버 카드로 다시 판정.
  하나라도 SHORT·단위 불일치(`unitErrorMessage`, 1:1 금지)·품목 없음이면 전체 중단(부분 쓰기 없음).
  쓰기: inventory `{locations, currentStock, openUnits(정책 있거나 기존 필드 있을 때), updatedAt}` + `inventoryTransactions` **adjust 1건/품목**
  `{type:'adjust', reason:'actual_diff', adjustsTxId(=그 품목 procedure_use tx id), qty, baseQty, usageQty, usageUnit, unitCost, costWon, balanceAfter,
  locBreakdown, openBreakdown, deductedBase, actualBase, visitId, procId, cardId, orderId, staff*, createdBy, createdAt}` + 필요 시 open/dispose tx(`adjustTxId` 연결)
  + 카드 `recipeSnapshot[].actualQty/actualUnit/actualBase`, `actualRecorded:true`, `adjustTxIds[]`(누적), `adjustedAt/By`. 전부 noop 이면 tx 없이 카드만 저장.
- **기차감량 기준 = 원장**: 카드 `deductionTxIds + adjustTxIds` 문서 중 type `procedure_use`·`adjust` 의 `−qty` 합(품목별). open(qty 0)·dispose(폐기)는 빼고,
  adjust 는 부호 그대로 한 번만 더해서 재수정해도 이중 계산이 없다.
- 되돌리기·방문 삭제(`_erpPlanRefunds`)는 adjust 도 받는다: 환원 adjust(qty>0) 합을 품목별 공제액으로 procedure_use·추가차감 adjust 환원량에서 빼고,
  추가차감 adjust(qty<0)는 1건당 refund 1건. 되돌리기는 `adjustTxIds:[]` 로 비운다.
- 테스트: `node --test test/erp` (`test/erp/adjust-v2.test.mjs`).

## 📏 ERP 3-2 실사 v2 — 이론재고 · 허용오차 막대 · stockCounts 정산 (2026-12-20)

- 순수 로직(`erp-core.js`): **`stockCountTheory(item, txList, now)`** → `{theoreticalBase, source:'ledger'|'system', firstPeriod, windowFrom, systemBase}`
  (ledgerStart 없으면 시스템 재고 = currentStock + 개봉 잔량 base 로 대신하고 source 'system') ·
  **`stockCountRow({item, locInputs|actualBase, txList, unitCost?}, {now, settings})`** — 입력한 장소만 덮어쓰고 나머지 장소는 그대로,
  실재고 = 봉인 합 + 개봉 잔량(active·만료 포함, remainingQty÷contentQty). errorBase = 실 − 이론, allowedBase = `allowedError`, flagged = `evalSingleGap().triggered`,
  `lossWon = round(−errorBase × unitCost)`(부족 +, 과잉 −), `bar = errorBar(err, allowed)`(fillPct 100% = 허용치 2배) ·
  **`buildStockCountPlan(entries, {now, settings, countId, type, staffId, staffName, role, notes})`** → `{countDoc, rows, txs, inventoryUpdates, summary}`.
  오차 ≠ 0 품목만 tx(`audit_loss`|`audit_gain`, reason 'stock_count', qty=baseQty=errorBase, costWon=lossWon, balanceAfter, locBreakdown, countId…).
  기초점 없던 품목은 `ledgerStart{at=제출 시각, qty=실재고, source:'stock_count'}` 를 같이 쓴다(at == tx.createdAt 이라 이후 이론재고에 이중 합산 안 됨).
  `stockCountTypeOf(items, activeTotal)`: 활성 80%↑ monthly_all / 전부 high_value weekly_high / 그 외 spot.
- 화면(`staff.html` 재고 실사 목록): 품목 행마다 `#inv-sc-{id}` 3칸(이론재고 / 실재고 / 오차 + 허용 막대, 🚩 허용 초과) + 배지
  "기초점 없음 · 시스템재고 기준" / "기초점 이전 이력 없음"(기초점 이후 첫 실사). 원장은 `_scLoadTx`(가장 이른 ledgerStart 이후 tx 한 번 조회).
- **`onInvInput` 은 더 이상 inventory 를 쓰지 않는다** — `auditInputs` + 임시저장(localStorage `lumi_stock_count_draft_v1`, 가능하면 `stockCountDrafts/{countId}`)만.
  탭을 다시 열면 `_scRestoreDraft()` 가 같은 직원·7일 이내 draft 를 복원.
- 제출 `submitInventoryAudit()`: 재고 문서 먼저 읽기(서명 `_scSig`) → 원장 tx 읽기 → 미리보기 `_uiConfirm` → 90품목씩 `db.runTransaction`
  (read stockCounts·inventory → 서명이 바뀌었으면 `CHANGED` 중단 → write `stockCounts/{countId}`(items 누적, status partial|done, txIds) +
  audit tx + inventory `{currentStock, locations, lastAuditAt/By, lastStockCountAt/Id, ledgerStart?}` + 호환 `inventoryLogs`(type 'audit')·`inventoryAudits`(actualStock=확정 재고) + 마지막에 draft 삭제).
  같은 countId 로 재제출하면 `lastStockCountId` 가 같은 품목은 건너뛴다(부분 성공 후 재시도 안전).
- 규칙은 ERP 3-4 에서 추가(아래 🔐 절). 제출 문서에 `byEmail`(제출자 토큰 이메일, 소문자)을 남긴다 — 규칙이 강제한다. **규칙이 운영에 배포되기 전엔** 권한 거부로 전체 롤백·입력 유지.
- 범위 밖: stockAlerts upsert·🚨 알림 탭(3-3), 규칙(3-4), 주간 high_value 스팟 진입 필터(3-5).
- 테스트: `node --test test/erp` (`test/erp/stock-count.test.mjs` — 순수 15 + 통합앱 하네스 6).

## 🚨 ERP 3-3 비정상 재고 알림 · stockAlerts (2026-12-20)

- 순수 로직(`erp-core.js` ⑦): **`isStockAdmin(staff, erpSettings)`** = 원가 관리자(`staff.isCostAdmin` 또는 기본 `clinic.lumi@gmail.com`) ∪ adminHigh(`staff.isAdminHigh`/`adminHighEmails`) ∪ `settings/erp.visibleAlert`(이메일 배열, 소문자 비교) ·
  **`collectStockAlertInputs`**(원시 데이터 → 입력: 최근 24h 실사 행 · `weeklySeriesFromCounts`(stockCounts → KST 주별 오차) · 카드 기준 기대/기록 소진·차감 스킵 · 무단 adjust · audit_loss 패턴 이벤트 · tx 요약) ·
  **`buildStockAlertsPlan`** → `{alerts, upserts[{id, op:create|update, doc}], evaluations, summary}` ·
  **`resolveStockAlertUpsert`/`mergeStockAlert`/`findRecentStockAlert`** · **`applyStockAlertAction`** · **`summarizeStockAlerts`**.
- 규칙 → 알림: single_gap(실사 행) · trend(주별 시계열) · unrecorded_out(triggered, info 사유 제외) · **missing_deduction(evalUnrecorded 의 info 사유를 별도 `level:'info'` 알림)** ·
  pattern(품목별 요일·시간대·준비자·시술자 신호 + 전체 실행의 같은 주 같은 계열 → `itemId:'brand:{계열}'` high). 패턴 estLossWon 은 0(단발·추세와 이중 합산 방지).
- 중복 방지: `alertKey = rule|itemId`. 24시간 안 같은 alertKey 문서가 있으면 그 문서를 갱신(status·reviewedBy·memo·history·createdAt 보존, `hits+1`).
  문서 id `sa_{rule}_{itemId}_{KST YYYYMMDD}` — 트랜잭션은 `stockAlertCandidateIds`(오늘·24시간 전 날짜) 두 문서만 읽으면 된다.
- 스키마 `stockAlerts/{id}`: `alertId, alertKey, createdAt, updatedAt, rule, level, itemId, itemName, itemClass, baseUnit, window{from,to}, observedBase, expectedBase, errorBase,
  allowedBase, errorPct, estLossWon, evidence{countId, weeks, pattern, reasons, tx}, message, status, reviewedBy, reviewedAt, memo, hits, history[]`.
- 상태 전이: new → reviewed(memo 선택) · new|reviewed → dismissed(**사유 필수**) · reviewed|dismissed → new(reopen, 처리 칸 비움, 이력은 남김) · 같은 상태·dismissed→reviewed 는 거부.
- 화면(`staff.html`): 홈 `관리` → **🚨 비정상 재고 알림**(`topHomeStockAlertBtn`, new 배지 `stockAlertNewBadge`) → `tab-stockAlerts`(`showTop('stockAlerts')`, 라우터 가드 `_isStockAdminUser()`).
  요약(30일 high/medium · 손실 합) · 필터 new/reviewed/dismissed/전체 · 펼침 근거(주별 오차 표·패턴 분포·근거 사유·관련 원장 요약) · [✓ 확인함] / [무시(사유)](화면 안 입력칸) + `_uiConfirm`.
  생성: 탭 진입(`_initStockAlerts` → `_saGenerate`) · 실사 제출 성공 후(`submitInventoryAudit` → `_saGenerate({countRows:preview.rows, countId})`, 백그라운드). 처리: `_saAct`(트랜잭션 read → apply → update).
- `stockAlerts` 규칙은 ERP 3-4(`isStockAdmin()`). 배포 전 permission-denied 는 잡아서 "규칙 미배포(ERP 3-4)" 배너 + 계산 미리보기만 보여 준다.
- 테스트: `node --test test/erp` (`test/erp/stock-alerts.test.mjs` — 순수 16 + 통합앱 하네스 5).

## 🔐 ERP 3-4 Firestore 규칙 (2026-12-20)

- `isStockAdmin()` = `isCostAdmin()` ∪ `settings/adminHigh.emails` ∪ `settings/erp.visibleAlert` — `erp-core.js isStockAdmin` 과 같은 기준.
  두 문서 모두 `exists` 가드 + `get('필드', [])` 라 문서가 없어도 예외 없음. 토큰 이메일을 `lower()` 해서 비교하므로 목록은 소문자로 넣는다.
- `stockCounts`: 목록·수정·삭제는 isStockAdmin. 직원은 create(`byEmail` = 본인) + 본인 문서 get(없는 문서 get 포함 — 제출 트랜잭션이 먼저 읽음)
  + 본인 `status:'partial'` 문서 update(90품목 분할 제출 누적). `done` 이 되면 제출자도 못 고친다.
- `stockCountDrafts`: 직원 전원 읽기·쓰기. `stockAlerts`: isStockAdmin 전용.
- `erpEquipment`: 읽기·쓰기 모두 `isCostAdmin()` 유지(구입가 = 원가 데이터, treatmentCosts 와 같은 정책).
- `settings/erp`: 직원 읽기, 쓰기는 `isCostAdmin() ∪ adminHigh`. visibleAlert 만 가진 계정은 못 쓴다(스스로 권한 목록을 늘리지 못하게). 다른 settings 문서는 예전처럼 직원 쓰기.
- 테스트: `firebase emulators:exec --only firestore --project lumiclinic-c1a95-test "node test/rules/erp.rules.test.mjs"` (14케이스).

## 💎 ERP 3-5 주간 고가 스팟 실사 · weekly_high 시계열 → trend (2026-12-20)

- 진입: 재고 홈 **💎 주간 고가 실사** 카드(`showInvListWeeklyHigh`) 또는 실사 목록 상단 3행 `#scModeBar` 의 **[💎 주간 고가 스팟 실사]** 토글(`toggleScWeeklyMode`).
  켜면(`_scWeeklyMode`) 목록·진행률이 `ErpCore.isHighValueItem`(itemClass 'high_value' · 단종 아님)만 보이고, 배지가 💎 / 📦 전체 실사 / 🔎 수시 점검 으로 바뀐다(`_scCurrentType`).
  고가 품목 0건이면 "ERP 1-2 메타 정리 도구로 등급 지정" 안내. 홈으로 나가면(`showInvHome`) 모드가 꺼진다.
- 제출 유형 `ErpCore.resolveStockCountType(mode, items, activeTotal)`: 💎 모드면 `weekly_high`, 아니면 자동(monthly_all | spot).
  ⚠️ 자동 판정이 weekly_high(센 품목이 모두 고가)여도 **spot 으로 낮춘다** — 1~2품목 수시 점검이 주간 시계열에 섞이지 않게(weekly_high 는 명시적으로만). `stockCountTypeOf` 자체는 그대로.
  💎 모드 제출은 고가 품목 입력만 정산하고, 다른 품목 입력은 새 countId 로 임시저장에 남긴다(끝난 stockCounts 문서는 done 이라 다시 못 씀).
- 직전 실시일: 제출 때 inventory 에 `lastStockCountType` + (weekly_high 면) `lastWeeklySpotAt/Id` 를 남긴다. 일반 직원은 stockCounts 목록을 못 읽어서(규칙 3-4)
  `ErpCore.lastWeeklySpotInfo(items, countDocs, now)` 가 품목 필드 + (관리자면) 최근 56일 stockCounts weekly_high 중 최근을 쓴다. 7일 지나면 "이번 주 실사 필요".
- 시계열: `buildWeeklyErrorSeries(countDocs, itemId, {weeks=8, types=['weekly_high'], now})` — KST 주(월요일) 단위, 같은 주 여러 번은 errorBase 합,
  theoreticalBase 는 그 주 마지막 값, **안 센 주는 0 으로 채우지 않고 뺀다**(부족분은 다음 실사 오차에 그대로 들어옴) + `gapWeeks`. 항목 `{week, from, to, date, errorBase, theoreticalBase, actualBase, countId, countIds, counts, source, gapWeeks}`.
  `buildWeeklyHighSeriesByItem` → `mergeWeeklyHighSeries(weeklyByItem, hi, {settings})`: weekly_high 표본이 `trend.weeks`(4) 이상인 고가 품목만 그 시계열로 교체, 아니면 3-3 시계열 그대로.
- 연결: `_saGenerate` 가 collectStockAlertInputs 뒤에 위 병합을 끼운다 → `buildStockAlertsPlan` 의 evalTrend → `rule:'trend'` (alertKey·문서 id·24h upsert 는 3-3 그대로, 근거 `evidence.weeks[].source='weekly_high'`).
  실사 제출 성공 뒤 백그라운드로 돌기 때문에 stockAlerts 쓰기가 막혀도(규칙 미배포) stockCounts 정산은 이미 끝나 있다.
- 테스트: `node --test test/erp` (`test/erp/spot-audit.test.mjs` — 순수 10 + 통합앱 하네스 6).

## 📊 ERP 4-1 시술별 ROI 순수 계산 엔진 (`erp-roi.js`, 2026-12-20)

- **`erp-roi.js`**(`window.ErpRoi`, 화면 없음) — 의존 `ErpCore`(toBase·invUnitCost·normalizeErpSettings)·`ErpEquipment`(calcShotCost·tipCost). 브라우저에서는 두 파일 뒤에 읽는다. 화면 연동은 4-2.
- 진입 **`computeProcedureRoi(visits, txs, procedures, erpEquipment, period, opts)`** — opts `{inventory, vouchers, procedureTimes, settings, doctorInvolved, categories, locations, filter}`.
  procedures 는 맵/배열(procedures 문서 + 수가표 파생 name·category·price·procMin 합본). variant 키 `procId|doc|nodoc`(procId 없으면 `name:정규화명`).
- 매출(`orderRevenue`/`attributeOrderRevenue`): 오더 = `consultSection.confirmedOrders ?? confirmedOrders`, 기간 = visitDate → date → card.preparedAt(KST, 경계 포함).
  single = price ?? priceWon(0원 그대로) · 금액권(voucher.type 'amount', 문서 없으면 orderType 'amount') = voucherAmountUsed · 회차권·S/V = voucher.price ÷ totalSessions.
  totalSessions ≤ 0·바우처 없음 → 매출 0 + warning, 건수엔 포함.
- 재료원가(`txMaterialCost`/`attributeCardMaterialCost`): cardId(없으면 visitId|procId) 귀속. procedure_use·dispose(residual_single_use 만) = |qty| × unitCost(없으면 invUnitCost).
  **adjust 는 부호 유지**(−qty × unitCost — 환원 adjust 는 원가를 줄인다). refund 된 원본 tx(refundedFrom)는 제외. tx 없는 카드는 레시피 표준원가(`standardMaterialCost`) — `materialCostSource` actual_tx|standard_fallback|mixed.
- 장비(`computeEquipCost`): 선택 입력 `procedures.equipmentUsage[{eqId, shots, uses}]` → 없으면 `equipCostPerUse` → 0. 샷당 원가는 calcShotCost, 계산 불가면 저장된 shotCost.
- 시간: 계획 = minutes → procMin. 원장 = `doctorMin`(선택 입력) → minutes → procMin. procedureTimes/main 오더명(`_ptNorm` 규칙) 표본 ≥3 이면 시술시간을 실측 평균으로 대체(`timeReplaced`), 원장 시간은 계획값 유지.
  doctorInvolved=false → doctorHourlyMargin null. n<3 → lowSample. 위생비 = settings.hygieneCostPerCase(기본 1,000) × n.
- 테스트: `node --test test/erp` (`test/erp/roi.test.mjs` 14건 — 보톡스·토닝·필러 고정 시나리오 포함).

## 📊 ERP 4-2 경영 대시보드 탭 · 시술 ROI 표 (2026-12-20)

- 위치: 홈 `관리` → **📊 경영 대시보드**(`topHomeErpDashBtn`) → `#tab-erpDashboard`(`showTop('erpDashboard')`).
  노출 = `_isStockAdminUser()`(ErpCore.isStockAdmin — 원가 관리자 ∪ adminHigh ∪ settings/erp.visibleAlert). 홈 카드는 `_saApplyHomeUi()` 가 🚨 알림 카드와 같이 켜고 끈다.
  권한 없는 계정이 라우터로 들어와도 `ErpDashTab.init` 이 **Firestore 를 읽지 않고** 안내만 그린다(alert 없음).
- 코드: 화면 **`erp-dashboard-tab.js`**(`window.ErpDashTab`) — staff.html 은 마운트 지점·홈 카드·라우터 두 줄·스크립트 태그만.
  스크립트 순서: `equipment.js` → `erp-core.js` → **`erp-roi.js?v=20261220g`** → `erp-dashboard-tab.js?v=20261220g` (4-3 에서 둘 다 g 로 갱신).
- 화면용 순수 헬퍼는 `erp-roi.js` 끝(4-1 계산 함수는 그대로): `dashboardPeriod(kind, now, custom)`(this_month 기본 | last_month | last_30 | last_90 | custom — KST, 양 끝 포함,
  역전은 맞바꿈 `swapped`, 형식 오류는 이번 달 + `error:'INVALID_RANGE'`) · `periodQueryBounds`(visits `date` 문자열 범위, tx `createdAt` ISO — to 다음날 + 여유 1일 전) ·
  `ROI_COLUMNS`(11컬럼) · `sortRoiRows`/`nextSort`/`sortArrow`(기본 총 순마진 ▼, null 은 항상 아래) · `roiTopChips`(💎 총 순마진 Top5 · ⏱ doctorHourlyMargin Top5 ·
  📉 마진율<30% 또는 재료 원가율≥40% 또는 매출 0·원가 발생) · `fmtWon/fmtPct/fmtMult/fmtMin/fmtCell` · `formatCategorySubtotal` · `buildRoiTable`(카테고리 합계 행 토글, 칩 필터 중이면 보이는 행으로 소계 재합산) ·
  `dashboardSummary` · `buildRoiProcedures(feeData, procDocs)`(수가표 명칭·분류·price·procMin + procedures 문서 필드) · `voucherRefsOf` · `canViewDashboard` ·
  `buildRoiDetail(key, ctx)`(매출 구성 · 실차감 vs 표준 폴백 · 장비 · 위생비 · BOM).
- 데이터 읽기(컬렉션별 실패 허용 → 빈 값 + 상단 노란 안내): visits(`date` 범위 + `visitDate` 범위 합침, `_migrateVisit` 적용) · inventoryTransactions(createdAt 범위) ·
  procedures · erpEquipment(규칙상 원가 관리자만 — 다른 stockAdmin 은 장비원가 0 + 안내) · procedureTimes/main · settings/erp(`loadErpSettings`) · vouchers(voucherRef 문서별 get) · 재고(`_ensureInvItems`) · 수가표(`ensureFeeData`).
- 매출 구성의 현금/카드: 차팅 오더에 결제수단 필드가 없어 단건은 '결제수단 미기록'으로 묶는다(오더에 `payMethod:'cash'|'card'` 가 있으면 나눔).
- 서브 탭: 시술 ROI(구현) / 제품·브랜드 ROI(4-3) / 로스·누출(4-3 + 🚨 알림 바로가기) / 발주 최적화(준비 중).
- 테스트: `node --test test/erp` (`test/erp/dashboard.test.mjs` — 순수 8 + 탭 하네스 2).

## 📦 ERP 4-3 제품·브랜드 ROI · 데드스톡 · 로스율 · 브랜드 단가 비교 (2026-12-20)

- 순수 함수는 **`erp-roi.js` 끝(4-3 블록)** — 4-1·4-2 함수는 그대로 두고 `attributeOrderRevenue`·`txMaterialCost` 를 호출만 한다.
  - **`computeProductRoi(items, txs, visits, vouchers, period, opts)`** — items/vouchers 는 배열·맵 모두, period `{from|start, to|end, days?}`,
    opts `{receiveHistory, stockCounts, now, procedures}`. 반환 `{period, now, deadstockDays, rows[], summary}`.
    행: `purchaseWon`(기간 receive tx |qty|×단가, receive tx 가 없을 때만 receiveHistory totalQty×unitPrice — `purchaseSource`) ·
    `consumeCostWon`(procedure_use·dispose 절댓값 + adjust 부호 유지) · `attributedRevenueWon`(카드 매출 × 카드 재료원가 중 품목 비중, 카드 원가 0 이면 배분 안 함) ·
    `productRoi` · `revenueOverPurchase` · `turnover`/`turnoverAnnual`/`doh` · `disposeLossWon`/`disposeByReason` · `deadstock`/`lockedCapitalWon` · `status` · `topUses`(시술 Top 3).
  - 환원 쌍 제외 `excludeRefundedPairs`: `refundedFrom`|`reverses` 가 가리키는 원본 + 환원 tx 자신 + `refunded:true` 를 모두 뺀다.
  - 재고 base = `stockNowBase(item)` = currentStock(없으면 locations 합) + 개봉 잔량(active·만료 포함) ÷ 함량.
  - 회전율 = 기간 **사용량**(procedure_use + adjust, 폐기 제외) ÷ 평균재고((기초+기말)/2). 기말 = 현재고 − 기간 뒤 원장 변동,
    기초 = 기간 시작 7일 전~시작일의 stockCounts 실사(그 뒤~시작 전 원장 보정) → 없으면 기말 − 기간 순변동(원장 전 type) → 기간 원장이 없거나 음수면 기말(현재고 근사).
    `openingSource` stock_count|ledger|current. 연환산 = ×365/기간일수, DOH = 기간일수 ÷ 회전율(사용 0 → null).
  - 데드스톡 = now 기준 최근 90일 procedure_use·adjust 0건 + 현재고 > 0. 잠긴 자본 = 현재고 × invUnitCost.
    과다(⚠️) = DOH > 180 또는 targetStock×2 초과(목표 없으면 safetyStock×4 초과). 재고·기간 활동 둘 다 없는 품목은 행에서 뺀다(단종 포함).
  - 폐기 묶음 `DISPOSE_GROUPS`: expiry(expired·expired_open) · residual(residual_single_use) · manual(manual_dispose·damaged) · 그 밖 사유는 원문.
  - **`buildBrandComparison(items, {itemId, includeDiscontinued})`** — products[] 1개 = 1행(없으면 품목 1행). 브랜드 = brand → vendorName → vendor → productName.
    원/기본단위 = unitPrice → packPrice÷packQty(품목 행은 invUnitCost), 원/사용단위 = ÷ contentQty. 사용단위별 그룹(함량 없음은 마지막), 싼 순.
  - **`summarizeLossAndDeadstock(productResult, txs, items, period, {totalMaterialCostWon})`** — 기간 dispose 전체(사유별) + audit_loss(costWon 우선) →
    `lossRatePct = (폐기 + 실사 부족) ÷ 총 재료원가(기본 rows 소비원가 합)`. audit_gain 은 따로 보여 주고 상계하지 않는다. 데드스톡 수·잠긴 자본 합·목록.
  - 표 헬퍼: `PRODUCT_COLUMNS`(9) · `PRODUCT_DEFAULT_SORT`(귀속매출 ▼) · `sortProductRows`/`nextProductSort` · `fmtDays`/`fmtTurnover`/`fmtUnitPrice`/`fmtProductCell`.
- 화면(`erp-dashboard-tab.js`): [제품·브랜드 ROI] 요약 4칸 + 정렬 표(행 → `openProductDetail` 화면 안 모달: 사용처 Top 3 · 폐기 사유별 · 제품 단가 비교) +
  토글 `toggleSection('dead'|'brand')`(💤 데드스톡 목록·합계 / 🏷️ 단가 비교). [로스·누출] 로스율·폐기 사유별 표·실사 부족 합계 + 🚨 알림 바로가기.
  상단 요약에 **폐기·부족 손실 / 데드스톡(잠긴 자본)** 타일. 제품 계산은 `computeProduct()` 에서 따로 try — 실패해도 시술 ROI 는 그대로.
- 읽기(`loadData`): 재고는 `_ensureInvItems()` → 비면 `inventory` 직접 조회 · 원장은 기간 + **최근 90일**(createdAt ≥ now−91일, 실패하면 데드스톡 섹션에 경고) 합집합(id 중복 제거) →
  `data.productTxs`. 시술 ROI(4-2)는 예전처럼 기간 원장(`data.txs`)만. `receiveHistory`(receiveDate 범위) · `stockCounts`(기간 시작 8일 전 ~ 시작 다음날, 실패 무시).
- 테스트: `node --test test/erp` (`test/erp/product-roi.test.mjs` — 순수 8 + 탭 하네스 2).


## 🔔 문의 숫자 배지 1/2 — PWA · SW setAppBadge · 문의 알림 토큰 (2026-12-21)

- 통합앱은 홈 화면 웹앱: `manifest.webmanifest`(start_url·id `/staff.html`, standalone, `icons/icon-192·512.png`) + staff.html `<head>` 의 apple-mobile-web-app 메타. iOS 16.4+ 는 홈 화면에 추가한 앱에서만 웹 푸시·배지.
- `firebase-messaging-sw.js`: `data.type === 'crm_inquiry'` 면 `data.badgeCount`(서버 절대값)로 `setAppBadge`(0 → clear). ⚠️ `payload.notification` 이 있으면 Firebase SDK 가 핸들러 전에 이미 알림을 띄우므로 **data 전용 메시지일 때만 직접 showNotification**(tag `lumi-crm-inquiry`). 그 밖의 type(closing·missedCheckout·없음)은 예전 그대로, 배지 안 건드림.
- 토큰: CRM 탭 헤더 **🔔 문의 알림 받기**(`enableCrmInquiryPush`) → `fcmTokens/{token}` `crmInquiry:true`(+adminHigh 면 `adminHigh:true`). 관리자 `enableAdminPush` 도 `crmInquiry:true` 를 같이 merge. 허용된 기기는 로그인 때 `_fcmSilentRefresh` 가 조용히 재등록. localStorage `lumi_fcm_crm`·`lumi_fcm_admin`.
- 포그라운드 배지: iframe `{type:'lumi-crm:badge', count}`(`CrmTab.lib.parseBadgeMessage` — 고정 출처·우리 iframe·0 이상 숫자만) + `refreshCrmBadge()` = `GET {CRM_ORIGIN}/api/badge`(로그인·focus·visible·CRM 진입; 실패 무시). 적용은 부모 창에서만 `CrmTab.applyBadge`, 저장 `lumi_app_badge_count`. 로그아웃 시 배지만 지움.
- 알림 클릭 링크 `staff.html?open=crm` → 로그인 후 `_openFromQueryOnce()` 가 CRM 탭을 한 번 열고 쿼리 제거.
- 서버 쪽(푸시 발송·/api/badge·postMessage)은 lumi-crm 2/2. 테스트: `node --test test/crm`.

## 🎨 통합앱 모바일 UI (2026-12-21 · Slack iOS 벤치마킹)

- **폭 < 768px 에서만** 켜진다(`@media (max-width:767.98px)` + `body.mui-on`). 768px 이상은 예전 헤더(THE CLINIC/LUMI·이름·⚙·LOGOUT) + 꽉 찬 하단 탭바 11개 그대로.
- 디자인 토큰(주니 팀장 ui-ref-1221): `--sp-1/2/3`=8/16/24px(묶음 안 8 · 묶음 사이 24) · `--tap-min:48px` · `--tap-gap:8px` · `--app-header-h:56px` · `--app-tabbar-h:60px` · `--app-tabbar-gap:10px` · `--fab-size:54px`. 새 모바일 UI 는 이 값만 쓴다.
- 코드: **`mobile-nav.js`**(`window.MobileNav`, 순수 — `buildMobileTabs`·`activeTabFor`·`quickCards`·`moreSections`·`fabActions`(=`fabItems`)·`activeTabFor`(=`tabForView`)·`reachableLegacyTabs`·접힘 상태 직렬화) +
  **`mobile-ui.js`**(`window.MobileUi`, 화면 연결). staff.html 은 스타일 한 덩어리(`🎨 모바일 UI` 주석) · 마운트 지점(`#muiQuick`·`#tab-more`/`#muiMoreBody`·`#muiFab`·`#muiAvatarBtn`) · 훅 몇 줄만.
- 구성: ① 헤더 = 원형 로고(`/icons/icon-192.png`) + "루미의원" · 오른쪽 프로필 알약(⚙ `#btnAdminSettings` 재사용 + 아바타 → 내 계정 시트: 내정보·관리자 설정·더 보기·로그아웃).
  ② 홈 맨 위 퀵 카드(대기 문의 · 오늘 공지 · 수정요청 · 출퇴근 · 구매 요청함 — 권한 있는 것만, 가로 스크롤). ③ 홈 섹션 6개 아코디언(`data-mui-acc` · `aria-expanded` · `localStorage.lumi_home_collapsed_v1`).
  ④ + 버튼(빠른 등록 시트: 수정요청·공지·비품요청·구매요청함·시술준비·파인샷). ⑤ `#mainBottomNav` 안 `.mui-tab` 알약 탭바(예전 `.nav-item` 은 모바일에서만 숨김). ⑥ `#tab-more`(`showTop('more')`) 환경설정형 리스트.
- 탭: 홈 · 상담(CRM 권한 + `CrmTab.origin()`) · 재고(visibleTabs 에 inventory 또는 공용계정) · 근태(개인계정 + attendance) · 더 보기(항상 마지막). 공용계정 = 홈·재고·더 보기(+상담: crmAccess 켠 계정).
  파인샷 단독(탭 1개) = 탭바 숨김(예전과 같음), 파인샷+내정보 = 파인샷·더 보기. 모바일 개인계정 첫 화면은 홈(`MobileUi.afterLogin`), PC 는 예전 첫 탭.
- 권한은 새로 만들지 않는다: 더 보기 행은 **홈 행의 실제 노출 여부**(`topHomeChartingBtn`·`topHomeSurveyBtn`·`topHomeChatBtn`·id 없는 행은 onclick 으로) + 기존 전역(`isBizAdmin`·`isAdminHigh`·`canDailySales`·`_isStockAdminUser()`)을 그대로 읽는다.
  홈에서 늘 숨겨 둔 시술시간·상담·제품 평점은 더 보기에도 안 나온다. 공용계정 더 보기엔 근태·내정보가 없다(displayTabs 결과 기준).
- 활성 탭: `MobileUi.syncActive(view)`(= 전역 `_syncBottomNavActive`) 한 곳 — showTop·showTopHome(`onHome`)·displayTabs(`setTabs`)·openInventoryFromTop·openFineshotTab·예전 `.nav-item` 클릭이 모두 부른다.
  매핑 `MobileNav.VIEW_GROUP`(CRM → 상담, 공지·요청·차팅 등 → 홈, 입고·발주·비품 → 재고, 식사·OT·연차 → 근태, 관리 뷰·내정보 → 더 보기). 근태 탭·더 보기의 예전 탭 행은 숨은 `.nav-item` 을 `.click()` 해서 원래 진입 로직을 그대로 탄다.
- 배지: 상담 탭 배지·퀵 카드 '대기 문의' = `CrmTab.storedBadge()`. `mobile-ui.js` 가 `CrmTab.applyBadge/clearBadge` 를 감싸고(계약 그대로) iframe `lumi-crm:badge` 메시지도 따로 듣는다(crm-tab.js 내부 호출은 감싼 함수를 안 거침).
  퀵 카드 숫자는 `_reqOpenCount()`·`_todayNotices()`·구매 배지와 같은 계산(`_openPurchaseCount − _dupOpenReqIds`)이고 `_renderRequestViews`·`_renderHomeNoticeInline`·`_updatePurchaseReqBadge`·`renderAttendance` 끝에서 다시 그린다.
- CRM iframe: 모바일에서 `calc(100dvh - 헤더 - 탭바 - 간격 - safe-area - 24px - 60px(view-head))`(min-height 480px 인라인 유지). + 버튼은 모달·시트·CRM·파인샷·더 보기·채팅 스레드·차팅 편집 화면에서 숨김.
- 2/2 마무리(12/21): **더 보기에서 연 화면은 탭바 '더 보기' 활성 유지** — 더 보기 행은 `runAction(action,'more')` 로 `state.origin='more'` 를 남기고
  `MobileNav.activeTabFor(view, tabs, origin)` 가 홈 외 모든 화면을 '더 보기'로 표시. 탭바 탭·홈(`onHome`)·`tophome`/`more` 진입 때 origin 을 비운다(퀵 카드는 origin 없음).
  퀵 카드 두 번째는 **📅 오늘 일정·공지** — 부제 = 날짜 · `#topHomeTodayStatus` 칩 글자 요약(14자) · 공지 N건. `_renderHomeTodayStatus()` 끝에서도 `renderQuick()`.
  별칭: `MobileNav.collapseState{KEY,parse,serialize,toggle}`, `MobileUi.quickCards/moreSections/collapseState`, 전역 `_renderHomeBadges`(= 퀵카드·상담 배지 한 번에).
  문의 배지 경로(`refreshCrmBadge`·`_fcmSilentRefresh`·포그라운드 푸시 `data.badgeCount`·로그인 `storedBadge`)는 모두 `CrmTab.applyBadge` 를 부르고, 그 함수를 감싸 두었으므로 따로 훅이 없다.
  스크립트 캐시 버전 `mobile-nav.js?v=20261221b`·`mobile-ui.js?v=20261221b` — JS 를 고치면 같이 올린다.
- 테스트: `node --test test/ui` (`mobile-nav.test.mjs` 계정 유형별 탭·11개 탭 도달·권한 · `staff-mobile-shell.test.mjs` 기존 id·PWA 마커·훅·인라인 스크립트 `node --check`).

## 🩺 상담 차트 Phase 1 (`consultChart`, 2026-12-21 · 베가스 병행형)

- 위치: 홈 `업무` → **🩺 상담 차트**(`topHomeConsultChartBtn`, 📋 상담 차팅 행 바로 위, `_chartVisible` 과 같은 대상) → `#tab-consultChart`(`showTop('consultChart')`) · 더 보기 업무 섹션에도 같은 행(`show.consultChart`). 하단 탭바는 '홈' 활성(`VIEW_GROUP.consultChart='home'`).
- 코드: **`consult-chart-lib.js`**(`window.ConsultChartLib`, 순수 — 오더 검색·금액·베가스 복사·타임라인 필터·consultClients 병합·저장 payload) + **`consult-chart-tab.js`**(`window.ConsultChartTab`, 화면). staff.html 은 홈 행·탭 마운트(`#consultChartBody`)·라우터·스크립트 태그만. 스타일은 `#ccStyle`(cc- 접두사, 모바일은 767.98px 미디어쿼리 안 — 1열 + 세그먼트 오늘 입력/기록/컨텍스트).
- 화면: 검색(최근 visits 60건 환자별 묶음 · 전체 기록에서 차트번호/이름으로 열기 · + 신규 환자) → 3열(좌 ⚠️ 주의·주소증·공유 메모·🎫 바우처 표시만·사진 수·최근 경과 / 중 Progress Note 카드·월·초진/재진·본문 검색 / 우 오늘 입력).
- 저장: 같은 visits 문서를 예전 📋 상담 차팅과 같이 쓴다 — 기존 필드 그대로 + 추가 `chiefComplaint, visitType, category, doctorName, consultantName, doctorId, consultantId, payment{subtotal, vat, discount, deposit, amountDue, paid, paidAt, method, status}`.
  `confirmedOrders[]` 추가 필드 `code, qty, unitPrice, vatIncluded, depositApplied` — **price 는 총액(=unitPrice×qty)**, erp-roi 가 그대로 매출로 읽는다. status 는 `_chartComputeStatus` 5값 그대로, 수납은 `payment.status`(waiting|paid, 수납완료 = 베가스 수납 확인 · method 'vegas' · 자체 결제 없음).
  저장 전 `_reconcilePrepCards` 필수 · 섹션별 편집 제한은 `_chartingSaveVisit` 과 같다(헤더 추가 필드는 원장·상담 권한이 있을 때만).
- `consultClients/{chartNo}`(차트번호 없으면 `name:이름`): `{chartNo, name, cautions[{id,text,active,updatedBy,updatedAt}], memos[{id,text,author,role,at,pinned,color}], updatedAt, updatedBy}` — 트랜잭션 read→merge set. 주의 삭제는 `active:false`. 규칙 `signedIn()`.
- 🧭 역할 창(12/23 #26825): 오늘 입력 = 🩺 원장(담당의 select·주소증·진단·원장 메모 `doctorSection.freeNote`) / 💬 실장(상담자·노트·세트·오더·금액) / 🧑‍⚕️ 스텝(준비 카드 상태·스텝 메모 `staffSection.generalMemo`·
  🧰 준비 카드 열기 → `chartingOpenEdit(id,null,{backTo:'consultChart'})` 스텝 탭에서 준비 완료·재고 차감). 담당의 기본값 `defaultDoctorName` — 공용계정은 빈값.
  옛 📋 상담 차팅 홈·더 보기 행은 숨김(코드·데이터·showTop('charting') 보존).
- Phase 1 에서 뺀 것: 바우처 차감·세트(consultSets, Phase 2)·현황판(Phase 3)·KCD 사전(진단은 자유 태그, `kcd:''` 자리만)·CRM 예약금 자동매칭. 예전 `tab-consult`/`settings/consultTree` 는 폐기 예정이지만 그대로 둔다.
- 테스트: `node --test test/consult` · `test/ui`(마커·더 보기 행) · `firebase emulators:exec --only firestore --project lumiclinic-c1a95-test "node test/rules/consult.rules.test.mjs"`(9케이스).

## 🔗 상담 차트 Phase 3 (2/3) — 바로 열기 · CRM 초안 prefill · consultClients.phone (2026-12-23)

- 원장님 요청 12/23 #26101(CRM '이름없음' 자동매칭 → 우리 차트로 바로). lumi-crm 1/3(lumi-crm-00037-l25) 다음, lumi-crm 3/3 이 이 계약을 쓴다.
- URL(로그인 후 `_openFromQueryOnce` 1회, 파싱 = `ConsultChartLib.parseOpenQuery` → 그 뒤 `history.replaceState` 로 쿼리 제거):
  · `?open=crm` — 예전 그대로.
  · `?open=consult&patient=<consultClients 문서 id>` — 문서를 읽어 chartNo·name 으로 `openPatient`. 없으면 `#ccNotice` 안내 + 검색 화면.
  · `?open=consult&draft=<threadId>` — `consultLinkDrafts/{threadId}` 를 **읽기만** 해서 신규 환자 폼(이름·연락처·문의 채널·문의 요약)을 채운다. 쓰기는 사용자가 '새 방문 작성'을 누를 때
    (연락처 → consultClients.phone, 기존 번호가 있으면 덮지 않음 `onlyIfEmpty`) · 요약 → 상담 노트 초안 `[문의 · 채널] 요약`(미저장, dirty). 없거나 createdAt 7일 이상(`DRAFT_MAX_AGE_DAYS`)이면 안내 + 검색, 문서는 지우지 않는다.
  · patient 와 draft 가 같이 오면 patient 우선. id 에 '/'·200자 초과는 무시(`safeDocId`). URL 에 이름·전화 평문을 넣지 않는다.
  · 노출 = 상담 차트 홈 행과 같은 조건 `(role!=='shared' || isBizAdmin || isAdminHigh) && _consultAllowed()` — 아니면 조용히 무시.
- `consultLinkDrafts/{threadId}` = `{name, phone, channel, summary, createdAt, createdBy}` (lumi-crm 서버 Admin SDK 가 씀). 규칙 `signedIn()`.
- `consultClients.phone`(선택): **숫자만**(`normalizePhone` — 하이픈·공백 제거, +82 → 0) · 표시 `formatPhone`(010-1234-5678) · 빈 값 저장 = null.
  좌측 컨텍스트 **📞 연락처** 칸(저장 버튼/Enter) · 신규 환자 폼 연락처 칸. 검색창에 전화번호(`isPhoneQuery` — 01x 10~11자리 또는 하이픈 포함)를 치면
  '📞 전화번호로 환자 찾기' → `consultClients where phone == 숫자`(1건이면 바로 열림). lumi-crm 도 같은 정규화 값으로 `==` 매칭하면 된다. visits 에는 전화번호를 넣지 않는다.
- 테스트: `node --test test/consult`(`consult-link.test.mjs` 순수·마커 11 · `consult-link-ui.test.mjs` 화면 하네스 5) · 규칙 `test/rules/consult.rules.test.mjs` 14~16.

## 🗂 상담 차트 Phase 2 (1/2) — 데스크 현황판 3단 보드 (2026-12-22)

- 위치: 홈 `업무` → **🗂 데스크 현황판**(`topHomeConsultBoardBtn`, 📅 예약판 행 바로 위) → `#tab-consultBoard`(`showTop('consultBoard')`, 마운트 `#consultBoardBody`) · 더 보기 업무 `s.consultBoard`. 하단 탭은 늘리지 않음(`VIEW_GROUP.consultBoard='home'`).
  노출 = `(isBizAdmin || isAdminHigh || canCrm) && _consultAllowed()` — 예약판 편집 권한(규칙 `isBookingEditor`)과 같은 대상(데스크 공용계정은 crmAccess 로). `_CONSULT_VIEWS` 에 포함(개인계정 라우터 차단).
- 코드: **`consult-board-lib.js`**(`window.ConsultBoardLib`, 순수 — `buildBoard`·`deskPatch`·`paymentPatch`·`arrivalPlan`·`chartTarget`·트랙 색 `TRACKS`) + **`consult-board-tab.js`**(`window.ConsultBoardTab`, 스타일 `#cbStyle` cb- 접두사, 모바일 규칙은 767.98px 안).
  스크립트 순서 `booking-board-tab.js` → `consult-board-lib.js` → `consult-board-tab.js` → (checkAuth) → `version-check.js`.
- 읽기: `appointments`(date == 오늘 KST, 예약판과 같은 문서) + `visits`(date == 오늘) onSnapshot — 탭이 안 보이면 60초 안에 구독을 끊고, 다시 열면 재구독.
- 열: 예약 = requested·deposit_waiting·confirmed(시간순) / 접수·진행 = arrived 예약 + 데스크 필드가 있는 오늘 방문 / 수납 = `payment.status` waiting·paid(+ 오늘 금액|수납|미수 = 방문 amountDue·paid 합).
  데스크 필드 없는 예전 상담 차팅 방문은 수납 단계일 때만 올린다. 카운터: 예약·접수(대기)·상담/마취·수납대기·수납완료.
- 쓰기(새 컬렉션·규칙 변경 없음, 추가 필드만): `visits.deskStatus`(waiting|consulting|anesthesia|procedure)·`arrivedAt`·`deskUpdatedAt`·`deskUpdatedBy`(이름 문자열) · 접수 생성 방문은 `track` 도.
  `visits.status` 는 기존 5값 그대로(접수 생성 = draft). 수납 = `ConsultChartLib.applyPaymentStatus`(상담 차트 save 와 같은 값) — 원장·상담 권한(`_chartCanEdit`)만, 단가 미입력이면 수납완료 거부.
- 접수(트랜잭션): **확정(confirmed) 예약만** → `appointments.status 'arrived'`·`visitId`·history('현황판 접수'). 오늘 방문을 appointmentId → 예약 visitId → 같은 차트번호 순으로 찾아 연결,
  없으면 결정적 ID **`desk_{YYYYMMDD}_c{차트번호}`**(차트번호 없으면 `_a{예약id}`)로 새 방문(상담 차트 newDraft + 예약 프리필 + buildVisitPayload 모양). 이미 있으면 덮지 않고 연결만. slotLocks 는 confirmed→arrived 둘 다 점유라 그대로.
- 카드 → 상담 차트: `showTop('consultChart')` 후 `ConsultChartTab.open({chartNo, name, appointmentId, visitId})` — **`visitId` 가 있으면 새 초안 대신 그 방문을 연다**(같은 날 방문 중복 방지). 차트번호 없으면 확인창 후 이름으로.
- 표시: 이름·차트번호·트랙 칩·시간·시술·예약 메모(40자)·상태. 원번호(phone)·주민번호 표시 없음. 트랙 색 yoo #2563eb · kim #db2777 · care #059669(예약판은 상태색만 있어 여기서 정함).
- 테스트: `node --test test/consult` (`consult-board.test.mjs` 15) · `test/ui`(마커·더 보기 행·가드 목록).
- 리전 감사(같은 날): `docs/region-audit-2026-12-22.md` — Firestore·Storage·Functions·Cloud Run 전부 asia-northeast3, US 는 Cloud Build 로그·소스 버킷 2개뿐.

## 📦 상담 차트 Phase 2 (2/2) — 비급여 세트 마스터 `consultSets` (2026-12-22)

- 원장님 결정 12/22 "1+2 같이". 1/2(현황판·리전 감사)와 파일을 나눠 새 파일 위주로 만들었다.
- 코드: **`consult-sets-lib.js`**(`window.ConsultSetsLib`, 순수 — 카테고리 트리 `CATEGORIES`·`setIdFor`·`normalizeSet`·`buildAccordion`·`searchSets`·`setToOrders`·`isPricePending`·`planSeedSets`·베가스 파서) +
  **`consult-sets-tab.js`**(`window.ConsultSetsTab.render(el, host)`, 스타일 `#csStyle` cs- 접두사). 상담 차트 오늘 입력의 오더 칸 바로 위 `#ccSetsMount` 에 그린다(원장·상담 권한일 때).
  스크립트 순서 `consult-chart-lib.js` → `consult-sets-lib.js` → `consult-sets-tab.js` → `consult-chart-tab.js`.
- 원본 카탈로그 **`consult-sets-master.json`**(환자 정보 없음): 시그니처 LM110·LM111·LM210·LM310 / 클리어밸런스 CB030·CB031·CB020·CB021·CB010·CB011·CB022.
  피부시술(파인샷·포디이스반·워너·피지선·돌출·색소·홍터·보톡스·볼륨)·여드름·관리(관리·여드름)·운영(예약금·진료·처방·수액·주사·검사)은 **빈 하위 묶음**만 있다 — 앱에서 채운다.
  ⚠️ 단가·VAT·구성은 추측해서 넣지 않는다(전부 `price:null`). 카테고리를 바꾸면 lib `CATEGORIES` 와 JSON 을 같이 고친다(테스트가 비교).
- 문서 `consultSets/{setId}` = `{cat, sub, name, code(≤20자), order, active, price(원·VAT 포함 합계 | null=가격 확인), vatIncluded(true|false|null), feeScheduleRef,
  items[{kind:'order', procId, procName, code, qty, price, vatIncluded} | {kind:'diagnosis', tag, kcd} | {kind:'text', text}], memo, updatedAt, updatedBy}`.
  ID = `{접두사}_{코드 소문자}`(sig·cb·skin·acne·ops — 예 `sig_lm110`), 코드 없으면 `{접두사}_n{djb2(하위묶음|이름)}`. 코드는 고정 ID 라 편집 화면에서 못 바꾼다(새 세트로).
  규칙 `match /consultSets/{id}` = `signedIn()`(consultClients 와 같음). 편집 버튼은 화면이 `_chartCanEdit('doctor')||_chartCanEdit('consult')` 일 때만.
- 패널: 카테고리 아코디언(시그니처만 펼침)·검색(이름·코드·분류·하위 묶음, 공백 무시)·[＋ 오더] 원탭 → `setToOrders`(구성 오더가 없으면 세트 자체 1건, 구성 단가가 null 이면 `_procCache` procId 단가로 보충)·
  텍스트 항목은 상담 노트 끝에, 진단 항목은 진단 태그(원장 권한)에. ⚙ 관리 = 세트 추가·편집(이름·하위 묶음·단가·과세·순서·활성·메모·구성) · 📥 베가스 코드 붙여넣기.
  세트 목록은 진입 후 1회 `get()`(클라이언트 정렬, orderBy 없음). 패널 안 입력 이벤트는 전파를 막아 상담 draft 를 '미저장'으로 만들지 않는다.
- 💰 **단가 미입력 = `pricePending:true, unitPrice:null, price:null`** — 0원이 아니다. `ConsultChartLib.computePayment` 가 합계에서 빼고 `pendingCount` 를 돌려주며,
  금액 칸 아래 `#ccPendLine` "가격 확인 필요 N건", 오더 줄 '가격 확인' 배지. **`save()` 는 pendingCount>0 이면 저장하지 않는다**(erp-roi 가 0원 매출로 읽지 않게). 단가 칸에 숫자를 넣으면 해제.
- 베가스 기타비급여코드 파서 `parseFeeCodeTable(text)`/`parseFeeCodeRows(rows)`: CSV·TSV(엑셀 복사)·BOM·따옴표·헤더 반복·헤더 동의어(명칭/오더명, 단가/금액, VAT/부가세, 과세/과세여부).
  **단가 = 공급가, VAT = 부가세액 → price = 합계**(81,818 + 8,182 = 90,000). VAT 빈칸+과세 → round(단가×0.1)(`vatComputed`), 비과세 → 0. 금액 '110만'·'8만5천'·'₩'·'원' 허용. 잘못된 행은 `errors[{row, code, message}]`.
  붙여넣기 모달은 고른 분류·하위 묶음에 **없는 ID·없는 코드만** 새로 만든다(기존 세트 덮어쓰기 없음).
- 시드 **`scripts/seed-consult-sets.mjs`** — 기본 dry-run(DB 접속 없음) · `--out=plan.json` · `--service-account=… ` 이면 읽기 비교 · `--apply` 일 때만 쓰기 · 에뮬레이터 `FIRESTORE_EMULATOR_HOST` + `--project=…-test`.
  정책: 없으면 create, 있으면 **비어 있는 필드만** fill(사용자가 넣은 단가·구성·메모·활성·순서 보존) → 멱등. ⛔ 운영 `--apply` 는 원장님 지시 전까지 실행하지 않는다.
- 테스트: `node --test test/consult` (`consult-sets.test.mjs` 18 · `consult-sets-ui.test.mjs` 3) · 규칙 `test/rules/consult.rules.test.mjs` 10~13(에뮬레이터).

## 📅 자체 예약판 Phase 1-A (2026-12-21 · 1/3 기반)

- 예약 단일 원천 **`appointments/{apptId}`**(수기·CRM = auto ID, 네이버 수집 Phase 2 = `naver_{id}`). 옛 `bookings` 는 쓰지 않음(기본 거부).
  3트랙 yoo(유경훈·네이버 4466706) / kim(김민정·7381072) / care(관리·수액·7033917). 상태 7종 requested·deposit_waiting·confirmed·arrived·done·cancelled·noshow.
  슬롯 점유(blockingStatuses) = deposit_waiting·confirmed·arrived. history 는 append-only. phone 숫자만 + phoneMasked, 주민번호 저장 금지.
- 순수 로직 **`booking-lib.js`**(`window.BookingLib`): DEFAULT_CONFIG·normalizeConfig·encodeConfigForFirestore · 날짜(ymd·parseYmd·addDays·dowOf·minutesOf·hhmmOf·fmtDateKo·expandRange·timeRangeOf) ·
  resolveDayHours·slotsForDay·isSlotAvailable · slotLockId(s) · isBlockingStatus·statusActions·revertTarget·historyEntry · requiresDeposit·depositInfo · normalizePhone·maskPhone · inferCategory·doctorNameForTrack·tracksSorted · newAppointment·summaryCounts.
  expandRange 는 끝 시각도 시작 슬롯(09:00~11:30 = 6개) → 화 yoo 14 · 수(work) 13 · 토 11 · 토(open) 14.
- 운영시간 우선순위: clinicSchedule holiday/closed → `rawSched.trackOff[]` → `rawSched.hours` → open/work 이고 요일 기본 닫힘(수·일) 또는 토요일이면 specialTemplates → 요일 기본.
  ⚠️ Firestore 는 배열 중첩 불가 → 저장 문서의 구간은 `'09:00-11:30'` 문자열(또는 `{start,end}`), 코드 안은 쌍 배열. `settings/bookingConfig` 가 없으면 DEFAULT_CONFIG.
- 슬롯 잠금 `slotLocks/{track}_{YYYYMMDD}_{HHMM}_{n}`(n=1..capacity) — 결정적 ID + 트랜잭션. 예약금 대상 4개 시술 110,000원, 입금 매칭은 배지까지(확정은 직원 버튼).
- 규칙: `isBookingEditor()` = isLeaveAdmin ∪ crmAccess. appointments 읽기 직원·create/update 편집자·delete 금지 / slotLocks create·delete 편집자·update 금지 /
  bookingSyncLogs·bookingSync 읽기만 / `settings/bookingConfig` 쓰기 isLeaveAdmin.
- 시드 `scripts/seed-booking-config.mjs`(기본 dry-run, `--service-account=... --apply` 일 때만 쓰기). 테스트 `node --test test/booking` · `firebase emulators:exec --only firestore --project lumiclinic-c1a95-test "node test/rules/appointments.rules.test.mjs"`(19케이스).

## 📅 자체 예약판 Phase 1-A 2/3·3/3 — 화면 · 통합앱 연결 · 상담 차트 프리필 (2026-12-21)

- 화면 **`booking-board-tab.js`**(`window.BookingBoardTab`, `open()`) — 데스크 3트랙×30분 그리드 · 모바일 리스트 · 드로어 · 새 예약 폼 · 상태 전이(slotLocks 트랜잭션). 순수 로직은 `booking-lib.js`.
- 진입: 홈 `업무` → **📅 예약판**(`topHomeBookingBtn`, 🩺 상담 차트 행 바로 위) → `#tab-booking`(마운트 `#bookingBoardBody`, `showTop('booking')`).
  홈 행은 **로그인한 모든 직원**(공용계정 포함)에게 보인다 — 읽기는 `signedIn()`, 등록·수정은 탭 안 권한 + 규칙 `isBookingEditor()`.
  모바일: `VIEW_GROUP.booking='home'`, 더 보기 업무 섹션 `s.booking`(= `shown('topHomeBookingBtn')`). 하단 탭은 추가하지 않는다.
- 스크립트 순서: `consult-chart-lib.js` → `consult-chart-tab.js` → **`booking-lib.js` → `booking-board-tab.js`** → `version-check.js`.
- 상담 차트 연동: 드로어 [상담 차트] → `showTop('consultChart')` 후 **`ConsultChartTab.open({chartNo, name, appointmentId})`**. 인자가 없으면 예전과 같다.
  새 방문 초안일 때만 예약 문서를 1회 읽어 `ConsultChartLib.applyAppointmentPrefill` — 재진 · 주소증 비움 · 분류(`BookingLib.inferCategory`, 없으면 `inferCategoryLocal`) ·
  담당의(yoo 유경훈 / kim 김민정 / care 빈칸) · 예약금(입금 매칭된 경우만 depositAmount) · consultNote `[예약] 날짜 시작 트랙 · 시술 · 메모: …`.
  저장: visits 에 `appointmentId`(있을 때만 — 없는 방문엔 필드 안 생김) + 신규 저장 직후 `appointments/{id}.visitId` update — 규칙에 막혀도(상담 권한만 있는 직원) `console.warn` 만 하고 방문 저장은 성공.
- 테스트: `node --test test/booking test/consult test/ui`.

## 🔄 네이버 예약 슬롯 동기화 Phase 2 · 1단계 (2026-12-22 · dry-run 전용)

- 설계 **`docs/booking-sync.md`**. 순수 로직 **`booking-sync-lib.js`**(`window.BookingSyncLib`) — 열린 30분 슬롯 → 네이버 임시 운영 구간(끝 = 마지막 시작 슬롯, 단일 슬롯 `10:00~10:00`),
  맞닿은 구간 병합 정규화(`normalizeRanges`), 현재↔목표 계획 `planNaverSync`(none·upsert_temp·delete_temp·close_day).
- 큐 `bookingSyncQueue/{track}_{YYYYMMDD}`: `settings/bookingConfig.naverSync.enqueue === true` 일 때만 예약판 트랜잭션(`enqueueSync`)이 덮어쓴다(**기본 꺼짐**).
  클라이언트 문서는 항상 `dryRun:true · allowApply:false`(규칙 강제) · 환자 정보 없음.
- 워커 `scripts/naver-booking-worker/worker.mjs`(`--fixture` 오프라인 · `--service-account` 운영 큐) — **1단계에는 네이버 저장 코드가 없다**(`--apply` 도 `APPLY_NOT_IMPLEMENTED`), `chrome.mjs` 는 읽기 전용.
- ⛔ 실운영 상품(4466706·7381072·7033917) 자동 변경은 실연동 1건 검증(docs 7절) 전까지 금지.
- 스크립트 순서: `booking-lib.js` → **`booking-sync-lib.js`** → `booking-board-tab.js`. 테스트 `node --test test/booking` · 규칙 Q1~Q3 는 `test/rules/appointments.rules.test.mjs`.

## 🔐 통합앱 로그인 전환 (2026-12-22)

- `#loginScreen data-auth="checking"` 으로 시작 — 첫 onAuthStateChanged 판정(`_handleAuthState`)이 끝나면 `_setLoginGate('ready')` 로 폼을 푼다(15초 안전 해제).
- 관리자 재인증 가드(앱 재오픈 = 비번 재입력)는 유지. `localStorage.lumi_last_login{email,admin}` 이 관리자면 첫 이벤트에서 네트워크 전에 바로 signOut 해서 처음부터 ID 채움 + 🔒 화면.
  null 분기는 입력·제출 중(`_loggingIn`·`_interactiveLogin`·값·포커스)이면 칸을 덮지 않는다.
- `attemptLogin` 은 await 전에 `_loggingIn`·`_loginSeq++`·`_interactiveLogin`·버튼 '로그인 중…'. 복원 콜백은 await 뒤마다 `_loginSeq` 가 바뀌면 빠진다.
  같은 계정 재로그인은 Firebase 가 이벤트를 안 보내므로 attemptLogin 이 `_handleAuthState` 를 직접 부른다.
- `showApp` 은 첫 화면(홈·탭바·아바타)을 다 세팅한 뒤 로그인 화면을 걷고, 공용계정 재고 로딩은 그 뒤. `checkAuth()` 는 외부 JS(mobile-ui.js 등) 뒤 별도 스크립트에서 호출.
- 테스트: `node --test test/ui` (`staff-login-transition.test.mjs`).

## 📞 예약판 재예약 콜백 요청 · 통화 결과 로그 (2026-12-22)

- 원장님 방침(12/22 22:24): 예약 관련 기록은 통합앱 📅 예약판 한 곳으로 — Slack #예약슬롯보고 한 줄+스레드 대신 예약 카드에 남긴다.
- 위치: 예약판 → 예약 칩/모바일 카드/예약대기 → 상세 드로어 `#bbCbBox` (통화 안내 문구 + 📋 복사 · 메모 · 다음 연락 · 📞 재예약 콜백 요청 / 통화 결과 저장 · 통화 로그 최신순).
  칩·모바일 카드·예약대기 줄에 `📞 요청대기` 같은 배지, 요약 줄에 `📞 콜백 진행 N`(취소완료 제외).
- 순수 로직 **`booking-callback-lib.js`**(`window.BookingCallbackLib`) — 상태 5종 `pending 요청대기 · changed 통화완료(변경희망) · no_answer 부재중 · hold 보류 · closed 취소완료`,
  전이(없음→pending만, closed→pending만, 그 밖은 5종 모두·같은 상태 = 추가 통화 기록), `planCallback`, `logsNewestFirst`, `openCount`, 안내 문구 `CALL_SCRIPT`(일방적·취소 단어 금지), `SENSITIVE_NOTE`.
- 저장: 예약 문서의 **추가 필드만** — `callback{status, requestedAt, requestedBy(email), requestedByName, memo, nextAt, updatedAt, updatedBy, updatedByName}` +
  `callbackLogs[{id, at, by, byName, from, status, memo, nextAt}]`(append, 최근 100개). 트랜잭션으로 다시 읽고 append. 예약 `status`·`STATUS_LABELS`·`history` 는 건드리지 않는다.
  메모 300자, 주민등록번호 형태 숫자가 있으면 저장 거부.
- 권한: 보기 signedIn, 기록은 `canEdit()`(= 규칙 `isBookingEditor()`) — appointments update 규칙이 필드 제한이 없어 **규칙 변경 없음**.
- 스크립트 순서 `booking-lib.js` → `booking-sync-lib.js` → **`booking-callback-lib.js`** → `booking-board-tab.js`(lib 가 없으면 콜백 영역만 안 그림).
- 테스트: `node --test test/booking` (`booking-board.test.mjs` 콜백 6건 + 렌더 스모크).

## 🔕 desk 개방 2/2 — 채팅 안내문구 · 권한 목록 규칙 (2026-12-23)

- 홈 **🔕 채팅 안내문구**(`topHomeChatNoticeBtn`) = 공용계정 중 crmAccess·관리자(`_canEditChatNotice`) → `tab-chatSettings`(연동·테스트 박스 숨김). 개인계정은 예전처럼 채팅 목록 ⚙.
  `settings/chatConfig` 는 옛 통합앱 채팅용(lumi-crm 자동응답은 afterHours.ts 별도) — 오프타임 4필드 + updatedAt·updatedBy 만 merge.
- firestore.rules `settings/{docId}`: 권한 목록 5종(bizAdmins·adminHigh·snsAccess·dailySales·crmAccess) 쓰기는 `isAdmin()`(bizAdmins)만. 테스트 `test/rules/settings-perms.rules.test.mjs`.

## 📅 예약판 4트랙 · 승인 연차·반차 근무일 연동 (2026-12-23 · 전수조사 2/4)

- 트랙 = yoo(유경훈) · kim(김민정) · **skin(피부관리 = employees.role 'esthetician')** · **iv(항노화 = role 'nurse')**. 트랙 설정에 `staffRole`(+원장 트랙 `staffName`).
  예전 `care`(관리·수액)는 `legacy:true` — 그날 care 예약이 있을 때만 열로 보이고 새 예약은 막는다(`isSlotAvailable` · 폼 `forBooking` → offReason `legacyTrack`). 기존 care 예약 문서는 그대로(마이그레이션 없음).
- `BookingLib.resolveDayHours({..., staff:{employees, leaveRequests}})` — 진료일정 판정(①~⑤) 뒤 담당자 근무 판정(`staffingForDay`):
  재직자만(status 없음/active · resignDate 다음날부터 제외 · joinDate 전 제외 · isTestAccount 제외). **승인(approved)만** 쉬는 날(dateStatuses 우선) · pending 은 배너 경고만 · rejected 무시.
  `반차(오전)` → 13:00(`halfDaySplit`) 전 슬롯만 닫힘 · `반차(오후)` → 13:00 부터 닫힘 · 구분 없는 '반차'·연차·오프 = 종일. 오전·오후 근무 0명 구간을 빼고, 다 빠지면 offReason `noStaff`(담당 미등록 포함).
  `staff` 가 없으면(직원 목록 읽기 실패) 예전과 같다 + 예약판 노란 안내.
- 예약판은 `employees` 1회 get + `leaveRequests where dates array-contains 날짜` 캐시(규칙 변경 없음 — 둘 다 signedIn 읽기).
- 네이버 동기화 `NAVER_ITEMS`: skin = 7033917(1/4 에서 '피부관리' 상품으로 정리 예정), iv = ''(1/4 확정 후 채움 — 빈 값은 큐 검증 거부). `openSlotsForDay` 는 `o.staff` 를 받는다. naverSync 는 그대로 enqueue:false · dry_run.
- 테스트: `node --test test/booking` (`staffing.test.mjs`).

## 👥 STAFF 관리 bizAdmins 제한 개방 · 근태 날짜 요일 (2026-12-23 · 원장님 22:20)

- 홈 **STAFF 관리** = `_canStaffApprove()`(adminHigh ∪ bizAdmins — 규칙 `isLeaveAdmin()` 과 같은 대상). adminHigh 는 예전처럼 전체 탭.
  bizAdmins 만 있는 계정(ceo@)은 `_staffAdminLimited()` — 서브탭은 `STAFF_LIMITED_TABS`(🏖 연차·🕐 근태)만 보이고(`_staffApplyTabVisibility`·`setStaffAdminTab`·`_renderStaffAdminBody` 가드),
  `_initStaffAdmin` 은 employees·leaveRequests·attendance 만 읽는다(lunchOT·incentive*·revenue·mealRecords·salesDetail 안 읽음).
- 승인·반려 기록자 `_staffApproverName()`: 개인계정 = 이름, 공용계정(ceo@·clinic.lumi@) = 로그인 이메일(소문자). 예전 데이터는 '공용계정' 으로 남아 있다.
- 날짜 요일: **`ymd-dow.js`**(`window.YmdDow.ymdWithDow('2026-12-21')` → `2026-12-21(월)`, 문자열 직접 파싱·잘못된 값은 원문) → staff.html `_ymdWithDow`.
  적용: 근태 기록 수정(대기 카드·일반 행) · 🏖 연차 신청 날짜. 테스트 `node --test test/attendance`(`ymd-dow.test.mjs`).

## 🧑‍💼 업무용 공용계정 5종 (desk·nurse·skin·dr1·ct1, 2026-12-23 · 원장님 22:51)

- 개인계정 = 급여·출퇴근·식사 기입 전용. 업무 중에는 `desk@ · nurse@ · skin@ · dr1@ · ct1@` (@lumiclinic.co.kr, Firebase Auth 전용 · 메일함 없음).
  모두 `settings/staff.emails` 공용계정(role 'shared') — 탭은 예전 공용계정과 같다(재고·입고·비품, 급여·근태 없음).
- 역할표 **`role-accounts.js`**(`window.RoleAccounts`, 순수) **코드 상수** — settings 문서는 권한 목록 5종 말고는 직원 누구나 쓸 수 있어서(역할표를 넣으면 아무나 원장 창으로 바꿀 수 있음) 코드에 둔다.
  항목: 표시명(데스크·간호팀·피부팀·Dr1·Ct1) · chartRole(desk 미지정=전체 / nurse·skin staff / dr1 doctor / ct1 consultant) · chartVisible · crmAccess(desk·ct1) · dr1 담당의 기본값 김민정.
- 연결(staff.html): 공용 로그인 `currentUser = RoleAccounts.sharedUser(email)` → `_chartMyRole`·`_chartCanEdit`·`_chartDefaultTab` 이 그대로 chartRole 을 쓴다 ·
  `_chartVisibleNow` 에 `RoleAccounts.chartVisible` 추가(crmAccess 없이 상담 차트·설문) · `showTop` 맨 앞 `RoleAccounts.isBlockedView`(staffAdmin·stockAlerts·erpDashboard·sns·dailySales 차단 — **dailySales 는 💵 매출 결산 스위치(settings/dailySales) 켠 계정만 예외 통과**, 호출부가 `{canDailySales:_dsCanSeeSales()}` 를 넘김 · 12/24 17:53 desk@).
  CRM·현황판·예약 편집은 여전히 crmAccess(규칙 `isBookingEditor`·`isCrmUser`) — dr1·nurse·skin 은 예약판 조회만, CRM 없음.
  관리자 메뉴·데이터는 원래 bizAdmins·adminHigh·snsAccess·dailySales 목록 + 규칙이 막는다(매출 결산은 스위치를 켜면 5종도 열린다 — 나머지 4화면은 목록과 무관하게 화면 차단) → 5종을 그 목록에 넣지 않는 한 서버에서도 막힌다(권한 목록 쓰기는 `isAdmin()` 만, 12/23 cdbc729).
- ✏️ **상담 차트 3창 전체 편집 개방 (2026-12-24 · 원장님 00:25 "전 스텝 모든 창다 수정가능하도록하자")** — 편집 범위를 chartRole 과 분리했다.
  `_chartCanEdit(section)` 은 doctor·consult·staff 모두 true(= `RoleAccounts.canEditSection`, `CHART_EDIT_ALL`). 상담 차트에 들어올 수 있는 계정(직원·관리자·5종)은 원장/실장/스텝 창 전부 편집 —
  🔒·readonly·진단 태그·오더·세트·저장 섹션 게이트가 모두 이 함수 하나를 거친다. 옛 상담 차팅·현황판 수납 전환·세트 ⚙ 관리도 같은 함수라 같이 열린다.
  **chartRole 은 처음 여는 창(`_chartDefaultTab` — dr1 원장 · ct1 실장 · nurse/skin 스텝 · desk 원장)·인수인계 부서·활동 로그 역할 표시에만 쓴다.**
  접근(`_chartVisibleNow`·`_consultAllowed`)·BLOCKED_VIEWS·권한 목록 규칙·CRM/예약 편집은 그대로. 되돌리려면 `_chartCanEdit` 를 예전 역할별 분기로(git 6560ec1).
- 생성 **`scripts/provision-role-accounts.mjs`** — 기본 dry-run · `--service-account=... ` 읽기 비교 · `--apply` 때만 Auth createUser(없는 것만, 있으면 비밀번호 안 바꿈) + `settings/staff`·`crmAccess` arrayUnion.
  비밀번호는 실행 때 에코 없이 두 번 입력(또는 `PW_NURSE`·`PW_SKIN`·`PW_DR1`·`PW_CT1`), 기본값·출력 없음. 관리자 목록은 쓰는 경로가 없다.
- 테스트: `node --test test/accounts`.

## 🧮 예약판 수용력 섀도우 — 자원 기반 계산기 (2026-12-24 · 원장님 12/24 00:08 승인)

- 섀도우 모드(표시·계산만): 예약 저장·차단·네이버 반영·Firestore 쓰기 없음. bookingSyncQueue·naverSync(enqueue:false·dry_run)·slotLocks 는 그대로.
- 레시피 상수 **`resource-recipes.js`**(`window.ResourceRecipes` — ROOMS 11칸(진료실 2·피부관리실 count 4·나머지 1) · RECIPES 1~26 + 포다이스반 + 연고마취·회복·돌출(draft) · 27번 = cb24 · 트랙별 FALLBACK 30분).
  원천은 구글시트 수가표(원본) › 예약자원_설계(gid 2008212913). 시트를 실시간으로 읽지 않는다 — 수치를 바꾸면 이 파일만 고치고 테스트가 실점유(occ)와 구간 합을 비교한다.
- 엔진 **`resource-scheduler-lib.js`**(`window.ResourceScheduler`, 순수): `evaluate({recipeId|treatment, start, count, doctor, date, appointments, staff, config, closeAt})`
  → `{status:'가능'|'빠듯'|'마감', reason, blockedBy(doctor|nurse|skin|room|time), availableRooms, anyRoom, staffLoad{doctor{name,busyMin}, nurse{cap,peak}, skin{cap,peak}}, draft, recipe, doctor, room}` · `daySlots`(times 배열) · `matchRecipe`(회차·가장 긴 별칭) · `staffPools`(booking-lib `staffingForDay` 재사용 — 승인 연차·반차, 13:00 경계).
  구간: doctor 레시피 = 원장 상담+시술 · 간호 준비+후처치 · 마취는 공간만 / skin = 피부 시술+후처치 / iv = 간호 전 구간 / 공간 = 체류 전체(보톡스 `rooms:'ALL'` = 공간 계산 없음).
  빠듯 = 배치는 되지만 간호·피부 여유 0 또는 공간 마지막 1자리. 기존 예약은 점유 상태(blockingStatuses)만 시작순으로 점유표에 올린다.
- 화면 **`resource-shadow-tab.js`**(`window.ResourceShadowPanel.render(el, ctx)`) — 예약판 배너 아래 `#bbShadowMount`(booking-board-tab.js `renderShadow`), 접이식(localStorage `lumi_rs_shadow_v1`). 시술·원장·인원 선택 → 그날 열린 30분 슬롯별 배지 + 원인 한 줄.
- 스크립트 순서 `booking-lib.js` → … → `resource-recipes.js` → `resource-scheduler-lib.js` → `resource-shadow-tab.js` → `booking-board-tab.js`. 테스트 `node --test test/booking`(`resource-scheduler.test.mjs`).

## 🖼 공지 이미지 첨부 (📢 공지 · 일정, 2026-12-24 · 원장님 #28423)

- 코드: **`notice-images-lib.js`**(`window.NoticeImagesLib`, 순수 — 정규화·선택 검사·경로·삭제 대상·진행률·미리보기) + **`notice-images.js`**(`window.NoticeImages`, 화면 — 압축·편집기·업로드·라이트박스).
  staff.html 은 마운트 `#noticeAddImgs`(날짜 패널 작성칸, `openNoticeDay` 에서 처음 한 번 mount) · `#noticeEditImgs`(수정 모달) · `addNotice`/`saveNoticeEdit`/`deleteNotice` 훅 · `_noticeImgsHtml` · `openNoticeLightbox` 만.
- 데이터: `notices/{id}.images = [{url, path, name, w, h, size}]` **옵셔널** — 이미지 없는 공지는 필드를 만들지 않는다. firestore 규칙 변경 없음(`notices` = signedIn).
- 압축: 캔버스 재인코딩(EXIF 제거) · 긴 변 1600px · JPEG 0.85(WebP 입력은 WebP, PNG 는 흰 배경 JPEG) → 0.72 → 0.6. 장당 5MB · 공지당 10장 · PNG/JPG/WebP.
- Storage: `notices/{공지 id}/{timestamp}-{rand}.{ext}` — 새 공지는 `db.collection('notices').doc()` 로 id 를 먼저 만들고 올린 뒤 `set`. 업로드·저장 실패면 이번에 올린 파일을 지우고 저장 안 함.
  수정 때 뺀 이미지·공지 삭제 때 전부를 Storage 에서 지운다(그 공지 폴더 안 경로만). `storage.rules` 의 `notices/` 는 로그인 전용 읽기 · 쓰기(이미지 형식 · 5MB) — 공개 와일드카드에서 `notices` 를 제외했다(OR 병합이라 제외 필수).
- 표시: 다운로드 URL(토큰) — payslips 와 같은 방식(URL 은 직원만 읽는 notices 문서 안에만 있고 경로에 난수). 공지 목록 = 썸네일 그리드, 홈 = 첫 장 + `+N`, 탭 → 라이트박스(좌우·스와이프·Esc·배경 탭 닫기).
- 테스트: `node --test test/ui` (`staff-notice-images.test.mjs`).

## 👑 계정 체계 확정 · 대표원장 계정 (2026-12-24 · 원장님 11:25)

- 👑 **대표원장 계정** (2개, 본인 전용 · 비공개 · 급여 등 중요내용 포함 — 공용계정 아님 · 직원 출퇴근·연차·급여 명단에 넣지 않음)
  - clinic.lumi@gmail.com
  - ceo@lumiclinic.co.kr
- 🏥 **업무용 공용계정** (5개, Firebase Auth 전용 — 기존 유지)
  - desk@lumiclinic.co.kr(데스크) · nurse@lumiclinic.co.kr(간호팀) · skin@lumiclinic.co.kr(피부팀) · dr1@lumiclinic.co.kr(김민정 원장님) · ct1@lumiclinic.co.kr(김리윤 실장님)
  - (staff@lumiclinic.co.kr 재고 공용계정도 예전 '공용계정' 그대로)
- 👤 **직원 개인계정** (9명, 급여·출퇴근·식사·연차 전용) — 김민정 부원장 1 · 실장 1 · 데스크 2 · 간호 2 · 피부 3
- 구현: 목록은 **`role-accounts.js` `OWNER_ACCOUNTS`** 한 곳(`isOwnerAccount`·`accountKindLabel`). `resolveRole()` 이 Firestore 를 읽기 전에 이 목록이면 `'shared'` 를 돌려준다
  → settings/staff 에서 빠지거나 employees 에 없어도 로그인 유지. **role 은 'shared' 그대로**라 `isSharedAccount()` 분기·관리자 판정(bizAdmins·adminHigh·crmAccess·dailySales)·메뉴가 예전과 100% 같다.
  `sharedUser()` 가 `{name:'대표원장', isOwner:true}` 를 붙여 헤더·내정보·공지/수정요청/인계/로그 작성자(currentUser.name)가 '대표원장'으로 저장·표시된다.
  모바일 내 계정 시트·더 보기 부제, 관리자 설정 권한 목록(💵 매출·📣 SNS)의 종류 칸도 '대표원장'. 승인자 기록(`_staffApproverName`)은 예전처럼 로그인 이메일.
  과거 문서의 `createdBy:'공용계정'` 은 바꾸지 않는다. lumi-crm 은 `web/src/core/staffAuth.ts` `OWNER_ACCOUNTS`(같은 목록) — 상단 `대표원장(clinic.lumi)`.
- 테스트: `node --test test/accounts` (`owner-accounts.test.mjs`).

## 🩺 옛 상담 화면 → 상담 차트 통합 (2026-12-24 · 원장님 12:40)

- `showTop('consult')` 는 맨 앞에서 `consultChart` 로 바뀐다(권한 가드보다 먼저) → CRM 헤더 **← 상담**(라벨 유지)·수가표 '상담으로'(`_feeBack`)·더 보기 consult 행 등 어디서 불러도 같은 🩺 상담 차트(`ConsultChartTab.open()`, 열려 있던 환자 유지).
- 옛 `tab-consult`·`renderConsult`·`_consultBack` 코드와 데이터는 그대로 — `showTop('consult',{legacyConsult:true})` 로만 열린다.
- 상담 차트 헤더: ← 홈 · 📝 설문(`consultChartSurveyBtn`) · 💬 CRM(`consultChartCrmBtn`, `CrmTab.syncButtons` 가 `canSee` 기준으로 켬 · `crm-tab.js?v=20261224a`).
- 테스트: `node --test test/ui` (`staff-consult-unify.test.mjs`).

## 🖥️ 상담 차트 데스크톱 4단 레이아웃 (2026-12-24 · 원장님 12:55/13:05 베가스형 동선)

- `.cc-grid` ≥1100px = `minmax(0,27fr) minmax(0,22fr) minmax(0,36fr) minmax(0,15fr)` — ① 컨텍스트 `#ccCtx` ② 타임라인(`#ccTimeline` max-height calc(100vh-200px) 내부 스크롤)
  ③ 메인 편집창 `#ccInput`(3창 textarea 확대 + 하단 sticky 바 `#ccStickyBar` = 합계 `#ccBarSub`·잔금 `#ccBarDue`·4버튼) ④ 📦 세트 레일 `#ccSetsRail`(sticky).
  768~1099 은 예전 2열(레일은 오른쪽 열 아래), 모바일은 세그먼트 '오늘 입력'에 레일이 같이 보인다.
- 세트 mount `#ccSetsMount` 는 renderInput 때마다 레일 안에 **새로 만든다**(ConsultSetsTab.render 가 el 에 리스너를 붙이므로 같은 요소 재사용 금지). render 계약·applySet·권한(canC||canD) 그대로.
  세트 텍스트 항목은 `S.activeRole`(focusin·roleJump) 창에 붙는다 — 원장 메모·스텝 메모, 기본은 실장 상담 노트. 오더·진단 태그는 예전과 같다.
- 헤더 좌측 정렬(12/24 원장님 12:55): `.cc-bar` = ← 검색 · `#ccPtTitle`(이름 · `#차트번호` · 📞 전체 전화번호 `tel:` 링크 `#ccPtPhone` — 출처 `consultClients.phone`, 없으면 생략, 읽기 전용) · + 새 방문 · ↻ 새로고침 이 왼쪽에 붙는다(`.cc-pt` flex:0 1 auto — 예전 flex:1 이 버튼을 우측 끝으로 밀었음).
  탭 헤더(← 홈 · 🩺 상담 차트 · 📝 설문 · 💬 CRM)도 `#tab-consultChart .view-head` 범위 CSS 로만 좌측 정렬(공통 `.view-head`·`.view-title` 은 그대로). 연락처 로드·저장 뒤 `renderTitle()` 재호출. 캐시 `consult-chart-tab.js?v=20261224b`.
  테스트 `test/consult/consult-chart-layout.test.mjs` · `consult-chart-header.test.mjs`.

## 📧 네이버 예약 메일 수집 → 예약판 (2026-12-24 · Phase 1 = dry-run · 원장님 14:17)

- 설계 **`docs/naver-mail-sync.md`**. staff@lumiclinic.co.kr 의 네이버 예약 알림 메일(발신 `naverbooking_noreply@navercorp.com`, 제목 4종)만 읽어 `appointments/naver_{예약번호}` 로 반영.
  ⛔ ceo@ 등 다른 메일함 금지 — `gmail.mjs` 가 위임 sub 상수 + `users/me/profile` 로 staff@ 아니면 중단, scope `gmail.readonly` 만.
- 코드 `scripts/naver-mail-worker/`: **`naver-mail-lib.mjs`**(순수 — `parseNaverMail`·`planAppointment`·`resolveLocks`·`simulate`·가리기) · `gmail.mjs` · `worker.mjs` · `auth-setup.mjs`(자격 B 키체인) · `run.sh` + launchd `kr.co.lumiclinic.naver-mail-sync.plist`(5분).
- 매핑: 접수 → requested · 확정 → confirmed(+slotLocks, 꽉 차면 거절 대신 `conflict` + 검토) · 취소 → cancelled(내 잠금 해제) · 변경 = 예약취소내역 cancelled + 신규예약내역 requested.
  트랙 유경훈 → yoo · 김민정 → kim · 피부관리/항노화주사(공용 7033917)·모르는 상품 → `track:''` + `naver.needsTrack`(확정이어도 requested → 데스크가 [예약 잡기]).
- 멱등 = `naver.events[received|confirmed|cancelled]` + `naverMailMessages/{gmailId}`. 상태는 앞으로만(늦게 온 접수·취소 뒤 확정은 기록만), 데스크가 채운 칸·내원 이후 상태는 덮지 않는다.
- 쓰기 조건: `--apply` **그리고** `naverMailSync/state.allowApply === true`(콘솔에서 켬). 기본 dry-run = Firestore 쓰기 0건. 콘솔은 예약번호 끝 4자리·가린 이름만. bookingSyncQueue·bookingConfig 안 건드림.
- 🔒 네이버 접수 점유(원장님 12/24 16:10): `channel 'naver'` + `requested` + 트랙·날짜·시작 있음 = 점유(`BookingLib.isNaverHold`). 판정은 `isBlockingAppt`(= blockingStatuses ∪ isNaverHold) 한 곳 —
  예약판 마감·[예약 잡기](옛 잠금 해제)·되돌리기(네이버 접수로 가면 잠금 유지)·슬롯 동기화·섀도우 계산기·메일 워커. **다른 채널 requested 와 `blockingStatuses` 설정은 그대로.** 트랙 미정(7033917)은 점유 아님.
- 미결: 7033917 트랙 자동 판정.
- 테스트: `node --test test/booking/naver-mail.test.mjs` (합성 픽스처 `fixtures/sample-mails.json` 7건 · 24케이스) · `naver-hold.test.mjs`(점유 7) · `booking-board.test.mjs`(점유 트랜잭션 2).

## 🔔 베가스 UI B 묶음 — 데스크 대기 경과 알림 카드 · 공지 아코디언 (2026-12-24 · 원장님 20:53)

- **알림 카드**(베가스 01): 🗂 데스크 현황판 3단 보드 위 `#cbAlerts`. 계산 **`desk-alerts-lib.js`**(`window.DeskAlertsLib`, 순수·쓰기 없음) — `buildAlerts({appointments, visits, date, now, track})`.
  · late = 예약(예약대기·예약금대기·확정) 시각 10분↑ 경과 미접수(30분↑ 긴급) · wait = 접수 후 로비 대기 15분↑(`arrivedAt`, 30분↑ 긴급) ·
    stay = 상담실 30 / 마취실 40 / 시술실 60분↑(`deskUpdatedAt`) · move = 최근 10분 안 단계 이동(정보). 기준은 `THRESHOLDS`.
  · 실시간 입실 로그·방 번호는 없어서 장소는 단계 이름(`PLACES` 로비·상담실·마취실·시술실). 펼침 3행 = 환자(차트#│성별│만나이│VIP│국적 — visits/appointments 에 값이 있을 때만) · 시술(담당│시술) · 입실/예약 정보.
  · 화면(consult-board-tab.js): 긴급 → 주의 → 정보, 기본 5건 + 더 보기, 행은 기본 접힘, 피드 전체 접기 `localStorage.lumi_cb_alerts_v1`. [차트] = 카드와 같은 `openChart`. 30초마다 다시 그림.
- **공지 아코디언**(베가스 05): 📢 공지 탭 `#noticeList` 만 `_noticeAccRowHtml` — 메타(`2026.09.08(화) 09:30 · 실장 김직원`, 날짜 = n.date, 시각 = createdAt KST, 작성일이 다르면 `· 작성 MM.DD HH:MM`) + 제목(첫 줄) 2줄.
  첫 항목만 펼침(`_noticeAccState` 로 누른 값 기억). 펼치면 일시/장소/대상(본문 `일시:`·`장소:`·`대상:` 줄 → 없으면 공지 날짜·@멘션) → 나머지 본문 → 이미지 → 수정/×. 순수 로직 **`notice-accordion-lib.js`**(`window.NoticeAccLib`).
  홈 오늘 공지·날짜 패널·출퇴근 탭 공지는 예전 `_noticeRowHtml` 그대로. 공지 데이터·규칙 변경 없음(공지 댓글 기능은 원래 없음).
- 💡 수정요청사항 목록은 ▼/▲ 버튼만 추가(2줄 말줄임·메타·완료·삭제 그대로).
- 테스트: `node --test test/consult/desk-alerts.test.mjs test/ui/staff-notice-accordion.test.mjs`.

## 🎨 상담 차트 3층 하이라키 UI · 📦 세트 트리 = treatmentSets (2026-12-24 · 원장님 20:58/21:21)

- 데이터(작업 A): 세트 트리 원천 = 수가표 시트 → 홈페이지 저장소 sync-price(`build-internal-orders.py`, 30분 launchd) → `~/.lumi-sync-price/internal-orders.json`
  → **`scripts/sync-treatment-sets.mjs --apply`** → `treatmentSets/{ts_…}`(145건 · 18카테고리 · 85시술명 · VIP PROGRAM·HOT PROGRAM 제외). 규칙 읽기 signedIn · 쓰기 false(Admin SDK 만).
  상태 `treatmentSetsSync/state`. 패널은 쓰지 않는다. 예전 `consultSets` 편집 UI 는 코드·컬렉션 보존, 진입은 `ConsultSetsTab.manage(true)` 만(트리 헤더에서 ⚙·📥 제거).
- 화면(작업 B, 표현만 — id·data-act·저장·금액 계산·`_chartCanEdit` 불변): 4단 `22/18/38/22fr`(1440px ≈ 305/249/527/305).
  1층 = 차콜 정체성(이름·#차트·📞 + [수정]=좌측 카드 연락처 행) · 2층 = 저장 하나만 `.cc-btn.pri` · 3층 = `--text-muted` 10~11px 접이식.
  상태색은 알러지 pill(`--red`)·수납완료 토글 활성(`--green`)·가격 확인(`--orange`) 세 곳만. 토큰은 `#tab-consultChart{--cc-*}` 별칭(:root 에 새 색 없음).
  · ⚠ 주의: 비면 회색 `＋ 주의 추가`, 있으면 빨간 pill + × · 입력칸은 `cautionOpen` 때만(Enter 저장 · Esc 닫기).
  · 좌측 카드 1장 `.cc-ctx-card` compact 행(오늘 주소증 → 원장 창 #ccCC 로 이동 / 공유 메모 / 바우처 / 사진 / 최근 경과) — `S.ctxOpen[key]` 펼침.
  · 편집창 = 슬림 바 2줄(날짜·역할 세그먼트·배지 / 방문유형·구분) + `#ccEditBody` 스크롤 + 하단 바. ≥1100px 에서 `#ccInput` 은 flex 열(높이 100vh−150) → 하단 바가 원장 메모를 덮지 않는다.
    스텝 창은 기본 접힘(`staffToggle`, 스텝 계정·roleJump 'staff' 는 펼침 — DOM 은 늘 있어 absorbInputs 그대로).
  · 하단 바: 합계·잔금 + `할인 · 예약금 ▾`(#ccPayAdj 안 #ccDisc·#ccDep) → 가격 확인 줄 #ccPendLine → 저장(Primary)·베가스 복사(Outline)·수납대기(Ghost)·수납완료(☐ 토글, paid 일 때만 초록 ✅).
  · 트리 줄(B-2/2 · 12/24): `▾/▸` 이 앞 · 카테고리 오더 수 배지 `.cs-cn`(11.5px 800 · 21px) · 시술명 옵션 수 `.cs-pn`(11px 700 회색 · 20px) · leaf 범위·가격 11px ·
    ＋ 는 `aria-label="추가"`(title 에 오더명) · 추가 토스트 `📦 {오더} · 추가`. 캐시 `consult-sets-tab.js`·`consult-chart-tab.js` `?v=20261224w`.
  · 오더 줄의 `원내`/`숨김` 태그는 `sourceSetId` 로 패널 문서(`ConsultSetsTab._state.ts`)를 찾아 표시(오더 필드 추가 없음).
- 테스트: `node --test test/consult`(`consult-chart-hierarchy.test.mjs` 6 · `treatment-sets-*` · `sync-treatment-sets`) · 규칙 `test/rules/treatment-sets.rules.test.mjs`(에뮬레이터).

## 👥 STAFF 관리 직원 카드 — 입사일·몇년차 · ⋯ 관리 메뉴 (2026-12-25 · 원장님 02:36)

- `_renderStaffEmployees` 카드 3번째 줄(회색 .72rem) = `_seEmployeeTenureMeta(emp, getToday())` → `{text, kind}`:
  재직 `입사 YYYY.MM.DD · N년 M개월 (K년차)` — K = `AnnualLeaveCore.cycleIndexOf(joinDate, 오늘)+1`(연차 주기와 같은 기준, 1년 미만 = 1년차, 2/29 입사 → 평년 3/1) ·
  기간은 달력 개월 차(`_seMonthsBetween`, 문자열 비교 — getTenure 의 365.25일 나눗셈 안 씀) · 미등록/형식 오류 `입사일 미등록` · 미래 `입사 예정 …` ·
  퇴사(`status:'inactive'` 또는 resignDate 지남) `입사 … ~ 퇴사 …`(퇴사일 없으면 `· 퇴사일 미등록`, 년차 없음). joinDate → hireDate 폴백. 읽기만 한다.
- 카드 우측 버튼은 `⋯`(`.se-emp-more`, 40×40, aria-haspopup="menu") 1개 → `_seToggleEmpMenu(btn,id)` 가 document.body 에 메뉴 하나만 붙인다
  (모바일 `body.mui-on`·<768px = 바텀시트+배경, 그 외 = fixed 팝오버, 아래 자리가 없으면 위로). 항목 `_seEmpMenuItemsHtml` = 🔑 비밀번호 초기화(로그인 없으면 disabled) ·
  ✏️ 정보 수정 · 구분선 · 🗑️ 삭제 — 각각 `_seCloseEmpMenu()` 후 기존 `_seResetEmployeePassword`·`_seOpenEmployeeModal`·`_seDeleteEmployee` 그대로.
  바깥 클릭·Esc·리사이즈·(팝오버) 스크롤·같은 ⋯ 재클릭·다시 그리기(`_renderStaffEmployees` 맨 앞)에서 닫힌다.
- 모바일 FAB 여백: `body.mui-on #staffAdminBody{padding-bottom:calc(var(--fab-size) + 24px + safe-area)}`.
- 테스트: `node --test test/ui/staff-employee-tenure.test.mjs`.
