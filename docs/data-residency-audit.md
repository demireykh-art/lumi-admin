# 데이터 저장 위치(국내/국외) 실측 감사 — lumi-admin · 2026-12-22 재실측

- 원장님 결정(12/22 20:43): "의료정보는 외국 저장소로 가면 안된다". 이 문서는 그 기준으로 저장 위치를 **읽기 전용으로 다시 잰 결과**다.
- 같은 날 먼저 쓴 초안: [`region-audit-2026-12-22.md`](region-audit-2026-12-22.md) (20e4df3). 초안 값은 이번 재실측으로 모두 같다고 확인했다. 초안에 없던 항목 4개를 추가했다: Cloud Logging global, Google Drive 매출 원본, Artifact Registry·Pub/Sub, Secret Manager.
- 실행한 명령: `gcloud … list/describe`, `gcloud storage ls/du`, `bq ls`, `curl -I`만 썼다. **쓰기·생성·삭제 명령은 0건**이고, 운영 Firestore 쓰기와 이관도 하지 않았다.
- 인증: `~/google-cloud-sdk/bin/gcloud`(PATH 밖) · 계정 `clinic.lumi@gmail.com` · 프로젝트 `lumiclinic-c1a95`(`.firebaserc` default와 같음). 이 맥에는 firebase·vercel CLI가 없다.

## 1. 실측 표

항목 | 리소스 이름 | 리전 | 서울(asia-northeast3)?
---|---|---|---
Firestore | `(default)` (FIRESTORE_NATIVE, 2025-12-17 생성) | `asia-northeast3` | ✅
Firestore | `lumiclinic-db` (2026-01-16 생성, 이 저장소 코드에서 참조 없음) | `asia-northeast3` | ✅
Storage | `lumiclinic-c1a95.firebasestorage.app` (앱 첨부 사진·급여명세 등) | `ASIA-NORTHEAST3` region | ✅
Storage | `lumiclinic-c1a95-crm-media` (lumi-crm 사진) | `ASIA-NORTHEAST3` region | ✅ (재확인)
Storage | `gcf-v2-sources-901456209944-asia-northeast3`, `gcf-v2-uploads-…` (Functions 소스) | `ASIA-NORTHEAST3` | ✅
Storage | `901456209944-global-cloudbuild-logs` (빌드 로그 txt, 383,572 B) | **`US` multi-region** | ❌ 국외
Storage | `lumiclinic-c1a95_cloudbuild` (lumi-crm 배포 소스 tgz, 15,395,245 B) | **`US` multi-region** | ❌ 국외
Cloud Functions | GEN_2 19개 (전체 이름 `projects/…/locations/asia-northeast3/…`로 확인). `functions/index.js`의 `region:` 표기 13곳도 모두 asia-northeast3 | `asia-northeast3` 19/19 | ✅
Cloud Run | 20개 (Functions 19 + `lumi-crm`) | `asia-northeast3` 20/20 | ✅
Cloud Scheduler | `firebase-schedule-missedCheckoutReminder-…`, `…closingNightlyCheck-…` | `asia-northeast3` | ✅
Pub/Sub (Eventarc 트리거) | `eventarc-asia-northeast3-*` 6개 | `allowedPersistenceRegions=['asia-northeast3']` | ✅
Artifact Registry | `gcf-artifacts`, `lumi` (컨테이너 이미지 = 코드) | `asia-northeast3` | ✅
Cloud Logging | `_Default`(30일), `_Required`(400일) | **`global`** | ⚠️ 위치 보장 없음
Secret Manager | 12개 (API 키·웹훅 토큰·`PHONE_HASH_SALT` 등) | `automatic` 복제 (위치 지정 없음) | ⚠️ 비밀값이고 환자 데이터는 아님
BigQuery | 데이터셋 0개 (`bq ls` 결과 없음) | — | 해당 없음
App Engine | 앱 없음 | — | 해당 없음
Hosting | Vercel `lumi-staff` (`server: Vercel`, `x-vercel-id: icn1::…` = 서울 엣지). `firebase.json`에 hosting 없음, 이 저장소에 `vercel.json` 없음 | CDN | 해당 없음 (아래 참고)

> Hosting(Vercel)은 정적 HTML/JS 파일을 나눠 주는 CDN일 뿐이고 데이터 저장소가 아니다. 환자 데이터는 브라우저와 Firestore(서울) 사이에서 바로 오가며 Vercel을 거치지 않는다.

### 리전을 지정할 수 없는 전역 서비스와 외부 전송 (코드 기준)

