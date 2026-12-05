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

現在地は物差しの段階。実データ較正期間 (2026-09-27 事前登録、収集 09-29〜10-14) で確かめ、窓より長い時間の依存が
残っている。次の実装順は [ROADMAP_BRIEF.md](docs/devlog/ROADMAP_BRIEF.md) の 2026-10-14 (2) の節、
出発点からの経緯は 2026-10-08 の節にある。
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
  server/      Node.js / TypeScript (MockStreamGenerator, TestorAdapter, RuleBrain, dashboard SSE)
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
コミットは HEAD、未コミットの変更があれば `HEAD+dirty.<git diff HEAD のハッシュ>` (同じ HEAD の上の別の変更を「同じコミットで pass した」= flaky と読ませないため。追跡外のファイルは含まない)。同一 `--job` で複数試験が並列に重なると開始時刻順の検査で後着が 400 になるため、並列実行時は `--job` を分ける。`/status` の `liveReference.referenceUsable` で参照が盲目か使えるかを確認できる。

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

Phase 0 + Phase 1 実装完了。以後の工程は L1–L5 に再編済み — 詳細は
[docs/devlog/ROADMAP_BRIEF.md](docs/devlog/ROADMAP_BRIEF.md) の「本体ロードマップ再編」節、
実装順序の全体像は [CLAUDE.md](CLAUDE.md) を参照。

**Phase 0 — コア機構検証 (Minecraft ベースライン + 自作異常)**

- [x] scaffold (server / dashboard / docs)
- [x] $Q レジストリ — `server/src/q-registry.ts` (scope パース・レイヤー別 read・swap history・onChange)
- [x] Step 1: $Q[observe] → StCollector window 動的 bind — `server/src/q-collector-binding.ts` (実 collector を実行中に reshape)
- [x] Step 2: retention + 遡及的再観測 — `server/src/retention-buffer.ts` (鮮度ゾーン ring on IngestionBus.tap) + `server/src/lens.ts` (`applyLens` チェーン型)。粗窓で消えるバーストを細窓 replay で注入真値通り復元
- [x] Step 3: 並行 $ST オーバーレイ・チューニング割り込み・動的データ追加 — `server/src/lens-view.ts` (LensView / ObservationOverlay)。1ストリームを複数レンズで同時観測、$Q 変更で live 再構成、後付け view を backfill
- [x] Step 3b: Brain 向け観測 UI (スナップショット・パッケージ) — `server/src/snapshot-curator.ts` (SnapshotCurator / $U)。spike/gap/step_up/step_down/divergence/baseline タイルを機械的選出、注入真値で z-score 照合

**Phase 1 — test_result:v1 ドメイン適用**

- [x] Step 4: MockStreamGenerator + TestorAdapter — `server/src/mock-stream-generator.ts`, `server/src/testor-adapter.ts`。test_result:v1 生成・正規化、per-agent/per-domain STSnapshot
- [x] Step 5: bitpos — `server/src/bitpos.ts`。256-bit 固定仮想 area space (auth/payment/ui/utils)、coverageGaps、randomBits
- [x] Step 6: BrainAdapter + RuleBrain — `server/src/brain-adapter.ts`, `server/src/rule-brain.ts`。AR/CG/RC の 3 ルール、rerouteSchema/schemaUpdate/replayRequest 提案
- [x] Step 7: DashboardServer + UI — `server/src/dashboard.ts`, `dashboard/index.html`, `dashboard/app.js`。SSE ブリッジ + per-agent バー・domain ヒートマップ・スナップショットタイル・Brain decision log

灯台モデルのコアはドメイン非依存。Phase 0 は真値が既知のストリーム
(Minecraft イベント + 自作異常) で機構を検証し、Phase 1 でコードテスト
ドメイン (`test_result:v1`) に皮を貼る。詳細は
[docs/LIGHTHOUSE_PILOT_DATA.md](docs/LIGHTHOUSE_PILOT_DATA.md) §1.5。

**本体ロードマップ (L1–L5、実データ派生との並走から生まれた再編)**

