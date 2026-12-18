# PROGRESS — 식사 영수증 OCR 승인번호 오인식 수정 (2026-12-18)

브랜치: `claude/receipt-ocr-fix` (main 44a0475 기준). push·배포 안 함.

- [x] 0. 파서 순수 함수 분리: `functions/receipt-parser.js` (index.js 는 require)
- [x] 1. CU 재현 테스트 `test/receipt/` (현재 코드로 6,636,298 재현 확인)
- [x] 2. 파서 방어: amountNear 같은 줄 엄격성·번호 문맥·상한·교차검증·품목 분리 + warnings
- [ ] 3. layoutWordRows 국소 기울기 보정
- [ ] 4. staff.html 확인 필요 경고·자동 채움 차단
- [ ] 5. 검증·결과요약
- 메모: test/receipt 의 줄 복원 테스트 2개는 3단계(layoutWordRows) 완료 전까지 실패가 정상.
