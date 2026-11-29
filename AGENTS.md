<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# BT (bitcoin trading) — 에이전트용 프로젝트 컨텍스트

> 다른 PC/세션에서 이어 작업할 때 먼저 읽을 것. 진행 상황은 `ROADMAP.md`, 검증 기준과 결과 기록은 `VALIDATION.md`.
> 최종 정리: 2026-11-29

## 목표
- 업비트 원화마켓 **전체 종목**, **일봉** 기준 자동매매. stock-scope(`github.com/wnk-uk/stock-scope`)의 검증 원칙을 코인에 옮김.
- 자동매매 전에 **가상매매(과거 + 실시간)로 승률을 일정 기간 이상 수치화**해서 기법이 맞는지 먼저 확인한다. `VALIDATION.md` 기준을 통과하기 전에는 실주문 금지.

## 사용자 원칙 (확정)
- **승률이 최우선.** 승 = 수수료·슬리피지 포함 순수익 > 0 (1원이라도 벌면 승).
- **BTC는 비교 기준(벤치마크)일 뿐**, 매매 대상의 중심이 아니다.
- **비용은 모든 계산에 포함.**
- 실시간 가상매매 통과 기준: 기법(변형)별 **시작 후 28일 이상 + 청산 30건 이상**.
- 거래대금 낮은 종목은 피하고, **시총 낮은 종목은 비중을 적게.**
- 화면은 "매매 히스토리" 중심: 모든 거래를 나열하고 건마다 **투입 이유·청산 이유를 구체적으로** ("박스 고가 X 돌파 마감 → 진입 / 익절선 X(+20%) 도달 → 익절" 식). 모호한 "구분·기법" 표기 금지.
- 메인 PC는 잠자기 없음 — 스케줄 설계에 슬립/웨이크 고려 불필요.
- 사용자와는 한국어로 소통.

## 구조
- Next.js 16.2.10 (App Router) + `node:sqlite` + Node가 직접 실행하는 `.mts` 스크립트 (stock-scope와 동일 스택).
- `lib/` — 공용 로직. `strategy.mts`(규칙·비용·슬리피지 단일 출처), `exits.mts`(익절/손절 변형 `TPSL_VARIANTS`), `accum.mts`, `paper.mts`(실시간 가상매매), `sizing.mts`(투입액), `mcap.mts`(CoinGecko 시총), `explain.mts`(진입·청산 이유 문장), `history.mts`, `db.mts`.
- `app/` — `/` 스크리너, `/coin/[market]` 차트, `/paper` 실시간 가상매매, `/history` 매매 히스토리, `/trade` 거래 상세, `/techniques`.
- `scripts/` — 수집·시뮬레이션·연구·테스트 (`package.json` scripts 참고).

## 체결·비용 가정
- t일 종가로 신호 → **t+1 시가 체결**. 수수료 편도 0.05%.
- 슬리피지 편도: 20일 평균 거래대금 ≥200억 0.1%, ≥5억 0.3%, <5억 0.5% (업비트 호가 실측 기반).
- 익절/손절: 일봉 고가·저가로 판정, 같은 날 둘 다 닿으면 **손절 우선**, 갭은 시가 체결, 30일 경과 시 정리. 실제 장중 도달 순서는 `scripts/watch.mts`(웹소켓, 모의)가 별도 기록.
- 투입액(`lib/sizing.mts`): 기본 100만 × 거래대금 가중 × 시총 가중(실시간만), 상한 = 거래대금의 0.5%.

## 현재 상태 (2026-11-29)
- 실시간 가상매매 변형: `regime`/`noregime`(추세), `ext10`, `bo-tpsl`(매집 후 돌파 + 익절10/손절20), `bo-tight`(박스돌파 + 익절20/손절5, 2026-11-29 가설 추가).
- 결론 요약: 현재 기법들은 2025~26(특히 2026) 구간에서 비용 후 기대값이 음수. 손절 조정·BTC 국면 필터로는 해결 안 됨 → 다음 과제는 "2026년 돌파 실패 원인 분석", "새 비용 기준 파라미터 재선정" (`ROADMAP.md`).
- 승률 80%대 설정(익절 작게/손절 넓게)은 가능하지만 기대값이 0 근처·음수라 채택하지 않음.

## 운영 (메인 PC: Windows, `C:\dev\bt`)
- 매일 KST 09:10 `scripts/daily.bat` → `npm run daily` (collect → mcap → paper). 작업 스케줄러 `bt-daily`.
- 로그인 시 `node scripts/watch.mts` 상시 실행. 작업 스케줄러 `bt-watch`. 로그는 `logs/`.
- 웹 서버: `npx next build` 후 `npx next start -p 3100`.
- 업비트 일봉은 KST 09:00에 마감 — 그 전엔 전날 봉이 최신인 게 정상.

## 다른 환경에서 시작하기
1. `npm install`
2. `npm run collect` — `data/bt.db` 생성 (git에 없음, 수 분 소요). 이어서 `npm run mcap`.
3. `npm run dev`
- **주의:** 실시간 가상매매 기록(`paper_trades`, `watch_events`, 변형별 시작일)은 메인 PC의 `data/bt.db`에만 있고 재생성 불가. 다른 환경의 DB는 과거 시뮬레이션·개발용으로만 쓰고, 실시간 가상매매 판정은 메인 PC 기준.

## 검증 명령
- `npm run test:strategy` (미래 데이터 누출), `npm run test:paper` (실시간 = 과거 일치, 약 3.5분), `npm run test:explain` (설명 = 시뮬레이션 일치), `npx tsc --noEmit`.
- 규칙을 바꾸면 위 테스트를 돌리고 결과·시도 횟수를 `VALIDATION.md`에 기록.
