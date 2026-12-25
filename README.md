# dcp-lighthouse

灯台モデル (Lighthouse Model) のパイロット実装。
DCP Pipeline を観測層として、マルチエージェント開発時代のテスト/コード品質ストリームを扱う。

## 位置づけ

- 親プロジェクト: **dcp-core** (DCP Pipeline コア) — 非公開
- 姉妹プロジェクト: **dcp-minecraft** (高頻度ストリーム処理の実証) — 非公開

dcp-minecraft が「DCP Stream を止めずに観測層を被せられる」ことを示したのを受け、
本プロジェクトでは同じ仕組みをコード生成検証ドメインに応用する。
本リポジトリは単体で動く (親プロジェクトはビルドに不要)。ドキュメント中でこれらの
名前が出てきた場合、参照先のソースは公開されていない。

## 到達目標 (2026-10-08 に整理)

DCP は判断までを「観測 → 予見 → 解釈 → 決定」の 4 段で考え、推論 (LLM) を使うのは後半の 2 段だけに限る。
灯台はこのうち**観測と予見を、数理だけで、軽量に、較正つきで担う層**を目指す。

- **観測** — 観測パラメータを Brain が書けるデータとして持つ (`$Q`)。保持した生データを別のレンズで見直す (遡及的再観測)
- **予見** — 直近の未来を数値で出す。DCP 側では短期予測の shadow (`$F`) と、`$O` 変換による仮想ストリームの
  並走 (予測制御パターン) として構想されてきたもの
- **較正** — 予見を名乗るには、予見と実値のずれを**誤警報率が分かる形で**測れる物差しが先に要る。
  閾値の比較は、事象の依存を無視すると実データで 99.8% 誤警報した (2026-10-06)

物差し (較正) は実データで一通り測り、現在は試験結果の流れ (公開 CI と自前の試験) で使う段階 — 下の「ステータス」を参照。
コードテストのストリーム (`test_result:v1`) はデモと検証のための適用先の一つで、到達目標そのものではない。

## ドキュメント

**設計仕様**

- [docs/LIGHTHOUSE_MODEL.md](docs/LIGHTHOUSE_MODEL.md) — 灯台モデルの概念・$Q shadow・stream replay
- [docs/LIGHTHOUSE_PILOT_DATA.md](docs/LIGHTHOUSE_PILOT_DATA.md) — モックデータ要件・シナリオ・検証基準
- [CLAUDE.md](CLAUDE.md) — 引継ぎコンテキスト (実装順序・現在地)
- [docs/roadmap.md](docs/roadmap.md) — 作業の単位の台帳 (`### C<n>. 題`。予定・判断待ち・閉じた項目)

**開発ログ** — 仕様ではなく時系列の作業記録。過去の節には後に撤回された結論もそのまま残る

- [docs/devlog/ROADMAP_BRIEF.md](docs/devlog/ROADMAP_BRIEF.md)

## 構成

```
dcp-lighthouse/
  docs/        設計仕様
    devlog/    時系列の開発ログ
  server/      Node.js / TypeScript (MockStreamGenerator, TestorAdapter, RuleBrain, dashboard SSE, 試験結果の ingest)
  dashboard/   ブラウザ UI (shape-oriented panels)
```

## 開発

```sh
cd server
npm install
npm run dev    # tsc && node dist/index.js
npm test       # tsc && node --test "dist/*.test.js" (実サーバは起動しない。scripts/lighthouse-test.mjs 経由)
```

