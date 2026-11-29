<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# BT (bitcoin trading) — 에이전트용 프로젝트 컨텍스트

> 다른 PC/세션에서 이어 작업할 때 먼저 읽을 것. 진행 상황은 `ROADMAP.md`, 검증 기준과 결과 기록은 `VALIDATION.md`.
> 최종 정리: 2026-11-29

## 컨텍스트 관리 (모든 PC 공통 · 필수)
- 이 저장소의 문서만이 프로젝트 컨텍스트의 단일 출처다. 어느 PC·세션이든 작업 시작 전에 **`git pull` → `AGENTS.md` → `ROADMAP.md` → `VALIDATION.md`** 순서로 읽는다.
- 개인 메모리·로컬 메모 등 PC별 저장소에 프로젝트 결정·진행 상황을 남기지 않는다. 남길 것은 전부 아래 문서에 쓴다.
  - `AGENTS.md`: 목표, 사용자 원칙, 구조, 운영, 현재 상태 요약 (바뀌면 즉시 고침)
  - `ROADMAP.md`: 할 일·완료 항목 (날짜 포함)
  - `VALIDATION.md`: 검증 기준, 시도 횟수, 결과
- 작업을 마칠 때마다 위 문서의 날짜·상태를 갱신하고 **커밋·푸시**해서 다른 PC가 같은 내용을 읽게 한다.
- 실행 환경: Node 24 (`.nvmrc`, `package.json` engines). Node 22.18 미만에서는 `.mts` 스크립트와 Next.js 16이 실행되지 않는다.

## 목표
- 업비트 원화마켓 **전체 종목**, **일봉** 기준 자동매매. stock-scope(`github.com/wnk-uk/stock-scope`)의 검증 원칙을 코인에 옮김.
- 자동매매 전에 **가상매매(과거 + 실시간)로 승률을 일정 기간 이상 수치화**해서 기법이 맞는지 먼저 확인한다. `VALIDATION.md` 기준을 통과하기 전에는 실주문 금지.

## 사용자 원칙 (확정)
- **승률이 최우선.** 승 = 수수료·슬리피지 포함 순수익 > 0 (1원이라도 벌면 승).
- **BTC는 비교 기준(벤치마크)일 뿐**, 매매 대상의 중심이 아니다.
- **비용은 모든 계산에 포함.**
- **도구·데이터는 무료만 사용** (2026-11-29): 유료 API 키·유료 플랜 쓰지 않음. CoinGecko는 키 없는 공개 MCP/API(호출 제한 있음), context7는 무료 한도 안에서. 유료가 필요해 보이면 먼저 사용자에게 묻는다.
- 실시간 가상매매 통과 기준: 기법(변형)별 **시작 후 28일 이상 + 청산 30건 이상**.
- 거래대금 낮은 종목은 피하고, **시총 낮은 종목은 비중을 적게.**
- **과거 매매(과거 가상매매·시뮬레이션)는 회귀분석(백테스트)용 데이터**다 (2026-11-29). 앞으로 어떻게 매매할지는 차트 신호 단위로 다방면 검토 → **금액·비중 설정** → 그 기준에 따라 자동매매 순서로 간다 (금액·비중은 사용자가 정함, 그 전엔 실주문 금지).
- 기법은 **차트 기준**으로 설명한다: "어떤 선·가격·캔들 모양에서 진입/청산"으로. 차트 분석 기법별 설명·예시·과거 결과는 차트 가이드에 둔다. 기법마다 **시나리오 그림**(이상적인 모양, ①②③ 순서 설명)과 **실제 예시 차트**를 함께 보여주고, 판정에 쓴 구간(박스·되돌림 구간)은 차트에 색칠해 표시한다.
- 화면은 **매매 히스토리 · 통계 · 차트 가이드 세 메뉴로만 관리** (2026-11-29 확정): 스크리너·가상매매 화면·종목(비트코인) 차트 화면은 두지 않는다. 통계는 2차원 매트릭스 없이 한 줄에 하나씩 핵심 수치만(자세한 건 히스토리·가이드로 연결). 히스토리는 모든 거래를 나열하고 건마다 **투입 이유·청산 이유를 구체적으로** ("박스 고가 X 돌파 마감 → 진입 / 익절선 X(+20%) 도달 → 익절" 식). 모호한 "구분·기법" 표기 금지.
- 메인 PC는 잠자기 없음 — 스케줄 설계에 슬립/웨이크 고려 불필요.
- 사용자와는 한국어로 소통.

