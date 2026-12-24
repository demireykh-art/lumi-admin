# PROGRESS — 💵 매출 결산 스위치 ON 인 업무용 공용계정(desk@) 진입 허용 (2026-12-24)

원장님 17:53 "desk계정에 매출보고 할수잇게해줘 / 권한이 켜져있는데 왜 안되지?"

- [x] 원인: role-accounts.js BLOCKED_VIEWS 의 dailySales 무조건 차단이 settings/dailySales.emails 스위치를 무시(3090413 도입).
- [x] `isBlockedView(email, view, opts)` — dailySales 는 `opts.canDailySales === true` 일 때만 통과. staff.html showTop 가드가 `_dsCanSeeSales()` 를 넘김. 나머지 4화면 차단·FORBIDDEN_LISTS·규칙 그대로.
- [x] `role-accounts.js?v=20261224c` · 테스트 test/accounts 16 (추가 2: 스위치 ON/OFF 순수·showTop 가드 하네스).

# PROGRESS — 🖥️ 상담 차트 데스크톱 4단 레이아웃 (베가스형 동선, 2026-12-24)

원장님 12:55 "실제 입력하는 창이 너무 우측에 있어서 위치를 변경" · 13:05 개편안 확정.

- [x] `.cc-grid` 3열(280px | 1fr | 400px) → 4열 `minmax(0,27fr) minmax(0,22fr) minmax(0,36fr) minmax(0,15fr)` — 컨텍스트 · 타임라인(내부 세로 스크롤) · 메인 편집창(히어로) · 📦 세트 레일(`#ccSetsRail`, sticky).
- [x] 세트 mount 를 #ccInput(실장 창) 안 → 4번째 열로. ConsultSetsTab.render 계약·applySet 그대로, 텍스트 항목은 마지막에 포커스한 창(원장·스텝 메모, 기본 실장 노트)에 넣음. 레일 좁은 폭 스타일은 consult-chart-tab.js 의 `.cc-col-sets .cs-*`.
- [x] 메인 편집창 하단 sticky 바(합계·잔금 + 4버튼). 태블릿 768~1099 은 2열 유지(레일은 오른쪽 열 아래), 모바일은 '오늘 입력' 아래에 레일.
- [x] 헤더(Row 1·Row 2 좌측 정렬)는 44032afe 가 아직 대기라 손대지 않음.
- [x] 테스트 test/consult/consult-chart-layout.test.mjs 3 · 전체 642 중 632 통과(실패 10 = 에뮬레이터 필요한 test/rules). 캐시 consult-chart-tab.js·consult-sets-tab.js ?v=20261224a.

# PROGRESS — 🩺 CRM '← 상담'·옛 상담 화면 → 새 상담 차트 한 화면 통합 (2026-12-24)

원장님 12:40 "crm에서 상담 버튼으로 가면 안쓰는 창 … 최근에 만든 차팅 창을 옮겨오면 … 두곳다 동일한 창".

- [x] staff.html `showTop` 맨 앞(권한 가드보다 먼저) `view==='consult'` → `'consultChart'` 위임 — CRM ← 상담·수가표 '상담으로'(_feeBack)·숨긴 홈 행·더 보기 consult 행 모두 같은 tab-consultChart(`ConsultChartTab.open()` 재사용, 복제 없음). 옛 화면은 `opts.legacyConsult` 로만 열림.
- [x] 상담 차트 헤더 ← 홈 · 📝 설문(`consultChartSurveyBtn`) · 💬 CRM(`consultChartCrmBtn`, `CrmTab.syncButtons` = canSee 기준) · `crm-tab.js?v=20261224a`. CRM '← 상담' 라벨 유지.
- [x] 옛 tab-consult·renderConsult·_consultBack·데이터 보존(삭제·마이그레이션 없음). ?open=consult 딥링크는 원래 consultChart 라 변경 없음.
- [x] 테스트 test/ui/staff-consult-unify.test.mjs 5 + staff-crm-focus 캐시 버전 갱신 · 전체 639 중 629 통과(실패 10 = 에뮬레이터 필요한 test/rules).

# PROGRESS — ✏️ 상담 차트 3창(원장·실장·스텝) 전 계정 전체 편집 개방 (2026-12-24)