서비스 | 무엇이 가나 | 환자 데이터?
---|---|---
Cloud Vision `https://vision.googleapis.com/v1/images:annotate` (전역 엔드포인트, `ocrReceipt`·`ocrDailySales`) | 식사 영수증 사진, 일일 **매출 집계표** 사진 (시술별·담당의별·담당직원별·수납 합계·보험유형별 환자 **수**) | 아니다. 집계표에는 이름 칸이 없다(`dsDetectKind` 분류 기준). 처리만 하고 Google 쪽에 저장하지 않는다(Vision 정책).
**Google Drive** (`drive.readonly`, `listRevenueFiles`·`parseRevenueFile`, 폴더 `REVENUE_FOLDER_ID`) | 베가스에서 내보낸 월 매출 xlsx 「**오더별환자**」 시트: **차트번호·이름·진료의·담당직원·코드·오더명·금액** | **그렇다. 원본 파일이 Drive에 있다.** Firestore에는 집계(건수·금액·환자 수)만 저장하고 이름은 저장하지 않는다. 다만 원본 xlsx는 Drive에 있고, 개인 Gmail 계정의 Drive는 저장 리전을 지정할 수 없다.
Firebase Authentication | 직원 이메일·비밀번호 해시 | 아니다 (직원 정보)
FCM (푸시) | 기기 토큰, 알림 문구 | 이 저장소의 알림은 마감·미퇴근 등 직원용. lumi-crm 문의 알림 문구에 환자 이름이 들어가는지는 **이번에 확인하지 못했다**(그쪽 저장소).
CDN 스크립트 (`www.gstatic.com`, `cdnjs.cloudflare.com`, `fonts.googleapis.com`) | 라이브러리·폰트 내려받기 | 아니다 (데이터를 보내지 않는다)
`docs.google.com/spreadsheets/…` | 수가표 시트 링크(새 창) | 아니다 (가격표)
배포된 함수 중 다른 저장소 것 (`katWebhook`, `onBooking*`, `onConsult*`, `doctorClosures` 등. 알림톡·KAT·LINE 등 외부 발송) | 이 저장소 범위 밖(lumi-kat) | 이번 감사에서 코드 확인 안 함. 함수 실행 위치는 서울로 실측했다.

## 2. 국외·위치 미보장 항목: 무엇이 저장되나, 의료정보인가

1. **Cloud Build 버킷 2개 (US)**: 빌드 로그 텍스트와 lumi-crm 배포 소스 tgz. **코드와 빌드 출력이고 환자 데이터가 아니다.** 보안 위생 점검 거리가 하나 남는다. tgz 안에 `.env` 같은 비밀값이 섞였는지는 이번에 열어 보지 않았다(읽기 전용 범위).
2. **Cloud Logging `global`**: Functions·Cloud Run 실행 로그. 이 저장소 코드가 남기는 로그는 직원 이메일, 건수·금액 집계, OCR 블록 종류 정도다. 예외가 하나 있다. `webhookKakao`·`webhookNaver`는 필수 필드가 빠진 요청이 오면 `logger.warn('… missing fields', body)`로 **요청 본문 전체**를 로그에 남긴다. 그 본문에 환자 메시지 일부가 들어갈 수 있다(정상 요청에서는 남기지 않는다). lumi-crm(Cloud Run) 로그 내용은 그쪽 저장소에서 확인할 일이다. 보존 기간은 30일 / `_Required` 400일(감사 로그)이다.
3. **Google Drive 「오더별환자」 원본 (위치 지정 불가)**: 환자 이름, 차트번호, 시술 오더, 금액이 들어 있다. **진료기록에 준하는 정보이고 이번 감사에서 가장 신경 써야 할 항목이다.** 앱(Firestore)에는 넣지 않지만, 앱이 읽어 오는 원본이 국내 저장 보장이 없는 곳에 있다.
4. **Secret Manager automatic 복제**: API 키와 토큰. 환자 데이터가 아니다.

### 서울에 저장되는 의료·개인정보 (확인 완료)
- `visits`: chartNo, patientName, chiefComplaint, 상담·Progress 노트, 진단 태그, 오더, payment → Firestore `(default)` 서울
- `consultClients`: chartNo, name, cautions, memos → 서울
- `appointments`: name, phone(숫자) / phoneMasked, treatment, note → 서울
- `settings/feeSchedule` (내부 수가 목록, 환자 정보 없음) → 서울
- Storage 첨부 사진(시술 카드·전후 사진 등) → `firebasestorage.app` 서울

### 주민등록번호
코드 전체를 검색한 결과 **저장 필드가 없다.** 나오는 것은 "주민번호·연락처는 적지 않아요" 안내 문구(`consult-chart-tab.js:205`, `booking-board-tab.js:955`)와 저장 금지 주석(`booking-lib.js:16`, `consult-board-lib.js:16`, `consult-board-tab.js:13`)뿐이다. 보험청구, 처방전, 진단서, 법정 EMR 원본 필드도 없다(법정 EMR은 국내 인증 EMR인 베가스를 그대로 쓴다). DB 문서 전체를 열어 실측하지는 않았다. 운영 Firestore 내용 조회는 이번 범위 밖이다.

