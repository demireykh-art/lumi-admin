# 📧 네이버 예약 알림 메일 → 예약판(appointments) 수집 (Phase 1 · 2026-12-24)

> 원장님 지시 2026-12-24 14:17 "메일 파싱 연동 등록". `docs/booking-sync.md` 6절의 "네이버 → appointments 수집(`naver_{id}`)" 쪽이다.
> **Phase 1 = dry-run 검증까지.** 운영 Firestore 자동 쓰기는 원장님 확인 뒤 `--apply` + `naverMailSync/state.allowApply=true` 둘 다 켜야 한다.

## 1. 범위 · 금지

- 읽는 메일함은 **staff@lumiclinic.co.kr 하나**. ceo@ 등 다른 계정은 읽지 않는다(코드 가드 3중: 위임 sub 상수 · `users/me/profile` 확인 · 발신자 필터).
- 발신자 `naverbooking_noreply@navercorp.com` 만. Gmail scope 는 `gmail.readonly` 만(라벨·읽음 표시도 안 함).
- `bookingSyncQueue`(예약판 → 네이버)·`settings/bookingConfig.naverSync` 는 건드리지 않는다.
- 콘솔·로그에는 예약번호 끝 4자리·가린 이름만. 테스트는 합성 픽스처(가짜 이름·예약번호·2099년)만.

## 2. 파일

| 파일 | 역할 |
|---|---|
| `scripts/naver-mail-worker/naver-mail-lib.mjs` | 순수: `parseNaverMail` · `planAppointment` · `resolveLocks`/`applyLockDecision`/`lockIdsFor` · `simulate` · `redactPlan`/`redactEvent` |
| `scripts/naver-mail-worker/gmail.mjs` | Gmail 읽기(자격 A 서비스 계정 JWT · B 키체인 refresh token) · `assertMailbox` · MIME 평탄화 |
| `scripts/naver-mail-worker/worker.mjs` | CLI — 기본 dry-run, `--service-account` 는 읽기 비교, `--apply` 는 스위치 확인 후 트랜잭션 쓰기 |
| `scripts/naver-mail-worker/auth-setup.mjs` | 자격 B 1회 설정(staff@ 동의 → 키체인) |
| `scripts/naver-mail-worker/run.sh` · `kr.co.lumiclinic.naver-mail-sync.plist` | launchd 5분 주기 |
| `scripts/naver-mail-worker/fixtures/sample-mails.json` | 합성 메일 7건(접수·확정 2·HTML 표·공용상품·변경·취소·예약 아닌 메일) |
| `test/booking/naver-mail.test.mjs` | 24건 |

## 3. 메일 → 이벤트

| 제목(정확히) | 이벤트 | 예약판 상태 |
|---|---|---|
| `[네이버 예약] 루미의원 새로운 예약이 접수 되었습니다.` | `received` | `requested`(예약대기 · **트랙 있으면 슬롯 점유** · slotLocks 생성 — 12/24 16:10) |
| `… 새로운 예약이 확정 되었습니다.` | `confirmed` | `confirmed`(점유 · slotLocks 생성) — **트랙 미정이면 `requested`** |
| `… 고객님이 예약을 변경 하셨습니다.` | 2개: 예약취소내역 → `cancelled`, 신규예약내역 → `received` | 기존 `cancelled` + 새 번호 `requested` |
| `… 고객님이 예약을 취소하셨습니다.` | `cancelled` | `cancelled`(잠금 해제) |

- 본문: 텍스트 파트에 `예약번호` 가 없으면 HTML 을 줄 텍스트로 바꿔 읽는다. 라벨-값은 같은 줄(`예약번호 123…`·`예약번호: …`) 또는 다음 줄 모두 허용, `-` 는 빈 값.
- 이용일시 `YYYY.MM.DD.(요일) 오전|오후 H:MM` → `date`·`start`(24시간, KST), `end` = `BookingLib.timeRangeOf(start, 30)`. 요일이 날짜와 다르면 경고만.
- 이벤트 시각 `eventAt` = 예약신청/변경/취소 일시(KST ISO). 없으면 메일 수신 시각.
- 예약상품 → 트랙: `유경훈` → yoo · `김민정` → kim · **피부관리 / 항노화주사(공용 상품 7033917) · 모르는 상품 → `track:''` + `naver.needsTrack`** (억지 추정 안 함).
- 변경 메일에서 블록 머리(`신규예약내역`·`예약취소내역`)를 못 찾으면 이벤트를 만들지 않고 `CHANGE_BLOCKS_NOT_FOUND` 오류(다음 실행에서 다시 보고).