## 구조
- Next.js 16.4.6 (App Router) + `node:sqlite` + Node가 직접 실행하는 `.mts` 스크립트 (stock-scope와 동일 스택).
- `lib/` — 공용 로직. `strategy.mts`(규칙·비용·슬리피지 단일 출처), `exits.mts`(익절/손절 변형 `TPSL_VARIANTS`), `accum.mts`, `paper.mts`(실시간 가상매매), `sizing.mts`(투입액), `mcap.mts`(CoinGecko 시총), `explain.mts`(진입·청산 이유 문장), `history.mts`, `signals.mts`(차트 신호 34개 정의 + 신호 후 결과 집계, 기준선 = 아무 날이나 샀을 때), `scenarios.mts`(차트 가이드 시나리오 그림용 가상 캔들 — 실제 판정 규칙으로 신호가 뜨는지 `test:signals`가 확인), `db.mts`.
- `app/` — `/history` 매매 히스토리(메인 화면, 필터: 종목 `m`·구분 `src`·기법 `t`·결과 `r`·연도 `y`), `/stats` 통계(단순 표 2개: 매매 기법 = 실시간 진행·검증 승률·거래당·최근 2년 / 차트 신호 = 10일 보유 승률·기준선 대비), `/guide` 차트 가이드(신호 34개: 차트에서 보는 법·판정 조건·해석·함정, 시나리오 그림), `/guide/[key]` 신호 상세(예시 차트, 보유기간별·기간별 결과, 최근 신호 `?m=&d=` `?h=`), `/trade` 거래 상세(차트 포함). `/`·`/paper`·`/coin/[market]`·`/techniques`는 예전 링크 호환용 리다이렉트만 남김.
- UI: Tailwind 4 + **shadcn/ui** (`components/ui/`, `components.json`, `lib/utils.ts`의 `cn`). 색은 하드코딩(zinc·emerald 등) 대신 `app/globals.css` 토큰만 쓴다 — `bg-card`·`text-muted-foreground`·`border-border` 등 + 매매 의미 색 `text-up`(수익·상승 = **빨강**)·`text-down`(손실·하락 = **파랑**, 국내 관례 — 캔들도 양봉 빨강·음봉 파랑)·`text-info`(실시간·보유·진입 = 청록)·`text-warn`(가설·경고)과 `*-soft` 배경. 차트 색도 가능하면 `var(--up)` 등 토큰. 다크 모드는 시스템 설정을 따름. 글꼴은 IBM Plex Sans KR 한 가족. 승률은 `WinScale`(기준선 점선·50% 실선 눈금)로 보여주고, 통계 상단은 신호별 검증 승률 분포(`WinStrip`). 공용 조각은 `app/components/ui.tsx`(`Chip`, `Panel`, `Stat`, `WinScale`, 상태 배지), 상단 메뉴 `app/components/Nav.tsx`. 차트 글자는 `CandleChart`의 `FS`(viewBox 단위)로 조절.
- 화면 캐시(`lib/techniques.mts` `ensure`, `lib/signals.mts`)는 `collect`가 전 종목 수집을 마칠 때 남기는 `paper_meta.data_version`으로 무효화한다 (없으면 `MAX(rowid)`). 차트의 이동평균 색은 `CandleChart`의 `SMA_COLOR`·`SmaLegend` 한 곳에서.
- 화면 수정 후에는 브라우저로 실제 화면을 보고 확인한다 (좁은 폭 포함). 표는 가로 스크롤 없이 읽히게, 보조 글씨도 12px 이상.
- 실시간 가상매매 **기록 로직**(`lib/paper.mts`, `npm run paper`, `daily`)은 유지한다 — 결과는 히스토리의 '실시간' 필터와 통계의 '실시간' 열로 본다.
- `scripts/` — 수집·시뮬레이션·연구·테스트 (`package.json` scripts 참고).