- [x] **L1** 足場固め — 実運用ストリームからの field findings を core に還元 (ts≤now クロック方針・count 窓の有効性フラグ・baseline 有効性ゲート+閾値フロア)
- [x] **L2** Brain write surface + replay 表面化 — `$Q[schema].baseline_delta` 昇格 (RuleBrain がレジストリ経由で読み、dashboard から書ける)・RC replayRequest の区間指定 (fromTs/toTs)・dashboard 粗(live)/細(replay) 対比 UI
- [x] **L3 (本丸)** ClaudeBrain — `server/src/claude-brain.ts` + `server/src/shadow-brain.ts`。
      `BRAIN_MODE=claude` で RuleBrain と shadow 併走 (RuleBrain がハンドルを握ったまま、
      LLM の提案は記録のみ)。プロンプトが**レンズの語彙を教える**ので `replayRequest` に
      `window_ms`/`group_by`/`downsample_factor`/`decay` を載せられる = LLM 起点の $Q 操作。
      同期 `decide()` に非同期の審議を載せるため**審議を tick から切り離した** —
      決定は誘発した snapshot の数 tick 後に出て、`meta.snapshotTs` がどの時点を
      考えていたかを名乗る。`validateObserveParams` を通らないレンズは**決定になる前に棄却**
      (index.ts の catch は最後の砦であって関門ではない)。詳細は ROADMAP_BRIEF.md 2026-08-18。
      **実走測定済 (2026-08-18、Sonnet 5、実課金 $0.49、$0.0045/審議)**:
      LLM は確かに $Q を操作する — 出た replayRequest は**全て** `window_ms:1000` +
      `group_by:["agentId"]` を載せ (RuleBrain が RC 用にハードコードしているレンズと同じ)、
      理由文も機序 (「4 エージェント混合の粗窓が短く深い dip を隠す」) を言い当てていた。
      **ただし識別ができていない** — RC のバースト自体は捉えるが、何も起きていない agent にも
      同程度の頻度で撃つ (agent-C 名指し 2/17 に対し別対象 5/17、QUIET でも 27 審議中 10 回提案)。
      **「どう操作するか」は正しく「いつ・何に対して」がノイズから選ばれている。**
      よって **primary 昇格は見送り**。次の一手は生の系列ではなく curator の
      snapshot package (σ 付き) を渡すこと = 下の §12 curated アームそのもの。
      **追測定 (2026-08-18、2×2×2、$1.41)** — 「これはモデルの性格か、問い方か」を切り分けた。
      QUIET (陰性) / AR (断定チャネルの陽性) / RC (観測チャネルの陽性) ×
      base / placebo (長さ対照) / disciplined × Sonnet 5 / Sonnet 4.6 の 12 セル。
      **枠組みが支配的** — 長さを揃えた placebo では何も動かず (p=1.0)、内容を入れると
      提案率が 14/22→3/25 (p=0.0003)。モデル軸は 4 比較すべて有意差なし (n 不足)。
      **ただし散文で入るのは「全体の保守性ノブ 1 個」で、チャネル別の証拠バーにはならない** —
      「断定を上げ観測変更は据え置く」と明記したのに、各モデルが**最も多用していた
      チャネルだけ**が削られた (Sonnet 5 は RC の replayRequest が 0/21 = 中核主張のチャネルが消失、
      4.6 は断定 9→2 と引き換えに AR 検出 lag が 7.2s→14.3s)。**どちらの腕も出荷できない。**
      なお断定的な誤警報だけなら Sonnet 5 は **4.5% = curator の設計値 4.55% と同水準**で、
      上の「27 審議中 10 回」はほぼ可逆な `replayRequest` だった。
      **識別 (誰を名指すか) はプロンプトでは全く動かない。**
      → 設計方針: **ゲートはコード側 (curator) に置き、LLM にはレンズ選択を渡す**。未実装。

      前段の §12 A/B 実験 (数列のみ vs snapshot package) は実行済みだが、
      **当初の仮説「提示形式が判断を助ける」は検証できていない** (再分析で下方修正)。
      副産物として curator の較正欠陥を検出し、Šidák 補正 (対策A) で package 単位の誤警報率 29%→6.85%、
      さらに**連続性補正 (2026-08-17) で 6.85%→4.40%** = 設計値 4.55% に着地させた。
      補正は格子を仮定せず十分統計量から**検出**するので、連続データでは自分で切れる (実測ビット同一)。
      なお補正で curator が発火しにくくなった結果 **fp シード集合が変わっており、
      今後の対策B 実行は記録済み 18 trial と比較不能**。
      **対策 E (reason フィールド) 実装済み** — 回答 JSON に verdict の根拠を書かせ、
      「タイルを読んだだけ」か「吟味したか」を区別できるようにした。
      **対策 B 実行済み (2026-08-17、Sonnet 5 / Opus 5 × 9 seed)** — `server/src/anthropic-ask.ts`
      (直 SDK askFn)・`server/src/ab-strategy-b.ts` (false-positive QUIET seed 選定)・
      `server/src/run-ab-strategy-b.ts` で実行。パース成功 16/18 trial は全て verdict:"anomaly"
      (curator の誤検知タイルをそのまま追認、reject 0 件) — haiku と同じ結果で、
      「上位モデルなら curator の誤検知を却下できる」という仮説はこの回では支持されず。
      Opus 2 trial のパース不能は**原因特定済み** — Opus 5 が既定で出す thinking ブロックが
      `max_tokens` 予算を食っていた (再実行で解消、両方 anomaly)。
      なお `reason` フィールドを見るとモデルは σ 値・近傍窓・形状まで吟味した上で追認しており、
      プロンプトが「N 窓中の 1 本」という多重比較の文脈を伝えていないことが効いている可能性がある。
      これを検証する第3アーム `curated_context` と、その前提となる `SnapshotPackage.selection`
      (package が自分の family size と閾値を自己記述する) を整備済み — **実行は未着手**。
      詳細は ROADMAP_BRIEF.md 2026-08-17 参照
- [x] **L4** レンズチェーン — 参照レンズ (検出を二項演算に)・窓格子 (`origin`/`align` で格子をレンズの性質にする)・
      `group_by` (比較器を単一分布の前提に戻す)・`downsample_factor` (十分統計量の厳密プーリングで窓を間引く)
      を実装。混合ストリームで 1.77σ にしか見えない単一エージェントの dip が、グループ内では 3.51σ になる。
      `downsample_factor` は dashboard の `/control/coarse-downsample?factor=N` から live coarse view に
      書き込めるよう配線済み (ライブ配信側のスパン計算に潜んでいた乗算漏れも合わせて修正)。
      `decay` は step / exp の両形を実装済 (2026-08-17) — `decay_anchor` を `align` と同じ思想で
      新設し、再現可能な `segment_end` を既定にした (壁時計アンカーだと過去セグメントの再観測が壊れる)。
      exp 形は窓を**加重**にするので較正を測り直した結果、**加重レンズが連続性補正を黙って
      切っていた**ことが判明 (誤警報 7.1% = 補正導入前の値に逆戻り)。二値性の恒等式は
      count を総重みに置き換えれば加重でも成立するので、格子検出を一般化して 4.5% に復帰。
      無加重の数値は 1 つも動いていない。`agg_func` は throw ガードを経て (2026-08-18)、
      **`"median"` 本体を実装済み (2026-08-23)** — 十分統計量プールではなく**生値保持**
      (`WindowStat.values`) で、downsample_factor 併用でも厳密 (sketch の近似ではない)。
      非加重のみ対応 (`decay`併用は静的拒否、参照ゾーン疎化併用は動的拒否)。
      curator は observation/reference どちらかが median なら `SnapshotPackage.aggFuncUnscored`
      を立てて全体を採点拒否 (z検定はガウス仮定前提のため)。**`"percentile"` も実装済み
      (2026-09-29)** — `agg_percentile` (0〜100 の開区間・百分率) で指定し、median と同じ生値保持経路・
      同じ2段ガード・同じ採点拒否に乗る (線形補間 R type 7、p50 は median と厳密一致)。
      実利用の受け皿 (ダッシュボード/ClaudeBrainプロンプト) はまだ配線していない。
      詳細は ROADMAP_BRIEF.md 2026-08-18 (5) §C, 2026-08-23