원장님 00:25 "전 스텝 모든 창다 수정가능하도록하자".

- [x] staff.html `_chartCanEdit` → 세 창 모두 true(chartRole 과 분리) · `_chartMyRole`·`_chartDefaultTab` 그대로(기본 창 유지) · 차팅 역할 관리 모달 안내문 수정.
- [x] role-accounts.js `canEditSection` 세 창 true + `CHART_EDIT_ALL` · `role-accounts.js?v=20261224a`. consult-chart-tab.js·lib 는 `can()`→`_chartCanEdit` 경유라 수정 없음.
- [x] 테스트 test/accounts 9(갱신 1 + 추가 2: staff.html 실제 함수 하네스·민감 차단 유지) · 전체 620 중 610 통과(실패 10 = 에뮬레이터 필요한 test/rules, 기준선 618/608 과 같음). firestore.rules 변경 없음.
- [ ] 5종 실계정 로그인 검증은 비밀번호가 없어 못 함 — 코드 경로·자동 테스트로 대체.

# PROGRESS — 🧑‍💼 업무용 공용계정 5종 권한·메뉴 분리 · 계정 생성 스크립트 (2026-12-23)

원장님 지시 12/23 22:51 "nurse.skin.desk / Dr1 / Ct1" · "메일필요없지"(Firebase Auth 전용).

- [x] `role-accounts.js` 역할표(코드 상수) + staff.html 연결 3곳(sharedUser · _chartVisibleNow · showTop 차단) · dr1 담당의 기본값 김민정.
- [x] `scripts/provision-role-accounts.mjs` (dry-run 기본, --apply 때만, 멱등, 비밀번호 평문 미기록).
- [x] 테스트 `test/accounts/role-accounts.test.mjs` 7 · 전체 607 중 597 통과(실패 10 = 에뮬레이터 필요한 test/rules, 기준선과 같음). firestore.rules 변경 없음.
- [ ] 운영 Firestore 명단 읽기 못 함(이 맥에 서비스 계정 키·gcloud 없음) · 실제 계정 생성은 원장님이 스크립트 실행 · 5종 실로그인 검증은 비밀번호 생성 후.

# PROGRESS — 📋 옛 상담 차팅 홈 숨김 · 🩺 상담 차트 원장·실장·스텝 창 · 담당의 기본값 (2026-12-23)

원장님 지시 12/23 #26825 "없으니까 숨겨도되는데 원장 실장 스텝 창은 있어야되" · IMG_6019(desk@ 담당의 "공용계정").

- [x] staff.html: 홈 `업무` 📋 상담 차팅 행(`topHomeChartingBtn`) 항상 숨김 → 더 보기 행도 따라 숨음(`shown()`). `tab-charting`·`chartingEdit`·visits·`showTop('charting')` 은 보존(되살리기 = 한 줄).
- [x] consult-chart-tab.js 오늘 입력을 역할 창 3개로 묶음(필드 id 그대로): 🩺 원장(담당의·주소증·진단 태그·**원장 메모 = doctorSection.freeNote**) /
  💬 실장(상담자·상담 노트·📦 세트·오더·금액) / 🧑‍⚕️ 스텝(준비 카드 상태 목록 · **스텝 메모 = staffSection.generalMemo** · 🧰 준비 카드 열기).
  상단 바로가기 `#ccRoleNav`(모바일 sticky, 48px 탭). 편집 권한은 기존 `_chartCanEdit` 그대로(🔒 표시).
- [x] 스텝 창 준비 완료·재고 차감은 기존 v2 엔진 화면을 재사용: `chartingOpenEdit(visitId, null, {backTo:'consultChart'})` + 스텝 탭, ← 목록 = `chartingEditBack()` 로 상담 차트 복귀(돌아오면 방문 다시 읽음).
- [x] 담당의: `ConsultChartLib.defaultDoctorName` — 공용계정(role shared·이름 '공용계정')은 빈값, 개인계정은 본인 이름(예전 그대로). 입력칸 → select(선택/유경훈/김민정 + 기존 값 보존 `doctorOptions`).
- [x] 데이터(읽기 전용 집계, clinic.lumi@ gcloud 토큰 REST): visits 2건(2026-08-09·10, 예전 공용계정 작성·status done, doctorName 필드 없음) · consultClients 0 · consultSets 0.
  담당의가 '공용계정' 등 비원장 값인 기존 레코드 0건. 쓰기·삭제 없음. firestore.rules 변경 없음.