**自前の試験を灯台へ送る (C37)** — `npm test` は `scripts/lighthouse-test.mjs` を通る。`LIGHTHOUSE_INGEST_URL` が未設定なら
`node --test` をそのまま走らせるだけ (表示・終了コードは従来どおり)。設定すると JUnit の出力を足して、終わったあと 1 ビルドとして
`<url>/ingest/build` に送る (Ctrl+C 等のシグナル中断時は送らない)。灯台が落ちている・拒否したときは警告 1 行で、終了コードは変えない。
コミットは HEAD、未コミットの変更があれば `HEAD+dirty.<ハッシュ>` (同じ HEAD の上の別の変更を「同じコミットで pass した」= flaky と読ませないため)。ハッシュは `git diff HEAD` と、無視されていない追跡外のファイルから取る。追跡外のファイルは中身を使い、1 MiB を超えるものだけ大きさと更新時刻で代える (C54)。同一 `--job` で複数試験が並列に重なると開始時刻順の検査で後着が 400 になるため、並列実行時は `--job` を分ける。`/status` の `liveReference.referenceUsable` で参照が盲目か使えるかを確認できる。

```sh
# 受け手: 窓を出さずに常駐 (test-stream + ingest + LIGHTHOUSE_PERSIST_HISTORY=10 + LIGHTHOUSE_INGEST_LOG=data/ingest/builds.jsonl
#         + LIGHTHOUSE_INGEST_LOG_KEEP_HOURS=168 (-KeepHours で変えられる)
#         + LIGHTHOUSE_RELATIVE_BURST=1 + LIGHTHOUSE_ALL_PASS_NULL=1 (C43))
conhost.exe --headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File server/scripts/run-lighthouse-ingest.ps1
# 送り手: このリポジトリ
LIGHTHOUSE_INGEST_URL=http://localhost:3001 npm test
# 送り手: 別のプロジェクト (node --test 系なら --cwd で外から。job の既定は git のトップのフォルダ名)
LIGHTHOUSE_INGEST_URL=http://localhost:3001 node server/scripts/lighthouse-test.mjs --cwd <dir> -- --import tsx --test "src/**/*.test.ts"
```

**§12 A/B 対策B (上位モデルでの再測定)** — `ANTHROPIC_API_KEY` が必要な実課金スクリプト。
`npm test` には含まれない (node の test glob は `*.test.js` のみを拾う)。

```sh
npm run build
ANTHROPIC_API_KEY=sk-... node dist/run-ab-strategy-b.js claude-sonnet-5 claude-opus-5

# 失敗した trial だけ再実行 (バッチ全体を再サンプリングしない)
ANTHROPIC_API_KEY=sk-... node dist/run-ab-strategy-b.js --seeds=36,89 claude-opus-5

# 多重比較の文脈を足したアームの検証 (偽陰性ガード込み)
ANTHROPIC_API_KEY=sk-... node dist/run-ab-strategy-b.js --arm=curated_context --fixtures=fp,rc,ar claude-opus-5
```

1 trial 1 行の JSON を stdout に、進捗 (`stop_reason` / output token 数を含む) と
集計を stderr に出す。`--fixtures` の `fp` は偽陽性 (正解=棄却)、`rc`/`ar` は真陽性
(正解=追認) で**正解の向きが逆**なので、集計は真値に対する正誤で報告される。
アームの優劣は「fp が改善し、かつ rc/ar が悪化しない」場合にのみ主張できる。

## ステータス

2026-12-18 時点の要約。項目 (`C<n>`) ごとの結果と判断待ちは [docs/roadmap.md](docs/roadmap.md)、数値と経緯は
[docs/devlog/ROADMAP_BRIEF.md](docs/devlog/ROADMAP_BRIEF.md)。新しい機能はどれも opt-in で、既定の出力は変えない。