- [x] **L5** retention 参照ゾーン — 鮮度ゾーンの上の疎化レイヤー (2026-08-22 完了)。
      形状は固定比率 (N個に1個、`LensEvent.weight = N`)。**疎化は「加重」であって新しい統計
      ではない** — exp decay で実装・較正済みの `weights`/`effectiveN`/加重 `poolStats` を
      そのまま使う (`aggregate()` で decay の重みと掛け算で合成)。`count` は無変更 (代表数を
      入れない)。`retention-buffer.ts` に参照ゾーンを新設し、`segment()` が鮮度+参照ゾーンを
      透過的に結合するので既存呼び出し元は無変更。デフォルトはオフ (opt-in)。
      **較正測定**: x2 (実効n≈500) は誤警報4.0%(設計4.55%近傍)で安全域、x5以降は実効n低下による
      既知の「薄い窓」残差に合流し悪化 (疎化固有の新規メカニズムは無し)。**本番配線**:
      `index.ts` に `REFERENCE_WINDOW_MS=鮮度ゾーン×10`・`REFERENCE_THINNING_RATIO=2`
      (較正で実測した安全域の値)。**初の実読み手 `GET /control/replay?fromTs=&toTs=&window_ms=`
      も実装済み** — 手動トリガーの制御エンドポイント。本番構成のまま起動した実サーバで
      120秒の鮮度ゾーンを超えた区間を実際に指定し、`referenceUsable:true` が返ることを
      実地確認済み (bespoke bufferでのユニットテストではなく、本番配線を通した検証)。
      詳細は ROADMAP_BRIEF.md 2026-08-22 (2)〜(5)
- [x] **分業アーキテクチャ** — `rerouteSchema`/`quarantine`分を実装 (2026-08-23)。
      `schemaUpdate` (domain coverage) はcuratorに対応する判定概念が無いためスコープ外
      (pass率のdip/spikeとarea bitカバレッジは別指標)。`dashboard.ts`の
      `isReroutedAgentBacked()`が、ClaudeBrainの決定が名指ししたagentIdを
      `meta.snapshotTs`の時点で`group_by:["agentId"]`付きのon-demand replayで裏取りする
      (常設のungrouped粗窓ビューは検出が不安定と判明済みのため使わない)。ClaudeBrainは
      現状shadowのみ (primary未昇格) なので、配線は`index.ts`のtick loopのshadow log
      ブロック。`ClaudeBrainStats.gateRejected`を新設し`rejectedProposals`と分離、
      `/brain`で実走中に見える。テスト 360→364件。
      詳細は ROADMAP_BRIEF.md 2026-08-18 (5) §A, 2026-08-23
- [x] **参照ゾーンの`$Q`動的設定** (2026-08-23)。`RetentionBuffer.setReferenceWindowMs()`/
      `setThinningRatio()`を新設 (既存のオプトイン境界は維持 — 構築時に参照ゾーンを
      opt-inしていたバッファのリサイズ専用、$Q書き込みでは冷たい状態からゾーンを
      新設できない)。`q-retention-binding.ts`に`reference_window_ms`/
      `reference_thinning_ratio`を配線、`index.ts`の起動時$Q行にも明示。
      テスト 364→379件。

- [x] **レビューで出た欠陥 4 件の修正** (2026-08-25) — median の書込ゲートと実行時ガードの食い違い
      (`lensGate` を新設)、`aggFuncUnscored` の読み手不在 (盲目と誤診断していた)、`npm test` が実サーバを
      起動していた件、dashboard の Stop バナー。詳細は ROADMAP_BRIEF.md 2026-08-25
- [x] **実地動作確認レビューと較正** (2026-09-27) — 生成器を時計基準の正確な rate に、RuleBrain の閾値を
      `baseline − max(delta, 3.5·SE)` に (静穏誤発火 0)。薄い二値/三値の非加重窓は**正確な裾
      (事後予測 Dirichlet 多項・mid-p) を等価 z にして Šidák gate へ** — RC レンズの package 誤警報
      41%→2.4% (本番構成 4.3%)、検出力は 100% のまま。詳細は ROADMAP_BRIEF.md 2026-09-27, (2)
