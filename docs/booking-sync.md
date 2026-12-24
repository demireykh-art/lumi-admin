# 🔄 예약판 → 네이버 예약 슬롯 자동 열고 닫기 (Phase 2)

> 1단계(2026-12-22): 설계 · 순수 로직 · 큐 · 워커 골격(dry-run 전용). **네이버 실제 저장은 아직 없다.**
> 근거: 사전 점검 스파이크 `~/lumi/naver-booking-spike/2026-12-22/phase2-spike-log.md` (+ `spike/`, `tools/`).

## 1. 스파이크에서 확인된 네이버 동작 (상품 4466706, 테스트일 2028-02-01 · 원복 완료)

| 항목 | 결과 |
|---|---|
| 맥 스튜디오 Chrome 제어 | `osascript … execute (tab 1 of window 1) javascript "…"` 정상 |
| 하루 임시 운영 구간 수 | 4구간 저장 OK (제한 문구 없음) |
| 구간 끝 시각 | **마지막 예약 시작 슬롯 포함** — 09:00~11:30 이면 11:30 예약 가능 |
| 단일 슬롯 | 시작=끝(10:00~10:00) 저장 가능 |
| 맞닿은 구간 | 저장하면 자동 병합 (14:00~17:00 + 17:30~18:00 → 14:00~18:00) |
| 검증 수단 | 1년 이내 = 공개 예약창(`m.booking.naver.com/booking/13/bizes/597156`), 1년 초과 = 관리자 주간표(카드 높이 18px = 30분) |
| 스크린샷 | `screencapture` 불가(화면 기록 권한 없음) → DOM 텍스트로 증빙 |

## 2. 흐름

```
예약판 변경(createAppt · changeStatus · assignSlot · moveAppt — 모두 runTransaction)
   └─(naverSync.enqueue 켜짐일 때만) 같은 트랜잭션에서 bookingSyncQueue/{track}_{YYYYMMDD} 덮어쓰기(status pending, dryRun true)
맥 스튜디오 워커 (scripts/naver-booking-worker/worker.mjs)
   ① 큐 pending 집기
   ② 그날 상태 읽기: settings/bookingConfig · clinicSchedule/{date} · appointments(date) · slotLocks(date)  ← 계산 필드(date·track·start·status)만 메모리에 남김
   ③ BookingSyncLib.targetRangesForDay  = 운영시간 슬롯 − (점유 예약 ≥ 정원 ∪ slotLocks ≥ 정원) → 연속 구간(끝 = 마지막 시작 슬롯)
   ④ 네이버 현재 구간 = 파트너센터 '임시 운영' 목록(크롬 읽기 전용) 그날 항목 → 없으면 요일 기본
   ⑤ planNaverSync(현재, 목표, 기본) — 양쪽 모두 병합 정규화 후 비교
        none | upsert_temp(임시 운영 저장) | delete_temp(목표 = 기본 → 항목 삭제로 복원) | close_day(목표 0개 → 휴무 처리)
   ⑥ dry-run: "저장 예정 구간 vs 현재 구간" 출력 + bookingSyncLogs 기록 + 큐 status 'dry_run_done'
   ⑦ (다음 단계) apply: 저장 → 다시 읽어 normalize 비교(verified) → 불일치면 큐 'failed' + 로그
```

큐는 **트랙·날짜당 1문서**다. 같은 날 여러 번 바뀌어도 마지막 요청 하나로 합쳐지고, 워커는 변경분이 아니라
그날 전체 상태로 목표를 다시 계산한다(멱등 — 놓친 이벤트·순서 뒤바뀜에 강함).

## 3. 파일

| 파일 | 역할 |
|---|---|
| `booking-sync-lib.js` (`window.BookingSyncLib`, Node 겸용) | 순수 로직: `slotsToRanges`·`rangesToSlots`·`normalizeRanges`·`rangesEqual`·`openSlotsForDay`·`targetRangesForDay`·`naverBaseRanges`·`diffRanges`·`planNaverSync`·`parseNaverTempList`·`parsePublicSlots`·`syncOptions`·`syncQueueId`·`buildQueueDoc`·`canApply`·`buildSyncLog` |
| `booking-lib.js` | `normalizeConfig` 가 `naverSync {enqueue:false, mode:'dry_run'}` 를 채움(엄격 비교: `true`·`'apply'` 일 때만) |
| `booking-board-tab.js` | `enqueueSync(tx, …)` — 네 트랜잭션 끝에서 호출, 플래그 꺼짐이면 no-op |
| `scripts/naver-booking-worker/worker.mjs` | 워커(`--fixture` 오프라인 / `--service-account` 운영 큐, 둘 다 dry-run) |
| `scripts/naver-booking-worker/chrome.mjs` | osascript JS 실행 + 임시 운영 목록 **읽기만** |
| `scripts/naver-booking-worker/fixture.example.json` | 가짜 데이터(2099년) |

