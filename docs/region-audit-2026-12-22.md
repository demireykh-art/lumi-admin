# 저장소 리전(국내/국외) 실측 감사 — 2026-12-22

> 재실측·보완본(Cloud Logging global · Drive 매출 원본 · 이관 옵션 비용/중단시간/난이도): [`data-residency-audit.md`](data-residency-audit.md)

읽기 전용(list/describe/ls/du)만 실행. 계정 `clinic.lumi@gmail.com` · gcloud 프로젝트 `lumiclinic-c1a95`(`.firebaserc` default 와 일치).
gcloud 경로: `~/google-cloud-sdk/bin/gcloud` (PATH 에 없음). firebase·vercel CLI 는 이 맥에 없음.

| 대상 | 실측 값 | 서울? | 비고 |
|---|---|---|---|
| Firestore `(default)` | `asia-northeast3` · FIRESTORE_NATIVE (2025-12-17 생성) | ✅ 서울 | visits·consultClients·appointments·inventory 등 앱 전체 데이터 |
| Firestore `lumiclinic-db` | `asia-northeast3` · FIRESTORE_NATIVE (2026-01-16 생성) | ✅ 서울 | 이 저장소 코드에서는 참조 없음 |
| Storage `lumiclinic-c1a95.firebasestorage.app` | `ASIA-NORTHEAST3` region | ✅ 서울 | 앱 첨부(activities·ba·payslips·treatment-cards 등) |
| Storage `lumiclinic-c1a95-crm-media` | `ASIA-NORTHEAST3` region | ✅ 서울 | lumi-crm 미디어(현재 비어 있음) |
| Storage `gcf-v2-sources-…-asia-northeast3`, `gcf-v2-uploads-…` | `ASIA-NORTHEAST3` | ✅ 서울 | Functions 소스 코드 |
| Storage `901456209944-global-cloudbuild-logs` | **`US` multi-region** (약 361KB) | ❌ 국외 | Cloud Build **빌드 로그**(텍스트). 환자 데이터 아님 |
| Storage `lumiclinic-c1a95_cloudbuild` | **`US` multi-region** (약 14MB) | ❌ 국외 | Cloud Run(lumi-crm) 배포 **소스 tgz**. 코드이며 환자 데이터 아님 |
| Cloud Functions (19개, GEN_2) | 전부 `asia-northeast3` | ✅ 서울 | `functions/index.js` 의 region 표기도 모두 asia-northeast3 |
| Cloud Run (20개 = Functions 19 + `lumi-crm`) | 전부 `asia-northeast3` | ✅ 서울 | gcloud `run/region = asia-northeast3` |
| Hosting | Vercel (`server: Vercel`, `x-vercel-id: icn1::…` = 서울 엣지) | 해당 없음 | 정적 HTML/JS 배포 CDN일 뿐 데이터 저장소가 아님. firebase.json 에 hosting 없음 |

## 판단
- **의료정보(진료기록에 준하는 내용)가 저장되는 곳은 모두 서울(asia-northeast3)이다.** visits(chartNo·patientName·chiefComplaint·노트·진단 태그·오더·payment),
  consultClients(chartNo·name·cautions·memos), appointments(name·phone/phoneMasked·treatment·note), Storage 첨부 사진 모두 서울.
- 국외(US)에 있는 것은 Cloud Build 로그·배포 소스 tgz 두 버킷뿐. Firebase/Cloud Build 가 자동으로 만든 것이고 코드·빌드 출력만 들어간다.
  (확인할 것: 소스 tgz 안에 `.env` 같은 비밀값이 포함되지 않았는지 — 환자정보 문제는 아니고 보안 위생 문제. 이번 감사에서는 열어 보지 않았다.)
- 주민등록번호 필드: 코드 검색 결과 저장 필드 없음 — "주민번호는 적지 않아요" 안내 문구와 booking-lib 의 저장 금지 주석만 있다.
- 리전을 지정할 수 없는 전역 서비스(참고): Firebase Authentication(직원 이메일·비밀번호 해시), FCM(푸시 토큰),
  Cloud Vision API(`vision.googleapis.com` 전역 엔드포인트 — 식사 영수증·일일 매출표 사진 OCR. 매출표 사진에 환자 이름이 찍혀 있다면 처리 중 국외를 거칠 수 있음.
  Vision 은 `eu-vision`·`us-vision` 엔드포인트만 있고 서울 엔드포인트는 없다).
- 법적 성격(확정 법률 판단 아님): 상담 차트의 주소증·진단 태그·상담 노트·시술 오더는 진료기록에 준하는 정보로 보는 게 안전하다. 국외로 옮기면 개인정보보호법상 국외 이전 고지·동의,
  의료법상 전자의무기록 보관 기준 검토가 필요해진다. 현재 실측으로는 해당 데이터의 국외 저장은 없다.

## 옵션(실행하지 않음 — 원장님 확인 후 별도 작업)
- (a) Cloud Build 버킷: 다음 lumi-crm 배포부터 `gcloud builds submit --region=asia-northeast3` / `--gcs-source-staging-dir=gs://<서울 버킷>` 로 바꾸면 새 로그·소스는 서울에 쌓인다. 기존 US 객체는 삭제 여부만 결정하면 된다.
- (b) Firestore·Storage 는 이미 서울이라 이관할 필요가 없다. (참고: Firestore 리전은 생성 후 변경 불가 — 새 DB 생성 후 export·import 해야 함)
- (c) Vercel 프론트는 데이터 저장이 아니므로 그대로 둔다.
- (d) 일일 매출표 OCR 사진에 환자 이름이 들어간다면 Vision 호출 전 이름 칸 가림 또는 OCR 대상에서 빼는 방안을 검토.