- [x] **実データ較正期間** (2026-09-27 事前登録、収集 2026-09-29〜10-14) — 統計層の前提 (窓内の事象は
      独立) を実データで検証する。仮説と判定規則は収集前に固定済みで、**実データで調整する期間ではない**。
      - 第 0 段階は実装・合成検算済: Wikimedia EventStreams 収集器 (`wikimedia-collector.ts`)、
        再生ハーネスと指標 (`real-data-harness.ts` — φ・ラグ1・シャッフル帰無・注入)、
        H4 用の OTLP 受け口 (`otlp-receiver.ts`)・障害フラグの真値ログ・p 別の間引き再生
      - 収集 1〜4 日目は探索、**5〜7 日目 (2026-10-03〜10-05) は保留期間** (最後に 1 回だけ見る。
        レポートは保留日を `--holdout` なしでは拒否する)
      - 2026-09-30: 再起動後の遡り取得で約 2 時間を取りこぼした (静かな方の Kafka トピックが先に
        現在時刻へ着き、最大時刻から計算した再接続位置が本流の未読区間を飛ばした)。
        トピック別の再開 (`Last-Event-ID`) と「埋まる見込みが消えてから確定する」欠落検知に修正。
        取りこぼした区間は盲目として残している
      - **第 1 段階の最終集計** (2026-10-06、保留 10-03〜10-05 を 1 回): **H1 支持** (10 s 窓で φ 7.63・
        R_real 99.8% 対 FA_shuffle 5.0% = 周辺モデルは正しく、膨張は依存から)、**H2 保留** (実効 family が
        増えず機序が発動していない)、**H4 規則外** (配線は通過、ただし p=1 の OFF 警報率が既に 9.1%)
      - **H3 の最終集計** (2026-10-14、保留 10-11〜10-13 を 1 回、過分散の帰無で読む): **支持** (60 分の腕で
        日周との相関 r 0.621)。ただし 60 分の腕の全体警報率は 21.2% で、帰無はまだ過小だった。
        Wikimedia の収集はここで停止 (データは保持)
      - 保留期間はすべて使用済み。レポートは保留日を常に拒否する (`--holdout` も拒否)。以後の数値は探索
      - 詳細は ROADMAP_BRIEF.md 2026-09-27 (3), 2026-09-29 〜 (3), 2026-09-30, 2026-10-06, 2026-10-14
- [x] **過分散を織り込んだ帰無** (2026-10-07、opt-in) — `SnapshotCurator` の `nullModel: "overdispersed"`。
      参照窓から窓間分散 τ² を ANOVA で推定して SE と正確な裾に足し、推定誤差は Student-t で織り込む。
      step タイルも同じ gate にかける。詳細は ROADMAP_BRIEF.md 2026-10-07, (2)
- [x] **時間依存の帰無 (variogram)** (2026-10-14、opt-in) — `nullModel: "variogram"`。参照の終わりまでの
      窓要約の履歴から variogram γ̂ を推定し、窓ごとに比較分散を出す (τ² は γ が平らな特殊ケース)。
      探索日で H3 の 60 分の腕の警報率が 26〜31% → 3.1〜3.7% になり、参照からの距離による勾配が消えた。
      この帰無では step を検定から外し、gate を越えた spike/dip の形の説明に格下げした
      (1 s 窓 5.0〜5.5% → 3.8〜3.9%)。10 s 窓の残差は量と率が同時に動いた窓 = 本物の出来事として残し、
      タイルに `volumeRatio` を付ける。詳細は ROADMAP_BRIEF.md 2026-10-14 (3)〜(7)
- [x] **比較を `$Q[compare]` に宣言** (2026-10-14) — `$Q` の 4 つ目の層 `compare:<schema>#<view>`
      (`reference`・`reference_windows`・`null_model`・`history_ms`)。本番の 4 か所 (ライブ・Brain の replay・
      `/control/replay`・§A ゲート) は `comparison.ts` の `Comparator.compare` だけを通り、package は
      `comparison` (実際に読んだ参照・履歴の区間と帰無) を名乗る。`window-history.ts` が鮮度ゾーンから
      押し出される事象を疎化の前に窓要約にして 1 時間保持するので、variogram も本番で宣言できる
      (`GET /control/compare?null_model=&history_ms=`)。起動時の行は independent のまま。
      詳細は ROADMAP_BRIEF.md 2026-10-14 (8)〜(10)
- [x] **F1 周期合わせの参照** (2026-10-14、探索) — ハーネスで直前区間 / 前日の同時刻 / 差の差を
      同じ対比の採点器で比較。この実データでは直前区間の検出力が最も高い (δ 0.2 で 59% 対 25% / 35%) ので、
      本番の参照は直前区間のまま。詳細は ROADMAP_BRIEF.md 2026-10-14 (11)
- [x] **第 3 段階** (2026-10-14 事前登録、2026-10-22 集計) — variogram の帰無を見ていないデータで確かめた。探索 10-15〜10-18、
      **保留 10-19〜10-21** (`run-variogram-report --holdout` を 1 回使用済み)。**主張 V は棄却**: 60 s 窓・60 分の腕が 14.89%
      (> 9.1%、探索では 3.1〜3.7%)、1 s 窓・10 s の腕は 4.53% で通過。欠落 0 (ただし読みは 10-21T15:43Z までの 63.7 h、日別ファイルが到着日で振り分けられていたため。注記のみ・棄却は据え置き)。
      詳細は ROADMAP_BRIEF.md 2026-10-14 (12), 2026-10-22
- [x] **較正の物差しの見直し** (2026-10-22、レビュー) — 主張 V は帰無の較正ではなく、bot の一括作業のような
      **構成の変化の回数**を数えていた (対照なし・検出力分析なし・曜日と交絡)。使用済みの保留期間を探索として開き
      (判定は不変)、21 日を全履歴で測り直した: variogram の帰無は**平常の量の窓では較正が取れている** (60 s 窓で
      |z|≥2 3.6%・|z|≥3 0.24%、分散 0.83)。警報の超過は量の外れた窓 (構成の変化) に集まる。量を変えない変化は
      bot 比率 0.2 程度で 8 割検出。H4 で検出が消えたのはレンズ (payment の 10 s 窓が約 10 スパン) で、30 s 窓なら 17/22。
      **帰無の改良はここで打ち切り**。詳細は ROADMAP_BRIEF.md 2026-10-22 (4)〜(7)