## 3. 법적 관점의 위험 항목 (참고용, 확정 법률 판단 아님)
- 상담 차트의 주소증, 진단 태그, 상담 노트, 시술 오더는 **진료기록에 준하는 정보로 보는 게 안전하다.** 베가스 「오더별환자」 원본(이름 + 오더)도 같은 성격이다.
- 이런 정보가 국외에 저장되거나 국외로 이전되면 다음을 검토해야 한다.
  - 개인정보보호법상 **국외 이전 요건**: 고지·동의 또는 법이 정한 예외 요건, 처리방침 공개
  - 의료법상 **전자의무기록 보관·관리 기준**: 법정 EMR은 베가스이고, 이 앱은 보조 기록이라는 위치를 유지할 것
- 현재 실측 결과로는 앱 DB와 Storage에 있는 의료정보는 **국외 저장이 없다.** 남는 위험은 위치 보장이 없는 곳에 들어갈 수 있는 경로 세 가지다: ① Drive 매출 원본, ② 로그(웹훅 실패 본문), ③ (미확인) lumi-crm 푸시 문구·로그.
- 확정 판단은 개인정보·의료법 전문가 검토가 필요하다.

## 4. 이관·보완 옵션 (정리만 함, 실행하지 않음. 원장님 결정 후 별도 작업)

옵션 | 내용 | 예상 비용 | 중단시간 | 난이도
---|---|---|---|---
(a) Firestore | 이미 서울이라 **할 일 없음.** 참고로 DB 리전은 만든 뒤 바꿀 수 없어서, 바꾸려면 서울 새 DB(또는 새 프로젝트)를 만들고 export/import한 뒤 규칙·인덱스 재배포와 앱 설정 교체가 필요하다 | 지금은 해당 없음. 한다면 export/import 수천 원 수준 + 작업 하루 | 해당 없음 (한다면 쓰기 중단 수십 분~수 시간) | 높음
(b) Storage | 이미 서울이라 **할 일 없음.** 바꾼다면 서울 새 버킷 생성 → `gcloud storage cp` 복사 → 앱 URL·규칙 교체 | 해당 없음 | 해당 없음 | 중간
(c) Vercel 프론트 | 데이터 저장소가 아니므로 **그대로 둔다** | 0 | 0 | —
(d-1) Cloud Build 버킷(US) | 다음 lumi-crm 배포부터 `--region=asia-northeast3` 리전 빌드와 서울 스테이징 버킷을 쓰게 바꾸고, 기존 US 객체는 삭제 여부만 결정한다 | 거의 0 (수십 MB) | 0 (배포 명령만 바뀜) | 낮음
(d-2) Cloud Logging global | `_Default` 대신 asia-northeast3 로그 버킷을 새로 만들고 싱크를 돌린다(새 로그부터 적용). 함께 웹훅 `missing fields` 로그에서 `body` 대신 키 이름만 남기도록 코드 수정(Functions 변경이라 별도 승인 필요) | 로그 양이 작아 월 0~수백 원 | 0 | 낮음
(d-3) Drive 매출 원본 | 업로드 위치를 Drive 대신 Storage 서울 버킷(급여명세처럼 관리자 전용 규칙)으로 옮기거나, 파싱 후 Drive 원본을 지우는 운영 규칙을 둔다. 또는 Google Workspace 데이터 리전 정책(유료 요금제)을 쓴다 | Storage 방식이면 거의 0 · Workspace는 유료 | 0 (월 1회 업로드 방식만 바뀜) | 중간
(e) 이관할 때 확인할 것 | 서비스 계정(`DRIVE_SERVICE_KEY`)·Secret Manager 참조, Vercel 환경변수(lumi-crm의 Firebase 설정), Functions `region:` 표기와 클라이언트 호출 리전(`asia-northeast3-lumiclinic-c1a95.cloudfunctions.net`), 외부 웹훅 URL(카카오·네이버·KAT·SOLAPI·은행 SMS), 규칙 배포 워크플로 | — | — | —

## 5. 이번에 재실측하지 못한 것
- **Cloud Build tgz 안의 내용**(비밀값 포함 여부): 읽기 전용 감사라 다운로드해 열지 않았다.
- **운영 Firestore 문서 내용**(주민번호 등이 실제로 없는지): 코드로만 교차 확인했고, 운영 DB 조회는 하지 않았다.
- **lumi-crm 저장소의 푸시 문구·로그·외부 호출**, **lumi-kat 함수(알림톡·KAT·LINE) 코드**: 이 저장소 범위 밖이다. 함수와 Cloud Run 실행 위치(서울)만 실측했다.
- **Google Drive 실제 저장 위치**: 개인 계정 Drive는 위치를 조회하는 API가 없다.
- **Vercel 프로젝트 설정(Functions 리전)**: vercel CLI·토큰이 없다. 응답 헤더(`icn1`)로만 확인했다. 정적 배포라 데이터와는 무관하다.