## 4. 컬렉션 · 스키마

- `bookingSyncQueue/{track}_{YYYYMMDD}` — `{track, date, naverItemId, reason('create'|'status:…'|'assign'|'move'), appointmentId,
  status('pending' → 워커 'dry_run_done'|'done'|'failed'), dryRun(true), allowApply(false), requestedAt, requestedByEmail}`. **환자 정보 없음.**
  워커가 더하는 필드: `processedAt, lastAction, lastSummary`.
  규칙: 읽기 직원 · create/update = `isBookingEditor()` 이고 키 화이트리스트 · id = track_날짜 · status 'pending' · **dryRun == true · allowApply == false**
  · requestedByEmail = 본인 토큰 이메일(소문자) · delete 금지. 클라이언트는 실저장 허가를 만들 수 없다.
- `bookingSyncLogs/{autoId}` — 워커(서비스 계정)만 씀, 직원 읽기(규칙 변경 없음).
  `{at, queueId, track, date, naverItemId, mode('dry_run'|'apply'), applied, action, current[], target[], base[]('09:00-11:30' 문자열), close[], open[],
  summary, verified, error, blockedBy[], worker, naverSource('chrome_temp_list'|'cli'|'fixture_text'|'base_assumed')}`.
- `settings/bookingConfig.naverSync` — `{enqueue: false, mode: 'dry_run'}` 기본. 쓰기는 기존대로 `isLeaveAdmin()`.

## 5. 안전 가드

1. 큐 생성 자체가 기본 꺼짐(`naverSync.enqueue !== true` → 예약판은 아무것도 안 씀).
2. 클라이언트 큐 문서는 항상 `dryRun:true · allowApply:false` (코드 + 규칙 이중).
3. 워커 실저장 조건 `canApply` = `--apply` ∧ `naverSync.mode === 'apply'` ∧ 큐 `allowApply === true` ∧ 큐 `dryRun === false` ∧ 상품 ID 3개 허용 목록.
4. **1단계 워커에는 실저장 코드가 없다** — 조건이 다 맞아도 `APPLY_NOT_IMPLEMENTED` 로 거부·기록. `chrome.mjs` 는 읽기 전용(테스트가 클릭·저장 코드를 금지).
5. 로그·콘솔엔 날짜·트랙·구간만. 공개창 검증 때도 슬롯 시각만 읽는다.

## 6. 알려진 공백 (다음 단계에서 다룸)

- 네이버 **휴무일 목록**은 아직 안 읽는다 — 임시 운영 항목이 없으면 요일 기본이라고 가정(`naverSource:'base_assumed'`).
  공휴일(통합앱 `KR_HOLIDAYS_DEFAULT`)은 워커가 모른다 → clinicSchedule 에 없는 공휴일은 운영일로 계산될 수 있음. apply 전에 휴무일 목록 읽기 + 공휴일 표 공유 필요.
- `close_day` 실행(휴무 등록/해제) 경로 미정 — 스파이크 `tools/hol*.py` 참고.
- 정원(capacity) > 1 트랙은 네이버 상품 정원과 맞춰야 함(현재 3트랙 모두 1).
- (2026-12-24 수집 쪽 Phase 1 구현 — `docs/naver-mail-sync.md`, staff@ 네이버 예약 알림 메일 → `appointments/naver_{예약번호}`, dry-run 검증 단계.) 수집이 apply 로 켜지기 전에는 네이버 예약이 예약판 점유에 안 잡힌다 —
  그 슬롯을 우리가 다시 '열어도' 네이버는 정원 1로 막혀 있어 이중 예약은 안 되지만, 예약판 표시는 어긋난다.
- 규칙 에뮬레이터 테스트(`test/rules/appointments.rules.test.mjs` Q1~Q3)는 맥에 Java 가 없어 아직 못 돌렸다.

## 7. 다음 단계 — 실연동 1건 검증 (원장님 확인 후)

1. 1년 초과 테스트 날짜(예: 2028-02-xx, 기존 임시 운영 없는 날) · 상품 4466706 하나로만.
2. 워커에 쓰기 함수 이식(스파이크 `add.py`/`fill.js`/`setall.js`/`save.js`/`edit3.py` + 삭제) — `canApply` 재확인 후에만 호출.
3. 저장 → 임시 운영 목록 재조회 → `rangesEqual(목표, 화면)` → 관리자 주간표 카드 높이로 교차 확인 → 원복(삭제) → 원복 확인.
4. 통과하면 `naverSync.enqueue:true`(dry-run 큐만) 로 며칠 관찰 → 로그의 계획이 맞는지 원장님 확인 → `mode:'apply'` + 문서별 allowApply.