- [x] **第 4 段階** (2026-10-22 事前登録、2026-11-02 集計) — 平常の量での較正 (主張 C) を、月〜日の 1 週間
      **10-26〜11-01** で確かめた。**判定は保留** (V-a の |z|≥2 1.58%・分散 0.533 = 保守的すぎる、10 s 腕 2.09%・0.655)。
      過敏側の失敗ではなく (棄却線に触れていない)、判定は受け入れ・帰無は直さない。10-31 (土) だけ V-a が崩れた。
      保留週は使用済み。詳細は ROADMAP_BRIEF.md 2026-11-02
- [x] **F2 `$F` の行** (2026-10-22) — variogram の帰無と同じ γ̂ に、有効な型 (ナゲット + べき乗 / 指数) を当てて
      **kriging** で次の窓の平均と予測分散を出す (`forecast.ts`)。21 日の実データで、平常の量の窓では較正を保ったまま
      (60 s 窓の 1 窓先で z の分散 0.85・|z|≥2 3.6%) 予測区間が今の比較 (参照の平均 = 持続の予測) より **23% 狭く**、
      点予測の誤差も 23% 小さい。遠い先ほど差は縮む (60 窓先で 3%)。本番は `$Q[forecast:<schema>#<view>]` の宣言と
      `GET /forecast?view=coarse|fine` (行はすべて `virtual: true`、窓要約の履歴から作る)。詳細は ROADMAP_BRIEF.md 2026-10-22 (8)
- [x] **F2 の残り** (2026-10-24) — 実現した窓を予見と比べる `ForecastScore` (package が `against: "forecast"` と名乗り、`virtual: true`、
      `GET /forecast` の `scores`)・dashboard の Forecast パネル (破線・斜線で仮想と分かる形)。詳細は ROADMAP_BRIEF.md 2026-10-24〜(3)
- [x] **1 手目: 検出の届く範囲と H-mix の診断** (2026-11-02 (2)) — package が「1 窓の率がどれだけ動けば 80% で拾えるか」(MDE) を
      名乗る (`sensitivityPower`、score・tile は不変。厳密な裾の窓は MDE も厳密に、埋め込みで検算)。dashboard の snapshot 欄に reach 行。
      第 4 段階の保守性 (分散 0.533) が履歴の構成の変化によるか (H-mix) を診断する器を用意 (読みは実データで手元、台帳 C2)
- [x] **1 手目の実データの読みと 2 手目** (2026-11-02) — H-mix の読みは第 4 段階の週で**支持** (var z 0.533 → 1.101 / 0.655 → 1.031、V-a は除外版が行き過ぎ)。
      量を独立した採点チャネルにした (`volumeChannel`、opt-in。1 s 窓だけ較正が合い、10 s・60 s 窓は構成の変化の検出器として捕捉率で読む)。
      `ForecastMonitor` が `$F` の較正を常時監視 (`GET /forecast` の `calibration`)。`$Q[compare]` に `history_clean: "median"` (opt-in、履歴から量の外れた窓を除く)。
      量チャネルの尺度の補正 (C7) は物差しが正しいと分かり却下 (2026-12-02)。詳細は ROADMAP_BRIEF.md 2026-11-02 (3)〜(10)
- [x] **収集の保持と封印週の前検査** (2026-11-06〜11-12) — 空き 100 GiB 未満で古い日別 gz を消す `run-wiki-retention` (消した日は `pruned.jsonl`、その日に触れる範囲はハーネスが拒否・C6)。
      封印週の集計の前に、範囲の端まで事象があるか・未確定の穴がないかを時刻だけで確かめる (`range-coverage.ts`・C9)。第 5 段階の各判定で何を変えるかを読む前に固定 (C14)。
- [x] **C4 を本番の履歴の長さで測る** (2026-11-12、C10) — 本番の履歴は参照を含めて全体 1 時間。**10 s 腕は 1 時間でも成り立つ** (除く後 var z 1.045)。
      **V-a (60 s 窓・参照 60 分) は 1 時間では参照が履歴を使い切って走らず、2 時間・6 時間でも較正されない** (24 時間なら 1.012)。60 s 窓の比較行は本番に無いので急がない (C11)
- [x] **第 5 段階** (2026-11-02 事前登録、2026-11-17 集計) — 主張 H-clean を封印週 **11-09〜11-15** で 1 回だけ読んだ。**判定は SUPPORTED**: 平常の量の var z は
      V-a 1.044 (履歴そのまま 0.882)・10 s 腕 1.005 (同 0.769)、|z|≥3 は 0.71%・0.45%、盲目の試行 0。**除いたから帯に入ったと言えるのは 10 s 腕だけ** (V-a は履歴そのままも帯の内)。
      ハーネスの 24 区間の構成での回帰確認で、本番 (履歴 1 時間) で効く証拠ではない。本番は変えず `history_clean` は opt-in のまま。封印週は使用済み。詳細は ROADMAP_BRIEF.md 2026-11-17
- [x] **試験結果の実流に移る** (2026-11-17) — Wikimedia の保留週の繰り返しは第 5 段階で終わり、次の実データを公開 CI の試験結果 (Kubernetes の Prow、過去 90 日・試験単位の junit) にした。
      取り込み (`prow-import.ts`)・`test_result:v1` への変換 (`prow-events.ts`)・形の調査 (`prow-shape.ts`)。3 ジョブ・21 日で 8.4 万事象/日、**失敗は 1 万 3 千件に 1 件・日周なし**。
      **本番の 10 s 窓と 1 s 窓は失敗のある窓をほぼ採点できない** (0/77・0〜2/113)。事象の少なさではなく、参照が全部 pass で分散 0 になり使えないため。1 時間窓 × 参照 30 窓なら 122/123。詳細は ROADMAP_BRIEF.md 2026-11-17 (2)〜(4)