| 区分 | できていること・分かったこと |
|---|---|
| コア機構 (Phase 0) | `$Q` レジストリ、保持 + 遡及的再観測、複数レンズの同時観測、snapshot package |
| 試験ドメイン (Phase 1) | `test_result:v1` の生成・正規化、bitpos、RuleBrain、dashboard |
| 本体 (L1–L5) | Brain の書込面、ClaudeBrain (shadow 併走。識別がノイズから選ばれるので昇格は見送り)、レンズチェーン、参照ゾーン |
| 較正 (Wikimedia / OTel、完了) | 比較は `$Q[compare]` に宣言。variogram の帰無は平常の量の窓で較正が取れる。`$F` (kriging) は持続の予測より区間が 23% 狭い |
| 公開 CI (Prow / Treeherder) | 本番の 10 s・1 s 窓はほぼ盲目で、1 時間窓 × 参照 30 窓が要る。持続の名乗り、flaky の履歴、相対の同時多発、全 pass の参照の採点 |
| 自前の試験 (`ingest`) | `POST /ingest/build`、送り手、常駐の受け手。この送信の量で働くのは持続の名乗りだけで、相対の同時多発は参照窓が足りず盲目 (C50) |
| Brain の次段 | 決定の可逆性と審議の記録 (C45)、curator の旗でだけ訊く `curated` (C46、実モデルは未測定) |
| 予見の名乗り (F3、C47) | 植え込みで 3 基準のうち 2 つが不成立。本番には載せない |

次: 予定は空。提案は C11・C57。

## 実データ較正期間の運用

すべて `server/` で `npm run build` した後の `node dist/...`。収集データは `data/` (gitignore 済み) に置かれ、
公開リポジトリには入らない。