## 4. 문서 · 멱등 규칙

- 문서 ID **`appointments/naver_{예약번호}`**. 새 문서는 `BookingLib.newAppointment` 그대로(channel `naver`, `sourceRef.naverReservationId`, phone 없음, name = 네이버가 가린 이름) + `naver` 메타:
  `{reservationId, itemName, option, statusRaw, paymentStatus, paymentMethod, customerNameMasked, partnerUrl, needsTrack, trackReason, needsReview, reviewReasons[], linkedReservationId, cancelReason?, refund?, events{received|confirmed|cancelled:{at, messageId, mailKind}}, lastMessageId, lastEventAt}`.
  treatment = 선택메뉴, note = 요청사항. history 는 `historyEntry`(by `네이버 메일 연동`, note `네이버 메일: 확정` 등).
- **멱등 키 = 예약번호 + 이벤트** (`naver.events[kind]` 가 있으면 skip). 같은 메일 재처리·다른 messageId 의 중복 알림 모두 skip.
  추가로 처리한 Gmail 메일은 `naverMailMessages/{gmailMessageId}` `{threadId, internalDate, kind, processedAt, ok, ignored, errors, warnings, results[{key, appointmentId, op, reason, to}]}`(환자 정보 없음)에 남겨 다음 실행에서 아예 읽지 않는다.
  실행 요약은 `naverMailSync/state` `{lastRunAt, lastMode, mailbox, lastCounts}` + 스위치 `allowApply`.
- **역순 도착**: 이벤트는 `eventAt` 순으로 처리. 상태는 앞으로만 간다 — requested → confirmed → cancelled.
  확정 뒤 늦게 온 접수 = 그대로, 취소 뒤 늦게 온 접수/확정 = 그대로(이벤트 기록만). 변경 메일의 옛 번호 문서가 없으면 `cancelled` 로 만들어 두어 늦게 온 확정이 되살리지 못한다.
- 데스크가 바꾼 것은 덮지 않는다: 비어 있는 칸(track·date·start·treatment·note·name)만 채우고, 메일은 `requested` 일 때만 상태를 올린다.
  내원·완료·노쇼 예약에 취소 메일 → 상태 그대로 + `naver.needsReview` (`naver_cancel_after_arrived` 등).

## 5. slotLocks · 예약판과 맞물림 (--apply)

- 이벤트 1건 = `db.runTransaction` 1번, 예약판 `changeStatus` 와 같은 순서: appointments 문서 읽기 → 계획 → 필요한 slotLocks 읽기 → 쓰기.
- 점유가 되면(`confirmed`, 또는 **네이버 접수 `requested` + 트랙·시간 있음**) 슬롯 잠금 `slotLocks/{track}_{YYYYMMDD}_{HHMM}_{n}` 을 예약판 `pickLock` 과 같은 규칙으로 잡는다(내 잠금 → 그대로, 빈 칸 → 생성).
  **꽉 찼으면 거절하지 않는다**(네이버가 이미 받은 예약) → `conflict:true`(예약판 ⚠ 표시) + `naver.reviewReasons:['slot_full']`, 잠금 없음.
- 점유에서 빠지면(`cancelled`) `appointmentId` 가 자기인 잠금만 지운다. 남의 잠금은 건드리지 않는다.
- 트랙 미정 확정은 `requested` 라 예약판 **예약대기 목록**에 날짜·시간과 함께 뜬다 → 데스크가 [예약 잡기]로 skin/iv 를 고르면 예약판 트랜잭션이 잠금을 잡고 `confirmed` 가 된다. 이후 확정 메일은 기록만.
- 서비스 계정(Admin SDK)은 규칙을 거치지 않는다. 새 컬렉션 `naverMailMessages`·`naverMailSync` 는 규칙에 없어 클라이언트 접근은 기본 거부(워커 전용).

## 6. 결정이 남은 것