- [x] **試験結果を本番の配線に通す** (2026-11-17、C12) — 記録済みの事象を `RetentionBuffer` → `WindowHistory` → `Comparator` に index.ts と同じクラス・オプションで流す (`prow-replay.ts`、差し替えるのは時計だけ)。
      **出荷時の構成 (10 s・1 s 窓) は問うた package の 99.8〜100% が盲目**。同じ部品のまま 1 時間窓 × 参照 30 窓・34 時間級の保持にすると盲目 1.2%・失敗の無い区間の警報 0/213 で、
      単発の失敗には反応せず 1 時間に 2 件以上で反応する (7/11・2/2)。それが回帰か flaky かは真値が無く、まだ言えない。詳細は ROADMAP_BRIEF.md 2026-11-17 (5)
- [x] **記録から真値を導出** (2026-11-17、C13) — 同じコードが通してもいれば flaky、割れが無く 2 ビルド以上続けば regression、1 ビルドだけなら isolated (`prow-truth.ts`、規則は突き合わせの前に固定)。
      89 日・3 ジョブでエピソード 689 のうち flaky 599・isolated 89・**regression 1**。この流れ (merge 済みの master の定期ジョブ) に回帰はほぼ無く、回帰の検出力は測れない。
      あるのは多数の試験が同時に落ちる固まり (10 ビルドに失敗の 31%) で、1 時間窓 × 参照 30 窓はそれを 10/10 拾い、単発は 2/379、失敗の無い区間の警報は 0/1,082。詳細は ROADMAP_BRIEF.md 2026-11-17 (6)
- [x] **記録済みの流れに回帰を植えて検出を測る** (2026-11-17、C20) — 開始ビルドで pass した試験を 1・5・1 area 全部、commit の最初のビルドから 3 / 12 ビルド落とし (`prow-plant.ts`、規則は再生の前に固定)、植えない再生との差だけを数える。
      1 時間窓 × 参照 30 窓 (3 ジョブを 1 本) で **5 試験の回帰は 60/60 を中央値 0.4〜0.6 時間**で拾う。**1 試験だけの回帰は 1 時間ごとのジョブで 2〜3 割** (窓に失敗 1 件 = 平常の flaky と同じ大きさ)。ジョブ別・area 別に分けると悪くなる。
      C13 の規則は植えた回帰を 360/360 regression と呼ぶ。前提として `RetentionBuffer.evict` の先頭 `splice` を除いた (出力はビット一致)。詳細は ROADMAP_BRIEF.md 2026-11-17 (7)
- [x] **1 つの試験が続けて落ちることを流れに沿って名乗る** (2026-11-17、C21) — C13 の規則から未来を除いた検出器 (`prow-persist.ts`、規則は計測の前に固定): 同じ試験が連続する 2 ビルドで落ち、どちらの commit でも pass が無ければ 2 ビルド目で名乗る。
      植えた回帰は 180/180 (窓の統計で拾えなかった 1 試験の回帰も。ただし定義と同じ形なので自明に近い)、遅れは中央値 1.2〜1.6 時間 (2 ビルド分)。**記録 89 日では名乗り 2 件 (regression 1・誤 1)**。詳細は ROADMAP_BRIEF.md 2026-11-17 (8)