- [x] 테스트 `test/consult/consult-roles-ui.test.mjs`(8) · 전체(규칙 제외) 576/576 · ?v=20261223b.
- [ ] 구조 메모: 준비 완료·재고 차감 엔진은 staff.html 전역(_chartingDraft·_chartingCurrent)에 묶여 있어 상담 차트 안으로 직접 옮기지 않았다(옛 편집 화면 스텝 탭을 연다).
  오더 입력은 예전처럼 상담(실장) 권한 — 역할이 'doctor' 로만 지정된 계정은 오더를 못 넣는다(미지정·multi 는 전부 편집).

# PROGRESS — 🩺 desk@ 공용계정 상담 차트·상담 차팅·설문 개방 (2026-12-23)

원장님 승인 12/23 #26395 "1. 열어줘" — 직전 desk 개방 (2/2) 의 [원장 확인 필요] 항목.

- [x] staff.html: `_chartVisibleNow()` 신설 = 로그인 ∧ (개인계정 ∥ bizAdmins ∥ adminHigh ∥ **crmAccess**). 홈 📋 상담 차팅·🩺 상담 차트·📝 설문 행(`_chartVisible`)과
  `?open=consult&patient=|draft=` 바로 열기(`chartOk`)가 같은 함수를 쓴다. crmAccess 없는 공용계정(staff@ 등)은 계속 숨김. 더 보기 행은 홈 행 노출을 따라간다.
  라우터 가드(`_CONSULT_VIEWS`·`_isPersonalStaff`)·관리자 설정·권한 목록 미변경. 외부 JS 변경 없음 → ?v= 대상 없음(staff.html 은 version-check ETag 로 갱신).
- [x] firestore.rules 점검: visits·consultClients·consultSets·consultLinkDrafts·surveys(read)·surveyLinks 모두 `signedIn()`, desk@ 는 signedIn 화이트리스트에 있음 → 규칙 변경 없음.
- [x] 테스트 `test/ui/staff-chart-visible.test.mjs`(4) · 전체 578 중 568 통과(실패 10 = test/rules 에뮬레이터 ECONNREFUSED, 기준선 동일) · 인라인 스크립트 node --check OK.

# PROGRESS — 🔕 desk 개방 (2/2) chatConfig 안내문구 · 권한 목록 5종 isAdmin() (2026-12-23)

원장님 지시 12/23 #26246 "desk계정에서 안내문구 변경 가능하도록" · #26258 "다른 권한 제한도 확인해서 풀어줘".

- [x] staff.html: 홈 `업무` 고객 채팅 행 위에 **🔕 채팅 안내문구**(`topHomeChatNoticeBtn` → `showTop('chatSettings')`) — 노출 `_canEditChatNotice()` = 공용계정(role shared) ∧ (crmAccess ∥ bizAdmins ∥ adminHigh).
  공용계정 진입 시 연동 상태·🧪 가짜 채팅 박스 숨김, 뒤로 = 홈. 저장 필드는 그대로 offHoursEnabled·Start·End·Message + updatedAt·updatedBy(merge). 저장 결과 표시 `#chatSettingsStatus`(예전엔 실패가 콘솔에만).
  외부 스크립트 변경 없음 → ?v= 올릴 대상 없음.
- [x] firestore.rules settings/{docId}: bizAdmins·adminHigh·snsAccess·dailySales·crmAccess 쓰기 = isAdmin() 만(나머지 settings 그대로). 클라이언트 쓰기는 ⚙ 관리자 설정(bizAdmins 전용) 3곳뿐이라 기존 화면 영향 없음.
- [x] 테스트 `test/rules/settings-perms.rules.test.mjs`(12묶음, 에뮬레이터) — 맥에 Java·firebase CLI 없어 미실행.
- [ ] [원장 확인 필요] `_chartVisible`(상담 차트·차팅·설문 공용계정 숨김)·개인계정 권한 — 미변경. desk@ 에서 CRM 「🩺 차트 열기」는 차트가 안 열릴 수 있음.

