# PROGRESS — 📢 공지 직원 @멘션(태그) (2026-12-22)

main 79822a8 기준. 원장님 지시(12/22 08:06 "멘션기능넣어줘.").

- [x] 순수 로직 **`notice-mention-lib.js`**(`window.NoticeLib`) — 디렉터리(employees 재직자·테스트 제외 + bizAdmins/adminHigh 이메일 → employees 에서 이름 보완) · 토큰화(`@` 앞이 시작/공백/문장부호일 때만, 아는 이름 최장 일치) ·
      `bodyHtml`(조각마다 `_esc`) · `computeMentions`(본문 기준 재계산·중복 제거) · `isMentionedTo`/`countMyOpenMentions` · 칩 삽입/제거 · 자동완성 질의/후보/치환.
- [x] staff.html: `notices.mentions[]`(소문자 이메일, 없으면 employees 문서 id) — addNotice·수정 저장 때 본문 기준으로 다시 계산. 기존 필드·문서 그대로(없으면 []).
      작성란 아래 직원 태그 칩(`#noticeMentionChips`, 선택 = 본문에 @이름 있음) + @ 자동완성(`#noticeMentionAc`, 최대 8명, ↑↓·Enter/Tab·Esc, mousedown preventDefault).
      editNotice → 화면 안 수정 모달(`#noticeEditModal`: 날짜·본문·칩·자동완성) → update({text,date,mentions,updatedAt}).
      본문 하이라이트 `_noticeBodyHtml`(미리보기·펼침 모두, 잘린 `@김리…` 는 일반 텍스트) · 홈/출퇴근 탭 헤더 `@내 멘션 N`(`topHomeNoticeMentionBadge`·`attHomeNoticeMentionBadge`, 미완료만) ·
      목록 `전체 / @내 멘션` 칩(완료 포함, 검색·select 와 AND, 공용계정은 숨김) · logout·showApp 에서 필터 초기화.
- 내 멘션 = mentions 에 내 이메일(소문자)·id, 또는 본문에 `@내이름`. 공용계정은 항상 아님. `@` 없는 "김민정 원장님" 표기는 멘션 아님.
- firestore.rules 변경 없음(notices `signedIn()` 그대로). mobile-ui.js 손대지 않음.
- 검증: `node --test test/ui test/crm` 72/72(신규 `test/ui/staff-notice-mention.test.mjs` 9건) · test/rules 제외 전체 450/450 · 인라인 스크립트·notice-mention-lib.js `node --check` 통과.
  헤드리스(Chrome 390×844, 목 데이터): 로그인 화면 콘솔 오류 0 · 칩 6개 한 줄 2~3개·높이 36px·문서 폭 390(넘침 없음) · 자동완성 `@김`→2명 → 선택 시 `@김리윤 ` · 수정 모달 12~378px·기존 @이름 칩 선택 · `<img` 이스케이프.
  (Firebase 로그인 포함 실제 흐름은 미실시)
- 배포 확인(b04a439): staff.html HTTP 200 · 라이브 md5 = main(0d46d3ab…) · 마커(배지 id 2·필터 칩·mentions 저장) 있음 · notice-mention-lib.js?v=20261222a HTTP 200 ·
  운영 로그인 화면 헤드리스(390×844) 콘솔 오류 0 · window.NoticeLib 로드됨.
- 남은 것: 수지 — 로그인해서 12/22 캐러셀 검토 공지에 @김민정 · @김리윤 멘션 걸기(실제 칩 표시·저장 확인). 기존 공지 mentions 백필 안 함(본문 @이름으로는 잡힘).

# PROGRESS — 💬 상담 CRM 탭 몰입 모드 · CRM 세션 초기화 (2026-12-22, 상담 CRM 작업창 1/2)

main 60cd6a7 기준 → b2d7249 배포. 원장님 요청(12/22 01:13 "상담crm창 작업하는 창이 작아").

- 원인: CRM iframe 이 일반 탭 셸(로고 헤더 67px · .content/.card 패딩 · 고정 하단 탭바 74px) 안에 있어 1280×800 에서 보이는 작업창 1219×586(73%).
  로그아웃이 reload 없이 UI 만 리셋해 iframe 이 이전 계정 토큰을 물고 있었음(12/21 desk PC 마스킹 오표시).