- [x] **記録済みの試験結果の流れを本番サーバと dashboard に流す入口** (2026-11-22、C23) — `LIGHTHOUSE_PROFILE=test-stream LIGHTHOUSE_SOURCE=prow PROW_REPLAY_FROM=… PROW_REPLAY_TO=…` で、取り込み済みの `data/prow/` の日を仮想時計で本番と同じ `RetentionBuffer` → `WindowHistory` → `Comparator` に流す (`prow-live.ts`。mock の既定は不変)。dashboard は package の `failures` (窓ごとの失敗数と同時多発) と再生の位置を描く。ライブの package は C12 の再生と境界ごとに一致 (試験で固定)。実機で 3 週分 (1,745 ビルド・1,774,055 事象) を 43200 倍速で流して確認 (`failures` あり・盲目 0/11)。詳細は ROADMAP_BRIEF.md 2026-11-22 (2)
- [x] **試験ごとの持続の名乗りを灯台の出力にする** (2026-11-22、C22) — `PersistenceDetector` (`prow-persist.ts`) をドメイン非依存層 (`SnapshotCurator` / `lens.ts`) には入れず、試験の流れ向けのドメイン層 (`ProwPersistenceFeed`) として本番サーバに配線。`GET /persistence` と SSE (`/events/snapshot`) の別欄 `persistence`、および `dashboard/app.js` の専用パネルに出す (`mock` では非表示・`active: false`・package は不変)。`detectPersistence` との一致を試験で固定。詳細は ROADMAP_BRIEF.md 2026-11-22 (3)
- [x] **粗窓の発火を契機にグループ別の遡及的再観測を自動で回す** (2026-11-22、C24) — `CoarseReplayTrigger` (`coarse-replay-trigger.ts`) を `LIGHTHOUSE_PROFILE=test-stream` に配線。合算の 1 時間粗窓で下向きタイル (`dip`・`step_down`) または同時多発 (`failures.bursts`) が出た窓に重複抑止つきで `group_by: ["agentId"]` の `replayRequest` を自動発火 (`compare:test_result:v1#fine` も 30 窓参照を宣言し `broadcastReplay` へ配信、`mock` は不変)。実データ 11 日 (2026-08-30〜09-09、873 ビルド) で発火 13 窓 (同時多発 9/9)・帰属 12/13 がすべて `ci-kubernetes-e2e-gci-gce` に特定。詳細は ROADMAP_BRIEF.md 2026-11-22 (4)
- [x] **再生速度の上限・自動 replay の専用行・植え込みでの帰属** (2026-11-22、C26〜C28) — 記録流の再生は live が追える速度 (1 時間窓で 7200) を超えると起動時に拒否。自動 replay は `$Q` の `#regroup` 行で採点し、ライブの `#fine` を書き換えない。C24 の帰属 12/13 は既知の 1 ジョブの固まりの配線確認だったので、他のジョブに回帰を植えて測った (`run-prow-attribution-report`): 誤帰属 0、5 試験の回帰で正しいジョブだけを名乗ったのは 1 ジョブ 50/60・2 ジョブ同時 44/60、外れは「名乗らない」側。詳細は ROADMAP_BRIEF.md 2026-11-22 (5)(6)
- [x] **本物の回帰がある流れを 1 本に決める** (2026-11-27、C25) — Prow の非ゲート定期 3 ジョブ (7 日・315 ビルド) は失敗 6 件・回帰 0。Treeherder `autoland` (2 日・495 push・17.8 万ジョブ) は人の分類 fixed by commit が 804 ジョブ・26 の固まりで、backout が回帰の終わりを示す。**Treeherder に決定**。弱点はジョブ単位 (試験名は失敗だけ) と、同じジョブ種が push の約 5% でしか走らないこと。詳細は ROADMAP_BRIEF.md 2026-11-27
- [x] **本物の回帰に対する名乗りを測る** (2026-11-27、C29) — Treeherder `autoland` の 14 日 (2,226 push・tier 1 の 74 万事象・回帰 156 件、真値は人の分類 fixed by commit を修正の revision ごとにまとめたもの、規則は読む前に固定)。
      **ジョブ種単位の持続は回帰の 90% を中央値 0.2 時間で名乗り、105/140 は sheriff の修正の push より先**。ただし名乗りの 4 割は回帰を含まない (intermittent が続いたもの)。
      粗窓の下向きタイルは 37% (参照の窓の半分に回帰が混ざり物差しが鈍る)、固定 10 件の同時多発は回帰の無い失敗窓の 57% でも発火、OS 系統での自動 replay の帰属は exact 11/163。詳細は ROADMAP_BRIEF.md 2026-11-27 (2)
- [x] **持続の名乗りに flaky の履歴を添える** (2026-11-27、C35) — 名乗りは落とさず、そのジョブ種の直近 10 回の失敗の割合を添える (opt-in)。値は使用済みの C29 範囲で決めて固定し、別の 14 日 (10-24〜11-06・回帰 161 件) で 1 回だけ確認。
      回帰を名乗らない名乗りの 52% に flaky の札が付き、回帰を名乗るものには 21%。札が quiet の名乗りの精度は 60% (全体 48%)、quiet か履歴不足の名乗りだけで回帰の捕捉 134/144。読む前に書いた 2 つの判定はどちらも成り立った。詳細は ROADMAP_BRIEF.md 2026-11-27 (3)