# PROGRESS — 📞 예약판 재예약 콜백 요청·통화 로그 + 공지 @멘션 공백 이름 (2026-12-22)

원장님 사전 승인 12/22 22:25 "좋아" — 방침 22:24 "기록을 통합앱에 해서 모든 예약관련을 한곳으로".

- [x] A. `booking-callback-lib.js`(신규, 순수) + `booking-board-tab.js` 드로어 `#bbCbBox` — 상태 5종(요청대기·통화완료(변경희망)·부재중·보류·취소완료),
  appointments 추가 필드 `callback`·`callbackLogs[]`(트랜잭션 append, 최신순 표시) · 칩/모바일 카드/예약대기 📞 배지 · 요약 `📞 콜백 진행 N`.
  예약 status·STATUS_LABELS·history 불변, firestore.rules 변경 없음(appointments update = isBookingEditor 그대로). 안내 문구 + 📋 복사, 민감정보 안내, 주민번호 형태 메모 거부.
- [x] B. `notice-mention-lib.js` — buildDirectory 공백 이름 허용(연속 공백 1칸) · isMentionedTo 이름 fallback 공백 허용 · autocompleteQuery(text, cursor, dir) 공백 이어 친 검색어 유지.
  `@KIMURA AYANO` = 토큰 1개 · 배지 · computeMentions → synlee8024@naver.com.
- [x] 테스트: test/booking 47/47 · test/ui 포함 122/122 · 전체 557 중 548 통과(실패 9 = test/rules 에뮬레이터 없음, 기준선 547 중 538 과 같음) · node --check 4파일 OK.
- [x] 배포 확인(f8b29eb): staff.html HTTP 200 · 라이브 md5 = origin/main · booking-callback-lib/booking-board-tab/notice-mention-lib 200·md5 일치 ·
  태그 booking-callback-lib.js?v=20261222a · booking-board-tab.js?v=20261222c · notice-mention-lib.js?v=20261222b · 헤드리스 Chrome 390×844 콘솔 오류 0 ·
  라이브 `NoticeLib.bodyHtml('@KIMURA AYANO 확인')` → 배지 span.
- [ ] 남은 것: 실기기에서 콜백 기록 1건(운영 쓰기라 미실시) · 12/23 공지(IM9CyDAggxFpBr08wB15) 본문이 `@KIMURA AYANO` 그대로면 자동 배지, 다른 표기면 공지 수정에서 칩 재선택 · 규칙 에뮬레이터 테스트 미실행(규칙 변경 없음).

# PROGRESS — 🗂 상담 차트 Phase 2 (1/2) 저장소 리전 감사 + 데스크 현황판 (2026-12-22)

원장님 결정 12/22 20:43~44 "의료정보는 외국 저장소로 가면 안된다" → "1+2 같이".

- [x] 1. 리전 실측 감사(읽기 전용, `~/google-cloud-sdk/bin/gcloud` · clinic.lumi@) → `docs/region-audit-2026-12-22.md`
  · Firestore (default)·lumiclinic-db = asia-northeast3 · Storage firebasestorage.app·crm-media·gcf = ASIA-NORTHEAST3 · Functions 19 / Cloud Run 20 = asia-northeast3 · Vercel = 정적 CDN(icn1 엣지)
  · 국외(US multi-region): `901456209944-global-cloudbuild-logs`(빌드 로그) · `lumiclinic-c1a95_cloudbuild`(lumi-crm 배포 소스 tgz) — 환자 데이터 아님
- [x] 2. 현황판 consult-board-lib.js · consult-board-tab.js · staff.html 행/탭/라우터 · mobile-nav/ui · consult-chart-tab open({visitId})
- [x] 3. 테스트 node --test(crm consult erp inventory leave receipt surveys treatprep ui booking attendance) 531/531 · 헤드리스 하네스(/tmp/cbh, 가짜 db) 1280px·374px 렌더 확인
- [x] 1/2-A 재실측(12/22 22:25 재등록분) → `docs/data-residency-audit.md` — 초안 값 전부 일치 확인 + 추가: Cloud Logging `_Default`·`_Required` = **global**,
  Google Drive 「오더별환자」 원본 xlsx(차트번호·이름·오더·금액, 위치 지정 불가), Artifact Registry·Scheduler·Pub/Sub = asia-northeast3, Secret Manager automatic, BigQuery 0 · 웹훅 missing fields 로그에 body 전체(후속 후보)