```sh
node dist/run-wikimedia-collector.js       # Wikimedia の常駐収集 (data/wikimedia/、確定した欠落は gaps.jsonl)
node dist/run-real-data-report.js --from 2026-09-29 --to 2026-10-02   # H1 (φ・R_real vs FA_shuffle)・H2 (検出力 vs G)
node dist/run-h3-report.js --from 2026-10-07 --to 2026-10-10          # H3 (日周変動。既定は過分散の帰無)
node dist/run-variogram-report.js --from 2026-10-06 --to 2026-10-10   # 3 つの帰無を同じ窓で比較 (位置別の警報率)
node dist/run-volume-report.js --from 2026-10-01 --to 2026-10-21      # 平常の量での較正・構成の変化・量を変えない変化の検出 (全履歴)
node dist/run-forecast-report.js --from 2026-10-01 --to 2026-10-21    # F2: kriging と持続の予見の較正・区間の幅・誤差 (horizon 別)
node --max-old-space-size=8192 dist/run-f3-report.js --from 2026-10-22 --to 2026-11-16  # C47 (F3): 悲観のシナリオが L を割る名乗りを、植え込みの下り坂と curator (V-a) で比べる (K1〜K3、約 20 分)
node dist/run-f1-report.js --from 2026-10-06 --to 2026-10-10          # F1: 直前区間 / 前日の同時刻 / 差の差
node dist/run-sensitivity-report.js --from 2026-10-26 --to 2026-11-01 # 1a: 名乗る MDE を埋め込みで検算 (腕ごと)
node dist/run-history-mix-report.js --from 2026-10-26 --to 2026-11-01 # 1b: H-mix (履歴の構成の変化と平常の量の保守性) の診断。--history-total-ms で本番の履歴の長さを測る
node dist/run-wiki-retention.js            # 日別 gz の保持 (既定は dry run、--apply で削除)
node dist/run-prow-import.js --from 2026-10-26 --to 2026-11-15        # Kubernetes の Prow の試験結果を日別に取り込む (data/prow/、取り込み済みの日は飛ばす)
node dist/run-prow-shape-report.js --from 2026-10-26 --to 2026-11-15  # 試験結果の実流の形の調査 (判定なし)
node dist/run-prow-replay-report.js --from 2026-10-26 --to 2026-11-15 # (89 日は --max-old-space-size=10240 が要る) 試験結果を本番と同じ部品の並びに流す (出荷時の構成と、窓・保持を伸ばした構成。判定なし)
node --max-old-space-size=6144 dist/run-prow-truth-report.js --from 2026-08-19 --to 2026-11-15 --arms 1h-fresh,1h-fresh-by-job  # 導出した真値 (flaky / regression / isolated) と、再生の結果との突き合わせ
node --max-old-space-size=6144 dist/run-prow-plant-report.js --from 2026-10-26 --to 2026-11-15 --per-job 20  # 回帰を植えて検出を測る (C20、約 20 分)
node --max-old-space-size=6144 dist/run-prow-persist-report.js --from 2026-08-19 --to 2026-11-15 --plant-from 2026-10-26 --plant-to 2026-11-15  # 試験ごとの持続の名乗り: 記録での件数と、C20 の植え込みでの検出 (C21、約 3 分)
node dist/run-prow-attribution-report.js --from 2026-10-26 --to 2026-11-15 --per-job 20  # 粗窓の発火 → ジョブ別の自動 replay が名乗るジョブを植え込みで数える (C28。exact/partial/extra/wrong/none と植えない対照)
node dist/run-treeherder-import.js --from 2026-11-07 --to 2026-11-22           # Treeherder autoland の tier 1 を日ごとに data/treeherder/ へ (C29。日の終わりから 3 日は拒否、個人情報は保存前に落とす)
node dist/run-treeherder-c29-report.js --from 2026-11-09 --to 2026-11-22      # 本物の回帰に対する粗窓・持続・自動 replay の名乗り (C29)
node dist/run-treeherder-c35-report.js --from 2026-10-24 --to 2026-11-06      # ジョブ種の持続の名乗りを flaky の履歴 (直近 10 回の失敗の割合) で分けた精度と回帰の捕捉 (C35)
node dist/run-treeherder-c34-report.js --from 2026-10-24 --to 2026-11-06      # 相対的な同時多発検出 (C34_RELATIVE_BURST) の Treeherder + Prow 89 日比較 (C34)
node --max-old-space-size=4096 dist/run-prow-c39-report.js                     # Prow 89 日を本番の配線に流し、相対の同時多発の窓・件数を C34 の数えと突き合わせる (C39、不一致なら終了コード 1)
node --max-old-space-size=8192 dist/run-prow-c18-report.js                     # 全 pass 参照の帰無 (allPassBinaryNull) を off / C40 のみ / on で並べる: ジョブ別の盲目・失敗数別の発火・C20 の植え込み・粗窓 → #regroup (C18 の探索、数えるだけ)
node dist/run-rule-brain-quiet-report.js   # C58: RuleBrain の純粋な baseline の誤警報を、本番の設定でシード 200 本ぶん数える (--seeds N)
node dist/run-otlp-receiver.js             # OTel Demo の受け口 (:4318、OTLP/HTTP JSON のみ、data/otel/)
node dist/run-otel-flag-schedule.js        # H4 の障害フラグ切替 (既定: paymentFailure 50%、休止 10%、≒ 24 h)。真値は data/otel/flags.jsonl
node dist/run-otel-report.js --from <day> --to <day>   # H4。p=1 の配線確認が通らなければ判定を出さない (判定日 10-03 は使用済み)
```

使用済みの保留期間 (第 1 段階 10-03〜10-05、H3 10-11〜10-13、第 3 段階 10-19〜10-21、第 4 段階 10-26〜11-01、第 5 段階 11-09〜11-15) は、
判定を記録した後は探索データとして読める (出力にその旨と立っている判定が出る)。`--holdout` は使用済みとして拒否する。
未使用の保留期間は無い (第 5 段階は 2026-11-17 に判定して使用済み)。
Wikimedia の収集は 2026-10-14 に一度止め、同日に第 3 段階のため再開し、**2026-11-17 に停止した** (タスクは無効化、データは保持)。
いまの実データは公開 CI の試験結果 (Prow、`data/prow/`。C16・C17 で取り込みを始めた)。Wikimedia の日別 gz の保持は C6 の `run-wiki-retention` (空き 100 GiB 未満で古い日から。保留週の ±2 日と直近 14 日は残す)。