## 체결·비용 가정
- t일 종가로 신호 → **t+1 시가 체결**. 수수료 편도 0.05%.
- 슬리피지 편도: 20일 평균 거래대금 ≥200억 0.1%, ≥5억 0.3%, <5억 0.5% (업비트 호가 실측 기반).
- 익절/손절: 일봉 고가·저가로 판정, 시가가 이미 손절가 아래·익절가 위면(갭) **시가 체결**(2026-11-29부터 갭 익절 포함), 그 외 같은 날 둘 다 닿으면 **손절 우선**, 30일 경과 시 정리. 실제 장중 도달 순서는 `scripts/watch.mts`(웹소켓, 모의)가 별도 기록.
- 투입액(`lib/sizing.mts`): 기본 100만 × 거래대금 가중 × 시총 가중(실시간만), 상한 = 거래대금의 0.5%.

## 현재 상태 (2026-11-29)
- 실시간 가상매매 변형: `regime`/`noregime`(추세), `ext10`, `bo-tpsl`(매집 후 돌파 + 익절10/손절20), `bo-tight`(박스돌파 + 익절20/손절5, 2026-11-29 가설 추가).
- 차트 신호 연구 1차 (2026-11-29, `/guide`·`/stats`): 10일 보유 기준 추세·돌파 계열(박스권 상단 돌파, 60일 신고가, 20일선 눌림, 정배열, 골든크로스 20/50)은 기준선보다 승률이 높고, 반전 계열(망치형, RSI 과매도, 볼린저 하단, MACD 0선 아래, 상승 장악형)은 기준선보다 낮음. 단 어느 신호도 비용 후 승률 50%를 넘지 못함.
- 결론 요약: 현재 기법들은 2025~26(특히 2026) 구간에서 비용 후 기대값이 음수. 손절 조정·BTC 국면 필터로는 해결 안 됨 → 다음 과제는 "2026년 돌파 실패 원인 분석", "새 비용 기준 파라미터 재선정" (`ROADMAP.md`).
- 승률 80%대 설정(익절 작게/손절 넓게)은 가능하지만 기대값이 0 근처·음수라 채택하지 않음.

## 운영 (메인 PC: Windows, `C:\dev\bt`)
- 매일 KST 09:10 `scripts/daily.bat` → `npm run daily` (collect → mcap → paper). 작업 스케줄러 `bt-daily`.
- 로그인 시 `node scripts/watch.mts` 상시 실행. 작업 스케줄러 `bt-watch`. 로그는 `logs/`.
- 웹 서버: `npx next build` 후 `npx next start -p 3100`.
- 업비트 일봉은 KST 09:00에 마감 — 그 전엔 전날 봉이 최신인 게 정상.

## 다른 환경에서 시작하기
0. Node 24 준비 (`nvm install` — `.nvmrc` 사용)
1. `npm install`
2. `npm run collect` — `data/bt.db` 생성 (git에 없음, 수 분 소요). 이어서 `npm run mcap`.
3. `npm run dev`
- **주의:** 실시간 가상매매 기록(`paper_trades`, `watch_events`, 변형별 시작일)은 메인 PC의 `data/bt.db`에만 있고 재생성 불가. 다른 환경의 DB는 과거 시뮬레이션·개발용으로만 쓰고, 실시간 가상매매 판정은 메인 PC 기준.

## 검증 명령
- `npm run test:strategy` (미래 데이터 누출), `npm run test:signals` (차트 신호 미래 데이터 누출), `npm run test:paper` (실시간 = 과거 일치, 약 3.5분), `npm run test:explain` (설명 = 시뮬레이션 일치), `npx tsc --noEmit`.
- 규칙을 바꾸면 위 테스트를 돌리고 결과·시도 횟수를 `VALIDATION.md`에 기록.