- [x] 4. push · 배포 확인 — 2e6c55a·20e4df3 는 이전 실행이 push 완료(운영 staff.html 200 · x-vercel-id icn1). 1/2-A 보고서 커밋 push 후 다시 200 확인
- [x] 1/2-B 재실행(12/22 22:25 재등록분) — 요구사항 대조 후 빠진 2가지만 보완: ① 카드에 `📞 phoneMasked`(원번호 미표시) ② 상단 카운터 탭 = 해당 열 포커스 + 카드 필터(`ConsultBoardLib.counterMatch`·`counterCol`, 다시 누르거나 ✕ 필터 해제로 해제, `#cbCf`).
  캐시 버전 consult-board-*.js?v=20261222e · firestore.rules 변경 없음 · 테스트 +2(consult-board 17) · test/consult+ui 127/127 · 전체 547 중 538(실패 9 = test/rules 에뮬레이터 기준선) · 헤드리스 하네스 390px 렌더·카운터 필터 확인
- 배포 확인(cb2a293): staff.html HTTP 200 · 라이브 md5 = main(d08c8303…) · consult-board-lib/tab md5 일치 · 마커 `id="tab-consultBoard"`·스크립트 v=20261222e · 운영 로그인 화면 헤드리스 390×844 콘솔 오류 0 · ConsultBoardLib.counterMatch 로드 · 하단 nav-item 11개 그대로

# PROGRESS — 🩺 상담 차트 Phase 2 (2/2) 세트 마스터·시드·파서 (2026-12-22)

원장님 결정 12/22 20:48~49 "1+2 같이". 1/2(현황판·리전 감사)와 파일 분리 — 새 파일 위주.

- [x] 1. consult-sets-master.json · consult-sets-lib.js · test/consult/consult-sets.test.mjs
- [x] 2. scripts/seed-consult-sets.mjs(dry-run 기본) · firestore.rules consultSets · 규칙 테스트
- [x] 3. 세트 미리보기 UI(consult-sets-tab.js) + consult-chart-tab.js 연결점 · 가격 확인(pricePending) 저장 차단
- [x] 4. 베가스 코드 CSV/TSV 파서 + 붙여넣기 모달
- [x] 5. CLAUDE.md · 검증 · push (2-B 재실행 12/22: 2-B 범위는 12e40a3·667ac03 에 이미 구현·push 돼 있음을 확인 → 세트 0건 빈 상태 안내 `#csEmpty` 한 줄만 추가, consult-sets-tab.js?v=20261222d)
- 2-B 검증: node --test "test/**/*.test.mjs" 545 중 536 통과(실패 9 = test/rules 에뮬레이터 없음 기준선) · test/consult+ui 125/125 · node --check 4파일 OK
- 검증: node --test 523 중 514 통과(실패 9 = test/rules 에뮬레이터 없음 기준선 — firebase CLI 없음) · test/consult+ui 103/103 · 헤드리스 하네스(/tmp/cs-harness, 가짜 db) 390·1280px 콘솔 오류 0
- 시드 dry-run: 대상 11 · 신규 11 · 단가 미입력 11 · 쓰기 0건 (운영 --apply 미실행)

# PROGRESS — 🕘 출퇴근 5회 재진입 오류 진단·수정 2/2 (2026-12-22)

main 3a60126 기준. 원장님 지시(12/22 15:33 "출퇴근 오류 많이나서 5번이상 들어가야된대").