OTel Demo (open-telemetry/opentelemetry-demo、事前登録で読んだのは 858f76f) は最小構成・観測スタック無しで、
lighthouse の上書きを最後に重ねて起動する (Demo のディレクトリで):

```sh
OTEL_COLLECTOR_CONFIG_EXTRAS=<repo>/server/otel/otelcol-config-lighthouse.yml \
  docker compose --env-file .env -f compose.yaml -f compose.extras.yaml -f <repo>/server/otel/compose.lighthouse.yaml up -d
```

上書き (`compose.lighthouse.yaml`) は checkout の GC 空回り (16 スレッド機で上限 20M に張り付き、決済が 1 件も通らない) の回避と、
負荷生成器を HTTP 型 50 ユーザにする設定 (既定の 5 ユーザでは payment の 10 s 窓が採点の下限に届かない)。
Docker のメモリは合計 1.5 GB 程度、受け口のデータは 1 日 約 1,500 万スパン / 2.4 GB。

H4 の判定日は `server/scripts/run-h4-day.ps1` が無人で回す (1 回限りのタスクから
`conhost.exe --headless powershell.exe ... -File server/scripts/run-h4-day.ps1 -Node <node.exe> -DemoDir <Demo>`)。
指定したコンテナを止めてメモリを空け、受け口 → Demo → 切替器 (`-StartUtc` に開始) と起動し、
`-EndUtc` に受け口と Demo を止めて元のコンテナを戻す。既定の時刻では ON 区間がすべて UTC 2026-10-03 に収まる。
`-Node` には nvm の中継ではなく実体の `node.exe` を渡す (中継の PID を止めても子の受け口が残る)。

`WIKI_DATA_DIR` / `OTEL_DATA_DIR` / `PORT` で置き場所とポートを変えられる。

Windows で常駐させるなら、タスクスケジューラの action を
`conhost.exe --headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File server/scripts/run-wiki-collector.ps1 -Node <node.exe>`
にする (ログは `data/logs/`)。`node.exe` を直接登録するとログオン時にコンソール窓が出て、
閉じると収集器ごと終了する。再開位置と未確定の欠落は `data/wikimedia/collector-state.json` に残り、
再生ハーネスは未確定の欠落も盲目として読む。点検手順は `.claude/skills/wiki-collector-ops/SKILL.md`。
`--holdout` は「ちょっと見る」ために付けない — 保留期間を見た後にパラメータを変えると、期間の結論が無効になる。

## BRAIN_MODE

```sh
npm run dev                                  # BRAIN_MODE=rule (既定)。RuleBrain 単独
ANTHROPIC_API_KEY=sk-... BRAIN_MODE=claude npm run dev   # ClaudeBrain を shadow 併走
ANTHROPIC_API_KEY=sk-... BRAIN_MODE=curated npm run dev  # curator の旗でだけ訊き、レンズだけ選ばせる (C46)
```

shadow モードでは **RuleBrain の決定だけが適用され**、ClaudeBrain の提案は
`[shadow] (not applied) ...` として記録されるだけ。走行中の集計は **`GET /brain`** で読める
(rule モードでは `{"mode":"rule"}`)。昇格判断の材料はここ:

```sh
curl -s http://localhost:3001/brain
# llm:    生涯カウンタ (deliberations / unparseable / refusals / truncated / discarded / rejectedProposals)
# tally:  primary と shadow の走行中の決定タリー (log の trim を受けない実数)
# recent: 直近 5 審議の stop_reason と決定型
# tally.byReversibility: 可逆 (replayRequest) / 断定 (reroute・quarantine・schemaUpdate) / noop 別の件数 (C45)
# brainLog: LIGHTHOUSE_BRAIN_LOG の書いた行数と書けなかった数 (未設定なら null)
```