1. ~~네이버 접수(`requested`)를 점유로 볼지~~ → **결정(원장님 12/24 16:10): 점유.** `BookingLib.isNaverHold(a)` = `channel 'naver'` · `status 'requested'` · track·date·start 모두 있음.
   점유 판정은 `BookingLib.isBlockingAppt(a)` = blockingStatuses(공통 설정, 그대로) ∪ isNaverHold — 예약판 마감·슬롯 동기화(openSlotsForDay)·섀도우 계산기·메일 워커가 같이 쓴다.
   다른 채널(desk·phone070·talktalk·kakao·line·walkin)의 requested 는 예전처럼 점유 아님. 트랙 미정(7033917)은 점유 아님 → 데스크 [예약 잡기] 때 잠금(옛 잠금이 있으면 해제).
   슬롯이 이미 찼으면 확정과 같이 `conflict` + `slot_full` 검토, 확정 메일이 오면 잠금을 다시 시도한다.
2. 7033917(피부관리·항노화주사) 트랙 — 지금은 데스크 지정. 선택메뉴로 가를 수 있으면 `ITEM_TRACKS` 에 규칙 추가.
3. 변경 메일의 새 예약 상태 — 지시대로 `requested`. 실제 메일에서 변경이 곧바로 확정이면 `received` → `confirmed` 로 바꾼다.

## 7. 맥 스튜디오 설정 (원장님)

1. 의존성: `cd ~/lumi/lumi-admin/scripts && npm install` (firebase-admin).
2. Gmail 자격 — **B 권장**(staff@ 한 계정에만 묶인 토큰). A(도메인 전체 위임)는 키 하나로 ceo@ 를 포함한 도메인 모든 메일함을 열 수 있는 권한이라, 코드가 막아도 키 유출 시 위험이 크다.
   - Google Cloud 콘솔(프로젝트 lumiclinic-c1a95) › API 라이브러리 › **Gmail API 사용**
   - OAuth 동의 화면: **'내부(Internal)'** 로 만든다(Workspace 도메인일 때). '외부 · 테스트' 상태면 refresh token 이 7일 뒤 만료돼 워커가 멈춘다
   - 사용자 인증 정보 › **OAuth 클라이언트 ID · 데스크톱 앱** → JSON 을 `~/lumi/secrets/gmail-oauth-client.json`(chmod 600)
   - `cd ~/lumi/lumi-admin/scripts/naver-mail-worker && node auth-setup.mjs --client=~/lumi/secrets/gmail-oauth-client.json` → 브라우저에서 **staff@ 로 로그인·동의** → 키체인 저장
3. Firestore 읽기(dry-run 비교)·쓰기(apply): 기존 관리자 키 `~/lumi-svc.json`(맥에만, git 금지).
4. 첫 확인(수동): `node worker.mjs --gmail-keychain --service-account=~/lumi-svc.json --days=3 --show-parse` → 콘솔에 가린 파싱 결과 + 계획, **Firestore 쓰기 0건**.
5. 설정 파일 `~/lumi/secrets/naver-mail-sync.env`(chmod 600): `GMAIL_AUTH=keychain` · `FIREBASE_SA=$HOME/lumi-svc.json` · `MODE=dry-run` · `DAYS=3`
6. launchd: `cp kr.co.lumiclinic.naver-mail-sync.plist ~/Library/LaunchAgents/ && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/kr.co.lumiclinic.naver-mail-sync.plist` → 로그 `~/Library/Logs/lumi-naver-mail-sync.log`.
7. staff@ Gmail 에서 네이버 예약 메일이 스팸으로 안 가는지 — 워커가 스팸함 개수를 경고로 찍는다. 필요하면 staff@ 에 필터(from:naverbooking_noreply@navercorp.com → 스팸으로 보내지 않음).
8. (원장님 확인 후) apply 전환: Firestore 콘솔에서 `naverMailSync/state` 에 `allowApply: true` → env 파일 `MODE=apply`. 끄려면 `allowApply:false` 한 줄(워커가 dry-run 으로 돌아감).

- C(Apps Script) 대안은 만들지 않았다 — 자격은 쉽지만 지연·로그·테스트가 약하다. Cloud Functions + Scheduler 는 맥에 자격을 안 두는 장점이 있어 운영이 안정되면 옮길 후보.