- [x] 원인 실측(목 하네스 /tmp/lumi-att-harness · 헤드리스 Chrome 390×844, 수정 전 3a60126 vs 수정 후)
  · R1 출퇴근 조회 1회 실패 → `loadAttendance` 가 `attendance=[]` 로 덮어 **근무 중인데 "출근 버튼을 눌러주세요"** → 앱을 다시 열 때까지 회복 안 됨(재진입 원인 1).
  · R3 위치 확인(최대 9초) 동안 연타 3번 → 잠금이 confirm 뒤라 흐름 3개 → **attendance 문서 3건**(`.add()`).
  · R4/R5 위치 권한 거부·실내 GPS 시간 초과 → 출근 자체가 막힘(재시도만 반복, 재진입 원인 2).
  · R6 저장 실패 → 원문 오류만, 화면 재시도 경로 없음. R7 퇴근이 `pendingCheckOut/checkoutStatus:'pending'` 을 안 지움.
  · 확인창이 native `confirm()` — iOS '대화상자 차단' 뒤 조용히 false → 버튼 무반응(12/16 재고와 같은 원인, 코드 근거·실기기 미재현).
  · 이벤트 바인딩: 출퇴근 버튼은 정적 `onclick` 이라 모바일 UI 재렌더·리스너 중복 문제 아님(코드 확인). 로그인 박자 레이스는 loadAttendance 의 currentUser 가드로만 보강.
- [x] 수정(staff.html): 로드 타임아웃 12초 + 1회 자동 재시도 + 실패 시 이전 기록 유지 + `#attErrBanner`(오프라인/권한/시간 초과/서버 구분 · [다시 시도]) ·
  checkIn/checkOut 누르는 즉시 잠금 · `_uiConfirm`/`_uiPrompt` · 출근 = 고정 ID `att_{empId}_{date}` 트랜잭션(+예전 자동 ID 문서 확인) · 퇴근 = 트랜잭션 재읽기(이미 퇴근이면 안 덮음) + pending 정리 ·
  위치 못 받으면 "위치 확인 없이 출근"(문서에 `locationUnverified:true, locationNote`), 범위 밖은 예전처럼 차단 · 끝나면 renderAttendance 로 버튼 상태 재계산(예전엔 finally 가 DONE 상태 버튼을 다시 켰다).
- [x] 테스트: 신규 `test/attendance/checkin.test.mjs` 12건 · 전체 476 중 467 통과(실패 9 = test/rules 에뮬레이터 없음 기준선). 헤드리스 R1·R3·R4b·R6b·R7·P1 통과, 정상 흐름 콘솔 오류 0.
- [ ] 미수정·후속: 월 요약표 r.late/r.earlyLeave/r.otMinutes 필드 불일치 · firestore.rules attendance `signedIn()` 전체 쓰기 구멍 · 관리자 화면 `locationUnverified` 표시.
- 배포 확인(e54acbe): Vercel "Deployment has completed" · staff.html HTTP 200 · 라이브 md5 = main(becaf884…) · 외부 JS 5개 200 · 운영 로그인 화면 헤드리스(390×844) 콘솔 오류 0 · 새 코드(attErrBanner·_attPlanCheckIn) 로드됨. 운영 로그인 후 실제 출퇴근은 미실시(운영 Firestore 쓰기 금지).

## 네이버 예약 Phase 2 · 1단계 (2026-12-22, 원장님 승인 19:38 "2. 진행")
- [x] 순수 로직 booking-sync-lib.js + 테스트 13건(test/booking/booking-sync) · 워커 골격 scripts/naver-booking-worker(dry-run, 테스트 4건) · 예약판 큐 훅(기본 꺼짐) · 규칙 bookingSyncQueue · docs/booking-sync.md
- [x] 전체 node --test 484 통과 / 실패 9 = test/rules 에뮬레이터 기준선(맥에 Java 없음 → 규칙 Q1~Q3 미실행)
- [ ] 다음: 실연동 1건 검증(1년 초과 테스트일 · 4466706 · 저장→재조회→원복) · 네이버 휴무일 목록 읽기 · 공휴일 표 공유 · close_day 경로
- 배포 확인(6e618f2): staff.html HTTP 200 · 라이브 md5 = main(e0917ebe…) · booking-lib/booking-sync-lib/booking-board-tab md5 일치 · 외부 JS 22개 200 · 헤드리스 390×844 콘솔 오류 0 · BookingSyncLib 로드·naverSync 기본 {enqueue:false, mode:dry_run} · GitHub Actions 'Deploy Firestore & Storage Rules' success(규칙 컴파일·배포 OK)