`LIGHTHOUSE_BRAIN_LOG=<path>` で審議を残しておくと、あとで別の関所に通し直せる (API は呼ばない):

```js
import { BrainLog, replayBrainLog } from "./dist/brain-log.js";
const { records } = new BrainLog("data/brain.jsonl").load();
replayBrainLog(records, { lensGate: myGate });  // recorded と replay の棄却数・可逆性別を並べる
```

環境変数:

| | 既定 | |
|---|---|---|
| `BRAIN_MODE` | `rule` | `rule` \| `claude` \| `curated`。`curated` は `claude` と同じモデル・キー・間隔・`LIGHTHOUSE_BRAIN_LOG` で、curator の旗でだけ審議し可逆な提案だけを受ける shadow (C46、`curated-brain.ts`)。`/brain` に `planner` (`quiet`・`repeated`・`planned`) と `llm.outOfChannel` |
| `LIGHTHOUSE_PROFILE` | `mock` | `mock` \| `test-stream`。`test-stream` は CI の試験結果向け (1 時間窓・参照 30 窓・鮮度ゾーン 34 時間・package に失敗数と同時多発)。モックの 50 件/秒を流すと 34 時間分を保持するのでメモリが要る。未知の名前は起動時に落ちる (`stream-profile.ts`) |
| `LIGHTHOUSE_SOURCE` | `mock` | `mock` \| `prow` \| `ingest`。`prow` は `LIGHTHOUSE_PROFILE=test-stream` のときのみ指定可 (`PROW_REPLAY_FROM` / `PROW_REPLAY_TO` 必須、`PROW_REPLAY_SPEED` 既定 `3600`・上限 `7200`・C26、`PROW_DIR` / `PROW_JOBS` 任意、`prow-live.ts`)。`ingest` も `LIGHTHOUSE_PROFILE=test-stream` のときのみ指定可で、`POST /ingest/build` (JSON または `Content-Type: application/xml` で JUnit XML + `?job=...&commit=...`) を有効化し `RetentionBuffer` と `/persistence` へ流す (C30、`ingest-build.ts`)。同じ `job` + `buildId` の再送は `409` |
| `LIGHTHOUSE_RELATIVE_BURST` | (未設定) | `1` だけ。`LIGHTHOUSE_PROFILE=test-stream` のときのみ指定可 (それ以外・`1` 以外は起動時に落ちる)。本番の粗窓の package に C34 の `relativeFailures` (参照 30 窓のトリム平均 + 3×scale・最小 3 件・参照 8 窓未満は盲目) を載せ、その窓も `#regroup` で自動 replay する。SSE と `/status` の `relativeBurst` に値・「Treeherder・Prow で決めた値で、この流れでは未測定」・直近の live package の盲目と発火を載せる (C39、`coarse-replay-trigger.ts`)。未設定なら出力は従来のまま |
| `LIGHTHOUSE_ALL_PASS_NULL` | (未設定) | `1` だけ。`LIGHTHOUSE_PROFILE=test-stream` のときのみ指定可 (それ以外・`1` 以外は起動時に落ちる)。自動の `#regroup` replay だけを C18 の `allPassBinaryNull` (失敗 2 件未満の dip は立てずに名乗る・C40 の厳密な裾) で採点し、参照が全 pass のジョブを `unscoredGroups` に落とさない。粗窓と RuleBrain の replay は従来のまま。replay の SSE と `/status` の `allPassNull` に値・「Prow で決めて確かめた線で、この流れでは未測定」・1 試験の回帰の捕捉が落ちること・起動からの採点数と抑止数を載せる (C41、`coarse-replay-trigger.ts`)。未設定なら出力は従来のまま |
| `LIGHTHOUSE_PERSIST_HISTORY` | (未設定) | 正の整数 N。`LIGHTHOUSE_SOURCE=prow` または `ingest` のとき指定可 (それ以外・正の整数以外は起動時に落ちる)。持続の名乗りに試験の直近 N ビルドの失敗数 (`history`) を添え、`/persistence` の `flakyHistory`・SSE の `persistenceHistory` に読み方 (quiet = 失敗 ≤ 10%) と「Treeherder で決めた値で、この流れでは未測定」を載せる (C36)。未設定なら出力は従来のまま |
| `LIGHTHOUSE_INGEST_LOG` | (未設定) | パス。`LIGHTHOUSE_SOURCE=ingest` のときだけ指定可 (それ以外は起動時に落ちる)。受理したビルドだけを 1 行 1 ビルドで追記 (fsync) し、次の起動で同じ経路に順に流し戻す。再起動で参照 30 窓が空にならない。末尾の書きかけの行は切り落として警告、途中の壊れた行は起動を拒否 (C37、`ingest-log.ts`)。書けないビルドは何も反映せず `500`。未設定ならメモリだけ (従来どおり) |
| `LIGHTHOUSE_INGEST_LOG_KEEP_HOURS` | (未設定) | 正の整数 (時間)。`LIGHTHOUSE_INGEST_LOG` があるときだけ指定可、プロファイルの保持の幅 (`test-stream` で 34 時間) 未満は起動時に落ちる。起動時に、先頭から続く N 時間より古いビルドをファイル先頭行のチェックポイント (検出器の状態・名乗り・通算・再送の記憶) へ畳む (tmp に書いて fsync してから rename、書けなければ警告して元のまま)。チェックポイントを書いた起動と `LIGHTHOUSE_PERSIST_HISTORY` が違えば起動を拒否 (C38、`ingest-log.ts`)。未設定なら全部を残す (C37 のまま) |
| `LIGHTHOUSE_INGEST_URL` | (未設定) | 送り手 `server/scripts/lighthouse-test.mjs` が読む (サーバは読まない)。設定すると試験の結果をそこへ送る (C37) |
| `PORT` | `3001` | ダッシュボード / HTTP API の待受ポート (0〜65535 の整数) |
| `CLAUDE_BRAIN_MODEL` | `claude-sonnet-5` | 実測済みは `claude-sonnet-5` / `claude-sonnet-4-6` |
| `CLAUDE_BRAIN_INTERVAL_MS` | `15000` | 審議の下限間隔 (支出ガード) |
| `LIGHTHOUSE_BRAIN_LOG` | (未設定) | パス。`BRAIN_MODE=claude` / `curated` (したがって `LIGHTHOUSE_SOURCE=mock`) のときだけ指定可 (それ以外は起動時に落ちる)。`ClaudeBrain` の審議ごとに prompt・生の答え・`answerMeta`・決定・棄却数・失敗・reset で捨てたか を 1 行で追記 (fsync)。起動時に読み、末尾の書きかけの行は切り落として名乗り、途中の壊れた行は起動を拒否。書けなければ警告して `/brain` の `brainLog.writeFailures` に数える (C45、`brain-log.ts`)。未設定ならメモリだけ (従来どおり) |

`BRAIN_MODE=claude` は**実課金**。キー未設定・不正な `BRAIN_MODE` は起動時に落ちる。

**モデル選択の落とし穴 (2026-08-18 実測)**:

- **`claude-opus-5` は現在このプロンプトを拒否する** — `stop_reason:"refusal"`、出力 0 トークン
  (11/11 再現)。最小プロンプトには正常応答するのでアクセス問題ではない。`index.ts` が起動時に落とすので指定できない。
  かつては refusal が `stats.unparseable` に化けて「モデルが JSON を書けない」と読めたが、
  **`onMeta` を配線したので `/brain` の `refusals` / `lastStopReason` で区別できる** (2026-08-18 修正)
- **`claude-haiku-4-5` は `output_config.effort` を 400 で拒否**する。指定するなら
  `index.ts` の `makeAnthropicAsk({ ..., effort: "low" })` から `effort` を外す必要がある