- [x] `body.crm-focus`(헬퍼 `_crmFocus`) — showTop 에서 `view==='crm'` 일 때만 켬, showTopHome·openFineshotTab·openInventoryFromTop·예전 탭 클릭·displayTabs·logout·showApp 에서 끔.
      CSS 는 스타일시트 끝 `body.crm-focus` 스코프만(헤더·#mainBottomNav·FAB 숨김, content/card 여백 0, #crmFrame flex 채움 · `body.crm-focus.mui-on #crmFrame` 으로 모바일 !important 높이 규칙 이김).
      CRM 헤더 줄에 ⌂ 홈 버튼 추가(로고 헤더 대신).
- [x] `CrmTab.reset()`(crm-tab.js) — iframe src=about:blank · currentView 초기화 → 다음 open() 때 새로 로드돼 need-token 으로 새 토큰 요청. logout()·showApp() 에서 호출.
      토큰 응답 조건(shouldAnswer)·배지 처리는 그대로. 캐시 `crm-tab.js?v=20261222a`.
- 검증: `node --test test/crm test/ui` 63/63 · 전체 450 중 441 통과(9 실패 = test/rules 에뮬레이터 없음, 기준선) · 인라인 스크립트 3개·crm-tab.js `node --check` 통과.
  헤드리스 정적 프로브(Chrome, staff.html 실제 CSS·마크업): crm-focus 에서 iframe left 0 · 폭 = 창 폭 · top 39.5 · bottom = 뷰포트 끝, 헤더·탭바 display:none / crm-focus 없으면 헤더 block·탭바 flex(기존 그대로).
  (Firebase 로그인 포함 실제 앱 흐름 헤드리스는 미실시 — 정적 프로브만)
- 배포 확인: staff.html HTTP 200 · 라이브 md5 = main(8b1410fd…) · crm-focus 문자열 있음 · crm-tab.js?v=20261222a HTTP 200(function reset 포함).
- 남은 것: 2/2 [lumi-crm] 작업창 공간 극대화(매뉴얼 오버레이·열 폭·상단바 슬림) — iframe 폭이 1280 초과가 되어 lumi-crm 이 xl 레이아웃으로 바뀜(2/2 에서 조정).
  실제 기기(데스크 PC·아이폰)에서 로그아웃→다른 계정 로그인 후 CRM 마스킹이 새 계정 기준인지 확인 필요.

# PROGRESS — 🔐 통합앱 로그인 전환 박자 수정 (2026-12-22)

main f744d49 기준. 원장님 아이폰 Face ID 자동완성 로그인 때 전환이 덜컹이던 문제(#22355).

- 원인: ① 로그인 폼이 세션 판정 전부터 살아 있고, 관리자 복원 가드(토큰 갱신 + settings 7문서 순차 조회 뒤 signOut)가 늦게 와서
  자동완성으로 채운 비번칸을 지우고 🔒 를 띄움 · attemptLogin 의 `_loginSeq++` 가 `await setPersistence` 뒤라 그 창에서 가드가 직접 로그인을 못 봄
  ② 로그인 버튼 잠금·재진입 가드 없음(1~4초 무반응 + 이중 제출) ③ 공용계정 showApp 이 displayTabs(inventory) → await initInventoryTab → showTopHome 순서라
  '재고' 화면이 먼저 보였다가 홈으로 점프 ④ checkAuth() 가 mobile-ui.js 로드 전에 불려 복원이 빠르면 탭바·홈 착지 누락.
- [x] P0-1 `#loginScreen data-auth="checking|ready"` 게이트(⏳ 세션 확인 중… · 폼 disabled · 15초 안전 해제) · `lumi_last_login{email,admin}` 캐시로
      관리자 재오픈 시 네트워크 전에 즉시 signOut · null 분기는 입력·제출 중이면 값/포커스/문구 안 덮음(비번칸 강제 클리어 제거, 🔒 1회) ·
      복원 콜백 await 뒤마다 `_loginSeq` 확인 · 실패 분기 signOut 도 확인 후 · 가드에 `_loggingIn` 포함(가드 자체는 유지)
- [x] P0-2 attemptLogin `_loggingIn` 재진입 가드 · 잠금/seq/interactive/버튼 '로그인 중…' 을 setPersistence 앞으로 · showApp·실패 때 원복 ·
      같은 계정 재로그인(Firebase 이벤트 없음)은 attemptLogin 이 `_handleAuthState` 를 직접 호출
- [x] P0-3 공용계정 showTopHome() 을 재고 로딩 앞으로 · loginScreen 숨김/appContainer 표시는 홈·afterLogin 세팅 뒤 같은 동기 틱 · 재고 데이터는 그 뒤에 채움
- [x] P1 복원 토큰 `getIdToken()`(권한 오류 때만 강제 갱신) · resolveRole ∥ refreshBizAdminStatus 병렬(실패 시 1회 순차 재시도 — 비관리자 오차단 방지) ·
      `checkAuth()` 를 booking-board-tab.js 뒤 별도 인라인 스크립트로 이동. 외부 JS 는 안 고쳐 ?v= 변경 없음
- [x] 테스트 test/ui/staff-login-transition.test.mjs 7건 · 전체 437+7 중 실패 9 = test/rules(에뮬레이터 없음, 기준선) · 인라인 스크립트 node --check 통과
- [x] 목(mock) Firebase 헤드리스 Chrome 390×844 실측: 관리자 세션 복원(캐시 없음) → 1RTT 뒤 ID 채움+🔒 → 자동완성·이중 제출 signIn 1회 → 첫 앱 프레임 tophome(재고 프레임 0) ·
      관리자 캐시 → Firestore 조회 0회로 즉시 재인증 화면 · 같은 탭 새로고침/직원 복원 → 바로 홈 · 직원 탭바 홈|상담|재고|근태|더 보기 · 콘솔 오류 0
- [x] push 81b4fed → Vercel: 운영 staff.html HTTP 200 · md5 = main(0454a79c…) · 마커 data-auth="checking"·세션 확인 중·lumi_last_login·loginBtn 확인 ·
      mobile-nav.js·mobile-ui.js(?v=20261221d, 변경 없음) HTTP 200 · 헤드리스 Chrome 390px(checking → ready)·1280px(ready) 로그인 화면까지 콘솔 오류 0건
- 남은 것: 실제 아이폰 Face ID·자동완성 확인(원장님)

---

# PROGRESS — 📅 자체 예약판 Phase 1-A 3/3 · 통합앱 연결 · 상담 차트 프리필 (2026-12-21)

main f3c8816 기준. 단계마다 커밋.

- [x] 선행 확인: booking-lib.js·booking-board-tab.js(window.BookingBoardTab) 있음 · staff.html 에 tab-booking 없음 · 1/3(67895a2·3eb1028·3bf34bb·9e00e5b)·2/3(bb6d14e·95f3f1a) 커밋 확인
- [x] ① staff.html: 홈 행 `topHomeBookingBtn` · 노출(전 직원) · `#tab-booking`/`#bookingBoardBody` · 라우터 `booking` · 스크립트 태그 (a710119)
- [x] ② mobile-nav.js(VIEW_GROUP·더 보기 업무 행) · mobile-ui.js(show.booking) · 캐시 버전 mobile-* d / consult-chart-* b
- [x] ③ consult-chart-lib.js `appointmentId`·`applyAppointmentPrefill`·`appointmentNoteLine`·`inferCategoryLocal` / consult-chart-tab.js `open(opts)` 프리필 · 신규 저장 후 `appointments.visitId`(실패 무시) ·
      loadPatientData 환자 바뀜 가드(라우터 open() 과 open(opts) 가 겹칠 때 예전 환자 결과 버림)
- [x] ④ 테스트 +7(test/ui 5 · test/consult 2) · 회귀 10묶음 428/428 · 전체 437 중 실패 9 = test/rules(에뮬레이터 없음, 기준선) · node --check 6파일 + 인라인 스크립트 통과
- [x] ⑤ push a710119·0032ca6 → Vercel: 운영 staff.html·booking-lib.js·booking-board-tab.js·mobile-nav.js·mobile-ui.js·consult-chart-lib/tab.js HTTP 200,
      HTML 마커 tab-booking·topHomeBookingBtn·booking-board-tab.js?v=20261221a·mobile-nav.js?v=20261221d 확인 · Actions Deploy Firestore & Storage Rules(9e00e5b, 1/3 규칙) success
- [x] ⑥ 헤드리스 Chrome 390×844·1280×900: 로그인 화면까지 콘솔 오류 0건(경고만: autocomplete·apple-mobile-web-app-capable 기존). 로그인 뒤 예약판·프리필은 실기기 확인 필요

---

# PROGRESS — 📅 자체 예약판 Phase 1-A 2/3 · booking-board-tab.js (2026-12-21)

main a2a54da 기준. 단계마다 커밋.

- [x] ① 뼈대·그리드: 스타일(bbStyle)·마운트·설정 읽기·appointments 1일 구독·데스크 그리드·모바일 리스트·요약·예약대기 목록
- [x] ② 드로어·새 예약 폼·[예약 잡기]·시간 변경·상태 전이 트랜잭션(slotLocks)·이력·다음 예약·상담 차트 열기
- [x] ③ test/booking/booking-board.test.mjs 6건(구조 · 가짜 Firestore 트랜잭션 4 · 렌더 스모크) · 회귀 10묶음 421/421 · test/rules 미실행(에뮬레이터 없음)
- [x] ④ push 95f3f1a · 운영 staff.lumiclinic.co.kr/booking-board-tab.js HTTP 200(server: Vercel) · origin/main 과 바이트 동일
- 3/3 이어받기: staff.html 에 `#bookingBoardBody` 마운트 + `<script src="booking-lib.js">` → `<script src="booking-board-tab.js">` + 라우터 `BookingBoardTab.open()`.
  상담 차트 연결은 `showTop('consultChart')` 를 await 한 뒤 `ConsultChartTab.open({chartNo,name,appointmentId})` (booking-board-tab.js `openConsultChart`).

---

# PROGRESS — 📅 자체 예약판 Phase 1-A 1/3 (2026-12-21)

main d2963ed 기준. 단계마다 커밋.

- [x] 1. booking-lib.js + test/booking (67895a2)
- [x] 2. firestore.rules(appointments·slotLocks·bookingSyncLogs·bookingSync·settings/bookingConfig) + test/rules/appointments.rules.test.mjs 19케이스 (3eb1028)
- [x] 3. scripts/seed-booking-config.mjs + dry-run (3bf34bb) — 운영시간 구간은 Firestore 저장용 '09:00-11:30' 문자열(배열 중첩 불가)
- [x] 4. 회귀 node --test(booking·consult·crm·erp·inventory·leave·receipt·surveys·treatprep·ui) 415/415 통과. test/rules 는 에뮬레이터 없음(firebase CLI 미설치)으로 미실행
- [x] 5. push 9e00e5b · 운영 staff.lumiclinic.co.kr/booking-lib.js HTTP 200(마커 encodeConfigForFirestore 확인) · Actions Deploy Firestore & Storage Rules success
- 다음: 2/3 booking-board-tab.js 화면 · 3/3 staff.html 연결

---

# PROGRESS — 🩺 상담 차트 Phase 1 (2026-12-21)

main e8d0be3 기준. 단계마다 커밋.

- [x] 1. consult-chart-lib.js + test/consult (13건)
- [x] 2. firestore.rules consultClients + test/rules/consult.rules.test.mjs (에뮬레이터·Java 없음 → 미실행)
- [x] 3. consult-chart-tab.js (window.ConsultChartTab)
- [x] 4. staff.html 연동 + mobile-nav.js·mobile-ui.js + test/ui
- [x] 5a. CLAUDE.md 메모 · 헤드리스 Chrome 하네스(가짜 Firestore)로 검색→차트→오더→저장·수납·주의/메모·복사 흐름 확인, 1280/390 렌더 확인
- [x] 5b. push(e4509ef) → Vercel 배포 확인(운영 `staff.html`·`consult-chart-lib.js`·`consult-chart-tab.js`·`mobile-nav.js`·`mobile-ui.js` = origin/main 바이트 동일 · HTTP 200 · 마커 `tab-consultChart`/`topHomeConsultChartBtn`/`consult-chart-tab.js` 존재) · Deploy Firestore & Storage Rules 성공(run 50704852227)
- [x] 검증(2026-12-21 마무리, 10:03 타임아웃이 결과요약 전에 끊긴 몫): `test/consult` 13/13 · 회귀 9묶음 391/391 · 전체 391/399(실패 8 = `test/rules` 8파일, 에뮬레이터 없음 기준선 7 + 신규 consult 1) · 문법검사 통과
- [ ] 로그인 뒤 실기기(아이폰) 확인

---

# PROGRESS — 통합앱 모바일 UI 리뉴얼 · Slack 벤치마킹 (2026-12-21)

main 0215679 기준 · 백업 `backups/mobile-ui-20261221-0721/`·`-0800/`(gitignore). 07:31 타임아웃 시도의 미커밋 작업을 살려 1/2 로 커밋.

- [x] mobile-nav.js(순수) + mobile-ui.js(화면) · staff.html 스타일·마운트·훅
- [x] 헤더 · 퀵 카드 · 아코디언 홈 · 알약 탭바 · + 버튼 · 더 보기
- [x] 디자인 토큰(--sp-1/2/3 8·16·24 · --tap-min 48 · --app-header-h/--app-tabbar-h/--fab-size) · 버튼 48px
- [x] test/ui 23건 · 전체 376 중 369 통과(실패 7 = test/rules/* 에뮬레이터 미실행 기준선)
- [x] 헤드리스 Chrome 390/430/1280 렌더 확인(로그인 상태는 currentUser 주입으로 흉내)
- [ ] 원장님 아이폰(홈 화면 PWA) 실기기 확인

## 2/2 마무리 (2026-12-21)
- [x] 1/2 선행 확인(649802e, origin 반영·배포 200) · 백업 `backups/mobile-ui-20261221-*`
- [x] 더 보기에서 연 화면 → 탭바 '더 보기' 활성 유지(origin) · 퀵 카드 '오늘 일정·공지'(진료일정 칩 요약) · `_renderHomeTodayStatus` 훅
- [x] 별칭 collapseState·_renderHomeBadges · 캐시 버전 b
- [x] 테스트 test/ui 28건(+5) · 회귀 8묶음 374/374 · 전체 381 중 실패 7 = test/rules(에뮬레이터 없음, 기준선)
- [x] 헤드리스 Chrome 390×844: 로그인 화면까지 콘솔 Uncaught 없음(로그인 후 화면은 인증 필요해 미확인)
- [x] push → Vercel 배포 검증

---

# PROGRESS — 식사 영수증 OCR 승인번호 오인식 수정 (2026-12-18)

브랜치: `claude/receipt-ocr-fix` (main 44a0475 기준). push·배포 안 함.

- [x] 0. 파서 순수 함수 분리: `functions/receipt-parser.js` (index.js 는 require)
- [x] 1. CU 재현 테스트 `test/receipt/` (현재 코드로 6,636,298 재현 확인)
- [x] 2. 파서 방어: amountNear 같은 줄 엄격성·번호 문맥·상한·교차검증·품목 분리 + warnings
- [x] 3. layoutWordRows 국소 기울기 보정
- [x] 4. staff.html 확인 필요 경고·자동 채움 차단
- [x] 5. 검증·결과요약 (아래)

## 결과 (2026-12-18)
- 커밋: 0218ea0(분리) → 5e0d0a8(파서 방어·교차검증) → 75b70ab(줄 복원·warnings 응답) → a64ab0b(통합앱 확인 필요)
- 테스트: `node --test test/receipt` 35/35 통과. 전체 `node --test "test/**/*.test.mjs"` 104 중 99 통과,
  실패 5건은 모두 test/rules/* — Firestore 에뮬레이터 미실행(ECONNREFUSED 127.0.0.1:8080), 이번 변경과 무관.
- CU 사고 영수증: 26줄 입력·대조군·단어 좌표 입력 모두 총액 5,500 · high, 품목 3,900 + 1,600, warnings 없음.
- 남은 수동 단계: push/PR·병합 → Functions 배포(Actions Deploy Cloud Functions, only: ocrReceipt) + Vercel 재배포(staff.html).

---

# PROGRESS — 개인계정 공지·출퇴근 메인 · 상담 탭 숨김 1/2 (2026-12-22)

- [x] 이전 통합 작업(601초 타임아웃) 미커밋 변경 확인 → 그대로 활용(staff.html·mobile-ui.js·crm-tab.js·booking-board-tab.js·테스트 4)
- [x] 판정 `_isPersonalStaff()` = 공용 아님 ∧ bizAdmins·adminHigh·crmAccess 아님 (관리자 판정은 showApp 전에 await)
- [x] 첫 화면 = 출퇴근 탭(출근/퇴근 버튼 맨 위 → 공지 → 오늘 근무), 모바일도 홈으로 덮지 않음
- [x] 상담 숨김 crm·consult·consultChart·survey (홈 행·탭바·퀵카드·더 보기·?open=crm·예약판 버튼 + showTop 가드)
- [x] 테스트 전체 464 중 455 통과, 실패 9 = test/rules 기준선 · 신규 test/ui/staff-personal-main 5/5
- [ ] 2/2: 출퇴근 오류(5회 재진입) 진단·수정