## 출퇴근 위치 미확인 → 사유·승인요청 전환 (2026-12-22, 원장님 결정 19:38 "1. 차단 (사유 적고 승인요청)")
- [x] checkIn 위치 실패(권한 거부·시간 초과·신호 없음·오차 초과·범위 밖) → 즉시 출근 확정 없이 화면 안 사유 창 → att_{직원}_{날짜} 에 checkinStatus:'pending' (locationRequest·원인·사유) · 관리자 기존 ✓ 출근 승인/반려로 처리
- [x] node --test 495 통과(test/rules 제외 — 이 맥에 firebase CLI·에뮬레이터 없음, firestore.rules 변경 없음)
- 배포 확인(ab1fe78): staff.html HTTP 200 · 1,832,900B · 라이브 md5 = main(70128319…) · 외부 JS 22개 200 · 헤드리스 390×844 콘솔 오류 0 · 라이브 사유 창: 빈 사유 '사유를 입력해 주세요.' 창 유지 → 입력 후 닫힘 · 버튼 48px·화면 안(16~374px)

## 2026-12-23 ceo@ 출퇴근 정정·연차 승인 개방 + 근태 날짜 요일 (원장님 22:20)
- [x] 운영 Firestore(읽기): ceo@ = bizAdmins O · adminHigh X · settings/staff(공용) O · crmAccess·dailySales O · employees 문서 없음.
- [x] STAFF 관리 진입을 adminHigh ∪ bizAdmins 로, bizAdmins 전용은 🏖 연차·🕐 근태 탭만(민감 데이터 안 읽음). 규칙 변경 없음(attendance·leaveRequests signedIn).
- [x] 승인자 기록: 공용계정이면 '공용계정' 대신 로그인 이메일.
- [x] 근태 기록 수정·연차 날짜에 (요일) — `ymd-dow.js` + 테스트 7건. 회귀 600 중 590 통과(실패 10 = 에뮬레이터 필요한 test/rules/*).
- [ ] ceo@ 실로그인 검증(비밀번호 없음) — 원장님 확인 필요.

## 👑 대표원장 계정 2개 '공용계정' 표시 제거 (2026-12-24 · 원장님 11:25)

- [x] `role-accounts.js` `OWNER_ACCOUNTS`(clinic.lumi@gmail.com · ceo@lumiclinic.co.kr) · `isOwnerAccount` · `accountKindLabel` · `sharedUser()` → name '대표원장', isOwner.
- [x] `staff.html resolveRole()` 맨 앞 대표원장이면 'shared'(Firestore 명단 무관) · 권한 목록 종류 칸 '대표원장' · 캐시 `role-accounts.js?v=20261224b`, `mobile-ui.js?v=20261224a`.
- [x] `mobile-ui.js` 내 계정 시트·더 보기 부제 '대표원장'.
- [x] role 'shared' 유지 → 권한·메뉴 변화 없음. 5종·staff@·개인계정 변화 없음. 운영 Firestore 수정 없음. 규칙 변경 없음.
- [x] lumi-crm `staffAuth.ts` 표시명 '대표원장' + `staffDisplayName` → `대표원장(clinic.lumi)`. 권한 판정 그대로.
- [ ] 과거 `createdBy:'공용계정'` 기록은 그대로 둠(구분 불가).

## 🩺 상담 차트 헤더 좌측 정렬 (2026-12-24 · 원장님 12:55)
- [x] `.cc-bar`: 이름 · #차트번호 · 📞 전화번호(consultClients.phone 전체 번호, tel 링크, 없으면 생략) 밀착 + + 새 방문 · ↻ 새로고침 좌측. `.cc-pt` flex:1 → 0 1 auto.
- [x] 탭 헤더 📝 설문 · 💬 CRM 좌측 — `#tab-consultChart .view-head` 범위 CSS 만(다른 탭 영향 없음). 라벨·핸들러·권한(consultChartCrmBtn display:none 가드) 그대로.
- [x] '070 전화' 전용 버튼은 상담 차트에 없음 → 💬 CRM(title '070 AI 접수 · 통합 수신함')으로 해석, 새 버튼 안 만듦. lumi-crm 변경 없음.
- [x] 테스트 `consult-chart-header.test.mjs` 5건. 전체 647 중 637 통과(실패 10 = 에뮬레이터 필요한 test/rules/*). 캐시 `consult-chart-tab.js?v=20261224b`.
- [ ] 우측 입력 패널 재배치는 원장님 베가스 참고 스크린샷 대기.
