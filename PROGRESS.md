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