- [x] **本番の持続の名乗りに flaky の履歴** (2026-11-27、C36) — `LIGHTHOUSE_PERSIST_HISTORY=N` の opt-in で `/persistence`・SSE・dashboard に `history` と読み方を載せる。未設定なら出力は従来のまま。値は Treeherder で決めたもので、Prow では未測定と応答に書く
- [x] **参照に対する相対的な同時多発検出** (2026-11-28、C34) — `CurationOptions.relativeFailureBurst` (opt-in、`SnapshotPackage.relativeFailures`)。参照 30 窓の上位 10% トリム平均 + 3×scale (最小 3 件、参照 8 窓未満は盲目) で流れの規模に依らず外れを拾う。事前登録 3 基準が未使用の確認範囲 (Treeherder 10-24〜11-06 + Prow 89 日) で 3/3 成立 (回帰なし失敗窓 61.1%→4.6%、回帰窓との差 +16.9 pt、Prow `>=10` 10/10・単発 0/379)。既定出力はバイト同一。詳細は ROADMAP_BRIEF.md 2026-11-28 (2)
- [x] **自前の試験実行・CI のリアルタイム投入** (2026-11-28、C30) — `LIGHTHOUSE_SOURCE=ingest` (opt-in) で `POST /ingest/build` を有効化 (`ingest-build.ts`)。JSON ビルド形式と JUnit XML (`node --test --test-reporter=junit` 対応) を受け取り、`RetentionBuffer`・`ObservationOverlay`・`PersistenceDetector` (`/persistence`・SSE・任意 `LIGHTHOUSE_PERSIST_HISTORY=N`) へ供給。`mock`・`prow` の既定出力は不変。詳細は ROADMAP_BRIEF.md 2026-11-28 (3)
- [x] **自前のプロジェクトの試験を常時流す** (2026-11-28、C37) — 送り手 `server/scripts/lighthouse-test.mjs` (`npm test` が通る。`LIGHTHOUSE_INGEST_URL` 未設定なら素通し)、受けたビルドを再起動をまたいで保つ `LIGHTHOUSE_INGEST_LOG` (opt-in、`ingest-log.ts`)、窓を出さない常駐 `server/scripts/run-lighthouse-ingest.ps1`。詳細は ROADMAP_BRIEF.md 2026-11-28 (5)
- [x] **受けたビルドの保存の切り詰め** (2026-11-28、C38) — `LIGHTHOUSE_INGEST_LOG_KEEP_HOURS=N` (opt-in) で、起動時に N 時間より古いビルドをファイル先頭行のチェックポイント (検出器の状態・名乗り・通算・再送の記憶) に畳む。ただ消すと続いている連続失敗を二度名乗るため。再起動の前後で `/persistence`・`/status` が一致することを試験と実ログの写しで確認。詳細は ROADMAP_BRIEF.md 2026-11-28 (8)
- [x] **相対の同時多発を本番の自動 replay へ** (2026-11-28、C39) — `LIGHTHOUSE_RELATIVE_BURST=1` (opt-in、`test-stream` のみ) で本番の粗窓に C34 の `relativeFailures` を載せ、その窓も `#regroup` で replay する。SSE・`/status` に値・「この流れでは未測定」・盲目かを載せる。Prow 89 日を本番の配線に流して C34 の数えと窓・件数が一致。全 pass の参照では届いた replay がジョブ別に盲目 (帰属は C18)。詳細は ROADMAP_BRIEF.md 2026-11-28 (10)
- [x] **2 値の厳密な裾を 2,000 件超でも** (2026-11-28、C40) — `CurationOptions.exactBinaryTail` (opt-in) で、pass/fail の窓を件数によらず厳密な Beta-Binomial の mid-p で読む。観測した個数から外向きに漸化式で足し、残りが無視できると証明できるときだけ打ち切る。既定では gate の z が 2,000 → 2,001 件で跳ねる (参照の失敗が通算 1 件で、失敗 3 件の窓が −3.96 → −13.29) が、opt-in では一致する。$10^5$ 件の窓 1 つで 0.1 ms 未満。本番の配線には未投入 (C18 が内側で使う)。詳細は ROADMAP_BRIEF.md 2026-11-28 (11)
- [x] **全 pass の参照でも採点する** (2026-11-29、C18) — `CurationOptions.allPassBinaryNull` (opt-in) で、失敗が 1 件も無かった参照を C40 の厳密な裾 (Jeffreys) で読む。失敗 2 件未満の dip は立てずに名乗り、step は検定しない。使用済みの Prow 89 日で線を決めてコミットし、未使用の 11-16〜11-27 で 16/16 成立 (ジョブ別 1 時間窓の盲目 unit 17.6% → 0・誤発火 0・5 試験の植え込み 20/20)。e2e の 1 試験の植え込みは 9/20 → 5/20 に落ちるが、全部 C40 の分。本番の配線には未投入 (C41)。詳細は ROADMAP_BRIEF.md 2026-11-29 (2)
- [x] **全 pass の帰無を本番の自動 replay へ** (2026-11-29、C41) — `LIGHTHOUSE_ALL_PASS_NULL=1` (opt-in、`test-stream` のみ) で、自動の `#regroup` replay だけを C18 の帰無で採点し、参照が全 pass のジョブを `unscoredGroups` に落とさない。粗窓と RuleBrain の replay は従来のまま。replay の SSE と `/status` の `allPassNull` が線・「この流れでは未測定」・採点数と抑止数を名乗る。C40 込みなので 1 試験の回帰の捕捉は落ちる (user 判断で受け入れ)。詳細は ROADMAP_BRIEF.md 2026-11-29 (3)
- [x] **グループ別の全 pass の帰無の `referenceUsable`** (2026-11-29、C42) — 1 ジョブの窓に {0,1} 以外が混ざると、別ジョブの dip が立つのに package が盲目と名乗る食い違いを直した (採点できたグループがあれば真)。Prow と `ingest` は pass/fail だけなので今の流れでは起きない。詳細は ROADMAP_BRIEF.md 2026-11-29 (4)
- [x] **常駐の受け手で C39・C41 を有効化** (2026-11-30、C43) — `run-lighthouse-ingest.ps1` が両方をセットで設定する。粗窓の保持幅は 34 時間のままで、自前の `ingest` の主力は `/persistence`。確認は起動・名乗り・復元まで (常駐の流れでの発火・採点はまだ無い)。詳細は ROADMAP_BRIEF.md 2026-11-30
- [x] **決定の可逆性と審議の記録** (2026-12-03、C45) — 決定の型ごとの可逆性 (`replayRequest` = 可逆・`rerouteSchema`/`quarantine`/`schemaUpdate` = 断定・`noAction`) を `brain-adapter.ts` の 1 か所で宣言し、`GET /brain` の `tally.byReversibility` で読む。`LIGHTHOUSE_BRAIN_LOG=<path>` (opt-in、`BRAIN_MODE=claude` のみ) で `ClaudeBrain` の審議の生出力 (prompt・答え・stop_reason・決定・失敗) を JSONL に残し、`replayBrainLog` で API 呼び出しゼロのまま別の関所に通し直せる。詳細は ROADMAP_BRIEF.md 2026-12-03 (2)
- [x] **Curated Brain を shadow で** (2026-12-03、C46) — `BRAIN_MODE=curated` は、curator が live の package に旗を立てたとき (baseline 以外のタイル・相対の同時多発、同じ領域は 1 回) だけ LLM に訊き、プロンプトにはレンズ・span・保持・軸・MDE・参照の健全性だけを渡す (タイル・z・σ は渡さない)。答えは可逆な `replayRequest` と `noAction` に限り、断定型は `outOfChannel` に数えて捨てる。replay の span は curator のもの。スタブの API で配線を確認 (静穏 0 回・AR 3 回)。実モデルの測定は未実施。詳細は ROADMAP_BRIEF.md 2026-12-03 (3)
- [ ] **次**: 予定は空。提案は C11・C47 (F3 の仮想ストリーム)・C48 (自前 `ingest` の実地化)

現在テスト計 865 件、全 green。作業の単位と判断待ちは [docs/roadmap.md](docs/roadmap.md)。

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
