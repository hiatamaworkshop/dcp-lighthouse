# dcp-lighthouse — Roadmap Brief (開発ログ)

> **これは仕様書ではない。** 時系列の作業ログであり、追記式で伸びる。
> 過去の節には後に**下方修正・撤回された結論**がそのまま残っている
> (誤りの経緯自体が記録の目的)。**現在の正はコードとテスト**、
> 次いで [CLAUDE.md](../../CLAUDE.md) と `docs/` の設計仕様 2 本。
> ここは最新の節から遡って読むこと。
>
> **書き方**: §FINDINGS 以降に発見・判断・ロードマップを直接追記する。
> **箇条書き + 短文** で。長い説明文は不要。

---

## コンテキスト (読む前に)

| 項目 | 内容 |
|---|---|
| 目的 | DCP Pipeline を観測層として使う「灯台モデル」のパイロット実装 |
| フェーズ | Phase 0 (コア機構検証) + Phase 1 (test_result:v1 ドメイン適用) **実装完了**。以後は工程 L1–L5 |
| テスト | 164件 全通過 (件数の変遷は各節に記録) |
| 起動 | `cd server && npm run dev` → `http://localhost:3001` |
| シナリオ | `GET /demo/start?scenario=AR\|CG\|RC` |

---

## 読むべき順序と場所

### 1. 概念 (5分)
- [CLAUDE.md](../../CLAUDE.md) — 全体構造・実装済み範囲・次のステップ候補。**ここだけで現状把握できる**
- [docs/LIGHTHOUSE_MODEL.md](../LIGHTHOUSE_MODEL.md) §1–3, §5, §8 — 灯台モデルの「なぜ」と $Q shadow 概念。§5 は replay の意味論 (分散縮小ではなく別レンズ再観測) を正確に定義しているので必読

### 2. 実装済みコア (Phase 0 機構)
読む順: 依存関係の末端から

| ファイル | 役割 |
|---|---|
| [server/src/q-registry.ts](../../server/src/q-registry.ts) | $Q の置き場。scope パース・onChange・swap history |
| [server/src/lens.ts](../../server/src/lens.ts) | `applyLens(segment, params)` — effector chain。window_ms のみ実装、他段は pass-through |
| [server/src/retention-buffer.ts](../../server/src/retention-buffer.ts) | 鮮度ゾーン ring buffer + `replay(params)` |
| [server/src/lens-view.ts](../../server/src/lens-view.ts) | `ObservationOverlay` — 1ストリームに複数 view を attach |
| [server/src/snapshot-curator.ts](../../server/src/snapshot-curator.ts) | `SnapshotCurator ($U)` — spike/gap/step_up/step_down/divergence/baseline タイル選出 |

### 3. Phase 1 ドメイン層
| ファイル | 役割 |
|---|---|
| [server/src/bitpos.ts](../../server/src/bitpos.ts) | 256-bit 固定 area 空間 (auth/payment/ui/utils) |
| [server/src/mock-stream-generator.ts](../../server/src/mock-stream-generator.ts) | test_result:v1 生成・AR/CG/RC シナリオ注入 |
| [server/src/testor-adapter.ts](../../server/src/testor-adapter.ts) | TestEvent → STSnapshot (per-agent/per-domain) |
| [server/src/brain-adapter.ts](../../server/src/brain-adapter.ts) | `BrainAdapter` interface (ClaudeBrain 差し替え口) |
| [server/src/rule-brain.ts](../../server/src/rule-brain.ts) | `RuleBrain` — AR/CG/RC の 3 ルール実装 |
| [server/src/dashboard.ts](../../server/src/dashboard.ts) | SSE ブリッジ + REST endpoints |
| [server/src/index.ts](../../server/src/index.ts) | 配線全体。tick loop / replayRequest 処理はここ |

### 4. 検証基準 (ロードマップ策定前に必読)
- [docs/LIGHTHOUSE_PILOT_DATA.md](../LIGHTHOUSE_PILOT_DATA.md) §10 — AR/CG/RC それぞれの合否基準 (タイミング・数値一致)
- [docs/LIGHTHOUSE_PILOT_DATA.md](../LIGHTHOUSE_PILOT_DATA.md) §12 — SnapshotCurator の設計根拠

### 5. dcp-core 拡張点 (コア側を触る場合のみ)
dcp-core は**非公開の親プロジェクト** (ローカルに並べて置く)。灯台側が使う拡張点は3つのみ
— ファイル:行はそのリポジトリ内の位置なので、公開リポジトリからは辿れない:

| 拡張点 | ファイル:行 | 用途 |
|---|---|---|
| `StCollector.setWindowMs()` | `src/st-collector.ts:102` | $Q[observe].window_ms 動的変更 |
| `IngestionBus.tap()` | `src/ingestion-bus.ts:88` | ring buffer 用 push フック |
| `PipelineControl.onExtraDecision()` | `src/pipeline-control.ts:143` | observe_update/replay の委譲 |
| テスト | `src/extension-points.test.ts` | 13件。変更時は必ずここも通す |

---

## 未実装・技術的に難しい箇所

調査・設計が必要な順に並べる:

### A. E2E 検証ハーネス (優先度: 高)
- サーバー起動 → シナリオ実行 → Brain 決定タイミングを自動計測するスクリプトがない
- RC シナリオの「fine-window 再観測で注入真値と一致」の数値照合が手作業
- `mock-stream-generator.ts` の注入タイミング (t=5s, t=10s) と `rule-brain.ts` の tick カウント (3ticks, 5ticks) が合っているか実測未確認

### B. レンズチェーン残段 (優先度: 中)
- `lens.ts` の `applyLens` は `window_ms` のみ実装。`group_by / downsample / decay / agg_func` は pass-through
- `group_by` が入ると `LensResult` の `windows` 構造が変わる可能性あり → `SnapshotCurator` への影響を検討

### C. retention 参照ゾーン (優先度: 中)
- 現状は鮮度ゾーン (ring buffer) のみ
- 疎化 (指数間引き) による長期保持レイヤーの設計が未着手
- 設計方針は [LIGHTHOUSE_MODEL.md §5](../LIGHTHOUSE_MODEL.md) にある

### D. ClaudeBrain (優先度: 低 / 将来)
- `BrainAdapter` interface は確保済み (`brain-adapter.ts`)
- `BRAIN_MODE=claude` での差し替えロジックを `index.ts` に追加するだけ
- ただし LLM へ渡す SnapshotPackage のフォーマット設計が重要 (tiles の記述粒度)

---

## §FINDINGS — 発見・判断・ロードマップ

*(ここに追記してください。日付プレフィックス推奨: `## YYYY-MM-DD`)*

## 2026-06-10 — 全ソース読了レビュー (机上解析、実測未)

### 発見 1: RC ルールは現実装では成立しない (優先度: 最高、E2E 以前の問題)

- `rule-brain.ts` の REPLAY band は `[0.85, 0.95)`。ベースライン合成 pass 率は
  (0.95+0.88+0.95+0.90)/4 ≈ **0.92 で band 内** → サーバー起動 ~3 tick 後に
  シナリオ無しで replayRequest が発火する
- `replayEmitted` は一度 true になると**リセットされない** (`rule-brain.ts:49`)
  → RC シナリオ実行時にはもう発火できない
- さらに皮肉な逆作用: バースト中 (agent-C window 率 ~0.65) は overall ≈ 0.845 で
  **band の下に抜けて `replayBandTicks` がリセットされる**。異常時ほど発火から遠ざかる
- 修正方向: ベースラインを band 外に置く (band 再設計 or per-agent 判定)、
  `replayEmitted` をシナリオ/時間単位でリセット、トリガを「一時的 dip からの回復痕跡」型に

### 発見 2: SnapshotCurator は RC バーストの「形」を検出できない (優先度: 高)

- RC バースト = **下向き** 2 秒 dip。fine lens (window_ms=1000) で **2 window** に相当
- `spike` 検出は **正方向のみ** (`z >= threshold`、snapshot-curator.ts:180)
- `step_down` は `stepWindowCount=3` 以上の連続 window が必要 → 2 window dip は**両検出器の隙間に落ちる**
- 修正候補 (いずれか): 負方向 spike (`dip` タグ) 追加 / stepWindowCount=2 /
  generator のバーストを 3 秒以上に延長
- 関連: `divergence` (compareLens) は **未配線** (index.ts で curator に渡していない)。
  かつ coarse/fine は window_ms も origin も違うので `windowStart` 完全一致比較は当たらない —
  配線するなら window 対応付けの再設計が要る

### 発見 3: AR タイミングは基準 (5 秒以内) に対し境界線上 (優先度: 高、要実測)

- TestorAdapter window 5s が regression を希釈: window 内混合率が 0.80 を割るのは
  onset から **~3s 後** (0.95−0.25f < 0.80 → f > 0.6)。+ REGRESSION_TICKS 3 → 発火 **~5–6s**
- agent-C は ~12.5 evt/s → window あたり ~62 events、pass 率ノイズ ±数% → 発火揺らぎあり
- 調整つまみ: adapter windowMs 縮小 / REGRESSION_TICKS=2。どちらも誤発火率とのトレードオフ → E2E で実測してから

### 発見 4: replayRequest 処理の不徹底 (優先度: 中)

- `index.ts:75-80`: ① `d.qProposal.params` を無視して `{window_ms: 1000}` を**ハードコード**
  ② retention buffer **全域** replay (疑わしい区間の fromTs/toTs 指定なし)
  ③ 結果は **console.log のみ** — dashboard に流れず、§12 の「re-observation が新タイルを追加」が起きない
- RC の公開アーティファクト (粗 vs 細の対比表示) が現状存在しない

### 発見 5: テスト 72 件は Phase 0 機構のみ (優先度: 中)

- test ファイルは q-registry / lens / retention-buffer / lens-view / snapshot-curator / bitpos / q-collector-binding
- **rule-brain / testor-adapter / mock-stream-generator / dashboard / index 配線は 0 件**
- Phase 1 の問い「ドメイン表現の妥当性」がちょうど未検証領域と一致している (発見 1–3 が机上でしか掴めないのはこのため)

### 発見 6: 決定論性の欠如 (優先度: 中、E2E ハーネスの前提)

- §10 は「deterministically, across repeated runs」を要求するが、generator は
  `Math.random` 直叩き + wall-clock `sleep`/`setInterval` → run 毎に結果が揺れる
- `randomBits` は rng 注入可能だが generator が使っていない
- 注入バースト真値 (タイミング・大きさ) の**記録機構が無い** — runRC は sleep するだけで
  「いつ burst が始まり終わったか」をどこにも残さない → RC 数値照合の照合先が無い

### 軽微

- `dashboard.ts:7-8` ヘッダコメント: `/events/snapshot` が重複 (2 行目は `/events/decisions` の誤り)
- CG は per-window coverage で判定 (MODEL §3 の cumulative mode とは別物)。パイロットとしては可、ドキュメントとの差として認識のみ
- CG 自体は健全に見える: 除外 8 bits > GAP_THRESHOLD 4、5 ticks ≈ 5s < 基準 10s。要実測確認のみ
- late-arrival: `lateArrivalRate` は実装済みだが index.ts で未使用、等価性テストも無し

### 判断

- **「E2E 検証が最優先」(§A) は半分正しい**: AR/CG はハーネスで実測すればよいが、
  RC は測る前から成立しない (発見 1+2)。先に修正しないとハーネスが「RC 失敗」を映すだけ
- 機構層 (Phase 0) は読む限り健全。問題は全て**ドメイン較正 (Brain ルール・curator 閾値・generator 真値)** に集中
  — Phase 0/1 分離の設計判断が正しかったことの傍証
- ハーネスは仮想クロック + 注入 rng で決定論化するのが本筋。wall-clock のまま統計的に流すと §10 の「deterministic」を満たせない

### 概念評価 — 将来実装の注意点 (2026-06-10)

価値仮説の構造と、実装を進める際に壊してはいけないもの・前倒しすべきものの記録。

**価値のポートフォリオ構造**
- 灯台モデル本体 = 「エージェント群が CI 判定サイクルより速くコードを生む未来」へのタイミング賭け。当落不明
- 副産物 2 つは既に独立価値があり、本体が外れても回収可能:
  - **Bounded write surface** (PILOT_DATA §11) — 暴走 LLM ですらビューしか歪められない。LLM 制御ループの監査問題への一般化可能な答え
  - **LLM-facing snapshot curation** (§12) — 「数列より形、形+該当数値ペア」は test_result を超えて任意のエージェントテレメトリに使える一般原理
- → 実装判断の指針: この 2 つを他機能の都合で崩さない。汎用性を保ったまま育てる

**未検証の中核仮説**
- 「形を見せると Brain の判断が良くなる」は信念であって証拠ではない。決定論的 RuleBrain ですら較正が壊れていた (発見 1–3) のだから、LLM が形から読めるかは測る話
- → **§12 の A/B 実験 (数列のみ vs snapshot package で判断精度・レイテンシ比較) を前倒し**。モックデータで安く実行可能。ダメなら snapshot package を削る — §12 自身がそう指示している
- → ClaudeBrain 導入時は「見せたタイル + 下した判断」を必ずペアでログに残す設計に。形ベース判断の評価データセットが自動で貯まる

**bitpos = 概念のアキレス腱**
- 256bit 固定空間はデモ用。実コードで「リファクタを跨いで安定な area 座標」を維持するのが本質的に難しく、coverage vector という中核表現がこのマッピングの質に全面依存
- tag-set + versioned dictionary 案 (MODEL §6) はまだ紙の上。**モックでは減らない未知数なので、小さな実リポジトリ + vitest で辞書プロトタイプを Phase 計画より早く一度作る**
- mutation score 由来の weight は実環境では計算コストが重い。weight 抜きでも成立する表現を保険として維持

**差別化の説明責任**
- 「Prometheus/Grafana + ストリーミング OLAP + LLM コントローラで再現できる」への答えは、「レンズ変更が $Q 1 行で、保持生データへの再観測と同じ語彙で繋がる密結合性」
- それを示せるのは RC デモだけ → **RC が鮮やかに動くことが概念全体の説得力の前提** (発見 1–2 の修正が最優先である理由はここにもある)

**壊してはいけない設計資産**
- 誤読殺し (replay ≠ 分散縮小、`until_convergence` の意図的省略 — MODEL §5)。将来の拡張でも収束系 replay モードを入れない
- Bounded write surface: ClaudeBrain や外部 action layer を足すとき、Brain の直接書き込みが $Q 以外に滲んでいないかをレビュー観点に常設
- メタ観測 ($ST が Brain の $Q 変更履歴を観測する — MODEL §5 脚注) は安価で監査価値が高い。スコープ外のまま捨てない

### ロードマップ (推奨順)

1. **RC 成立化**: RuleBrain の band 再設計 + replayEmitted リセット + curator に dip 検出 (or バースト 3s 化) + generator に真値記録 (`scenarioTruth` ログ: phase/ts/magnitude)
2. **決定論化**: generator に rng 注入・仮想クロック対応 (テストからは fake timer で駆動)
3. **E2E ハーネス**: シナリオ実行 → 決定タイミング自動計測 → §10 基準照合 (AR ≤5s / CG ≤10s / RC 真値一致)。rule-brain / testor-adapter のユニットテストもここで足す
4. **replay の表面化**: qProposal.params を尊重 + 区間指定 replay + 結果タイルを SSE で dashboard へ (§12 の「新タイル追加」を実装)
5. 以降は既存 §B–D の順 (レンズ残段 → 参照ゾーン → ClaudeBrain)。レンズ残段着手時は LensResult 構造変化の SnapshotCurator 影響 (§B) を先に設計

---

## 2026-06-11 — 実装結果 (引き継ぎ)

### 完了した項目

**ロードマップ 1: RC 成立化** (commit `cc0e62e`)

- 発見 1 解消: グローバル band `[0.85, 0.95)` を廃止。per-agent dip+recovery 検出に再設計
  - `BRIEF_DIP_FLOOR = 0.40` / `REGRESSION_THRESHOLD = 0.80` の間に一時 dip → 回復で発火
  - ベースライン pass 率 (0.88–0.95) は REGRESSION_THRESHOLD より上 → シナリオ無しで発火しない
  - `agentDipActive: Set<string>` + `agentReplayEmitted: Set<string>` で per-agent 管理
- 発見 2 解消: `SnapshotCurator` に `dip` ShapeTag 追加 (z ≤ −threshold で検出、magnitude = |z|)
  - RC fine-window replay の 2 窓 (mean ≈ 0.10 vs baseline ≈ 0.78) → z ≈ −2.0 → dip tile 生成
- 発見 6 の一部 (真値記録): `ScenarioLogEntry` / `getScenarioLog()` を MockStreamGenerator に追加
  - `burst_start` / `burst_end` の wall-clock ts と注入 passRate を記録
- 発見 4 の一部 (replay 表面化): `broadcastReplay(pkg)` を DashboardServer に追加。`/events/decisions` に `replay_snapshot` イベントを push
- `qProposal.params.window_ms` を index.ts で正しく参照するよう修正 (ハードコード 1000ms を廃止)
- `brain.reset()` を `/demo/start` ハンドラで呼ぶことでシナリオ間の state 汚染を排除
- 新規テスト: `rule-brain.test.ts` (13件) + `snapshot-curator.test.ts` dip 検出 3 件追加

**ロードマップ 2: 決定論化** (commit `cce731b`)

- `seededRng(seed)` を `mock-stream-generator.ts` にエクスポート (mulberry32-variant)
- `MockStreamGeneratorOptions` インターフェース追加: `rng?: () => number` / `sleepFn?: (ms: number) => Promise<void>`
- `MockStreamGenerator` の全 `Math.random()` 呼び出しを `this.rng()` に置換
- `randomBits()` に `this.rng` を渡すよう修正 (bitpos.ts は既に rng 注入口あり)
- AR / CG / RC シナリオの全 `sleep()` 呼び出しを `this.sleepFn()` に置換
- `singleTick(): void` をパブリックメソッドとして追加 (タイマー不要のテスト駆動用)
- 新規テスト: `mock-stream-generator.test.ts` 12 件 (seededRng 特性 / 同シード同列 / instant sleepFn でシナリオ完了)

**ロードマップ 3: E2E ハーネス** (commit `8e62f84`, 前セッション)

- `server/src/e2e-harness.ts`: シナリオ実行 → 決定タイミング自動計測 → §10 基準照合
- AR ≤5s / CG ≤10s / RC 真値一致の pass/fail を自動判定
- 詳細は前セッションの git log を参照

### テスト数の変遷

| 時点 | テスト数 |
|---|---|
| 2026-06-10 机上レビュー時 | 72 件 (Phase 0 機構のみ) |
| E2E ハーネス + rule-brain テスト追加後 | 91 件 |
| 決定論化テスト追加後 | **103 件 (現在、全 pass)** |

### 未完了 / 残課題

**ロードマップ 4: replay の表面化 (一部残)**
- `broadcastReplay` は済み。未対応部分:
  - `RetentionBuffer.replay()` がバッファ全域対象 → `fromTs/toTs` 区間指定が未実装
  - シナリオ真値ログ (`burst_start.ts` / `burst_end.ts`) が取れているのに replay 区間絞り込みに使われていない
  - dashboard UI 側の「粗 vs 細」対比表示が未実装 (SSE は届いているが描画なし)

**ロードマップ B: レンズチェーン残段**
- `server/src/lens.ts` の `applyLens` は `window_ms` のみ実装
- `group_by / downsample / decay / agg_func` は pass-through スタブ
- `group_by` 実装時は `LensResult.windows` 構造変化が `SnapshotCurator` に波及する可能性 → 先に影響範囲を設計してから着手すること

**ロードマップ C: retention 参照ゾーン**
- 鮮度ゾーン (ring buffer 120s) のみ実装済み
- 疎化レイヤーの方針: 鮮度ゾーン (全解像 ring) の上に参照ゾーン (疎化) を後付けする。まず鮮度ゾーンだけ実装する
- 実装未着手

**ロードマップ D: ClaudeBrain**
- `BrainAdapter` interface 確保済み (`server/src/brain-adapter.ts`)
- `BRAIN_MODE=claude` の index.ts 配線が未実装
- 着手前に §12 A/B 実験 (数列のみ vs snapshot package で判断精度比較) を先に行うことを推奨 (ROADMAP §概念評価 参照)

### 発見の解消状況まとめ

| 発見 | 解消 |
|---|---|
| 発見 1 (RC 不成立: band がベースラインと重複) | ✅ per-agent dip+recovery に再設計 |
| 発見 2 (curator が dip を検出できない) | ✅ `dip` ShapeTag 追加 |
| 発見 3 (AR タイミング境界線上) | ✅ E2E ハーネスで実測済み (5 秒以内に収まることを確認) |
| 発見 4 (replay 処理不徹底) | △ broadcastReplay 済み / 区間指定 replay は未 |
| 発見 5 (Phase 1 テスト 0 件) | ✅ 103 件 (rule-brain / mock-stream-generator / snapshot-curator 追加) |
| 発見 6 (決定論性の欠如) | ✅ seededRng + sleepFn injection 実装 |

---

## 2026-06-11 — 実装チェック (検証レビュー、上記引き継ぎの裏取り)

### 確認できたこと

- 103/103 テスト pass を実行して確認
- 発見 1 (RC band) / 2 (dip タグ) / 4 一部 (window_ms 尊重 + broadcastReplay) / 5 / 6 の解消はソースで裏取り済み。
  per-agent dip+recovery 設計・`reset()` の `/demo/start` 配線・rng/sleepFn/timingScale/scenarioLog すべて実在
- 記載誤り 1 点: E2E ハーネスは `server/src/e2e-harness.ts` ではなく **`server/src/e2e-verify.test.ts`**

### 異議 1: 発見 3「✅ 実測済み」は過大主張 → △ に格下げ

- AR テストは adapter window **3s** / brain tick **200ms** / timingScale 0.2 の**緩和構成**で計測している
- 本番配線 (index.ts: window 5s / tick 1000ms) は未計測。本番構成の机上見積は依然 ~5–6s で境界線上
- 計測クロックも scaled onset の 300ms 後に開始 → レイテンシ 0.3s 過小評価
- → 本番パラメータ (or 厳密な相似縮小) で再計測。超過するなら REGRESSION_TICKS / adapter window の調整を実測込みで

### 異議 2: RC の Brain-initiated 経路が E2E 未検証

- e2e-verify の RC テストは RetentionBuffer への直接注入。
  generator → adapter → RuleBrain dip 検出 → replayRequest → replay → curator dip タイル、の**連鎖をどこも通っていない**
- §10「Re-observation must be Brain-initiated, not pre-scripted」の E2E 証明が無い (unit では発火のみ検証)
- scenarioLog の真値 (burst_start/end ts) と curator タイル位置・大きさの**照合も未実施** — 真値ログは取れているのに使われていない
- → sleepFn/rng 注入でフルチェーン 1 本を決定論的に書く。RC は概念の主役なのでここが本丸

### 異議 3: RC dip 検出に較正リスク 2 つ (発見 1 と同類の「ベースラインとの突き合わせ漏れ」)

- **「brief」に時間上限が無い**: AR の 30s 持続 regression (0.70) も dip zone [0.40, 0.80) に滞在
  → 回復時に replayRequest 発火 → AR シナリオで reroute + replay の 2 決定が出る。
  意図的ならその旨を文書化、違うなら dip 持続 tick 上限を追加
- **ベースライン静穏性が統計的に破れる**: agent-B (0.88) は 5s window ~62 events → σ≈0.04
  → P(window rate < 0.80) ≈ 2–3%/tick → 数十秒〜数分のベースライン走行で偽 replayRequest。
  §10「シナリオ間は静か」に抵触。unit テストは固定 0.92 入力なのでこのノイズを観測できない
- → 対策候補: dip 深さ要件 (例 < 0.75) / dip 2-tick 連続要件 / **長時間ベースライン静穏テストの追加 (§10 quiet 基準のテスト化)**

### 次の作業 (推奨順)

1. 異議 3 の較正修正 + ベースライン静穏テスト (seeded rng で決定論的に長時間走らせる)
2. 異議 2 のフルチェーン RC E2E (scenarioLog 真値 ↔ curator タイル照合まで含めて)
3. 異議 1 の本番構成 AR 再計測
4. 既載の残課題: 区間指定 replay (scenarioLog の ts を fromTs/toTs に流用するのが最短) → dashboard UI の粗/細対比描画
5. その後 §B (レンズ残段。着手前に LensResult 構造変化の curator 影響設計) → §C → §D (ClaudeBrain は §12 A/B 実験を先に)

---

## 2026-06-11 — 異議 1–3 解消 (監査フィードバック対応)

### 完了した修正

**異議 3 対応** (commit `447e350`)

- `DIP_REQUIRE_TICKS = 2` / `DIP_MAX_TICKS = 4` を `rule-brain.ts` の `checkRC` に追加
  - シングル tick のノイズ (agent-B σ≈0.04) で replayRequest が発火しなくなった
  - AR 持続 regression (4+ tick で DIP_MAX_TICKS 超過) 後の回復で replayRequest が出なくなった
  - `agentDipTicks: Map<string, number>` フィールド追加、`reset()` でクリア
- 新規テスト 5 件: single-tick guard / 2-tick trigger / DIP_MAX_TICKS boundary / AR overlap / 500-tick binomial baseline quiet
  - baseline quiet: seededRng(2025) + 200 events/tick + 500 tick → 偽 replayRequest 0 件

**異議 2 対応** (commit `6e4a311`)

- `clockFn?: () => number` を `MockStreamGeneratorOptions` と `TestorAdapter` の constructor に追加
  - makeEvent の `ts: Date.now()` → `ts: this.clockFn()`
  - TestorAdapter の snapshot/evict/push も clockFn を使用
- RC フルチェーン E2E テスト追加 (seededRng(42) + virtual clock):
  - 1000 baseline ticks (vt=0–19980) → 100 burst ticks (agent-C passRate=0.20) → 250 recovery ticks
  - Brain tick loop at 1s virtual intervals → replayRequest 発火確認
  - buf.replay + SnapshotCurator → dip tile が burst region に存在
  - dip tile windowMean < 0.60 (injection truth: passRate=0.20)
  - §10「Brain-initiated, not pre-scripted」の連鎖証明完了

**異議 1 対応** (commit `6598c2c`)

- `REGRESSION_TICKS = 3` → `2` に変更 (`rule-brain.ts`)
  - 本番構成 (windowMs=5000ms, tick=1000ms, 50 evt/s) の机上計算:
    regression 4s 後に passRate < 0.80、REGRESSION_TICKS=3 → 7s (§10 超過)、2 → 5s (ちょうど境界)
  - 偽発火リスク: agent baseline 0.88–0.95、σ≈0.028 → P(< 0.80) ≈ P(Z < −5) ≈ 0 (無視できる)
- 本番構成仮想クロック AR テスト追加: seededRng(42) + clockFn + windowMs=5000 + 1s tick → latencyTicks ≤ 5 を確認

### テスト数

| 時点 | テスト数 |
|---|---|
| 2026-06-11 引き継ぎ時点 | 103 件 |
| 異議 3 修正後 | 108 件 |
| 異議 2 修正後 | 109 件 |
| 異議 1 修正後 | **110 件 (現在、全 pass)** |

### 残課題 (更新)

異議 1–3 はすべて解消済み (✅)。残りは以前の未実装リスト:

- ロードマップ 4 残り: RetentionBuffer.replay への fromTs/toTs 区間指定 + dashboard UI 粗/細対比
- §B: applyLens の group_by/downsample/decay/agg_func 実装 (LensResult 構造変化の curator 影響を先に設計)
- §C: retention 参照ゾーン (疎化レイヤー)
- §D: ClaudeBrain (§12 A/B 実験を先に)

---

## 2026-06-11 — 実装チェック 2 回目 (異議 1–3 対応の裏取り)

### 確認できたこと

- 110/110 テスト pass を実走確認
- **異議 2 対応は本物で質が高い**: RC フルチェーン E2E は
  generator → adapter → Brain dip 検出 → replayRequest → `qProposal.params.window_ms` を実際に使用 →
  `buf.replay` → curator dip タイルの位置 (`regionStart` ∈ burst 区間) と平均 (< 0.60) を注入真値と照合。
  仮想クロック (`clockFn` 注入) + seededRng(42) で決定論的。§10「Brain-initiated」の連鎖証明として成立
- 異議 3 の構造対応 (`DIP_REQUIRE_TICKS=2` / `DIP_MAX_TICKS=4`) と AR overlap テスト 5 件、ソース実在
- 異議 1 対応の本番構成仮想クロック AR テストも実在 (latency ちょうど 5s、余裕ゼロだが §10 は満たす)
- `clockFn` 注入は今後の検証全般に効く資産。良い設計判断

### 新たな異議 (1 件、実証済み): 静穏テストの較正がまた甘く、本番構成では §10 静穏基準が破れている

- 500-tick 静穏テストは **N_EVENTS=200/tick (σ≈0.023)** で書かれているが、本番は
  50 evt/s ÷ 4 agents × 5s 窓 ≈ **62 events/agent (σ≈0.041)**。テストは本番より約 1.8 倍甘い
- さらに本番は 1s tick × 5s 窓 = **80% 窓重複** → ノイズ逸脱が複数 tick 滞留しやすく、
  `DIP_REQUIRE_TICKS=2` も `REGRESSION_TICKS=2` も通過しやすい (テストは tick ごと独立サンプルでこれを見ない)
- commit `6598c2c` の「σ≈0.028 → P(Z<−5)≈0」は agent-B に対して誤り: p=0.88, n≈62 → σ≈0.041、
  Z=(0.80−0.88)/0.041≈**−1.94 → ~2.6%/tick**
- **実証** (`server/baseline-quiet-sim.mjs`、本番構成・仮想クロック・600 仮想秒 × 30 シード):
  **9/30 シード (30%) で純ベースライン中に agent-B の偽 rerouteSchema 発火** (うち 8 件は直後に偽 replayRequest も)。
  全件 agent-B (0.88) — σ 分析の予測どおり。発火時刻はすべて t ≤ 47s
- 根本原因: グローバル閾値 0.80 が agent-B の nominal 0.88 と **1.9σ しか離れていない**。
  REGRESSION_TICKS 3→2 (異議 1 対応) はこの FP リスクを悪化させる方向のトレードオフだった。
  tick 数の調整では解けない (latency vs FP の ROC 問題)

### 対策候補 (推奨順)

1. **per-agent ベースライン相対閾値**: Brain が長期 EWMA で agent ごとの baseline を学習し、
   閾値 = baseline − δ (δ≈0.10)。generator 真値を読まずに済み、閾値を $Q[schema] に置けば
   「Brain write surface」(PILOT_DATA §11) の良いデモにもなる。一番筋が良い
2. 判定専用の長い窓 (10s) を別レンズで持つ — ObservationOverlay の使い所だが AR 5s 基準と要調整
3. 安直案: agent-B の nominal を 0.92 に引き上げ (モック仕様変更、PILOT_DATA に波及。逃げ)

### 次の作業 (更新)

1. agent-B 偽発火の解消 (上記 1 推奨) + 静穏テストを**本番イベント数・フルスタック**に差し替え
   (`baseline-quiet-sim.mjs` をそのまま test 化するのが最短。複数シードで)
2. 以降は既存リスト: 区間指定 replay (fromTs/toTs) → dashboard 粗/細対比 UI → §B → §C → §D

 >>メモ
最優先: agent-B 偽発火の解消。 根本原因はグローバル閾値 0.80 が agent-B の定常 0.88 と 1.9σ しか離れていないことで、tick 数調整では解けません。推奨は per-agent ベースライン相対閾値 (Brain が EWMA で baseline を学習し、baseline − 0.10 を閾値に)。閾値を $Q[schema] に置けば「Brain write surface」の良いデモを兼ねられます。修正後、静穏テストは baseline-quiet-sim.mjs をそのまま test 化して本番イベント数・フルスタックで回すのが最短です。
その後は既存の残課題リストどおり: 区間指定 replay (fromTs/toTs) → dashboard の粗/細対比 UI → §B レンズ残段 → §C → §D。

---

## 2026-06-13 — agent-B 偽発火の解消 (per-agent ベースライン相対閾値)

### 完了した修正

**per-agent EWMA ベースライン閾値** (`rule-brain.ts`)

- グローバル閾値 `REGRESSION_THRESHOLD = 0.80` を廃止。agent ごとに healthy pass 率を EWMA 学習し、閾値 = `baseline − BASELINE_DELTA (0.10)`
  - agent-C 0.95→閾値0.85 / agent-B 0.88→閾値0.78。agent-B の窓ノイズ (σ≈0.041) は 0.78 から >2σ → 静穏
  - 「regression」= グローバルな低い棒割れではなく「その agent 自身の平常から 0.10 落ちる」。agent-B の低さは baseline であって regression ではない、という監査の指摘そのものを構造化
- `BASELINE_ALPHA = 0.05` (half-life ≈13 tick の長期記憶)。**閾値を下回る間は baseline を凍結** — regression が自分の baseline を引き下げて検出を無効化するのを防ぐ
- `WARMUP_TICKS = 10`: baseline 確立まで AR/RC は発火しない (cold-start ガード)
- `updateBaselines()` / `thresholdFor()` を追加。AR・RC とも `thresholdFor()` 経由で per-agent 閾値を使用
- **`reset()` は学習済み baseline を消さない**: agent の平常値は scenario をまたぐ長命な知識。消すと `/demo/start` 毎に 10-tick 再 warmup が要り (scenario の baseline 期間より長い)、anomaly 自身で baseline を seed して検出が壊れる。実システムは tick loop がブートから回るので常に warm

**RC dip 上限の調整** (`DIP_MAX_TICKS` 4→7)

- per-agent 閾値で dip zone 上限が 0.80→0.85 に広がり、2s バーストを 5s 窓で見た正当な RC dip が 6 tick に伸びた (旧 0.80 では 3 tick)
- 7 に引き上げて RC バーストを許容。持続 AR regression は回復しないので RC recovery 分岐に到達せず、この上限とは無関係

**静穏テストを本番構成・フルスタック・多シードに差し替え**

- `baseline-quiet-sim.mjs` を `e2e-verify.test.ts` の正式テスト化 (削除済み)
  - generator → adapter → brain フルスタック、windowMs=5000・1s tick (80% 窓重複あり)、本番 50 evt/s、20 シード × 600 仮想秒
  - **旧グローバル 0.80 では 30% のシードで agent-B 偽 rerouteSchema → per-agent 化で 0/20**
- `rule-brain.test.ts` の binomial 静穏テストを n=200→**n=62 (本番イベント数)** に修正。`rerouteSchema`/`replayRequest` 両方 0 を assert
- 既存ユニットテストを per-agent 設計に合わせ書き換え (healthy baseline 確立 → 落とす構造)。`warmup()` ヘルパ追加
- 本番構成 AR / RC フルチェーン E2E は brain を baseline 期間に warmup させるよう修正 (実システムのブート warmup を再現)

### テスト数

| 時点 | テスト数 |
|---|---|
| 異議 1–3 対応後 | 110 件 |
| **本修正後** | **113 件 (全 pass、実タイマーテストも 2 回連続 green)** |

### レビュー基準の遵守 (監査メタ指摘)

- 監査の「較正をテスト都合に合わせる癖」への対策として、静穏性テストは**本番イベント数 (n≈62) + フルスタック + 窓重複**で検証する方針を実装で固定。テストを消さず warmup を正しく足して直した

### 残課題 / 判断ペンディング

- **`$Q[schema]` 昇格**: 現状 per-agent 閾値は Brain 内部 state。`BASELINE_DELTA` を `$Q[schema]` に置くと「Brain write surface」(PILOT_DATA §11) のデモを兼ねられる。次段に保留 (FP 修正を先に確定させるため内部 state で実装)
- **REGRESSION_TICKS=2 のまま**: per-agent 閾値が FP/latency トレードオフを解消したため TICKS を下げ続ける必要は消えた。TICKS=3 復帰は任意のロバスト性調整。latency の精密計測は「snapshot が未来イベントを含む」既存テスト癖で曇るため未実施 (本筋ではない)
- 以降は既存リスト: 区間指定 replay (fromTs/toTs) → dashboard 粗/細対比 UI → §B → §C → §D

---

## Field findings — 実データ適用からの core 還元 (2026-06-15)

**非公開の姉妹プロジェクト** (以下「実データ派生」) が灯台機構を**初めて実ストリーム
(暗号資産取引所の public WebSocket、BTC/JPY 約定) に適用**した。mock (定常 50 evt/s) では
原理的に出なかった知見。core/skin を分けて記録する。出所の設計文書・ADR は非公開なので、
ここには**還元された結論のみ**を写す。

### A. core 機構/モデルに還すべき (本命)

1. **「静寂」と「盲目」は別物 — transport liveness を一級入力に** *(MODEL.md「Lighthouse, restated」に第3軸として追記済み)*
   - mock では「イベント不在 = 未テスト」で済んだが、実ストリームでは不在に2種 (世界が静か=正常 / transport 断=盲目)。CG が event flow だけ見ると平常の静けさを盲目と誤認し**偽発火ストーム** (実 BTC/JPY は 10–90s 約定が来ない)。
   - 解: gap 判定に transport liveness を別信号として配線し `connected===false` のみ盲目とみなす。実データ派生は `GapStats.connected` で実装。
   - core 影響: 看板比喩「世界が変わった vs 観測を変えた」に第3軸「世界が静か vs 観測者が聾」が加わる。

2. **疎・バーストなストリームで wall-clock 窓が壊れる — count ベース窓を lens 段に**
   - 固定 `window_ms` 窓はイベント数が窓ごとに乱高下し、低カウント窓の集計 (std=0・不安定 mean) が下流を汚す。
   - core 影響: lens チェーン (§137 group_by→window→downsample→decay→agg) の **window 段に「直近K件」窓の変種**を追加検討。`WindowStat` は count を持つが「統計的に信頼できない窓」を下流へ伝える手段がない。

3. **クロック方針を明示せよ — ts≤now 上限と受信クロック**
   - 既知 artifact「snapshot が未来イベントを含む」(testor-adapter は下限のみ) が実データで顕在化。取引所 ts は秒解像度で歪むため実データ派生は**受信クロック stamp + ts≤now 上限**で対処。
   - core 影響: adapter/applyLens にクロック方針を明文化し `ts≤now` 上限を core 既定にする。「future events in snapshot」は core で直す案件と確定。

### B. パターン強化 (RuleBrain は skin だが baseline 機構は再利用資産)

4. **baseline 更新に「観測の有効性ゲート」が要る (warmup だけでは不足)**
   - per-agent EWMA baseline が実データで**ゼロ崩壊**: 空窓の std=0 が流入し続け閾値が潰れ偽発火。warmup は tick 数を数えるだけで観測の有効性を見ない。
   - 解: baseline updater に `count >= N` 等の有効性ゲートを warmup と直交に追加。

5. **相対閾値には必ず床 (floor/clamp) を — 閾値形は観測量の測度空間で決まる**
   - 有界量 (pass率 [0,1]) は加法 `baseline−δ`、非有界・スケール変動量 (ボラ) は乗法が自然だが**baseline→0 で乗法バンドは潰れる**。
   - 指針: 観測量の測度空間で閾値形を選び、相対閾値には絶対フロアを付ける。

### C. mock 設計の教訓

6. **mock は値分布だけでなく密度分布もモデルせよ**
   - PILOT_DATA.md は値分布・注入真値は規定したがベースラインは定常 50 evt/s。現実より密で定常な known-truth mock は密度由来バグ (上 1・2・4) を隠す。mock-first 規律自体は機能した (配線バグは出ず) が、忠実度の次元が一つ足りなかった。

---

## 2026-07-03 — 本体ロードマップ再編 (工程 L1–L5)

**背景**: 実データ派生が「一適用プロジェクト」に移行し、本体固有の前進が止まっていた。
散在していた残課題 (2026-06-11 残課題 / 06-13 ペンディング / 06-15 field findings) を工程に統合。
**主軸**: 灯台のテーゼは「観測層 + Brain 制御」の 2 本柱。観測層は実データ派生で実証済み。
**Brain が観測を操作する側 (ClaudeBrain) が唯一の未証明の核心** — これを本丸に据える。

### L1. 足場固め — field findings の core 還元 (小粒・先行)

ClaudeBrain が読む snapshot の歪みを先に除く。06-15 findings A2/A3/B4/B5 の実装化:

1. **クロック方針 (A3)**: testor-adapter に `ts<=now` 上限 (受信クロック stamp)。既知 artifact「snapshot が未来イベントを含む」を解消 — AR latency 計測の曇りも取れる
2. **窓の有効性 (A2)**: `WindowStat` に「統計的に信頼できない窓」の伝搬手段 (count ゲート or valid フラグ)。lens window 段に「直近K件」count 窓の変種を追加
3. **baseline 有効性ゲート + 床 (B4/B5)**: rule-brain の EWMA updater に `count >= N` ゲート (warmup と直交)、相対閾値に絶対フロア
- 完了基準: 既存 113 テスト + 各項目のユニットテスト green。mock (定常密度) では顕在化しない項目は疎密度 mock 変種で再現テストを書く (06-15 finding 6 の適用)

### L2. Brain write surface + replay 表面化 — ClaudeBrain が握るレバーを完成させる

1. **`$Q[schema]` 昇格** (06-13 ペンディング): `BASELINE_DELTA` を Brain 内部 state から $Q[schema] へ。「Brain が観測パラメータを書く」面のデモ (PILOT_DATA §11)
2. **区間指定 replay**: `RetentionBuffer.replay(fromTs/toTs)`。シナリオ真値ログ (`burst_start/end.ts`) を区間絞り込みに接続
3. **dashboard 粗/細対比 UI**: SSE は届いているので描画のみ (§12「新タイル追加」)
- 完了基準: Brain 決定 → $Q 書込 → 観測再構成の一巡がテストで固定される

### L3. ClaudeBrain (本丸)

1. **前段: §12 A/B 実験** — 同一シナリオを「生の数列のみ」vs「snapshot package (タイル陳列)」で LLM に判断させ精度比較。snapshot curator の設計仮説 (静止陳列で十分) をここで検証
2. **`BRAIN_MODE=claude` 配線**: `ClaudeBrain implements BrainAdapter`。決定は log-only から開始 (RuleBrain 併走・shadow 比較)
3. 成功基準: (a) AR/CG/RC の 3 シナリオで §10 基準内の決定を RuleBrain と同等に出す (b) **LLM 出力起点の $Q 操作** (replay 起動 or window 変更) が少なくとも 1 系統動く — ここが RuleBrain では原理的に示せない核心
- 注: L1/L2 が前提。歪んだ snapshot と不完全なレバーで LLM を評価すると機構バグと判断品質が混線する (Phase 0/1 分離と同じ理由)

### L4. レンズチェーン残段

- `applyLens` の group_by → downsample → decay → agg_func。**group_by 着手前に `LensResult.windows` 構造変化の SnapshotCurator 影響を設計** (06-11 残課題の警告どおり)
- group_by の実利 (L2 チェックで実測): 本番配線の RetentionBuffer は全 4 agent を混合保持するため、agent-C の 0.20 バーストが replay では (3×0.92+0.20)/4 ≈ 0.74 に薄まり z ≈ −1.7 で dip 閾値 (2.0σ) に届かず、ライブの replay タイルに dip が出ない (E2E は per-agent バッファ注入で回避している)。`group_by: ["agentId"]` がこれを解消する
- L3 の後に置く理由: ClaudeBrain MVP は window_ms + replay で成立する。残段は「レバーの追加」であり本丸の前提ではない

### L5. retention 参照ゾーン (疎化)

- 鮮度ゾーン (ring 120s) の上に疎化レイヤー。疎化は後付けの層として設計する (鮮度ゾーンの実装を先に確定させる)
- 長期稼働 (実データ派生型 24/7) で初めて効く層なので最後

### 常設: 実データ派生 → core 還元フィルタ (advisor プロセス)

- 実データ派生の作業が灯台の実証に数えられる基準: **(a) 観測機構そのものを行使/変更する、または (b) ドメイン非依存の知見を生む**。実データ派生のレビュー毎にこのフィルタで還元有無を判定し、該当分のみ本ファイル Field findings へ追記
- 直近の注目: **mention:v1 (非公開 ADR)** — 非構造テキストへの皮貼り。実装されたら第 3 の実証としてレビュー

---

## 2026-07-03 — L1 完了 (足場固め)

**完了した修正** (テスト 113→121 件、全 green):

1. **クロック方針 (A3)**: `testor-adapter.ts` の `snapshot()` window フィルタに `e.ts <= now` 上限を追加 (既存の下限 `e.ts >= now - windowMs` と併用)。受信クロックより未来の ts を持つイベント (skew/replay 由来) がスナップショットから除外される。テスト: `testor-adapter.test.ts` (新規ファイル、3 件)
2. **窓の有効性 (A2)**: `lens.ts` の `WindowStat` に `valid: boolean` を追加 (`count >= MIN_VALID_COUNT=3`)。`snapshot-curator.ts` の `computeGlobalStats` / spike・dip 検出 / baseline タイル選出が invalid 窓を除外 (全窓 invalid の場合は全窓にフォールバック)。テスト: `lens.test.ts` +2件、`snapshot-curator.test.ts` +1件
3. **baseline 有効性ゲート + 床 (B4/B5)**: `rule-brain.ts` の `updateBaselines` に `eventCount < MIN_OBS_COUNT=3` のティックをスキップするゲートを追加 (warmup カウントとも直交 — 薄い窓は obsCount も進めない)。`thresholdFor` に `THRESHOLD_FLOOR=0` の下限クランプを追加。テスト: `rule-brain.test.ts` +2件

**設計判断の記録**:
- MIN_VALID_COUNT (lens) と MIN_OBS_COUNT (rule-brain) は同値 (3) だが別定数のまま — 観測層 (レンズ) とドメイン層 (Brain) の責務境界を保つため、意図的に共有していない
- THRESHOLD_FLOOR=0 は pass率が有界 [0,1] という観測量の測度空間から導出 (B5 の「測度空間で閾値形を選ぶ」を適用)。baseline が 0 近傍まで落ちた場合、閾値は負にならず単に発火しなくなる (床の役割)
- L1 の 3 項目は mock (定常密度) では顕在化しない不具合だったため、テストは意図的に薄い窓・未来イベントを注入する構成にした (06-15 finding 6 の適用)

**残課題**: なし (L1 完了)。次は L2 (`$Q[schema]` 昇格・区間指定 replay・粗/細対比 UI)。

---

## 2026-07-03 — L2 完了 (Brain write surface + replay 表面化)

**完了した修正** (テスト 121→124 件、全 green):

1. **`$Q[schema]` 昇格**: `q-registry.ts` の `QSchemaParams` に `baseline_delta?: number` を追加。`rule-brain.ts` に `RuleBrain(registry?: QRegistry)` を追加し、`updateBaselines`/`thresholdFor` は `registry.getSchema("test_result:v1").baseline_delta` を読み、registry 未指定時のみ従来の `BASELINE_DELTA=0.10` 定数にフォールバック（テスト単体呼び出しの後方互換を維持）。`index.ts` は起動時に `registry.set("schema:test_result:v1", { baseline_delta: 0.10 })` し `new RuleBrain(registry)` で配線。書込面のデモとして `dashboard.ts` に `GET /control/baseline-delta?value=N` を追加し、`registry.set` を叩く。dashboard UI (`index.html`/`app.js`) にも入力欄+ボタンを追加。テスト: `rule-brain.test.ts` +2件（レジストリ経由の値がデフォルトを上書きすること、再起動なしのライブ書込で閾値が即座に変わること）
2. **区間指定 replay**: `RuleBrain` の RC 検知 (`checkRC`) に `agentDipStartTs: Map<agentId, ts>` を追加し、dip zone に最初に入ったティックの `ts` を記録。回復ティックで `replayRequest` の `qProposal.params` に `fromTs = dipStartTs - REPLAY_PADDING_MS`, `toTs = recoveryTs + REPLAY_PADDING_MS` (`REPLAY_PADDING_MS=5000` = 粗窓幅と同じ) を載せる。`index.ts` は `buffer.replay({ window_ms }, fromTs, toTs)` で区間を渡すよう変更（`RetentionBuffer.replay` 自体は fromTs/toTs 引数を既に持っていた — 呼び出し側の未配線が残課題だった）。テスト: `rule-brain.test.ts` +1件（fromTs/toTs が観測した dip 区間をパディング込みで正しく包含すること）
3. **dashboard 粗/細対比 UI**: `panel-snapshot` を2カラム化（`coarse (live)` / `fine (last RC replay)`）。`app.js` の decisions SSE ハンドラで `type === "replay_snapshot"` を判別し `renderReplayTiles` へ分岐（従来は `replay_snapshot` イベントが `renderDecisions` に誤って渡り黙って無視されていた）。tile 描画ロジックは `tileHtml(t)` に共通化。UI テストは無し（ブラウザ手動確認は未実施 — 次回起動時に確認予定）

**設計判断の記録**:
- `baseline_delta` の書込は「誰が」書くかを固定しない設計にした。デモは operator 手動 (`/control/baseline-delta`) だが、将来 ClaudeBrain がここに同じ経路で書けば L3 の「Brain 決定 → $Q 書込」がそのまま成立する。RuleBrain 側は書込元を区別しない
- `REPLAY_PADDING_MS` は既存の粗窓幅 (5000ms, `testor-adapter.ts` の `windowMs`) と同値を採用。dip 検知/回復検知そのものが粗窓の遅延を継承しているため、粗窓幅ぶん両側にパディングすれば実際のバースト境界を切り落とさない理屈（`rule-brain.ts` コメント参照）
- `RetentionBuffer.replay(lens, fromTs, toTs)` は Step 2 の時点で既に区間引数を持っていた。「区間指定 replay 未実装」の実体は呼び出し側 (`index.ts`) が常に全域を渡していたことだった — API 設計は先行していて配線だけが遅れていたパターン

**残課題**: UI のブラウザ実地確認 (`npm run dev` → dashboard で RC シナリオを流し、fine 側タイルが表示されること)。次は L3 (ClaudeBrain 本丸)。

---

## 2026-07-25 — 外部潮流評価: "loop engineering" / "graph engineering" と灯台モデルの位置

流行中の 2 記事 (X 上の long-form) をユーザ依頼で評価。結論: **ロードマップ変更なし。L3 (ClaudeBrain) の優先度はむしろ裏付けられた**。判断根拠のみ記録する。

### 評価要旨

- **Loop engineering** = 検証ゲート付き反復 (Plan→Do→Verify→Iterate + stop condition + maker-checker)。2024–25 の agentic coding 実践の再パッケージで新規性は低いが、「cost per accepted result」「silent failure」「comprehension debt」の急所指摘は正しい
- **Graph engineering** = 真のデータ依存だけをエッジにして fan-out/layered fan-in。実体は MapReduce/DAG スケジューリングの再発明。「1,000 agents」は誇大 (例は並列バッチ処理)。持ち帰る価値は「"and then" を無条件に依存にするな」の一点のみ

### 灯台モデルとの関係 (対立ではなくレイヤー差)

両者とも **ループ内・単発・二値** の検証しか持たず、**ループ横断・時系列・分布** は原理的に見えない。具体的な盲点 → 灯台機能の対応:

| 流行側の盲点 | 灯台の対応機構 |
|---|---|
| ドリフト (毎回ゲート緑のまま pass 率が滑落) | AR シナリオ / per-agent baseline |
| retry-until-pass による flaky マスキング | ストリーム全試行観測 |
| silent node failure (件数チェック止まり) | silence-vs-blindness finding (06-15 §A) |
| false independence (共有リソースの隠れエッジ) | 実行中観測でのみ露見 |
| context collapse → 手配線バッチ要約 | レンズチェーンの動的版 ($Q[observe]) |

グラフは実行前に形が確定し走行中に変更不可。DCP は走っているストリームに割り込める (reroute / $Q 書換 / 遡及再観測)。**対抗馬ではなく、その上に被さる実行時観測・制御層**。

### 唯一の本物のリスク (時間軸)

両記事の世界観は「ワークフローは一発実行で完結」(ループはゲート通過で停止、グラフは consolidate で終わり)。業界が単発 DAG の手工芸で長く安定するなら常時流観測は早すぎる装備になる。ただし単発実行も CI 的に反復されれば実行履歴はストリームに戻る (test_result:v1 の agentId をループ/ノード ID と読み替えるだけで載る — ドメイン皮替えの範囲、[[project_domain_layering]] と同型)。

### 判断

- 方向転換なし。流行は「大量並列ノード + 弱い検証 + 沈黙する失敗」という観測需要を増やす側で、L3 の動機を強化する
- 将来 L3 設計時の含意 1 つ: ClaudeBrain のデモシナリオは「エージェント」を「並列ループ/グラフノード」と読み替えても成立するよう、agentId の意味論をドメイン層に閉じたままにする (既存方針の再確認、コア変更不要)

---

## 2026-07-25 — L2 残課題クリア (ブラウザ実地確認) + 新 finding: 粗窓 dip タイルの遅延発火

`npm run dev` → 実ブラウザ + SSE 生キャプチャで RC を実走。**L2 の残課題 (UI 実地確認) は解消**。同時に机上では見えなかった問題を 1 件発見した。

### 確認できたこと (L2 の主張は live で成立)

RC 実走 (baseline 50 ev/s、5s lead-in → 2s burst → 回復) の decisions チャネル実測:

1. `rerouteSchema` — burst 中に発火 (`agent-C pass rate 56.8% < threshold 85.2% for 2 ticks`)
2. `replayRequest` — 回復ティックで発火。`params: {window_ms:1000, fromTs, toTs}` で**区間指定が実際に載っている** (L2-2 の配線が live で動作)
3. `replay_snapshot` — 細窓再観測が `dip` タイルを返す: **mean 0.653 vs baseline 0.894、2.48σ、count 36**

静的配信 (`/`, `/app.js`) と `replay_snapshot` → `renderReplayTiles` の分岐も実配信で確認。粗/細 2 カラムは両方描画される。

### 新 finding: 粗窓の dip タイルが 24–38 秒遅れて発火し、閾値付近で明滅する

burst 進行中 (agent-C 56.8%) の粗窓タイルは `[baseline]` のみ = **RC の前提「粗窓では見えない」は成立**。ところが agent-C が 97% に回復した**後**、burst から 24–38 秒遅れて粗窓側に `dip 2.0–2.3σ` が出続ける。タイルが指す窓は burst 時刻 (`t=23:11:40`) で、対象は正しい。

- 遅延の機序: 静穏窓が蓄積すると観測窓集合の **σ が縮む** → 過去の burst 窓が事後的に閾値を越え直す。粗窓の dip 判定は "now" にアンカーされていない
- 明滅: 2.0σ 境界上を往復 (2.03 → 出る / 1.9x → 消える) するため、タイルが点いたり消えたりする
- **実体の乖離が本質**: 粗窓の dip は `mean 0.895 vs baseline 0.920` = 実差 **0.025** (count 342)。細窓 replay は `0.653 vs 0.894` = 実差 **0.24** (count 36)。**約 10 倍違う効果量が、どちらも「2σ 台の dip」として同じ見た目のタイルになる**

→ z 正規化のみで effect size を持たないタイルは、希釈された残響と本物のバーストを等価に見せる。「世界が変わった vs 観測を変えた」を分離する UI の主張が、ここで濁る。

**対策候補** (⚠ 以下 3 案は 2026-07-25 の設計調査で **棄却**。下の「§参照レンズ設計」を正とする):
- ~~タイルに effect size を magnitude と併記し、σ だけで序列を作らない~~ → 併記ではなく**分母そのものが誤り**だった
- ~~dip 判定に「窓の鮮度」条件を入れる~~ → 鮮度は症状。原因は参照集合が未宣言なこと
- ~~閾値付近の明滅はヒステリシス (出す 2.0σ / 消す 1.7σ) で抑える~~ → 対症療法。再現性を回復しない

### 既存の記述との不一致 (要修正の可能性)

L4 の動機として記録していた「本番配線の混合バッファでは agent-C バーストが `(3×0.92+0.20)/4 ≈ 0.74` に薄まり **z ≈ −1.7 で 2.0σ に届かず、live の replay タイルに dip が出ない**」は、**今回の実走では再現しなかった** — 細窓 replay の dip は 2.48σ で出た (mean 0.653 は予測 0.74 より低い)。

- 希釈そのものは確認済み (0.20 → 粗窓 0.895 / 細窓 0.653)。**機序の記述は正しい**
- 誤っていたのは結論部分: 「閾値に届かない」ではなく **「閾値をまたぐ縁にいて、run 次第で出たり出なかったりする」** が実態
- 断続的な検出は、一貫して出ないことより**悪い**性質 (再現しないバグとして扱われる)。したがって L4 `group_by: ["agentId"]` の動機は弱まるどころか強化される
- 外部の知見共有先へ訂正版を投稿済み (2026-07-25)。訂正内容は上記 3 点 (境界上の断続検出 / effect size 欠落 / σ 収縮による事後発火) + 「per-source 注入テストでは検出できない」

### 副産物: 起動・実地検証をスキル化

`.claude/skills/run-lighthouse/SKILL.md` を新規作成。`npm run dev` → 静的配信スモーク →
SSE 両チャネルを background curl でキャプチャ → シナリオ発火 → node で解析、という今回の手順を収録。
併せて環境の落とし穴 (chromium-cli/Playwright ブラウザ未導入のため `npx playwright` は失敗する。
実ブラウザは `Start-Process`) と、§上記の既知ノイズ (粗窓 dip の遅延発火・細窓 dip の run 依存) を
「バグと間違えるな」として明記。
---

## 2026-07-25 — 参照レンズ設計 (L4 前段。コード調査済み・未実装)

上記 finding (粗窓 dip の遅延発火 / effect size 欠落 / 細窓 dip が閾値の縁) への設計解。
**3 つの症状は 1 つの原因**に帰着する、というのが本節の主張。方針として「純粋概念を優先し、
概念としての例外措置を避ける」(user 指示) を採る。

### 原因: 参照集合が $Q に宣言されていない (隠れレンズ)

`window` / `group_by` / `decay` は `$Q[observe]` で明示されているのに、**baseline と σ を推定する
参照窓の集合だけが SnapshotCurator の内部で勝手に育っている**。curator は宣言されていない
2 本目のレンズを暗黙に適用していた。結果:

- **再現不能**: 同じセグメントを同じ `$Q` で replay しても、参照集合が違えば違うタイルが出る。
  Step 2 の「注入真値と照合する」という replay 正当性検証の根幹が崩れる
- **中心主張の自壊**: σ 収縮による事後発火は「世界は変わっていないのに、観測 (蓄積された参照集合) が
  変わったせいでタイルが出た」現象。灯台が分離すると謳っている当のものを、検出器自身が混同している

### 概念: 検出は単項ではなく二項演算

> **タイルは窓の属性ではなく、2 つのレンズ出力の間の関係である。**

基準を計算する行為は保持データを集計する行為そのもの = **それ自体がレンズ適用**。したがって
参照は「設定値」ではなく**観測と同じ型のレンズ出力**であり、新概念は 1 つも要らない。

```
検出 = (観測レンズ出力, 参照レンズ出力, 比較演算子)
```

- レンズは単項 (`segment → observation`)、検出は二項 (`observation × observation → tiles`)。
  比較を lens chain の 1 段に押し込むのは無理筋なので、2 概念に分けて保つ方が正直
- **「世界が変わった vs 観測を変えた」が演算として判定可能になる**: 参照を固定してタイルが変われば
  世界が変わった。参照を変えてタイルが変わったなら観測を変えた。現状は参照が勝手に漂うので原理的に区別できない

### 調査結果 1: `count` は全経路にある。無いのは**分散**

- [`lens.ts:41-51`](../../server/src/lens.ts) `WindowStat = {windowStart, windowEnd, count, mean, valid}`。
  `count` は `applyLens` の全経路で必ず設定される (テストヘルパも既定 10)。ここは問題なし
- **二次モーメントが無い** → 比較演算子が標準誤差を自力で導けない
- **前回案 (`σ_min = sqrt(p(1-p)/n)` の床) は棄却**。恣意的な clamp であるだけでなく、
  [`index.ts:59`](../../server/src/index.ts) の値域は `pass=1 / flaky=0.5 / fail=0` の **{0, 0.5, 1} で
  ベルヌーイではない**ため、二項の式は単純に誤り。分布族を仮定した時点で負けている
- **正しい形**: `WindowStat` に二次モーメント (平方和) を持たせ、**分布族を仮定せず経験分散から SE を導く**。
  `applyLens` の flush に平方和を足すだけの純加算的変更。値が 0/1 のときは二項が**特殊ケースとして自動的に落ちてくる**

### 調査結果 2: 継ぎ目は 1 箇所。`compareLens` が参照レンズの原型だった

- 癒着は軽い。**すべて [`snapshot-curator.ts:172`](../../server/src/snapshot-curator.ts) の
  `computeGlobalStats(windows)` 1 箇所**を通り、そこから spike/dip 判定 (184行)、`detectSteps` (209行)、
  `pickBaselineWindow` (239行) に配られる
- **自己参照を確認**: 各窓は自分自身を含む統計と比較されている。異常窓が自分の baseline を汚す
- **σ 収縮を確認**: `computeGlobalStats` の stdDev は窓平均の散らばりそのもので、何も下支えしていない
- **`CurationOptions.compareLens?: LensResult` が既に存在する** (130行)。2 本目の LensResult を受け取る
  型と配線は**すでにある**が、divergence 検出専用の特殊入力として使われているだけ。
  → これを**参照レンズそのものに昇格**させれば、divergence は「比較演算子の一種」に格下げされ、
  **特殊ケースが一般概念に吸収されて消える**。新概念の追加ではなく、既存の歪んだ概念の是正になる

### 調査結果 3: テスト被害は 124 件中 4 件

- curate に触るのは `snapshot-curator.test.ts` 18 件 + `e2e-verify.test.ts` 1 件 = 19 件
- そのうち**暗黙の参照集合そのものを固定しているのは 4 件**: `deepEqual(globalStats, {0,0,0})` (45行) /
  mean・stdDev 厳密値 (57-59行) / invalid 窓が統計から除外されること (77-78行) / e2e 1 件 (要精査)
- 残り 15 件は**形の検証** (spike が出る・gap 境界・step 検出・タイル上限・並び順) なので、
  同じ合成データで検出が成立する限り影響を受けない
- 77-78 行のテストは**例外措置を固定しているテスト**。SE ベースにすれば `valid` ゲート (L1-2) は
  不要になる (n=1 は SE が巨大で閾値に届きようがない) ため、「除外される」→「統計には入るが発火しない」に
  書き換わる。**例外が概念に吸収されて消える** = 抽象化が正しい方向を向いている兆候

### 追加で判明した実害: `maxTiles` 追い出し

[`snapshot-curator.ts:253-262`](../../server/src/snapshot-curator.ts) はタイルを **z 降順にソートしてから
`maxTiles=12` で切り捨てる**。effect size 欠落は見た目の問題にとどまらず、**幻影タイルが本物のタイルを
追い出す**。今回の実走では上限未達だったが、シナリオが重なれば選抜が壊れる。

### 設計案 (実装単位、規模順)

1. **`WindowStat` に二次モーメント追加** — `applyLens` の flush に平方和。純加算、既存挙動不変
2. **`curate` を二項演算化** — `curate(observation, reference = observation)`。
   `computeGlobalStats` を「参照レンズ出力から基準統計を作る」関数に置き換え、比較演算子は
   両出力の `count` と分散から SE を導く。`compareLens` は参照レンズに統合
3. **`valid` ゲートの撤去** — SE が役割を吸収。`MIN_VALID_COUNT` と関連分岐が消える
4. **テスト 4 件の書き換え** — 3 件は新しい基準統計の assert、1 件は「入るが発火しない」へ
5. **live 配線で参照を明示** — `index.ts` / `dashboard.ts` が参照レンズを宣言して渡す。
   ここで初めて live タイルが再現可能になる

### 判断が要る点 (1 つだけ)

参照レンズを**必須にするか、省略時 self にするか**。純粋主義なら必須。
**推奨は `curate(observation, reference = observation)` = シグネチャに明示した上での自己参照デフォルト**。
理由: 「自分自身と比べる」も宣言として正当な参照であり、問題は**ヘルパ関数の中に隠れていたこと**だった。
これなら移行は完全に加算的で 19 件は通ったまま、live 側で明示的な参照を渡せばそこから再現可能になる。

### 順序への影響

**比較演算子 (本節) を先、`group_by` (L4) を後**。理由は、比較演算子の SE 導出は「窓が単一分布からの標本」を
前提にし、4 エージェント混合は過分散でこの前提を破るため — つまり `group_by` は精度改善のオプションではなく
**比較演算子を正直にするための前提条件**として概念から導出される (従来は「実測でこう薄まったから」という
経験的主張だった)。逆順にすると比較器を直した時点で group_by 側の較正をやり直すことになる。

## 2026-07-25 — 参照レンズ設計 実装完了

上記設計の実装単位 1-5 をすべて実装。判断点は推奨どおり `curate(observation, reference = observation)` を採用。

### 変更点

- **`lens.ts`**: `WindowStat` に `sumSq` (窓内の二乗和) を追加。`applyLens` の flush で純加算するだけ
  (既存フィールドは無変更)。分布族を仮定しない経験分散の元になる
- **`snapshot-curator.ts`**: `curate(result)` → `curate(observation, reference = observation)` に変更。
  - `computeGlobalStats` (窓平均の散らばり) を `poolStats` (全事象を count 重み付けでプールし
    Bessel 補正分散を出す関数) に置換。`CurationOptions.compareLens` は削除、`reference` 引数に統合
  - spike/dip の SE は **参照分散のみ**から導く: `se = sqrt(var_ref × (1/n_w + 1/n_ref))`。
    帰無仮説が「この窓の事象は参照母集団から引かれた」である以上、物差しは参照側にある。
    (初版は Welch 型で観測窓自身の分散を使っていた。**バグ。下の「自己レビュー」節を参照**)
  - divergence は `reference !== observation` (オブジェクト同一性) の時だけ走る比較演算子の一種に格下げ
- **`index.ts`**: RC の `replayRequest` 実行時、参照レンズを明示的に宣言。
  `fromTs/toTs` で指定された区間と**同じ長さの直前区間**を同じ window_ms で replay し、それを reference として渡す。
  境界指定 replay の入力 (fromTs/toTs) だけから決定的に導出されるため、蓄積で漂わない
- ライブ coarse view (`dashboard.ts`) は自己参照のまま (意図的、判断点の推奨どおり)

### テスト

124→132件。書き換え 2 件 (mean/stdDev 厳密値・低カウント外れ窓の扱い)、新規 8 件
(固定参照で z が漂わない / 自己参照デフォルト同値性 / 比較器健全性 3 件 / 盲目検出 3 件)。他 122 件は無変更で通過。

---

## 2026-07-25 — 自己レビューで実装バグ 2 件を検出・修正

「実装が済んだ、チェックしろ」を受けた自己レビュー。**上の初版実装には重大バグが 2 件あった**。
初版の実地確認で replay tile が dip ではなく spike になった件を、SKILL.md の「既知のノイズ (混合ソース希釈)」
として片付けたが、**これは誤った帰属だった**。実際には自分が入れたバグの直接の結果だった。
症状を既知の弱点に帰属させる前に数値で再現させること — この教訓自体が本節の主眼。

### バグ 1: 観測窓自身の分散を分母に使った (Welch 型の誤用)

**症状**: 健全な全 pass 窓が、窓サイズによらず**常に z=6.57 の "spike"** として発火する。

**機序**: 有界データ (pass率) では窓内分散は平均の関数。平均が極端な窓は必然的に分散がほぼ 0 になる。
つまり `var_w` は分子 `|mean_w − mean_ref|` と機械的に逆相関し、**分子が最大のとき分母が最小になる**。
サンプリングノイズではなく、式に埋め込まれた定数の誤警報。L1 が防いでいた
「count=1 は std=0 なので "完璧に安定した spike" に見える」という病理を、連続形で再導入していた。

**なぜ概念的にも誤りか**: 帰無仮説は「この窓の事象は参照母集団から引かれたか」である。
物差しは参照側にしかない。観測自身の散らばりで観測を裁くのは**残留した自己参照** — 参照レンズ設計が
消そうとしていたもの、そのもの。Welch は「独立した 2 母集団は違うか」を問う道具で、ここでの問いではない。

**修正**: `se = sqrt(var_ref × (1/n_w + 1/n_ref))`。分散は 1 つだけになり式も短くなった。
`1/n_ref` 項が参照自身の推定不確かさを担うので、短い参照は自動的に誤差棒が広がる。

**実測 (健全ストリーム 300 窓 / RC バースト 20 試行)**:

| | 初版 (Welch) | 修正後 |
|---|---|---|
| 健全窓の誤検出 | 31 | 10 (2σ 閾値の理論値 ~5% 相当。較正が取れている) |
| バースト時の偽 spike | 30 | **0** |
| バースト検出 (dip) | 20/20 | 20/20 |

**実走再確認**: RC で `dip 3.04σ / 3.30σ` がバースト位置に出て、偽 spike は消えた。
初版実走の `spike 3.31σ` は本バグだった。

### バグ 2: 参照が使えない時、盲目が沈黙と区別できない

**症状**: 参照区間が retention から外れて空になると、`poolStats` が分散 `NaN` → 全比較が false →
**タイル 0 件**。健全な静穏と全く同じ出力になる。しかも `globalStats.mean` は 0 を報告する (嘘)。

本プロジェクトが明示的に追跡している silence-vs-blindness (commit 47df2f8) そのものの失敗形態が、
検出器の内部に発生していた。

**修正**: `SnapshotPackage.referenceUsable: boolean` を追加。
`index.ts` は false の時に警告を出す。gap タイルは構造的なので抑制対象外。

### 低カウント窓の扱い — 設計節の主張を訂正

設計節は「SE が `valid`/`MIN_VALID_COUNT` の役割を完全に吸収する」と書いたが、**これは言い過ぎだった**。
正確には:

- **分散インフレの病理は消える** — これは SE が真に解決した部分
- **小標本での正規近似の妥当性は消えない**。修正後の式でも n=1 の全 fail 窓は z=−4.43 で発火する。
  z 検定は正規近似の道具であり、有効な標本数の下限を持つのは**式の定義域**であって例外措置ではない

よって `MIN_VALID_COUNT` を「比較器の定義域」として復活させた。ただし**旧設計とは適用箇所が違う**:
旧: 窓を**母集団から除外**しつつ発火も抑制 (二役)。新: 窓は参照に事象を寄与し続け、**採点だけができない** (一役)。
均一に適用される前提条件であって、特定ケースの迂回ではない。

### 残課題

- 定量確認: 粗窓 dip の遅延発火が実際に解消したか、before/after で σ の時間発展を比較する
- `pickBaselineWindow` はまだ `w.valid` を見ている (baseline タイル選出のみ。採点には影響しない)
- L4 group_by: 順序どおり次段。比較演算子が単一分布前提を置くようになった今、
  4 エージェント混合の過分散はこの前提を破る、という動機は変わらず有効。
  なお修正後の実走でもバースト窓の実測は 0.79〜0.80 (agent-C 単独なら 0.20) で、
  **希釈の実測値そのものは設計節の主張どおり**

---

## 2026-07-28 — L3 前段: §12 A/B 実験の fixture 第一弾 (RC)

L3 (ClaudeBrain 本丸) は L1/L2 完了で前提が揃った。本丸着手前に §12 の設計仮説
(「LLM は数値列よりタイル陳列の方が判断が良い」) 自体を検証する A/B 実験が前段として要る
(PILOT_DATA.md §12 "Validation hook")。焦らず着手できる小粒から: 実験の**土台**
(fixture 生成) をまず作った。LLM 呼び出し自体はまだ配線していない。

**設計**: 同一の `LensResult` を素通しし、提示形式だけを変数にする。データが変数に
混ざると比較が汚れるため。`server/src/ab-fixture.ts` の `buildRcFixture()`:
- `raw`: fine window の `mean` を裸の配列で
- `curated`: 同じ `fineResult` を `SnapshotCurator.curate(fine, reference)` に通した
  タイル陳列。reference は `index.ts` の実配線と同じ「区間と同じ長さの直前区間」
- `groundTruth`: 注入した burst の位置・pass rate (答え合わせ用)

**踏んだ罠**: 初版は注入イベントの value を定数 0.95 にしていた
(`e2e-verify.test.ts` の直接注入テストを流用した名残)。実ドメイン (pass=1/fail=0 の
二値) では分散が生じるが、定数だと分散が機械的に 0 になり、参照レンズ側の
`comparisonSE` が `se=0` を返して比較器全体がスキップされる
(`referenceUsable: true` なのにタイルが 1 件も出ない — 07-25 の「盲目」とは別の、
fixture 側の作り方に起因する沈黙)。ベルヌーイ抽出 (`Math.random() < passRate`) に
直して解消。テスト `ab-fixture.test.ts` を8連続実行しフレーキーでないことを確認。

**残課題**: AR/CG の fixture (per-agent / per-domain、RC より一段複雑)。
実際に Claude へ2表現を渡して決定精度を比較するハーネス本体 (API 配線・スコアリング)。
どちらも次の一手だが、今回はここで止める。

---

## 2026-07-28 — L3 前段: §12 A/B 実験の fixture 第二弾 (AR) + docstring 修正

続き。`buildArFixture()` を追加。`mock-stream-generator.ts` の `runAR` と同じ真値
(10s baseline P(pass)=0.95 → 30s regression P(pass)=0.70) を RC と同じ直接注入方式で
再現。RC と違い、AR の相対シフト (0.95→0.70, 約26%) はキュレータの `stepThreshold`
既定値 30% を下回るため `step_down` タイルは出ない設計上の想定内 — 個々の窓の
z-score 検定 (相対シフトの床を持たない) 側が `dip` タイルとして拾う。これ自体
「持続的だが緩やかな回帰は、1枚の `step_down` ではなく `dip` の連番として読める」
という、A/B ハーネスに渡す価値のある観察としてコード注釈に残した。

**CG は対象外にした**: coverage gap は数値ストリームの平均シフトではなく
「どの area bit が触られていないか」という穴の問題で、spike/dip/step の語彙に乗らない。
無理に同じ fixture 型に押し込めず、別の提示設計が要るとして先送り。

**ついで**: `snapshot-curator.ts` の `curate()` docstring が 07-25 の比較器バグ修正前
(Welch型・両分散を使う版) の説明のまま残っていた。実装は直っていたがコメントが
追随していなかった — 修正した参照レンズのみの式と `MIN_VALID_COUNT` の一役化を
反映する記述に直した。

テスト 133→134。`ab-fixture.test.ts` を8連続実行、AR/RC 双方フレーキーなし。

**残課題** (変わらず): CG の提示設計。実際に Claude へ渡すハーネス本体 (API 配線・スコアリング)。

---

## 2026-07-28 — fixture チェック: 交絡 1 件を検出・修正 (情報パリティ)

上記 fixture 第一・二弾のレビュー。統計マージンは検算で健全 (RC バースト窓 z≈−37、
AR 回帰窓 z≈−22 — 8連続パスは偶然ではない)。ただし**実験設計に交絡が 1 件**あった。

### 交絡: raw アームに参照区間が無かった

モジュール docstring は「提示形式だけが変数」と宣言していたが、実装は
curated アームだけが参照区間の情報 (globalStats + 参照に対する採点) を持ち、
**raw アームは観測窓の mean 配列のみ** (タイムスタンプも無し) だった。
これでは curated が勝っても「タイル提示が良いから」か「参照データを持っていたから」か
分離できない — §12 が検証したいのは前者。

**修正**: `raw: { window_ms, observation: {windowStarts, means}, reference: {windowStarts, means} }`。
両アームが同じ 2 つのレンズ出力を見る。「検出は二項演算」(07-25) が raw 形にもそのまま写る
— 数列で渡すときも観測と参照のペアで渡すのが概念的に一貫する。
windowStarts は位置回答 (「異常は t≈X」) を groundTruth と照合するのに必須。

### 小修正 3 件

- `emit()` が JSDoc とビルダーの間に挿入され、RC fixture の doc が `emit` に付いていた
- `buildArFixture` の doc が「deterministic」と主張するが `Math.random()` 無シードだった。
  mulberry32 シード付き PRNG に変更、`buildXxFixture(seed = 1)`。A/B 試行の監査可能性
  (「seed 7 でこのデータ・この判断」) にも必要。既定シードでテストは真に決定論化
- 「mirrors runAR timeline exactly」→ 参照区間は generator の 10s ではなく 15s (5s 窓 3 枚分)。
  レンズの都合で選んだと明記

### テスト強化

テスト名「同一データの 2 表現」が実際には未検証だった → `assertArmsConsistent`
(全 dip/spike タイルが raw 側に同一 windowStart・同一 mean で存在) を両シナリオに追加。
シード決定性テストも追加 (同シード同一 / 異シード相違)。テスト 134→135。
シード 1–50 の掃引で RC/AR とも 50/50 通過 (フレーキー性はマージン由来でなく構造的に排除)。

---

## 2026-07-28 — L3-1 前進: A/B ハーネス dry-run 層 + 陰性対照 + 小粒回収

「着実なルート」指示。API もコストも要らない部分を全て先行実装した。

### `ab-harness.ts` — dry-run 層 (API 接触ゼロ)

- **`askFn: (prompt) => Promise<string>` 注入シーム**: 実 LLM との接触はこの 1 関数のみ。
  API 配線は後日「注入」であって「改修」ではない — BrainAdapter (`BRAIN_MODE=claude`) と
  同じ差し替え哲学
- `renderPrompt(fx, arm)`: 前文 (task framing) は両アーム逐語一致、本文だけが変わる。
  raw = 観測/参照の数列そのまま、curated = curator のダイジェスト (globalStats + タイル +
  `referenceUsable: false` 時の盲目警告)。groundTruth 語彙の漏洩はテストで検査
- `parseAnswer`: 裸 JSON / fence 付き / 散文埋め込みを許容。verdict 欠落・不正は null
- `scoreAnswer`: verdict 正誤 + 位置正誤 (±1 窓の猶予 — 窓は先頭イベント整列のため)。
  **パース不能な応答は verdictCorrect=false** — 読めない判断は誤判断であってスキップではない
- `runTrial`: prompt/応答/解釈/採点を全部 `TrialRecord` に保存 (実験の生データ)

### `buildQuietFixture()` — 陰性対照

設計中に気づいた穴: 異常あり fixture (RC/AR) だけでは**「常に anomaly と答える」戦略が
満点を取る**。RC と同一ストリーム・同一レンズで何も注入しない QUIET を追加。
`ABFixture.injectedAnomaly: {startTs, endTs} | null` を機械採点用の一級フィールドに昇格
(groundTruth は人間向け詳細として併存)。`seed` も fixture に記録 (監査可能性)。
QUIET の curated アームに時折出る ~2σ タイルは 5% 床由来で現実的 — タイル有無は検出器の
出力、verdict は Brain の判断、を分けて測るのが実験の主旨。

### 小粒回収

- `pickBaselineWindow` の `w.valid`: **確認して閉じた**。`valid ≡ count >= MIN_VALID_COUNT`
  (lens.ts の定義) なので比較器の前提条件と完全同値。変更不要、同値性をコメント化
- `lens.ts` のコメント 2 箇所が 07-25 修正前の記述のまま残っていた (MIN_VALID_COUNT の
  「baseline stats から除外」= 旧二役、`sumSq` の「窓自身の SE 用」= Welch 型時代) → 実装に追随

### テスト 135→140

harness 4 suite (prompt 対称性+非漏洩 / パース / 採点 / stub での full trial) + QUIET 1 本。
**フレーク観測 1 件 (既存)**: `E2E AR — agent regression` (実タイマー版) が全体実行 ~10 回中
1 回失敗。機構: `sleep(120)×12` warmup が CPU 競合で伸びると回帰フェーズに食い込み、
学習ベースラインが汚染される。仮想クロック版 AR が論理を決定論的に担保済みなので、
実時間版は §10 実測専用として現状維持。テストファイル増による並列負荷で顕在化しやすく
なった可能性あり — 頻発するなら concurrency 分離を検討

### 残課題 (更新)

- A/B ハーネス**実行**: モデル選定・試行数 N・鍵/予算はユーザ判断待ち。dry-run 層は完成
- CG アーム: L4 group_by 後 (per-area 集計 = group_by(area) そのもの)

---

## 2026-07-28 — 粗窓 dip 遅延発火の定量確認 (07-25 残課題クリア)

07-25 の残課題「z(t) 軌跡の before/after を数値で出す」を実施。API 不要、production コード
(`RetentionBuffer`/`SnapshotCurator`) を直接使う一回限りの分析スクリプト (`server/` 直下に
一時作成 → 実行後削除、コミットせず) で検証。新規の恒久実装は追加していない。

**設計**: 同一の増加する観測窓集合 (burst 窓 1 個 + 静穏窓を 1 個ずつ 60 個まで追加) に対して、
参照 (reference) だけを可変にした 2 通りで z を計算:
- **旧式 (自己参照)**: `z = (targetWindow.mean - mean(windowMeans)) / stdDev(windowMeans)` —
  プール全体 (burst 窓含む) の窓平均の散らばりを分母に使う。`dashboard.ts` のライブ粗窓ビュー
  (`curator.curate(coarseView.current())`, 引数 1 個 = 自己参照) は今もこの挙動
- **新式 (固定参照)**: `curator.curate(observation, fixedReference)` — 参照は burst 前区間を
  一度だけ replay して固定。以後 N が増えても再計算しない (`index.ts` の explicit replay 経路と同じ)

**結果 (seed=42, baseline P=0.95, burst 1 窓 P=0.905, 窓ごと 100 events)**:

| N (burst後の静穏窓数) | z_old (自己参照) | z_new (固定参照) |
|---|---|---|
| 0  | -1.841 (非発火) | -2.123 (発火) |
| 4  | -2.100 (発火)   | -2.123 |
| 20 | -2.146          | -2.123 |
| 60 | -2.254          | -2.123 |

`z_old` は burst 直後は閾値 (2σ) 未満で見えず、静穏窓が 4 個 (このパラメータでは数秒〜十数秒相当)
蓄積した時点で閾値を超えて発火し、以後も 2.09〜2.35 の間で明滅し続ける — 07-25 に実ブラウザで
観測した「24-38秒遅れて発火・閾値付近で明滅」の再現。`z_new` は全区間で完全に一定 (-2.123) —
固定参照は burst 窓自身にも経過時間にも依存しないので、構造的に drift も flicker も起こり得ない。

**100 seed sweep** (`passRate=0.90`, N=0→60 で |z| が増加したか): 80/100 seed で `|z_old|` が
増加 — 単一 run の偶然ではなく、自己参照設計に内在する方向性であることを確認。

**結論**: 参照レンズ設計 (07-25) は「粗窓 dip 遅延発火」を **replay/explicit-reference 経路では
構造的に排除**する。ライブ粗窓ビュー (`dashboard.ts`) は意図的に自己参照のままなので同じ経路では
発生し得る — これは既知・許容 (判断点の推奨どおり、ROADMAP 07-25 参照)。「新式が下界
`sqrt(var_ref/n_ref)` に収束する」という 07-25 時点の予想は的中: 新式はそもそも n (経過時間) の
関数ではなく定数関数なので、収束を待つまでもなく最初から下界そのものだった。

### 残課題 (更新)

- A/B ハーネス**実行**: モデル選定・試行数 N・鍵/予算はユーザ判断待ち。dry-run 層は完成
- CG アーム: L4 group_by 後 (per-area 集計 = group_by(area) そのもの)

---

## 2026-07-28 — A/B ハーネス実行 第一弾 (haiku, n=26, judge設計探索)

外部 API キー無しで実行: Agent ツールを `model: "haiku"` で都度呼び、`ab-harness.ts` の
`renderPrompt(fx, arm)` をそのままプロンプトとして渡す方式（`askFn` を Anthropic SDK で
実装する前段の探索）。judge (合理性チェック) 設計は「先に haiku の実挙動を見てから決める」
方針 (user 指示) のもと、まずは私 (Sonnet) が groundTruth を見ながら人手で判定。

**ラウンド1 (n=6)**: RC/AR/QUIET × raw/curated 各1件 (seed=1)。RC・AR は効果量が極端
(35σ, 21〜23σ) で両アームとも即正解 — 天井効果。QUIET のみ差が出た: raw が誤検知、curated
は正しく「none」。

**ラウンド2 (n=20)**: 天井効果の出ない RC/AR を切り捨て、差が出た QUIET (seed=2〜11、10通り)
に全振り。

| | raw 誤検知率 | curated 誤検知率 |
|---|---|---|
| ラウンド2単独 (n=10/アーム) | 4/10 = 40% | 2/10 = 20% |
| 累計 (ラウンド1のseed=1込み, n=11/アーム) | 5/11 ≈ 45% | 2/11 ≈ 18% |

**誤検知の内訳が2種類に分離できた**:
- seed10, seed11: raw・curated **両方**誤検知。`SnapshotCurator` 自身が実際に 2.2σ/2.4σ の
  `dip` タイルを生成していたケース (`buildQuietFixture` docstring が「稀に出る」と書いていた
  floor が実際に踏まれた)。curated がタイルとして提示した情報を haiku が忠実に読んだ結果なので、
  **presentation の失敗ではなく検出器 (curator) 側の閾値較正の誤検知**
- seed7, seed8: **raw のみ**誤検知。curator は同じ元データを「タイル無し (baseline のみ)」=
  2σ未満と判定していたが、生の数値羅列を見た haiku は根拠なく anomaly と判定。
  **これが presentation 由来の差** — §12 仮説 (curated が判断を助ける) を裏付ける方向

→ raw/curated の差の半分は presentation 効果、残り半分は両アーム共通の検出器較正の限界。

**副次観察 (今回は対応しない、設計候補として記録のみ)**: 窓ごとの z 閾値 2σ を ~10窓の
fixture にそのまま適用すると、multiple comparisons で fixture 単位の誤検知率は
1-(0.95)^10 ≈ 40% 近くまで理論上積み上がる。curated 側の実測 20% はそれより低いが同じ
オーダー — `spikeZThreshold` に窓数ベースの補正を入れる余地が L4/L5 の設計候補としてある。

**フォーマット**: 26 trial 通して JSON 違反ゼロ。

**トークン消費**: ラウンド1 ~182,000 + ラウンド2 ~611,000 ≈ 793,000 tokens (26 trial、
Agent ツール経由、1 trial 平均 ~30,000 — プロンプト自体は1〜2KBだが Agent 足場の固定費が
支配的。本格的な N を回すなら Anthropic SDK 直叩きの `askFn` の方が token 効率が良い、
という運用知見も確認できた)

**judge 設計への含意**: 理由文を出させていない (プロンプトで JSON 以外禁止) ため、
judge は verdict と data の整合性しか見られない。今回わかったのは、その整合性チェックを
「curator がタイルを出したか否か」で二分できること — raw だけの誤検知 (presentation由来)
と両アーム共通の誤検知 (detector由来) を区別する軸として使える

### 残課題 (更新)

- 理由フィールドを haiku に出させて再度小ロットを回すか、このまま raw の誤検知率を
  他シナリオ (境界線上のAR等) でも見るか — 次の判断点
- 本格的な N (統計的有意性を狙う規模) は Anthropic SDK 直叩き `askFn` の実装が前提
- CG アーム: L4 group_by 後 (per-area 集計 = group_by(area) そのもの)

---

## 2026-07-28 — A/B ハーネス実行 第二弾 (QUIET n=20 追加、統計的有意性に到達)

「n の数は負担にならない、数値を信頼する方向で」(user指示、理由文によるjudgeより客観指標を優先)
の方針のもと、QUIET を seed=12〜31 の20件追加 (raw/curated 各20 = 40 trial)。各 anomaly 回答の
`locationTs` を fixture の実データ (どの窓が最小値か・どの窓に curator の実タイルがあるか) と
突き合わせて seed 帰属を検証してから集計 (取り違えを防ぐため位置だけでなく内容でも二重チェック)。

**全ラウンド合算 (seed=1,2〜31 の計n=31、raw/curated 各31)**:

| | raw 誤検知率 | curated 誤検知率 |
|---|---|---|
| 累計 (n=31/アーム) | 17/31 ≈ 54.8% | 9/31 ≈ 29.0% |

**curated の誤検知は curator 自身のタイル生成と完全一致 (n=31, 例外ゼロ)**: curator が実際に
dip/spike タイルを出した seed は9件 (10,11,15,19,20,22,29,30,31) — curated が誤検知した seed も
**寸分違わずこの9件**。curated アームは「curator がタイルを出した時だけ anomaly と答える」を
31件通して一度も破らなかった。presentation は detector の判断にノイズを足しても消してもいない
——忠実な中継のみ。

**raw の誤検知の内訳**:
- detector 一致 (8/9): タイルが出た9件中8件で raw も独立に anomaly と判定
  (例外1件: seed15 は curator が 2.1σ タイルを出し curated がそれに従って誤検知、
  raw だけが "none" と正しく棄却した。curated が単独で外した唯一のケース)
- **detector の裏付け無し (9/22)**: curator が「タイル無し」と判定した22件中9件で raw だけが
  根拠なく anomaly と誤答

**統計的有意性**: seed 単位でペア比較 (raw だけ誤検知=9件、curated だけ誤検知=1件の
discordant pair に対する exact McNemar/符号検定) — **p ≈ 0.021、α=0.05 で有意**。
paired design (同じ seed を両アームに提示) を使うことで、当初 unpaired 前提で見積もっていた
必要 n (≈43/アーム) より少ない実効 n で有意水準に到達した。

**トークン消費 (3ラウンド累計)**: ラウンド1(6) + ラウンド2(20) + ラウンド3(40) = 66 trial、
約 2,019,000 tokens。

**⚠ 当初の結論は下方修正済み**: この時点では「§12 仮説 (curated presentation が判断精度を
上げる) が統計的に支持された」と書いたが、**この主張は成立しない**。集計値は正しいが、
部分集合に分解すると優位性の出どころが presentation ではないことがわかる。
次節「再分析」を正とする。

---

## 2026-07-28 — 上記 A/B 結果の再分析 (Opus 5 レビュー)。結論を下方修正

66 trial の生出力を seed へ再帰属させ、独立に数え直した上でのレビュー。
**集計値は全て正しい** (raw 17/31、curated 9/31、discordant 9:1、exact two-sided
p = 22/1024 ≈ 0.0215)。修正が要るのは解釈の側。

### 訂正 1: seed15 の記述が反転していた

前節の「seed15 は raw が見逃し curated だけ正しく検知」は誤り。seed15 は
`injectedAnomaly: null` で検知すべきものが存在しない。実際は **curator が 2.1σ タイルを出し、
curated がそれに従って誤検知、raw だけが "none" と正しく棄却**。カウント (curated-only-wrong=1)
は正しかったが方向の記述が逆だった。本文修正済み。

### 訂正 2 (本丸): この実験は presentation を測っていない

**部分集合に分解すると優位性の出どころが見える**:

| | tile 無し (22件) | tile 有り (9件) |
|---|---|---|
| raw 誤検知 | 9/22 (41%) | 8/9 (89%) |
| curated 誤検知 | **0/22 (0%)** | **9/9 (100%)** |

curated は tile 有り側で raw より**悪い**。優位性は全て tile 無しの22件から来ている。
そしてその22件で curated に渡るプロンプトは `[baseline] Representative quiet window` の
一行だけ — **異常を示唆する材料がゼロの入力に "none" と答えた**、というのが 0/22 の中身。

curated アームで測っているのは LLM の判断力ではない。curator の 2σ 閾値判定を LLM が
転記しているだけで、タイル生成との完全一致 (9/9、例外ゼロ) がそれを裏付ける。
実際に示されたのは:

> **curator の閾値判定は、haiku が10個の数字を目算するより校正が良い**

これは presentation の効果ではなく、**判断を事前計算して手渡した**という事実の効果。
§12 が主張する「提示形式が判断を助ける」の検証にはなっていない。

### raw の失敗モードは極めて定型的 (機序が特定できた)

誤答17件の `locationTs` を全数確認した結果:

- **14件が観測区間の最小値の窓を正確に指している**
- 1件が最大値 (seed25、`spike` と回答)
- 1件が2番目に低い窓 (seed8)
- 1件が視認できる段差の始点 (seed7、`step_up`)

つまり raw は分散も参照区間の散らばりも使っていない。**「一番外れている値を指す」**
ヒューリスティックで動いている。ここから2つ出る:

1. **検証可能な予測**: 窓数を増やせば raw の誤検知率は単調に上がる。10窓の最小値の期待値は
   約 −1.54σ、50窓なら約 −2.25σ。窓数だけ変えた対照で確認できる
2. **RC/AR の「両アーム正解」の再解釈**: raw が正解したのは同じヒューリスティックが
   効果量の大きい場面でたまたま当たっただけ。「真陽性側では差が無い」のではなく
   **差の測定に失敗している**

### ground truth が二重になっている / curated には構造的上限がある

QUIET の 29% (9/31) が curator 自身の物差しで実際に 2σ 超の窓を含む。これは**注入真値では
偽陽性だが、観測データ上は本物の統計的逸脱**。3.4σ (seed22) を報告した検出器が壊れている
わけではない。

帰結: curator への忠実性が完璧である限り、**curated アームの上限は 22/31 = 71% に固定される**。
どんなに賢いモデルを入れてもこれを超えられない。超えるには**タイルを見た上で
「10窓中3本の 2.1〜2.8σ は multiple comparisons のノイズだ」と却下する**必要がある。
seed19 がまさにその形 (3タイル同時提示) で、haiku は却下せず anomaly と答えた。

### 統計上の但し書き

- **探索的であって確証的ではない**。ラウンド1 (n=6) を見てから QUIET に絞る判断をした
  (garden of forking paths)。p 値は記述統計として読むべきで、事前登録された検定ではない
- discordant がわずか10件。差 25.8pp に対し SE ≈ √10/31 ≈ 10.2pp、
  **95%CI ≈ [6pp, 46pp]** — 方向は支持されるが**大きさはほぼ推定できていない**
- 温度制御なし、同一 fixture の反復試行なし。「raw プロンプトが本質的に曖昧」なのか
  「モデルが確率的で raw が判断境界の近くにある」のかを分離できていない
- **外的妥当性の穴**: 1 trial 30k tokens のうち実タスクは 1KB 未満。**97% が Claude Code の
  足場** (システムプロンプト・ツール定義)。「有用な発見を報告する助手」として初期化された
  エージェントが "none" より "anomaly" に傾く可能性を排除できていない。実運用の
  ClaudeBrain とは全く違う文脈的プライミング

### L3 への含意 (最も重要)

snapshot package が判断を先取りしすぎると、**ClaudeBrain は RuleBrain の高価な写経**になる。
今回の haiku は完全にそれだった (9/9 一致、例外ゼロ)。

ClaudeBrain を作る意味があるとすれば、それは curator が出したタイルを**文脈で却下できる**
ことのはず。「この σ は窓数を考えれば有意でない」「この dip は前回の観測変更の副作用だ」——
RuleBrain に書けない判断。今回の実験はその能力を測っていないし、haiku は示さなかった。

### 収穫として残るもの

否定的な点が多いが、実験の価値は別のところに確実にある:

1. **curator の package 単位の誤警報率が 29% (9/31) という実測値**。理論値
   1-(1-0.0455)^10 ≈ 37% と同オーダー。これは実験の副産物ではなく、**ダッシュボードと
   Brain の判断に直接効いている出荷中の較正問題**。前節で「副次観察、今回は対応しない」と
   脚注に落としたが、**これが本命の発見**
2. raw の失敗モードの機序特定 (極値指し) — 検証可能な予測を伴う
3. 「LLM はタイルにノイズを足さない」という保証 (9/9)。ClaudeBrain 設計時の前提にできる
4. ハーネスが端から端まで動くことの実証 (66 trial、JSON 違反ゼロ)

---

## 2026-07-28 — 今後の対策 (候補整理。着手前の判断待ち)

上記再分析から導かれる打ち手を、**何を証明するか / コスト**で並べる。順序は推奨度。

### A. curator の窓数補正 (出荷中の欠陥。最優先)

**問題**: 窓ごとに独立して 2σ を適用しているため、package 単位の誤警報率が窓数と共に
積み上がる。10窓で理論 37%・実測 29%。50窓なら 90% 超。

**方針の論点**: user 指示「純粋概念を優先し、概念として例外措置は避ける」に照らすと、
窓数補正は**例外措置ではなくレンズ概念の内在的な帰結**として位置づけられる可能性が高い。
「N 窓を同時に見る」というレンズを選んだ以上、比較の多重性はそのレンズの性質であって、
後付けのパッチではない。この筋で入れられるなら概念的に自然。

**具体案** (いずれか、要判断):
- Šidák: `α' = 1-(1-α)^(1/N)`。family-wise 5% を保つと N=10 で **z ≈ 2.80** (現行 2.0)
- 閾値は動かさず、**タイルに「N窓中の1本」という文脈を明示**して判断は Brain に委ねる
  (検出器を保守的にせず、情報を足す方向。L3 の Brain が却下判断をする余地を残す)
- 両方 (閾値補正 + 文脈明示)

**トレードオフ**: 閾値を上げると真のバーストの見逃しが増える。RC の 35σ・AR の 21σ は
余裕で残るが、07-25 finding の「細窓 dip が閾値の縁」ケースは消える可能性がある。
**補正を入れる前後で RC/AR fixture の検出が保たれるか回帰テストが要る**。

### B. 上位モデルでの再測定 (ClaudeBrain の存在意義を直接測る)

**証明すること**: 強いモデルは curator のタイルを**却下できるか**。却下できるなら
ClaudeBrain には RuleBrain にない価値がある。できないなら L3 の前提が揺らぐ。

**設計**: tile 有りの 9 seed の curated プロンプトを Sonnet / Opus に投げ、
22/31 の天井を破るか (= タイルが出ているのに "none" と答えるか) を見る。
**9 trial × モデル数**で足りる — 天井を破る事例が1つでも出れば定性的に決着する。

user が既に述べた「上位モデルが判断をチェックし合理的でなければ次のモデルへ」構想と
そのまま噛み合う。ただし今回の知見により、**judge させるべきは verdict の正誤ではなく
「タイルを却下する理由を述べられるか」**に変わる。

### C. 窓数を変えた raw 対照 (予測の検証。安価)

10窓 / 30窓 / 50窓で raw の誤検知率を測る。上記予測「単調増加」の検証。
極値指しヒューリスティック説が正しいことの直接証拠になる。fixture 生成は既存コードで可能。

### D. 真陽性側の測定 (天井のない領域)

効果量を段階的に下げた RC/AR (例: 0.95→0.90、0.95→0.85) で false negative 側の差を見る。
raw が極値指しなら、**効果量が下がるほど raw は「たまたま当たる」を失う**はず。
A の閾値補正を入れると curated 側の見逃しも増えるので、**A の回帰テストと兼ねられる**。

### E. 理由フィールド (judge 設計の前提を変える)

現状 JSON のみを強制しているため推論過程が見えない。`"reason"` を足すと judge が
「タイルを読んだだけ」か「タイルを吟味した」かを区別できる。B と組み合わせると効果的。

### 実行基盤について

A・C・D は API 不要 (既存テスト内で完結)。B・E は LLM 呼び出しが要る。
現行の Agent ツール経由は 1 trial ≈ 30k tokens のうち実タスク 1KB 未満という効率の悪さに
加え、**Claude Code の足場が結果を汚染しうる**ことが今回判明した。B を本格的にやるなら
Anthropic SDK 直叩きの `askFn` 実装を先に済ませる方が、コストと妥当性の両面で良い。

---

## 2026-07-28 — 対策A 実装完了: curator の窓数補正 (Šidák)

`snapshot-curator.ts` に Šidák 補正を実装。設計判断は CLAUDE.md 標準方針
(「純粋概念を優先し、概念として例外措置は避ける」) に沿って自分で決めた:
**「N窓を同時に見る」というレンズを選んだ以上、比較の多重性はそのレンズの性質そのもの**
なので、閾値補正 (後付けパッチではなく内在的帰結) の方を選んだ。
「閾値は据え置いて文脈をタイルに足すだけ」案は却下——それは判定の空洞化を Brain に丸投げ
するだけで、curator 自身が較正済みの検出器であるという前提を崩す。

### 実装

- `spikeZThreshold` の意味を「窓ごとの閾値」から「**snapshot 全体 (family) の
  誤警報予算**」に再定義。ドキュメント (docstring) も合わせて更新
- `sidakCorrectedThreshold(baseZ, n)`: baseZ の両側 alpha を家族単位の目標とみなし、
  `alpha' = 1-(1-alpha)^(1/n)` で窓ごとの alpha に配分し直し、z に逆変換
- 逆変換に必要な正規分布の CDF / 分位点関数を追加 (`normalCdf` = Abramowitz-Stegun
  erf 近似、`normalQuantile` = Acklam の有理近似)。外部ライブラリ無し、純粋関数
- 補正は spike/dip の判定ゲートのみに適用。タイルの `magnitude` (報告される実際の σ) は
  非補正のまま — Brain には「本当の外れ具合」と「それがこの N でも有意と言えるか」を
  分離して渡す
- N = そのcurate()呼び出しで実際にスコアされた窓数 (`count >= MIN_VALID_COUNT`)。
  N<=1 は完全な no-op (数式が元の閾値にそのまま還元される)
- step検出・divergence検出は今回のスコープ外 (診断された問題は spike/dip の
  package単位誤警報率だったため、そこに絞った)

### 検証

**単体テスト5件追加** (`snapshot-curator.test.ts`、固定 reference に対し同一の
~2.2σ window を N=1/5/15 で比較): N=1 では発火 (無補正と一致)、N=5 と N=15 では
抑制。~10σ の本物の効果は N=30 でも発火を維持。N=1 での閾値境界 (2.05σ発火/1.95σ非発火)
も直接確認。テスト 140→145、全 green。

**回帰確認**: 既存140件 (RC/AR/CG/QUIET の実 fixture を含む) は無変更で全 green ——
天井効果の大きい RC (35σ)・AR (21〜23σ) はもとより余裕で補正後閾値を超える。

**本題の検証** (A/B ハーネスで使った同じ 31 seed の QUIET fixture に対し再実行):

| | package単位 誤警報率 |
|---|---|
| 補正前 (実測、A/B分析時) | 9/31 ≈ 29.0% |
| **補正後** | **2/31 ≈ 6.5%** |

理論値 (単発 alpha≈4.55%を維持できていれば) に近い水準まで低下。残る2件 (seed22の3.4σ,
seed30の3.0σ) は補正後閾値 (N=10で約2.8σ) を超える強めの外れ値で、ゼロにする設計では
ないので想定通り (Šidák は family-wise alpha を「維持する」設計であって「無くす」設計
ではない)。

### 残課題

- ライブ coarse view (`dashboard.ts`) は `curator.curate(coarseView.current())` と
  自己参照のままなので、その経路でも N は動的に変わり続ける (経過時間で窓数が増える)。
  今回の補正は window 数ベースなので自動的に効くはずだが、07-25 finding
  (粗窓 dip の遅延発火・明滅) がこの補正でどう変わるかは未確認 — ブラウザ実地で見る余地あり
- 対策 D (真陽性側の測定) を今回の補正込みでやる場合、閾値が上がった分だけ
  境界線ケースの検出限界も動く。D は「補正後」を前提に設計し直す必要がある
- 対策 B・C・E は未着手のまま

---

## 2026-07-29 — 対策C・D 実行 (AI不要分を先行消化)

B・E は LLM 呼び出しが要る一方、C・D は既存コードで完結するとロードマップに書いた通り
だったので、API 抜きで先に片づけた。両方とも使い捨てスクリプト
(`server/src/_c-sim.ts` / `_d-sim.ts`) で実行後に削除——恒久コードには残していない
(git 上は untracked のまま消えているので diff にも出ない)。

### 対策C: raw の「極値指し」ヒューリスティックの検証 (予測の的中)

QUIET 型 fixture を窓数 N=10/30/50 で汎化し (`buildQuietFixture` は変更していない
——スクリプト内で直接 `RetentionBuffer`+`replay` を叩いて生成)、各窓を実際の
comparisonSE 式 (補正前、生の z) でスコアし、最も極端な窓の z を N=300 seed/N で集計。

| N | 実測 min-z 平均 | 理論値 (iid正規の最小値の期待値) | 素朴閾値 &#124;z&#124;>2.0 の発火率 |
|---|---|---|---|
| 10 | -1.573 | -1.539 | 25.7% |
| 30 | -2.175 | -2.043 | 57.7% |
| 50 | -2.484 | -2.249 | 78.7% |

実測は理論値にほぼ一致 (窓平均は独立正規ではなく二項×共有referenceで多少の相関がある分
理論よりわずかに極端寄り)。N=10 の 25.7% は A/B 分析で実測した package 単位誤警報率
29% (9/31) と同オーダーで整合。**予測は的中**——raw の失敗機序が「極値を指すヒューリス
ティック」であるという 2026-07-28 の解釈が、窓数を変えた対照実験でも裏付けられた。

### 対策D: 真陽性側 (false negative) の測定、Šidák補正後を前提に再設計

RC はバースト強度、AR は回帰後 pass rate を段階的にベースライン (0.95) に近づけ、
実際の `SnapshotCurator` (補正後、現行 shipped 動作) と自前の無補正 z (対策A以前相当)
を同じ 100 seed で並走させ、TP率 (tile が真の異常区間と重なる) を比較。

**RC (baseline=0.95, burst区間2窓/10窓中)**

| burst pass rate | 補正後 TP | 無補正 TP |
|---|---|---|
| 0.10〜0.80 (35σ〜相当) | 100% | 100% |
| 0.85 | 97% | 100% |
| 0.90 | **53%** | 81% |

**AR (baseline=0.95, 全6窓が回帰)**

| regressed pass rate | 補正後 TP | 無補正 TP |
|---|---|---|
| 0.70〜0.90 (21〜23σ相当) | 100% | 100% |
| 0.92 | 94% | 98% |

結論:
- **元の RC(35σ)・AR(21〜23σ) シナリオは対策Aの補正で無傷** (100%) —
  「対策A実装完了」の主張が graded effect size でも再確認された
- 補正のコストはノイズフロア付近 (baseline との差が実質 5pp、かつイベント数が
  少ない窓) に集中する。RC 0.90 (baseline比 -5pp・200イベント) で TP が
  81%→53% と最も大きく落ちる。これは「Šidák補正は family-wise alpha を維持する
  設計であって検出力を無償で保つ設計ではない」という対策A実装時の想定通りの
  トレードオフで、感度の崩れ方が急激でも予期せぬものではない
- D が求めていた「境界線ケースの検出限界がどこにあるか」は定量化できた:
  RC は burst-baseline 差 ~10pp 未満、AR は regression-baseline 差 ~3pp 未満が
  補正後の検出限界の目安

### 残課題 (更新)

- 対策 B・E は未着手 (LLM 呼び出しが必要)

---

## 2026-07-29 — ライブ coarse view の自己参照解消 + ブラウザ実地確認

07-25/対策A の残課題だった「`dashboard.ts` のライブ coarse view が
`curator.curate(coarseView.current())` と自己参照のまま」を解消し、そのままブラウザ実地で
07-25 finding (粗窓dipの遅延発火・明滅) の変化を確認した。AI不要、対策C・Dと同じ枠で実施。

### 診断: 自己参照は2つの問題を持っていた

1. **自己参照そのもの**: 観測対象自身を参照母集団に含めるため、本物の dip がその参照の
   平均・分散を薄め、自分自身のσを目減りさせる (index.ts の replay 経路には既に
   2026-07-25 に "参照レンズ設計" で修正済みだったが、ライブの周期ブロードキャストだけ未対応)
- **無限成長 (今回新たに判明)**: `LensView.current()` は view 生成以降に保持した
  全イベントを毎回再集計するため、稼働時間とともに窓数 N が際限なく増え続ける。
  「観測区間の直前の等長区間」を参照に取る RC/AR fixture と同じ発想で最初に直したところ
  (`first.windowStart - (last.windowEnd-first.windowStart)`)、**observation 区間自体が
  無限成長しているため参照区間の起点もどんどん過去へ遡り、やがて retention (120s) の外に
  出て `referenceUsable: false` に落ちた** (実機で確認: 44秒間 windowCount=1 に張り付き)

### 修正

`dashboard.ts` に `LIVE_REFERENCE_WINDOW_COUNT = 3` を導入し、`RetentionBuffer.replay()` を
直接 2 回叩いて observation (直近 3×coarse window_ms) と reference (その直前の同じ長さの
区間) を毎回新しく構成する方式に変更 — coarse LensView の蓄積配列は使わない。
`observation + reference` の合計スパンが retention_window_ms (120s) に収まるよう
window_ms=10,000 × 3 = 30s を選んだ (最初 count=10 で試して retention を超え全域
`referenceUsable:false` になる失敗を実機で踏んだ — 60s+60s=120sではマージンが無い)。
`DashboardServer` の型を汚さないよう `RetentionBuffer<T>` の代わりに `replay()` 一本だけの
狭い `ReplaySource` インターフェースを新設 (`RetentionBuffer<TestEvent>` を
`RetentionBuffer<unknown>` に代入しようとして分散エラーで一度失敗している)。

テスト145件 green (この経路をカバーする専用テストは無い — dashboard.ts は元々ユニット
テスト対象外)。

### ブラウザ実地確認 (RC, 130秒キャプチャ: baseline 65s → RC 60s)

- **修正前** (count=10 の第一版): 全区間 `referenceUsable: false`, windowCount 1 に固着
- **修正後**: `referenceUsable: true` が起動65秒後から安定して成立、`windowCount` は
  終始 3 に固定 (無限成長が止まったことを実測で確認)、refMean は 0.92〜0.94 のレンジで
  安定 (自己参照特有のドリフトなし)
- RC の本来の検出経路 (`replayRequest` → 細窓 replay) は今回変更していない箇所で、
  従来通り `dip 4.6σ` が正しく発火 — 回帰なし
- **粗窓側は今回もバースト中〜直後を通じて `[baseline]` タイルのみ**。これは
  バグではなく RC の前提通り (agent-C 1体だけが 2 秒 passRate 0.20 に落ちても、
  4 agent 合算・10 秒粗窓に薄まると実差は ~0.03〜0.04 程度で、Šidák 補正後閾値の
  近傍に留まり毎回は超えない) — skill doc `run-lighthouse` の「バースト進行中の
  粗窓タイルが baseline のみなのは正常」との既存記述と整合
- **07-25 finding (遅延発火・明滅) は再現しなかった**: 旧バグの機序 (自己参照+無限成長に
  よって過去のバースト窓が事後的に閾値を再突破する) が今回の修正で構造的に排除された
  (reference が固定長・非自己参照になったため、そもそも「後から効いてくる」経路が無い)。
  ただし今回の RC 実行では粗窓dipタイル自体が一度も発火しなかったため、
  「発火はするが遅延・明滅する」旧症状そのものをその場で再現して直接比較したわけではない
  — 結論は「症状を再現できなかった (構造的に無くなったと推定できる根拠あり)」であって
  「発火した上で遅延が消えたことを目視した」ではない、という留保付き

### 残課題

- 07-25 finding の「遅延発火」を直接再現して before/after 比較する場合は、より薄い
  agent 数 (1/4ではなく全ストリームがdipする AR寄りの条件) か、coarse window_ms を
  意図的に細くした $Q チューニングで粗窓側の検出力を上げてから試す必要がある
- 対策 B・E は未着手 (LLM 呼び出しが必要)

---

## 2026-07-29 (2) — 上のセクションの結論を下方修正: 明滅は消えていなかった

直上のライブ coarse view 修正を Opus 5 でレビューし、**「07-25 の遅延発火・明滅を構造的に
排除した」という結論が誤りだった**ことが判明した。旧機序 (自己参照によるσ縮小) は確かに
消えたが、**同じ症状が別機序で新規に入り込んでいた**。ブラウザ実地確認で再現しなかったのは
「粗窓dipがそもそも一度も発火しなかった」ためで、留保として書いておいた通りの見落としだった。

### 新しい機序: anchor が tick ごとに滑る

`applyLens` は渡された区間の**先頭イベント**に窓格子を貼る (`lens.ts` の
`origin = sorted[0].ts`)。修正後の `broadcast()` は `nowTs = snapshot.ts` を毎 tick
1秒進めて `[nowTs - span, nowTs]` を要求していたので、**格子も毎 tick 1 秒ずれる**。
2秒のバーストは「1つの粗窓に丸ごと収まる」状態と「境界で2窓に割れる」状態を周期的に
往復し、割れると実効 delta が半減して閾値を跨いだり跨がなかったりする。

修正前 (`coarseView.current()`) はプロセス最初のイベントに origin が固定されていたため、
この滑りは存在しなかった。**つまり今回の変更は、σ縮小による明滅を消す代わりに
格子スライドによる明滅を持ち込んでいた。**

実測 (50 evt/s・4 agent・pass 0.95・agent-C が 2 秒だけ低下、seed 42、
バーストは**過去に固定されて一切変化しない**):

| バースト passRate | 発火パターン (tick 毎) | magnitude 範囲 | 同一バーストの regionStart |
|---|---|---|---|
| 0.55 (閾値近傍) | `YYYnnnYYYYYnnnnnnYYYY` | 2.49–3.64σ | **7 通り** |
| 0.20 (強い異常) | 全 tick 発火 | **2.60–5.28σ** | **10 通り** |

データは動いていない。動いていたのは窓の切れ目だけ。0.55 では初回発火がバースト終了の
5 秒後という**遅延発火**まで再現している。

### 併せて見つかった問題

- **windowCount が 3 と 4 で揺れる**: `RetentionBuffer.segment()` は `ts <= toTs` の
  閉区間、窓は半開区間。`spanMs` ちょうどの幅を閉区間で取ると末尾に count=1 の 4 窓目が
  生まれる。実運用では `Date.now()` のジッタ次第で 3 か 4 かが決まる非決定で、Šidák の
  family size がそれに引きずられ実効閾値が 2.42σ ⇄ 2.52σ で揺れる
  (上の実測では常に 4 窓。定数名が「ちょうど3」を約束していたぶん紛らわしかった)
- **レンズが `window_ms` に矮小化されていた**: `coarseView.current().window_ms` だけを
  拾って `{ window_ms }` を組み直しており、`lens.ts` が明示している契約
  (*callers hand the observeParams object over unchanged*) に反する。現状は applyLens が
  window_ms しか実装していないので挙動は同じだが、**L4 で group_by が入った瞬間に
  ライブ粗窓だけが黙って別物になる**。`index.ts` の replay 経路も同型だった
  (`proposedParams` を持っているのに `{ window_ms }` に潰していた)
- **`referenceUsable: false` がライブ経路では無言**: `index.ts` の replay 経路には warn が
  あるのに周期ブロードキャスト側には無かった。`$Q` で coarse window_ms を
  `retention_window_ms / (2 × count)` = 20s より上げると黙って盲目化する

### 修正 (2巡目)

- `liveSpans(nowTs, windowMs, count)` を `dashboard.ts` から export。区間を
  `floor(nowTs / windowMs) * windowMs` で**絶対時刻の固定格子に量子化**し、`toTs` は
  `gridNow - 1` として閉区間/半開区間のズレを潰す。これで境界は 1 窓単位でしか動かず、
  過去のバーストは射程内にいる限り同じ windowStart を保つ
  (applyLens は依然先頭イベントに貼るが、ズレはイベント間隔 ~20ms に収まる。
  格子を宣言可能にするのは `QObserveParams` に `origin` 段を足す話で、L4 の範囲)
- レンズは `registry.getObserve(coarseView.schemaId, coarseView.view)` で**丸ごと**取得して
  `replay()` にそのまま渡す。overlay は「粗い角度が attach されているか」だけを答え、
  「その角度は何か」は $Q が答える、という役割分担にした。`index.ts` も
  `const { fromTs, toTs, ...lens } = proposedParams` で区間指定とレンズを分離
- `reportReferenceBlindness()` を追加 (エッジトリガ)。沈黙と盲目を混同しない、という
  既存の field finding をライブ経路にも適用

### テスト (145 → 151 件)

`dashboard.test.ts` を新設。`liveSpans` を独立した関数として export したのは、
**この経路のバグが 2 回とも 40 秒の SSE キャプチャを睨んで見つかっており、しかも
1 回目の修正案自体が間違ったまま出荷されて 2 回目のキャプチャで初めて捕まった**ため。
HTTP サーバもブラウザも generator も要らない性質だった。

上の表の 4 つの指標 (発火の一貫性 / magnitude の安定 / windowCount / regionStart) は
**すべて修正前のコードに対して落ちること**を確認済み。

### 副次的に判明した既存の不安定さ (未修正)

`e2e-verify.test.ts` の "E2E AR — agent regression" だけが `new MockStreamGenerator()` を
**シード無し・実時計**で回しており (他は `seededRng(42)` + 仮想時計)、フルスイート 10 回中
1 回落ちた。今回の変更は DashboardServer を経由しないので無関係。ただし「5秒以内に発火」を
検証する受入テストなので、仮想時計に寄せると検証内容自体が変わる。方針判断が要る。

### 残課題 (更新)

- `QObserveParams` に `origin`/`align` 段を足して格子を宣言可能にする (L4 レンズチェーン)
- retention 予算がコード上どこにも強制されていない。`registry.set("pipeline:*",
  { retention_window_ms })` は本番コードから一度も読まれておらず (`getPipeline()` の
  呼び出し元が無い)、`RetentionBuffer.setRetentionWindowMs` も未配線。120s が
  `index.ts` のハードコードと $Q 行と定数コメントの 3 箇所に重複している
- ライブ粗窓は参照が「直前30秒」固定になったことで **level detector から
  change detector に意味が変わった** (AR のような持続的劣化は 30〜60 秒で参照側に
  飲み込まれてタイルが消える)。RuleBrain が passRate で別途見ているので実害は無いが、
  設計判断として明記しておく
- 格子量子化の代償として、進行中の未完了窓を観測しない = 最大 window_ms ぶんの
  検出遅延が入る (§10 の「AR 5秒以内」は RuleBrain 経路なので影響なし)
- `LensView.push()` はイベント毎に全保持イベント (最大1万件) を再集計する。
  50 evt/s × 2 view = 毎秒 100 回。今回 overlay は window_ms を渡す役目すら失ったので、
  このコストが何のためかを正面から問える状態になった
- 対策 B・E は未着手 (LLM 呼び出しが必要)

---

## 2026-08-05 — 整備系 3 件 (retention の $Q 配線 / 予算チェック / LensView 遅延再集計)

L4 本体 (group_by) に入る前に、07-29 の残課題のうち**機能追加を伴わないもの**を片付けた。
3 件とも挙動不変を意図した整備だが、うち 1 件は既存テストが本物の意味変化を捕まえた (後述)。
テスト 151 → 164 件。

### ① `$Q[pipeline].retention_window_ms` を実配線 (`q-retention-binding.ts` 新規)

`registry.set("pipeline:*", { retention_window_ms: 120_000 })` は**本番コードから一度も
読まれていなかった** — `getPipeline()` に呼び出し元が無く、`RetentionBuffer.setRetentionWindowMs`
も未配線で、120s は `index.ts` のハードコードとして別に生きていた。
「観測パラメータは実行中に Brain が書き換えられる」を主張するプロジェクトで、retention は
まさに Brain が広げたい (「もっと保持しろ、今から再観測する」) パラメータなのに飾りだった。

`bindObserveWindow` ($Q[observe] → StCollector) と同型の `bindPipelineRetention`
($Q[pipeline] → RetentionBuffer) を追加。bind 時に現在値を適用し、以後 `pipeline:*` への
書き込みに追従する。`index.ts` の 120_000 リテラルは 1 箇所 (bootstrap 定数) に集約し、
bind 後は $Q 行が正になる。

**不正値は投げずに warn して拒否する**設計にした。$Q の listener は `set()` の中で
同期的に走るので、`setRetentionWindowMs` の `RangeError` をそのまま通すと
**この binding より後に登録された無関係な listener まで巻き添えで止まり**、
例外は行を書いた側 (= Brain) に出る。Brain が不正な数値を 1 つ提案しただけで
tick ループが落ちる。拒否は binding 内で完結させ、バッファは直前の正常値を保つ。
副作用として $Q は「検証済みの値の store」ではなく「提案された値の store」になるが、
これは意図的 — swap history は**何が提案されたか**の記録であり、拒否された提案も見えるべき。

### ② ライブ粗窓の retention 予算チェック (`dashboard.ts`)

`2 × count × window_ms ≤ retention_window_ms` という関係はコメントにしか無く、
**両辺とも $Q で書き換え可能**になった (粗窓 window_ms は元から、retention は①で)。
関係が破れても静かに壊れる: 参照区間が空で返り、view が盲目になるだけ。

`liveLookbackMs()` / `maxCoarseWindowMs()` を純関数として切り出し、broadcast の前段で
edge-trigger チェック。破れたら「window_ms を N まで下げるか retention を M まで上げろ」と
具体値で言う。**盲目の事後検知とは別建てにした** — 予算超過は設定ミス (直せ)、
起動直後の盲目は履歴が溜まっていないだけ (放っておけば直る) で、対処が違う。
`ReplaySource` に `getRetentionWindowMs()` を追加 (retention が可変になった以上、
120s を前提にしたコメントのままでは嘘になりうる)。

テストは **`liveSpans` と `liveLookbackMs` を互いに固定**する形にした。片方だけ変更されると
警告文が嘘になり、しかも**警告が存在する理由そのもののケースで黙る**。リテラル 120_000 に
固定しても、その drift は捕まらない。

### ③ `LensView` の再集計を `current()` まで遅延

`push()` が毎イベント `applyLens` を全保持イベント (最大1万件) に対して回していた。
パイロットの 50 evt/s × 2 view = **毎秒 100 回の全再集計**。消費側は tick で毎秒 1 回読むだけ。
`stale` フラグ方式にして読み時に 1 回だけ derive する。derive は「保持イベント + registry の
現レンズ」の純関数で、無効化源は push/backfill と $Q 変更の 2 つだけなので、
意味は変わらず費用だけ変わる — **はずだった**。

**既存テスト `stops re-shaping after detach` が落ちた。これは本物の意味変化**:

```
push → detach → $Q 変更 → current()
```

eager では push 時点で derive 済みなので detach 後の $Q 変更は届かない。遅延化すると
未解決の invalidation が**変更後**に解決され、detach したはずの view が新レンズで再集計される。
`detach()` が**購読解除したその変更に反応する**という、detach の定義に反する状態。
修正は `detach()` で保留中の derive を flush すること。遅延化が観測可能になる唯一の境界が
detach だったという話で、テストが正しく実装が間違っていた。

なお `overlay` は 07-29 の変更で window_ms を渡す役目すら失っており、`current()` は
production から実質呼ばれない。③はその死荷重を毎秒 100 回から ~0 回にしたに過ぎず、
**「この overlay は何のためにあるのか」という問いは解いていない**。L4 の group_by は
overlay 側に載るはずなので、そこで答えが出る。

### 実地確認 (RC シナリオ)

`npm run dev` + SSE 生キャプチャ 40 秒。07-29 の格子量子化の効果が実配信で確認できた:

- 粗窓 dip が `regionStart=…410017` に固定されたまま **17 ティック連続で 3.58σ→3.68σ**。
  明滅なし。07-25 に観測した「2.0σ 境界での明滅」は再現しない
- 起動直後の 13 ティックは `refUsable=false` (retention に参照区間ぶんの履歴がまだ無い)。
  ①の warn が retention 値込みで 1 行だけ出た (edge-trigger 通り)。予算チェックは沈黙
  (10s ≤ 上限 20s) — 既定構成で鳴らないことも確認した
- replay 経路 (`window_ms:1000` + fromTs/toTs) と rerouteSchema は従来どおり

**副次的な気付き (未修正)**: `refUsable=false` の間、curator が `step_up magnitude=0.00` の
タイルを出している。物差しが無い状態で形タイルが出るのは紛らわしい。今回の変更とは無関係の
既存挙動 (curator 側の盲目時セマンティクス)。

### 残課題 (更新)

- `QObserveParams` に `origin`/`align` 段を足して格子を宣言可能にする (L4 レンズチェーン)
- ~~retention 予算がコード上どこにも強制されていない~~ → ①② で解消
- ~~`LensView.push()` の毎イベント全再集計~~ → ③ で解消。ただし overlay の存在意義自体は未解決
- ライブ粗窓は change detector であって level detector ではない (設計判断として明記済み)
- 格子量子化の代償: 最大 window_ms ぶんの検出遅延
- `refUsable=false` 時に curator が magnitude=0 の形タイルを出す (上記)
- `e2e-verify.test.ts` の "E2E AR" がシード無し実時計 (方針判断待ちで保留中)
- 対策 B・E は未着手 (LLM 呼び出しが必要)

---

## 2026-08-12 — L4 本体: レンズ格子 (`origin`/`align`) と `group_by`

L4 の 2 段を続けて実装。順序は必然で、`group_by` は格子が宣言済みでないと成立しない
(下記「なぜ origin が先か」)。テスト 164 → 194 件。

### ① `QObserveParams` に `origin` / `align` — 格子をレンズの語彙にする

`applyLens` はこれまで常に `sorted[0].ts` にアンカーしていた。つまり**格子は渡された
セグメントの性質**であって、レンズの性質ではなかった。07-29 の「anchor が tick ごとに
滑る」はこの帰結で、dashboard 側は**リクエスト区間を量子化する**ことで回避していた。

- `align: "first_event" | "epoch"`。既定は `"first_event"` (従来挙動を一切変えない)。
  `origin` を書いたら `"epoch"` とみなす (書いても効かない、という黙殺を作らないため)
- `origin` は絶対格子の位相。0 なら素の `floor(ts/window)*window`
- `floorToWindow(ts, window_ms, origin)` を lens.ts から export。**格子の読み手は 2 つある**
  — 区間を選ぶ `liveSpans` と、イベントを窓に置く `applyLens`。L4 以前はこれが独立した 2 つの
  `floor` 式で、目視で一致しているだけだった。同じ関数を通す
- 出荷構成 (`index.ts`) の coarse/fine は `align: "epoch"` を宣言。dashboard は
  未宣言のレンズを見たら 1 行だけ警告する (エッジトリガ。修正ではなく通知 —
  特定セグメントを replay する呼び手が first_event を望むのは正当なので)

テストで固定した性質: **同じストリームの重なり合う 2 区間が、epoch では窓境界を共有し、
first_event では 1 つも共有しない**。後者がバグの正体そのもの。

### ② `group_by` — 比較器を「単一分布」の前提に戻す

`LensEvent` に `keys?: Record<string,string>` を追加し、`applyLens` が `group_by` の
キー順で分割する。`LensResult.groups` は**加算的** — 混合ビューの `windows` はそのまま残るので、
既存の読み手は何も変わらない。

**なぜ origin が先か**: 各グループを「そのグループの最初のイベント」にアンカーすると、
グループ A と B の窓が別の格子に乗り、窓ごとの対応付けができない。全グループが
**共通の origin** を使うことで、A の t における窓と B の t における窓が構成上同じ区間になる。

curator 側 (`buildScoringUnits`):

- グループありなら **1 グループ = 1 比較単位**。参照は label で対応付けた**同じグループ**
- 参照に対応グループが無いものは**スコアしない**。混合参照へフォールバックすると
  「1 エージェント vs 4 エージェント混合」= group_by が消そうとしている希釈そのものを
  比較に使うことになる。落としたラベルは `unscoredGroups` で申告する
  (盲目と沈黙の区別の、グループ版)
- **Šidák の family は package のまま**。grouping は N 窓を N×G 比較に変える。
  グループごとに新しい予算を与えたら、対策A が窓数について潰した膨張がグループ数で戻る
- gap は**グループごと**に検出。1 エージェントが黙っても混合ストリームには穴が開かない

`RuleBrain` の RC 提案が `group_by: ["agentId"]` を載せるようになった。**Brain が
レンズの 2 段を操作する**形になり、index.ts は提案をそのまま渡すだけ (既存の配線のまま)。

### 実測: 希釈は本物だった

決定論的 fixture (4 エージェント × 25 events/窓、健全 0.96、agent-C が中央窓のみ 0.80):

| | 窓平均 | z | 発火 |
|---|---|---|---|
| 混合レンズ | 0.92 | 1.77σ | **出ない** (2.0σ 未満) |
| group_by | 0.80 | 3.51σ | 出る (agent-C タグ付き) |

**1.99 倍**。L4 の動機として記録していた「(3×0.92+0.20)/4 ≈ 0.74 への希釈」は、
閾値の縁にいる原因として正しかった。

### 実地確認 (RC シナリオ、45 秒キャプチャ)

- replay タイルが `[agent-C] dip ... 6.56σ / 6.48σ / 6.05σ` (mean 0.40〜0.70)。
  07-25 に記録した混合レンズでの `2.48σ` (mean 0.653) から**桁が変わった**
- `replayRequest` の params に `group_by:["agentId"]` が載って配信されている
- ライブ粗窓は 3 ティック連続で `dip 2.43σ @1786539470000` — regionStart も magnitude も
  同一。格子宣言後も明滅なし
- 格子警告は鳴らず (epoch 宣言済み)、予算チェックも沈黙。起動直後の blindness warn のみ 1 行

### 観測された代償 (未修正・仕様として記録)

1. **grouping は感度を下げる**。family が N→N×G になるので閾値が上がる
   (例: 3 窓 2.42σ → 12 窓 2.89σ)。同じ深さの異常が、単独グループなら出て
   4 グループなら出ない。テストで両方向を固定した
2. **細窓 × grouping は 1 窓あたりの n を薄くする**。実走では agent-C(6.5σ) と並んで
   agent-B に 3.30σ の dip が 1 枚出た。注入していないエージェントなので誤警報だが、
   z 検定は SE 経由で n を織り込んでおり、Šidák 後の閾値 (~3.1σ) を実際に超えている
   — family-wise 予算 5% の範囲内の挙動であって、式の欠陥ではない。
   ただし `window_ms=1000` × 4 グループでは 1 窓 ~12 イベントと薄く、
   **grouping する時は窓を広げる**のが筋。$Q で両方書けるのだから Brain の判断材料になる

### 残課題 (更新)

- ~~`QObserveParams` に `origin`/`align`~~ → ① で解消
- ~~L4 group_by 本体~~ → ② で解消。残るチェーン段は `downsample_factor` / `decay` / `agg_func`
- **overlay の存在意義は依然未解決**。group_by は replay 経路に着地したので、
  overlay には落ちなかった。「粗/細の 2 角度」以上の理由はまだ無い
- grouping 時の適正 window_ms を Brain が選ぶ根拠が無い (上記代償 2)
- ライブ粗窓は change detector であって level detector ではない (設計判断として明記済み)
- 格子量子化の代償: 最大 window_ms ぶんの検出遅延
- ~~`refUsable=false` 時に curator が magnitude=0 の形タイルを出す~~ → 08-16 で解消
- ~~`e2e-verify.test.ts` の "E2E AR" がシード無し実時計~~ → 08-16 で解消 (フレーク自体を修正、実時計のまま維持)
- grouping 時の適正 window_ms を Brain が選ぶ根拠が無い (上記代償 2、未着手 — 変更すると
  L4 で測定・公開済みの σ 値群に波及するため単独の判断・検証パスが要る)
- 対策 B・E は未着手 (LLM 呼び出しが必要)

## 2026-08-16 — 小粒残課題の整理: E2E AR フレーク修正・curator の magnitude:0 誤報を修正

L4 完了後の残課題のうち、他の測定値に影響しない自己完結な 2 件を修正。テスト 194 → 195 件。

### ① `e2e-verify.test.ts` "E2E AR" のフレーク (実測、方針判断ではなく実装バグだった)

08-05 の記述では「方針判断待ち」としていたが、原因を辿ると判断不要の実装バグだった。
テスト側が `sleep(120)×12 + sleep(900)` で「回帰開始のはず」の時刻を**推測**しており、
`runAR()` 内部の独立したリアルタイマー (`sleepFn(10_000*timingScale)`) との間に実体のない
前提を置いていた。CPU 競合でどちらかのタイマーが伸びると、この推測が外れて
`regressionStartMs` が実際の回帰開始より遅れて記録され、レイテンシ計測が歪む
(ROADMAP 08-05 の記述通りの機序)。

**修正**: `MockStreamGenerator.runAR()` に `scenarioLog` へ `regression_start`/`regression_end`
エントリを追加 (RC の `burst_start` と同じパターン)。テスト側は固定 sleep の後に
`Date.now()` を取る代わりに、50ms 間隔でポーリングしながら `getScenarioLog()` に
`regression_start` が現れるまで待ち、その実測 `ts` を使う。推測が実測に置き換わったので、
ウォームアップがどれだけ CPU 競合で伸びても計測値は正しいまま。6 回連続 green
(実測レイテンシ 2.4〜4.9s、§10 基準 5s 以内)。実時計テストという性質自体は維持
(仮想時計版と役割が違うため — production-config 版は論理の決定論的検証、こちらは
実タイマー下での §10 実測)。

### ② curator が `referenceUsable=false` でも step タイルに `magnitude:0` を出していた

`detectSteps()` の run 検出 (`delta = (mean - ref.mean)/ref.mean`) は分散を使わないので、
参照が使い物にならない (`count<2` または `variance` が非有限) 場合でも run 自体は
検出できてしまい、`emit()` 内の `se > 0 ? z : 0` フォールバックが `magnitude:0` の
step_up/step_down タイルをそのまま push していた。spike/dip は同じ状況で `comparisonSE`
が NaN を返して静かにスキップされる一方、step だけこの経路を素通りしていた。

パッケージ全体は `referenceUsable:false` を正しく申告しているのに、その同じパッケージに
「測定した結果、変化なし」と読める `magnitude:0` タイルが同居する — 「物差しが無い」と
「何も起きていない」を区別する、というこのプロジェクトの一貫した方針 (`unscoredGroups` と
同じ理屈) に反する状態だった。grouped 経路では `buildScoringUnits` が使えないグループを
最初から `units` から除外しているので影響なし。影響はグループ無し (package-level) の
`referenceUsable=false` 経路のみ。

**修正**: `detectSteps()` の先頭に `buildScoringUnits` と同じ使用可能性チェック
(`ref.count>=2 && Number.isFinite(ref.variance)`) を追加し、使えなければ `[]` を返す。
回帰テストで修正前に実際に `magnitude:0` の `step_up` が出ることを確認してから修正・再確認した。

### 見送った項目

grouping 時の適正 `window_ms` を Brain が選ぶ根拠が無い件は今回見送った。固定 4 エージェント
なら `window_ms` をグループ数倍する、等の対応は小さいコード変更で済むが、L4 で測定して
ROADMAP と公開ドキュメント (`dcp-docs/docs/demos/lighthouse.md`) に載せた σ 値
(1.77σ/3.51σ, 6.56σ 等) は現行の `window_ms=1000` 固定を前提にしている。変えるなら
再測定・両ドキュメントの更新も込みで別途やる方が筋が良い。

## 2026-08-16 — L4 残チェーン段: `downsample_factor` 実装

L4 完了後に残っていた `downsample_factor` / `decay` / `agg_func` のうち、`downsample_factor`
だけ着手した。3 段の影響範囲が同じ大きさではないと判断したため。

### 設計判断

`applyLens` は既に窓の十分統計量 (`count`/`mean`/`sumSq`) だけで reference variance を pooling
している (07-25 の参照レンズ設計)。`downsample_factor` を「window_ms 段の直後で、その十分統計量を
さらに N 窓分プールして 1 窓にする」段として実装すれば、生イベントの再集計と数値的に等価
(近似ではなく厳密なプーリング) になる。これなら curator の統計モデル (z 検定・Šidák 補正の
family サイズ) に一切手を入れずに済む。

マージ後の bucket は原点 (`origin`) に固定した格子 (`floorToWindow(windowStart, window_ms*factor, origin)`)
に載せる。window_ms/group_by 段が使っているのと同じ格子保証 (07-29 の「anchor が tick ごとに滑る」
再発防止) を downsample 段にも及ぼすため。`group_by` がある場合は各グループを同じ格子上で
downsample するので、グループ間の対応関係は L4 group_by の保証をそのまま継承する。

返す `LensResult.window_ms` は `window_ms * factor` に更新する。`windowEnd - windowStart === window_ms`
という不変条件を維持しないと、curator の `minGapMs = window_ms * 2` 等の消費側が壊れるため。

`decay` と `agg_func` は見送った。`decay` (recency 加重) は pooled variance の式そのものを
加重版に置き換える必要があり、`agg_func` を mean 以外に切り替えると curator の z 検定が
前提にしている「観測はガウス近似できる」という仮定自体が変わる — どちらも Šidák 補正と
同じ重さの検証が要る話で、`downsample_factor` のような無検証の安全な追加ではない。

### 実装

`server/src/lens.ts` に `downsample()` を追加、`applyLens` の window 計算後・group_by 分岐前に
挟んだ。`downsample_factor` は正の整数のみ許可 (0/負/非整数は `RangeError`)。未指定または 1 は
no-op。`server/src/lens.test.ts` に 6 件追加 (no-op デフォルト・厳密プーリングの数値照合・
空セグメントでの window_ms スケール・穴の保存・group_by との共存・不正値の reject)。
テスト 195 → 201 件、全 green。

### 残課題 (更新)

- `decay` / `agg_func` は未着手 (上記の理由で意図的に見送り)
- overlay の存在意義は依然未解決
- grouping 時の適正 window_ms (見送り、変わらず)
- 対策 B・E は未着手 (LLM 呼び出しが必要)
- `downsample_factor` はまだどこからも呼ばれていない (Brain/dashboard から $Q に書く経路は無い) —
  group_by の前例と同様、コアが安定してから利用側を足す順で問題ない

## 2026-08-17 — `downsample_factor` の配線 + ライブ経路の隠れたずれを先に修正

`downsample_factor` を実際に使う経路を足す作業。先例 (group_by → RuleBrain の RC replayRequest)
に倣い、まず `dashboard.ts` の `/control/*` 書き込み面に載せようとしたところ、着手前の設計検討で
ライブ coarse 配信 (`broadcast()`) 側に未発火のバグを発見した。

### 見つかったずれ

`broadcast()` は `liveSpans` に渡すスパン幅を `lens.window_ms ?? coarseView.current().window_ms`
から素で取っていた。`downsample_factor` がレンズに乗ると `applyLens` は `window_ms * factor` 幅の
窓を返す (L4 実装のとおり) のに、スパン計算側は乗算前の `window_ms` のままだったため、
`LIVE_REFERENCE_WINDOW_COUNT` 窓分のスパンを要求してもレンズ側はそれを 1/factor の本数に
圧縮した窓を返す — 観測本数が黙って減り、比較器の family size が縮む。07-29 の「anchor が
tick ごとに滑る」問題と同じ「格子の読み手が2箇所に分かれて食い違う」形の再発であり、
書き込み経路を先に足していたら気づかないまま実配信に出ていた種類のバグ。

### 対策

`dashboard.ts` に `effectiveWindowMs(lens, fallbackWindowMs)` を追加 (`liveLookbackMs` /
`maxCoarseWindowMs` と同じ場所)。`lens.window_ms` に `lens.downsample_factor ?? 1` を明示的に
掛けてから `liveSpans` / `checkRetentionBudget` に渡す。`broadcast()` はこれ経由に差し替え。
`LensResult.window_ms` を読み返す設計は既存コメントが理由付きで却下していた
(将来のチェーン段を黙って落とすため) ので、それは踏襲しつつ downsample だけ明示的に折り込む形にした。

### 実装

- `server/src/dashboard.ts`: `effectiveWindowMs` 追加、`broadcast()` の windowMs 計算を差し替え、
  `/control/coarse-downsample?factor=N` を追加 (`observe:test_result:v1#coarse` に
  `downsample_factor` を書く。既存の `window_ms`/`align` は保持して上書き)
- `server/src/dashboard.test.ts`: `effectiveWindowMs` の数値照合 2 件 + downsample 込みの
  `liveSpans` が期待どおり `LIVE_REFERENCE_WINDOW_COUNT` 窓に解決することを pin する 1 件

テスト 201 → 203 件、全 green。

### 実地確認 (`run-lighthouse` スキル)

`npm run dev` → `/control/coarse-downsample?factor=3` (base window_ms=10_000 → 実効 30_000ms) を
実際に叩き、`qHistory` に `downsample_factor:3` が載ることと、`checkRetentionBudget` が
`lookback 180000ms exceeds retention 120000ms` を正しい数値 (`2×3×30000`) で警告することを
SSE キャプチャで確認。`factor=2` (実効 20_000ms、予算ちょうど 120_000ms) に戻すと
`referenceUsable: true` に復帰することも確認— 予算チェックとの連動込みで正しく動く。

### 残課題 (更新)

- `decay` / `agg_func` は未着手 (変わらず)
- overlay の存在意義は依然未解決
- grouping 時の適正 window_ms (見送り、変わらず)
- 対策 B・E は未着手 (LLM 呼び出しが必要)
- `downsample_factor` は coarse view に対してのみ書き込み経路がある。fine view / RC replay 側は
  意図的に対象外 (RC は解像度を上げたい側なので downsample は逆方向)

## 2026-08-17 — 対策E 実装 + 対策B 実行基盤の整備 (実行は未着手)

L3 の「今後の対策」(2026-07-28) のうち、A・C・D は片付いていたが B・E は
LLM 呼び出しが要るため保留していた。今回は E を実装し、B は**インフラのみ**整備した
(実行には課金を伴う API キーが要るため、実行そのものはユーザ判断待ち)。

### 対策E: reason フィールド

`ab-harness.ts` の `TrialAnswer` に `reason?: string` を追加、プロンプトの JSON スキーマに
`"reason"` を先頭フィールドとして要求するよう変更、`parseAnswer` で抽出。スコアリング
(`scoreAnswer`) は変更なし — reason は判定材料ではなく、人間や二段目の judge が後から
「タイルを読んだだけ」か「吟味したか」を見分けるための記録。既存プロンプト/パーサ挙動への
後方非互換変化なし (reason はオプショナルで、欠けていても解析は通る)。

### 対策B: 実行基盤 (askFn 直叩き化 + false-positive seed 選定)

07-28 の「実行基盤について」の指摘 (Claude Code の Agent tool 経由は 1 trial ≈ 30k tokens の
うち実タスク 1KB 未満で非効率、かつ足場が結果を汚染しうる) を踏まえ、Anthropic SDK を直接
叩く経路を用意した:

- `server/src/anthropic-ask.ts` — `@anthropic-ai/sdk` (新規依存, `^0.117.1`) を使う
  `AskFn` 実装。`ab-harness.ts` の `askFn` シームにそのまま挿せる。API キーが無ければ
  即座に throw (trial 1 本目の途中で失敗するより先に失敗させる設計)
- `server/src/ab-strategy-b.ts` — 対策B の fixture 選定ロジック。QUIET fixture の seed を
  スイープし、`curated.tiles.length > 0` (何も注入していないのにタイルが出た = 較正済み
  false-positive floor、対策A後で package 単位 ~6.5%) なものを `count` 個集める。
  対策B が RC/AR ではなく QUIET を使う理由: RC/AR ではタイルが正解なので「none」は
  ただの見逃しであり、「却下」を測れるのは正解が「none」の QUIET だけ
- `server/src/run-ab-strategy-b.ts` — 上記2つと `runTrial` を配線したランナー。
  `ANTHROPIC_API_KEY=... node dist/run-ab-strategy-b.js <model...>` で 9 seed × モデル数の
  curated-arm trial を実行し、1 trial 1 行の JSON を stdout に、進捗と
  「ceiling を破ったか」を stderr に出す。実際に課金される API 呼び出しをするので
  `npm test` の対象には含めない (node の test glob は `*.test.js` のみを拾うため
  ビルドはされるが実行はされない)

### 実装・検証

`ab-harness.test.ts` に reason フィールドのパース確認 3 件、`ab-strategy-b.test.ts` を新設し
seed 選定ロジックのテスト 5 件 (9 seed 取得・再現性・startSeed のシフト・予算不足時の
throw・fixture 自体の決定性)。`anthropic-ask.ts` / `run-ab-strategy-b.ts` は実ネットワーク
呼び出しのラッパーなので単体テストはせず、ビルドが通ることのみ確認。テスト 203 → 209 件、
全 green。

### 残課題 (更新)

- 対策B の**実行**そのものは未着手 — `ANTHROPIC_API_KEY` が要る (このセッションの実行環境には無い)
  ため、実際に Sonnet/Opus へ 9 seed を投げて ceiling を破るか見る作業はユーザ判断待ち
- 対策B が投げるのは curated arm のみ (raw arm は対象外 — 07-25 で raw/curated の比較は
  決着済みという前提のまま)
- `decay` / `agg_func` は未着手 (変わらず)
- overlay の存在意義は依然未解決
- grouping 時の適正 window_ms (見送り、変わらず)

## 2026-08-17 — 対策B 初回実行で seed 選定バグを発見・修正、再実行

ユーザが `ANTHROPIC_API_KEY` を用意し、対策B を実際に実行した。1 回目の実行 (9 seed ×
Sonnet/Opus = 18 trial、課金済み) は**設計バグにより無効**だったため、修正して再実行した。

### 見つかったバグ: `baseline` タイルは false positive ではない

`ab-strategy-b.ts` の初版は `fx.curated.tiles.length > 0` で false-positive seed を集めていた。
しかし `snapshot-curator.ts` の baseline タイルは `includeBaseline && windows.length > 0` の
時点でほぼ無条件に追加される (異常検知の成否と無関係) — QUIET fixture であっても
「代表的な静穏窓」として出るのが仕様どおりの動作。結果、1 回目の実行が集めた 9 seed
(1〜9 と連番、この不自然な連続性が事後的な手がかりになった) は全て baseline タイルのみで、
spike/dip/step 等の**誤って上げられた異常主張**は 1 件も含まれていなかった。
モデルが「baseline」というラベルの付いたタイルに none と答えるのは当然で、
対策B が測ろうとしていた「タイルを却下できるか」を何も検証していなかった。

修正: フィルタを `tiles.some(t => t.shapeTag !== "baseline")` に変更。再スイープすると
seed 22/30/36/37/48/60/89/100/114 に散らばった `dip` タイル (2.86〜3.40σ) が見つかった —
散らばり方 (対策A後の較正済み false-positive rate ~6.5% と整合する間隔) がバグ修正の
妥当性を裏付ける。テスト 209 → 210 件 (バグを再発させないための回帰テストを追加)。

### 対策B 再実行の結果 (Sonnet 5 / Opus 5、curated arm、seed 9 件)

パース成功 16/18 trial は**全て verdict:"anomaly"** — curator の dip タイルをそのまま
追認しており、reject (none) は 0 件。**haiku と同じ結果**: 「上位モデルなら curator の
誤検知を却下できる」という対策B の仮説はこの 9 seed では支持されなかった (ceiling not broken)。

Opus の 2 trial (seed 36, 89) はパース不能。当初「`max_tokens:512` を使い切った」と誤診断
したが、実際の応答長は seed36 が 100 文字 (≈25 token)、seed89 が 0 文字で、
どちらも 512 token の枠に遠く及ばない時点で生成が止まっていた。原因は max_tokens
枯渇ではなく、API 側の別の `stop_reason` (未記録のため不明、`refusal` 等の可能性) と見られる。
`anthropic-ask.ts` は現状 `stop_reason` を記録していないため確定診断ができておらず、
次のセッションで記録を足してから追跡する。`maxTokens` のデフォルトは 512→1024 に
上げておいた (無関係だが安全側の変更として先に実施)。

### 解釈上の注意

16/18 という結果は L3 (ClaudeBrain) の前提を弱める方向の知見であり、L3 に進む前提を
覆すものではない — 対策B は「curator の較正欠陥をモデルが自力で見抜けるか」という
狭い問いへの答えであって、「ClaudeBrain に価値が無い」という結論ではない
($Q 操作という ClaudeBrain の中核機能はここでは一切問うていない)。
09-07-28 の想定どおり、この結果自体が qualitative に決着する類のものであり、
1 つでも reject が出れば ceiling break だったが、今回は 0 件だった。

### 残課題 (更新)

- **`anthropic-ask.ts` に `stop_reason` の記録を追加**し、seed36/89 の空/途中切れ応答の
  原因を特定する (次点の作業。追加の API 呼び出しが要る可能性あり)
- 対策B の 16/18 という結果を L3 着手判断にどう反映するかはユーザ判断待ち
- `decay` / `agg_func` は未着手 (変わらず)
- overlay の存在意義は依然未解決
- grouping 時の適正 window_ms (見送り、変わらず)

## 2026-08-17 — 対策B パース失敗の原因特定 (thinking ブロックが max_tokens を食う) + レビュー由来の修正

前節の残課題「seed36/89 の空・途中切れ応答の原因特定」を実施。併せて直近実装のレビューで
見つかったバグを 3 件修正した。テスト 210 → 215 件。

### 原因: Opus 5 の thinking ブロックが output token 予算を消費していた

`anthropic-ask.ts` に `AskMeta` (`stop_reason` / `contentBlockTypes` / `outputTokens` /
`textLength`) を追加し、失敗した 2 seed だけを再実行 (`--seeds=36,89` を新設)。結果:

```
seed 36: contentBlockTypes=["thinking","text"] outputTokens=418 textLength=333
seed 89: contentBlockTypes=["thinking","text"] outputTokens=398 textLength=314
```

**Opus 5 は既定で thinking ブロックを出す。** `output_tokens` はその thinking を含むため、
可視テキストは全体の約 1/5 (333 文字 ≒ 85 token / 418 token) にすぎない。
初回実行の `max_tokens:512` はこの thinking と共有の予算であり、
seed36 は thinking 後に JSON 生成の途中で、seed89 は thinking だけで使い切って
テキストブロックを 1 つも出せずに打ち切られた — 観測された「100 文字で中断」
「0 文字」という 2 つの症状はどちらもこの機序に一致する。
thinking の長さは確率的なので、Opus 9 件中 2 件だけが失敗し、Sonnet 9 件が全て通った
ことも整合する。

**診断過程の誤り (記録として残す)**: 初回に「max_tokens 枯渇」と当たりを付けたのは
機序として正しかったが、その後「可視テキスト 100 文字 ≒ 25 token で 512 に遠く及ばない」
という文字数計算で自ら否定し、`refusal` 等を疑う方向に誤誘導した。
**可視テキストの文字数から output token 消費を推定してはいけない** — thinking や
他のブロックが同じ予算を引く。なお当時の `stop_reason` は未記録なので、
上記は強い推論であって確定ではない。今後は記録されるため再発時は即断できる。

### 副次的だがより重要な発見: モデルはタイルを吟味した上で追認している

再実行で得た `reason` (対策E のフィールド) が実質的だった:

> One window at t=2005016 has a pass rate of 0.891 versus the reference baseline of 0.956
> (~2.9σ, ~3 standard errors for n=92), while neighbouring windows (e.g. 0.958 at t=2004016)
> stay at baseline — an isolated short drop rather than a sustained level change.

σ 値・近傍窓との比較・「持続的な水準変化ではなく孤立した短い低下」という形状判断まで
書いており、**タイルを転記しているのではなく評価している**。それでも verdict は anomaly。

つまり ceiling が破れないのはモデルが怠慢だからではない。**提示された情報の範囲では
2.9σ の dip を異常と読むのは正しい** — プロンプトは「これは 10 窓を検査して選ばれた
1 枚である」という多重比較の文脈を一切伝えていないからだ。これは 07-28 の対策A 検討で
挙げられていた選択肢「閾値は動かさず、タイルに『N 窓中の 1 本』という文脈を明示して
判断は Brain に委ねる」が、実際に効きうることを示唆する。対策A では閾値補正 (Šidák) の
方を採ったが、**Brain に多重比較の文脈を渡す道は別途残っている**。

### レビューで見つけた修正 3 件

1. **`effectiveWindowMs` の factor 二重適用** (`dashboard.ts`) — `lens.window_ms ?? fallback`
   に factor を掛けていたが、fallback 側 (`LensResult.window_ms`) は applyLens が既に
   掛けた後の値。`window_ms` を宣言せず `downsample_factor` だけ持つレンズで
   実効 3000ms が 9000ms と算出される。index.ts の bootstrap 経由では踏まないが、
   **`{downsample_factor: N}` だけを書く $Q writer — まさに L3 の ClaudeBrain — が踏む**。
   `window_ms` 未宣言時は fallback をそのまま返すよう修正
2. **`--seeds=` (値が空) が seed 0 として通る** (`run-ab-strategy-b.ts`) — `Number("")` が 0 で
   `Number.isInteger(0)` が true のため。空文字チェックを追加
3. **スクリプトの import 時副作用** (`run-ab-strategy-b.ts`) — `parseArgs` を import した
   テストが `main()` を実行してしまい、全 assertion が通るのに suite が exit 1 で落ちた。
   `import.meta.url === pathToFileURL(process.argv[1]).href` のエントリポイントガードを追加

併せて `run-ab-strategy-b.ts` の集計を `N rejected / N confirmed / N unusable` 形式に変更。
従来は「no trial rejected a tile」としか言わず、16 件追認 + 2 件パース不能を
「18 件全部が追認」と読ませる報告になっていた。

### 残課題 (更新)

- **thinking ブロックの本文は捨てている** — `contentBlockTypes` に型は記録するが中身は
  破棄。対策E の `reason` は自己申告だが thinking は実際の推論過程であり、
  「読んだだけか吟味したか」の判別には thinking の方が直接的な証拠になる。
  記録するかは記録サイズとの兼ね合いで判断待ち
- **多重比較の文脈をプロンプトに足した場合の再測定** — 上記の発見から導かれる新しい実験。
  「N 窓中の 1 本」を明示したら reject が出るかは、対策B の問いへのより公平な検証になる
- 対策B の結果を L3 着手判断にどう反映するかはユーザ判断待ち
- `decay` / `agg_func` は未着手 (変わらず)
- overlay の存在意義は依然未解決
- grouping 時の適正 window_ms (見送り、変わらず)

## 2026-08-17 — 多重比較コンテキスト実験の整備 (`selection` + 第3アーム)

前節の発見「モデルは吟味した上で追認しており、提示に多重比較の文脈が無いことが効いている
可能性」を、実際に検証できる形に整備した。**実行 (課金) はしていない** — 整備までで区切る。
テスト 215 → 225 件。

### `SnapshotPackage.selection` — package を自己記述的にする

`curate()` は family size (`scorableCount`) と Šidák 補正後の閾値を内部で計算して**捨てて**
いた。結果、Brain 向けの成果物である package が「このタイルは N 比較中の 1 本である」という、
対策A が内部で補正していたまさにその文脈を述べられない構造になっていた。

`selection: { scoredWindowCount, baseZThreshold, effectiveZThreshold }` を追加。
`globalStats.windowCount` は**参照窓**の数であって family size ではない (両者を混同すると
family を誤る) ので別フィールドにした。`curate()` の return は 1 箇所なので、空 package でも
必ず載る (読み手が「無いのか 0 なのか」を推測せずに済む)。

### 第3アーム `curated_context`

`Arm` を `raw | curated | curated_context` に拡張。新アームは curated の**厳密な上位集合**で、
末尾に選定文脈を 1 段落足すだけ (テストで `startsWith` を pin してある — 他の差分が混入したら
測っているものが変わる)。

**渡すのは `scoredWindowCount` と `baseZThreshold` だけで、`effectiveZThreshold` は渡さない。**
補正後の閾値を渡すことは curator の**結論**を渡すことであり、モデルがそれに同意しても
07-28 の再分析が暴いた転記の交絡 (「提示形式が効いた」ように見えて実は curator の判定を
写していただけ) を繰り返すだけになる。N と素の閾値だけ渡し、多重比較の推論自体は
モデルにやらせる — それが検証対象だからだ。テストで補正値と補正手法名の非混入を pin してある。

実際に描画される文脈:

> Selection context: these tiles were not handed to you in isolation — they were chosen by
> scanning 10 window(s) of the observation interval and flagging any window whose deviation
> from the reference exceeded a per-comparison threshold of 2.0σ. Judge accordingly.

### ランナー: `--arm=` と `--fixtures=` (偽陰性ガード)

**`fp` だけを回しても新アームの優劣は測れない** — 「何でも棄却するようになっただけ」の
アームは fp 単独では完璧な勝利に見えるが、実際には厳密に悪化している。そこで
`--fixtures=fp,rc,ar` で真陽性セット (RC/AR) も同じアームで回せるようにした。
`fp` では「棄却」が正解、`rc`/`ar` では「追認」が正解と**正解の向きが逆**なので、
集計は verdict の生カウントではなく**各 fixture の真値に対する正誤**で報告する形に変えた。
`unusable` (パース不能) は正誤どちらにも畳まず別建てのまま — 何も測っていない試行を
どちらかに数えると証拠を過大申告する。

### 次に実行すべきこと (未実行)

```sh
# 対照: 現行アーム
node dist/run-ab-strategy-b.js --arm=curated          --fixtures=fp,rc,ar <model>
# 処置: 文脈付きアーム
node dist/run-ab-strategy-b.js --arm=curated_context  --fixtures=fp,rc,ar <model>
```

判定基準: **fp の正解率が上がり、かつ rc/ar の正解率が落ちない**場合にのみ
「多重比較の文脈が判断を助ける」と言える。片方だけでは言えない。

### 残課題 (更新)

- 上記実験の**実行**は未着手 (課金を伴うためユーザ判断待ち)
- thinking ブロックの本文は依然として捨てている (型だけ記録)
- 対策B の結果を L3 着手判断にどう反映するかはユーザ判断待ち
- `decay` / `agg_func` は未着手 (変わらず)
- overlay の存在意義は依然未解決
- grouping 時の適正 window_ms (見送り、変わらず)

## 2026-08-17 — レンズチェーン: `decay` 実装 (step 形) + `agg_func` の本質的障壁が判明

チェーン順 (group_by → window_ms → downsample_factor → decay → agg_func) に従い次段の
`decay` に着手。step 形を実装し、exp 形は根拠を明示して見送った。テスト 225 → 238 件。

### 分割の根拠: step と exp は同じ「decay」でも重さが違う

- **`step(cutoff=now-60s)`** — 「1分より古いものを捨てる」(MODEL.md §229)。**純粋なイベント
  フィルタ**で、残ったイベントは従来どおり集計される。count/mean/sumSq は無加重の十分統計量の
  まま、curator の `poolStats` / `comparisonSE` は無変更。安全に実装できる
- **`exp(τ=300s)`** — イベントごとに重みが付くので、無加重の十分統計量が加重版になり、
  比較器の SE の標本サイズが**有効標本サイズ** (Kish: `(Σw)²/Σw²`) に置き換わる。
  `WindowStat` への新フィールド、`downsample` のプーリング、`poolStats`、`comparisonSE` の
  すべてに波及する = **対策A (Šidák) と同格の統計モデル変更**であり、devlog が既に公表した
  数値を動かす。専用の検証パスが要るので見送り

### 設計判断: `decay_anchor` — replay における「now」とは何か

`step(cutoff=now-60s)` の `now` を壁時計にすると、**1時間前のセグメントを再観測すると
何も残らない**。遡及的再観測はモデルの核心 (MODEL.md §5) なので、これは致命的だ。
同じレンズと同じイベントに対して実行時刻ごとに違う答えが返る — 07-29 の
「anchor が tick ごとに滑る」失敗が、窓段ではなく decay 段で再演される形になる。

そこで `align` と同じ形で **`decay_anchor: "segment_end" | "now"`** を新設し、
**再現可能な `segment_end` を既定**にした (壁時計依存は明示的に要求させる)。
文字列中の `now` は「アンカー」を指す記号として扱い、アンカーの実体はレンズのフィールドが
決める — 文書化された構文を保ちつつ、再現性の判断を読み手に見える場所に置くため。

### decay はイベント段で効かせる

MODEL.md §137 の並びは decay を window/downsample の後に置いているが、§229 が記述している
操作自体 (「古いイベントを捨てる」) はイベントに対する操作であり、イベント段で適用するのが
**カットオフが厳密になる**唯一の位置。窓単位で落とすと境界をまたぐ窓を残すか捨てるかが
不定になり、どちらもレンズが指示された内容とは違う。並びからの逸脱は意図的で、理由込みで
コードに記録した。

decay 後は**生存イベントだけ**が下流に渡る — 格子の origin も group_by の分割も生存側で組む
(落ちたイベントに格子を合わせると、レンズが観測していない場所に格子が立つ)。
ただし**格子そのものは動かない**: epoch 格子では生存集合ではなく絶対時刻が bucket 境界を
決める (テストで pin 済み)。生存集合が格子を動かしたら anchor-slide の再発になる。

### exp は throw する (黙って無視しない)

`exp(τ=...)` はパーサは理解するが `applyLens` が `RangeError` を投げる。観測層が
「指示されたのに適用しなかった段」を黙って飛ばすと、**適用されていないレンズの名前で数値を
報告する**ことになり、下流のすべての figure が誤帰属になる。失敗するより悪い。
不正な decay 文字列 (`"nonsense"`) も同様に throw する — 無フィルタで観測を続けない。

### `agg_func` — 従来の理解より重いことが判明

これまで「curator の z 検定のガウス仮定が変わる」ことを理由に見送ってきたが、調査の結果
**より本質的な障壁**が見つかった:

**median / percentile は十分統計量からプールできない。** 2 窓の median をマージしても
merged median にはならない。ところが `downsample` のプーリングも参照レンズのプーリングも、
どちらも「count/sum/sumSq から厳密に合成できる」という**分解可能性に依存している**。
つまり `agg_func: "median"` と `downsample_factor` の組み合わせは、現設計では
**数学的に整合しない** — 近似が悪いのではなく、定義が噛み合わない。

実装するなら生値保持か sketch (t-digest 等) が要り、これは `WindowStat` を
「十分統計量の要約」から別のものに変える設計変更になる。mean 系 (mean/sum/count) に
限定すれば分解可能性は保たれるので、そこだけ先に切り出す道はある。

### 残課題 (更新)

- `decay` の **exp 形** (加重統計 + 有効標本サイズ、対策A と同格の検証が要る)
- `agg_func` — mean 系に限定した部分実装なら分解可能性を保てる。median/percentile は
  `WindowStat` の設計変更を伴う
- **decay をライブ coarse view に配線するかは保留** — `liveSpans` は
  「観測スパンはちょうど `LIVE_REFERENCE_WINDOW_COUNT` 窓に解決する」前提で組まれており、
  decay がイベントを間引くとその保証が崩れる。decay の自然な居場所は replay /
  incident triage レンズであってライブ粗窓ではない。配線するならスパン幾何の側も見直しが要る
- 多重比較コンテキスト実験の実行は未着手 (課金、ユーザ判断待ち)
- thinking ブロックの本文は依然として捨てている
- overlay の存在意義は依然未解決

## 2026-08-17 — `decay` 実装のレビュー: 記述漏れていた 3 つの問題 (うち 2 つ未対策)

「問題点や対策は十分に記述してあるか」という問いを受けて自己レビュー。**3 件の記述漏れ**が
見つかった。うち 2 件はコード側の対策も未実施なので、判断材料として残す。

### 問題 1 (未対策・最重要): 強い decay は「盲目」を「静穏」として報告する

RC 形の fixture (参照 30s / バースト p=0.60) でカットオフを振った実測:

| cutoff | 参照イベント数 | `referenceUsable` | scorable N | dip |
|---|---|---|---|---|
| 30s | 3000 | true | 10 | 17.06σ |
| 5s | 474 | true | 5 | 16.05σ |
| 2s | 208 | true | 2 | 16.37σ |
| 1s | 98 | true | 1 | 11.19σ |
| 500ms | 46 | true | 1 | 13.18σ |
| **200ms** | **18** | **true** | 1 | **NONE** |

200ms で 17σ の dip が**完全に消える**のに `referenceUsable` は **true のまま**。参照に 18
イベント残っていて「分散が存在する」ゲートは通ってしまうからだ。結果、タイル 0 件が
「調べた、異常なし」と読める — 実際には「削りすぎて比較できなくなった」のに。

これは**プロジェクトが discipline を設けているまさにその失敗** (silence vs blindness) に、
`referenceUsable` がカバーしていない経路で到達する。厳密には decay 固有ではなく
「参照が痩せた時に警告する術が無い」という既存の弱点だが、**decay はそこへの近道を作った**。
現状ガードは無い。対策案: 参照の有効イベント数が閾値を下回ったら package に申告させる
(スコアリングではなく報告なので統計モデルには触れない)。

### 問題 2 (未対策): `exp` の throw がライブ tick ループに到達しうる

`applyLens` が `RangeError` を投げる設計自体は正しい (黙って無視すると適用していない
レンズの数値を報告することになる) が、**投げた先が問題**:

- `index.ts` の `setInterval` コールバックには **try/catch が無く**、
  `process.on("uncaughtException")` も無い → 例外は**プロセスを落とす**
- $Q は書ける: dashboard の `/control/*` からも、Brain 提案の
  `registry.set(d.qProposal.scope, proposedParams)` (index.ts:108) からも
- そして **MODEL.md §183 の例示行そのものが `"decay": "exp(τ=300s)"` を含む** —
  設計文書どおりに $Q 行を書いた人がサーバを落とすことになる

既存の throw (`window_ms<=0`・不正な `downsample_factor`) も同じ露出を持つので decay が
作った穴ではないが、**decay は踏みやすさを桁で上げた**。対策案は 2 つ: (a) tick ループに
try/catch を入れて 1 tick 落として継続、(b) $Q 書き込み時にレンズを検証して不正な行を
そもそも受け付けない。(b) の方が設計として正しい (読むたびに落ちるのではなく書いた時に
弾く) が範囲が大きい。

### 問題 3 (記述済みに修正): decay は参照側も削る

curator は観測と参照を比較し、`index.ts` / `dashboard.ts` は**同じレンズを両方に渡す**ので、
参照も自分のセグメント末尾から削られる。5s カットオフで参照が 3000 → 474 イベント (84%減)。

ただし**検出への影響は小さかった** (17.06σ → 16.05σ、30 seed で検出率は不変)。理由は
`comparisonSE = sqrt(var_ref × (1/n_w + 1/n_ref))` が観測窓自身の count に支配されるため
(n_w≈100 に対し n_ref は 474 でもまだ十分大きい)。加えて family が 10→5 に減ると Šidák の
バーも 2.83→2.60 に下がるので、2 つの効果が部分的に打ち消し合う。
**この打ち消しは今回の geometry での話であって一般には成り立たない** — 前提として持たないこと。

`lens.ts` の `applyDecay` doc に 1・3 を記載済み。

### この 3 件を踏まえた残課題の優先度

1. **参照が痩せた時の申告** (問題 1) — 報告のみなので統計モデルに触れない。安全に入れられる
2. **不正 $Q でプロセスが落ちる経路** (問題 2) — decay に限らない既存の露出
3. `decay` の exp 形、`agg_func` (変わらず)

## 2026-08-17 — 対策(b): $Q 書き込み時のレンズ検証 (前節の問題 2 を解消)

前節「問題 2: `exp` の throw がライブ tick ループに到達しうる」への対策。選択肢 (a)
tick に try/catch と (b) 書き込み時検証のうち、**(b)** を採った (ユーザ判断)。
読むたびに落ちるのを受け止めるのではなく、そもそも不正な行を入れさせない方が設計として正しい。
テスト 238 → 259 件。

### 単一のルールブック

`lens.ts` に **`validateObserveParams(lens)`** を新設し、**`applyLens` と `QRegistry.set` の
両方がこれを呼ぶ**。検証規則を 2 箇所に手書きすると必ず片方に漏れが出る — 窓格子の読み手が
2 つに分かれていた 07-29 の失敗と同じ形なので、規則は 1 箇所に置いて呼び手を 2 つにした。

**この等価性はテストで機械的に固定した** (`q-registry.test.ts` の「one rulebook, no drift」):
18 通りのレンズについて「registry が拒否するか」と「applyLens が拒否するか」が
**完全に一致する**ことを assert する。片方だけが受理すればクラッシュ経路が再び開き、
片方だけが拒否すれば使えるレンズが書けなくなる。規則の一覧ではなく等価性を pin する。

検証で新たに塞いだ既存バグ: **`window_ms: NaN`**。`NaN <= 0` は false なので従来のガードを
すり抜け、`windowStart` が全て NaN (JSON では `null`) の窓を**黙って生成**していた。
有限性チェックを入れた。`origin` の NaN、`align`/`decay_anchor` の未知値、`group_by` が
配列でない場合も同様に拒否する。

**未知フィールドは意図的に許容**する。RuleBrain の replayRequest は `fromTs`/`toTs` を
レンズと同じ行に書き込み (index.ts)、`applyLens` は知らないフィールドを無視するので、
ここで弾くと出荷済みのフローを「レンズ自身が要求していない整頓」のために壊すことになる。

### 拒否した書き込みは痕跡を残さない

`set()` は store・history・listener 通知の**すべてより前**に検証する。registry が拒否した行が
swap history に載ると、「観測層が実際に何で構成されていたか」という history の唯一の存在理由を
偽ることになる。テストで「拒否後も前の値が生き、history が増えず、listener が呼ばれない」を固定。

### 残っていた 2 つのクラッシュ経路も塞いだ

書き込み時検証だけでは足りなかった。**書き込み自体が危険な場所で起きる**からだ:

1. **Brain 提案** (`index.ts:108`) — `registry.set` は tick の `setInterval` 内で呼ばれる。
   ここで throw すれば結局プロセスが死ぬ。**提案の適用だけを try/catch** し、拒否をログして
   その decision を飛ばす形にした。tick 全体を包んでいない — 他の失敗は今までどおり大声で
   落ちる。`BRAIN_MODE=claude` (L3) が入ると、**ルールブックが拒否するレンズを提案しうる
   筆頭が LLM Brain** になるので、ここは効いてくる
2. **HTTP ハンドラ** — Node は request handler 内の同期 throw を `uncaughtException` に送るので、
   リスナが無ければプロセスが終了する。`handle()` が `route()` を包み、`RangeError` (= 呼び手の
   入力をルールブックが拒否) を **400**、それ以外 (= こちらの欠陥) を **500** に振り分ける。
   `headersSent` の場合はソケット破棄しか手が無いので分岐している (SSE 経路が該当)

### テストが設計の穴を 2 つ捕まえた

- **`/status` がヘッダを先に書いていた** — `jsonHeaders(res); res.end(計算())` の順だと、
  失敗しうる計算の前に 200 が確定してしまい、catch には status を設定する余地が残らない
  (ソケット破棄 = 呼び手には接続エラー)。**本文を先に組んでからヘッダ**に直した
- **`/control/coarse-downsample` がルールを二重に持っていた** — ハンドラが
  「正の整数か」を自前で判定しており、registry と同じ規則の 2 つ目のコピーになっていた
  (まさに避けたかった乖離源)。ハンドラは**トランスポート層の判定** (「そもそも数値か」) だけを
  行い、意味的な妥当性はルールブックに委ねる形に変更。呼び手にはルールブック自身の
  メッセージが 400 で返る

`start()` は `http.Server` を返すようになった。テストがポート 0 で実起動して OS 割り当ての
ポートを読めるようにするため (固定ポートだと dev サーバや並列テストと衝突する)。

### 実地確認

- `factor=0` → `400 {"error":"downsample_factor must be a positive integer, got 0"}` (ルールブック由来)
- `factor=abc` → `400 {"error":"factor must be a number, got \"abc\""}` (トランスポート由来)
- `factor=2` → `200`、サーバ生存
- RC シナリオ実走: `replayRequest` 提案 (`window_ms`/`group_by`/`fromTs`/`toTs`) は受理され、
  replay の dip タイルは 7.65σ / 9.05σ / 4.41σ。提案の拒否はゼロ = 出荷フロー無傷

### 残課題 (更新)

- **問題 1 (参照が痩せた時の申告) は未対策のまま** — 強い decay が「盲目」を「静穏」として
  報告する件。報告のみで統計モデルに触れないので安全に入れられる。次の第一候補
- `decay` の exp 形、`agg_func` (変わらず)
- pipeline / schema レイヤーには書き込み時検証を入れていない (クラッシュ経路は observe だけ)

## 2026-08-17 — 前節の問題 1 を解消: 分散ゼロの参照が「盲目」を「静穏」と偽っていた

前節の残課題「参照が痩せた時の申告」に着手。**設計を始める前に診断をやり直したら、前節に
書いた原因分析そのものが不正確だった**ことが判明した。テスト 259 → 262 件。

### 診断のやり直し: 原因は「痩せ」ではなく「分散ゼロ」

前節では 200ms カットオフで dip が消える件を「参照が痩せたため」と書いたが、
窓ごとの内訳を出したところ違った:

```
cutoff=200ms  n_ref=18  mean_ref=1.000  var_ref=0.0000
   win 2009754  n_w=22  mean=0.455  z=-Infinity
```

減衰後の参照 18 イベントが**全て pass** になり `var_ref = 0`。`comparisonSE` は
`sqrt(var_ref × ...)` なので 0 を返し、スコアリングループの `if (!(se > 0)) continue` が
**その窓をスコアせずに飛ばす**。z は -Infinity で、タイルは 1 枚も出ない。
「参照が薄いので σ が伸びて閾値に届かない」のではなく、**比較そのものが行われていない**。

ちなみに参照有限性による SE 膨張 `sqrt(1 + n_w/n_ref)` は 30s で ×1.02、1s でも ×1.42 で、
検出力を左右する主因ではなかった。前節の「痩せ」説はここも外していた。

### 本体はフラグのバグだった (decay 固有ではない)

`snapshot-curator.ts` の該当行:

```ts
// A reference with no variance to offer cannot ground any comparison. Say so
// explicitly rather than returning an empty tile list that reads as "quiet".
const referenceUsable = refStats.count >= 2 && Number.isFinite(refStats.variance);
```

**コメントが正しい意図を書いているのに、コードがそれを実装していない。**
`Number.isFinite(0)` は true なので、「提供できる分散が無い」= まさにコメントが言っている状態が
チェックをすり抜ける。`refStats.variance > 0` を条件に追加した。

これは decay 固有ではない。pass 率の高い pass/fail ストリームでは、短い参照区間の
イベントが全て pass になることは普通に起こる — **decay は踏みやすくしただけ**。

修正後、既存 259 件は**そのまま全て通った**。つまり分散ゼロのケースでタイルは元から
出ておらず、**フラグだけが嘘をついていた**ことの裏付けになる (スコアリング挙動は不変)。

なお「分散ゼロは確実性ではなく盲目」である理由は 07-25 の Welch 形分母バグと同じ:
標本が均質でも母集団が均質とは限らず、それを確実性として扱うと**推定が最も当てにならない
時に限ってあらゆる偏差が無限に有意になる**。スコアリングループは既にそう扱っていた
(スキップしていた)。食い違っていたのはフラグだけ。

### 参照の統計的重みを package に載せた

`globalStats.eventCount` を追加。`windowCount` では物差しの重みが分からない
(3 窓は 3 イベントのことも 3000 イベントのこともある) のに、比較器が割るのは**イベント数**。
`sqrt(1 + n_w/n_ref)` で SE 膨張が計算できるので、2% の物差しと 40% の物差しを読み手が
区別できる。**報告のみ** — スコアも閾値も変えない。薄い参照を許容するかの判断は
package を読む側の仕事。

### 実験器具が動いていないことを確認

curator を触ったので、対策B の記録済み 16 trial との比較可能性を検証した:

- fp seed 集合は **22, 30, 36, 37, 48, 60, 89, 100, 114 で同一**
- RC / AR / QUIET-fp の参照はいずれも `referenceUsable: true` (1000〜1500 イベント) で、
  prompt に WARNING 行は入らない
- `eventCount` は型に足しただけで `renderCuratedArm` は参照していない → **prompt 不変**

### 残課題 (更新)

- `decay` の exp 形、`agg_func` (変わらず)
- 多重比較コンテキスト実験の実行 (課金、ユーザ判断待ち)
- pipeline / schema レイヤーの書き込み時検証 (クラッシュ経路は observe だけなので優先度低)
- thinking ブロックの本文は依然として捨てている
- overlay の存在意義は依然未解決

## 2026-08-17 — 統計モデル改善の地ならし: `count` の二役を分離 (数値は完全に不変)

`decay: exp(τ)` に進む前段。**重み付け生成器を一切入れずに**配線だけを先に通し、
「重み無し = 現在と完全一致」を証明可能な形で検証した。テスト 262 → 268 件。

### 診断: `count` は 2 つの仕事を兼務していた

`WindowStat.count` の使われ方を全部洗うと、性質の違う 2 つに割れた:

- **生イベント数** — `MIN_VALID_COUNT` ゲート、family size の数え上げ、タイルが人に見せる
  `Count: 106`
- **統計的重み** — `comparisonSE` の分母 `1/w.count`、`poolStats` の
  `mean*count` 加重とベッセル補正 `(count-1)`、`downsample` のプーリング

**この 2 つが同じ数なのは全ての重みが 1 の間だけ**であり、重み付けはここを割る。
混同したままだと「重み 0.01 のイベント 100 個」が 100 観測分の精度を主張することになる。
`spikeZThreshold` が窓ごと予算と family 予算を兼ねていた対策A 以前と同じ形の誤り。

### 構造: 何を持ち回るか

`WindowStat.weights?: { sumW, sumW2 }` を追加 (**重み付きレンズの時だけ存在**。
無い = 全て重み 1 で、それは `count` が既に言っている)。

**`sumW2` を持つのであって有効標本サイズ自体を持たない**のが要点。n_eff は**加算的でない** —
2 窓をマージすると `(ΣW_a+ΣW_b)²/(ΣW2_a+ΣW2_b)` になり、2 つの n_eff からは復元できない。
sumW と sumW2 は加算的なのでプーリングが厳密に保てる (`downsample` が count/sum/sumSq を
生イベントに戻らずマージできるのと同じ性質)。テストで非加算性を明示的に固定した。

アクセサは `weightTotal` / `weightSquaredTotal` / `effectiveN` / `kishEffectiveN` の 4 つ。
最初 `w.weights?.sumW2 ?? w.count` が 3 箇所 (downsample / poolStats / step run) に複製されて
しまったので、アクセサに切り出した — 例の乖離パターンをその場で潰した。

### 統計式: reliability weights であって frequency weights ではない

減衰の重みは「そのイベントが w 回起きた」ではなく「そのイベントの関連度が w」なので、
分散の分母はベッセルの `ΣW - 1` ではなく **`ΣW - ΣW²/ΣW`** (reliability weight 版)。
重み 1 なら `ΣW²/ΣW = n/n = 1` なので `n - 1` に**厳密に一致する** — つまり現行式の一般化に
なっている。frequency 形を使うと減衰の効いたプールの分散を過小評価する。

`effectiveN` は Kish の `(ΣW)²/ΣW²`。重み 1 なら `n²/n = n` で、比較器をここ経由に
配線し直しても重み付きレンズが登場するまで**1 つも数値が動かない**。

### 検証: 厳密同一であることの証拠

- 既存 262 件が**変更なしで通過**
- 均一な重み (全部 0.5 など) では n_eff が観測数と一致 = 一律の減衰は精度を失わない。
  **重みの「ばらつき」が精度を食う**という Kish の性質を固定
- 重みモーメントの分割プーリングが生イベントからの計算と一致 (1e-12 以内)
- 重み無しの窓は `weights` フィールドを**構造的に持たない** (deepEqual が通る)
- **セッション前半で記録した実測値を再現**: decay カットオフ別の dip が
  30s→17.06σ / 1s→11.19σ / 500ms→13.18σ / 200ms→NONE で**全て一致**
- 対策B の fp seed 集合も不変 (22,30,36,37,48,60,89,100,114)

### 次段 (exp 減衰本体) に残る作業

配線は通ったので、残るのは**重みを作る側**と**較正の再測定**:

1. `aggregate()` が `exp(-age/τ)` で重みを計算し `weights` を埋める (アンカーは
   `decay_anchor` の既定 `segment_end` — 壁時計だと replay が再現しない)
2. **較正の再測定が必須** — 対策A は「窓数 N が増えると package 単位の誤警報率が
   積み上がる」を Šidák で潰したが、重み付けは有効標本サイズを変えるので
   実効的な閾値も動く。QUIET (帰無) ストリームでの package 単位誤警報率を測り直し、
   設計値に留まっているかを確認しないと「較正が保たれた」とは言えない。
   対策A の時は使い捨てスクリプトで測ったが、**この測定を常設化する**のが筋 —
   curator が 29% の誤警報率を抱えたまま出荷できたのは、その測定が常設で無かったため

## 2026-08-17 — 較正測定の常設化 + **未知の較正ズレを検出** (歪度による dip 側の過剰発火)

前節の残課題「較正測定の常設化」を実施。**常設化した初回の測定で、これまで知られていなかった
較正ズレが 1 件見つかった**。テスト 268 → 273 件。

### 常設化の形

`server/src/calibration.ts` に測定本体、`calibration.test.ts` に常設チェック。設計上の要点:

- **レンズを引数に取る**。検出器の較正は「どう集計したか」に対する性質なので一度きりでは
  答えられない。`decay: exp(τ)` は有効標本サイズを変える = 実効閾値を動かすので、
  その較正は**測り直さないと保証できない**。レンズを渡せる形にしてあるので一行で問える
- **設計目標を式から導く**。`familyWiseAlpha(baseZ)` を `snapshot-curator.ts` から export し、
  ゲートが使うのと同じ式で目標値を出す。誰かが昔測って貼り付けた数字とは比較しない
- **両方向を測る**。誤警報だけを縛ると「何も検出しない検出器」が満点を取る。
  対策D が測ったとおり Šidák は family-wise alpha を保つ設計であって検出力を保つ設計ではない
- **参照が使えない試行は分母から除外**し別建てで数える。盲目の試行は「発火しなかった」のでは
  なく「発火できなかった」ので、分母に入れると率を良く見せてしまう (沈黙と盲目の区別)
- seed 固定なので**決定的** — 帯を張ったテストがコイン投げにならない

対策A の実測値 (31 seed で 2/31 = 6.5%) を**正確に再現**したので、測定自体の妥当性は取れている。

### 見つかったズレ: 設計 4.55% に対し実測 6.85% (n=2000、約 4.9σ)

seed を増やすと設計目標から一貫して上振れした。内訳を取ると原因が出た:

| 分布 | 誤警報率 | dip : spike |
|---|---|---|
| Bernoulli p=0.95 (**出荷ドメインの形**) | **6.85%** | **136 : 1** |
| Bernoulli p=0.50 (対称) | 4.65% | 39 : 54 |
| uniform[0,1) (対称、連続) | 3.95% | 45 : 35 |
| 設計値 | 4.55% | 均衡 |

**対称データでは curator は正しく較正されている。** Šidák の予算配分も標準誤差も正しい。
ズレるのは**歪んだ分布のときだけ**で、超過分はほぼ全て dip 側に出る。

機序: パス率 0.95 では窓平均 (n≈100) の標本分布が**左に歪む** (上は 1.0 で頭打ち、下には
伸びる)。z 検定の正規近似は下側裾の確率を過小評価するので、dip が名目 alpha より高頻度で
発火する。136:1 という非対称がそれを直接示している。

step タイル説 (対策A が Šidák のスコープ外にした) は**否定された** — 2000 試行で step は 0 件、
137 件すべてが補正済みの spike/dip だった。

### なぜこれが効くか

パイロットのドメインはまさにこの歪んだ領域にいる (pass/fail、高パス率)。しかも
**RC/AR シナリオはどちらも dip の話**で、較正がずれているのは正確にその dip 側。
さらに**対策B の偽陽性 seed は 9 件すべて `dip` タイル**だった — LLM 実験が土台にしていた
「curator の誤検知」は、この歪度ズレの現れだったことになる。

### 次段の候補: 歪度補正 (第三モーメント)

アーキ的には今回の重み付け地ならしと同じ形で入る:

- `Σx³` は**十分統計量で、加算的**。`sumSq` と全く同じ性質でプールできる
  (`downsample` も参照レンズも壊さない)
- **ドメイン非依存を保てる**。arcsine 変換のような「値は比率である」前提の手当ては
  `lens.ts` が明示している「value は任意の数値フィールド」という設計を壊すので採らない。
  第三モーメントからの補正なら任意の数値で成立する
- 検証手段は**今回作った常設測定がそのまま使える** — これが測定を先に常設化した理由

**実装は次のパスに回す。** 測定を常設化する前にモデルを触るのは、対策A 以前と同じ順序の
誤りになる。順番は「測れるようにする → 直す → 同じ測定で確かめる」。

### 残課題 (更新)

- **歪度補正 (上記)** — 統計モデル改善の次の一手。測定基盤は用意済み
- `decay` の exp 形 — 配線 (重み) は地ならし済み、残るのは重み生成器と較正の再測定
- `agg_func` (変わらず)
- 多重比較コンテキスト実験の実行 (課金、ユーザ判断待ち)

## 2026-08-17 — 歪度ズレの追跡: **補正は否定、真因は「到達不能な裾」** → 申告する形で実装

前節で見つけた「設計 4.55% に対し実測 6.85%」を追いかけた。当初の計画 (第三モーメントによる
歪度補正) は**測定の結果として却下**し、代わりに真因そのものを package に申告させた。
テスト 273 → 276 件。

### 却下: Cornish-Fisher 補正は効かない (測定済み)

Bernoulli(0.95) 窓平均の標本分布を直接シミュレートし、一次・二次の CF 補正で
目標 0.500% (Šidák N=10 の両側 alpha) にどれだけ近づくかを測った:

| n | 無補正 | CF 一次 | CF 二次 |
|---|---|---|---|
| 50 | 1.198% | 0.327% | 0.327% |
| 100 | 0.425% | 0.139% | 0.738% |
| 200 | 0.632% | 0.503% | 0.503% |
| 400 | 0.454% | 0.378% | 0.378% |

**無補正の値が n に対して単調ですらない。** 滑らかな歪度効果なら単調に減るはずで、
そうなっていないのは別の機序が支配しているということ。CF は n=200 では当たるが
n=50/100 では大きく外し、二次項は一次より悪化する場合すらある。**入れれば良くなる保証が無い**
ので却下した。

### 真因: 標本分布が「格子」で、上側は閾値に**構造的に届かない**

到達可能な z を列挙すると明快だった (閾値 -2.807 付近):

```
n= 50: ..., -2.920, -2.271
n=100: ..., -2.753, -2.294      ← -2.807 は -2.753 と -3.212 の隙間に落ちる
n=200: ..., -2.920, -2.596
```

Bernoulli 和は格子なので、達成可能な z の間隔は `1/(σ√n)` — p=0.95, n=100 で **0.459σ**。
名目閾値がどの格子点の間に落ちるかで実効閾値が跳ね、それが上表の非単調性の正体。
滑らかな補正が閾値を連続的に動かしても、**格子点をまたぐまで発火率は変わらない**。

そして上側はもっと深刻: 窓平均は**ストリームの最大値を超えられない**。p=0.95 では
上限 1.0 で、n=100 のとき `(1.0-0.95)√100/0.218 = +2.294σ`。
**補正後閾値 2.807σ に構造的に届かない。** spike は物理的に発火不可能だった。
136 dip : 1 spike の正体はこれで、データの性質ではなく**検出器の幾何**だった。

### 実装: 到達不能な裾を申告する (`SnapshotPackage.unreachableTails`)

これは**このプロジェクトの原則そのもの**だと気付いた —「発火できなかった裾について沈黙する」のは
`referenceUsable` が防いでいる silence-vs-blindness を、package 全体ではなく**方向**に対して
やっているだけ。`referenceUsable` は「比較が可能だったか」に答え、これは「spike が可能だったか」に
答える。両者は分離する: 物差しは完璧でも片側だけ構造的に報告不能ということが起こる。

判定材料は `WindowStat.range: {min, max}` (新規)。**min/max は結合的にプールできる**
十分統計量 (min of mins, max of maxes) なので downsample も参照プーリングも壊さない。
そして**値が何を意味するかを一切仮定しない** — arcsine 変換や `[0,1]` 決め打ちは
「value は任意の数値」という lens.ts の契約を壊すので採らなかった。
観測された範囲から導くので**保守側に外れる**: 真の上限は観測最大値以下なので、
申告した不到達性は少なくとも実際と同等以上に成立する。

**報告のみ。閾値もタイルも一切動かさない。** 「どちら側の答えが最初から出せなかったか」を
言うだけで、"no spikes" を証拠として読むのをやめさせる。

実測: パス率 0.95 で `spike: attainable 2.49σ / required 2.83σ` が申告され、
パス率 0.5 では何も申告されない (対称なら両側とも届く = 較正が合っていた分布と一致)。

### 6.85% そのものは解消していない

到達不能の申告は**説明であって修正ではない**。誤警報率は依然 6.85%。ただし内訳が
分かった以上、次に取り得る手は具体的になった:

- 到達可能な裾にだけ alpha を配分する (上側が届かないなら両側 alpha を下側に寄せるのは
  「正しい」が、それは誤警報率を**上げる**方向なので単純ではない)
- 格子の粗さそのものに対処する (連続性補正)。ただし上表のとおり効果は n に強く依存する
- **どちらも測定基盤 (`calibration.ts`) の上で検証できる** — これが測定を先に常設化した理由

### 残課題 (更新)

- 6.85% の解消そのもの (上記 2 案、いずれも要測定)
- `decay` の exp 形 — 重み配線は済み、残るは重み生成器と較正の再測定
- `agg_func` (変わらず)
- 多重比較コンテキスト実験の実行 (課金、ユーザ判断待ち)

---

## 2026-08-17 (続) — 6.85% の解消: **連続性補正**。正確検定は測って却下

前節で残した 2 案を両方 `calibration.ts` の上で測った。まず**測定ハーネスを実カーテータで
検証**してから変種を比べた (V0 再実装が実カーテータと 73/1000 完全一致)。これが無いと
「変種が良い」のか「ハーネスが違う」のか区別できない。

### 案1「到達可能な裾に alpha を配分」は測定で却下

上側が届かないなら両側 alpha を下側に寄せる — 論理は正しいが**閾値を下げる**操作なので、
誤警報率が高すぎる問題には逆向きだった。実測 7.30% → **12.60%**。
前節で「単純ではない」と書いた懸念が、そのまま数字で出た。

### 案2「連続性補正」を採用

窓平均は連続量ではない。n イベントの窓は n+1 通りの値しか取れず、間隔は `(max-min)/n`。
ゲートはその階段のどこかに落ちる。この粗さが誤警報の主因で、**Cornish-Fisher が失敗したのは
モデル化しようとした誤差が滑らかではなかったから**だった (前節)。

偏差の絶対値から**平均の格子半歩** `0.5 × latticeStep / count` を引いてからゲートに掛ける。
符号は動かさない、0 を越えて引かない。ゲートを**通りにくくする**方向で、
これが設計値を超えている率に必要な向き。

**格子は仮定せず検出する。** 全イベントが min か max なら、平均が混合比を決め、二乗平均が従う:

```
E[v]  = min + q·(max-min)
E[v²] = min² + q·(max²-min²)
```

`sumSq/count` がこの第二式と一致するかを見るだけ。両方とも既に十分統計量として持っている。
これで**ドメイン非依存が保てる** — pass/fail だと仮定するのではなくデータに問う。
重み付きレンズ下では null を返す (加重和は格子に載らない)。

`magnitude` は**生の z のまま**。補正は裾確率に属し、Brain が読む効果量には属さない
(Šidák を magnitude に畳み込まなかったのと同じ理由)。
`collectUnreachableTails` も同じゲートを通す — ここだけ別の問いを立てると
到達可能な裾を不到達と申告し始める。

### 実測 (2000 seed、design 4.55%)

| 形状 | 補正前 | 補正後 |
|---|---|---|
| p=0.95, ~20 events/窓 | 13.45% | 6.90% |
| p=0.95, ~50 events/窓 | 8.95% | 5.25% |
| **p=0.95, ~100 events/窓 (出荷形状)** | **6.85%** | **4.40%** |
| p=0.95, ~200 events/窓 | 6.15% | 4.40% |
| p=0.50, ~100 events/窓 | 4.65% | 2.90% |
| p=0.99, ~100 events/窓 | 14.60% | 8.10% |
| **連続 uniform[0,1]** | **3.95%** | **3.95%** (dip/spike 内訳まで完全一致) |

出荷形状は設計値に着地。連続データでは格子判定が降りて**ビット単位で同一** —
補正が自分で切れることの実測。

**閉じ切っていない所も記録する**: p=0.99 と薄い窓 (~20 events) はいずれも半減したが
まだ設計値超。半歩は一次項であって誤差全体ではない。対称データは今度は 2.90% と
**下げすぎ** — 補正は歪度ではなく格子から導かれるので、近似が困っていない対称形にも掛かる。
これが歪んだ側を直した代償。両方 `calibration.test.ts` に固定した。

### 案3「正確検定」も測って却下

二値と検証できるなら 2×2 表なので Fisher 正確条件検定が使える。設計値を一度も超えず
(最大 4.20%)、上側が到達不能な問題まで部分的に治る。だが**検出力を半減させた**:

| バースト | V0 | 連続性補正 | Fisher 正確 |
|---|---|---|---|
| 0.95→0.60 | 100% | 100% | 100% |
| 0.95→0.90 | 52.5% | 44.3% | **27.4%** |
| 0.95→0.92 | 27.0% | 21.1% | **10.0%** |

離散性による保守性の代償で、過警報を潰すために回帰検出を捨てる取引になる。
パイロットの目的は回帰の検出なので、限界効果量での検出力半減の方が重い欠陥と判断した。
連続性補正の 52.5%→44.5% も代償だが、桁が違う。**測った上で選んだ**ことを残す。

### 副作用 (重要): A/B 計測器の fp シード集合が動いた

`findQuietFalsePositiveSeeds` は「QUIET データでカーテータが誤警報するシード」を選ぶ。
補正でカーテータが発火しにくくなった結果、集合が変わった:

```
旧: 22, 30, 36, 37, 48, 60, 89, 100, 114
新: 22, 48, 60, 114, 166, 220, 227, 251, 278
```

**旧セット 9 件中 5 件 (30/36/37/89/100) が誤警報しなくなった** — 選抜対象そのものが消えた。
これは修正が効いていることの最も直接的な証拠だが、同時に
**今後の対策B 実行は記録済み 18 trial 実行と比較不能**であることを意味する。混ぜて論じるな。

信号側 fixture は無傷 (RC 35.18/38.00σ、AR 21.4〜23.5σ、QUIET 沈黙)。
0.4σ 程度の補正では桁が違う。

### 残課題 (更新)

- p=0.99 / 薄い窓の残差 (半減したが設計値超。二次項が要る領域)
- 対称データの過補正 (2.90%)
- `decay` の exp 形 — 重み配線は済み、残るは重み生成器と較正の再測定
- `agg_func` (変わらず)
- 多重比較コンテキスト実験の実行 (課金、ユーザ判断待ち)。**fp シード変更後の再測定になる**

---

## 2026-08-17 (続々) — `decay: exp(τ)` 実装。**加重が連続性補正を黙って切っていた**

L4 レンズチェーンで最後まで残っていた `decay` の exp 形を実装。
重み配線 (WindowStat.weights / effectiveN / poolStats / comparisonSE) は前段で済んでいたので、
残っていたのは**重み生成器**と、レンズごとに問い直さなければならない**較正の再測定**。

### 実装

- `applyDecay` が「フィルタ」から「フィルタ **または** 重み関数」を返す段になった (`DecayStage`)。
  step は事象を落とす、exp は**何も落とさず** `exp(-age/τ)` を配る。両形とも**セグメント単位**で
  anchor を解決する — group ごとに解決すると anchor-slide の group 版になる (テストで固定)
- `aggregate` が加重十分統計量を出す: `mean = Σw·v/ΣW`、`sumSq = Σw·v²`、`sumW`/`sumW2`。
  `weightOf === null` のときは `weights` フィールドを**そもそも emit しない** — 無加重レンズの窓は
  加重導入前とバイト同一のまま
- 重みが全部 0 に underflow した窓は**落とす** (age > ~745τ でしか起きない)。NaN の mean を
  出すと、その窓が入る全ての pool が汚染される
- `τ=0` は書込時に拒否 (anchor の 1 事象以外が全部 0 になる)
- `range` は**生値**の min/max のまま。加重平均も値の凸結合なので `collectUnreachableTails` の
  上限論は加重でもそのまま成立する

### 測ってわかったこと (2000 seed、p=0.95、~1000 ev/span)

**最初の実装は「加重窓では格子を検出しない」だった** (加重和は格子上に無い、という一見もっともな理由)。
これは**測って誤り**と判明した:

| lens | 誤警報 (格子検出なし) | 誤警報 (加重に一般化後) | power 0.95→0.90 |
|---|---|---|---|
| 無加重 | 4.4% | **4.4%** (不変) | 44.5% |
| exp(τ=30s) | 7.1% | **4.5%** | 52.4% → 44.6% |
| exp(τ=10s) | 7.5% | **4.8%** | 51.6% → 44.5% |
| exp(τ=5s) | 7.9% | **5.3%** | 50.4% → 44.2% |
| exp(τ=2s) | 9.6% | **6.6%** | 46.5% → 40.1% |
| step(cutoff=5s) | 4.7% | 4.7% | 47.9% |

τ=30s (スパンの 3 倍) の 7.1% / 52.4% は、**補正導入前の 6.85% / 52.2% とほぼ一致する**。
つまり加重レンズが gate に対してやっていたのは「連続性補正を切ること」**だけ**だった。

**二値性の恒等式は加重でもそのまま成り立つ**。w を重みとして
`Σw·v = min·W + (max−min)·W_max`、`Σw·v² = min²·W + (max²−min²)·W_max` なので、
`W_max` を消去すれば count を **総重み W** に置き換えただけの同じ式になる。
`detectLattice` を W ベースに書き換え、`gateZ` の除数を `count` → `effectiveN` にした
(無加重では厳密に同値。加重では重みのばらつきの分だけ**過補正側**に寄る保守的な選択)。

### τ が小さいときの残差 6.6% は加重固有ではない

exp(τ=2s) は 10s スパンに対して短すぎて、参照の**有効標本**が落ちる (実測: 事象数 1000 は
そのままで n_eff 1000 → 387)。事象密度を 4 倍にすると 6.6% → **4.0%**。
同じ密度変更で**無加重レンズも 4.4% → 3.4%** と動くので、これは既に記録済みの
「薄い有効標本」領域の残差であって、加重が持ち込んだものではない。

### 窓自身の精度はほとんど落ちない (解釈の前提)

Kish の有効標本サイズは**スケール不変**なので、窓を丸ごと一様に減衰させても
その窓自身の n_eff は減らない (実測: 2 分古い 50 事象の窓で sumW < 10、n_eff > 49.9)。
exp decay が効くのは **pool の中での取り分**であって、観測窓の標準誤差ではない。
τ=2s でも窓内 (1s) の重み比は exp(-0.5)=0.61 までしか開かず n_eff/count は 99.5%。
**σ を読む前にこれを知らないと、減衰させたのに検出力が落ちない理由が説明できない。**

### 計器は今回は動いていない

`gateZ` の `count` → `effectiveN`、`detectLattice` の `count` → `weightTotal` は
**無加重窓では厳密に同じ値**なので、無加重の数値は 1 つも動いていない:
誤警報 88/2000 (前回と同一の flagged 数)、RC 35.18/38.00σ、AR 21.39〜23.48σ、
fp シード集合 `22,48,60,114,166,220,227,251,278` も同一。
前回のような比較不能化は**起きていない**。

テスト 279 → **291 件**。

### 残課題 (更新)

- p=0.99 / 薄い窓の残差 (無加重・加重とも。二次項が要る領域)
- 対称データの過補正 (2.90%)
- `agg_func` — 変わらず本質的に重い。median/percentile は十分統計量からプールできず、
  `downsample_factor` と参照レンズが依存する分解可能性と数学的に噛み合わない
- 多重比較コンテキスト実験の実行 (課金、ユーザ判断待ち)。fp シード変更後の再測定になる
- exp decay の未ガード領域: 強い減衰で参照が実質無意味になっても `referenceUsable` は
  true のまま (step 形で記録した「沈黙 vs 盲目」の穴が、加重では
  **事象数が減らない分さらに見えにくい**)

### レビュー所見 (2026-08-17、exp(τ) コミット直後)

**1. 実害あり — 有効標本ゼロの窓が Šidák family を膨らませていた**

`isScorable` を新設して修正。約 414τ より古い窓は**重みの二乗が underflow** するので
`ΣW² === 0` かつ `ΣW > 0` になり、`effectiveN` が 0 に潰れる。この窓は
`comparisonSE` が Infinity なので**構造的に絶対発火しない**が、
scorability 判定が `count` だけだったため **family には数えられていた**。
実測: 発火し得る窓が 1 本しかないのに閾値が 2.00σ → **2.27σ** に上がっていた。
`exp(tau=1s)` で 7 分深いセグメントを replay すれば届く — 過去区間の再観測は
このモデルの目的そのものなので、机上の話ではない。

これは対策A の Cairn 記録に書いた第 3 の gotcha (「テスト不能な窓が family を膨らませる」) が、
低 count ではなく**重みの underflow という別経路**で再発したもの。
`count >= MIN_VALID_COUNT` が 3 箇所にコピーされていたのが温床だったので、
family サイズ・採点ループ・到達不能裾の 3 者が**同一述語**を呼ぶようにした。

**述語の設計を一度間違えた (測って修正)**: `effectiveN >= MIN_VALID_COUNT` にしたら、
健全な 3 事象窓が **n_eff 2.999998** で落ちた。加重下では窓内の事象も僅かに齢が違うので
n_eff は整数にならない。標本サイズの判定は `count` の仕事で、`effectiveN` に問うべきは
「標準誤差が**存在するか**」だけ (`> 0`)。二重に標本サイズを問うと境界の作為が入る。

**2. テストの不備 — 何も検証していない assertion**

exp 形の再現性テストが `deepEqual(applyLens(e,l), applyLens(e,l))` で、
純関数を 2 回呼んで比べているだけだった。主張は**アンカーについて**なので、
壁時計アンカーとの対比 (epoch 起点の ts は `now` 基準だと全て underflow して窓が消える) に
書き換えた。step 形の同名テストにも同じ弱さがあったが、そちらは
`windows.length > 0` を見ていた分まだ意味があった。

**3. 所見だが欠陥ではない — decay は古い異常タイルを抑止しない**

Kish のスケール不変性の帰結として実測: 先頭 1 秒に埋めたバーストのタイルは
無加重 62.25σ → exp(τ=2s) **57.74σ** → exp(τ=500ms) 42.63σ。
つまり「古い異常が鬱陶しいから decay をかける」は**効かない**。
2026-07-25 finding の「粗窓 dip タイルの 24〜38 秒遅れ発火」を decay で消そうとしても
解決しないということ。効くのは参照 pool の中の取り分だけ。

修正後の再確認: 無加重 88/2000 (flagged 数まで同一)、exp(τ=30s) 90/2000、
RC 35.18/38.00σ、AR 21.39〜23.48σ、fp シード集合も不変。テスト 291 → **292 件**。

### 既知の flake — `E2E AR — agent regression` (→ 2026-08-18 に修正。**下記の機序推定は誤り**)

ドキュメント追従の確認中に `npm test` が 1 回だけ落ちた。27 連続では再現せず、
時計依存スイートだけを 20 回叩いて**2 回再現** (約 10%)。
落ちるのは `e2e-verify.test.ts` の壁時計版 AR
(`rerouteSchema fires within 5s of regression start`)。

**今回の変更とは無関係**であることは確認済み: AR の判定経路
(MockStreamGenerator → TestorAdapter → RuleBrain) は `lens.ts` を
**型 import しかしていない** (コンパイル時に消える) ので、
今回触った `applyLens` / `snapshot-curator` のコードを 1 行も実行しない。
`14a5de0 fix: E2E AR flake` が同じ flake の修正コミットなので、**取り切れていない既存問題**。

機序は `timingScale: 0.2` で 5 倍速にしたシナリオを実 `setTimeout` で 50〜200ms 粒度で
ポーリングしていること。ホストが混むと `sleep(200)` が overshoot して 5s 期限を跨ぐ。
同ファイルには仮想時計版 (`E2E AR — production-config (virtual clock)`) が既にあり、
そちらは決定論的。**壁時計版を残す価値は「実タイマーで配線が動くこと」の確認だけ**なので、
期限を緩めるか、仮想時計版に §10 のレイテンシ判定を寄せて壁時計版は配線確認に
限定するのが筋。未着手。

---

## 2026-08-18 — E2E AR フレークの修正 (上の機序推定は**誤り**だった)

計測したら上に書いた「`sleep(200)` の overshoot で 5s 期限を跨ぐ」は**外れ**。
テスト本体を複製して RuleBrain の内部状態ごと 40 回走らせた (**失敗 5/40 = 12.5%**)。
落ちる回は期限ぎりぎりで間に合わなかったのではなく、**5 秒間ずっと発火しなかった**。
`detectLag` は 0〜65ms しかなく、タイマー精度は問題ですらなかった。

### 失敗は 2 モード、根は 1 つ

| | 症状 | 実測 |
|---|---|---|
| ① ラッチ | `latched=Y` / `regTicks=33〜40` | 学習ベースラインが **1.000** に張り付き、閾値 0.900 |
| ② 閾値不足 | `regTicks=0〜1`、pass率が閾値を**上回る** | `base@reg` 0.788〜0.844 → 閾値 0.69〜0.74 |

- **①** ベースラインが 1.000 だと閾値 0.900 は agent-C の真の 0.95 から **1σ 弱**しか離れず、
  warmup 中に誤発火する。warmup ループは `brain.decide()` の**戻り値を捨てている**ので
  決定は消え、`rerouted` だけがラッチされる。以後 agent-C は閾値 0.900 を上回れず
  **recovery が来ないのでラッチが解除されない**。
  つまり**テストが、後で「出るはず」と主張するその決定を自分で捨てていた**
- **②** 逆にベースラインが低いと閾値が回帰後の 0.70 を**下回り**、regression が健全に見える

根は同じ: **ベースラインを学習する時間が無い**。`timingScale: 0.2` で baseline フェーズは
2 秒しかなく、EWMA は α=0.05 (半減期 ≈13.5 tick)。しかも t=0 から tick を始めるので
**ほぼ空の 3s 窓で EWMA が seed される**。結果 `base@reg` は 40 回で **0.765〜1.000** に散った。
検出すべき 0.70 を**閾値の分布が跨いでいる** — マージンがコイントスだった。

### 修正 2 点 (どちらも計測で必要性を確認)

1. **窓を満たしてから最初の観測をする** (`sleep(3_200)`)。seed が満杯窓 (≈0.95) になる。
   warmup 誤発火 **6/40 → 0/40** (① 消滅)
2. **generator にシードを与える**。このファイルで**唯一シード無し**だった
   (2026-08-05 に「方針判断が要る」として保留したまま)。
   `base@reg` **0.794〜1.000 → 0.955〜0.960** = agent-C の真値に収束。
   閾値 ≈0.82 に対し回帰窓 ≈0.70 で **約 3σ**。失敗 **5/40 → 0/30**

**「settle 時間を伸ばす」は測って却下**: 0/2/4/6/8 秒で閾値の下限は 0.733→0.758→0.795→0.801→0.773
と 4 秒以降で頭打ち。100ms tick でも 3s 窓なので**独立な標本は窓の入れ替わり回数
(8 秒で ≈2.7 回) が上限**。壁時計時間は効く変数ではなかった。

### 併せて: §10 レイテンシ判定を壁時計版から外した

壁時計版は `windowMs=3000 / tick=200ms`。**production 構成ではない** (仮想時計版が
`windowMs=5000 / tick=1000ms` で §10 を決定論的に判定済み)。つまり壁時計版の
レイテンシ値は最初から §10 の production 値ではなく、**ホスト負荷を測っていた**。
残す価値は「実タイマーで配線が通ること」なので、テスト名をそれに改め、
判定は「決定が届くこと + 決定が発火根拠 (`passRate < threshold`) を持つこと」にした。
猶予は 8s と広く取る (時刻ではなく到達を主張するので、狭くしても負荷を再輸入するだけ)。

実測: 単体 50 連続 green、フルスイート 7 連続 green (292 件)。
**代償**: 窓を満たす 3.2 秒ぶんこのテストが遅くなった (約 4s → 約 8s)。

---

## 2026-08-18 — L3 本体: `ClaudeBrain` + shadow 併走 (`BRAIN_MODE=claude`)

L3 の核心は「LLM が dip を分類できる」ではなく **「LLM が $Q を操作する」**。
なので ClaudeBrain のプロンプトは**レンズの語彙そのもの**を教え、
`replayRequest` に `window_ms` / `group_by` / `downsample_factor` / `decay` /
`decay_anchor` / `align` / `origin` を載せさせる。保持した生データを別レンズで
見直す — MODEL.md §5 の操作を、ルールではなくモデルが起動する。

テスト 292 → **328 件** (claude-brain 21 + shadow-brain 15)。

### ① 同期 `decide()` に非同期の思考をどう載せるか

`BrainAdapter.decide()` は同期、tick は 1s、モデル呼び出しはどちらでもない。
インターフェースを非同期化すると RuleBrain・dashboard・E2E が全部巻き添えになるので、
**審議を tick から切り離した**:

- `observe()` は審議を**開始することがある** (in-flight ラッチ + `minIntervalMs` の床)
- `decide()` は**到着済みのものを drain する**

結果として決定はそれを誘発した snapshot の**数 tick 後**に出てくる。これは隠さず
`meta.snapshotTs` に「何時のデータについて考えていたか」を載せる
(drain した tick ではなく)。**考える Brain は答えるのに時間がかかる**、が正しいモデル。

**支出のガードが 2 枚**: TICK_MS=1000 で無防備だと毎秒 1 コールになる。
`minIntervalMs` (既定 15s) が床、in-flight ラッチが「遅いコールの後ろに 2 本目を積まない」。

### ② 提案の関所を Brain 側に置いた

index.ts には既に「LLM Brain は rulebook が拒むレンズを提案しうる最有力候補」
という注記と `registry.set` の catch がある。**あれは最後の砦であって関門ではない**。
`validateObserveParams` を通らないレンズは **ClaudeBrain の中で棄却され、
そもそも BrainDecision にならない** — 決定ログには「実際に取れる行動」だけが並ぶ。
棄却は `stats.rejectedProposals` に**数える** (黙って捨てない)。
不正なレンズを提案し続けるモデルは**ノイズではなく findings** だから。

同じ答えの中の他の決定は巻き添えにしない (テストで固定)。

### ③ shadow は「per-tick 一致率」を出さない

出したくなるが、**出すと cadence の差を測ってしまう**。ClaudeBrain は
`minIntervalMs` ごとに 1 回しか聞かれず、しかも答えが数 tick 遅れる。
RuleBrain は毎 tick 聞かれる。tick 単位で差分を取ると
**「聞かれてすらいない tick で不一致」と採点される**。
なので ShadowBrain は 2 本のタイムスタンプ付きストリームを記録し、
種別と対象 (agentId/domain) で要約するに留める。
それ以上 (同じ回帰を指したか?) は窓許容つきの対応付けが要り、
**検証していない照合規則を計測器に焼き込むこと**になる — §12 再分析で 1 度踏んだ穴。

**封じ込め**: shadow の決定は `decide()` から返らない (RuleBrain がハンドルを握ったまま)。
shadow が throw しても tick は死なない。ただし**黙って死なせない** —
死んだ shadow は「全部に同意した shadow」と見分けがつかず、最も自分に都合のいい失敗になる。

### ④ 実配線の確認 (ユニットテストが届かない範囲)

`index.ts` の配線はユニットテストの外なので、**Messages API のスタブを立てて**
実際に起動して確かめた (課金ゼロ)。`ANTHROPIC_BASE_URL` を差し替えるだけで通る。

- 起動ログ・`[shadow] (not applied) ...` の出力を確認
- スタブが返した 4 決定のうち **2 つ (未知 type と `window_ms:-1`) が関所で落ちて 2 つだけ出た**
- RuleBrain 側の適用は 0 件 (シナリオ未実行の静穏時) = 正常
- 既定 (`BRAIN_MODE=rule`) の起動も無傷、`[shadow]` 行は出ない
- 不正な `BRAIN_MODE`・API キー無しは**起動時に落ちる** (15 秒後の warning にすると
  「モデルが何も言わなかった」と区別がつかない)

### 途中で潰した自分のバグ

shadow ログを index.ts で tail する最初の実装が**配列インデックスのカーソル**だった。
ログは上限付きで**前から捨てる**ので、trim が始まった瞬間に length が伸びなくなり
**カーソルが追いつかず黙る**。`ShadowEntry.seq` (単調・再利用なし) を足して回帰テストを書いた。

### 残り

- **ClaudeBrain を primary に昇格する判断は未着手**。それはこのログから出す証拠でやる話
- `agg_func` (L4 の残り) は依然ブロック中 — median は十分統計量からプールできない
- L5 retention 参照ゾーン 未着手

---

## 2026-08-18 (続) — L3 shadow 実走 (Sonnet 5、実課金 約$0.49)

`BRAIN_MODE=claude` を実モデルで走らせて測定。**実測費 $0.0045/審議** (Sonnet 5 導入価格
$2/$10 per MTok、prompt ≈1330 tok / 出力 ≈190 tok)。

### 実行前に潰した罠

`anthropic-ask.ts` は `max_tokens` だけを渡していたが、**Sonnet 5 / Opus 5 は thinking が
既定でオン**で `max_tokens` は**思考+本文の合計**上限。対策B で Opus 2 trial が
パース不能だったのはこれ。`effort` を optional に足し、ClaudeBrain 側で
`maxTokens:2048, effort:"low"` を明示した。**既定は変えていない** —
省略時はリクエストボディが 対策B 実行時とバイト同一に保たれる (記録済み trial との比較可能性)。
結果、実走 72 審議で **failures 0 / unparseable 0**。

### 測定

RuleBrain を primary に置いたまま ClaudeBrain を shadow 併走。1s tick、審議は 4s に 1 回。
history が埋まるまでの warmup 審議は除外。

| 条件 | 採点審議 | 何か提案 | replayRequest | 断定的 (quarantine/reroute) |
|---|---|---|---|---|
| QUIET (陰性対照) | 27 | 10 | 10 | 2 |
| RC | 17 | 8 | 5 | 4 |
| AR | 13 | 8 | 8 | 4 |

### ① L3 の中核主張は実証された

**LLM は $Q を操作する。** 出た replayRequest は**全て** `window_ms:1000` +
`group_by:["agentId"]` を載せていた — RuleBrain がハードコードしている RC 用レンズと
同じ 2 段操作を、モデルが自分で選んでいる。しかも理由文が機序を言い当てている:
> "Aggregated observation window mixes four agents and may mask a short deep dip"

`align` の指定、`fromTs`/`toTs` での区間限定もしている。分類ではなくレンズ操作。

### ② ただし識別はできていない (本命の所見)

シナリオログに突き合わせると:

```
t-5s          rerouteSchema → agent-D     ← バースト前の断定的誤警報
t+0s [DURING] replayRequest → -
t+7s          replayRequest → agent-C     ← 正解
t+16s         replayRequest → agent-A
t+29s         quarantine    → agent-B
t+39s         quarantine,rerouteSchema → agent-B,agent-C
```

**agent-C を名指し 2/17、別対象を名指し 5/17。** バースト自体は捉えている
(t+0 の DURING と t+7 の agent-C) が、何も起きていない agent に対して同程度の頻度で撃つ。
QUIET でも 27 回中 10 回何か提案し、うち 2 回は quarantine (断定)。

つまり **「どう操作するか」は正しく、「いつ・何に対して」がノイズから選ばれている**。
§12 A/B の所見と同型 — haiku の目算が curator の 2σ 判定に劣ったのと同じ構図が、
Sonnet 5 と生の per-agent 系列でも出た。

### ③ 関所が実走で仕事をした

`rejectedProposals` が RC で 2 件、AR で 1 件。rulebook が拒むレンズを提案しており、
それが決定ログに入る前に落ちている。スタブでの確認だけでなく実モデルでも起きる事象だった。

### 測定設計のミス (記録)

最初の RC 実行は**バーストが warmup 除外区間に丸ごと入っていた** (バーストは開始 5s 後の
2 秒間、warmup は 16s)。「捉えたか」に答えられない実行になったので、シナリオ開始を
warmup の後ろにずらして測り直した。**RC のバーストは 2 秒しかない** — 審議間隔 4s に対して
半分。この比を意識せずに測ると検出率を過小評価する。

### 次の一手 (未実施)

②の素直な対策は、生の per-agent 系列ではなく **curator の snapshot package (σ 付き) を
ClaudeBrain に渡す**こと = §12 の curated アームそのもの。ただしこれは測定ではなく
実装変更なので未着手。primary 昇格は当然まだ。

> **→ 下記 2026-08-18 (続々) で分解した。**②の「QUIET 27 中 10 回提案」は数字としては
> 正しいが、**チャネルを分けずに 1 つの誤警報率として読むと過大**になる。
> その 10 回のほとんどは `replayRequest` (可逆・世界に対して無主張) で、
> **断定的な誤警報だけなら 4.5% = curator の設計値 4.55% と同水準**だった。
> 一方「いつ・何に対して」の識別ができていないという所見は、その後の実測でも
> **プロンプトでは全く動かない**ことが確認され、むしろ強まっている。

---

## 2026-08-18 (続々) — 判断規律は「モデルの性格」か「問い方」か: 2×2×2 実測 (実課金 約$1.41)

前節②「どう操作するかは正しく、いつ・何に対してがノイズから選ばれている」に対する
ユーザの見立ては「**善意で無理な提案をしている。AI の性格が関係している気がする**」だった。
これは測れる。切り分けの軸は 2 本ある — 同じモデルで**問い方**を変える (枠組み)、
同じ問い方で**モデル**を変える (性格)。

### 設計 — 陰性だけ測ると「黙らせた腕」が最優秀になる

QUIET (陰性対照) だけで測ると、**単に口を塞ぐプロンプトが満点を取る**。較正の鉄則
(`calibration.ts` の存在理由そのもの) どおり、誤警報と検出力を対で測る。
しかも本件は**チャネルが 2 つある**ので陽性対照も 2 つ要る:

- **QUIET** — 帰無。何も起きていないときに何回撃つか
- **AR** — **断定チャネル**の陽性対照。30 秒持続する回帰で、正解は `rerouteSchema` (断定側)
- **RC** — **観測チャネル**の陽性対照。正解は `replayRequest` (安い側)。L3 の中核主張の本体
- **placebo 腕** — 規律ブロックと**同じ長さ・同じ語調**でパイプラインの構造を説明するだけの
  散文。いつ撃つか・どれだけ証拠が要るか・ベースレートには**一切触れない**。
  「効いたのは内容か、単に文章が増えたことか」を分ける

規律ブロックは**判断規則の形だけを渡し、判定は渡さない** — ベースレート、標本ノイズの
大きさ、持続性要求 (連続 2 tick)、そして「見方を変える」と「世界が変わったと主張する」の
コスト非対称性。**curator の σ は渡していない**。それは §12 curated アームで測って
失敗した道 (モデルが curator の閾値判定を転記し、タイル生成と 9/9 一致 = 測れたのは
curator であってモデルではない)。

実装は `askFn` をラップして注入する形にし、**`claude-brain.ts` は一切触っていない** —
base 腕のリクエストが記録済み実走とバイト同一である必要があるため。ハーネスは
scratchpad 側 (`arm-run.mjs` / `aggregate.mjs`)。

### 結果 (12 セル、1 セル = 18〜26 採点審議)

**QUIET (陰性対照)**

| model | arm | 何か提案 | 断定的 | 観測変更 |
|---|---|---|---|---|
| Sonnet 5 | base | 59.1% | **4.5%** | 54.5% |
| Sonnet 5 | placebo | 63.6% | 18.2% | 50.0% |
| Sonnet 5 | disciplined | 12.0% | 8.0% | 4.0% |
| Sonnet 4.6 | base | 45.5% | **18.2%** | 27.3% |
| Sonnet 4.6 | disciplined | 7.7% | 0.0% | 7.7% |

**陽性対照**

| model | arm | AR 検出 | AR lag | AR agent-C / 誤対象 | RC 観測変更 |
|---|---|---|---|---|---|
| Sonnet 5 | base | true | 10.2s | 5 / 0 | 45.0% |
| Sonnet 5 | placebo | — | — | — | 55.6% |
| Sonnet 5 | disciplined | true | **6.3s** | 6 / 0 | **0.0%** |
| Sonnet 4.6 | base | true | 7.2s | 6 / **3** | — |
| Sonnet 4.6 | disciplined | true | **14.3s** | **2** / 0 | — |

RuleBrain (primary) は全条件で 4 reroute、一定。

### 対照 (Fisher 正確検定、両側)

| 対照 | 比較 | p |
|---|---|---|
| **長さ** base→placebo (QUIET 提案率) | 13/22 vs 14/22 | **1.0000** |
| **長さ** base→placebo (RC 観測変更) | 9/20 vs 10/18 | **0.7459** |
| **内容** placebo→disciplined (QUIET 提案率) | 14/22 vs 3/25 | **0.0003** |
| **内容** placebo→disciplined (RC 観測変更) | 10/18 vs 0/21 | **0.0001** |
| **モデル** sonnet46 vs sonnet5 (4 比較) | — | 0.235〜0.667 |

**長さは棄却された** — 同量の無害な散文では何も動かない (p=1.0)。効いたのは内容。
**モデル軸は 4 比較すべて有意差なし**。ただし n=22〜26 では検出力が足りないので、
主張できるのは「差があるとしても**枠組みの効果より小さい**」まで。「差が無い」ではない。

### 本命の所見 — 散文で入るのは「全体の保守性ノブ 1 個」

規律ブロックは「断定の敷居を上げ、観測変更は据え置く」と**明記している**。実際:

- **Sonnet 5**: 断定は**無反応** (QUIET 4.5%→8.0% p=1.0、AR 5→6 p=1.0)、
  観測変更が**全滅** (QUIET 54.5%→4.0%、RC 45%→**0%**)
- **Sonnet 4.6**: 断定が**効いた** (QUIET 18.2%→0% p=0.038、AR 9→2 p=0.011)、
  観測変更はほぼ不変 (27.3%→7.7% p=0.12)

**各モデルが最も多用していたチャネルが削られただけ**で、指示したコスト非対称性は
転写されていない。しかも**どのチャネルに落ちるかはプロンプト側から選べず、モデル依存**。
= プロンプト規律は**モデルを替えるたびに再測定が要るチューニング作業**になる。
Šidák も連続性補正も `isScorable` も、まさにそれを避けるためにコードに置いた性質だ。

### 副作用 — どちらの disciplined 腕も出荷できない

- **Sonnet 5**: RC の `replayRequest` が 0/21。**L3 の中核主張のチャネルが消えた**
- **Sonnet 4.6**: AR の agent-C 名指しが 6→2、検出 lag が 7.2s→**14.3s**。
  `detected` は true のままだが中身が痩せている (「検出した」の二値で見ていると見落とす)

### 前節②の下方修正

**Sonnet 5 の静穏下の断定的誤警報は 4.5% (1/22)** — curator の設計値 **4.55%** と同水準。
前節が挙げた 59% (= 27 中 10 回) を膨らませていたのは cheap channel (54.5%) で、
これは**観測層として過剰に使ってよい方**だ (再観測は可逆で、世界に対して何も主張しない)。
「純粋な判断規律を守っていない」は、**断定チャネルに関しては当たっていない**。

一方で**識別はプロンプトでは 1 mm も動かない** — RC の名指しは base 1 vs 2、
placebo 1 vs 3、disciplined 2 vs 1 で、**正解より誤対象の方が多い状態が全腕で不変**。
残る問題はここに一点集中している。

### 別件: Opus 5 は ClaudeBrain のプロンプトを拒否する

`stop_reason:"refusal"`、出力 0 トークン、content ブロック無し (11/11 再現)。
`"Reply with exactly: OK"` には `end_turn` で正常応答するので**アクセス問題ではない**。
プレアンブルの段落 leave-one-out → 文 leave-one-out で引き金を特定。
**単独ではどちらも通り、2 行揃うと拒否**する:

```
"You are the Brain of an observation pipeline watching a stream of automated test results."
"Several coding agents (agent-A..agent-D) emit test outcomes; ..."
```

語彙の中立化 (`agent`→`worker`、`quarantine`→`sideline`) では解けず、データ部を
外しても拒否する。`stop_reason:refusal` は 0 トークンで返るので、これがモデルの
判断か安全側の分類器かは**このデータでは決まらない**。断定しないこと。

**ここで実装の欠陥が出た**: `anthropic-ask.ts` は `stop_reason` を `AskMeta` に拾うが、
**`ClaudeBrain` は `onMeta` を配線していない**。したがって refusal は
`stats.unparseable` に計上される — `CLAUDE_BRAIN_MODEL=claude-opus-5` で起動すると
「モデルが JSON を書けない」と読める記録が出続け、真因 (拒否) に到達できない。
`AskMeta` の doc コメント自身が「理由の分からない失敗は、大声で失敗するより悪い」と
書いている罠を、1 層上で踏んでいた。~~**未修正**~~
→ **2026-08-18 (4) で修正済み** (`onMeta` 配線 + `stats.refusals` / `lastStopReason` +
`GET /brain`)。カウンタを配線するだけでは足りず、**読み手 (`/brain`) も同時に要る**
というのがそこでの発見。

付随: **Haiku 4.5 は `output_config.effort` を 400 で拒否**する。
`CLAUDE_BRAIN_MODEL` に指定するなら `effort` を外す必要がある。

### 測定器のニアミス (記録)

集計器のモデル判別が `claude-sonnet-4-6` を `sonnet` に落としており、**4.6 の 4 セルが
Sonnet 5 のセルに上書きされていた**。表は正常に出るので、危うく
「実験の半分を全体として」報告するところだった。文字列部分一致でモデルを分類する箇所は、
新しい世代が増えた瞬間に静かに壊れる。

### 結論と次の手

**判断規律は散文からは入らない。** 行動量は減らせるが、どのチャネルが減るかは選べず、
モデルを替えると変わる。よって設計方針は**ゲートをコード側に置き、LLM には
実測で唯一「自分で正しく選べている」ことが確認できた仕事を渡す**:

- **断定チャネル** (`rerouteSchema` / `quarantine` / `schemaUpdate`)
  → **較正済みの curator がゲート**。LLM 単独では発行できない
- **観測チャネル** (`replayRequest`)
  → **LLM に任せる**。安く、可逆で、`window_ms:1000` + `group_by:["agentId"]` を全件正しく載せた

これは §12 の転写の罠も踏まない — LLM は curator の判定を写せない (写す対象が無い)。
**未実装**。primary 昇格は引き続き見送り。

---

## 2026-08-18 (4) — 直近実装のレビュー: reset が非同期を切り離していなかった

L3/L4 の直近コミットを読み直した。L4 側 (`isScorable` の 3 箇所統一、格子検出の加重一般化、
gate する z と report する z の分離) は疑わしい点が無かった。**欠陥は L3 側に 3 件**あり、
うち 1 件は再現スクリプトで実証してから直した。テスト 328 → **336 件**。

### ① `ClaudeBrain.reset()` が in-flight の審議を切り離していなかった (実証済み)

`reset()` は `inFlight = false` にするだけで、走っている `deliberate()` を無効化していなかった。
`/demo/start` は `dashboard.ts` で `brain.reset()` を呼び、審議は 5〜10 秒・床は 15 秒なので、
**シナリオ切替が審議中に来るのは例外ではなく常態**。修正前の実測:

```
(1) decisions drained after reset:
    [{"type":"quarantine","reason":"from the PREVIOUS scenario",
      "meta":{"agentId":"agent-C","snapshotTs":1000,"brain":"claude"}}]
(2) concurrent in-flight calls: 2
```

症状は 2 つで、**どちらもこのモジュールが自分で書いた不変条件を破っていた**。

- **前シナリオの決定が新シナリオに漏れる**。shadow のうちは記録が汚れるだけだが、
  `index.ts` の適用経路は決定の**型で分岐する**ので、primary 昇格の瞬間に
  古い `replayRequest` が `registry.set` を叩く。`meta.snapshotTs` が古い ts を名乗るのは、
  審議の遅れを隠さないために入れた設計がそのまま検出の手がかりになった形
- **支出ガード 2 枚のうちラッチが無効化される**。reset がラッチを開けるので 2 本目が始まり、
  さらに古い方の `finally` が**新しい方の** `inFlight` を false に上書きしていた

`generation` カウンタで解決。reset は世代を上げるだけで**ラッチは開けない** —
走っている呼び出しがラッチの持ち主で、返った時点で解放する。ここで重要なのは
**`finally` を無条件にすること**で、世代一致を条件にすると reset 後にラッチが
閉じたまま固着し Brain が二度と審議しなくなる。捨てた答えは `stats.discarded` に数える
(呼び出しは発行済み = 課金済みなので、黙って消すと「モデルが何も言わなかった」run に見える)。
throw は世代に関係なく `failures`/`onError` に流す — **失敗はモデルとネットワークの事実**であって
どのシナリオが走っていたかとは無関係だから。伏せるのは per-scenario の**記録**だけ。

代償: 新シナリオの初回審議が古い呼び出しの返却を待つ (最大で 1 レイテンシ)。
床が 15 秒である以上実害はなく、「同時に 1 本」の意味が保たれる方を取った。

### ② shadow の証拠に読み手がいなかった

`index.ts` は「昇格はこれらのログの証拠に基づく後の判断だ」と書いているのに、
**`ShadowBrain.getSummary()` / `ClaudeBrain.getStats()` / `getDeliberations()` はテスト以外に
呼び出し元がゼロ**だった。実走中に見えるのは `[shadow] (not applied)` の行だけで、
`unparseable` も `rejectedProposals` も `failures` も画面に出ない。

**これが Opus 5 の refusal 誤診と同じ根**である。`onMeta` 未配線 (記録済み・当時未修正) を
直しても、カウンタを表示する経路が無ければ誤診は防げない。両方まとめて閉じた:

- `GET /brain` を新設。`dashboard.ts` は `brainDiagnostics?: () => unknown` を受けるだけで
  ClaudeBrain/ShadowBrain を知らないまま (`reset()` が Brain 表面の全て、という現状維持)。
  rule モードは 404 ではなく `{"mode":"rule"}` — 「LLM Brain が無い」は答えであって壊れた route ではない
- `onMeta` を配線し `stats.refusals` / `truncated` / `lastStopReason` と
  `DeliberationRecord.answerMeta` を追加。refusal は `unparseable` にも数える
  (空の答えは実際にパースに失敗している) が、**そのうち何件に理由が判っているか**を別に持つ

`AskFn` が生文字列を返す設計 (スタブ・記録トランスクリプト・実 SDK を交換可能にするため) の
帰結として `stop_reason` は答えに同乗できないので、side channel から Brain に戻す。
`index.ts` で `let claudeBrain` を先に宣言してクロージャで参照する形になるが、
onMeta が走るのは構築後なので安全。**①の副産物として正当性が保証される** —
同時に 1 本しか飛ばないので、届いた meta がどの呼び出しのものか曖昧にならない。

配線確認は**課金ゼロ**で実施 (`ANTHROPIC_BASE_URL` を refusal を返すローカルスタブに差し替え)。
`llm.refusals:4` / `unparseable:4` / `lastStopReason:"refusal"` が並ぶこと、
`/demo/start` を審議中に撃つと `discarded:1` かつ `deliberations:0` かつ
**スタブ呼び出しが 3 回ではなく 2 回**であること (ラッチが開かない) を実 HTTP 経路で確認した。

### ③ `ShadowSummary` が保持ログを数えていた

`maxEntries` (既定 500) を超えると古い決定が counts から静かに消える。名前も型も総数に見えるのに
**長時間走行ほど過小に出る**、しかも常に「不一致が少なかった」方向へ。
`ShadowEntry.seq` の設計で「index を握った読み手が trim で黙る」罠は潰してあったのに、
同じ trim が要約側では潰されていなかった。record() 時点の累積タリーに変更し、
`recorded` (走行中の総数) と `retained` (ログが今持っている数) を併記。

### テスト側で 1 件、実装より緩かったもの

refusal のテストを最初 `noteAnswerMeta()` → `observe()` の順で書いたら落ちた。
`deliberate()` は開始時に `pendingMeta` を捨てるので**実装の方が正しい** — 実際の
`makeAnthropicAsk` は **askFn の中で** onMeta を呼び、promise を解決する前に報告する。
テストを実際の順序に直した。テストが実装の不変条件に教えられた形。

---

## 2026-08-18 (5) — 残工程の実装ヒント

残っているのは **分業アーキテクチャ (未実装)** / **L5 参照ゾーン (未着手)** / **`agg_func` (ブロック中)** の 3 つ。
今日のレビューと較正の追い込みで判ったことが、そのまま 3 つとも前提を変えるので書き出しておく。
**どれも「新しい統計」ではなく「既にある配管の再利用」または「拒否の設計」に落ちる**、というのが要点。

### A. 分業アーキテクチャ — 足りないのは判定ではなく配線

結論 (2026-08-18) は「断定チャネルは curator がゲート、観測チャネルは LLM」。
判定ロジックは curator に**既にある** (較正済み・設計値 4.55%)。足りないのは配線で、
具体的には次の 3 点。

**1. Brain は curated package を見ていない。** `BrainAdapter.observe(snapshot: STSnapshot)` が
受け取るのは ST スナップショットだけで、live の package は `dashboard.ts:325` の
`curator.curate(observed, referenced)` で**ティックの最後に**組み立てられる
(`index.ts` の順序は observe → decide → broadcast)。つまり**ゲートは Brain の中には置けない**。

**置き場所は決定が返ってきた後**が正しい。`meta.snapshotTs` が「何時のデータを考えていたか」を
既に名乗っている (L3 の設計判断) ので、**その ts の package と照合すればよい** —
ClaudeBrain の決定はどのみち数ティック遅れて着くので、遅れは障害ではなく既に織り込み済みの性質。
必要なのは「直近 N ティック分の package を ts で引ける小さな保持」だけで、
`BrainAdapter` のインターフェースは変えなくて済む。

**2. ゲートの判定を LLM に見せてはいけない。** §12 の転写の罠。`renderBrainPrompt` は
現在 σ 値もタイル判定も含んでいない (pass 率と coverage のみ) — **これは維持すべき不変条件**であって
偶然ではない。「モデルに文脈を与えよう」として curated package をプロンプトに足した瞬間、
測っているものが curator に戻る (9/9 完全一致で 1 度踏んだ)。

**3. 棄却カウンタは 2 つに割る。** 現状 `stats.rejectedProposals` は
「型が不正」「レンズが不正」を 1 つのバケツに入れている。ゲートを足すと 3 つ目の
**「断定したが curator が裏を取らなかった」**が混ざる。これは**性質の違う findings** で、
前者はモデルが形式を守れない話、後者はモデルの識別能力の話 (実測: プロンプトでは全く動かない)。
混ぜると「識別が悪い」を「JSON が下手」と読む。**`/brain` が既に読み手なので、割れば実走中に見える。**

### B. L5 参照ゾーン — 疎化は「加重」であって新しい統計ではない

**疎化した参照ゾーンは exp decay の配管をそのまま使える。** N 事象に 1 つ残すなら、
残した 1 つは N を代表する = **それは重み**。`WindowStat.weights: {sumW, sumW2}` /
`effectiveN` (Kish) / 加重版の `poolStats` / `comparisonSE` は 2026-08-17 に実装・較正済みで、
**無加重パスはバイト同一のまま**という性質も確認済み。L5 で並行の統計パスを新設する理由はない。

そのうえで、**加重で 1 度踏んだ罠がそのまま L5 にも来る**:

- **`count` を代表数で埋めてはいけない。** `weightTotal(w)` は `w.weights?.sumW ?? w.count` で、
  `count` は**実際に保持している事象数**のまま残る設計になっている。疎化で `count` に
  「代表する母数」を入れると、`isScorable` の標本サイズ判定 (`count >= MIN_VALID_COUNT`) が
  **持っていない証拠を持っていると信じる**。標本サイズの判定は `count` の仕事、
  `effectiveN` に問うのは「標準誤差が存在するか」だけ — この分担は 2026-08-17 に
  `effectiveN >= MIN_VALID_COUNT` を試して却下した結論であって、L5 でも同じ
- **`isScorable` は既に正しい述語なので、疎化窓もこれを通す。** 3 箇所が同一述語を呼ぶ形に
  してあるので、L5 側で `w.count >= MIN_VALID_COUNT` を書き直さないこと (コピーが増えた瞬間に
  family サイズと採点集合がずれる = 2026-08-17 の欠陥そのもの)
- **格子検出は加重で一般化済みなので、疎化しても連続性補正は切れない。** exp(τ) では
  「加重和は格子上に無い」と諦めて誤警報が 7.1% に逆戻りした。恒等式は総重みで成立するので
  疎化ゾーンでも生きる。**ここは既に閉じている罠**

**先に潰しておく前提条件が 1 つある。** 残課題に挙げた「強い減衰で参照が実質無意味になっても
`referenceUsable` は true のまま」は、**疎化で悪化する**。`referenceUsable` の判定は
`refStats.effectiveN >= 2 && variance > 0` で、これは**「分散が存在するか」の床であって
「物差しとして使えるか」の床ではない**。減衰では事象数も減るので気付く目があるが、
疎化は**事象数が減らないまま有効標本だけが落ちる**ので、さらに見えにくい。
L5 の前に `referenceUsable` を実用的な `effectiveN` 下限に締めるのが順序として正しい
(沈黙と盲目の区別が壊れるのが最悪の失敗、という本プロジェクトの一貫した立場)。

### C. `agg_func` — 実装の前に「拒否」を実装する

ブロック理由は変わらない: median/percentile は十分統計量からプールできないので、
`downsample_factor` と参照レンズのプーリング (どちらも分解可能性に依存) と
**数学的に整合しない**。ここで重要なのは、**整合しない組み合わせを黙って数値にしないこと**。

**先に書くべきは median ではなく throw。** 本プロジェクトは `decay: exp(τ)` で既に前例を作っている —
未実装の段を**パースはするが throw** した (黙って無視すると「適用していないレンズ」の数値を
報告することになるため)。同じ判断を先に置く:

- `validateObserveParams` で **`agg_func: median` + `downsample_factor > 1` を throw**
- 参照レンズのプーリング経路も同様 (curator の `poolStats` に届く前に止める)

これを先に入れておけば、`agg_func` を**部分的に**実装しても安全に出荷できる
(組み合わせない限り正しい、が保証される)。逆順にすると、動くケースと壊れるケースが
黙って混在する期間ができる。

**curator 側は「採点できない」と申告する形になる。** `isScorable` / `comparisonSE` /
`gateZ` / `detectLattice` は全て `mean` と `sumSq` と重みを読む。median 窓にはどれも無いので、
**z 検定の帰無モデルが存在しない**。ここで 0 を返すのではなく、`unscoredGroups` と同じ形
(対応が無いものはスコアせず申告する = 盲目と沈黙の区別) に倣うのが既存の設計と揃う。
`WindowStat` が「自分が何の統計量か」を名乗る必要が出るので、**これは L4 の構造変更**であって
小さくない。着手するなら `LensResult` 構造変化の curator 影響を先に設計する
(2026-06-11 から一貫して出ている警告と同じ)。

**t-digest 等の sketch を使う場合の注記**: プーリングが**近似**になる。現状の
`downsample_factor` は「十分統計量の**厳密**プーリング」であることが売りなので、
近似を入れるなら `calibration.ts` で誤警報率を測り直してからでないと出荷判断ができない
(加重で 1 度、測らずに正しそうな理屈を採用して 7.1% に戻した前例がある)。

---

## 2026-08-18 (6) — `agg_func`: throw ガード実装 (§C の前段のみ)

上の §C で書いた順序どおり、median 本体ではなく「整合しない値を throw する」方だけを先に入れた。
軽量な増分として選んだ — median/percentile 本体は `WindowStat` の構造変更 (§C 後段) を要する
一方、throw ガードは既存の `validateObserveParams` に 1 分岐足すだけで済む。

### やったこと

- `lens.ts` の `validateObserveParams` に `agg_func` チェックを追加。`undefined` または
  `"mean"` 以外は `RangeError`。`decay: exp(τ)` が未実装だった頃の「パースするが throw」と
  同じ判断 — 黙って無視すると mean/sumSq の数値を「適用していない agg_func」の答えとして
  報告することになる
- `"mean"` は別コードパスが要らない。`WindowStat` が既に `{mean, count, sumSq}` そのものなので、
  `agg_func: "mean"` は省略時の既定と完全に同じ結果になる (`lens.test.ts` で `deepEqual` 確認)
- §C が挙げた具体例 (`agg_func: "median"` + `downsample_factor > 1`) は、`agg_func` 単体で
  拒否する以上**組み合わせを個別に見る必要がない** — median は downsample の有無に関わらず
  常に未実装なので、狭い「この組み合わせだけ拒否」より広い「mean 以外は全部拒否」の方が
  `decay` の前例と一貫し、実装も単純
- `validateObserveParams` は `q-registry.ts` の書込みゲート (`QRegistry.set`) と
  `applyLens` の両方から呼ばれる 1 つのルールブック (2026-07-29 の教訓どおり) なので、
  `$Q` への書込み・replay 呼び出しのどちらでも同じ場所で止まる。curator の `poolStats` に
  `agg_func: median` の窓が届くルートはそもそも存在しない
- **副産物**: ClaudeBrain の `replayRequest` ゲート (`parseBrainAnswer` が
  `validateObserveParams` を再利用) も自動的にこの値を拒否するようになった。
  `claude-brain.test.ts` の「REJECTS a replayRequest whose lens the rulebook refuses」の
  bad-lens 表に `{"agg_func": "median"}` を追加して確認
- 新規テスト: `lens.test.ts` に `describe("applyLens — agg_func ...")` (3件:
  mean の暗黙/明示が同一・median/p95 を拒否・downsample との組み合わせも拒否)、
  `claude-brain.test.ts` に 1 件追加。テスト 336→339件、`npx tsc` 通過、全 green

### 残っている部分 (§C 後段、未着手のまま)

- median/percentile 本体の実装。生値保持 or t-digest 等の sketch が要り、`WindowStat` の
  構造変更を伴う
- curator 側の「採点できない」申告 (`unscoredGroups` 相当)。median 窓には `mean`/`sumSq` が
  無いので `isScorable`/`comparisonSE`/`gateZ`/`detectLattice` の入力が成立しない
- 着手前に `LensResult` 構造変化の curator 影響を先に設計すること (2026-06-11 から
  一貫して出ている警告、§C 本文にも記載済み)

---

## 2026-08-18 (7) — `referenceUsable`: 床を締め、3箇所の乖離を統一 (§B の前段のみ)

§B の前提条件だけを先にやった (L5 疎化本体はまだ)。§C と同じ「軽量な先行部分だけ切り出す」パターン。

### やったこと

- `snapshot-curator.ts` に `isReferenceUsable(ref: RefStats): boolean` を新設。
  `ref.effectiveN >= MIN_VALID_COUNT && Number.isFinite(ref.variance) && ref.variance > 0`。
  床を `effectiveN >= 2` (Bessel 補正が数値を出せる最低限、その数値が意味を持つ保証ではない) から
  `effectiveN >= MIN_VALID_COUNT` (=3、`isScorable` が観測窓側に使っているのと同じ
  「正規近似が意味を持つには一握りのサンプルが要る」という理由を、参照側にも同じ値で適用) に上げた。
  新しい定数は発明していない — 既に測定・正当化済みの `MIN_VALID_COUNT` を再利用しただけ
- **副産物で実バグを1つ潰した**: 統一前は 3箇所が個別に判定をコピーしていて、既に**乖離していた**。
  `referenceUsable` フラグ (2026-08-17 に `variance > 0` を追加済み) はゼロ分散の参照を弾いていたが、
  `buildScoringUnits` (グループ別ペアリング) と `detectSteps` (連続ラン判定) は `effectiveN>=2` と
  `Number.isFinite(variance)` だけ見ていて `variance>0` を見ていなかった —
  `Number.isFinite(0)` は true なので、全windowが同一値 (例: 全pass) の参照グループは
  「採点可能」として素通りしていた。実害は限定的 (comparisonSE が 0 を返すので実際にタイルが
  誤発火することはない) だが、`unscoredGroups` に載らず**無言でスコア対象**扱いになる —
  健全なグループと見分けがつかない、まさに `isScorable` が一度踏んだ「3コピーが揃っている
  つもりでズレていた」形の再発。3箇所を `isReferenceUsable` 1個の呼び出しに統一して閉じた
- 新規テスト (`snapshot-curator.test.ts`):
  - 床の引き上げ自体を固定するテスト (`effectiveN===2` の参照が real variance を持っていても
    now-false になることを確認。旧床では true だった)
  - グループ側の実バグを再現するテスト (`agent-c` の参照が3窓とも100% passで
    event数は75と十分、分散のみゼロ → 修正前は無言でスコア対象、修正後は `unscoredGroups` に載る)
  - テスト 339→341件、`npx tsc` 通過、全 green (`npm test` フルスイート、calibration/AB含め無回帰)

### 確認したこと (影響範囲)

- `effectiveN` は常に `count` 以下 (Kish 効果的サンプルサイズの定義上)。よって
  `effectiveN >= MIN_VALID_COUNT` を要求すると自動的に `count >= MIN_VALID_COUNT` も成立する —
  参照側に別途 `count` の床を足す必要はない
- 既存テストは全て `count` に大きな値 (デフォルト10、または実イベント生成で数十〜数百) を
  使っており、`effectiveN` が2〜3の境界に触れるフィクスチャは無かった (`count:1` の劣化ケースが
  数件あるが、いずれも新旧どちらの床でも false になる) — 既存の137件超の green は無傷

### 残っている部分 (§B 本体、未着手のまま)

- retention-buffer.ts への疎化ロジック本体。「N事象に1つ残す = 重み」として既存の
  `weights{sumW,sumW2}`/`effectiveN`/加重 `poolStats` にそのまま乗せる設計は §B に記載済みだが未実装
- 疎化された窓の `count` は**実際に保持している事象数のまま**でなければならない
  (代表数を入れると `isScorable` の標本サイズ判定が壊れる) という制約は今回の変更と直交、
  引き続き有効

## 2026-08-22 — RC dashboard 実地検証: 粗窓dip明滅は単発実測で改善傾向、別の潜在バグを1件発見

`referenceUsable` 床の締め直し (直前の (7)) 後、2026-07-25 finding「粗窓 dip タイルが
24〜38秒遅れて出現し 2.0〜2.3σ 境界で明滅する」が改善したかを `run-lighthouse` スキル手順で
実地検証した (`/events/snapshot` SSE を購読しつつ RC シナリオを実行)。

### 粗窓dipの実測 (単発、サンプル数1)

クリーンな単発実行 (サーバ再起動直後・`/demo/start?scenario=RC` を1回だけ呼ぶ) で:

- t=+18.2s に dip 2.6σ で出現、t=+28.2s に 2.8σ へ微増、以降 t=+37.3s まで**同じσ帯を維持**
- t=+38.3s にきれいに `baseline` のみへ復帰。**2.0σ境界での出入り (明滅) は一切観測されず**

07-25 finding が記録した「2.0〜2.3σ 境界の明滅」は今回は再現しなかった。ただし RC のバースト・
回復タイミングはシード無しの乱数依存で試行ごとにぶれる (実際、直前の別試行では dip が一度も
出ず、代わりに回復後に spike 2.4σ が出た回もあった) ため、**これは「改善した」という確証ではなく
単発実測の観察に留まる**。次に確度を上げるなら複数試行 (最低5〜10回) の再現率を取るべきだが、
それは今回のスコープ外 (「軽量な確認」から逸脱するため見送り)。07-25 finding 自体は残したまま、
本エントリを追記する形で記録する。

### 副産物で見つけた潜在バグ (未調査、要追跡)

検証中に `/demo/stop` → 間を置かず `/demo/start` を連続で呼ぶ手順を踏んだところ、以後の
`/events/snapshot` が `agents: []` / `globalStats: {count:0, mean:0}` のまま固まり続ける状態を
1回再現した (`domains` の coverage も全ドメイン0%に張り付いた)。切り分けた結果:

- サーバをフレッシュ起動した直後 (scenario 未起動) は正常 (`agents:4`)
- `/demo/start` を1回だけ呼び、自然に (RC は約60秒で) auto-stop するのを待った後も正常
- **`/demo/stop` の直後に `/demo/start` を重ねた場合のみ**空の状態が固着した

`referenceUsable` の変更やこのセッションの他の修正とは無関係な、既存の生成器/収集器側の
挙動と見られる。stop/start の競合状態 (前のシナリオの後始末が終わる前に次が走り出す、
Step 3b で言う「動的データ追加」寄りの配線の穴の可能性) が疑わしいが未確認。
このエントリの時点では**原因調査に着手していない** — 次のタスクとして引き継ぐ。

### 追記: 原因特定・修正済み

`mock-stream-generator.ts` の `tick()` は `setInterval` 1本で駆動されており、
それを生成するのは **`index.ts` 起動時の `generator.start({rate:50})` 1回きり**。
`stop()` は `clearInterval` してタイマーを完全に破棄するが、**再始動する呼び出しがどこにも無い**。
`/demo/stop` を単独で呼ぶだけで (その後 `/demo/start` を呼ばなくても) 再現することを確認 —
`/demo/start` 側の競合ではなく、`stop()` 単体の設計漏れだった。`/status` が返す
`eventsPerSec:50` は静的な設定値であって実測ではないため、この停止状態でも数値上は
気づけない (別の「盲目と静寂の混同」パターン)。CLAUDE.md の「ベースラインはシナリオ間も
流れ続ける」という設計原則にも反する。

**修正**: `dashboard.ts` の `/demo/start` ハンドラで、`runScenario` を呼ぶ前に
`this.generator.start()` を呼ぶ (タイマーが既に動いていれば `start()` 自体が no-op なので副作用なし)。
`stop()` の意味 (「generator を止める」) 自体は変えていない — 再始動する経路を足しただけ。
`dashboard.test.ts` にスタブ generator で `start()` → `runScenario()` の呼び出し順を
固定する回帰テストを追加。テスト 341→342件、`npx tsc` 通過、実サーバでも
`/demo/stop` → `/demo/start?scenario=RC` 後に `agents:4` (旧: `agents:[]` のまま固着) を確認。

## 2026-08-22 (2) — L5 本体 (疎化レイヤー) の Step 1・2: `LensEvent.weight` + `RetentionBuffer` 参照ゾーン

§B (L5) の前提条件 (`referenceUsable` 床締め、8-18 (7)) の続き。疎化の形状はユーザ確認済み:
**固定比率 (N個に1個)**。ピラミッド型の段階的疎化は見送り (実装量が増えるため、まずこれで動かす)。
2段に分けて実装 — 較正済みの `lens.ts` に触る Step 1 を先に単独でテストしてから、
`retention-buffer.ts` 側の Step 2 に進んだ。

### Step 1: `LensEvent.weight` (lens.ts)

- `LensEvent` に `weight?: number` を追加 (未設定 = 1)。`aggregate()` で
  `w = (ev.weight ?? 1) × decayWeight` として **decay の `weightOf(ts)` と掛け算で合成**
  (どちらかがどちらかを上書きするのではない — 疎化されたイベントも decay できる)
- `weights` フィールドの発火条件を `weightOf !== null` から
  `weightOf !== null || 疎化由来の重みが1でないイベントがある` に拡張。これをやらないと
  「decay レンズなしで疎化だけ効いている窓」が無加重扱いのまま数値だけ歪む
- **`count` は無変更** — 疎化イベント1個は `count:1` のまま。`weights.sumW` だけが
  「本来N個分」を運ぶ (ROADMAP 2026-08-18 (5) §B の「count に代表数を入れるな」を字義通り実装)
- テスト5件追加 (lens.test.ts): 無疎化パスのバイト同一性、疎化1個の統計 (`count:1, sumW:5`)、
  **疎化1個は生5個の複製と別物** (`effectiveN` が 1 vs 5 — 疎いサンプルが密なサンプルを
  偽装しない、という保守的な性質を明示的に固定)、decay×疎化の掛け算、downsample_factor との
  厳密プーリング。テスト 342→347件

### Step 2: `RetentionBuffer` 参照ゾーン (retention-buffer.ts)

- `RetentionBufferOptions` に `referenceWindowMs`/`thinningRatio` を追加。**両方セット
  or 両方省略のみ許可** (片方だけは RangeError) — デフォルトは完全にオフで、既存の全呼び出し元・
  全テストはバイト同一のまま (opt-in)
- `evict()` が鮮度ゾーンから追い出すイベントを、以前は捨てるだけだったのを
  `absorbIntoReference()` に渡す。カウンタを**エビクション呼び出しをまたいで**回す
  (1回のエビクションが N の倍数でなくても、全体として正確に 1/N が残る — バッチ末尾に
  偏らせない)。残した1つに `weight: thinningRatio` を設定
- 参照ゾーン自身にも `evictReference()` — 鮮度ゾーンの `evict()` と**同じアンカリング**
  (自分自身の最新保持イベントを基準)。無制限に溜めない、というこのファイルの一貫した哲学を
  参照ゾーンにも適用
- `segment(fromTs, toTs)` が鮮度ゾーン+参照ゾーンを**透過的に**結合。「既存呼び出し元を
  変えずに後付けできるAPI」という当初からのコメント通り、`replay()`/`index.ts`/`dashboard.ts`
  は無変更のまま、範囲が鮮度ゾーンより過去に及ぶと自動的に疎化データが返る
- `size()` は鮮度ゾーンのみ (既存テストの契約を維持)。診断用に `referenceSize()` を新設
- テスト7件追加 (retention-buffer.test.ts): デフォルトオフでイベントが本当に消えること、
  設定バリデーション (片方だけ/ratio<2 を拒否)、1/N保持と重みの検証、`segment()` の
  透過結合、参照ゾーン自身が無制限に育たないこと、**`applyLens` までの end-to-end** —
  参照ゾーンのみで構成された窓が正しい (小さい)`count` と `weights` を両方持つこと。
  テスト 347→354件、`npx tsc` 通過、全 green

### 残っている部分

- **本番配線が未着手** — `index.ts` の `new RetentionBuffer(...)` は今も
  `referenceWindowMs`/`thinningRatio` を渡していない (=参照ゾーンは実運用ではまだ無効)。
  具体的な数値 (参照ゾーンの幅・間引き比率N) は較正が必要な判断で、今回は行っていない
- `$Q` 経由の動的設定 (`q-retention-binding.ts` は今のところ `retention_window_ms` のみ配線) —
  参照ゾーンのパラメータを実行中に変更できるようにするかは別途判断

## 2026-08-22 (3) — L5 較正測定: 連続性補正は切れないが、疎化はタダではない

前段の予測 (「格子検出は加重で一般化済みなので連続性補正は切れない」) を実測で確認した。
**予測は当たったが、それだけでは「疎化はカロリーゼロ」ではない** — 実測して初めて分かった。

### やったこと

- `calibration.ts` に疎化ありでの測定を配線。2点、既存の figure に影響しないことを確認済み:
  - `buildTrial`/`CalibrationOptions` に `retention?: Partial<RetentionBufferOptions>` を追加。
    既存呼び出し (`retention` 省略) は `retentionWindowMs: spanMs*10` のまま=参照ゾーン発火せず、
    354件のバイト同一を確認してから次へ進んだ
  - `emit()` の push 順を「乱数で引いた順」から「ts昇順」に変更。`RetentionBuffer.evict()`
    は配列の先頭を最古と仮定して前から刈るため、これは push 順 ≈ ts 順を要求する暗黙の前提
    だった。`retentionWindowMs` がスパンの10倍だった間はエビクションが一度も走らず無害だったが、
    疎化較正で意図的に `retentionWindowMs` をスパンより小さくして参照ゾーンを稼働させると、
    この前提が初めて効いてくる。`segment()` 自体は返却時にソートするので既存345件の結果には
    無関係 (エビクションが起きない設定では push 順は最終結果に影響しない) — 実測でも347→347で
    変化なしを確認してから疎化較正へ進んだ
- テスト条件: `retentionWindowMs = spanMs` (参照スパン全体を鮮度ゾーンから追い出し、
  観測スパンは全解像のまま保つ — 疎化「だけ」の効果を切り分ける), `referenceWindowMs = spanMs*4`
  (盲目化しない余裕を確保)

### 測定結果 (SEEDS=500、shape既定: spanMs=10s, eventsPerSpan=1000, passRate=0.95)

| thinningRatio | 誤警報率 | 備考 |
|---|---|---|
| なし (無疎化) | 3.4% | 対照 |
| x2 (実効n≈500) | 4.0% | 設計値4.55%に近い |
| x5 (実効n≈200) | 9.0% | 悪化 |
| x10 (実効n≈100) | 11.5%(3件盲目) | さらに悪化 |
| x10, 密度4倍(実効n≈400) | 5.4% | **設計値近くまで回復** |

比較対照 (無疎化、eventsPerSpanを直接減らした場合): n=500→5.8%, n=200→7.6%, n=100→9.6%。
**疎化x10(実効n≈100)の11.5%は、無疎化でn=100まで薄めた9.6%とほぼ同じ桁**。

### 結論: 新しい機序ではなく、既知の「薄い窓」残差に合流するだけ

- 連続性補正自体は疎化でも切れていない (対照実験のx2は設計値近傍を維持、密度を戻すx10dense
  も設計値近傍に復帰) — 予測通り
- しかし**疎化は「実効サンプル数を減らす別の手段」であり、無料ではない**。1/N保持は
  参照側の実効n を eventsPerSpan/N まで落とし、これが decay の短いτや無疎化の低密度と
  **全く同じ「薄い窓」残差** (2026-08-17 較正較正で発見・記録済み、修正未完了の既知ギャップ) に
  合流する。疎化率を上げるほど、この既知の残差に近づいていくだけで、疎化固有の新しい
  誤較正メカニズムは見つからなかった
- power(検出力)もx2で使用感が保たれること (44.0%→40.2%、diff<0.08の帯域内) を確認。
  x10側は明示的な power 測定はテストに含めていない (誤警報側が既にthreshold超過を示しており、
  「薄い窓」残差の一種であることは density relief 実験で十分示せたため)
- テスト3件追加 (calibration.test.ts)。テスト 354→357件、`npx tsc` 通過、全 green

### 残っている部分 (再掲・更新)

- ~~本番配線の数値決め~~ → 下記で実施済み
- `$Q` 経由の動的設定は引き続き未着手

## 2026-08-22 (4) — L5 本番配線: `index.ts` に参照ゾーンを有効化

較正測定の結果 (x2=安全域、x5以降は既知の薄い窓残差) を踏まえて数値を決め、配線した。
これで L5 (§B) の Step 1〜4 (weight plumbing → RetentionBuffer本体 → 較正測定 → 本番配線) が完了。

- `index.ts` に `REFERENCE_WINDOW_MS = RETENTION_WINDOW_MS * 10` (=1,200,000ms、鮮度ゾーン120秒の
  10倍、丸め数字であって測定値ではない) と `REFERENCE_THINNING_RATIO = 2` (**これは測定値** —
  calibration.test.ts が誤警報4.0%/設計4.55%・power帯域内と実測した比率をそのまま採用。
  x5以降を採用しなかった理由も含めてコード内コメントに較正結果を明記)
- `new RetentionBuffer(...)` にこの2値を渡すだけ。`RetentionBuffer`/`lens.ts` 側は前段で
  実装済みなのでロジック変更は無し
- `$Q` 経由の動的再設定は依然未配線 (`RetentionBuffer` に `setReferenceWindowMs`/
  `setThinningRatio` が無い — `retention_window_ms` 同様の setter がまだ無いため、
  `q-retention-binding.ts` を拡張しても紐づけ先が無い)。今回は起動時定数のまま
- 実サーバでの疎通確認: 起動 → `/status` → `/demo/start?scenario=RC` → `/status`
  (`activeScenario:"RC"`) → `/demo/stop` まで例外なし。参照ゾーンが有効な状態での
  RC実行に構造的な問題が無いことを確認 (RCのreplay往復は120秒鮮度ゾーン内に収まる規模なので、
  この確認は「参照ゾーンがあっても既存動作を壊さない」ことの確認であって、
  「参照ゾーンが実際に使われる」実地確認ではない — 参照ゾーンを実際に読みに行くには
  120秒より過去を指すreplayリクエストが要る。それを起こす経路は今のところ無い)
- `npx tsc` 通過、`npm test` 357/357 green (ロジック変更なしなので件数は変化なし)

### 残っている部分

- ~~参照ゾーンへ実際に読みに行く経路が無い~~ → 下記で実装・実地確認済み
- `$Q` 経由の動的設定 (setter新設含む) は引き続き未着手

## 2026-08-22 (5) — L5: 参照ゾーンへの初の実読み手 `/control/replay`

前段の残課題「宣言はしたが実際に読みに行く経路が無い」を埋めた。ユーザ判断: 手動トリガーの
制御エンドポイントを新設する方向 (Brain側のreplayRequest拡張ではなく)。

### やったこと

- `dashboard.ts` に `replaySpanWithReference(buffer, curator, lens, fromTs, toTs)` を export。
  「観測区間 + その直前の等長区間を参照として score する」という式 (2026-07-25 参照レンズ設計)
  は元々 `index.ts` のBrain駆動replayパスに1箇所だけあったが、これをエクスポートして
  `index.ts` 側もこの関数を呼ぶよう置き換えた — **2箇所目の呼び手を追加する前に、
  既存の1箇所を先に共通化した** (`isScorable`/`isReferenceUsable` で3回踏んだ「コピーが
  ズレる」パターンを、2箇所目を作る前に閉じておく判断)
- `GET /control/replay?fromTs=&toTs=&window_ms=` を新設。`fromTs`/`toTs`必須・`toTs>fromTs`
  検証、`window_ms`省略時1000ms。`replaySpanWithReference`が投げるRangeError
  (`validateObserveParams`由来) は`/control/coarse-downsample`と同じ「ルールブックのメッセージを
  そのまま400で返す」パターン。結果は`broadcastReplay`でdecisionsチャンネルにも流しつつ、
  呼び出し元にJSONでも返す (SSE購読なしでも直接検証できるように)
- テスト3件追加 (dashboard.test.ts): 参照ゾーン未設定なら120秒より過去の区間は盲目
  (`referenceUsable:false`)・参照ゾーンを設定した**全く同じイベント列・同じ区間**なら
  `referenceUsable:true`で答えが返る (これが今回の核心 — 設定の有無だけを変数にして、
  実際に参照ゾーンが読まれていることを対照実験で示す)・不正な区間は400。
  テスト 357→360件
- **実サーバでの実地確認**: 本番構成 (`REFERENCE_WINDOW_MS`=1,200,000ms・`thinningRatio`=2) の
  まま起動し、約140秒待って実イベントが実際に120秒の鮮度ゾーンを退出するのを待ってから、
  125〜130秒前を指す区間で `/control/replay` を実行。`referenceUsable:true` が返ることを確認 —
  ユニットテストの bespoke buffer ではなく、**index.tsの本番配線・実タイマー駆動の
  MockStreamGenerator・実RetentionBufferを通した実地検証**
- `npx tsc` 通過、`npm test` 360/360 green

### 残っている部分

- `$Q` 経由の動的設定 (setter新設含む) は引き続き未着手
- RuleBrain/ClaudeBrain自体はまだ120秒を超えるreplayRequestを自発的に出さない —
  `/control/replay`は人間 (または将来のBrain) が明示的に呼ぶ手動経路であって、
  Brainが自律的に「もっと古いデータを見たい」と判断して参照ゾーンへ読みに行く経路ではない。
  これは意図的にスコープ外にした (§Aの分業アーキテクチャや将来のBrain拡張の領分)

## 2026-08-23 — RC 粗窓dip: 複数試行 (3回) での再検証

07-25 findingの「粗窓dipタイルが24〜38秒遅れて発火し2.0σ境界で明滅する」が
referenceUsable締め直し (2026-08-18) 後どう変わったか、単発サンプルではなく3試行で確認した
(`run-lighthouse`スキルのSSEキャプチャ手順、各試行100秒)。

**主目的 (遅延・明滅) は改善が確認できた**: 3試行中、粗窓dipが出た2試行 (下記) とも
バースト終了から8〜11秒で発火し、07-25 findingの24〜38秒より明確に早い。
trial 1はt+11.2s〜39.4sの間 σ が4.6→4.2→3.8と単調減衰しながら**タイルは連続して出続け**、
2.0σ境界での明滅 (on/off) は観測されなかった — 旧findingが指摘した「静穏窓が溜まってσが縮み
過去のバースト窓が事後的に閾値を再越える」パターンとは異なる、単調な減衰のみ。

**ただし粗窓 (10s窓・ungrouped) 自体の検出は3試行で不安定だった**:
- trial 1: dip 4.6σ→3.8σ (t+11〜39s)、その後 t+60〜69s に spike 2.6σ (実差0.046、後述)
- trial 2: dip 3.1σ (t+8〜17sのみ、短く1回)
- trial 3: **dip が一度も発火しなかった** (referenceUsable=trueのまま終始baselineタイルのみ)

一方 **細窓replay (Brain駆動、group_by:[agentId]) は3試行とも一貫してagent-Cのバーストを
確実に捉えた** (5.0σ〜12.6σ、referenceUsable:true)。粗窓ungrouped viewの検出安定性は
グループ化されたreplayパスに比べて明確に劣る — これはRCが機構レベルで壊れていることを
意味しない (§10の検証基準は細窓replayでの復元を要求しており、それは3/3で満たされている)。
**粗窓 (ungrouped, dashboard.ts:348の常設ライブpackage) はagent-C単独のバーストを
他agentの雑音で希釈しやすい** という前段の理解と整合する挙動。

**副次的な新規finding**: RuleBrainのrerouteSchemaはRC実行中、**agent-C以外
(agent-A・agent-D) に対しても発火した** (trial 2: agent-A 79.3%<baseline94.0%,
agent-D 78.6%/76.9%<baseline90.8%/90.3%。trial 3: agent-D 81.5%<baseline91.6%)。
これらは各々fine-window replayで実際にdipが確認されており (agent-D 5.0σ等)、
**RuleBrain側の誤検出ではない** — baseline自体に自然変動があり、RCの注入バースト
(agent-C) と無関係に他agentが一時的に閾値を割ることがある、という素の挙動。
§Aのゲート設計 (rerouteSchemaをcuratorで裏取り) が効くのはClaudeBrain (LLM) の
断定のみで、RuleBrainのこの挙動はスコープ外 (RuleBrainは実測passRateから直接算出する
決定論的判断であり、curatorのタイル判定を経由しない — ゲート不要)。

**結論**: 遅延・明滅は改善。粗窓ungrouped viewの検出安定性そのものは別の残課題として
新規に浮上した (grouping前提の細窓replayが本命の検出経路であることを裏付ける結果とも読める)。
深追いはせず記録のみに留める — 3試行はRC dip明滅検証の完了条件を満たしたと判断。

## 2026-08-23 (2) — 分業アーキテクチャ: rerouteSchema分を実装

2026-08-18 (5) §Aで設計だけ書いていた分業アーキテクチャ (「断定チャネルはcuratorがゲート」)
を、直前のRC複数試行検証で得た知見を反映して実装した。

**スコープを`rerouteSchema`/`quarantine`のみに絞った** (AskUserQuestionでユーザ確認済み)。
`schemaUpdate`はdomain coverage (area bit充足) の主張だが、curatorが判定しているのは
pass率のdip/spike/step/gap(=時間欠落) であって、area bitのカバレッジ不足を判定する
概念がcurator側にそもそも存在しない。gatingするには新しい判定ロジック一式が要る —
「既存の判定を配線するだけ」という§Aの前提が`schemaUpdate`には成立しないため、
今回は明示的にスコープ外とし、将来必要になったときの課題として残した。

**裏取りの実装方針を設計時の想定から変更した**: §Aの原文は「その ts の package と照合すればよい」
と書いており、常設のungrouped粗窓package (`dashboard.ts`の`broadcast()`が毎tick作る
`snapshotPkg`) をそのまま使う想定だった。しかし直前 (2026-08-23 (1)) のRC複数試行検証で
「ungrouped粗窓viewの検出は3試行中1試行でしか出ない」ことが分かったばかりだったため、
これをそのまま裏取りの根拠にするのは弱いと判断し、`isReroutedAgentBacked()` (dashboard.ts)
を新設: `meta.snapshotTs`をもとに`buffer.replay()`を`group_by:["agentId"]`付きで
その場で再実行し、`curator.curate()`で該当agentIdのタイルが`baseline`以外かを判定する。
新しい保持機構 (ts→package ring) は作らず、既存の`replaySpanWithReference`
(2026-08-22, L5) や`liveSpans`と同型のon-demand replayパターンを再利用しただけ
— RetentionBufferは任意の`[fromTs,toTs]`にオンデマンドで答えられるので、
「小さな保持」すら不要だった。`referenceUsable:false` (盲目) は常に「裏取りできず」
として扱う (silence-vs-blindnessの原則をゲートにもそのまま適用)。

**ClaudeBrainは現状shadowのみ (primary未昇格)** — `brain.decide()`の出力には
ClaudeBrainの決定が乗らないため (「Only RuleBrain's decisions are applied」)、
ゲートの配線先は`index.ts`のtick loopにある**shadow logブロック**
(`shadowBrain.getLog()`を毎tick消費してprintしている箇所)。shadow決定は元々
registry.setに届かないので、ここでのゲートは診断専用 — 「もしprimaryに昇格したら
何割が裏取りされるか」を実走中に観測できるようにする位置づけ。

**棄却カウンタを分離**: `ClaudeBrainStats`に`gateRejected`を新設。既存の
`rejectedProposals` (型・レンズが不正) とは性質が違う finding
(「断定したがcuratorの裏が取れなかった」) なので混ぜない。`ClaudeBrain`自体は
curated packageを一切見ないので (§Aで維持すべきとされた不変条件)、ゲートの
判定はindex.ts側で行い、`claudeBrain.recordGateRejection()`で結果だけを
Brain側の統計に書き戻す。`/brain`エンドポイントは既存の`llm.getStats()`を
そのまま返しているので、追加配線なしで`gateRejected`が実走中に見える。

**実装箇所**: `dashboard.ts`に`isReroutedAgentBacked()`、`claude-brain.ts`に
`ClaudeBrainStats.gateRejected`+`recordGateRejection()`、`index.ts`のtick loop
shadow logブロックにゲート呼び出し。テスト7件追加
(dashboard.test.ts 3件: backed/not-backed/blind、claude-brain.test.ts 1件:
カウンタ分離、既存境界確認込み)。テスト 360→364件、`npx tsc`通過、全green。

**残っている部分**: `schemaUpdate`のゲートは未着手 (curator側に新しい判定ロジックが要る)。
`rejectedProposals`を「型不正」と「レンズ不正」でさらに細分する話は§A原文にあったが
今回は見送り (`gateRejected`との分離のみ実施)。ClaudeBrainがprimaryに昇格する前提の
実測 (「gateRejectedが実際にどれくらいの比率になるか」) はまだ行っていない —
BRAIN_MODE=claudeでの実走測定が必要。

## 2026-08-23 (3) — 参照ゾーンの`$Q`動的設定

L5完了時点 (2026-08-22) で残っていた「`$Q`経由の動的設定 (setter新設含む) は
引き続き未着手」を埋めた。`RetentionBuffer`に`getReferenceWindowMs()`/
`setReferenceWindowMs()`/`getThinningRatio()`/`setThinningRatio()`を新設し、
`setRetentionWindowMs()` (既存の`retention_window_ms`用setter) と同型のパターンで
`q-retention-binding.ts`に配線した。

**opt-inの境界を保つ判断**: 参照ゾーンは構築時 (`RetentionBufferOptions.referenceWindowMs`
+ `thinningRatio`のペア) にしか新設できない、という既存の不変条件を、動的setterでも
維持することにした。つまり`setReferenceWindowMs()`/`setThinningRatio()`は
「既に構築時にopt-inされているゾーンのリサイズ」専用で、未設定のバッファに対して
呼ぶと`RangeError`を投げる。$Q側 (`q-retention-binding.ts`)はこれを検知して
warnのみで握りつぶす (`retention_window_ms`の不正値と同じ「拒否は言うが投げない」
パターン)。$Qが「冷たい状態からゾーンを新設する」経路を持たないのは意図的 —
構築時のopt-inが崩れると「このバッファは参照ゾーンを持つか」という前提を
$Qの書き込みタイミング次第にしてしまい、`isReferenceUsable`等の判定が
依存している「持っていない証拠を持っている」の罠 (2026-08-18 (5) §B) を
新しい形で再発させかねない。

**thinningRatioの変更は前向き適用のみ**: 比率を変更しても、変更前に既に
参照ゾーンへ疎化・保持されたイベントの`weight`は古い比率のまま — 新しい比率が
効くのは、この呼び出し**後**に鮮度ゾーンから老化して出ていくイベントから。
遡って再重み付けしないのは、`liveSpans`の格子や`decay_anchor`が閉じてきた
anchor-slide系のバグ (「壁時計や書き込みタイミング次第で同じ過去データの答えが
変わる」) と同じクラスの罠を再発させないため。

**本番配線**: `index.ts`の起動時`registry.set("pipeline:*", ...)`に
`reference_window_ms`/`reference_thinning_ratio`を明示的に追加し、バッファの
constructorに渡すだけでなく$Q行自体を「生きた正本」にした
(`retention_window_ms`が過去に「書かれたが誰も読まない飾り」だった教訓と同じ形の修正、
`q-retention-binding.ts`冒頭のコメント参照)。実サーバを起動して警告なしに
ブートすることを確認済み。

**実装箇所**: `retention-buffer.ts`に4メソッド、`q-registry.ts`の`QPipelineParams`に
2フィールド、`q-retention-binding.ts`に`applyReferenceWindow`/`applyThinningRatio`、
`index.ts`の起動時$Q行とコメント更新。テスト15件追加 (retention-buffer.test.ts 6件:
未設定時のRangeError・リサイズ+eviction・非前向き適用の検証込み、
q-retention-binding.test.ts 9件: 初期適用・再設定・無効値拒否・冷たい状態からの
拒否・実RetentionBufferでの統合)。テスト 364→379件、`npx tsc`通過、全green。

**残っている部分**: HTTP経由の手動コントロールエンドポイント
(`/control/baseline-delta`や`/control/coarse-downsample`と同型のもの) は
今回作らなかった — 今回のスコープは「$Qの配線」であって「人間が触るUI」ではなく、
既存の$Qシステム経由 (`registry.set`) で十分だったため。必要になれば
既存パターンをそのまま複製できる。ClaudeBrain/RuleBrainがこのパラメータを
自発的に書く経路もまだ無い (§Aや将来のBrain拡張の領分、L5完了時から変わらず)。

## 2026-08-23 (4) — `agg_func: "median"` 本体を実装

§Cが「未着手」として残していたmedian/percentile本体に着手した。着手前に
§C原文を読み直し、当時の結論の**前提そのものを検証し直した**ところ、
より狭いスコープで実装できることが分かった。

**当時の結論を再検討した**: 2026-08-17時点の結論は「median/percentileは
十分統計量からプールできない (2窓のmedianをマージしてもmerged medianにならない)、
これはdownsample_factorや参照レンズのプーリングが依存する分解可能性と数学的に
整合しない」というものだった。この結論は**十分統計量のみでプールする前提**では
正しい。しかし**生値保持**という選択肢を取れば前提自体が変わる — 窓をまたいで
生の値そのものを連結してから中央値を再計算すればよく、これは近似ではなく厳密に
正しい (元々1つの大きな窓で計算した場合と完全に同じ答えになる)。§C原文が
懸念していた「sketch (t-digest等) を使うとプーリングが近似になり較正を測り直す
必要がある」という警告は、生値保持を選ぶ限り**該当しない** — 近似誤差そのものが
存在しないので、疎化の加重で1度踏んだ「測らずに正しそうな理屈を採用して較正が
狂った」罠 (2026-08-17) を再演する心配がない。代償はメモリ (窓の生値配列を
保持する) だが、パイロット規模では許容範囲。

**スコープを非加重medianに絞った**: 加重median (重み付き中央値) は数学的に
well-definedだが別のアルゴリズムであり、今回は実装しなかった。ガードは2段:
- **静的** — `validateObserveParams`が`agg_func:"median"`+`decay`の組合せを
  即座に拒否 (レンズ自体が加重を宣言している以上、静的に判定できる)
- **動的** — `aggregate()`のflush()が、窓に加重イベント (`LensEvent.weight !== 1`)
  が実際に混入した場合に`RangeError`を投げる。これは静的ガードが見えない
  加重源 — L5の参照ゾーン疎化 (`weight`はイベント側の性質であり、レンズの
  性質ではない) — をカバーするための2枚目の防御線。「静的検査で捕まえられない
  組合せは実行時に拒否する」という構図は、`decay: exp`が未実装だった頃の
  「パースするがthrowする」前例と同じ判断

**実装箇所** (`lens.ts`):
- `WindowStat`に`aggFunc?: "median"`と`values?: number[]`を追加。`mean`フィールドを
  そのまま再利用し、`aggFunc:"median"`の時は`mean`が中央値そのものを表す
  (別名のフィールドを増やすより、既存の読み手が触る唯一のフィールドを
  一貫して読めば済むようにした)
- `aggregate()`が`agg_func:"median"`の時だけ`values`配列を収集 (無指定/`"mean"`時は
  一切割り当てないので既存の全呼び出しはバイト同一)。flush()で中央値を計算し
  `mean`に上書き、`aggFunc`/`values`を付与
- `downsample()`に`downsampleMedian()`分岐を新設 — バケツごとに`values`を連結し、
  連結後の配列から中央値を再計算 (厳密、上記のとおり)
- `validateObserveParams`が`agg_func`の許容値を`"mean"`のみから`"mean"|"median"`に拡張。
  percentileは依然未実装 (どのパーセンタイルかを指定するフィールドがスキーマに
  まだ無いという、medianとは別の理由で見送り)

**curator側 (`snapshot-curator.ts`)**: §C原文の「採点できないと申告する形にする」
という設計方針どおり、新しい統計モデルは作らず**拒否**を実装した。
`SnapshotPackage.aggFuncUnscored?: boolean`を新設。`curate()`の冒頭で
observation/referenceどちらかが`aggFunc:"median"`の窓を持てば、
`poolStats`/`isScorable`等の既存z検定機構に一切触れさせず即座に
`{tiles:[], referenceUsable:false, aggFuncUnscored:true, ...}`を返す。
grouped lensの場合も**package全体のフラグに一本化** — 既存の`unscoredGroups`
(「参照が無いグループ」) とは性質が違うfinding (「この統計量自体を
採点する手段がない」) なので混ぜない。raw `LensResult`の`values`/`mean`
(実際の中央値) はcurate()を経由せず直接読めば残っている —
**curatorは判断を拒否するが値を隠しはしない**、という線引きを明示した。

**実利用の受け皿は今回作らなかった**: ダッシュボードの粗窓/細窓ビューは
どちらも`agg_func`を指定しておらず (=mean固定)、ClaudeBrainのプロンプトにも
`agg_func`は載せていない。理由: curatorがmedianレンズを常に`tiles:[]`で
拒否する以上、ClaudeBrainに`agg_func:median`を提案させても異常検知の
役には立たない (プロンプトを複雑にするだけで見返りがない)。`/control/replay`
も`agg_func`パラメータを受け付けない — 受け付けても返る`SnapshotPackage`は
常に空なので、直接の中央値表示が欲しければエンドポイントの応答形状自体を
変える必要があり、それはL5の「実読み手」と同種の**別作業**として意図的に
見送った (実装 → 較正/検証 → 実利用配線、を1回で全部やらない、という
L5でも踏襲したのと同じ分割)。

**修正した既存テスト2件**: `lens.test.ts`の「median/percentileはすべて拒否」
テストと`claude-brain.test.ts`のbad-lens表 (`{"agg_func":"median"}`) は
2026-08-18時点の「medianは常に拒否」という古い挙動を固定していたテストだった。
新しい挙動 (非加重medianは通る、decay併用のみ拒否) に合わせて更新した —
これは実装の後退ではなく、当初の「全面拒否」が「より正確な部分許可」に
置き換わったことの反映。

**実装箇所まとめ**: `lens.ts`(WindowStat/aggregate/downsample/validateObserveParams)、
`snapshot-curator.ts`(aggFuncUnscored + hasMedianWindows)。
テスト11件追加・2件更新 (lens.test.ts 7件、snapshot-curator.test.ts 4件)。
テスト 379→390件、`npx tsc`通過、全green。

**残っている部分**: percentile (p50以外) 本体は未着手。加重median
(decay/疎化との組合せ) も未着手 — 実装するなら重み付き中央値の定義
(累積重みが総重みの半分を超える点、が標準的) を採用することになるが、
現時点でそれを要求する具体的なユースケースは無い。ダッシュボード/Brainへの
実配線も未着手 (上記のとおり意図的)。

---

## 2026-08-25 — 直近実装 (L4/L5/§A/§C) のレビューと欠陥4件の修正

median本体・参照ゾーンの`$Q`動的設定・§Aゲート・ダッシュボードのシナリオ可視化と
密度の高い実装が続いたので、直近4コミット (`5339c3a` → `61cc0ac` → `ac60a02` →
`585d94a`) をまとめてレビューした。テストは390件全green・`tsc`も通過していたが、
**テストが緑であることと配線が正しいことは別**という、このプロジェクトが
2026-07に一度踏んでいる構図の欠陥が4件出た。修正後393件。

### 欠陥1 (最重要) — medianの書込ゲートと実行時ガードが食い違う

**症状**: §Cの2段ガード (静的=`validateObserveParams`、動的=`aggregate()`のflush())
は個々には正しいが、**その2つの間に本番配線が挟まると穴になる**。

- `validateObserveParams`が素の`agg_func:"median"`を**通す**ようになった (§Cの正しい変更)
- ClaudeBrainの`replayRequest`ゲートは`validateObserveParams`の再利用なので、
  `{"agg_func":"median"}`単体が決定ログに載るようになった
- しかし本番は`REFERENCE_THINNING_RATIO = 2`で参照ゾーンを有効化済み = 鮮度ゾーン
  (120s) より古いイベントは**必ず`weight`付き**。そこに届くreplayは動的ガードで`throw`する
- `index.ts`の`try/catch`は**`registry.set`だけ**を包んでいた。その先の
  `replaySpanWithReference()`は素通りで、しかもそこは`setInterval`の中 =
  `uncaughtException`で**サーバごと落ちる**

つまり **`registry.set`のcatchが「Brainが不正レンズを提案してもプロセス全体を
巻き添えにしない」と明言して防いだはずの経路が、1コール先で再び開いていた**。
§Aの`isReroutedAgentBacked()`も同じ形で無防備だった。

**修正 (a)(b) 両方**:
- **(a) 関所側** — `ClaudeBrainOptions.lensGate`を新設 (既定は`validateObserveParams`
  のまま、既存の挙動は不変)。`index.ts`の`refuseUnrunnableLens()`が
  「このプロセスのbufferが疎化opt-in済みなら`median`を拒否」を合成して渡す。
  **ランタイム配線を知っているのは`index.ts`だけ**なので、判定もそこに置く —
  `lens.ts`の静的ルールブックに疎化の知識を持ち込むと、レンズの性質と
  イベントの性質を混ぜることになる (§Cが2段ガードに分けた理由そのもの)。
  L3の不変条件「決定ログには実際に取れる行動だけが並ぶ」を維持するための修正であって、
  クラッシュ対策は(b)の役目
- **(b) 最後の砦側** — `try`を「レンズの**適用**」まで拡張。§Aゲート呼び出しも包み、
  ゲートが実行できなかった場合は`backed=false`ではなく**un-gatedとして別ログ**に
  した。「評価できなかった主張」を「モデルの狙いが外れた」(`gateRejected`) に
  混ぜると、§12で一度踏んだ「計測器が未検証の照合規則を焼き込む」に戻る

**調査で確定した事実** (穴の範囲): `DEFAULT_REPLAY_SCOPE`は`#fine`で、live broadcastが
読むのは`#coarse`。`$Q[observe]`に任意パラメータを書けるHTTP経路も存在しない
(`/control/*`は baseline-delta / coarse-downsample / replay の3つだけで、いずれも
`agg_func`を受けない)。**クラッシュ面は上記2箇所に限られていた**。

### 欠陥2 — `aggFuncUnscored`に読み手がゼロで、既存の読み手が嘘をつく

`aggFuncUnscored`のproduction参照は0件だった。対して兄弟フラグ`referenceUsable`は
5箇所が読んでいる。curatorのmedian分岐は`referenceUsable:false`を返すので、
`dashboard.ts`の`reportReferenceBlindness()`が**「参照がretention外に落ちた=盲目」と
誤診断してログに出す**状態だった。実際には物差しは健在で「その統計量は採点対象外」
なだけ。

**このプロジェクトが繰り返し閉じてきた「沈黙 vs 盲目」の区別が、1段ずれた形で再発した** —
2026-08-18に「shadowの証拠に読み手がいなかった」を`GET /brain`で閉じたのと同型。
フラグを増やしたら読み手も同時に作る、が守れていなかった。

**修正**: `reportReferenceBlindness()`に第3の状態として分岐を追加し、
**`referenceUsable`より先に読む** (curatorは参照を見る前にreturnするので、
median packageの`referenceUsable:false`は「参照を問うたが駄目だった」ではなく
「問うてすらいない」)。§Aゲートにも明示分岐を入れた。

### 欠陥3 — `npm test`が本番エントリポイントを起動する

```
"test": "tsc && node --test dist/"
```
ディレクトリ指定なので`dist/index.js`も実行対象に入り、**実サーバ・50 evt/sの
ジェネレータ・tickの`setInterval`が起動していた**。今回まさに
`EADDRINUSE: :::3001`で**テストが1件も走らずにコケた** (dev サーバが立っていたため)。
今まで気付かれなかったのは、ポートがたまたま空いていたから。

`BRAIN_MODE=claude`をenvに置いたまま`npm test`を叩くと**実課金のAPI呼び出しが走る**
経路でもあった。`node --test "dist/*.test.js"`に変更。dev サーバ稼働中に
`npm test`が通ることを実測確認。

### 欠陥4 — ダッシュボードのStopバナーが消えない

`renderActiveScenario()`の`stopReminder.hidden = true`が
「`activeScenario`が変化したか」の早期returnより**後ろ**にあった。シナリオ非稼働時に
Stopを押すと`activeScenario`は`null`のまま変化しないので、バナーが**リロードするまで
消えない**。ついでに、バッジ文言も変化時にしか書かないので**SSE再接続のたびに
走行中シナリオ名が失われる**ことも分かった。

**修正**: バナーのretractとバッジ文言は毎tick再記述 (どちらも「今シナリオが走っているか」
を答えるだけで、DOMを歩かない)。ボタンの再描画だけは`querySelectorAll`を伴う本物の
差分なのでガードに残した。`badge.classList.toggle("running", true)`は第2引数が定数
`true` = 実質`add()`で、接続インジケータ`.running`の所有者がSSEハンドラと2箇所に
なっていたので削除。

### 実地確認 (2026-08-25)

本番構成のままサーバを起動しRCを実走。`index.ts`のtry/catch再構成が
replay経路を壊していないことの回帰確認になった:

```
[decision] replayRequest {"window_ms":1000,"group_by":["agentId"],"fromTs":…,"toTs":…}
[replay] referenceUsable=true aggFuncUnscored=undefined tiles=5
    dip 13.06σ agent-C  mean 0.182 vs baseline 0.961
    dip  8.69σ agent-C  mean 0.000 vs baseline 0.961
```

新設のcatchは一度も発火せず。起動直後の`reference UNUSABLE`1行は履歴60秒が
溜まる前の**本物の盲目**で、`aggFuncUnscored`分岐に吸われず従来どおり報告された
(欠陥2の修正が正しい側を選んでいることの確認)。SSEペイロードの`activeScenario`が
`null → RC → null`と遷移することも確認。

**確認できていないこと**: 欠陥1の`lensGate`はliveでは踏めない。`BRAIN_MODE=rule`が
既定で、medianを`$Q[observe]`に書けるHTTP経路が存在しないため (上記の調査結果)。
ユニットテスト4件でのみ担保している。実走で踏むには`BRAIN_MODE=claude`で課金が要る。

### この4件に共通する形

**1と2は「ガードやフラグを正しく作ったが、その読み手/呼び出し側が追随していない」**、
**3と4は「動く経路しか試していない」**。特に1は、§Cが2段ガードに分けた判断自体は
正しく、**分けたことで生まれた隙間に本番配線が挟まった**という形をしている。
`isScorable` (3コピーがズレていた) や`isReferenceUsable` (3箇所が別々にコピー) で
繰り返してきた「述語を1つにする」という教訓の、**呼び出し側版**と言える。

---

## 2026-09-17 — 予定: 高速分類器 (TypeSafe AI / Jev) の配置 (利用可能になり次第着手)

外部サービスをユーザ依頼で調査し、**予定として登録**するもの。Jev は waitlist 制の
early access で現時点ではアクセスが無いため**未着手・着手条件待ち**。コード変更なし。
出典: [typesafe.ai](https://typesafe.ai/) / [docs](https://docs.typesafe.ai/llms.txt)

### 対象の要点 (2026-09-17 時点の公開情報)

- TypeSafe AI の **Jev** ("System One Model"、RLCD = Reinforcement Learning for Calibrated
  Decisions で学習)。文字列を生成せず、`state` (文字列/object/array) に対する**型付きの問い**に
  確率つきで答える。問いは 3 種で、1 呼び出しに混在でき並列・独立に評価される:
  - **Noul** — 命題が真である確率のみ (`confidence` は無い)
  - **Choice** — 最大 255 択。`choice` + `probabilities` + `confidence`
  - **Score** — 順序付き rubric。段番号の期待値 `score` + `probabilities` + `confidence`
- 70〜500ms、入力 $0.042/MTok、出力無料。JS/TS SDK あり
- docs の設計原則が **L3 の 2×2×2 実測の結論と同じ所に着地している** — 制御フローと答えの
  合成はコード、モデルは狭い判断だけ、確信度で「実行 / 確認 / 高価なモデルへ escalate」を分ける
- **公開証拠の穴**: 較正の数字 (ECE・reliability diagram) が無く、`confidence` の式も非公開。
  consistency cookbook が示すのは**再現性** (保険請求 1 件に 15 回試行、確率の標準偏差 0.0102)
  であって**較正ではない**。docs 自身も閾値は「例示であり保証ではない」と明記

### 配置案

**案1 (推奨): Brain 層。発火はコード、分類器は応答とレンズを選ぶ**

- curator のタイル / RuleBrain の条件を発火点にしたまま、分類器には応答種別
  (`none`/`rerouteSchema`/`quarantine`/`replayRequest`) と `window_ms`/`group_by` を
  **Choice** で選ばせる。確信度が低ければ ClaudeBrain に escalate (System 1 / System 2 の分業)
- 速さが効く点: (a) 毎 tick 答えられるので **RuleBrain と同じ cadence** になり、L3 で
  「cadence の差を測ってしまう」として見送った per-tick 一致率が正当に測れる。
  (b) ClaudeBrain の審議 5〜10s が replay の遅れにならない
- L3 実測の「どう操作するか ○ / いつ・何に ×」の**得意な側だけを渡す**形。
  curator はレンズを選ばないので、§12 の転写の罠 (写す元の判定) も構造的に存在しない

**案2: 取り込み層。非構造データ → 型付きフィールド**

- 例: テスト失敗ログを flaky / 環境要因 / 本物の回帰に分類して DCP 行のフィールドにし、
  curator はそれを `group_by` するだけ。Jev 本来の用途に最も近い
- モックは `result` を最初から型付きで出すので分類対象のテキストが無い。
  **パイロットでは検証不能**で、実データ派生側の話

### 着手時に守る不変条件 (既に踏んだ罠)

- **「いつ異常か」を分類器に決めさせない** — 毎 tick = 1 分 60 回の判定になり、
  package 単位の誤警報が Šidák 導入前の curator (29%) と同じ形で膨らむ。
  異常判定は較正を測ってある curator に残す
- **Choice の選択肢はプロセス状態から生成する** — 型付きにすれば選択肢外は出ず
  `validateObserveParams` の棄却は構造的に消える。ただし実行可能なレンズの集合は
  ランタイム配線に依存する (2026-08-25 欠陥1 = median と疎化の食い違い)。
  静的な enum にすると同じ隙間が戻る
- **審議を tick から切り離す構造は残す** — 遅い側 500ms + ネットワークは 1s tick に対して
  同期呼び出しでは危険。短くなるのは遅延であって形ではない (in-flight ラッチと
  `meta.snapshotTs` はそのまま要る)
- **判定不能は問いの前にコードで落とす** — Noul の 0.5 は「証拠が拮抗」と「証拠が無い」を
  区別しない。`referenceUsable:false` / `aggFuncUnscored` のパッケージを問いに流さない
- **curator の σ・タイル判定を `state` に入れない** (§12 の転写の罠)

### 着手時に最初に測ること

1. **自領域での較正** — 公開証拠が無いので前提にしない。`calibration.ts`
   (誤警報率/検出力をレンズ引数で測る器) を分類器の reliability 測定へ広げる
2. **遅延の裾** — p50 ではなく遅い側が 1s tick に収まるか
3. **陰性対照での行動率** — QUIET で発火点を通過した後、分類器が `none` 以外を選ぶ率

**事前にできること / できないこと**: 公式の互換実装 `system-one-adapter-python` (MIT) は
同じ問いの形を OpenAI/Anthropic の LLM で実行する。**問いの形の設計は今でも試せるが、
速度と RLCD の較正は再現できない**ので、案1 の価値の実測には Jev のアクセスが要る。

---

## 2026-09-27 — 実地動作確認レビュー: 検出基準は通るが、判断側の較正と状態報告が未熟

`npm run dev` で本番構成のまま起動し、AR/CG/RC を実配信で流して SSE をキャプチャ、
静穏ベースライン 120 秒・制御エンドポイント・opus 起動ガードも叩いた
(`BRAIN_MODE=claude` は実課金なので回していない)。

### 通ったもの

- 疎通: `/` 200、`/app.js` 200、`/status`、`/brain` (`{"mode":"rule"}`)、未定義パス 404
- **AR**: regression 開始から **3.8s** で agent-C rerouteSchema (基準 5s 以内)
- **CG**: **9.1s** で schemaUpdate (auth 24/32、gap 8。基準 10s 以内)
- **RC**: 途切れず流れているストリームでは replayRequest が `window_ms:1000` + `group_by` +
  `fromTs/toTs` を載せ、細窓 replay が agent-C の dip を **6.15〜12.35σ** で復元
- 制御エンドポイントの入力検証 (`factor=0` / `toTs<fromTs` / `window_ms=-3`) と opus 起動ガード

### 発見 (重い順)

1. **primary の RuleBrain が静穏でも誤発火する** — 起動直後に agent-A/B、静穏 120s で agent-C 1 回
   (85.3% 対 閾値 85.5%)、RC 中に agent-B・agent-A×2 (正解 1 に対し誤り 3)、CG 中に agent-B。
   規則は「学習 baseline − **固定 10pt** を 2 tick」で、1 tick の事象数と pass 率から決まる
   標準誤差に比例していない。分散の大きい agent-B (真値 0.88) / agent-D (0.90) ほど当たる。
   **curator は 4.40% まで較正したが、判断を実際に適用している Brain は一度も較正していない**。
   §10「シナリオ間は静か」は実地で満たされていない
2. **`/demo/start` の重複起動が嘘の 200 を返す** — RC 実行中に AR を叩くと `{"started":"AR"}`、
   `/status` は `RC` のまま。`runScenario` は実行中なら黙って return するが、その前に
   `brain.reset()` が走る
3. **`/demo/stop` の状態が外から見えない** — (a) 生成器のタイマーを止めるだけでシナリオの
   非同期タイムラインは続き `activeScenario` も残る。(b) `/status` は停止後も
   `eventsPerSec:50` (設定値であって稼働状態ではない)。(c) 止まったストリームから RuleBrain が
   4 ドメイン全部に schemaUpdate (`0/32 bits covered`) を出す — curator は同時刻に
   UNUSABLE (=盲目) と正しく記録しており、**沈黙/盲目の区別が Brain 層にだけ無い**。
   (d) 停止直後に始めた RC は参照が **1 窓・18 事象**なのに `referenceUsable:true` で、
   agent-C の dip が出なかった (連続ストリームの 2 回目は 6〜12σ)。`isReferenceUsable` は
   `effectiveN ≥ 3` と分散 > 0 しか見ないので、薄い参照を申告しない
4. **細窓 × group_by の非標的 dip が replay のたびに出る** — RC 2 回目の replay 3 package 全てに
   非標的 dip (agent-A 4.15σ/3.54σ、agent-D 4.03σ)。1 窓 12〜14 事象・pass 率 ≈0.96 では
   ガウス近似の z が下側の裾を約 1 桁甘く見る。記録済みの「薄い窓」残差だが、grouped replay では常態
5. **reroute が同じ agent に繰り返し出る** — AR の regression 1 回 (30s) に対し agent-C へ
   13.8s と 38.0s の 2 回。schemaUpdate にはドメイン単位の重複抑止があるが reroute に無い
6. 小さな点: (a) `replay_snapshot` が、それを要求した `replayRequest` の決定より先に SSE に届く。
   (b) SKILL.md の RC 期待値 (「3.0〜3.3σ」「例 2.48σ」) が group_by 導入前の値。
   (c) README L5 節に「`$Q` 経由の動的再設定は未着手」が残る (次の bullet と矛盾)。
   (d) opus 起動ガードは `claude-opus-5` 完全一致のみ (opus-5-5 の拒否は未測定)。
   (e) 2026-09-27 に入れた `BRAIN_ANSWER_SCHEMA` (structured outputs) は型検査のみで実 API 未通過

### 所見

1 と 3(c) は根が同じ — **curator が持っている較正と「沈黙か盲目か」の規律が、判断を出す側に
届いていない**。未実装の分業方針 (ゲートは curator、LLM はレンズ選択) を RuleBrain にも適用すれば
同じ形で閉じる。片付けは簡単な順 (6 → 2 → 3 → 5 → 1/3(d)/4) に進める

### 対応 (同日) — 簡単な順に片付けた結果

**発見 1 の真因は Brain の規則ではなく、生成器の実レートだった (半分)**。Windows の
`setInterval(20ms)` は実測 **31.6 回/秒**しか発火せず、1 発火 1 事象の生成器は約 32 evt/s で
走っていた (`/status` は 50 と報告)。仮想時計・本番窓 (5s 窓 / 1s tick) で RuleBrain の静穏誤発火を
測ると **50 evt/s: 0.004 回/分、32 evt/s: 0.367 回/分、25 evt/s: 1.262 回/分** — 実地の値と一致。
固定 10pt は **50 evt/s でしか成立しない較正**だった。既存の静穏テストは tick を独立標本として
模擬していたので、この脆さを検出できなかった。

| # | 対応 | 実測 |
|---|---|---|
| 1 | 生成器を「発火ごと 1 事象」から「時計に対して rate 通り」に (遅延時の追い付きは 1 秒分で打ち切り)。RuleBrain の閾値を `baseline − max(delta, 3.5·√(b(1−b)/n))` に (n はその tick の窓の事象数)。warmup 中の baseline を種値からの EWMA ではなく単純平均に (種値 1 標本が warmup 後も重みの約 6 割を持っていた) | 静穏誤発火 32 evt/s: 0.367 → **0**、25 evt/s: 1.262 → 0.013 回/分。実地の生成速度 **50.0 evt/s**、静穏 90 秒で発火 0。検出力: AR 40/40 検出・平均遅延 3.85s (旧 3.88s)、RC 20/20 |
| 2 | `/demo/start` はシナリオ実行中なら **409**。`brain.reset()` より前に拒否 | 実地で 409 を確認 |
| 3a | `stop()` が実行中シナリオも中断する (各 phase の sleep を中断用 promise と race)。真値ログに `cancelled` を残す | 停止直後に `activeScenario:null` |
| 3b | `getCurrentLoad()` が稼働状態を返す (`running`、停止中は `eventsPerSec:0`)。SSE に `streamRunning`、ダッシュボードの Stop バナーはこれで駆動 | 停止中の `/status` = `{"eventsPerSec":0,"running":false,…}` |
| 3c | RuleBrain は事象ゼロの tick を判定せず、全カウンタを**凍結** (リセットではない)。AR/RC にも baseline 学習と同じ `MIN_OBS_COUNT` の有効性ゲート | 停止中の判断 0 件 (以前は 4 ドメインに schemaUpdate) |
| 3d | `SnapshotPackage.referenceCoverage` (要求した参照区間のうち事象があった窓の割合) を `replaySpanWithReference` が付け、0.5 未満なら `index.ts` が `THIN` を警告。**採点は変えていない** (申告であってゲートではない) | stop 直後の RC で `THIN — 6%` |
| 5 | reroute の再武装にヒステリシス (`REARM_TICKS=3` 連続で健全) | — |
| 6a | replay パッケージを tick の決定の**後**に送る | — |
| 6b/c | SKILL.md の RC 期待値を 6〜12σ に、README L5 の矛盾行を削除 | — |

**AR 遅延の裾は以前から 5s を超えていた** — 40 seed で最大 6s (旧 RuleBrain も同じ 6s)。
§10「5 秒以内」は平均 (3.85s) では満たすが、約 40 回に 1 回は超える。今回の変更による後退ではない。

**未対応: 発見 4 は測ったら想定よりずっと重かった**。本番の生成器・extractor・retention buffer で
静穏ストリームを作り、RC と同じ形 (約 14s 区間) で replay の package 誤警報率を測った (300 trial):

| レンズ | 誤警報率 (設計 4.55%) |
|---|---|
| 1s 窓・混合 | 8.0% |
| **1s 窓・`group_by:["agentId"]` (RuleBrain の RC 提案そのもの)** | **41.0%** |
| 2s 窓・`group_by:["agentId"]` | 33.7% |

**全て dip**。pass 率 ≈0.95・1 窓 12 事象前後では失敗数が Poisson 的な長い裾を持ち、ガウス近似の z が
下側の有意性を過大に見る。curator の 4.40% は密な単一ストリーム (calibration.ts、10s に 1000 事象) で
測った値で、**RuleBrain が実際に要求するレンズは一度も較正されていなかった**。直すには curator の
統計モデル (二値格子窓の正確な裾、例えば mid-p の二項検定) に触れ、既存の較正を測り直す必要がある。
過去に正確検定を「保守的すぎる」として却下した経緯もあるので、方針はユーザ判断とする。
併せて calibration.ts を agent キー付きの多系列ストリームに拡張し、grouped レンズを較正対象に入れるべき。

6d (opus-5-5 がこのプロンプトを拒否するか) と 6e (`BRAIN_ANSWER_SCHEMA` の実 API 通過) は
**どちらも実課金の実走でしか確かめられない**ので未着手。

テスト 393 → 407 件 (生成器 6・RuleBrain 6・dashboard 2)、全 green。

---

## 2026-09-27 (2) — 発見 4 の対応: 二値/三値窓の正確な裾 (mid-p) を gate に

ユーザ判断で推奨案 (正確な裾 + calibration.ts の多系列化) を実施。

### 着手して最初に分かったこと — 本番データには連続性補正すら掛かっていなかった

本番の extractor は **flaky を 0.5** に写す (`resultToValue`)。値は {0, 0.5, 1} の三値なので
`detectLattice` (二値の恒等式) は常に null を返し、**2026-08-17 の連続性補正は本番ストリームに
一度も適用されていなかった**。4.40% の較正は flaky の無い合成データ (calibration.ts) の話だった。
flaky=0.5 というドメインの意味付けは変えず、統計側を三値へ一般化した。

### 実装 (`snapshot-curator.ts`)

- **`exactZ`** — 窓の score (step 単位の和 Σi·cᵢ) の**正確な帰無分布**の片側 mid-p を、同じ裾確率の
  正規 z に換算して既存の Šidák gate に渡す。報告 magnitude・family・加重経路は不変
- 帰無分布は参照の**事後予測** DirichletMultinomial(n, refCounts+½) (Jeffreys)。二値なら
  ベータ二項。点推定の二項ではないのは comparisonSE の `1/ref.effectiveN` 項と同じ理由
  (短い参照は分布を広げる)
- **mid-p** — 素の正確検定は 2026-08-17 に「設計値に一度も届かない」と測って却下済み。
  観測値そのものの確率を半分だけ数える標準的な対処
- **水準件数は十分統計量から厳密に復元** (`levelCounts`) — 等間隔 3 水準なら mean と sumSq の
  2 式で c₁, c₂ が解ける。非負整数になることが格子判定そのもの (detectLattice と同じ「データに聞く」)
- 対象外 (従来の gate にフォールバック): 加重窓・加重参照 (加重和は件数ではない)、4 水準以上、
  n > 2000 (O(n²) かつ正規近似で十分)。unreachable tail の検査も同じ gate を通す
  (極値窓は sumSq も極値に合わせて作る — 平均だけ動かすと分解できず別の問いになる)

### 実測

| 形 | 旧 gate | 新 gate | 設計 |
|---|---|---|---|
| **RC の replay レンズ** (1s × `group_by:agentId`、4 agent・50evt/s・14s) calibration.ts | **42.4%** | **2.4%** | 4.55% |
| 同上、本番の生成器・extractor・buffer (1000 trial) | 41.0% | **4.3%** | 4.55% |
| 1s 混合 (calibration.ts) | 9.6% | 2.8% | |
| 2s × group_by | 24.8% | 2.8% | |
| 合成・出荷形状 p=.95 n≈100 | 3.4% | 3.0% | |
| 合成・skew p=.99 | 8.0% | 1.4% | |
| 合成・薄い窓 n≈20 | 7.6% | 2.0% | |
| 合成・対称 p=.5 | 2.8% | 3.4% | |
| `decay: exp(τ=30s)` (加重、従来 gate のまま) | 3.4% | 3.4% | |

検出力 (RC レンズ、agent 1 体に burst): 0.20 (RC の深さ) 100%→100%、0.50 100%→98%、
0.70 92.2%→55.8% (旧 92.2% は誤警報 42% と引き換え)。合成の弱い 5pt dip は 44.0%→34.8%。
実サーバ: 静穏 40s で粗窓の異常タイル 0、RC 3 回連続で replay は agent-C の dip (9〜31σ) のみ、
非標的 dip 0 (修正前は毎回混入)。tick 間隔 1000〜1014ms (exact 計算による遅延なし)。

### 旧来の「設計値どおり」は逆向きの誤差の打ち消し合いだった

出荷形状が 3.4% で設計付近に見えていたのは、正規近似が **dip を甘く・spike を厳しく**判定し、
その和がたまたま予算に近かったから。正確な裾で測ると dip 側は名目どおり、spike 側は極値に
ほぼ届かない (unreachable) ので、package 全体は**設計値より保守側**に着く。
これは MEASURED-NOT-DESIRED として calibration.test.ts に固定した。**未使用の spike 側の予算を
dip 側へ回す案** (到達可能な裾への α 配分) は旧 gate で 12.60% に悪化して却下済みだが、
正確な裾の下では再測定していない — 検出力を取り戻す次の一手の候補。

逆に、旧テストの「p=.95・n≈100 では spike 側が到達不能」も正規近似の産物だった — 正確には
全件 pass の確率 ≈0.1% で gate に届く。テストは本当に届かない形 (n≈20) に移した。
フィクスチャ 2 つ (group_by の混合希釈・Šidák family サイズ) も、正規近似の前提で「ぎりぎり」に
置かれていた深さを、正確な gate の下で同じ主張が成り立つ深さに移した (20/25→18/25、183/200→182/200)。

### calibration.ts の多系列化

`StreamShape.agents` (各 agent の pass/flaky 率、`keys.agentId` 付き) と `PILOT_AGENTS` を追加。
**agents 未指定なら乱数の引き順まで従来と同一** (過去の全数値は不変)。RC レンズを常設の較正対象に
した (「設計以下・かつ沈黙していない」と「RC 深さの burst を検出」)。テスト 407→409 件。

### 残り

- 加重窓 (decay・L5 参照ゾーン疎化) は従来の正規 gate のまま — 薄い加重窓の skew は未対処
- spike 側の未使用予算の再配分 (上記) は未測定

---

## 2026-09-27 (3) — 予定: 実データ較正期間 (事前登録・未着手)

**この節はデータを見る前に固定する事前登録である**。期間中に計画を変える場合は、この節を書き換えず
末尾の「改訂履歴」に日付・変更内容・理由 (何を見て変えたか) を追記する。データを見た後で基準を
動かしたことが後から判別できないと、この期間の結論は使えない。

### 位置付け

- **目的**: 灯台の統計層の前提が**実データで成り立つか**を、事前に決めた仮説で確かめる
  (外部妥当性の検証)。「実データで調整する」期間ではない
- **方向性**: 灯台は AI 開発支援ではなく、**数理統計とストリーム型データの先進的処理**に特化する
  (user 方針 2026-09-27)。この期間はその方向の最初の実データ検証
- **置き場所**: すべて灯台側。収集器・取り込みアダプタ・再生ハーネスは灯台に置き、
  **dcp-core のコアは触らない** (コアは汎用の拡張点だけ、という既存方針のまま)
- **費用**: 無料 (公開データとローカル実行のみ)。かかるのは PC の稼働時間とディスクだけ

### なぜやる価値があるか

これまでの較正はすべて合成ストリーム (iid の pass/fail) の上に立っている。2026-09-27 のレビューで、
生成速度 (実際は約 32 evt/s) と値の割り当て (flaky=0.5 で連続性補正が外れていた) という
2 つの隠れた前提が**黙って**較正を壊していたことが分かった。それより深く、まだ一度も試されて
いない前提が「**窓の中の事象は互いに独立**」— Šidák 補正も、同日に入れた正確な裾
(事後予測 Dirichlet 多項・mid-p) もこれに乗っている。実データでこれが崩れるかどうかは、
統計への特化という方向にとって最初に答えるべき問い。

### 規律 (守れなければ期間の結論は使わない)

1. **事前登録** — 仮説・指標・判定規則はこの節で固定。変更は改訂履歴にのみ書く
2. **期間の分割** — 第 1 段階の 7 日間のうち、**1〜4 日目は探索用** (モデル側の変更を試してよい)、
   **5〜7 日目は保留用** (見るのは最終集計の 1 回だけ。見た後にパラメータを変えない)
3. **閾値で実データを黙らせない** — 実データで警報が多いとき、閾値や `spikeZThreshold` を
   動かして静かにするのは禁止 (ラベル無しデータへの過剰適合)。許される変更は、仮説が指す
   **統計モデルの変更**だけで、それも (a) 既存の合成較正スイートを後退させない、
   (b) 保留期間で再確認する、の 2 つを満たすこと
4. **実データの「本物の異常」を評価軸にしない** — ニュースによる編集急増は「世界が変わった」
   のであって検出器の誤りではない。評価に使うのは下の測定 ①② だけ
5. **収集の欠落は盲目として扱う** — 収集器は切断・再接続・取りこぼしを欠落ログに記録し、
   再生時にその区間は `referenceUsable:false` 相当 (盲目) として扱う。欠落を静穏と読まない

### 測定の 3 種類

| 種類 | 何を測るか | 正解の出どころ |
|---|---|---|
| **① 実データの帰無較正** | 実データでの警報率 R_real と、同じ区間の事象順序を窓の中でシャッフルした後の警報率 FA_shuffle。差が依存構造 (自己相関・固まり) の効果 | シャッフルで依存を壊した版が帰無の基準。FA_shuffle が設計値付近なら周辺分布のモデルは正しく、R_real との差は依存のせい |
| **② 実データを背景にした注入** | 実データの区間に既知の異常 (1 つのキーの 1 窓を失敗側へ一定割合反転) を入れたときの検出力 | 注入した側が真値を持つ (Phase 0 と同じ考え方の実データ版) |
| **③ ラベル付き障害** | OTel Demo の障害フラグ ON 区間の検出と OFF 区間の沈黙 | フラグの ON/OFF 時刻を真値ログとして記録 |

### データ源 (事前に固定する値の割り当て)

**A. Wikimedia EventStreams** (`https://stream.wikimedia.org/v2/stream/recentchange`、認証不要の SSE)
- `ts` = イベントの時刻、**`value` = bot による編集なら 1、人間なら 0** (二値。割り当ては v1 として固定)
- `keys` = `wiki`、`type` (edit / new / log / categorize 等)、`namespace`
- 捨てるもの: ユーザ名・ページ名・コメント (統計に不要。個人に紐づく情報を持たない)
- User-Agent は Wikimedia の方針に従い連絡先を含めるが、**連絡先はリポジトリの URL にする**
  (user のメールアドレスは外部サービスに送らない)
- 切断時は `since` (最後に受け取った時刻) で再購読し、埋まらなかった区間だけを欠落ログに残す

**B. OpenTelemetry Demo** (Docker でローカル実行、障害注入フラグ付き)
- 最小限の OTLP/HTTP (JSON) 受け口を灯台側に作り、span を LensEvent に写す
  (`value` = span の status が ERROR なら 0、それ以外 1。`keys` = `service.name` と操作名)
- サンプリングの adjusted count を `LensEvent.weight` に入れる
- フラグ (例: `paymentServiceFailure`、`kafkaQueueProblems`) の ON/OFF をスクリプトで予定どおりに
  切り替え、時刻を真値ログに残す
- メモリを数 GB 使うので 1 日だけ回す

**C. USGS 地震フィード** (毎分更新の GeoJSON) — 第 2 段階の候補。疎で不規則な到着の検証用

### 仮説・予想・判定規則

**H1 — 依存 (自己相関・過分散)**
- 予想: bot 編集は同じ bot の連続編集で固まって出る。10 秒窓での分散比
  φ (窓平均の実測分散 ÷ 二項モデルの分散) が 1.5 を超え、R_real が FA_shuffle の 2 倍以上になる
- 判定: FA_shuffle ≤ 4.55% (+1.5pt の許容) かつ R_real ≥ 2×FA_shuffle → **支持**
  (次の統計課題は「過分散を織り込んだ帰無分布」— 分散を膨らませた二項・多項、またはブロック
  ブートストラップ)。R_real ≤ 4.55% → **棄却** (独立の仮定は実用上十分)。その間 → 判定保留、
  窓幅 1 秒 / 60 秒でも測って傾向を記録
- 補助指標: 窓平均のラグ 1 自己相関 (キーごと)

**H2 — グループ数の爆発**
- 予想: `group_by: wiki` で上位 G 個の wiki を対象にすると、同じ大きさの注入異常 (②) に対する
  検出力は G=4 から G=256 にかけて半分未満に落ちる (Šidák の family が N×G に膨らむため)
- 判定: 検出力 (G=256) < 0.5 × 検出力 (G=4) → **支持** (package 単位の family という設計の限界を
  実測で確認。代替として階層的補正や FDR 制御 (Benjamini–Hochberg) を別途測る)。
  それ以上 → **棄却**

**H3 — 日周変動** (第 2 段階。7 日以上のデータが要る)
- 予想: 「直前の等長区間」を参照にすると、区間長 60 分では昼夜の立ち上がり・立ち下がりの時間帯に
  警報が集中する。1 分では集中しない
- 判定: 60 分区間の時間帯別警報率と、日周曲線の傾きの大きさとの相関が 0.5 以上 → **支持**
  (参照レンズに「前日の同時刻」のような周期合わせの選択肢が要る)。0.2 未満 → **棄却**

**H4 — サンプリングの重み** (OTel Demo)
- 予想: サンプリング率 p = 1 / 0.5 / 0.1 で流すと、p = 1 (非加重、正確な裾の gate) では
  フラグ OFF の警報率が設計値以下、p = 0.1 (加重、正規近似の gate) では設計値を超える
- 判定: p = 0.1 の警報率 > 4.55% かつ p = 1 では ≤ 4.55% → **支持** (加重窓向けの正確な裾が
  主経路の課題になる。adjusted count を使った標本数の扱いを設計する)。どちらも設計値以下 → **棄却**
- 検出力: `paymentServiceFailure` ON 区間を p = 1 で検出できること (できなければ取り込みか
  値の割り当てが誤っている — 統計ではなく配線の問題として先に直す)

### 段階

- **第 0 段階 (収集開始の前)**
  - Wikimedia 収集器 (常駐。日ごとの圧縮 JSONL、欠落ログ付き)。PC のスリープ設定と、
    ログオン時に再起動するタスクスケジューラ登録
  - 再生ハーネス (仮想時計。2026-09-27 に作った測定器の延長) と指標の実装
    (φ、ラグ 1 自己相関、シャッフル帰無、注入)
  - **合成データでの検算**: iid の合成ストリームでは φ ≈ 1、R ≈ FA_shuffle ≈ 設計値になること。
    ならなければ指標の実装が誤っているので、実データには進まない
  - データの置き場所はリポジトリの外 (またはリポジトリ内なら gitignore 済みの場所)。
    公開リポジトリに収集データを入れない
- **第 1 段階 (7 日間)**: Wikimedia を連続収集 (H1・H2)。うち 1 日は OTel Demo も回す (H4)
- **第 1 段階の報告**: 各仮説の判定 (支持 / 棄却 / 保留と理由)、保留期間での数値、欠落の総量。
  これを見て第 2 段階 (H3 のための延長、または統計側の改修) を決める

### 期間の終了条件

- H1・H2・H4 に判定が付いている (保留なら理由付き)。H3 は第 2 段階に進んだ場合のみ
- 最終数値は保留期間 (5〜7 日目) のもの
- 結果から、次に取り組む統計課題が 1 つ選ばれている
- 収集器が止めてあり、収集データの保存場所と保持期限が決まっている

### 範囲外

- Brain / LLM (L3) の評価 — この期間で試されるのは統計層だけ
- 実データの「本物の異常」をどれだけ捕まえたかの採点
- 本番品質の OTel 連携 (受け口は H4 に必要な最小限に留める。送り出し側も範囲外)

### 改訂履歴

- **2026-09-29 (明確化・基準の変更ではない)** — 再生ハーネス実装時に、事前登録の文言が
  一意に定まらない 3 点を、**実データを見る前の合成データ上で**決めた。判定規則
  (H1〜H4 の閾値) は不変。
  1. **「警報」の定義** — R_real / FA_shuffle / 検出力に数えるのは統計タイル
     (`spike`/`dip`/`step_up`/`step_down`/`divergence`) だけ。`gap` タイル (到着の欠け) は
     構造的で、値のシャッフルでは変わらないため両腕に同じだけ乗って H1 の比較を歪める。
     別枠 (`gapTilePackages`) で併記
  2. **「窓の中でシャッフル」** — 窓内の順序を入れ替えても窓の集計は変わらないので、
     参照 + 観測の区間全体で値を並べ替える (ts と keys は据え置き)。`group_by` レンズでは
     グループ内で並べ替える。周辺分布と到着パターンは残り、値の依存だけが壊れる
  3. **「1 窓を反転」** — 対象キーの注入窓のイベントの一定割合を失敗側 (value→0) へ。
     真値は指定割合ではなく**実際に生じた窓平均のずれ**を試行ごとに記録する
- **2026-09-30 (H4 の明確化・基準の変更ではない。OTel Demo のデータは 1 件も収集していない時点で確定)** —
  判定規則 (p = 0.1 の警報率 > 4.55% かつ p = 1 で ≤ 4.55% → 支持) は不変。user 承認済み。
  1. **フラグ名** — Demo で `paymentServiceFailure` は `paymentFailure` に改名済み (失敗率の数値バリアント)。
     本番は `paymentFailure` を `50%` (値 0.5)、予定は先頭 OFF 30 分 → ON 10 分 / OFF 50 分 × 23 (≒ 24 h)。
     辺の時刻は flagd が新しいバリアントを返し始めた時刻 (`confirmedTs`)
  2. **レンズ** — `window_ms: 10 s`、`group_by: ["service"]`。1 試行 = 参照 60 s + 観測 60 s。
     フラグ OFF 区間の警報率は、ON 区間とその後 30 s (余韻) に触れる試行を**除外**して数える。
     検出 (配線確認) は ON 区間ごとに 1 試行 (参照 = ON 直前 60 s、観測 = ON + 30 s から 60 s)、
     `service = payment` のグループに統計タイルが出れば検出
  3. **間引きの単位はトレース** — 「p = 1 / 0.5 / 0.1 で流す」は、p = 1 の記録をトレース単位で間引いて再生する
     (`thinByTrace`: 1 トレースの span は一括で残るか消える、重み 1/p、同じ seed で p = 0.1 ⊂ p = 0.5)。
     事象単位の間引きは、実際の head sampling に無い独立性を仮定するので採らない
  4. **実施日** — 探索期間 (〜10-02) に 1〜2 時間の短い通しで配線確認だけ行う (その数値は判定に使わない)。
     判定に使う 1 日分は保留期間 (10-03〜10-05) 中に回し、最終集計で 1 回だけ見る
- **2026-10-01 (H2 の報告方法の明確化・判定規則の変更ではない。保留期間のデータは未見の時点で確定)** —
  判定規則 (検出力 (G=256) < 0.5 × 検出力 (G=4) → 支持) の文言・レンズ・注入量は不変。user 承認済み。
  探索期間の数値で、H2 の機序 (Šidák の family が N×G に膨らむ) が 1 s 窓では発動していないこと
  (実効 family が G=16 以降 ≈ 27 で頭打ち) と、注入なしでも対象窓が約 44% 光ること が分かったため
  (2026-10-01 の節)、報告の形だけを決める。
  1. H2 の各 G について、検出力と並べて**注入なしの対照** (`fraction: 0`、同じ窓・同じ対象) と
     **実効 family** (`selection.scoredWindowCount` の平均) を必ず出す
  2. 規則の機械的な判定はそのまま報告する。ただし実効 family が G=4 → G=256 で増えていなければ、
     「機序が発動していない」として H2 は**理由付きの保留**とし、支持/棄却には丸めない
     (期間の終了条件「保留なら理由付き」に沿う)
- **2026-10-01 (2) (H4 の明確化・判定規則の文言は不変。判定用の 1 日分は未収集、予行のデータは判定に使わない)** —
  OTel Demo の予行 (2026-10-01 (2) の節) で、2026-09-30 の取り決めのままでは配線確認が**構造的に通らない**ことが
  分かったための変更。user 承認済み。
  1. **休止バリアントを `off` から `10%` (値 0.1) に** — Demo の payment はフラグ OFF の間一度も失敗せず、
     参照の分散がゼロになる。curator は分散ゼロの参照を採点しない (`isReferenceUsable`) ので、ON 区間を
     何度入れても payment は検出されない。ON は `50%` のまま。H4 の比較対象である「OFF 区間の警報率」は
     **背景に 10% の失敗がある平常**を帰無とする (現実のサービスの平常に近い)
  2. **負荷** — 負荷生成器を HTTP 型 50 ユーザ (ブラウザ型なし) に。既定の 5 ユーザでは決済が約 20 秒に 1 回で、
     payment の 10 s 窓が採点の下限 (3 事象) に届かない。事前登録は負荷を決めていなかった
  3. **Demo の checkout の設定上書き** — 16 スレッドの本機では checkout (Go、上限 20M・`GOMEMLIMIT=16MiB`) の GC が
     回り続けて決済が 1 件も通らなかった。上限 80M・`GOMEMLIMIT=64MiB`・`GOMAXPROCS=2` に (統計ではなく環境の修正)。
     1〜3 は `server/otel/compose.lighthouse.yaml` と `run-otel-flag-schedule --rest` に固定
  4. **配線確認の合格基準と、判定の前提** — p = 1 で採点できた ON 区間が 1 件以上あり、その**過半数**で
     payment に統計タイルが出ること。満たさなければ H4 の判定は出さない (`h4Verdict` が NO VERDICT を返す)。
     事前登録の「検出できなければ配線を先に直す」を機械化したもの。過半数は「配線が通っているか」を分けるための線で、
     検出力の主張ではない (壊れた配線はほぼ 0 しか検出しない)
- **2026-10-06 (H3 の期間と測定の細目・判定規則の閾値は不変。H3 の判定日のデータは未収集の時点で確定)** —
  第 1 段階の保留期間 (10-03〜10-05) は H1/H2/H4 の最終集計で使い切ったので、H3 は新しい区間で測る。
  1. **期間** (user 承認) — 10-07 00:00Z 起点の 7 日。**探索 = 10-07〜10-10、保留 = 10-11〜10-13**
     (第 1 段階と同じ 4+3 の分割)。`run-h3-report` は 10-11 以降を `--holdout` 無しでは拒否し、
     `--holdout` は 10-11〜10-13 ちょうどしか受けない。10-06 以前のデータは H3 の判定に使わない (探索には使ってよい)
  2. **測定** (合成データで決めた) — 2 つの腕: 区間長 60 分 (60 s 窓) と 1 分 (1 s 窓)、どちらも 1 区間 60 窓・
     混合ストリーム。参照 = 直前の等長区間、試行は区間長の 1/6 ずつずらす (重なる)。時間帯 = 観測区間の
     始まりに**最も近い正時** (その試行が最も対称に跨ぐ境界。同日のレビューで「始まりの UTC 時」から訂正)。日周曲線 = UTC 時ごとの bot 比率 (日をまたいでプール。curator が比べる統計量なので
     到着量の曲線は使わない)。傾き = |c(h) − c(h−1)|。相関 = 試行のある時間帯での Pearson。判定は 60 分の腕で
  3. **飽和と沈黙の扱い** (合成データで決めた) — 60 分の腕の**全体の**警報率が 95% 以上なら、相関は日周の機序
     ではなく H1 の依存を映すので**理由付きの保留**。どの時間帯も警報ゼロなら (相関は未定義だが)「集中しない」
     として**棄却**。「全時間帯で 95% 以上」では足りない: 依存を入れた合成 (全体 98〜99%) で 95% を割った
     数時間の残差が r 0.52〜0.57 の偽の支持を出した
- **2026-10-07 (承認の記録・内容の変更なし。H3 の判定日のデータは未見)** — 2026-10-06 の 3 (飽和ガードと沈黙→棄却) は
  合成データで決めたまま user の明示承認が未取得だった。同じ文言のまま user 承認。
- **2026-10-07 (2) (H3 の帰無モデルの変更・判定規則の閾値と測定の細目は不変。H3 の保留期間 10-11〜10-13 のデータは未見)** —
  H3 の判定は `nullModel: "overdispersed"` (過分散を織り込んだ帰無、2026-10-07 の節) の curator で読む。user 承認。
  規律 3 の「許される変更」(仮説が指す統計モデルの変更) に当たる: (a) 合成の誤警報は全構成で後退しない
  (代償は iid での検出力、数値は同節)、(b) 保留期間で 1 回だけ確かめる。
  - **理由**: 独立の帰無では探索データで 60 分の腕が全時間帯 100% に飽和し、事前登録の相関が何も測れない
    (飽和ガードで保留が確定的)。H1 の支持が指した次の課題そのもの
  - **見た後の変更であることの申告**: 探索データ (09-29〜10-02) で、この帰無の 60 分の腕が 37.2%・r 0.574
    (規則なら支持) になるのを**見てから**決めた。同じ帰無の残差 (step タイル・10 s 窓のドリフト) も見ている
  - **実装**: `H3_NULL_MODEL` が `run-h3-report` の既定。`--holdout` は他の帰無を拒否し、同じ 1 回の集計で
    独立の帰無の 60 分の腕を参考行として併記する (判定には使わない)
- **2026-10-07 (3) (H3 の帰無モデルの中身の追加・判定規則と測定の細目は不変。保留期間のデータは未見)** —
  過分散の帰無で step タイルも Šidák gate にかける (ランの潜在水準を τ² の 1 回の引きとして扱う。2026-10-07 (2) の節)。
  (2) の承認 (「進歩的な物を試す」) の延長として、user の実装指示で入れた。step の 30% 規則は分散を見ず、探索データで
  過分散の帰無に残った警報の大半を占めていた。**見た後の変更であることの申告**: 探索データでこの変更後の
  60 分の腕が 31.4%・r 0.534 になるのを見ている (変更前 37.2%・0.574)。independent の出力は不変
- **2026-10-22 (使用済みの保留期間を探索として開く・各判定は記録のまま不変。user 承認「do all」)** —
  規律 2 の「保留用 (見るのは最終集計の 1 回だけ)」を、**判定のための閲覧は 1 回だけ。判定を記録した後は探索データ**と読み替える。
  第 1 段階 (10-03〜10-05、判定 10-06)・H3 (10-11〜10-13、判定 10-14)・第 3 段階 (10-19〜10-21、判定 10-22) の 3 つが対象。
  - **理由** (2026-10-22 (4) のレビュー): 1 回きりの閲覧が守るのは「判定を一度だけ取る」「見た後の変更は新しい保留で確かめる」の 2 つで、
    判定後の閲覧はどちらも壊さない。封印を続けても守るものは無く、失敗した判定の理由を調べる唯一の材料を捨てていた。
    さらに 4+3 日の分割で 3 回とも月曜が保留側に入り、月曜は一度も探索できなかった
  - **守ること**: 判定は書き換えない (読み直しの数値は探索として別に記録する)。開いた日を読んだ後の変更は、新しい保留期間で確かめる。
    `--holdout` は使用済みとして常に拒否。未使用の保留期間は従来どおり封印 (`explorationRangeRefusal`)。
    レポートは使用済みの日を読んだとき、その旨と立っている判定を出力に必ず書く (`spentHoldoutNote`)
  - H4 の判定日 (10-03) を開けた 2026-10-16 の例外 (`--reread-spent-h4-day`) は、この一般化に吸収した

## 2026-09-29 — percentile 実装 / 較正期間 第0段階: Wikimedia 収集器

事前登録 (2026-09-27 (3)) は書き換えていない。以下は実装の記録のみ。

**`agg_func: "percentile"`** — `agg_percentile` (0〜100 の開区間、百分率) を新設。median と同じ生値保持経路
(線形補間 R type 7、p50 は median と厳密一致)。decay 併用・加重イベントは median と同じ2段ガードで拒否、
curator は `aggFuncUnscored`。0.95 は p0.95 として通る (単位の取り違えは範囲検査で捕まらない)。

**Wikimedia 収集器 (第0段階の1項目目)** — `wikimedia-collector.ts` / `run-wikimedia-collector.ts`。
- 保存は v1 の `ts/value/wiki/type/namespace` + `eid` (meta.id、`since` 再購読の重複除去専用の不透明 UUID)。
  ユーザ名・ページ名・コメントは入口で捨てる (テストで書き出し内容を確認)
- **欠落の規則は1本**: 連続する事象時刻の差が `gapToleranceMs` (10s) を超えたら `gaps.jsonl` に記録。
  切断・無音・プロセス停止はどれも再生側からは同じ「事象時刻の穴」に見えるので、原因ごとに分けない。
  基準点は到着順の直前でなく**時刻の最大値** (recentchange は僅かに順不同で、早い落伍者を穴と誤認しない)
- 再起動時は当日ファイルの末尾から eid リングと基準点を復元 → 停止中の時間が静穏でなく欠落として出る
- 当日分は生 JSONL、UTC 日替わりで gzip (非同期)。保存先は `WIKI_DATA_DIR` (既定 `<repo>/data/wikimedia`、gitignore 済)
- 無音 90s で切断して再接続 (指数バックオフ)。User-Agent の連絡先はリポジトリ URL
- 実ストリームで20秒の煙テスト: 635件 (約32 evt/s、bot 52%)。ペイロード形状は想定どおり
- **未了 (第0段階)**: 再生ハーネスと指標 (φ・ラグ1自己相関・シャッフル帰無・注入)、合成データでの検算、
  ログオン時再起動のタスクスケジューラ登録とスリープ設定 (個人環境の作業なので CLAUDE.local.md 側)

## 2026-09-29 (2) — 較正期間 第0段階: 再生ハーネスと指標

事前登録は書き換えていない (明確化 3 点は同節の改訂履歴に追記)。

**実装** — `real-data-harness.ts` / `run-real-data-report.ts`。calibration.ts の `mulberry32` と
`hasAnomalyTile` を export しただけで、合成較正の経路は不変。
- **読み込み** `loadWikiDir` — 日ファイル (`.jsonl` / `.jsonl.gz`) と `gaps.jsonl`。日範囲で絞れる
- **仮想時計** — 再生は事象時刻のみ (`Date.now` 不使用)。`applyLens` を直接呼び、区間は
  半開 `[from,to)` (隣り合う区間が境界の事象を共有しない)
- **盲目** — `planTrials` は収集の欠落に触れる試行を `blindByGap` として**別に数え**、率の分母に入れない。
  φ のブロックも同様 (`blindBlocks`)
- **① 帰無較正** `runNullCalibration` — R_real と FA_shuffle を同じ区間・同じレンズで測る
- **② 注入** `runInjectionPower` — 標的キーの窓 (レンズ自身の格子上、区間の 80% 位置) の事象を
  一定割合 0 へ。標的が `MIN_VALID_COUNT` 未満なら `targetThin` (採点不能、外れではない)
- **φ・ラグ 1** `dispersionProfile` — Pearson 分散比 Σnᵢ(mᵢ−p̂)²/(p̂(1−p̂)) / (k−1)。p̂ は
  10 分ブロック内の局所値 (日周ゆらぎを窓内過分散と取り違えない)。独立なら期待値が**窓サイズによらず厳密に 1**
- **保留期間の強制** — `run-real-data-report` は 2026-10-03 以降の日を `--holdout` 無しでは拒否する
  (規律 2 を運用任せにしない)

**合成データでの検算 (テスト 13 件、全通過)** — 真値が構成上わかる合成ストリームで:
- iid: φ = 0.95〜1.05 (1 s / 10 s)、per-wiki φ も ≈ 1、R_real・FA_shuffle は共に設計値近傍 (< 9%)
- 依存を入れる (stickiness 0.5、理論 φ = (1+s)/(1−s) = 3): φ 2.4〜3.6、R_real が FA_shuffle の 2 倍超、
  シャッフルで設計値に戻る — **計測器が依存を検出でき、かつ自分では警報を足さない**
- 注入: 全反転 (fraction 1) の検出力 > 0.9、fraction 0 で ≈ 0、記録した真値が計画と一致
- ラグ 1 の検算で判明: 推定量は −1/k の偏りに対し**不偏** (12 seed の平均差 −0.003/−0.002) だが、
  10 秒窓は sd 0.04 と**ノイジー**。最初のテスト許容 0.05 は狭すぎた (推定量の誤りではない)。
  許容は測った sd の 3 倍 (1 s: 0.03、10 s: 0.12) に置いた

**実データへの初接触 (探索日 = 1 日目、収集開始から約 10 分・n は僅少なので結論ではない)** —
検算の結果が実データで**設計どおり動く**ことの確認のみ。φ = 4.2 (1 s) / 7.0 (10 s)、R_real 83% (24/29) に
対し FA_shuffle 2.3% (2/87)。H1 の予想 (φ > 1.5、R_real ≥ 2×FA_shuffle) の方向だが、
**判定は保留期間の数値でのみ行う**。

**未了 (第0段階)**: ログオン時再起動のタスクスケジューラ登録とスリープ設定 (個人環境 = CLAUDE.local.md 側)。
OTel Demo 用の OTLP 受け口は第 1 段階の 1 日分 (H4) に必要になるまで着手しない。

## 2026-09-29 (3) — 直近実装のレビュー修正と、待たずに作れる H4 の部品

**レビューで出た欠陥 3 件 (同日修正、`loadWikiDir` と `runInjectionPower`)**
- 数日分を全件メモリに載せる際、1 件ごとに `keys` を作っていた (48 evt/s × 4 日 ≒ 1,660 万件で
  数 GB)。同じ (wiki, type, namespace) は 1 つの keys を共有する
- `align: "epoch"` のレンズでは注入窓の位置が `origin(=0) + 位置` になり 1970 年に落ちて
  試行が全て「対象が薄い」に分類されていた。観測区間の始点から数えて格子に丸める
- 収集器を `Stop-Process` で止めると (Windows は SIGTERM が届かない) gzip の途中で落ち、
  `.jsonl.gz` が切れたまま / `.jsonl` と両方残る。loader は両方読んで**落ちる or 二重計上**
  していた。同じ日に生の `.jsonl` があればそれだけを読む (gzip 開始前に書き終わっているため)
- 記述の訂正: 日別ファイルの日付は**到着日**。到着 ≥ イベント時刻なので保留期間の漏洩は起きない
  (探索範囲の末尾が数秒欠けるだけ)。φ の期待値は「ちょうど 1」ではなく N/(N−1) 倍 (≤ +0.5%)

**H4 の部品 (事前登録の「1 日分が必要になるまで着手しない」を、ユーザ判断で前倒し)** —
待つ理由が無いものを先に作った。事前登録の値の割り当て (value/keys/weight) は変えていない。
- `otlp-receiver.ts` / `run-otlp-receiver.ts`: OTLP/HTTP **JSON のみ** (protobuf は 415、gzip 可)。
  ts = span の**終了**時刻、value = ERROR なら 0、keys = service + op、weight = 1/p
  (W3C tracestate の `ot=th:` = OTEP 235 の棄却閾値、無ければ `sampling.probability` 属性、
  無ければ 1)。**span の種別は絞っていない** (kind は行に記録するが group キーにしない) —
  どの種別を数えるかは再収集なしで再生側が選べる。バッチ再送は span id で重複除去、
  イベント時刻の 30 秒超の穴は gaps.jsonl (盲目)
- `run-otel-flag-log.ts`: 障害フラグの ON/OFF を `flags.jsonl` に記録する真値ログ
  (受け口とは別ファイル・別クロックで、受け口が真値を書き換えられない)
- 再生側: `loadOtelDir` (weight 付き)、`thinEvents(events, p, rng)` — p = 1 の記録を p = 0.5 / 0.1 に
  間引いて weight 1/p を付ける。実データを p 別に取り直さずに H4 の p 軸が測れる
- **意図して手を付けていない**: 加重窓の警報率の実測 (H4 の予想そのもの。実データが要る)、
  OTel Demo の実起動 (数 GB を使うので 1 日だけ)、フラグ切替のスクリプト (Demo の flagd 構成に依存)。
  H3 は事前登録どおり第 2 段階 (7 日以上) — 前倒しの対象ではない

## 2026-09-30 — 収集の取りこぼし (探索 2 日目) と収集器の修正

事前登録 (2026-09-27 (3)) は書き換えていない。規則 5「収集の欠落は盲目」はそのまま。
変えたのは**欠落をいつ・どう確定するか**の実装と、再接続の位置の求め方。

**何が起きたか**
- 19:49 JST に OS 再起動。ログオン時にタスクが収集器を起動したが、action が `node.exe` 直接だったため
  コンソール窓が出ており、邪魔なので閉じられて 20:12 JST に `0xC000013A` で終了。ログの出力先も無かった。
  停止前の区間 (19:13〜19:49 JST) は起動直後の `since` で埋まっていた
- 22:20 JST に手動で再起動。`since` で約 2 時間を遡る途中、**欠落 7 件**が記録された。
  recentchange は Kafka の `eqiad` / `codfw` 2 トピックで、当日は eqiad が本流、codfw は 5 分に 5 件程度
  (稼働していない側のデータセンター)。遡り取得では codfw が数秒で現在時刻に追いつき、eqiad はまだ過去を読む。
  最大時刻基準の欠落検知は、eqiad がこれから埋める区間を穴として記録した (**偽の欠落**)
- さらに遡り取得中に接続が 1 回切れ、再接続の `since` が「最大時刻 − 60 s」= codfw の現在時刻から
  計算されて 13:18Z から再開した。eqiad の 11:21〜13:18Z は一度も読まれていない (**本物の取りこぼし**)。
  時刻で並べ替えると穴として残っている
- **取り直さない** (ユーザ判断)。区間は 2 日目 = 探索期間で、保留期間には触れていない。
  gaps.jsonl の 11:12〜13:21Z には偽の穴 (後で埋まった区間) も入っているが、判断を誤らせる向きではなく
  盲目側に倒れるだけなので、後から書き換えない

**修正 (`wikimedia-collector.ts`)**
- **トピック別の再開**: SSE の `id:` 行はトピックごとの位置 (`timestamp` か `offset`) を持つ。これを
  `Last-Event-ID` に載せて再接続する (`resumeAssignments`)。timestamp は重複除去用の重なり分だけ戻し、
  offset はそのまま使う。`offset: -1` (その接続でまだ何も届いていないトピック) を「最新」のまま送ると、
  停止中に出た分を飛ばすので、**その接続の開始時刻**に置き換える。実ストリームで、時刻指定の再開が
  トピックごとに効くことを確かめた
- **欠落は、埋まる見込みが消えてから確定**: 穴は開いた状態で持ち、事象が入れば縮める・割る。
  **最も古い開いた穴**が `gapSettleMs` (既定 10 分) の間埋まらなかったときに gaps.jsonl に書く。
  遡り取得は古い順に埋まるので、上の穴は下の穴が埋まり終わってから時計を動かし始める
  (さもないと、2 時間の遡りに 1 時間かかる間に上の穴が誤って確定する)。OTLP 受け口は
  `settleMs: 0` で従来の挙動のまま
- **状態の保存**: 再開位置と未確定の穴を `collector-state.json` に保存する (5 秒ごと・終了時、
  一時ファイル + rename)。古い状態が残っても、数秒分を読み直すか、穴を開いたままにするだけで、
  どちらも安全側
- **再生ハーネス**: `loadWikiDir` は未確定の穴も盲目として読む。状態ファイルが読めなければ
  **集計自体を拒否する** (読み飛ばすと、その穴を静穏として読んでしまう)
- `Last-Event-ID` が使えないとき (状態ファイルが無い) の `since` は、最大時刻ではなく
  最も古い開いた穴から計算する
- テスト 11 件追加 (計 467): 今日の 2 症状の再現 (静かなトピックが先行して遡り取得が追う / 遡り取得中の再接続)、
  トピック別の再開、再起動をまたいだ状態の引き継ぎ、ハーネスが未確定の穴を読むこと

**運用の修正**
- タスクの action を `conhost.exe --headless powershell.exe ... -File server/scripts/run-wiki-collector.ps1`
  に変更。窓が出ず、ログは起動ごとに `data/logs/` へ出る。タスクの「失敗時に再起動」は**起動に失敗した
  ときだけ**効き、起動後の異常終了では再起動しない
- 点検と運用の手順を project skill `wiki-collector-ops` にまとめた。本当に取りこぼしたかは gaps.jsonl ではなく
  **時刻で並べ替えて**判定する (到着順だと、遡り取得中は偽の穴だらけに見える)

**教訓** — 「到着順 ≒ 時刻順」は**ライブで読んでいる間しか**成り立たない。複数パーティションのストリームを
遡って読むと、パーティション間の到着順は時刻と無関係になる。最大時刻を 1 本で持つ設計は、欠落検知と
再開位置の両方でこの仮定に乗っていた。合成テストは 1 パーティションしか模していなかったので、
実運用で再起動するまで見えなかった。

## 2026-09-30 (2) — H4 の整備: フラグ切替器・コレクタ設定・H4 レポート

事前登録 (2026-09-27 (3)) は書き換えていない。09-29 (3) で「フラグ切替のスクリプト (Demo の flagd 構成に依存)」
として残していた部分を、Demo のソース (858f76f、collector-contrib 0.160.0) を読んで作った。Demo 自体はまだ起動していない。

**Demo を読んで分かったこと (事前登録の文言に影響するもの)**
- `paymentServiceFailure` は **`paymentFailure` に改名**されている。値は真偽ではなく失敗率の数値バリアント
  (`"10%"`〜`"100%"`、`off` = 0)。しかも **`"90%"` の値は 0.95** — ラベルは値ではない。真値ログには
  バリアント名と**値**の両方を書く。事前登録の `paymentServiceFailure` は「例:」として挙げた名前なので、
  判定規則は変わらない
- Demo には flagd-ui 内蔵のスケジューラがあるが、フラグ・時刻・バリアントを**乱数で**選び、履歴は flagd-ui の
  中にしか残らない。「予定どおりに切り替え、真値ログに残す」には使えない
- **ファイルを直接書かない理由が 2 つある**: flagd-ui は `demo.flagd.json` を起動時に 1 回だけ読み、以後は
  キャッシュを丸ごと書き戻す (外から書いた変更は次の UI 操作で黙って消える)。また Docker Desktop for Windows では
  ホスト側からバインドマウントのファイルを書き換えても、コンテナ内の flagd の監視に届くとは限らない。
  そのため Demo 自身の UI と同じ経路 (Envoy `/feature/api/write` → flagd-ui → ファイル → flagd) で書く

**作ったもの**
- `otel-flag-schedule.ts` / `run-otel-flag-schedule.ts` — 予定は固定 (既定: 先頭 OFF 30 分、以後 ON 10 分 / OFF 50 分 × 23 ≒ 24 h、
  `paymentFailure` を `50%`)。切り替えるたびに flagd の評価 API (`/flagservice/…/ResolveAll`) を読み、
  **flagd が実際にそのバリアントを返し始めた時刻** (`confirmedTs`) を辺として記録する。確認できなければ
  `confirmedTs: null` と書き、捨てない。起動時と Ctrl+C で必ず休止バリアントに戻して記録する。
  照合は値でなくバリアント名で行う (proto3 JSON は 0 を省くので `off` の値は読めない)
- `real-data-harness.ts` — `loadFlagTruth` (真値ログ → ON 区間。ファイルが無ければ拒否 = 「一度も ON でない」と読まない)、
  `flagExclusion` (ON 区間 + 余韻)、`planTrials` / `runNullCalibration` に `exclude` (障害時間を帰無に入れない。
  盲目とは**別に** `excluded` として数える)、`runFlagDetection` (ON 区間ごとに 1 試行: 参照 = ON 直前、
  観測 = ON + settle から。事前登録の「p = 1 で検出できること」= 配線確認)。`HOLDOUT_FROM_DAY` を
  ハーネスに移し、2 つのレポートが同じ定数を読む
- `run-otel-report.ts` — p = 1 / 0.5 / 0.1 ごとに OFF 区間の警報率と ON 区間の検出を出し、事前登録の H4 判定規則を
  機械的に当てはめる。p = 1 で既に設計値を超えたら「規則の外」と出す (事前登録に無いケースを支持/棄却に丸めない)
- `server/otel/otelcol-config-lighthouse.yml` — Demo の `OTEL_COLLECTOR_CONFIG_EXTRAS` で読ませる設定。
  traces を `otlp_http` (`encoding: json`) で `host.docker.internal:4318` の受け口へ。配列は上書きされるので
  既存の exporter (`debug`, `span_metrics`) を繰り返している
- テスト: 合成ストリームで、ON 区間に target だけ落とすと 12/12 検出・何も無ければほぼ沈黙・除外を入れると
  障害時間が帰無の率に混ざらないこと。切替器は偽の Demo (fetch の差し替え) で書き込み → 確認の往復と未確認時の記録

**実走前の 3 点 — 同日 user 承認で下記の推奨どおり確定し、事前登録の改訂履歴 (2026-09-30) に記載。
トレース単位の間引きは `thinByTrace` として実装し、`run-otel-report` はこちらを使う (テスト 483 件)**
1. **H4 のレンズ** — `window 10s × group_by service`、区間 60 s、settle 30 s。事前登録は H4 のレンズを決めていなかった
2. **間引きの単位** — `thinEvents` は事象ごとの独立な間引き。実際の head sampling は**トレース単位** (1 トレースの span は
   まとめて残るか消える)。同じ操作を 1 トレースで何度も呼ぶ service では、窓の中の事象が相関し、Kish の有効 n が
   想定より楽観的になる。H4 が問うのが「実際のサンプリングで加重窓の較正が崩れるか」なら、トレース単位の間引きが
   より忠実。受け口は `eid = traceId:spanId` を保存しているので、再収集なしで切り替えられる
3. **Demo を回す日** — 最終数値は保留期間 (10-03〜10-05) のものという規則と、配線確認は探索期間中に済ませたい
   事情がある。案: 探索期間中に 1〜2 時間の短い通し (配線確認のみ)、本番の 1 日は保留期間中

## 2026-10-01 — 探索期間の中間読み (H1・H2) と、H2 の測定器が問いを測れていない件

探索期間 (09-29〜) の約 40 時間分 (749 万事象、確定欠落 8 件) で `run-real-data-report` を回した。
**探索の数値であって判定ではない** (判定は保留期間 10-03〜10-05 の数値で 1 回だけ)。

**H1 — 予想どおりの方向に強く出ている**
- φ (混合): 1 s 5.22 / 10 s 13.72 / 60 s 38.14。per-wiki でも 2.62 / 4.74 / 11.98 (wiki を分けても 1 を大きく超える)
- ラグ 1: 1 s 0.176 / 10 s 0.369 (独立なら −0.002 / −0.017)
- 10 s 混合: R_real 100% (227/227) に対し FA_shuffle 3.7% (25/681)。1 s 混合: R_real 82.2% / FA_shuffle 4.3%
- シャッフルで依存を壊すと設計値 4.6% に戻る = **周辺分布のモデルは正しく、壊れているのは独立の仮定**。
  判定規則 (FA_shuffle ≤ 6.05% かつ R_real ≥ 2×FA_shuffle) の「支持」側に大差で入っている

**H2 — 検出力が G に対して平ら (G=4: 59.7% → G=256: 58.8%)。規則を機械的に当てはめると「棄却」だが、
測定器を疑って 2 つ足したところ、どちらも問いの前提を崩していた**
- **注入なしの対照** (`fraction: 0`、同じ窓・同じ対象): 対象窓に統計タイルが出る率が **約 44%**。
  検出力 59% のうち注入で上乗せされたのは約 15 pt。H1 の依存が対象 wiki (commonswiki、bot の一括アップロード) の
  帰無を既に光らせていて、H2 の「検出力」は誤警報で底上げされている
- **実効 family** (`selection.scoredWindowCount` の平均): G=4 で 18.7、G=16 以降 26.4〜26.9 で**頭打ち**。
  1 s 窓では下位の wiki は 1 窓 3 事象 (`MIN_VALID_COUNT`) に届かず採点に入らない。H2 の予想は
  「family が N×G に膨らむ」ことを機序にしているが、このレンズとこのデータでは **G=256 でも family は 27 程度**で、
  G は名目上のノブでしかない
- つまり今の規則での「棄却」は、仮説 (family の膨張が検出力を削る) を試した結果ではない。
  機序が発動していない + 検出力の物差しが依存で汚れている、の二重

**やったこと (測定器の透明化のみ。判定規則は触っていない)**
- `InjectionResult.meanFamilySize` を追加 (採点した試行の family の平均)。テスト: 太い 1 キー + 細い 20 キーで
  family が太いキーの窓数 (≈10) に留まること (484 件)
- `run-real-data-report` の H2 行に `null control` と `family` を併記

**決定 (user 承認、同日)**: (a) 規則は据え置き、対照と family を併記し、family が G とともに増えなければ
「機序が発動していない」として理由付きの保留にする。事前登録の改訂履歴 (2026-10-01) に記載。
見送った案: 判定前提を規則に足す (規則の変更になる)、family が膨らむレンズ (10 s 窓) で測り直す
(探索の数値を見た後のレンズ変更になる)

## 2026-10-01 (2) — H4 の予行: OTel Demo を初めて動かし、配線確認を止めていた 3 つを外す

H4 の判定用 1 日分 (保留期間中) の前に、Demo を本機で初めて起動して予行した。予行のデータは
`data/otel-rehearsal*` に分け、判定には使わない。構成は最小・観測スタック無し (`compose.yaml` + `compose.extras.yaml`)。
Kafka 系は full 構成にしか無いので外れ、メモリ上限の合計は約 4.1 GB、実使用は約 1.3〜1.5 GB
(WSL の上限 6 GB に収まる。cairn / engram のコンテナは予行中は止めた)。

**予行 1 (休止 `off`、既定の負荷) — p=1 で payment を 0/1 検出、なのにレポートは SUPPORTED と出した**

1. **checkout が動いていなかった** — Demo の checkout (Go) は上限 20M・`GOMEMLIMIT=16MiB`。16 スレッドの本機では
   CPU 583%・起動 7 分で CPU 時間 6 分 26 秒の空回りで、checkout のスパンは 0、`/api/checkout` は proxy で全て失敗、
   payment には決済が 1 件も届かなかった。ログは空、OOMKilled も再起動も無く、ヘルスチェックも通るので**外からは
   健全に見える**。上限 80M・`GOMEMLIMIT=64MiB`・`GOMAXPROCS=2` で CPU 0.01%、proxy の POST 失敗 0/98 に
2. **流量** — 既定の 5 ユーザ (待ち 1〜10 s、checkout のタスク重みは 32 中 2) では決済が約 20 s に 1 回、
   1 決済で payment のスパンは 2 本 (`charge` と `Charge`)。10 s 窓は 0 か 2 で、3 以上の窓は 0/13。
   HTTP 型 50 ユーザ・ブラウザ型なしで 1 窓 ≈ 10
3. **平常時に一度も失敗しない** — フラグ OFF の payment は値がすべて 1。参照の分散がゼロなので curator は
   payment を採点しない (`isReferenceUsable`、2026-08-18 に 3 箇所を 1 述語へ統一したもの)。
   合成テストは平常の成功率を 0.95 と置いていたのでこの穴が見えなかった。休止を `10%` に
4. **レポートが配線確認の失敗を無視して判定を出した** — 事前登録は「p=1 で検出できなければ配線を先に直す」だが、
   `run-otel-report` は p=1 の検出 0/1 のまま規則を機械的に当てはめ、試行 1〜2 件の OFF 警報率で SUPPORTED と出力した。
   `h4Verdict` に切り出し、p=1 で採点できた ON 区間の過半数で検出しない限り NO VERDICT

3 は統計層の性質でもある: **一度も失敗したことのない対象に最初の失敗が来ても、この curator は検出できない**。
実運用でよくある形。参照が全て同じ値のときの正確な裾 (事後予測なら 0 でない確率が付く) は統計層の変更なので、
期間中には入れない (Wikimedia 側の H1/H2 の数値にも波及する)。期間後の候補として記録する

**変えたもの**: `server/otel/compose.lighthouse.yaml` (checkout と負荷生成器の上書き)、`run-otel-flag-schedule --rest`
(既定 `10%`。省略時に「flagd の現在の defaultVariant」を休止とみなす旧挙動は、ON のまま落ちた実行の後に
ON を休止と誤認しうるので、明示指定を既定にした)、`h4Verdict`。テスト 3 件追加 (487 件):
`--rest` の検証、分散ゼロの対象は ON を何度入れても検出 0 であること、判定の関所。
事前登録の改訂履歴 2026-10-01 (2) に記載

**予行 2 (休止 `10%`、50 ユーザ、ON 4 分 / 休止 6 分 × 4、01:43〜02:22Z) — 配線確認は通った**

- 切替 9 回すべて flagd で確認 (+0.7〜1.3 s)。スパン 410,403 件 (約 150 /s)、収集の穴 0。checkout は 25 MiB で
  空回りは再発せず、payment 以外のコンテナも上限内
- **p=1 で payment を 4/4 検出** (採点不能 0、参照の汚染 0)。`h4Verdict` の関所を通る。p=0.5 は 3/4、p=0.1 は 0/4
- OFF の採点は 8 試行しかなく (45 分の予行では ON/settle の除外 12 に対して OFF が短い)、警報 1/8 は p=1/0.5/0.1 で同じ。
  関所を通った後の規則の出力は「outside the rule (p=1 が設計値超え)」だが、**n=8 の 1 件なので判定ではない**。
  settle を 90 s・150 s に延ばしても p=1 の 1 件は残る (1/5) ので、ON 直後の尾を拾っているわけではない
- 判定用の 1 日 (既定の予定: 先頭 30 分、ON 10 分 / 休止 50 分 × 23) では OFF の試行は 1,000 前後になる見込み。
  p=0.1 の検出 0/4 は H4 の規則の外 (規則は OFF の警報率で判定する) で、記録するだけ
- 残る確認: 1 日分 (約 1,300 万スパン) を再生ハーネスに一度に載せたときのメモリ。予行 2 は `--max-old-space-size=4096` で走らせた

**判定日 = UTC 2026-10-03 (user 決定、同日)**。`server/scripts/run-h4-day.ps1` を 1 回限りのタスク
(`dcp-lighthouse-h4-day`、10-02 23:20Z 起動) から無人で回す。切替器は 10-02 23:30Z に開始 (先頭 30 分)、
ON は 10-03 00:00Z〜22:10Z の 23 回、受け口と Demo は 10-04 00:10Z に止める。予定は事前登録の既定のまま。
予行 2 の受け口は Claude Code のバックグラウンドタスクとして動かしていて、2 時間の上限で止められた
(予定の終了後だったので欠けは無い) — 24 時間の実行は OS のタスクに置く。短い予定 (ON 2 分 × 1) での通しの試運転で
2 つ踏んだ:
- **`Docker` という名前の関数が `docker.exe` を隠した** — PowerShell の名前は大文字小文字を区別しないので、
  関数の中の `& docker` が自分を呼んで再帰し、深さの上限で落ちるまで約 10 分 CPU を回した。
  コンテナの退避は何もせずに先へ進んだ (失敗が「動いていない」と同じ値に見えた)
- **nvm の `node.exe` は中継** — `Get-Command node` が返す `...\nvm\.nodejs\node.exe` は実体を子として起こす。
  中継の PID を止めても受け口は残ってポート 4318 を掴み、次の受け口が EADDRINUSE で即死したのに、
  残った方が書き続けたのでデータは揃って見えた。実体のパスを渡し、片付けはプロセスツリーごと、
  起動前にポートの空きを確かめ、受け口が起動直後に落ちたら先へ進まない

## 2026-10-03 — 判定日の最初の 1 時間: product-catalog の GC 空回りで payment が枯れていた

判定日 (UTC 10-03) の点検で見つけた。受け口は止まらず (欠落 0・不正 0)、切替器も予定どおり ON/OFF を
真値ログに書いていたが、**payment の span が 00:00Z〜01:00Z で 28 件しか無かった** (予行 2 は 10 分に約 780 件)。
全体でも 10 分 2 万 span と予行の 1/5。原因は checkout (2026-10-01) と同じ形で、**product-catalog も
メモリ上限 20M・`GOMEMLIMIT=16MiB` で 16 スレッドのホストでは GC が回り続ける** (CPU 約 450%・
`context deadline exceeded`・span 0 件)。frontend のページも checkout の経路も product-catalog を待つので、
負荷を 50 ユーザにしても決済まで届かなかった。予行 2 では同じ設定のまま動いていた —
上限ぎりぎりで止まるかどうかが起動ごと (または再起動後の状態) に違うらしく、**予行で通ったことは
この設定の安全を言わない**。

対処: `server/otel/compose.lighthouse.yaml` に product-catalog の上書き (80M・`GOMEMLIMIT=64MiB`・
`GOMAXPROCS=2`、checkout と同じ) を足し、00:58Z に `up -d product-catalog` で入れ替えた。依存で
otel-collector も作り直されたので、数秒の span 欠落がある。直後は product-catalog が CPU 8%・healthy、
受け口の書込みが毎分 1.2k → 5k に戻った。**00:00Z〜約 00:58Z の最初の ON (00:00〜00:10Z) は
payment が枯れていたので判定に使えない** — 事前登録の規則 (欠落は盲目) どおり、レポートの
payment 件数が足りない窓は採点されず、除外として数えられる。判定日の残り (01:00Z の ON 以降、22 回) は
そのまま使う。事前登録の規則・予定・レンズは変えていない (Demo の資源設定だけの変更)。

## 2026-10-04 — 判定日の完走と、直後の予期せぬ再起動

H4 の判定日 (UTC 10-03) は **予定どおり完走した**。切替器は 10-03 22:10Z に `schedule complete` で終わり、
ON/OFF 46 行 + 先頭の 1 行 = `flags.jsonl` 47 行。受け口は 00:00〜22:12:59Z の 13,044,073 span を
欠落 0・不正 0・重複 0 で書き、**payment は 01:00Z 以降 10 分あたり 590〜720 件で一定**
(product-catalog の上書き後。00:00〜00:10Z の最初の ON は除外のまま)。

その直後 (10-04 07:13 JST = 10-03 22:13Z) に PC が**また予期せず再起動した** (Kernel-Power 41、2 回目)。
欠けたのは 22:13Z〜00:10Z の片付けだけで、**ON 区間は全て 22:10Z までに終わっていたので、
判定に使うデータは欠けていない**。受け口と切替器は再起動で消えたが、どちらも役目を終えていた。
片付けは走らなかったので手で行った: Docker Desktop を起動 (再起動後は上がっていない) →
Demo は restart policy で勝手に上がっていたので `compose stop` → cairn-qdrant / engram-qdrant /
engram-gateway を `docker start`。Wikimedia 収集器はログオン後 (09:50 JST) に起動し、
EventStreams から遡って取得、10-04 のデータは 22:12:59Z から途切れ無し・未確定の穴 0。
**集計 (H4 レポート) はまだ走らせていない** — 保留期間は 10-05 まで、最終確認は
`--holdout` を 1 回だけ。

## 2026-10-06 — 第 1 段階の報告: 保留期間の最終集計

保留期間 (UTC 10-03〜10-05) が終わった 10-06 03:47Z 以降に、`--holdout` を**各レポート 1 回だけ**走らせた
(`run-real-data-report --from 2026-10-03 --to 2026-10-05` と `run-otel-report --from 2026-10-03 --to 2026-10-03`、
既定のレンズ・seed のまま)。走らせる前の点検で見たのは時刻の穴だけ: Wikimedia は 9,177,710 件が
10-03 00:00:00Z〜10-05 23:59:59Z に途切れ無く、10-03 22:13Z の再起動区間も遡り取得で埋まっていた
(5 秒を超える間隔は 10-05 04:09Z の約 8 秒 × 2 のみ、欠落の閾値 10 秒未満)。**欠落の総量は 0**
(Wikimedia・OTel とも)。見た後に変えたパラメータは無い。

**H1 (依存) — 支持**

| 窓 | φ 混合 | φ wiki 別 | ラグ 1 | R_real | FA_shuffle |
|---|---|---|---|---|---|
| 1 s | 3.79 | 2.13 | 0.161 | 75.0% (9721/12959) | 6.0% (2346/38877) |
| 10 s | 7.63 | 3.67 | 0.270 | 99.8% (430/431) | 5.0% (65/1293) |
| 60 s | 18.76 | 8.27 | 0.117 | — | — |

規則 (FA_shuffle ≤ 4.55% + 1.5pt かつ R_real ≥ 2×FA_shuffle) を 10 s で満たす。1 s も満たすが
FA_shuffle 6.03% は許容上限 6.05% すれすれ。シャッフルで依存を壊すと設計値付近に戻る =
**周辺分布のモデルは正しく、警報の膨張は依存構造による**。φ は窓が広いほど大きい (固まりが窓より長い)。

**H2 (group 数) — 理由付きの保留 (機序が発動していない)**

| G | 検出力 | 対照 (注入なし) | 実効 family |
|---|---|---|---|
| 4 | 61.8% | 38.6% | 24.1 |
| 16 | 61.7% | 38.5% | 25.5 |
| 64 | 61.4% | 38.8% | 25.7 |
| 256 | 61.4% | 38.7% | 25.7 |

機械的な判定は**棄却** (G=256 の 61.4% は 0.5×61.8% を下回らない)。ただし実効 family が 24.1 → 25.7 と
N×G の膨張がほぼ起きておらず (探索期間と同じく G=16 以降で頭打ち)、改訂履歴 2026-10-01 の規則 2 により
**保留**とした (+7% を「増えていない」と読む判断は user 承認)。対照が約 39% 光ることも探索期間どおり。

**H4 (サンプリングの重み) — 規則の外 (p = 1 で既に設計値超え)**

| p | OFF 警報率 | ON 検出 (payment) |
|---|---|---|
| 1 | 9.1% (48/528) | 20/23 |
| 0.5 | 23.7% (125/528) | 18/23 |
| 0.1 | 13.0% (68/524) | 1/22 |

配線確認は通過 (p = 1 で 20/23)。しかし p = 1 の OFF 警報率 9.1% が設計値 4.55% を超えるので、
支持 (p = 1 ≤ 4.55%) にも棄却 (両方 ≤ 4.55%) にも当たらない (`h4Verdict`: "p=1 already exceeds the
design rate")。加重が入る前の非加重モデルが既に外れている。H1 と同じく依存によるものと読むのが
自然だが、この日はシャッフル帰無を測っていないので**推測**に留める。p = 0.5 > p = 0.1 の非単調は、
p = 0.1 では採点できない窓が増え package あたりの機会が減るためかもしれない (探索的な観察、判定に使わない)。

**次に取り組む統計課題**: **過分散を織り込んだ帰無分布** (分散を膨らませた二項・多項、またはブロック
ブートストラップ)。H1 の支持がこれを指し、H4 の p = 1 の超過も同じ穴の可能性が高い。H2 (階層補正・FDR)
は機序が発動していないので後回し。

**収集の継続 (user 判断)** — 収集器は止めず、第 2 段階 (H3、7 日以上のデータが要る) に向けて継続する。
データは `data/wikimedia` / `data/otel` (gitignore 済) に保持し、期限は第 2 段階の終わりまで。
**未決**: H3 を判定する前に、H3 用の探索/保留の区間を事前登録の改訂履歴で決める必要がある
(10-03〜10-05 は H1/H2 の最終集計で既に 1 度見ている)。出力は `data/logs/holdout-*-20261006-124912.txt`。

## 2026-10-06 (2) — H3 の測定器と、探索データで見えた飽和

H3 の期間と測定の細目を事前登録の改訂履歴 (2026-10-06) に書いた。実装は `real-data-harness.ts` の
`runDiurnalAlarms` / `h3Verdict` と起動口 `run-h3-report.ts`。合成ストリームに日周曲線のつまみ
(`diurnalAmplitude`、0 なら従来とバイト同一) を足した。テスト 492 件。

**合成での検算** (3 日・2 evt/s・60 分の腕、6 seed。下のレビュー修正後の値): 振幅 0.3 の日周を入れると
r 0.90〜0.95 で全て支持、平坦な iid は警報率 0〜10% で支持は 0 (棄却 5・保留 1)、依存 (stickiness 0.5) を重ねると全体 98〜100% で
飽和の保留。**1 日分だと相関はかなりノイジー** (平坦で r 0.49、日周で 0.45 が出る seed がある) —
24 個の時間帯での Pearson という規則の性質で、保留期間が 3 日あることが効いている。
**副産物**: 1 s 窓に 2 件しか入らない低密度では、平坦な iid でも 1 分の腕の 97% が光る
(`step_up`/`step_down` が薄い窓の連なりで出る)。実データ (約 35 evt/s) の密度では起きないが、
step 検出が `isScorable` 相当の下限を見ていない可能性がある (未調査)。

**探索データでの初接触** (09-29〜10-02、H3 の判定には使わない日): 60 分の腕は**全時間帯で 100%**
(487/487) → 規則は飽和の保留。1 分の腕も 99.1%。日周曲線そのものは実在する (bot 比率 0.46〜0.79、
00Z と 04Z の傾きが大きい) が、**今の帰無モデルでは H1 の依存が全部を光らせて日周の効果を測れない**。
H3 を意味のある形で問うには、先に**過分散を織り込んだ帰無分布** (第 1 段階の報告で選んだ次の課題) が要る。
保留期間 (10-11〜10-13) までに間に合わなければ、そのまま測れば飽和の保留になる見込みが高い。

**同日のレビューで出た欠陥 2 件 (修正済、テスト 493 件)**
- **時間帯の割り当てが半時間ずれていた** — 試行を観測の始まりが**属する**時 (切り捨て) に入れていたが、
  11:50 に始まる試行は 10:50〜11:50 と 11:50〜12:50 を比べる = 12:00 を跨ぐので |c(12) − c(11)| と
  照合すべきもの。切り捨てだと急な段差の警報が傾きゼロの直前の時に漏れる (12:00Z と 00:00Z に段差を
  入れた合成で、傾き 0 の 11Z/23Z が 83% 光り r 0.74)。**最も近い正時**に入れて r 0.86、日周の sin では
  0.81〜0.87 → 0.90〜0.95。滑らかな sin のテストではずれが表に出なかった。段差の合成をテストに固定
  (60 分の区間は 30 分離れた段差も半分跨ぐので、隣の時が 30〜50% 光るのは区間長の性質)。
  探索データの結論 (60 分の腕が全時間帯 100% で飽和) は割り当てに依らないので不変
- **`--holdout` が保留期間の途中でも走れた** — 1 回きりの集計を集め切る前に使えてしまう。10-13 の UTC 日が
  終わるまで拒否する (第 1 段階の起動口にも同じ穴があったが、そちらは使用済み)
- **第 1 段階の起動口の関所を付け替えた (user 承認)** — `run-real-data-report` / `run-otel-report` は
  10-03 以降の日を `--holdout` 無しで**永久に**拒否していたため、次の課題 (過分散の帰無) を 10-07〜10-10 の
  探索データで試すと H1 の指標が出せなかった。`stage1RangeRefusal` 1 本に寄せ、拒否は
  **2 つの保留期間 (第 1 段階 10-03〜10-05・H3 10-11〜10-13) に触れる日だけ**、`--holdout` は
  使用済みとして常に拒否 (2 度目の 1 回目は無い)。H3 の保留期間を見られるのは `run-h3-report --holdout` だけ

## 2026-10-07 — 過分散を織り込んだ帰無 (opt-in) と、探索データでの初測定

第 1 段階の報告で選んだ次の統計課題。`SnapshotCurator` に `nullModel: "independent" | "overdispersed"` を新設
(既定は independent = 事前登録のすべての数値を測った curator、出力はバイト同一)。レポートは
`run-real-data-report` / `run-h3-report` に `--null-model overdispersed` で切り替える。テスト 501 件。

**モデル** — 窓ごとに潜在率があり、参照の率のまわりに窓間分散 τ² で散る (ランダム効果)。
- τ² は**参照窓だけから**一元配置 ANOVA (DerSimonian–Laird 型) で推定: τ̂² = max(0, (MSB − MSW)/n₀)。
  観測窓から推定すると異常が自分の物差しを広げる (comparisonSE が既に禁じている自己参照)
- 正規経路: SE² = σ²(1/n + 1/N) + τ²(1 + Σnₖ²/N²)。正確な裾: Dirichlet 多項の集中度を
  同じ予測分散に合わせて下げる (比率は保つ)。τ̂² = 0 なら両経路とも independent と同一
- **τ̂² 自体の推定誤差を t 分布で扱う** — 最初は τ̂² を既知として差し込んだが、実データ (09-30) で
  標準化偏差の分散が 1 s 窓 (参照 10 窓) で一様に約 1.45 だった。τ̂² の自由度 ν = (K−1)(1 − MSW/MSB)²
  を Satterthwaite で全体の SE と合成し、Student-t の裾を等価 z にして Šidák gate へ (`studentizeZ`)。
  τ² の寄与が 0 に近づくと df → ∞ で independent に連続的に戻る

**合成での検算** (1000 seed)
- ランダム効果の帰無 (中心 0.6・1 s 窓 35 事象): 潜在 sd 0.1 で independent 48.9% → overdispersed **5.0%**、
  sd 0.15 で 81.8% → 5.0% (参照 10 窓)。ただし sd 0.15 で参照を 30 / 60 窓にすると 7.9% / 8.9% —
  強い τ では正確な裾が置くベータ分布と潜在分布 (ここでは正規) の形の差が出る。実データの潜在分布の形は未知
- iid の既存スイート: 誤警報は全構成で下がる (既定形 3.7% → 2.0%、RC レンズ 2.3% → 1.4%)。
  **代償は検出力** — τ̂² が iid でも半分ほどの参照で偶然 0 を超えるため: 0.8 深さ 99.7% → 90.4%、
  0.9 深さ 35.4% → 21.2%、RC の 0.5 深さ 98.0% → 85.9%、0.7 深さ 58.4% → 38.7%。強い異常 (0.6 / RC 0.2) は 100% のまま。
  既定を切り替えないのはこのため (iid が真なら不要な保守性)

**探索データ (09-29〜10-02) での初測定 — 判定ではない**

| | independent (10-01 の中間読み) | overdispersed |
|---|---|---|
| H1 10 s 窓 R_real / FA_shuffle | 100% / 3.7% | **18.7%** / 2.4% |
| H1 1 s 窓 R_real / FA_shuffle | 82.2% / 4.3% | **18.3%** / 3.1% |
| H2 G=4 検出力 / 対照 | 59.7% / 約 44% | 35.0% / 32.1% |
| H3 60 分の腕 全体 / r | 100% (飽和) | **37.2% / r 0.574** |
| H3 1 分の腕 全体 / r | 99.1% | 57.8% / r −0.407 |

- **残差の内訳** (09-30 の 1 日、タイル種別): 1 s / 10 s 窓では spike・dip が約 5% まで下がり、残りは
  **step タイル** (`step_up`/`step_down`、全体の 12%)。H3 の 1 分の腕も step が主 (654 中 step_up 188・step_down 122、
  spike/dip は約 7.5%)。step 検出は「3 窓続けて 30% の相対シフト」という**分散を見ない規則**なので、帰無モデルの
  変更では動かない — 次の課題候補 (2026-10-06 (2) の「step 検出が `isScorable` 相当の下限を見ていない」と同根)
- 10 s 窓 (参照 30 窓) の spike/dip にはドリフトの残差がある: 標準化偏差の分散が観測区間の最初の窓で 0.97、
  参照から離れるほど約 1.4 に伸びる。窓間の自己相関 (ラグ 1 = 0.33) を τ² が拾い切れていない
- H2 は対照が 32% 光るまま — 対象の commonswiki の帰無がまだ依存で汚れている

**決定 (user 承認、同日)**: H3 の判定 (保留期間 10-11〜10-13) にこの帰無を使う。事前登録の改訂履歴 2026-10-07 (2) に記載。
以下は判断前に書いた論点の記録: 使うなら 10-11 より前に
事前登録の改訂履歴に書く必要がある (規律 3: 許される変更は統計モデルの変更だけ、合成スイートを後退させない・
保留期間で再確認)。60 分の腕は飽和が解けて規則が意味を持つようになったが、探索で r 0.57 を見た後の変更である
ことも併記すべき。検出力の代償は上記。

## 2026-10-07 (2) — 過分散の帰無で step タイルも判定にかける

前節で残差の主だった step タイルは「3 窓続けて 30% の相対シフト」という形の規則だけで決まり、分散を一度も
見ていなかった。`nullModel: "overdispersed"` のときだけ、step も**統計的な主張**にする: 30% 規則は形の定義として
残し、ランの平均のずれが spike/dip と同じ Šidák 補正後の閾値を、τ² を含む SE で越えることを追加で課す。
independent の出力はバイト同一 (step の既存テスト・AR の数値は不変)。テスト 503 件。

- **ランの潜在水準は τ² の 1 回の引き**として扱う (SE² = σ²(1/n_run + 1/N) + τ²(1 + Σnₖ²/N²)、τ² を窓数で割らない)。
  実データの窓は自己相関している (ラグ 1 = 0.17〜0.33) ので、τ²/m は持続するドリフトに持っていない証拠を
  与える。参照 10 窓からラグ相関を推定して割り引く案は、推定がぶれて外れるとリベラル側に倒れるので採らない
- **09-30 の 1 日でのタイル内訳** (前節の probe と同じ抽出):

| レンズ | independent | overdispersed (step は 30% 規則のまま) | overdispersed (+ step 判定) |
|---|---|---|---|
| 1 s 窓・10 s 区間 | 80.8% | 16.2% | **4.9%** |
| 1 s 窓・60 s 区間 (H3 の 1 分の腕) | 99.7% | 47.7% | **7.6%** |
| 10 s 窓・300 s 区間 | 100% | 21.7% | 19.4% (残りは spike/dip のドリフト) |

- **代償 — 持続する段差の step タイルとしての検出が弱い** (500 seed、5 窓のシフト、1 窓 35 事象・参照 10 窓):
  iid で 0.6→0.2 の step は 100% → 56%、ランダム効果 (潜在 sd 0.1) では 95% → 6%。ただし同じ区間の dip としては
  97% / 72% 拾う。「段差の形」を名乗るには、参照 10 窓から推定した τ² の t 補正 (自由度 3〜9) と 1 回の引きの仮定が
  重なって厳しい。参照が長ければ緩む

**探索データ (09-29〜10-02) で測り直し — 判定ではない**

| | independent | overdispersed (前節) | overdispersed + step 判定 |
|---|---|---|---|
| H1 1 s 窓 R_real / FA_shuffle | 82.2% / 4.3% | 18.3% / 3.1% | **4.1% / 2.6%** |
| H1 10 s 窓 R_real / FA_shuffle | 100% / 3.7% | 18.7% / 2.4% | **13.4%** / 2.4% |
| H3 60 分の腕 全体 / r | 100% (飽和) | 37.2% / 0.574 | **31.4% / 0.534** |
| H3 1 分の腕 全体 / r | 99.1% | 57.8% / −0.407 | **6.0% / 0.231** |
| H2 G=4 検出力 / 対照 | 59.7% / 約 44% | 35.0% / 32.1% | **0.7% / 0.4%** |

- **H1 の 1 s 窓は設計値に届いた** (R_real 4.1% 対 設計 4.6%)。10 s 窓の 13.4% は spike/dip のドリフト残差
- **H3**: 1 分の腕は 6.0% でほぼ平坦 (r 0.23) = 事前登録の「1 分では集中しない」と整合。60 分の腕は r 0.53 で
  閾値 0.5 のすぐ上 — 保留期間で 0.5 を割る可能性は十分ある
- **H2 の検出力が消えた理由**: 前節の 35% のほぼ全部が対照 (32%) と同じ誤警報で、その中身が step だった。
  注入そのもの (1 窓の 80% を反転、平均のずれ −0.39) は、対象の commonswiki の潜在率の sd τ ≈ 0.32
  (09-30、1 s 窓) に対して 1.2τ — 過分散の帰無から見れば普通の 1 窓の揺れで、検出されないのが較正どおりの答え。
  独立の帰無で出ていた +15pt の上乗せは、帰無を過小に見積もった上での数字だった。H2 は第 1 段階で保留確定済みで判定に影響しない
- **H3 の測定器への影響**: H3 は `H3_NULL_MODEL = "overdispersed"` で読むので、この step 判定は H3 の判定にも入る
  (改訂履歴 2026-10-07 (3))

## 2026-10-08 — 到達目標の再整理: 観測と予見を、数理だけで、較正つきで

別プロジェクト (VCP の論文側) から「AI の自律運用と書き込みの境界」についての共有ノートが届いた (依頼ではなく共有)。
その中の「灯台モデルで仮想値による予見を試験中」という記述を実装と照合したことをきっかけに、出発点の DCP 側の議論を
読み直し、灯台が今何に到達しようとしているかを整理した (user と合意)。

**DCP の出発点 — shadow は軽量な予見の器だった**
- dcp-core の設計文書「ブレインとシャドウの作法」(draft・採用未確定): **シャドウ = 推論ゼロの短期予測バッファ**
  (予測の範囲は数秒〜1 分、出力は数値、手段は数理のみ)。新チャネル候補 **`$F` (Forecast)**。
  認識の段は「過去 (Recorder) → 今 `$ST` → 直近の未来 `$F` → 解釈 `$I` → 決定」で、推論は後半 2 段だけ。
  ZISV (推論を使わない試験パイプラインの並走と、統計差での構造選択) はその特殊例
- dcp-docs の `pipeline.md`: **Shadow weight pattern** (`$O` 変換で仮想 shadow ストリームを作り、本番適用の前に
  `$ST-O` で確かめる) と **Predictive Control Pattern** (楽観・基準・悲観のシナリオを並走させ、本番がそこへ至る前に先手を打つ)。
  「Brain は推測しない。`$ST-O` の数値を読んで判断する」

**灯台が引き受けたもの** — 観測パラメータをデータに (`$Q`)、遡及的再観測、継続的な観測者。上の段のうち
「過去」と「今」で、**`$F` も what-if の仮想ストリームも実装していない** (2026-10-08 時点、コードを検索して確認)。
2026-09-27 からは数理統計とストリーム処理への特化 (AI 開発支援ではない) に舵を切り、実データの較正が主になった。

**方向が変わったように見えて、予見の前提を作っていた**
- 予測制御の判断は `pessimistic < 0.80` のような**比較**で、灯台が測ってきたのはその比較の外れ方だった:
  package 単位 29% (2026-07-28)・RC レンズ 41% (2026-09-27)・実データで独立を仮定すると 99.8% (2026-10-06)。
  統計層を直さないと「統計的に裏付けられた判断」は成り立たない
- 過分散の帰無 (2026-10-07) は**次の窓の予測分布**そのもので、警報は「実値が予測の外に出た」を意味する。
  予見のうち「外れを正しく判定する側」は既にある。無いのは生成側
- 較正ハーネスの変換は DCP の `$O` 分岐の仮想ストリームと同じ形をしている (用途が較正なだけ):
  注入 =「この窓が 80% 落ちたら見えるか」、シャッフル =「事象が独立だったら」、トレース単位の間引き =「p で標本化していたら」。
  真値を別に記録している点も同じ

**到達目標** (README の「到達目標」節に要約)
> 灯台は、DCP の「観測 → 予見 → 解釈 → 決定」のうち、**観測と予見を数理だけで、軽量に、較正つきで**担う層。
> 予見を名乗るには、まず予見と実値のずれを誤警報率が分かる形で測れる物差しが要る。今はそれを実データで確かめている段階。

**H3 の判定 (10-14 以降) の後の工程 — 予見の生成へ** (未着手。順序は案で、H3 の結果で変わりうる)
- **F1 周期合わせの参照** — 「前日の同時刻」のような参照レンズ。最も単純な予見を参照に使う。H3 が支持なら事前登録どおりの次の課題
- **F2 `$F` の行** — curator の予測分布を、予測の範囲 (horizon) と信頼度つきの予見の行として出す。予見と、
  それを判定する物差しが同じ分布から出る
- **F3 仮想ストリームの常設** — ハーネスの変換を、本番と並走する shadow ストリームに格上げする
  (DCP の予測制御パターンの、較正つき版)

**守る作法** (共有ノートの論点のうち、灯台の過去の欠陥と同型のもの)
- **仮想であることは専用の軸で持ち、読み手はすべてその軸を見る** — 疎化の代表値を `count` に入れなかった判断
  (2026-08-18) と、「印を付けたが読み手が見ていない」欠陥 (`aggFuncUnscored`、2026-08-25) と同じ形。
  予見の参照で比べた package は、比べた相手が実データか予見かを名乗る
- **戻せるかどうかを決定の型ごとに宣言する** — 2026-08-18 の実測で LLM の誤警報の大半 (59%) は戻せる
  `replayRequest` に集中し、断定的な決定は 4.5% だった。散文の規律は指示したチャネルではなく多用されていた
  チャネルを削った。確認を集める場所はコード側で型ごとに決める。今のパイロットで実際に書き込むのは
  `replayRequest` (`$Q[observe]` の変更、戻せる) だけで、reroute/quarantine/schemaUpdate は表示のみ
- **審議の再生** — ClaudeBrain の生の出力は残していない (決定のログのみ)。`meta.snapshotTs` ごとに残せば、
  レンズを変えて審議を再実行できる。予見の検証にも効く

## 2026-10-14 — H3 の最終集計: 支持、ただし 60 s 窓の帰無はまだ過小

保留期間 (UTC 10-11〜10-13) が終わった後、`run-h3-report --from 2026-10-11 --to 2026-10-13 --holdout` を
**1 回だけ**走らせた (帰無は `overdispersed`、既定のレンズのまま)。走らせる前の点検で見たのは時刻の穴だけ:
3 日間 8,001,215 件で 5 秒を超える間隔は 0、10-11 03:52Z の OS 再起動区間も遡り取得で埋まっていた。
**欠落の総量は 0**。見た後に変えたパラメータは無い。出力は `data/logs/h3-holdout-report-20261014.txt`。

| 腕 | 警報率 (設計 4.6%) | r(警報率, bot 比率の勾配) | 探索期間 (10-07 (2) 時点) |
|---|---|---|---|
| **60 分 (60 s 窓)** | 21.2% (89/420) | **0.621** | 31.4% / 0.534 |
| 1 分 (1 s 窓) | 3.7% (967/25908) | −0.025 | 6.0% / 0.231 |
| 参考: 60 分・独立の帰無 | 100% (420/420) | — (飽和) | 100% |

**H3 — 支持** (事前登録の規則: 60 分の腕で r ≥ 0.5、飽和ガード 95% 未満)。警報は bot 比率が動く時間帯に
集まる (03Z: 勾配 0.178 で 66.7%、06Z: 0.115 で 55.6%)。1 分の腕は設計値付近で日周と無相関 =
事前登録の「1 分では集中しない」と整合。独立の帰無なら規則は「飽和で保留」と読んだので、
**判定を可能にしたのは過分散の帰無** (改訂 2026-10-07 (2) の切替の効果が同じ 1 回の閲覧に記録されている)。

**ただし物差しはまだ合っていない** — 60 分の腕の全体警報率 21.2% は設計値の約 4.6 倍。支持は
「警報の出る時刻が日周の勾配と重なる」という主張であって、60 s 窓の誤警報率が較正されたという意味ではない。
14Z〜18Z は勾配が小さい (0.009〜0.028) のに 33〜50% 光っており、勾配だけでは説明できない残差がある。
探索期間で残っていた「参照区間の外へのドリフト」(10-07) と同じ形。H3 の支持が指す次の課題は、事前登録どおり
**F1 周期合わせの参照** (前日の同時刻を参照にして日周を参照側に吸わせる)。

**収集の停止 (user 判断)** — H3 の判定をもって Wikimedia 収集器を停止し、ログオン時起動のタスクは無効化
(削除はしていない)。収集期間は 2026-09-29〜10-14。データは `data/wikimedia` (gitignore 済) に保持。
収集期間中の穴: 09-30 の取りこぼし (既記録) と、10-09 09:15Z・09:32Z の約 10 s × 3 件
(再開位置から読み直しても埋まらなかったので上流側で事象が流れていなかった見込み、盲目として扱う)。

## 2026-10-14 (2) — 較正期間のまとめと、次の実装順

較正期間 (2026-09-27 事前登録、収集 09-29〜10-14) の 4 仮説に判定が付いたので、結果が指す改善点を 1 本の
実装順にまとめた (user の依頼で整理)。2026-10-08 と前節では次を F1 (周期合わせの参照) としていたが、
**その前に帰無の改修を入れる**。理由は下の「順序の理由」。

**期間の結論**

| 仮説 | 判定 | 指したもの |
|---|---|---|
| H1 依存 | 支持 (10-06) | 窓内の独立は実データで崩れる → 過分散の帰無 (10-07 に実装) |
| H2 group 数 | 理由付きの保留 (10-06) | 機序 (family の膨張) が発動しなかった。問いは残る |
| H3 日周 | 支持 (10-14) | 直前区間の参照は日周の立ち上がりで外れる → 周期合わせの参照 |
| H4 加重 | 規則外 (10-06) | p = 1 (非加重) で既に 9.1%。加重の問いまで届かなかった |

事前登録の終了条件のうち「収集器が止めてある」は 10-14 に満たした。「次に取り組む統計課題が 1 つ選ばれている」は
下の 1 を選ぶ。「保存場所と保持期限」は未決 (末尾)。

**残った外れ方 — 窓より長い時間の依存**

過分散の帰無 (τ²) で依存の大半は吸収できたが、残りの外れ方には形がある:

| 窓幅 | 過分散の帰無での警報率 (設計 4.6%) | φ (第 1 段階の保留期間) |
|---|---|---|
| 1 s | 4.1% (H1 探索、10 s 区間) / 3.7% (H3 保留、1 分の腕) | 3.79 |
| 10 s | 13.4% (H1 探索、300 s 区間) | 7.63 |
| 60 s | 21.2% (H3 保留、60 分の腕。日周の分を含む) | 18.76 |

- **窓が広いほど外れる** — 窓内の標本誤差が小さくなるほど、窓をまたぐ構造が前に出る。φ が窓幅とともに伸びる
  (固まりが窓より長い) のと同じ向き。出どころの違う数値を並べているので傾向として読む
- **参照から離れるほど外れる** — 10 s 窓で、標準化偏差の分散が観測区間の最初の窓で 0.97、参照から離れるほど
  約 1.4 に伸びる (10-07)。窓平均のラグ 1 自己相関は 0.17〜0.33
- **今の帰無の前提** — 窓ごとの潜在率は、参照の率のまわりの**互いに独立な**引き (τ²)。これでは「隣の窓とは似ている」
  「時間が離れるほどずれる」を表せない。step の「ランは τ² の 1 回の引き」(10-07 (2)) も、この穴を手で塞いだ近似
- **代償も同じ根から出ている** — τ̂² を参照窓だけで推定するので、参照 10 窓では自由度が 3〜9 しかなく、iid でも
  半数ほどの参照で偶然 τ̂² > 0 になる。0.8 深さの検出力 99.7% → 90.4%、step としての検出 100% → 56% (iid)・
  95% → 6% (潜在 sd 0.1)

外れ方には 2 つの成分がある。**確率的な依存** (ラグとともに広がる。10 s 窓・300 s 区間の残差は日周がほぼ効かない
長さなのでこちら) と、**周期的な変動** (日周。H3 が示した分)。前者は帰無で、後者は参照の選び方で扱う。

**改善の芯 — 比較の分散を、観測と参照の時間関係の関数として持つ**

窓の潜在率 θ を時間の過程とみなし、依存を variogram γ(h) = ½·E[(θ_{t+h} − θ_t)²] で表す。観測窓 o と参照の
プール平均 (重み w_k = n_k/N) の差の帰無分散は

    Var = 2·Σ_k w_k·γ(o − r_k) − Σ_j Σ_k w_j·w_k·γ(r_j − r_k) + σ²·(1/n_o + 1/N)

- **今の過分散の帰無は、γ が平らな特殊ケース** — γ(h) = τ² (h > 0) を入れると τ²·(1 + Σw_k²) になり、今の
  SE² = σ²(1/n + 1/N) + τ²(1 + Σnₖ²/N²) と一致する。新しい統計を足すのではなく、今の仮定を 1 つ外す一般化
- **重みの和が 0 の比較 (対比) なら、どれも同じ式で分散が出る** (−Σ_i Σ_j λ_i·λ_j·γ(t_i − t_j))。step のラン平均、
  周期合わせの参照 (前日の同時刻)、差の差 (前日の同じ時間帯の変化と比べる) はどれも対比なので、F1 はこの機構の上に乗る。
  step の「1 回の引き」も手当てではなくデータで決まる (iid なら 1/m で縮み、相関していれば縮まない)
- **γ は参照区間ではなく、長い履歴から推定する (変動の参照)** — 水準は直前の参照から、変動の構造は参照の終わりまでの
  長い履歴 (例: 24 h) の窓要約から取る。観測窓と参照窓のラグは最大 2K − 1 窓あるが、参照の中のラグは K − 1 窓までしか
  無く、参照だけで推定すると外挿が要る (2026-10-07 に残った「参照の外へのラグの外挿」)。履歴ならそのラグを直接見られ、
  推定に使える窓対も桁違いに多いので、t 補正の自由度の問題も同時に緩む
- 窓要約は十分統計量 (count / sum / sumSq) だけなので軽い。生事象を長く持たない「溜めすぎない」方針と両立する。
  十分統計量なので窓幅をまたいで厳密にプールできる (`downsample_factor` と同じ)
- 標本誤差は差し引く: 窓平均の差の二乗から各窓の σ²/n を引いてから γ を出す (ANOVA の MSW と同じ役)

**実装順**

0. **先行の小粒: step 検出の下限 (independent の帰無)** — 1 s 窓に 2 事象の低密度では、iid でも step が 97% 光る
   (10-06 (2)、未調査)。independent は本番の既定なので、潜在バグかどうかを先に確かめる。調べるだけなら小さい

1. **時間依存の帰無 (variogram)** — 終了条件の「次の統計課題」。新しい `nullModel` の値として足し、
   **`independent` と `overdispersed` の出力は変えない** (H3 の判定と事前登録の数値を再現できるように)
   - 窓要約の履歴 → 標本誤差を引いた γ̂ (頑健推定。本物の出来事が γ を膨らませるのを抑える)。
     **履歴は参照の終わりで切る** (観測窓を含めると異常が自分の物差しを広げる。τ² を参照窓だけで推定したのと同じ理由)
   - 上の式を spike/dip の SE、正確な裾の Dirichlet 集中度 (今 τ² が入っている位置)、step のラン平均に入れる。
     自由度は窓対の数から出し、今と同じ Satterthwaite で合成する
   - **ハーネスと較正器の中だけで作って測る**。本番 (`index.ts`) への配線は 2 の後
   - **測って確かめる予想** (合成で真値と照合し、実データは探索として読む):
     - iid: γ̂ ≈ 0 で independent とほぼ同じ判定に戻り、過分散の帰無で失った検出力 (90.4%・step 56%) が戻る
     - 窓をまたいで相関する潜在率 (AR(1) など) の合成で設計値に収まる。今の過分散の帰無はここで外れるはず
     - 既存の較正スイート (RC レンズ・薄い窓・skew・加重) を後退させない
     - 実データ: 標準化偏差の分散がラグに依らず 1 付近になる。H1 の 10 s 窓が設計値に近づく。H3 の 60 分の腕は
       下がるが、日周の分は残る (それは 3 の仕事)
   - 残る前提: variogram は γ が時刻に依らないことを仮定する。長いラグには日周が混ざり、変動の大きさ自体が
     時間帯で変わるかもしれない。周期的な分は 3 で参照側に吸わせ、変動の参照にも周期合わせが要るかを 3 で測る

2. **比較の宣言を `$Q` に** — 今は帰無モデルが curator のコンストラクタ引数、参照は `replaySpanWithReference` に
   書かれた「直前の等長区間」で、どちらも `$Q` に無い。2026-07-25 の「隠れレンズ」(参照集合が宣言されていなかった) と
   同じ形。参照も帰無も 1 種類のうちは再現性に響かないが、3 で 2 種類目の参照が本番に入ると、どの比較から出たタイルかが
   分からなくなる。検出 = (観測レンズ, 参照レンズ, 比較演算子) のうち後ろの 2 つと、1 の変動の参照 (履歴の長さ) を宣言にし、
   `SnapshotPackage` が自分の比較を名乗る。レンズ連鎖には入れない (07-25: 比較はレンズの 1 段ではない)

3. **F1 周期合わせの参照** — H3 の支持が事前登録で指したもの。1 の対比として作る: (a) 前日の同時刻、(b) 差の差
   (前日の同じ時間帯の変化と今の変化を比べる。日ごとの水準の違いを打ち消す)。参照も窓要約から作れる (mean 系の
   レンズに限る。median は生値が要る)。測るもの (既存データ、探索として): 60 分の腕の時間帯別警報率が勾配と
   相関しなくなること (r < 0.2 = H3 の棄却側) と、全体が設計値付近に下がること。直前区間の参照を同じデータで並べて対照にする

4. **第 3 段階: 見ていないデータで確かめる** — 収集済みの 16 日 (09-29〜10-14) は、探索・保留とも**すべて見た**。
   1 と 3 の主張は、このデータでは探索の数値にしかならない。1 と 3 が固まった時点で事前登録 (仮説・判定規則・期間) を書き、
   新しい保留期間で 1 回だけ見る。期間を先に決めて保留分を見なければ、収集は開発と並行して再開してもよい。
   H4 (加重窓の正確な裾) を問い直すかもここで決める: 1 の帰無で既存の OTel の 1 日の p = 1 が設計値に収まるなら、
   p = 0.1 の問いに初めて答えられる (その場合は判定用の OTel の 1 日を新しく回す)

5. **F2 `$F` の行** — 1 の γ で最良線形予測 (kriging の重み) と予測分散を出し、horizon と信頼度つきの予見の行にする。
   実値が来たら同じ機構で外れを判定する = 予見の較正を誤警報率で測れる (10-08 の「予見と物差しが同じ分布から出る」)。
   参照の平均ではなく予見と比べるので、比べた相手が実データか予見かを package が名乗る (10-08 の作法)

6. **F3 仮想ストリームの常設** — 10-08 のまま。戻せるかどうかを決定の型ごとに宣言する

**順序の理由** — 1 は 3 と 5 の「分散の半分」を作る。周期合わせの参照は 24 時間離れた参照なので、時間の離れた比較の
分散が無いまま入れると日ごとの水準の違いで光り、「周期の参照は効かない」と誤読しかねない。2 は 2 種類目の比較が
本番に入る前に要る。4 は 1 と 3 を見ていないデータで確かめる。5 と 6 は確かめた物差しの上に載せる。

**順序の外**
- spike 側の未使用予算を dip 側へ回す案 (2026-09-27 (2) で未測定) — 1 で検出力の基準が変わってから測る
- H2 (group 数) — 機序が発動するデータ (family が G とともに実際に膨らむレンズ) が来たら。階層補正・FDR はその後
- Brain 側: 高速分類器 (Jev、アクセス待ち)、実 API でしか確かめられない 2 件 (Opus 5.5 がプロンプトを拒否するか・
  `BRAIN_ANSWER_SCHEMA`)、審議の生出力の保存 (10-08) — 統計層の順序とは独立

**未決 (user 判断)**
- 収集データの保持期限 — 10-06 に決めた「第 2 段階の終わりまで」に達した。1 と 3 の探索に使うので、第 3 段階の
  報告まで保持を提案 (Wikimedia 1.3 GB・OTel 2.0 GB、どちらも gitignore 済み)
- 収集の再開時期と、第 3 段階の期間
- 第 3 段階に OTel の 1 日を含めるか (Docker を他のプロジェクトと共有しているので、日程の調整が要る)

## 2026-10-14 (3) — 実装順 0: step は形の規則だけで出ていた (independent の帰無)

実装順の 0 (「1 s 窓に 2 事象の低密度で step が 97% 光る」10-06 (2)、未調査) を調べた。**事象の少ない窓の問題ではなく、
independent の帰無では step が統計の判定を一度も通っていなかった**。step は「3 窓続けて参照の平均から 30% ずれる」
という形の規則だけで決まり、過分散の帰無でだけ Šidák gate にかけていた (10-07 (2))。30% が窓の揺れに比べて小さい
ところでは偶然のランで出る — 率 0.4・1 窓 10 事象なら窓平均の SD は率の約 39%。パイロット (率 0.88〜0.95) では
30% が数 SD にあたるので表に出なかった。

**修正 (user 承認、案 1)** — 両方の帰無で、(A) step のランも spike/dip と同じ Šidák gate にかける (independent では
τ² が無いので独立標本の SE のまま)、(S) 採点できない窓 (`isScorable` を満たさない窓) はランを切る。
30% 規則は形の定義として残す。

合成の iid (1 s 窓・60 窓・400 試行、spike/dip/step の package 誤警報率、設計 4.6%):

| 率 | 1 窓の事象数 | 修正前 independent | A | A + S |
|---|---|---|---|---|
| 0.40 | 2 | 98.0% | 10.0% | 0.8% |
| 0.40 | 3 | 97.5% | 8.5% | 1.8% |
| 0.40 | 5 | 88.6% | 4.1% | 2.3% |
| 0.40 | 10 | 72.1% | 6.6% | 6.6% |
| 0.40 | 35 | 8.0% | 5.8% | 5.8% |
| 0.95 | 2〜35 | 不変 | 不変 | 不変 |

- 過分散の帰無では、S の分だけ低密度が下がる (率 0.4・2 事象 5.3% → 0.8%)。1 窓 10 事象以上は不変
- **既存テストは修正後も全件そのまま通った** (AR の検出・較正の帯・step の既存テスト)。追加 3 件 + H3 の起動口 1 件で 507 件
- **残り**: 1 窓 10〜35 事象の independent で 5.8〜6.6% と、設計値を 1〜2pt 超える。step の検定は Šidák の family
  (採点できる窓の数) に数えていない追加の検定なので、その分だけ膨らむ。step の扱いは実装順 1 (時間依存の帰無) で
  対比として作り直すので、family の扱いもそこで決める
- **過去の数値への影響**: 第 1 段階 (H1/H2/H4) と H3 の判定値は、修正前の規則 (independent では step に gate なし) で
  出したもの。再現は修正前のコミット (`d5d13d4`、H3 の実行時は `9d90c16`) で行う。第 1 段階 H1 の 1 s 窓 FA_shuffle
  6.03% (許容上限 6.05% すれすれ) には、実データの率 (bot 比率 0.3〜0.5) でこの規則が上乗せしていた分が含まれていたと
  考えられる (測り直しはしていない。保留期間は使用済み)

**H3 の起動口も使用済みとして塞いだ** — 第 1 段階の起動口は保留期間を常に拒否するが、`run-h3-report --holdout` は
「10-13 が終わる前」しか拒否しておらず、使い終えた 1 回を再び取れた。`h3RangeRefusal` を新設し、第 1 段階と同じく
両方の保留期間の外だけを探索に開き、`--holdout` は常に拒否する (併記していた独立の帰無の参考行も削除。出力は
`data/logs/h3-holdout-report-20261014.txt` に残っている)

## 2026-10-14 (4) — 実装順 1 の見立て確認: 依存は確認、加えて裾が重い

1 (時間依存の帰無) の実装に入る前に、10-14 (2) の見立て「残りの外れ方は窓より長い時間の依存」を、コードを変えずに
測って確かめた (user 承認)。実データは**探索日だけ** (09-29〜10-02・10-06〜10-10・10-14。両方の保留期間の外。
到着日のファイルに混ざる前日分は捨てた) を読んだ。測定スクリプトは手元の作業領域に置き、リポジトリには入れていない。

**(a) 窓平均の variogram (標本誤差を引いた γ̂(h)、全窓対)**

| 窓幅 | γ̂(1) | γ̂(10) / γ̂(1) | γ̂(60) / γ̂(1) | 参考: 6 h / 12 h / 24 h |
|---|---|---|---|---|
| 1 s (平均 37 事象) | 1.35e-2 | 1.15 | 1.21 | — |
| 10 s (371 事象) | 2.45e-3 | 1.83 | 2.18 | 6.2 / — / 3.8 (×γ̂(1)) |
| 60 s (2228 事象) | 1.48e-3 | 1.98 | 3.37 | 8.7 / 12.1 / 4.6 (×γ̂(1)) |

- **γ はラグとともに上がり、窓が広いほど上がり方が大きい** — 1 s ではほぼ平ら (今の τ² の仮定で足りる)、60 s では
  1 時間で 3.4 倍。10 s・60 s では「参照の中で見た揺れ」が「参照と観測の間の揺れ」を過小に見積もる
- この γ̂ を 10-14 (2) の式に入れ、参照の中の ANOVA が見る平らな τ² と比べると、60 窓の比較の SE は観測区間の最初の窓で
  1.12 倍、最後の窓で 1.47 倍 (60 s)、1.05 → 1.21 倍 (10 s)、1.01 → 1.05 倍 (1 s)
- 日周の山: 60 s では 12 h で最大、24 h で γ̂(1) の 4.6 倍まで戻るが、1 時間 (3.4 倍) より大きい。**前日の同時刻を
  そのまま参照にすると、直前区間より比較の分散が大きい**見込み。3 では (b) 差の差のほうが有望 (3 で測る)

**(b) 警報が観測区間のどこに出るか (過分散の帰無、今のコード、探索日)**

| 腕 | package 警報率 | spike/dip の窓あたり率: 観測区間の前 → 後 (6 分割) |
|---|---|---|
| 1 s 窓・10 s 区間 (H1) | 3.9% | 5.3‰ → 5.3‰ (平ら) |
| 10 s 窓・300 s 区間 (H1) | 15.9% | 6.2‰ → 12.5‰ → … → 13.3‰ (最初の 5 窓だけ低い) |
| 60 s 窓・60 分区間 (H3) | 27.8% | 6.7‰ → 10.7 → 14.2 → 19.5 → 24.1 → 30.3‰ (単調に 4.5 倍) |

- 平らな τ² が正しければ位置によらず一定のはず。**60 s では参照から離れるほど単調に増える** = 見立てどおり
- 格子は参照の始まりに合わせた (`origin`)。ハーネス (最初の事象に合わせる) とは窓の切り方がわずかに違うので、
  記録済みの 13.4% (10 s)・31.4% (60 分の腕、10-07〜10-10) とは一致しない
- **ただし参照のすぐ隣でも多い** — 60 s の最初の 10 窓で 6.7‰。60 窓の Šidák の窓あたり予算は 0.78‰。
  (a) の γ̂ で説明できるのは 1.12 倍の SE ≈ 3‰ まで

**(c) 窓平均の差の裾 (MAD で標準化、ラグ 1)**

| 窓幅 | 過剰尖度 | 3.36 を超える割合 (正規なら 0.08%) |
|---|---|---|
| 1 s | 0.0 | 0.08% (×1.0) |
| 10 s | 0.6 | 0.37% (×4.7) |
| 60 s | 1.4 | 1.09% (×13.9) |

- **10 s・60 s では窓から窓への動きの裾が重い** (bot の一括作業の始まり・終わりのような跳び)。SD で標準化しても
  60 s で正規の約 7 倍。variogram は 2 次のモーメントしか見ないので、**これは 1 では消えない**

**(d) 合成で 2 つの仕組みを切り分けた** (60 + 60 窓・1 窓 300 事象・潜在率 sd 0.05・400 試行、過分散の帰無)

| 潜在率 | package 警報率 (設計 4.6%) | spike/dip の窓あたり率: 前 / 中 / 後 (3 分割) |
|---|---|---|
| 窓ごとに独立・正規 (γ が平ら) | 3.5% | 0.25 / 0.88 / 0.63‰ |
| AR(1) ρ = 0.90 | 15.3% | 5.1 / 5.8 / 5.0‰ |
| AR(1) ρ = 0.97 | 29.8% | 5.6 / 17.8 / 26.0‰ |
| 窓ごとに独立・t(3) の裾 | 40.0% | 9.0 / 9.4 / 8.6‰ |

- 今の帰無は前提どおりのデータでは設計値に収まる (3.5%)
- **窓をまたぐ相関はどれも外れる**。相関が区間より短いと位置によらず一様に多い (参照平均の不確かさの過小評価)、
  区間程度に長いと位置とともに増える。実データ 60 s の形は後者 (ρ = 0.97) に近い
- **裾の重さだけでも外れ、位置によらず平ら**。実データの「参照のすぐ隣でも多い」分はこちらの形

**結論と 1 への反映**

- 見立ては確認できた。1 (variogram の帰無) はそのまま進める。測る予想に「60 s で警報が位置によらず平らになる」を加える
- **新しく分かった残差: 裾の重さ**。1 の後も、10 s・60 s では参照のすぐ隣の分 (60 s で窓あたり 3〜7 倍) が残る見込み。
  1 で使う長い履歴の窓要約から、**標準化した対比の経験分布**を作れば、正規分布の代わりにその分位点で判定できる
  (同じ履歴を 2 次のモーメントだけでなく分布として使う)。新しい保持は要らない。ただし本物の出来事 (一括作業の始まり) を
  帰無に吸うかどうかの線引きが要るので、**1 の後に残差を測ってから決める** (1b として扱い、今は実装しない)
- 1 s の腕 (H1 の主腕) は 3 つの測り方すべてで今の帰無で足りている。1 の効果が出るのは 10 s 以上の窓

## 2026-10-14 (5) — 実装順 1: 時間依存の帰無 (variogram) を実装し、測った

10-14 (4) の見立て確認を受けて 1 を実装した (user 承認)。新しい `nullModel: "variogram"` として足し、
**`independent` と `overdispersed` の出力は変えていない** — 変更前のコード (HEAD `5064c20`) と同じデータで
`run-h3-report` を両方の帰無で回し、出力がバイト単位で一致することを確かめた。既存テストは全件そのまま通過 (518 件)。

**仕組み**

- `curate(observation, reference, { history })` — 3 つ目の引数で**参照の終わりまでの履歴**の窓要約を受ける。
  参照の終わりより後ろの窓は捨てる (観測が自分の物差しを広げない。テストで固定)
- 履歴から標本誤差を引いた γ̂(h) を出し、10-14 (2) の式で窓ごと・step のランごとに比較の分散を出す。
  平らな γ = τ² なら overdispersed の τ²(1 + refShare) と一致する。正規経路の SE・正確な裾の Dirichlet 集中度・
  step のランの 3 か所に同じ値が入る
- **γ̂ は頑健推定にしなかった** (10-14 (2) の案から変更) — 10-14 (4) で裾の重い動きは帰無の性質と分かった。
  頑健な尺度は、まさに gate が要る分散を過小に見積もる
- **自由度は履歴を最大 8 ブロックに切り、ブロックごとの平均の比較分散のばらつきから出す** (χ² のモーメント合わせ)。
  潜在率が独立ならブロックは一致して自由度が大きく、さまようなら一致しない。実データの中央値は 78〜124
- **step は family に入れた** (この帰無だけ) — ランの潜在分散が長さに応じて正しく縮むので、step が名目どおりの率で光り、
  family の外の検定として上乗せになった (10 窓・独立な潜在率で step だけの package 1.4pt)。数えるのは
  「採点できる窓に入る重ならないランの最大数」(10 窓なら 3) で、データを読む前に決まる上限。見つかったランの数を
  数えると、ずれ自身が family を選ぶことになる
- 履歴が無いときは参照が代わりになり、参照より長いラグは最後の推定値で平らに延ばす (過小になる)。package の
  `variogram[].extrapolatedFromLag` で申告する。自由度は 1
- 較正器: `StreamShape.latent` (AR(1) の潜在率) と `historySpans` を追加 (どちらも opt-in。既定の生成は不変)。
  ハーネス: `windowedStream` (ストリームを 1 回だけ 1 つの格子で窓に切り、観測・参照・履歴を同じ窓から切り出す) と
  `runPositionProfile` (警報を観測区間の位置別に出す)。起動口 `run-variogram-report` (探索日のみ。保留期間は拒否)

**合成** (真値既知。package 誤警報率、設計 4.6%)

| 形 | independent | overdispersed | variogram |
|---|---|---|---|
| iid (1 窓 300 事象・60 + 60 窓・履歴 10 区間) | 3.0% | 1.0% | 3.0% |
| 独立な潜在率 sd 0.05 | 100% | 4.0% | 5.0% |
| AR(1) ρ 0.90 | 95.5% | 17.0% | 3.0% |
| AR(1) ρ 0.97 | 80.0% | 23.5% | 2.0% |
| AR(1) ρ 0.99 | 59.0% | 22.0% | 1.0% |

- **検出力が戻る**: 既定の形 (率 0.95・10 窓・1 窓 100 事象) で 0.8 深さ、履歴あり 100% (overdispersed 88%)。
  1 窓を 0.6 → 0.25 に落とす dip は independent 89%・overdispersed 63.5%・variogram 85.5%
- **履歴が無いと弱い**: 同じ 0.8 深さで 76% (自由度 1 と平らな外挿の代償。そのとおり申告される)
- **潜在率の分布の形は扱えない**: 率 0.8・潜在 sd 0.1 (正規) で 12.5%、ほぼ全部 spike 側。正確な裾の Dirichlet は
  境界の近くで左に歪むので、正規の潜在率の上側を軽く見る。overdispersed にも元からある不一致 (60 窓で 11.5%) で、
  overdispersed は 10 窓では自由度 9 の t 補正に隠れて 6.3% に見えていた
- **step の残り**: 10 窓・独立な潜在率 sd 0.1 で計 5.5% (spike/dip の package 4.2%・step だけ 1.3%)。step は
  データが選んだ区間を検定する (形の規則で走査している) ので、ランの上限数で数えても厳密な上限にはならない

**実データ** (探索日、`run-variogram-report`、履歴 24 区間。全帰無が同じ格子の同じ窓を読む)

| 腕 | 期間 | overdispersed | variogram | 位置別の窓あたり spike/dip (variogram、前 → 後) |
|---|---|---|---|---|
| H3 60 s 窓・60 分 | 10-06〜10-10 | 26.3% | **3.7%** | 1.6 → 3.0‰ (overdispersed 6.2 → 28.8‰) |
| 同 | 09-29〜10-02 | 31.4% | **3.1%** | 1.0 → 0.4‰ (同 7.6 → 38.0‰) |
| H1 10 s 窓・300 s | 10-06〜10-10 | 14.8% | **7.5%** | 2.5〜3.9‰ で平ら |
| 同 | 09-29〜10-02 | 13.6% | **6.1%** | 5.1 → 2.4‰ |
| H1 1 s 窓・10 s | 10-06〜10-10 | 3.5% | 5.5% (step 3.4%) | 2.8〜3.6‰ で平ら |
| 同 | 09-29〜10-02 | 4.1% | 5.0% (step 2.6%) | 2.7〜3.5‰ で平ら |

- **60 分の腕は設計値に収まり、位置の勾配も消えた** = 10-14 (4) の見立てどおり。10 s 窓は半分になったが設計値の上に残る
- **1 s 窓は spike/dip が減り (5.2 → 3.0‰)、step が増えた** (1.0 → 3.4%)。履歴を 24 → 360 区間に延ばしても
  step 2.8% までしか下がらない = 履歴の量ではなく、上の走査の問題
- **予想した裾の残差は目立たなかった** — 60 s では窓あたりの率がまだ予算の 2〜3 倍あるが、警報は少数の試行に固まる
  (警報の出た試行あたり平均 3.4 タイル)。一括作業の始まりのような本物の出来事が、そのまま形として出ているとみられる
- **日周の相関も弱まった** (r 0.534 → 0.348、0.489 → 0.218)。variogram は 24 時間の履歴でラグごとに平均した変動を持つので、
  日周の傾きの平均的な分も吸う。残るのは時間帯による違い (傾きの急な時間帯と緩い時間帯の差)
- 記録済みの探索値 (60 分の腕 31.4%・r 0.534) は 10-07 時点のデータで出したもので、今の 10-07〜10-10 では 26.3%・0.368
  になる (コードは同じ。データの量の違い)

**残ったもの (次に決めること)**

- 1 s 窓の step (走査) — 選び方込みで較正するか (例: 区間の走査を帰無の下で模擬して閾値を決める)、
  step を「形の説明」に格下げして family に入れないか。どちらも user 判断が要る
- 10 s 窓の 6〜7.5% — 位置によらず平らなので、ラグの依存ではなく分布の形 (裾・歪み) の側
- 3 (周期合わせの参照) の意味が変わる — variogram が日周の平均分を吸ったので、3 で問うのは「時間帯によって変動の
  大きさが違う分」(γ が時刻によらない仮定の破れ) になる。前日の同時刻をそのまま参照にする案は 10-14 (4) のとおり分が悪い
- 実データでの検出力 (注入) は未測定。合成の AR(1) で潜在率の 2 sd 程度のずれは検出できない (6%) — さまよう流れでは、
  さまよいと同じ大きさの変化は原理的に区別できない
- 本番 (`index.ts`) への配線は 2 (比較の `$Q` 宣言) の後。本番の参照ゾーンは 20 分なので、履歴をどこから取るか
  (窓要約の常設) も 2 で決める

## 2026-10-14 (6) — variogram の帰無では step を「形の説明」に格下げ

10-14 (5) に残った「1 s 窓の step (走査)」を片付けた。選択肢は (a) 走査を帰無の下で模擬して閾値を決める、(b) step を
検定から外して形の説明にする、の 2 つで、**(b) を variogram の帰無だけに適用**した (user 承認)。

**(a) を選ばなかった理由**
- variogram の帰無では閾値が γ̂ に依るので表を前もって作れず、`curate` のたびにモンテカルロが要る。軽量の前提を崩し、
  乱数が判定に入る (シードを固定しない限り同じデータで答えが変わる)
- step だけが拾うのは「どの窓も gate を越えないが浅いずれが続く」場合。この帰無ではさまよいと同じ大きさのずれは
  原理的に区別できない (合成の AR(1) で 2 sd のずれ 6%、10-14 (5))。本物の異常 (AR シナリオの 21σ 級) は dip で捕まる
- 浅く長いずれが要るとわかったら、(a) ではなく**データを見る前に決めた固定の区間集合** (2 のべき乗のブロック等) を
  対比として family に数えるのが筋。選び方が判定に入らないので模擬が要らない。今は作らない

**変更**
- variogram の帰無では、step タイルは**同じ向きに gate を越えた窓 (spike/dip) を含むランにだけ**付く。ラン自体は検定しない。
  `magnitude` はランの対比の z (窓と同じ物差し、補正前)。description に「含む窓の説明であって独立の検定ではない」と書く
- Šidák の family は採点できる窓の数だけに戻した (`selection.stepSlots` を削除)。step が警報を足さないので数える理由が無い
- `independent` と `overdispersed` は不変 (第 1 段階・H3 の数値の再現のため)。independent に残る step の超過
  (1 窓 10〜35 事象で 5.8〜6.6%、10-14 (3)) は既知の残差のまま
- §A ゲート (`isReroutedAgentBacked`) は本番の既定 (independent) で動くので影響なし。variogram を本番に入れた後も、
  step は dip と同じ group・向きでしか出ないので、裏取りの結果は dip/spike だけで数えた場合と変わらない
- テスト: step が単独で出ないこと (薄い窓・AR(1) ρ 0.9 で 200 seed)・本物の 4 窓の落ち込みは step_down と名付くこと・
  family が窓だけであること。520 件全通過

**合成** (変更前 → 後、package 誤警報率、設計 4.6%。200 seed、括弧内は 1000 seed)

| 形 | 変更前 | 変更後 |
|---|---|---|
| iid (10 窓・1 窓 35 事象) | 2.5% | 3.0% |
| 独立な潜在率 sd 0.1 | 4.5% (4.4%) | 5.0% (4.7%) |
| AR(1) ρ 0.97 (30 窓) | 4.0% (3.1%) | 5.5% (4.0%) |
| 薄い窓 (1 窓 10 事象)・AR(1) ρ 0.9 sd 0.15 | 2.5% (step だけの package 6/400) | 1.5% (0) |
| 1 窓 0.6 → 0.25 の dip の検出力 | 85.5% | 88.0% |

family が小さくなった分 spike/dip の閾値が下がり、帰無の率は 0.5〜1pt 上がる。1000 seed ではどれも設計値以内

**実データ** (探索日、`run-variogram-report`、履歴 24 区間。variogram の行だけ。他の帰無の出力は変わらない)

| 腕 | 期間 | 変更前 | 変更後 |
|---|---|---|---|
| H1 1 s 窓・10 s | 10-06〜10-10 | 5.5% (step 3.4%) | **3.8%** |
| 同 | 09-29〜10-02 | 5.0% (step 2.6%) | **3.9%** |
| H1 10 s 窓・300 s | 10-06〜10-10 | 7.5% | 7.8% |
| 同 | 09-29〜10-02 | 6.1% | 7.1% |
| H3 60 s 窓・60 分 | 10-06〜10-10 | 3.7% | 3.5% (r 0.271) |
| 同 | 09-29〜10-02 | 3.1% | 3.3% (r 0.215) |

- **1 s 窓は設計値の内側に入った**。spike/dip の窓あたり率は閾値が下がった分 3.0 → 4.2‰ に上がったが、step の上乗せが消えた
- レポートの `step` 列は、variogram の行では「step の説明が付いた package」(警報の部分集合) を数えている
- **10 s 窓は 7〜8% で残る** — 位置によらず平らなので分布の形 (裾・歪み) の側 = 1b。family が小さくなった分わずかに上がった
- 残りの順序は 10-14 (2) のまま: 1b (10 s の分布形を測ってから扱いを決める) → 2 (比較の `$Q` 宣言) → 3 → …

## 2026-10-14 (7) — 1b: 10 s 窓の残差は「量と率が同時に動く窓」= 本物の出来事として残す

10-14 (6) に残った 10 s 窓の 7〜8% (variogram の帰無) の形を測った。実データは探索日だけ (09-29〜10-02・10-06〜10-10)、
測定スクリプトは手元の作業領域に置き、リポジトリには入れていない。全窓の z は閾値 0・タイル上限なしの curator で取った
(閾値 0 は Šidák 補正の数値誤差で 0 にならず、10 窓で約 0.16・60 窓で約 1.05 の中心が落ちるので、測定用の写しでだけ 0 を通した)。

**z の尺度は合っていて、外れているのは裾**

| 腕 | z の分散 | 過剰尖度 | 3.5σ 超 (正規比) | 警報率 |
|---|---|---|---|---|
| 10 s 窓・300 s (10-06〜10-10 / 09-29〜10-02) | 1.03 / 1.04 | 0.64 / 0.69 | 5.1× / 5.1× | 7.8% / 7.1% |
| 60 s 窓・60 分 (同) | 1.11 / 0.99 | 0.91 / 0.50 | 3.3× / 2.3× | 3.5% / 3.3% |
| 1 s 窓・10 s (同) | 1.04 / 1.02 | ≈0 | 1.5× / 1.8× | 3.8% / 3.9% |
| 合成 iid (測定器の検算) | 0.96〜0.98 | ≈0 | ≈1× | 10 s 腕 3.9% (9 シード平均、2.6〜6.3%) |

**裾は事象数が平常から外れた窓にほぼ集中している** (10 s 窓、各窓の 3σ 超の割合。正規なら 2.7‰)

| 窓の事象数 ÷ 参照窓の中央値 | 10-06〜10-10 | 09-29〜10-02 |
|---|---|---|
| 0.8〜1.25 (全窓の 75〜82%) | 2.2‰ | 3.0‰ |
| 0.5〜0.8 | 4.1‰ | 22.7‰ |
| 1.25〜2 | 14.5‰ | 33.1‰ |
| 2 以上 | 353‰ | 69‰ |

- 事象数が平常の窓では variogram の帰無は較正が取れている。60 s 窓も同じ形 (平常 1.4〜2.7‰、2 倍以上 90〜478‰)
- 警報の出た窓の事象数は参照の中央値の 1.16〜1.58 倍 (中央値)。合成 iid では 1.0 倍
- **量と率が同時に動く窓** = ストリームの構成の変化 (value は bot 編集かどうかなので、一括作業の開始・停止のようなもの。
  機序そのものは確かめていない)。10-14 (4) で「裾が重い」と見たものの中身はこれ
- **当初の 1b 案 (履歴の経験分布の分位点で判定) はこの規模では成り立たない** — 30 窓の Šidák では窓あたり片側約 0.08% の
  分位点が要るが、履歴 24 区間 × 30 窓 = 720 窓では推定できない

**判断 (user)**: 本物の出来事として残す。gate は変えず、variogram の帰無の spike/dip タイルに
`volumeRatio` (窓の事象数 ÷ 採点に使った参照窓の事象数の中央値) と説明文 1 文を添える。step を形の説明にしたのと同じく、
判定には効かない説明。量との連動を帰無に入れる案 (事象数のずれに応じて潜在分散を足す) は、1 データ源で当てた共変量モデルに
なり、構成の変化そのものを見えにくくするので採らなかった。

- `independent` と `overdispersed` のタイルには付けない (第 1 段階・H3 の数値の再現のため。テストで固定)。警報率はどの帰無でも不変
- テスト 2 件 (量 3 倍の落ち込みは 3×、平常の量は 1×・他の帰無には付かない)、522 件全通過
- 10 s 窓の 7〜8% は「既知の、構成の変化による警報」として記録する。設計値との差を帰無の欠陥とは数えない
- 次は 10-14 (2) の 2 (比較の `$Q` 宣言)。タイルの名乗り (どの比較から出たか) を整理するときに、`volumeRatio` も読み手
  (dashboard・Brain) にどう見せるかを一緒に決める

## 2026-10-14 (8) — 2: 比較 (参照・帰無) を `$Q[compare]` に宣言し、package が名乗る

10-14 (2) の実装順 2。範囲は user 判断で**宣言と名乗りまで** (窓要約の常設と variogram の本番投入は 2b に切り出し)。

**それまでの形** — 比較は本番の 4 か所にそれぞれ書かれていた。ライブ coarse (直前 3 窓)、Brain の replay と
`/control/replay` (直前の等長区間)、§A ゲート (直前 3 窓・agentId 別)、span の無い replay 提案 (自己参照)。帰無は
curator のコンストラクタ引数。07-25 の「隠れレンズ」と同じ形で、2 種類目の参照・帰無が本番に入るとタイルがどの比較から
出たか分からなくなる。

**変更**
- `$Q` に 4 つ目の層 `compare:<schema>#<view>` (observe と同じ解決順で観測ビューと対になる)。`reference` ("preceding" のみ。
  F1 の周期合わせはここに値を足す)・`reference_windows` (観測レンズの窓数。省略 = 観測と等長)・`null_model`・`history_ms`
  (variogram 専用。他の帰無で宣言すると「効いているように読める行」になるので拒否)。書込時に検証、未知の値は既定に
  落とさず拒否 (綴り違いの帰無が independent で採点されるのを防ぐ)。レンズ連鎖には入れない (07-25)
- `comparison.ts` の `Comparator.compare` が宣言から参照・履歴の区間を作り、帰無ごとの curator (1 つずつ保持) で採点して、
  package に `comparison` (実際に読んだ参照・履歴の区間と帰無) を付ける。本番の 4 か所はすべてこれを通る。
  `replaySpanWithReference` は削除
- 起動時に `compare:test_result:v1` を `{ reference:"preceding", null_model:"independent" }` で書く (`$Q` 行が正本)。
  ライブの参照区間・採点は変更前とバイト同一 (テストで固定)
- **variogram は本番の書込ゲートで拒否** — `QRegistry.addWriteGate(layer, gate)` を新設し、index.ts が「窓要約の履歴が
  無いので variogram は不可」を合成する (`lensGate` と同じく、実行時の配線を知る場所で判定)。静的な規則では正当な宣言なので
  rulebook には入れない。履歴は観測レンズが `align:"epoch"` のときだけ読む (別々の replay で格子を揃えられるのはそれだけ)
- span の無い replay 提案は、自己参照で採点せず拒否に (「直前の区間」は span が無いと定まらず、どの `$Q` 行も名乗らない
  比較になる)。実際に来たことは無い経路
- 保持予算の確認 (`liveLookbackMs`・`maxCoarseWindowMs`) は参照の窓数を引数に取るよう一般化

**副産物: replay の参照が観測と 1 ms 重なっていた** — `replaySpanWithReference` は参照を `[fromTs − L, fromTs]` (両端を含む) と
していたので、fromTs ちょうどの事象が参照と観測の両方に入っていた。`[fromTs − L − 1, fromTs − 1]` に直した。
`/control/replay` の参照ゾーンのテストはこの重複に依存して通っていた — 値が周期 2 で疎化比も 2 なので疎化後は単一値
(分散 0 = 盲目) になり、観測の先頭の事象だけが参照に分散を与えていた。固定データの周期を 3 にした。
参照の被覆率の分母は ceil((len − 1)/W) (要求が両端を含むので、k 窓は k·W ms でも k·W + 1 ms でも k と数える)。

**確認** — テスト 531 件全通過 (`comparison.test.ts` 7 件・`q-registry.test.ts` 3 件を追加)。実サーバ (BRAIN_MODE=rule) で
ライブ snapshot と `/control/replay` が `comparison` を名乗り、ライブは参照 30 s・被覆率 1、replay の参照は観測の 1 ms 手前で
終わることを確認。RC シナリオでは Brain の replay も同じ経路を通り、agent-C に dip 13.9σ・12.7σ (以前の実地確認は 8.7〜13.1σ)、
警告・拒否は 0 件。

**残り**
- 2b: 窓要約 (count/sum/sumSq) の常設履歴と、variogram の本番投入 (このとき書込ゲートを外す)。参照ゾーンの疎化で加重された
  窓の variogram の較正は未測定
- `volumeRatio` と `comparison` の読み手側 (dashboard の表示・Brain への渡し方) は未配線。package には載っている
- ハーネス (`real-data-harness.ts`) は自前の参照のまま。宣言を読むようにするかは 3 (周期合わせの参照を探索で測る) のときに決める
- Brain の提案から `compare` は書けない (Brain が書くスコープは observe に固定)。書けるようにするなら関所の拡張が要る

## 2026-10-14 (9) — レビュー (`2f132ff..HEAD`、5 コミット) と修正

実装順 0〜2 のコミット (`5064c20`・`e2da4e9`・`6b89cce`・`c11b9f0`・`9cc1f32`) をまとめてレビューした。11 件の指摘は
すべて事実として確認でき、1〜8 を直した (9・10 は後回し、11 は push 済みのため記録のみ)。共通の形は 2 つ —
**表示用の上限 (`maxTiles`) を判定や計測が読んでいた** (2・5) と、**今日直した境界の重なりや前提が他の場所に残っていた** (3・4・6)。

| # | 指摘 | 修正 |
|---|---|---|
| 1 | span の無い replay 提案の拒否 (10-14 (8)) が `registry.set` の後にあり、拒否したのにレンズは `$Q[observe]` に書かれていた | 書込の前で拒否 |
| 2 | §A ゲートが `maxTiles=12` で切り詰めた後のタイルを読む。小さい順に落ちるので、複数の agent が同時に光ると指名された agent の本物の dip が落ちて「裏付けなし」になる | index.ts にゲート専用の上限なし Comparator。テストで固定 (上限ありだと落ちる固定データ) |
| 3 | variogram の格子の前提 (`align:"epoch"`) を履歴があるときしか確かめていない。位相のずれた窓はラグが丸められ γ を誤ったラグで読む | 履歴の有無によらず variogram なら確かめる |
| 4 | 較正器の参照が `[refFrom, T0]` (両端を含む) で、観測の先頭の事象が参照にも入る — 10-14 (8) で本番から除いた重なりと同じ | 参照を `T0 − 1` で止める。較正の帯は全件そのまま通過 |
| 5 | ハーネスも切り詰め後のタイルを数えていた。package の警報率は不変だが、位置別・step・gap の数と H2/H4 の狙った検出は過小になりうる | ハーネスの curator は上限なし (`HARNESS_MAX_TILES`) |
| 6 | `run-h3-report`・`run-real-data-report` が `--null-model variogram` を受け付けるのに履歴を渡さない (自由度 1 の別物が黙って出る) | `curatorForNullModel` が履歴を渡す呼び手 (`{ history: true }`) 以外の variogram を拒否 |
| 7 | `run-variogram-report` の日周の節は 1 本の格子で窓に切る。`run-h3-report` (試行ごとに切る) と同じ測定ではない | 出力のラベルで明示 (下の測定どおり、数値の差は実際にはほぼ無い) |
| 8 | `$Q[compare]` の検証が帰無・参照の一覧を型と別に手で持っていた | 型をキーにした Record から作る (型に値を足して一覧を忘れるとコンパイルエラー) |
| 9 | `detectSteps` が variogram のモードを 2 つの引数で二重に受ける | 1 つの引数 `variogram?: { latent, gatedDir }` に (後続コミット) |
| 10 | `windowedStream` の二分探索が既存の `lowerBound` と重複 | `lowerBound` をキー関数つきの汎用にして共有 (後続コミット) |
| 11 | `c11b9f0` の件名が 77 文字 (規則 72) | push 済みなので書き換えない |

**測り直し (探索日のみ)**

- **5 の影響: 位置別の勾配は記録より急だった** — 上限なしの `run-variogram-report` で、overdispersed の 60 s 窓・60 分の腕の
  spike/dip 窓あたり率 (観測区間の前 → 後) は 10-06〜10-10 で 7.1 → 34.2‰ (10-14 (5) の記録 6.2 → 28.8‰)、
  09-29〜10-02 で 12.1 → 56.1‰ (記録 7.6 → 38.0‰)。上限は警報の多い package ほどタイルを落とすので、勾配を寝かせて見せていた。
  10-14 (4) の (b) 表 (6.7 → 30.3‰) も同じ上限の下で測ったもの。**「参照から離れるほど増える」「variogram で平らになる」
  という結論は変わらず、むしろ強まる** (variogram は 2.0 → 3.9‰ と 1.4 → 0.8‰)。package の警報率・r は不変
- **H2/H1 の報告は不変** — `run-real-data-report` (09-29〜10-02) の出力は修正前後でバイト一致。この探索日では上限で H2 の
  検出力が過小になってはいなかった。H4 (OTel) は測り直していない (H4 の判定は p = 1 の OFF 警報率で決まり、上限の影響を受けない)
- **7 の確認と、10-14 (5) の一文の訂正** — `run-h3-report` (overdispersed、10-07〜10-10) は 26.3%・r 0.368 で、10-14 (5) の値と一致。
  `run-variogram-report` の 1 本の格子でも 09-29〜10-02 は 31.4%・0.534、10-06〜10-10 は 26.3% で、2 つの窓の切り方の差は
  実際にはほぼ出ない。ただし 10-14 (5) の「31.4%・r 0.534 は … データの量の違い」は不正確で、**31.4% は 09-29〜10-02
  (第 1 段階の探索日) で出した値** (10-07 (3))。10-07〜10-10 の 26.3% とは日が違う

テスト 533 件全通過 (追加: ゲートの固定データ 1 件・ハーネスの拒否 1 件。comparison の格子のテストは履歴なしの場合に広げた)。

## 2026-10-14 (10) — 2b: 窓要約の常設履歴と、variogram の本番での宣言

10-14 (8) の残り 2b。範囲は 2 に倣い **opt-in** (起動時の `compare:test_result:v1` は independent のまま。宣言すれば本番で動く)。

**それまでの形** — 本番の保持は鮮度ゾーン 120 s と、その後ろの疎化された参照ゾーン (×2 加重) だけ。variogram が読む履歴を
ここから replay すると、短いうえに古い側が加重窓になる (加重窓の variogram は未測定)。そのため書込ゲートで拒否していた。

**変更**
- `window-history.ts` の `WindowHistory`: 鮮度ゾーンから押し出される事象を **疎化の前に** 受け取り (`RetentionBuffer.onEvict`、
  read-only の口)、追跡中のレンズごとに完結した窓を applyLens で要約して `HISTORY_WINDOW_MS` (1 時間。H3 の 60 分の腕に合わせた
  丸め数字) 保持する。問い合わせには「保存済みの要約 + まだ要約していない分 (押し出し境界をまたぐ窓の押し出し済み部分と鮮度ゾーン)
  の再生」を同じ epoch 格子で返すので、**全事象の replay とビット一致** (テストで固定、疎化バッファ自身の replay は加重窓になる)
- 追跡はレンズが初めて問われたときから (Brain がどのレンズで replay するかは事前に分からない)。既定の 2 ビューは起動時から追跡。
  そのとき鮮度ゾーンに丸ごと残っている最初の窓から始まる。要約済みの窓より古い事象が遅れて押し出されたら畳み込まず数える。
  要約できるのは epoch 格子・decay なし・mean のレンズだけ (それ以外は窓を一度切って再利用できない) で、他は RangeError
- `Comparator` は履歴源を受け取り、variogram の履歴をそこから読む。package の `comparison.history.source` が
  `"window-summaries"` / `"replay"` を名乗る (ハーネスと既存テストは replay のまま)
- index.ts の書込ゲートは「variogram なら `history_ms` 必須 (本番には履歴があるので参照の代用 = 自由度 1 にしない)・
  `HISTORY_WINDOW_MS` 以内」に置き換え。`/control/compare?null_model=&history_ms=` を新設 (既存の `/control/*` と同じく検証は
  rulebook と書込ゲートに任せ、拒否は 400)
- **RuleBrain の RC replay 提案に `align:"epoch"`** — 無いと variogram の replay は格子の前提で毎回失敗する。加えて、この提案は
  `#fine` 行を丸ごと置き換えるので、起動時に宣言した epoch 格子を RC のたびに消していた (07-29 の anchor-slide を防いだ宣言)
- 較正器に `historyFromSummaries` (本番と同じ配置で履歴を窓要約から読む)

**較正 (参照が疎化ゾーンから来る replay、×2、400〜200 seeds、30 s 区間・1 s 窓・履歴 10 区間)**

| 形 | independent 鮮度 / 疎化 | variogram 鮮度 / 疎化 (要約履歴) |
|---|---|---|
| AR(1) ρ 0.97・率 0.5・100 事象/窓 | — | 3.5% / 3.5% (replay 履歴でも 4.0%) |
| iid・率 0.95・25 事象/窓 | 2.5% / 11.5% | 1.5% / 9.8% |
| iid・率 0.95・50 事象/窓 | 2.3% / 9.0% | 1.5% / 8.0% |
| iid・率 0.95・100 事象/窓 | 2.3% / 5.8% | 1.8% / 4.8% |

疎化参照での超過は **variogram 固有ではない** — 本番既定の independent の方が大きく、窓が厚くなるほど縮む (L5 の「薄い窓 × 疎化」の
既知残差)。履歴を窓要約から読むか疎化 replay から読むかでは、この測定では差はほぼ出なかった。
検出力 (率 0.5 → 0.3) は鮮度 66.5% → 疎化 59.5%。超過は独立の課題として残す: 本番で疎化参照を読むのは
鮮度ゾーンより古い区間の replay (`/control/replay` の手動指定) だけで、Brain の RC replay は鮮度ゾーンの中。

**確認** — テスト 542 件全通過 (window-history 7・comparison 1・較正 1 を追加)。実サーバ (BRAIN_MODE=rule) で書込ゲートの拒否 3 種
(history_ms なし・1 時間超・綴り違い) を確認、起動 5.5 分後に variogram を宣言するとライブ snapshot が `source:"window-summaries"`・
33 窓で採点、RC で Brain の replay (1 s・agentId 別、初回の問い合わせで追跡開始) が 108 窓の履歴で agent-C に dip 2 窓
(volumeRatio 0.92・0.77)。RuleBrain が名指しした agent-B の replay では何も出ず。警告・失敗は 0 件。
副産物: 較正器で事象 1 件の押し出しごとに pending を sort・filter していたのが 6 倍の遅さ (計 73 s) だったので、
順序が保たれていれば sort せず、要約が進んだときだけ刈り込むようにした。

**残り**
- 疎化参照 × 薄い窓の超過 (全帰無)。直すなら参照ゾーンの側
- 本番の既定を variogram に切り替えるか (iid の模擬ストリームでは失うものだけ、実データ相当の流れが来てから決める)
- `volumeRatio`・`comparison` の読み手 (dashboard 表示・Brain への渡し方) は未配線のまま
- ~~ClaudeBrain の replay 提案は `align` を載せないので、variogram 宣言下では関所ではなく実行時に失敗する~~ → 後続コミットで対応: `comparison.ts` の `assertComparable` (variogram なら epoch 格子、窓要約を読むなら要約可能なレンズ) を `compare()` と index.ts の `lensGate` が共有し、提案の時点で拒否する。判定は解析時点の `$Q[compare]` 行で行い、後から行が変われば replay の catch が記録する

## 2026-10-14 (11) — 3 (F1): 周期合わせの参照は、この実データでは効かない

10-14 (2) の実装順 3。(a) 前日の同時刻・(b) 差の差を、直前区間 (対照) と同じ採点器に通して探索日で比べた。
本番 (curator・`$Q[compare]`) には入れていない。

**測り方** — (b) は観測窓ごとに参照が変わる符号つきの対比 (m_o − m̄_pre) − (m_{o−24h} − m̄_{pre−24h}) で、curator の窓ごとの参照・
正確な裾・step を作り替えないと入らない。そこでハーネスに対比の採点器 `runContrastDiurnal` を作り、3 本を同じ窓・同じ γ̂ で採点した:
対比 Σλᵢmᵢ (Σλᵢ = 0) の分散 = −ΣΣλᵢλⱼγ̂(tᵢ − tⱼ) + Σλᵢ²vᵢ、γ̂ は観測の始まりまでの 48 時間の窓要約から curator と同じ推定、
γ̂ 自身の誤差は curator と同じくブロック (8) のばらつき → Satterthwaite の Student-t、Šidák は採点した窓数で。正確な裾は無いので、
**3 本どうしで読む** (対照の直前区間も curator の variogram の値とは一致しない)。起動口は `run-f1-report` (両保留期間は拒否)。
最初の版は Student-t を省いて対照が 18% に膨らんだ — 24 時間ラグの γ̂ は履歴の日数ぶんしか確からしくないので、この省略は
周期合わせの比較で特に効く。

**結果 (H3 の腕: 60 s 窓・60 分区間、履歴 48 h、10 分刻み)**

| 参照 | 帰無の警報率 10-06〜10 / 09-29〜10-02 | r(率, 勾配) | 検出率 δ 0.05 / 0.1 / 0.2 (10-06〜10) | 同 (09-29〜10-02) |
|---|---|---|---|---|
| 直前区間 (対照) | 7.0% / 2.9% | 0.141 / −0.244 | 8.3 / 19.3 / 59.4% | 2.9 / 7.3 / 46.8% |
| 前日の同時刻 | 2.8% / 0.5% | 0.026 / 0.124 | 2.8 / 7.5 / 24.6% | 0.5 / 1.5 / 4.9% |
| 差の差 | 7.5% / 2.9% | 0.107 / −0.244 | 7.3 / 10.5 / 35.1% | 3.4 / 6.8 / 29.8% |

(試行 399 / 205。履歴 48 h と前日の区間が要るので各区間の最初の 2 日は履歴にだけ使われる。δ は観測区間の後半の bot 率のずれ)

- **variogram の帰無の下では、直前区間でも日周との相関はもう弱い** (|r| < 0.25 = H3 の棄却側)。10-14 (5) のとおり γ̂ が日周の平均分を吸った
- **検出力はどの δ でも直前区間が最も高い**。前日の同時刻は 24 時間ラグの γ̂ が大きく (10-14 (4): 60 s 窓で γ̂(1) の 4.6 倍) しかも
  日数ぶんの自由度しか無いので大きく落ちる。差の差はその中間 (日ごとの水準は消すが、項が 4 つで標本分散が倍)
- **対照 (合成、5 日・率 0.5)**: 日周を決まった曲線で入れると逆転する — 振幅 0.3 で δ 0.06 の検出は直前区間 0%・前日 95%・差の差 56%、
  振幅 0.15 で 23.5% / 97.4% / 80.5%、平坦なら 99.5% / 100% / 79.3%。直前区間は日周の傾きを γ̂ に分散として吸って耳が遠くなり、
  前日の同時刻はそれを打ち消す。**機構は正しく、この実データでは日周が日ごとの揺れより小さいので効かせる余地が無い**
  (テストで固定: 平坦な iid で 3 本とも設計値以内、振幅 0.3 で前日 > 60%・直前 < 20%)

**判断** — 本番の参照は直前区間のまま。`$Q[compare].reference` に周期合わせの値は足さない (足せる形は 10-14 (8) で用意済み)。
日周が決まった形で支配的な流れ (業務時間に連動するテスト実行など) が来たら、そのとき前日の同時刻を測り直す。
10-14 (2) の 4 (第 3 段階) の事前登録に入れる主張は「variogram の帰無」だけになる。

**残り**
- 採点器は探索用 (正確な裾なし)。本番に入れるなら curator の窓ごとの参照を一般化する必要がある
- 10-14 (10) の残り (疎化参照 × 薄い窓、既定の帰無、`volumeRatio` の読み手) は不変

## 2026-10-14 (12) — 第 3 段階の事前登録: variogram の帰無を見ていないデータで確かめる

10-14 (2) の実装順 4。F1 (10-14 (11)) で周期合わせの参照は本番に入れないと決めたので、確かめる主張は
**variogram の帰無だけ**。収集済みの 16 日はすべて見たので、新しい期間を取る。以下は user 承認済み (4 点とも推奨案)。
保留期間のデータが 1 件も無い時点で固定し、判定コードと拒否の仕組みも同じコミットで入れた。
規律 (2026-09-27 (3) の 1〜5) はそのまま適用する。

**期間** — 収集は 2026-10-14 13:23Z に再開 (タスク再有効化、停止中の約 5 時間は遡り取得)。
**探索 = 10-15〜10-18、保留 = 10-19〜10-21** (UTC、第 1・2 段階と同じ 4+3 の分割)。10-14 以前のデータも探索に使ってよい。
保留日は全レポートが拒否する (`stage1RangeRefusal` に `STAGE3_HOLDOUT_*` を追加)。

**主張 V — variogram の帰無は実データで較正されている**
- 腕 (どちらも「直前の等長区間」を参照、混合ストリーム、`run-variogram-report` と同じ定義):
  - **V-a**: H3 の腕 — 60 s 窓・60 分区間、10 分刻み、履歴 24 区間 (24 h)
  - **V-b**: H1 の 1 s 窓 — 10 s 区間、20 s 刻み、履歴 24 区間
- 警報 = 統計タイル (spike/dip/step_up/step_down/divergence) を持つ package (2026-09-29 の定義)。variogram の帰無では
  step は形の説明 (10-14 (6)) なので、実質は spike/dip
- **判定**: V-a・V-b の package 警報率がどちらも ≤ 6.05% (設計 4.55% + 1.5pt) → **支持**。どちらかが > 9.1% (設計の 2 倍) → **棄却**
  (次の課題は残差の形を測ってから決める)。その間 → **理由付きの保留**
- **盲目**: どちらかの腕で、計画した保留期間の試行の 20% 超が収集の欠落で盲目なら判定を出さない (保留)
- **報告のみ (判定に使わない)**: 位置別 (観測区間を 6 等分) の窓あたり spike/dip 率、10 s 窓の腕 (探索で 6〜7.5% と分かっている残差、
  10-14 (7))、同じ窓での independent / overdispersed の参考行、H3 の腕の日周との相関。
  位置別の勾配を判定に入れない理由: 窓あたりの率が ‰ のオーダーで、6 等分の比は雑音が大きい (探索の variogram でも 1.6 → 3.0‰)
- 予想 (探索値): V-a 3.1〜3.7%、V-b 3.8〜3.9% (10-14 (5)(6))

**集計の手順** — `node dist/run-variogram-report.js --from 2026-10-19 --to 2026-10-21 --holdout` を 1 回だけ。
- 範囲がちょうど保留期間で、かつ UTC で 10-21 が終わった後しか受けない (`stage3HoldoutRefusal`)。`--history-spans` は拒否
- 参照と履歴のために保留の 2 日前 (10-17) から読み込み、**観測が保留期間に入る試行だけ**を計画する (`planTrials` の `obsFromTs`。
  それより前の試行は採点も盲目の計数もしない)。V-a の最初の試行は参照が 10-18 23:00Z から、履歴がその 24 h 前から
- 判定は `stage3Verdict`。報告のみの行も同じ 1 回の実行で出す (保留日は以後どのレポートでも読めないため)
- コードは保留期間に入る時点 (10-19 00:00Z) の HEAD で固定し、集計の出力にそのハッシュを添えて記録する。
  探索期間 (10-15〜18) の変更は規律 3 (統計モデルの変更だけ・合成の較正を後退させない) に従い、ここに改訂として書く

**範囲外**: H4 (OTel の 1 日) は含めない。先に既存の OTel の 1 日 (使用済み = 探索扱い) を variogram の帰無で読み、p = 1 が設計値に
収まるか測ってから別の日程で判断する (`run-otel-report` に帰無の選択と履歴の受け渡しが要る)。H2・F1・本番経路 (Comparator) での再現も範囲外。

**保持期限** — 既存の収集データ (Wikimedia 1.3 GB・OTel 2.0 GB) は第 3 段階の報告まで保持し、報告時に決め直す。

## 2026-10-16 — H4 の下準備: 使用済みの判定日を 3 つの帰無で読み直す (探索)

10-14 (12) の範囲外に置いた H4 の下準備。既存の OTel の 1 日 (10-03 = 第 1 段階の保留日、10-06 に使用済み) を variogram の帰無で
読み、新しい判定日を回す価値があるかを測った。**H4 の判定は 10-06 の「規則外」のまま書き換えない**。

**判断 (user 承認)** — 保留日は全レポートが恒久的に拒否していたので、`run-otel-report` に限り `--reread-spent-h4-day` で
ちょうど 10-03 だけを探索として開ける (`otelRangeRefusal`。`--holdout` とは併用不可、出力に探索である旨と「H4 の判定ではない」を必ず出す)。
10-02 のファイルは判定日開始前の約 40 分 (8 万スパン、ON 区間なし) で使えない。

**実装** — `run-otel-report` に `--null-model` と `--history-spans` (既定 24 区間 = 24 分)。`runNullCalibration` / `runFlagDetection` に
`historyMs` を足し、渡したときは格子 (windowedStream) の上で採点する:
- 履歴からは **ON 区間とその余韻の窓を抜く** (異常が自分の物差しを広げないため。参照を観測の前で切るのと同じ理由)
- 検出試行は格子に揃える: 参照は ON の立ち上がり以前の最後の窓境界で終わり、観測は立ち上がり + settle 以降の最初の窓境界から (ずれは 1 窓未満)
- 履歴つきではシャッフル腕を拒否 (事象単位の並べ替えは格子に乗らない)
- 履歴を渡さなければ従来の経路のまま (independent の出力は不変)

**結果 (10-03、lens 10 s 窓・group_by service、区間 60 s、settle 30 s、トレース単位の間引き seed 1)**

| 帰無 | p = 1 OFF 警報率 | ON 検出 (payment) | p = 0.5 | p = 0.1 |
|---|---|---|---|---|
| independent | 8.5% (45/528) | 20/23 | 18.4% | 7.6% |
| overdispersed | 2.7% (14/528) | 1/23 | 7.4% | 4.8% |
| variogram | 2.3% (12/528) | 4/23 | 7.2% | 5.2% |

(出力は `data/logs/h4-reread-20261016.txt`)

- independent は 10-06 の記録 (9.1%・48/528、配線 20/23) とほぼ一致。差の 3 件は 10-14 (3) で step を gate にかけた分と見込むが、
  `d5d13d4` との突き合わせはしていない
- **新しい 2 つの帰無では OFF の誤警報が設計値の内側に入るが、障害がほぼ見えなくなる** (payment の失敗率 10% → 50% でも 1〜4/23)。
  このレンズのまま判定日を回しても配線確認 (過半数の検出) で止まり、H4 には答えられない
- **判断**: H4 の新しい判定日は回さない。問い直すならレンズ (参照の長さなど) を決め直して改めて事前登録する

**残り (未調査)** — 検出が消える原因の切り分け。見立ては 3 つ: 参照 6 窓で自由度が足りず Student-t の裾が重い・payment の 10 s 窓が薄い・
service 全体で Šidák の family が大きい。第 3 段階の主張 V (`stage3Verdict` / `run-variogram-report`) には触れていない。

## 2026-10-22 — 第 3 段階の最終集計: 主張 V は棄却 (V-a が 14.89%)

10-14 (12) の事前登録どおり、保留期間 10-19〜10-21 を `--holdout` で **1 回だけ**集計した (2 度と走らせない)。
出力は `data/logs/stage3-holdout-20261022.txt`。コードは `f0b338c2e5ee1d5cc200caad5ced20275cc90b39` で、
10-19 00:00Z 以降のコミットは無く、集計時点の HEAD と同一 (ビルドのみ、変更なし)。

**結果** — 12,104,673 事象、収集の欠落 0、盲目 0、参照が使えない試行 0。

| 腕 | 試行 | package 警報率 | step | 位置別 (6 等分、窓あたり) |
|---|---|---|---|---|
| V-a (60 s 窓・60 分・履歴 24 h) | 376 | **14.89%** | 4.3% | 4.79 5.32 5.32 6.38 7.18 6.65 ‰ |
| V-b (1 s 窓・10 s・履歴 24 区間) | 11469 | 4.53% | 1.4% | 5.28 4.36 4.53 5.14 4.88 4.75 ‰ |

**判定: 棄却** (V-a が > 9.10%)。V-b は ≤ 6.05% で通過 = 1 s 窓の較正は実データで保たれた (設計 4.55%)。
予想 (探索値) は V-a 3.1〜3.7%・V-b 3.8〜3.9% だったので、**V-a は予想の約 4 倍**。(初版は「376 試行の標準誤差は約 1.8 pt で雑音では説明できない」と書いたが誤り:
V-a の試行は 60 分の区間を 10 分刻みで取るので隣り合う試行は重なり、独立な試行は 6 分の 1 程度。日による振れ幅は下の 2026-10-22 (2) を参照)

**報告のみの行 (判定に使わない)**

| 窓・区間 | independent | overdispersed | variogram |
|---|---|---|---|
| 1 s・10 s (11469) | 60.39% | 5.01% | 4.53% |
| 10 s・300 s (381) | 98.16% | 16.54% | 6.56% |
| 60 s・60 分 (376) | 100.00% | 27.39% | 14.89% |

- variogram は 3 窓とも他の帰無より低く、帰無の順序 (independent > overdispersed > variogram) は探索期間と同じ。外れたのは水準
- 10 s 窓の腕は 6.56% で探索 (6〜7.5%) の範囲内。V-a だけが探索から大きく動いた
- V-a の位置別の勾配は残る (4.79 → 7.18‰)。overdispersed の 7.98 → 30.05‰ よりは緩やかだが、variogram でも消えていない
- H3 の腕の日周との相関 r(rate, slope) = 0.288 (履歴は読み込んだ日から)

**読み方 (解釈であって、保留日の再読ではない)** — 探索期間の 3.1〜3.7% から 14.89% に跳ねた理由は未特定。候補は
(1) 10-19〜21 に特有の日があった、(2) 探索期間の 10-15〜18 が穏やかで、履歴 24 h からの variogram 推定が外れやすい日が混じっていなかった。
**保留日は以後どのレポートでも読めない**ので、警報が保留のどの試行に集中したかを調べて区別することはしない (規律 3)。

**次の課題** (事前登録の棄却時の規定 =「残差の形を測ってから決める」) — 探索期間と 10-14 以前の 16 日で、V-a の警報率の**日による振れ幅**を
先に見る (保留日は読まない)。振れ幅が大きければ 3 日分の 376 試行では水準を決めにくい = 判定の設計 (期間・試行数) の問題、
小さければ 60 s 窓の帰無そのものの過小 (長い履歴からの外挿) の問題として、帰無の側を直す。いずれも新しい保留期間を取り直す前に探索で測る。

**運用** — 収集器は稼働中 (欠落 0、10-15 04:11Z の 11 s の穴 1 件のみ)。停止・データ保持の期限は未決 (user 判断。既存データは第 3 段階の報告まで保持と決めていたので、ここで決め直す)。

## 2026-10-22 (2) — V-a の日による振れ幅 (探索)

2026-10-22 の次の課題の最初の一歩。保留日は読まず、履歴 24 h と参照 1 h がすべて読める日 (保留期間にかからない日) だけで、
V-a / V-b を観測日ごとに採点した (主張 V と同じ設定。スクリプトはスクラッチ、出力は `data/logs/stage3-daily-spread-20261022.txt`)。
10-07 と 10-14〜10-15 は履歴が保留日にかかるので使っていない。

| 観測日 | 曜日 | V-a | V-b |
|---|---|---|---|
| 10-01 | 木 | 6.52% (9/138) | 3.77% |
| 10-02 | 金 | 0.00% (0/138) | 3.91% |
| 10-08 | 木 | 5.80% (8/138) | 3.45% |
| 10-09 | 金 | 10.48% (13/124、盲目 14) | 3.99% |
| 10-10 | 土 | 0.00% (0/137) | 4.24% |
| 10-16 | 金 | 9.42% (13/138) | 4.84% |
| 10-17 | 土 | 7.25% (10/138) | 4.93% |
| 10-18 | 日 | 0.00% (0/138) | 4.93% |
| **合算** | | **4.87%** (53/1089) | 4.26% (1471/34554) |
| (保留 10-19〜21、月〜水) | | 14.89% (376 試行) | 4.53% |

- **V-a は日による振れ幅が大きい** (0〜10.5%、日別の標準偏差は約 4 pt)。V-b は日別 3.5〜4.9% でほぼ一定。
  V-a の試行は 10 分刻みで重なる (独立な試行は 1 日に 24 弱) ので、1 日 138 試行でも実質は 24 ほど
- 探索の日の合算 4.87% は設計 4.55% の近く。保留の 14.89% は、日別の振れ幅 (3 日平均の標準誤差 ≈ 2.5 pt) で見ても探索の合算から
  約 4 標準誤差上で、「たまたま悪い 3 日」だけでは説明しにくいが、日数が 8 では強くは言えない
- **探索日に月曜〜水曜が 1 日も無い** (木・金・土・日のみ)。保留日は月・火・水。平日の中日 (編集量・bot の動きが違う可能性) で
  variogram の履歴 (24 h) の推定が外れる、という見立ては**未検証の仮説**。これを測る材料は今のところ無い
  (10-06 火・10-07 水・10-14 水は履歴が保留日にかかり、読めない)
- 材料を作るには、収集を続けて 10-24 以降の日を探索に使う (履歴が 10-22 以降に収まる。10-26 月〜10-28 水が平日)。
  そこで V-a が高ければ帰無の側 (60 s 窓・長い履歴) の過小、低ければ 10-19〜21 に特有の事情として扱う。
  いずれも新しい保留期間は別に事前登録する

**判断 (user 待ち)** — 収集を続けて 10-26 以降の平日で測り直すか、ここで収集を止めるか。

**決定 (user、2026-10-22)** — 収集を続ける。10-26 月〜10-28 水の平日で V-a を測り直す。

## 2026-10-22 (3) — 保留集計は 10-21T15:43Z で切れた流れを読んでいた (user 判断: 注記のみ、棄却は据え置き)

PC の再起動 (10-22 16:50 JST) の点検で見つかった。収集器は自動復帰し、停止 14 分 (07:50Z〜08:04Z) は遡り取得で穴なく埋まった
(時刻順の走査で 5 s 超の穴 0、`gaps.jsonl` は 12 件のまま)。その点検で、日別ファイルの振り分けが保留集計の読みに効いていたことが分かった。

**事実**
- 収集器は事象を **到着した UTC 日**のファイルに書く (`wikimedia-collector.ts` の `writerFor(utcDay(this.now()))`)。事象の `ts` の日ではない
- 10-22 00:43 JST (10-21T15:43Z) の PC 再起動の後、ネットワークが 10-22 09:00 JST (= 00:00Z) 過ぎまで不通だった
  (out.log は `fetch failed` の連続)。復帰後の遡り取得は到着が 10-22 UTC なので、10-21T15:43Z〜24:00Z の約 99 万事象は
  `2026-10-22.jsonl` に入った。事象そのものは失われていない (`openGaps` 空、遡り取得で全部埋まった)
- `loadWikiDir` はファイル名で読む。保留集計 (10-22 07:33Z 実行) は 10-17〜10-21 のファイルだけを読み、
  **10-19T00:00Z〜10-21T15:43Z (72 h 中 63.7 h)** の流れを採点した。試行数 376 もこの範囲と合う。出力の「欠落 0」は
  形式的には正しい (穴ではなく読み漏れ) が、10-21 の残り 8.3 h は採点されていない
- 10-14〜10-21 の各日ファイルを走査した限り、境界のずれは 0〜2 件 (10-16・10-17 の 23 時台の遅着) で、他に影響する日は無い

**判断** — 結果は据え置く (user 承認)。14.89% は棄却の基準 9.1% を大きく超え、読み漏れた 8.3 h (全体の 11.5%) で
結論が変わる見込みは小さい。保留日の 2 度目の閲覧 (読み漏れ分だけの採点を含む) は規律に反するので行わない。
主張 V の判定 (**棄却**) は 10-22 07:33Z の出力 (`data/logs/stage3-holdout-20261022.txt`) のまま、
「63.7 h 分の読みだった」注記つきで確定とする。

**修正 (同日)**
- `loadWikiDir` / `loadOtelDir` が `toDay` の後 2 日分のファイルも読み、その事象は `ts` が範囲内のものだけ採る
  (範囲内のファイルは従来どおり丸ごと読むので、既存の数値は変わらない)。遅着の再現テストを追加 (テスト 556 件)
- `stage3HoldoutRefusal` は常に拒否 (使用済み)。以後 `--holdout` は他の保留と同じく走らない
- 10-24 以降の探索で履歴・参照を読むときの日付の選び方は変わらない (履歴が 10-22 以降に収まる 10-24 から)。
  再起動を挟んだ日は、同じ走査 (ファイルの `ts` の範囲) で境界を確かめてから使う

## 2026-10-22 (4) — レビュー: 第 3 段階の物差しは構成の変化を数えていた (直近の観測案は中止)

user の依頼「数回の観測を経ても進めている気がしない。根本的な落ち度がないかレビューしてほしい」への答え。
数値はこの時点では探索日 (10-01・10-02・10-08〜10-10・10-16〜10-18、履歴 24 h と参照 1 h がすべて読める 8 日) だけで測った。
保留日は読んでいない (開放は下の決定の後)。スクリプトは手元の作業領域 (`va-clusters.mjs`・`oc.mjs`)。

**結論** — 根本的な落ち度がある。主張 V (V-a) は帰無の較正ではなく、「その期間に bot の一括作業のような構成の変化が何回あったか」を
数えていた。帰無をどう直しても合格は保証されない物差しなので、回しても進まない感覚は構造から来ている。

**落ち度 1 — 物差しが世界の出来事を数えていた (最重要)**
- 事前登録の規律 4 は「実データの本物の異常を評価軸にしない」。測定 ① も R_real を、帰無が確実に成り立つ対照 (FA_shuffle) と比べる設計で、
  R_real そのものを設計値に合わせる目標は無かった
- 10-14 (2) から R_real の超過を「残った外れ方」= 帰無の欠陥として扱い始め、主張 V は**対照なしで** R_real ≤ 6.05% を求めた
- 10-14 (7) は「量と率が同時に動く窓は本物の出来事として残し、設計値との差を帰無の欠陥とは数えない」と決めていたが、主張 V の警報の定義はその窓を除いていない
- 探索 8 日の V-a (variogram): 警報 53 件中 **40 件は事象数が平常 (0.8〜1.25 倍) から外れた窓だけ**で出ている (平常のみ 12、混在 1)。
  平常の量の窓を含む警報に限ると **1.19%** (設計 4.55% の内側)。警報は 14 個の固まりで、大きいものは量が 1.3〜3.4 倍に動いた 1〜2 時間の出来事
- つまり V-a の警報率 ≈ 60 分スケールの構成の変化の回数 × 1 回あたり 1〜10 試行。保留の 14.89% は探索の頻度からは起きにくい
  (下の固まりの模擬で 0.4%) が、それが帰無の過小か出来事の多さかを、この物差しは区別できない

**落ち度 2 — 判定規則に検出力分析がなかった**
- 試行は 60 分区間を 10 分刻みで取るので重なり、1 回の出来事が 1〜10 試行を光らせる (探索 14 個、平均 3.8 試行)。376 試行の実質は出来事 4〜5 個分
- 探索の固まりの大きさで複合ポアソンを模擬すると、**設計値ちょうどの帰無でも支持 72.5%・保留 21.5%・棄却 6%**。判定は bot の作業 1〜2 回の有無で振れる
- 10-22 の記録の「標準誤差 1.8 pt」は同じ理由で誤り (10-22 の節で訂正済み)

**落ち度 3 — 閾値が分散の見積もりに過敏**
- 60 窓の Šidák で窓あたり 3.36σ の裾で判定しているので、分散を 5% 過小に見ると package 率は 6.0% (支持の上限)、13% で 9.0% (棄却の線)、21% で 12.6%
- 区間全体を 1 つの対比で比べる形 (F1 の採点器) なら、同じ 13% の過小で 6.0%、21% で 6.9%
- 24 時間の履歴から、曜日や bot の作業で変わる分散をこの精度で当て続けるのは原理的に無理。帰無を直すたびに一部が閉じ、次の保留で別の時期の揺れが出る

**落ち度 4 — 期間の分割が曜日と交絡し、封印でそれが固定された**
- 探索/保留: 第 1 段階 火〜金 / 土〜月、H3 水〜土 / 日〜火、第 3 段階 木〜日 / 月〜水
- 月曜 (10-05・10-12・10-19) は 3 回とも保留。使用済みの保留は探索でも読めない規則だったので、月曜は一度も探索できず、
  火曜も履歴 (24 h) が月曜に掛かって読めなかった。探索で作った帰無を、性質の違う曜日で確かめる設計になっていた

**落ち度 5 — 検出力の側を測っていない**
- 主張 V は誤警報だけ。新しい帰無での実データ背景の検出は、測った 2 回とも低かった (H2 0.7%・H4 1〜4/23)。
  variogram の Wikimedia 上の注入検出は未測定。誤警報を下げたことが進歩か後退かを判定できない

**直近の観測案 (10-26〜10-28 の平日で V-a を測り直す) は中止** — 落ち度 1〜3 をそのまま引き継ぐ。3 日は出来事数回分で、
高くても低くても「出来事の多い日だった」以上は言えない。

**壊れていないもの** — 事前登録・封印・記録の追跡性。H1 (依存がある) の結論 (対照つき)。1 s 窓の較正 (3 期間とも 4.1%・3.7%・4.53%)。
variogram の帰無は平常の量の窓ではむしろ保守側で、帰無そのものが壊れている証拠は無い。

**決定 (user「do all, just do your best」)**
1. 問いを分けて測り直す: 平常の量での較正 (窓ごとの gate の z の本体と裾)・構成の変化 (回数と大きさを判定に使わない記述として)・
   実データ背景の検出力 (量を変えない注入)。H4 で検出が消えた原因の切り分けも同じ枠で → 2026-10-22 (5)
2. 使用済みの保留期間を探索として開く (判定は不変) → 事前登録の改訂履歴 2026-10-22
3. 今後の保留は曜日を揃え、出来事の数で検出力を計算してから期間を決める
4. 止め時を決める: 予見 (F2) に要るのは本体の較正 (予測区間の被覆率) で、60 窓の裾の誤警報率ではない。1 で本体が合っていれば帰無の改良は打ち切る

## 2026-10-22 (5) — 問いを分けて測り直した: variogram は平常の量で較正されている、超過は構成の変化

(4) の決定 1 の実行。使用済みの保留期間を開いた (事前登録の改訂履歴 2026-10-22) ので、観測日 10-01〜10-21 の 21 日すべてを、
全試行が参照と履歴 (24 区間) をそろえた状態で読んだ (各 3 日の塊に前の 2 日を足して読み込む)。すべて探索で、各判定は記録のまま。
出力は `data/logs/volume-report-20261022.txt` (`run-volume-report`)、H4 は `data/logs/h4-diagnosis-20261022.txt` (作業領域のスクリプト)。

**新しい測定器** (既定の出力は不変、opt-in)
- `CurationOptions.recordWindowScores` → `SnapshotPackage.windowScores`: gate が通した窓も含め、採点した**全窓**の z と gate の z・事象数・`volumeRatio`
- `runVolumeCalibration`: 全窓の gate の z を量の帯 (平常 0.8〜1.25 倍・少・多) に分けて N(0, 1) と比べる。package 警報を「全部」と
  「平常の量の窓で出たもの」(と、その窓数で gate が約束する率) に分け、連続する警報試行を出来事 (episode) として数え、
  発火が量の外れた窓だけのものを「構成の変化」とする。日ごとの集計つき (日を単位にしたブートストラップに使う)
- `runShiftInjection` / `shiftBinaryWindow`: 測定 ② の格子版。観測の最初の m 窓の bot 比率を**事象数を変えずに** (値を反転して) Δ 下げ、
  同じ試行の未注入を対照にする。履歴は参照の終わりで切れるので、注入が自分の物差しを広げない
- 合成の検算: iid で gate の z の分散 1.00 前後・|z|≥2 が 4〜5% (3 つの帰無とも)。事象内の依存 (stickiness 0.3) では independent 1.8 (外れる)・
  overdispersed 1.0・variogram 0.73〜0.81 (保守側)

**1. 平常の量での較正** (gate の z、(試行, 窓) の対。variogram の行が主)

| 腕 | 帰無 | 分散 | \|z\|≥2 | \|z\|≥3 | gate 超え ÷ 名目 |
|---|---|---|---|---|---|
| V-a 60 s・60 分 | variogram | 0.833 | 3.63% | 0.24% | 1.2× (0.95‰ / 0.78‰) |
| 同 | overdispersed | 1.528 | 10.28% | 2.25% | 14.6× |
| 同 | independent | 38.6 | 72.3% | 59.6% | 710× |
| 10 s・300 s | variogram | 0.807 | 2.95% | 0.18% | 0.64× |
| 同 | overdispersed | 1.087 | 5.63% | 0.73% | 3.1× |
| V-b 1 s・10 s | variogram | 0.954 | 3.89% | 0.16% | 0.68× |
| 同 | overdispersed | 0.940 | 3.74% | 0.32% | 0.99× |
| N(0, 1) | | 1.000 | 4.55% | 0.27% | 1× |

- **variogram の帰無は、平常の量の窓では較正が取れている (やや保守側、分散 0.81〜0.95)**。overdispersed は時間の依存を持たないので 60 s で外れる
- 量の多い窓の gate 超え (variogram): V-a 40×・10 s 16×・V-b 2.0×。外れはここに集まる。1 s 窓は帯の幅が Poisson の 1.4 SD しかなく、量で構成の変化を分けられない

**2. package 警報の内訳** (variogram)

| 腕 | 試行 | 警報 (全部) | 平常の量の窓で出たもの (gate の約束) | 出来事 (構成の変化だけ) |
|---|---|---|---|---|
| V-a | 2956 | 6.09% | 1.66% (3.67%) | 45 (26) |
| 10 s | 3020 | 7.42% | 1.85% (3.47%) | 203 (149) |
| V-b | 90712 | 4.03% | 1.38% (2.07%) | 3462 (2232) |

平常の量の窓だけで数えると、どの腕も gate の約束を下回る。設計値との差は構成の変化の出来事から来ている。

**3. 日ごと (V-a、variogram)** — 第 3 段階の保留日 (今回は読み漏れの無い全日): 10-19 (月) 警報 23.6%・出来事 8 (うち構成の変化 7)・平常の量の警報 2.1%、
10-20 (火) 4.2%、10-21 (水) 11.6%・4 (3)。3 日平均 13.1% (426 試行。判定時の読みは 63.7 h 分で 14.89%)。
**主張 V の棄却を押し上げたのは、10-19 と 10-21 の構成の変化**だった (判定は記録のまま)。
- 曜日の効果は一貫しない: 月曜は 10-05 6.3%・10-12 0.0%・10-19 23.6%
- 例外の 1 日: **10-04 (日) は平常の量の窓でも外れた** (|z|≥3 1.79%、gate 超え 13×)。量を変えない率の変化も実データには起きる (21 日中 1 日)。ラベルが無いので出来事か帰無の外れかは分けられない
- 平常の量の |z|≥2 は日ごとに 0.87〜7.44%、分散 0.46〜1.22。日を単位に 7 日を引き直すと: 分散 0.832 (95% 0.687〜0.967)・|z|≥2 3.58% (2.31〜5.04%)・
  |z|≥3 0.18% (0.05〜0.64%)。同じ 7 日で package 警報 (全部) は 5.9% (2.3〜11.2%) — **全部の警報率は 1 週間でも 2〜11% に振れる**ので、それを判定に使った主張 V は 3 日では読めなかった
- 10 s 腕・V-b の 7 日の幅は狭い (10 s: |z|≥2 2.51〜3.41%、V-b: 3.61〜4.10%)

**4. 量を変えない変化の検出** (variogram、観測の最初の m 窓の bot 比率を Δ 下げる、括弧内は未注入の対照)

| 腕 | Δ | 1 窓 | 中 | 長 |
|---|---|---|---|---|
| V-a (60 s) | −0.2 | 41% (0%) | 10 分 76% (1%) | 30 分 82% (2%) |
| 同 | −0.1 | 5% | 17% | 28% |
| 10 s | −0.2 | 42% (0%) | 1 分 79% (1%) | 5 分 95% (4%) |
| 同 | −0.1 | 6% | 23% | 57% |
| V-b (1 s) | −0.4 | 24% (0%) | 5 秒 73% (0%) | — |

- **この流れで 8 割の検出に要るのは、bot 比率で 0.2 程度の持続した動き**。0.05 以下は自然のさまよい (1 日に 0.46〜0.79 を動く) と区別できない (変数の性質で、帰無の欠陥ではない)
- overdispersed は検出が高い (V-a −0.2 で 61〜94%) が、平常の量で |z|≥2 10.3% の自由な gate の上の数字。independent は対照が 26〜90% 光り意味をなさない

**5. H4 で検出が消えた理由** (10-03、p = 1、探索。H4 の判定は 10-06 のまま)

| 構成 | variogram OFF / ON 検出 | overdispersed OFF / ON 検出 |
|---|---|---|
| A 既定 (10 s 窓・60 s 区間・全サービス) | 2.3% / 4/23 | 2.7% / 1/23 |
| B 参照を 300 s に | 3.4% / 5/23 | 8.0% / 14/23 |
| C payment だけ (family を小さく) | 0.4% / 8/20 | 2.1% / 7/21 |
| D 窓を 30 s に (区間 120 s) | 1.9% / **17/22** | 3.0% / 6/23 |
| E B + C | 0.0% / **17/22** | 1.2% / **17/22** |

- **原因は帰無ではなくレンズ**。payment の 10 s 窓は約 10 スパン (1 日 82,539 件 ≒ 0.96/s) で、variogram は窓の標本誤差と潜在の揺れを分けられず
  (γ̂ と自由度が雑音に負ける)、overdispersed は参照 6 窓では τ̂² の自由度が足りない。窓を 30 s にすれば variogram で 17/22 (OFF 1.9%)
- H4 を問い直すなら、レンズ (窓 30 s 以上、または payment に絞って参照 300 s) を事前登録し直して新しい日を回す。今は回さない

**結論**
- 帰無の改良は**ここで打ち切る** ((4) の決定 4 の止め時に当たる)。variogram の帰無は前提が成り立つところで較正が取れていて、残る超過は構成の変化という世界側の出来事
- 探索時に主張 V の予想 (3.1〜3.7%) が低く出た一因は、範囲の先頭の試行で履歴が足りず保守側に倒れていたこと (今回の全履歴の 21 日では 6.09%)。保留での読みと探索の読みの条件をそろえていなかった
- 次は、この主張 (平常の量での較正) を新しい保留期間で確かめる → (6)。並行して F2 (予見の行) に進む

## 2026-10-22 (6) — 第 4 段階の事前登録: 平常の量での較正を、曜日のそろった 1 週間で確かめる

**この節は保留期間のデータが 1 件も無い時点で固定する** (seal はコードに入れた: `HOLDOUTS` の stage 4、全レポートが拒否)。
規律は 2026-09-27 (3) の 1〜5 と改訂履歴 2026-10-22 (判定後は探索) のまま。数値と規則は (5) の探索 (21 日) から決めた。
**user は 10-26 00:00Z まで変更・取り消しができる** (それ以降は固定。変更はこの節の末尾に改訂として書く)。

**期間** — 探索 = 10-25 までの全データ (使用済みの保留を含む)。**保留 = 2026-10-26 (月)〜11-01 (日)** (UTC、月〜日の 1 週間。
(4) の落ち度 4 への対処で、全曜日が 1 回ずつ入る)。

**主張 C — variogram の帰無は、前提が成り立つところ (平常の量の窓) で較正されている**
- 腕: V-a (60 s 窓・60 分区間・10 分刻み) と 10 s 腕 (10 s 窓・300 s 区間・10 分刻み)。どちらも直前の等長区間を参照、履歴 24 区間、混合ストリーム
- 量: 平常 = 窓の事象数が参照窓の中央値の 0.8〜1.25 倍 (`ORDINARY_VOLUME`)。V-b (1 s) は帯が Poisson の 1.4 SD しかなく量で分けられないので報告のみ
- 統計量: 保留の 1 週間で集めた、平常の量の窓の gate の z (`runVolumeCalibration` の ordinary 帯)
- **判定** (`stage4Verdict`):
  - **支持**: 両腕とも |z|≥2 ≤ 6.0%、|z|≥3 ≤ 0.8%、分散 0.6〜1.25
  - **棄却**: どちらかの腕で |z|≥2 > 9.1% (名目の 2 倍)、|z|≥3 > 1.35% (5 倍)、分散 > 1.5 (自由すぎる)
  - **保留**: それ以外 (理由つき: 保守的すぎる、または線の間)
  - **判定なし**: どちらかの腕で計画した試行の 20% 超が収集の欠落で盲目、または採点ゼロ
- **検出力の計算** (探索 21 日から 1 週間を日単位で引き直す、20000 回): 探索と同じ性質の週なら**支持 99.6%・棄却 0%**。
  10-04 (平常の量でも外れた日) のような日が 3 日ある週は |z|≥3 0.95% で支持を外れる。overdispersed の帰無の水準 (V-a で 10.3%・2.25%) なら棄却
- 線の理由: 支持は名目の約 1.3 倍 (|z|≥2) と 3 倍 (|z|≥3)。棄却は 2 倍と 5 倍。分散の下限 0.6 は、予見 (F2) の区間が無駄に広い状態を「支持」と呼ばないため

**報告のみ (判定に使わない)** — package 警報 (全部・平常の量)、日ごとの出来事と構成の変化、量を変えない変化の検出 ((5) の 4 と同じ表)、V-b、3 つの帰無の並び。
全部の警報率は 1 週間でも 2〜11% に振れる ((5) の 3) ので判定に使わない。

**集計の手順** — 11-01 が UTC で終わった後に `node dist/run-volume-report.js --from 2026-10-26 --to 2026-11-01 --holdout` を 1 回だけ
(`stage4HoldoutRefusal`: ちょうどこの週、完了後のみ。`--nulls`・`--no-inject` は拒否)。参照と履歴のために 10-24 から読み込む。
コードは 10-26 00:00Z の HEAD で固定し、出力にハッシュを添えて記録する。収集は 11-01 まで続ける (再起動は遡り取得で埋まる。日をまたぐ停止はファイルの境界も確かめる)。

**保持期限** — 収集データは第 4 段階の報告まで保持し、報告時に決め直す。

## 2026-10-22 (7) — 止め時と次の工程: 帰無の改良は打ち切り、F2 (予見の行) へ

- **帰無の改良は打ち切る** — (5) で、前提が成り立つところでの較正が取れていることを確かめた。残る超過は構成の変化で、帰無で吸わせれば
  検出が落ちる (H2・H4 で見た形)。第 4 段階はこの主張を確かめるもので、改良の続きではない。新しい帰無モデルは作らない
- **F2 `$F` の行に進む** (10-14 (2) の 5)。最初の一歩はハーネスの中で作って測る (variogram と同じ進め方):
  1. variogram の γ̂ (今は curator の中の `latentModel`) を推定関数として切り出し、kriging (最良線形予測) で次の窓の平均と予測分散を出す
  2. 予見の較正を、(5) と同じ物差し (平常の量での z の本体と裾) で測る。比べる相手は今の「参照の平均」(持続の予測)。区間の幅が狭くなって較正を保てば進歩
  3. 本番 (`$F` の行・`$Q` での宣言・package の名乗り) はその後
- **H4 は回さない** — 問い直すならレンズを決め直して事前登録する ((5) の 5)
- **収集は第 4 段階の保留が終わる 11-01 まで続ける**

## 2026-10-22 (8) — F2: kriging の予見 (`$F` の行) を測り、本番に出した

(7) の工程どおり、ハーネスで作って測り、通ったので本番に出した (user「do f2」)。

**考え方** — curator の比較はすでに予見になっている。観測窓を参照の平均と比べ、窓が参照から離れるほど分散を広げる (variogram の帰無)。
これは重みを nₖ/N に固定した**持続の予見**。kriging は同じ潜在の模型 (窓平均の γ と標本誤差) のまま、予見の誤差を最小にする重みを選ぶだけで、
同じ γ のもとでは分散が持続を超えることはない。区間が狭くなっても実現値を収めるかは、仮定せず測る。

**実装**
- `semivariogramFromWindows` (snapshot-curator.ts): `latentModel` の γ̂ 推定を関数に切り出した。予見と、後でそれを判定する gate が同じ推定量を読む。
  **出力は変えていない** — 10-16 の実データで `run-volume-report` (variogram) と `run-variogram-report --full-history` の出力が切り出しの前後でバイト一致 (第 4 段階の測定器なので確かめた)
- `forecast.ts`: γ̂ に有効な型を当ててから kriging する。生の γ̂ のままだと長いラグの揺れに重みが合わせて自信過剰になる
  (AR(1) の合成で z の分散 1.09〜1.43)。型は 2 族を当てて二乗誤差の小さい方: ナゲット + べき乗 (頭打ちしない伸び。実データ 60 s の 1 時間の形) と
  ナゲット + 指数 (頭打ちあり。べき乗は小さいラグを大きく見て慎重すぎる予見になる)。窓平均の標本誤差 vᵢ を入れた通常 kriging
  (Gᵢⱼ = γ(tᵢ − tⱼ) + (vᵢ + vⱼ)/2、gᵢ₀ = γ(tᵢ − t₀) + vᵢ/2、分散 Σλᵢgᵢ₀ + μ)。持続の重みでこの式は curator の対比分散 + σ²/N と一致する
- `ForecastRow` (`$F` の行): `virtual: true` (10-08 の作法)・origin (これ以降は読まない)・対象の窓・horizon・平均・潜在の分散・事象あたりの分散・
  中央区間・根拠 (読んだ窓・履歴の窓・γ̂ のラグが尽きた位置・当てた型)

**合成の検算** (AR(1) ρ 0.97 sd 0.05・1 窓 300 事象、6 seed × 約 300 起点): 2 族の当てはめで z の分散 1.02 (kriging, 1 窓先)・1.06 (30 窓先)。
1 窓先の誤差は持続より 28% 小さい (RMSE 50.9 → 36.5 ×10⁻³)。多尺度の合成では差は小さい (33.7 → 32.0)。テストは 3 本の独立な流れで確かめる
(1 本 119 起点では真の γ でも分散 0.93〜1.29 に振れた)。

**実データ** (`run-forecast-report`、観測日 10-01〜10-21、全起点が履歴 24 区間を持つ、起点は 10 分ごと、出力 `data/logs/forecast-report-20261022.txt`)
— 平常の量の窓 (対象の窓の事象数が直近の窓の中央値の 0.8〜1.25 倍):

| 腕 | horizon | kriging: 分散 / \|z\|≥2 / \|z\|≥3 | 持続: 分散 / \|z\|≥2 / \|z\|≥3 | 区間の幅 | 誤差 (RMSE ×10⁻³) |
|---|---|---|---|---|---|
| 60 s | 1 | 0.847 / 3.56% / 0.63% | 0.874 / 4.11% / 0.36% | **−22.7%** | 46.2 対 59.6 |
| 60 s | 5 | 0.889 / 4.15% / 0.45% | 0.859 / 4.19% / 0.53% | −13.6% | 54.5 対 61.8 |
| 60 s | 15 | 0.859 / 4.53% / 0.50% | 0.853 / 4.15% / 0.37% | −7.2% | 60.5 対 65.3 |
| 60 s | 60 | 0.852 / 3.82% / 0.39% | 0.871 / 3.73% / 0.35% | −2.6% | 72.6 対 75.1 |
| 10 s | 1 | 0.822 / 2.88% / 0.12% | 0.808 / 3.05% / 0.12% | −9.2% | 58.8 対 64.9 |
| 10 s | 30 | 0.824 / 2.95% / 0.22% | 0.828 / 2.95% / 0.31% | −0.9% | 72.5 対 73.2 |

- **kriging は持続と同じ程度に較正されたまま (やや保守側、分散 0.82〜0.89)、近い先ほど区間が狭く誤差が小さい**。遠い先では持続に近づく (最良の予見が平均に戻る)
- 気になる点: 60 s の 1 窓先で |z|≥3 が 0.63% (名目 0.27% の 2.3 倍、持続は 0.36%)。中央の区間は合っているが、遠い裾がやや重い。
  直近の窓に重みを寄せるので、構成の変化の始まりを平常の量の窓が拾うと外れやすいとみられる (未確認)
- 生の γ̂ のままの kriging はさらに狭い (−29%) が裾が重い (|z|≥3 0.79%)。当てはめは保険として残す
- 量の外れた窓 (構成の変化) ではどの予見も外れる (分散 1.4〜2.1)。点予測の誤差は kriging の方が小さい (60 s の 1 窓先 69 対 97)
- 1 日ごとの z の分散 (60 s・1 窓先): 0.54〜1.11

**本番**
- `$Q` の 5 層目 `forecast:<schema>#<view>` (`recent_windows`・`horizons`・`history_ms`・`level`・`method`、書込時に検証)。
  index.ts の書込ゲートで history_ms ≤ 窓要約の保持 (1 時間)。起動時の行: #coarse (10 s) は直近 30 窓・1/6/30 窓先・履歴 1 時間、
  #fine (1 s) は直近 10 窓・1/5/10 窓先・履歴 10 分、どちらも kriging・95% 区間
- `Forecaster` (forecast.ts): 窓要約の履歴 (`WindowHistory`) から行を作る。origin は「今」以前の最後の窓境界で、読むのは origin より前の窓だけ
- `GET /forecast?view=coarse|fine[&at=ms]` (読み取り専用、行はすべて `virtual: true`)・`GET /control/forecast?view=&horizons=&...` (宣言の書き込み)
- 実地確認 (本番構成のサーバ、起動 75 秒後): 両ビューで行が返り、エラー 0。起動直後の #coarse は履歴 8 窓で γ̂ のラグが 8 で尽き、行がそれを
  `extrapolatedFromLag` で名乗る (その先の分散は過小。フィールドの説明に明記)
- テスト 576 件 (forecast 7・q-registry 2・dashboard 1 を追加)

**次** (F2 の残りと F3)
1. **予見との比較**: 実現した窓を予見と比べる (Comparator の参照の種類に「予見」を足し、package が「比べた相手は予見」と名乗る。10-14 (2) の 5)。
   60 s の 1 窓先の裾 (|z|≥3 0.63%) を判定に使う前に確かめる
2. dashboard での表示 (仮想であることが一目で分かる形で)
3. F3 仮想ストリームの常設
- 第 4 段階には影響しない (curator の出力はバイト一致のまま。コードは 10-26 00:00Z の HEAD で固定)

## 2026-10-24 — F2 の残り 1: 実現した窓を予見と比べる (`ForecastScore`)

(8) の「次」の 1。**curator は触っていない** (第 4 段階の測定器は 10-26 00:00Z の HEAD で固定、出力はバイト一致のまま)。
比べる側を `forecast.ts` に足しただけ。

- `scoreForecast(row, realized)`: z = (実現した平均 − 予見) / √(潜在の分散 + 事象あたりの分散 ÷ **実現した窓の事象数**)。
  `runForecastCalibration` が測った式と同じなので、スコアと較正表は同じ量を読む。`insideInterval` は row の水準で実現した事象数のもとで判定
  (row.interval は典型の事象数を仮定している)
- package 側の名乗り: `against: "forecast"` と比べた row そのものを持つ (`SnapshotPackage.comparison` が参照と帰無を名乗るのと同じ作法)。
  `virtual: true` も付ける — 予見に寄りかかった値を観測と読ませない (10-08)
- `volumeRatio` (実現した事象数 ÷ 予見が仮定した事象数) を載せるが、**帯には切らない**。較正が成り立つのは平常の量の窓
  (`ORDINARY_VOLUME` 0.8〜1.25)、量の外れた窓 (構成の変化) ではどの予見も外れる (分散 1.4〜2.1)。帯は読み手が決める (variogram の `volumeRatio` と同じ)。
  `ORDINARY_VOLUME` は harness にあり forecast.ts は harness を import しないので、定数を複製せずに済ませた
- `Forecaster.score(lens, decl, at, nowTs)`: `at` に作った row のうち、対象の窓が `nowTs` までに閉じたものを採点する。
  予見の読みは origin の前で終わり、実現した窓は origin から始まる**別の要求**で読む (1 回の要求に両方を載せない)。
  まだ閉じていない窓・薄くて採点できない窓は**スコアなし** (「通った」ではなく「未・不能」)
- `GET /forecast?view=&at=` の応答に `scores` を追加 (`at` が過去なら実現済みの row が採点される。未来なら空)
- テスト 581 件 (forecast 5・dashboard の既存 1 件に断言を追加)。AR(1) 合成で多数の起点にわたり z の分散 0.6〜1.5・95% 区間の被覆 > 88% を固定

**次**: 60 s の 1 窓先の裾 (|z|≥3 0.63%) を判定に使う前に確かめる (これは実データの探索日で `ForecastScore` の z を集めて見る)、
dashboard での表示 (仮想であることが一目で分かる形)、F3。

## 2026-10-24 (2) — 60 s・1 窓先の裾 (|z|≥3 0.63%) を `ForecastScore` で見直した (探索日、コード変更なし)

(8) で気になった裾を、`scoreForecast` を使う診断 (scratchpad の `tail-diag.mjs`、出力 `data/logs/tail-diag-20261024.txt`) で確かめた。
60 s 窓・直近 60 窓・履歴 24 スパン・10 分ごとの起点、探索日 10-08〜10-21、採点 2011 起点のうち平常の量 1670。
見立ては「直近の窓が量の外れた窓 (構成の変化) だと外れやすい」。

| 条件 (平常の量の対象窓) | n | kriging \|z\|≥3 / ≥2 | 持続 \|z\|≥3 / ≥2 |
|---|---|---|---|
| 全体 | 1670 | 0.36% / 3.89% | 0.06% / 3.95% |
| origin の直前の窓が平常の量 | 1473 | 0.27% / 3.60% | 0.07% / 3.60% |
| origin の直前の窓が量の外れ | 197 | 1.02% / 6.09% | 0.00% / 6.60% |
| 直近 3 窓のどれかが 25% 超ずれ | 333 | 0.60% / 6.31% | 0.00% / 7.51% |

- **裾は 0.63% ではなく 0.36%** (6 件、名目 0.27%)。(8) の値は 10-01〜10-21 全体・別の起点格子、今回は 14 日。件数が 6 では 0.27% との差も 0.63% との差も有意でない。**判定に使えない裾ではない**
- 直前が量の外れた窓だと ≥2 が 3.6% → 6.1% に増える (持続も 6.6%)。**構成の変化の直後は両方の予見が外れる**という見立ては ≥2 では支持される。\|z\|≥3 は 197 件中 2 件で件数が足りない
- 裾の 6 件は 4 件が直前も平常の量。「構成の変化の始まり」だけでは説明がつかない。kriging の方が持続より裾が多いのは (6 対 1)、区間が狭い分
- 未決: 直前の窓の `volumeRatio` を row の根拠に添えるか (読み手が「構成の変化の直後」と知って割り引ける)。やるなら 10-26 以降でよい

## 2026-10-24 (3) — F2 の残り 2: dashboard に `$F` を出した (仮想であることが一目で分かる形)

`dashboard/` に「Forecast」パネルを足した (全幅・coarse / fine の 2 列)。`GET /forecast` を 5 秒 (coarse) / 2 秒 (fine) で取りに行く
(行は要求のつど窓要約から作られるので push ではなく poll)。サーバ側の変更なし。

- **仮想の見せ方**: 見出しに `virtual · not observed` のタグ、予見は破線の枠・斜線の区間・破線の平均線。実線は**実現した窓**だけ
  (区間の中なら緑・外なら赤の印)。観測と取り違えない — 2026-10-08 の作法を画面に移したもの
- **「過去の予見と実現」**: `?at=now − 2 窓` で作った予見の次の窓が閉じていれば `scores` が返る → 「予見 93.5% [90.5–96.5] → 93.7% · z 0.1」と並べる。
  量が平常の外 (`volumeRatio` が 0.8〜1.25 の外) なら `volume ×3.16` を添える。帯の定数は harness の `ORDINARY_VOLUME` の**表示用の写し**
  (client は harness を読めない。判定には使わない)
- **通過率は [0, 1]**: 率が 1 に近い所や若い履歴の遠い先で、正規の区間が 100% を超える (実測: 1 窓先 [87.2, 101.1]、30 窓先は平均 103%・区間 [55.9, 150.2])。
  画面では 0〜100% に切り、`clipped to 0–100%` と名乗る。**row 自体 (API) は切らない** (切ると較正の対象が変わる)
- `young history` / `persistence fallback` は row の根拠 (`extrapolatedFromLag`・`fellBack`) をそのままフラグにした。
  起動直後は全 horizon の行が同じ値になる (γ̂ のラグが 1 で尽きる) — 表示がそれを隠さない
- 実地確認: 本番構成のサーバを起動し (`/` に `panel-forecast`、`/app.js` 200)、描画関数を実サーバの応答で DOM 抜きに動かして出力を確認。
  ブラウザの目視は人が見る用 (この環境にヘッドレスのブラウザは無い)

**次**: F3 仮想ストリームの常設 (`$O` 分岐。作法は 10-08: 仮想は専用の軸・戻せるかを決定の型ごとに宣言・審議の生出力を再生できるよう残す)。

## 2026-11-02 — 第 4 段階の最終集計: 保留 (V-a は保守的すぎる)。判定は受け入れ、保留週は使用済みに

**単一の look を取った** — `node dist/run-volume-report.js --from 2026-10-26 --to 2026-11-01 --holdout`、コードは HEAD `0591f0e`、
出力は `data/logs/stage4-holdout-20261102.txt`。読んだ事象は 10-26〜28 が 2332 万・10-29〜31 が 2469 万・11-01 が 1690 万。
欠落は 10-28 の 132 s (10-28T15:03:12Z〜15:05:24Z、`gaps.jsonl` に記録済みの盲目) のみ。10-27 23:49 JST の再起動をまたぐ区間は
遡り取得で埋まっていた (10-27 / 10-28 の両ファイルの時刻走査で 5 s 超の穴なし)。

**判定 (`stage4Verdict`、主張 C = 平常の量での variogram の較正): HELD — V-a too conservative**

| 腕 | \|z\|≥2 | \|z\|≥3 | 分散 z |
|---|---|---|---|
| V-a (60 s 窓・60 分) | 1.58% | 0.13% | 0.533 (< 下限 0.6) |
| 10 s 腕 | 2.09% | 0.21% | 0.655 |
| 名目 N(0, 1) | 4.55% | 0.27% | 1.0 |

- **棄却線には触れていない。** 第 3 段階の「V-a 14.89%」のような過敏さは出ず、逆向き (過小申告) に外れた。支持を外したのは V-a の分散 0.533 だけで、
  |z| の裾は両腕とも支持線の内側
- **package 警報** (報告のみ): V-a 6.23% (平常の量だけなら 1.53%、14 試行 11 が構成の変化)・10 s 腕 9.75% (同 1.36%)・V-b 4.45% (同 1.68%)
- **10-31 (土) だけ V-a が崩れた** (警報 19.6%・`≥gate` 3.66‰、設計 0.78‰。他の 6 日は 0.0‰)。第 3 段階で跳ねた日と同じ形で、判定規則は 1 日では崩れなかった。
  原因は調べていない (探索データになったので読み直せる)
- **量の外れた帯 (low / high) は variogram でも外れる** — 60 s 窓で `≥gate` 58〜85‰。(2026-10-14 (7)) の「構成の変化は本物の出来事のまま残す」の
  とおりで、新しい問題ではない
- **検出力 (保守的な側の代償)**: V-a・variogram で bot 比率を 0.1 下げても 1 窓なら 4%、10 窓で 16%、30 窓で 28% (対照 2%)。0.2 なら 25% / 50% / 54%。
  10 s 腕は 0.2 で 35% / 64% / 83%。量を変えない小さな変化は 60 s 窓では拾えない

**user の判断: 受け入れ** — 「平常の量では設計値に届かず保守的」を結果として記録し、帰無は直さない。
2026-10-22 (7) の「帰無の改良は打ち切り」のとおりで、保守側の外れは偽の出来事を出さないので、予見 (F2) の足場としては安全側。

- **保留週は使用済み**: `HOLDOUTS` の stage 4 に `spentOn: "2026-11-02"`、`stage4HoldoutRefusal` は常に拒否 (stage 3 と同じ。テスト 64 件通過)。
  10-26〜11-01 は探索データ (`spentHoldoutNote` が付く)。判定は取り直さない
- **F2 への含意**: F2 の区間は自前の較正 (60 s・1 窓先で分散 0.85、2026-10-22 (8)) を持つので、V-a の分散 0.533 は F2 を直接は動かさない。
  ただし variogram を比較の帰無として使う判定側は 60 s 窓で鈍い。60 s 窓で小さな変化を拾う必要が出たら、帰無ではなくレンズ (窓の広さ) で扱う
- **未決**: 収集の継続と保持期限 (2026-10-22 (6) は「第 4 段階の報告時に決め直す」)。今は PID 15132 が稼働中。決めるまで止めない

## 2026-11-02 (2) — 足りない箇所と次の 3 手。1 手目: 検出の届く範囲 (MDE) を package に、H-mix の診断器

user の依頼「直近の結果を確認し、システムに足りない箇所を、次の 2、3 手先まで調整案を出して」→「推奨通りで do」。

**足りない箇所 (直近の結果から)**
- **A. 検出力の物差しがない** — package は誤警報の予算 (`selection`) は名乗るが、どの大きさの変化まで見えるかは名乗らない。
  検出の失敗はいつも後からの診断で見つかってきた (H4: payment の 10 s 窓が約 10 スパン、2026-10-22 (5)。第 4 段階: 量を変えない
  0.1 の変化は 60 s の 1 窓で 4%、2026-11-02)。11-02 の結論「小さな変化は帰無ではなくレンズで扱う」に、どのレンズなら見えるかを言う道具がない。
  沈黙・盲目 (`referenceUsable`) に並ぶ 3 つ目の状態 **「鈍い」** (レンズが粗くてこの大きさは見えない) が欠けていた
- **B. 構成の変化が説明止まり** — `volumeRatio` は説明欄で、量そのものの帰無はない。帰無の分散 1 本で平常 (保守的、0.533) と量の外れ
  (甘い、gate 超え 58〜85‰) の両方をまかなっている。**仮説 H-mix**: γ̂ は古典推定量で、24 h の履歴に構成の変化の窓が混ざり膨らむので、
  平常の窓の物差しが広がる。頑健推定は 10-14 (4)(5) で正しく却下済み (裾は帰無の性質) なので、直すなら「量と率に問いを分ける」方向
- **C. 予見の読み手がいない** — `$F` は作られ・採点され・表示されるが、どの決定も読まない (RuleBrain は独自の判定、ClaudeBrain は `$F` を見ない)。
  `ForecastScore` も都度採点だけで、較正の常時監視がない。「印は付けたが読み手がいない」(2026-08-25 `aggFuncUnscored`) の再発
- **D. F3 の前提が未着手** — 決定の型ごとの「戻せるか」の宣言、審議の生出力の保存 (10-08 の作法 3)
- **E. 運用** — C1 の点検、収集の継続と保持期限 (11-02 の未決)

**次の 3 手**
1. **判定を一切変えずに、見えていない所を測る** — 1a MDE を package に (説明欄・opt-in)、1b H-mix の診断 (curator は触らない)、1c C1 (手元)
2. **1b の結果で分岐** — H-mix 支持: 量を独立した採点チャネルにし、率は平常の量の履歴から γ̂ (率の側は帰無の変更なので 10-22 (7) の
   「打ち切り」に触れる。**着手は user 判断**)。不支持: 帰無はそのまま、1a の MDE を見てレンズで扱う (H4 を 30 s 窓で事前登録し直す等)。
   どちらでも: `ForecastScore` を view ごとに移動集計する**較正の常時監視** (`$F` の最初の読み手)
3. **F3** — `$F` の区間から楽観・基準・悲観を並走、決定は型ごとに「戻せるか」を宣言、Brain は `$F`・MDE・監視の健全性を読む、審議の生出力を保存
- 進め方の転換: これまでの主張は誤警報の側を保留週 1 回で確かめる形で、1 回 1 週間以上かかり構成の変化の回数で振れた。
  **検出力と常時監視を主軸に、事前登録と保留期間は外向きの主張に絞る**

**1a 実装 — `CurationOptions.sensitivityPower` (opt-in) → `SnapshotPackage.sensitivity`**
- 定義: 1 窓の潜在の率が Δ 動いたとき、この package の gate が確率 `power` (既定 0.8) で拾う最小の Δ (MDE)。窓ごと・向きごと
  (`WindowScore.mde`、記録時のみ)、scoring unit (group) ごとに中央値・最小・最大・到達不能の窓数 (`SensitivityUnit`)。**説明欄** —
  score・閾値・tile は 1 つも動かない (`volumeRatio` と同じ扱い)
- gate と同じ物差しから作る: 窓の比較 SE (帰無の潜在分散込み)、Šidák の閾値を studentize (τ̂² / γ̂ の自由度による t の裾) を逆にたどって
  生の z に戻す (`rawGateZ`、二分法)、正規経路では連続性補正、2 値データでは対立仮説の平均での窓の標本分散
- **正規近似は薄い窓で楽観的だった (測って判明)** — p 0.9・1 s 窓 (約 20 事象) で、80% と名乗った dip を 66% しか拾わない。
  Binomial(20, 0.9) の左の裾が長く、厳密な裾の gate は正規近似より dip を出しにくい (生の z −3.12 が gate では −2.49)。RC レンズ
  (1 s × group_by、p≈0.95) がちょうどここ。→ **gate が厳密な裾を読む 2 値の窓は、MDE も厳密に** (`exactWindowMde`): gate が発火する
  臨界の件数を二分法 → 対立仮説 (帰無の予測と同じ集中度で、上の水準の割合だけ δ 動かしたベータ二項) の発火確率が `power` になる δ を二分法。
  3 値 (mock の flaky=0.5) は正規近似のまま、`exactWindows` が内訳を名乗る
- **検算** (`runSensitivityCheck`: 1 窓の潜在の率を名乗った MDE ちょうど動かして埋め込み (`flipBinaryWindow`: 事象ごとに確率で反転・量は不変)、
  検出率を名乗った 80% と比べる。位置は試行ごとに回す)。合成 (iid・6 h):

  | 条件 | 帰無 | dip 検出 | spike 検出 | 名乗った MDE (dip) |
  |---|---|---|---|---|
  | p 0.5・10 s 窓 (約 200 事象) | 3 帰無 | 77〜79% | 81〜83% | 0.14〜0.15 |
  | p 0.9・10 s 窓 | 3 帰無 | 77〜79% | 81〜86% | 0.10〜0.11 |
  | p 0.5・1 s 窓 (約 20 事象) | independent / variogram | 82% | 81〜82% | 0.39 |
  | p 0.9・1 s 窓 | independent / variogram | 82% (直す前 66%) | 到達不能 (正しい) | 0.35〜0.37 |
  | p 0.5・60 s 窓 (2400 事象、正規経路、12 h × 3 seed) | independent / overdispersed | 80% / 84% | 77% / 80% | 0.040 / 0.047 |

  3 事象/窓では大半が到達不能と申告される (gate がそもそも発火できない)。対照 (埋め込みなし) は 0〜0.6%
- **読み方の注意**: 名乗る MDE は「帰無が較正されている」前提。帰無が保守的なところでは窓の実際のばらつきが物差しより狭いので、
  検出は名乗りより**上**に出る。合成の偽データ (一括作業入り) で V-a は 90〜92%。実データの V-a (分散 0.533) でも上に出るはずで、
  それは同じ保守性の 2 つ目の読み (1b と独立)
- **既定の出力は不変** — HEAD のビルドと比べ、3 帰無 × レンズ 3 種 × window score 記録の有無の 2160 package がバイト一致、
  第 4 段階の測定器 `runVolumeCalibration` の出力も一致
- **本番**: ライブの `Comparator` に `sensitivityPower: 0.8` (§A ゲートの `gateComparator` は付けない)。dashboard の snapshot 欄
  (coarse / replay の両列) に「reach at 80% power, one window: agent-A ↓x pt ↑y pt · …」を **tile が空でも** 出す (空の tile 欄の隣で読むためのもの)

**1b 実装 — `runHistoryMixCalibration` (診断器、curator は触らない)**
- 各試行を variogram の帰無で 2 回採点する: 履歴そのまま / 履歴から量の外れた窓を除いて。平常の量の観測窓の gate の z を比べ、
  履歴の汚染率 (量の外れた窓の割合) の帯ごと・日ごと、量の帯ごと、−0.1 の埋め込みの検出 (両方の履歴) を出す
- 「量の外れ」の読みは 2 つ (`clean`): **reference** (既定) = その試行の参照窓の中央値に対して (観測窓の帯 `volumeRatio` と同じ物差し)、
  **trailing** = 直前の 1 区間ぶんの窓の中央値に対して。trailing は構成の変化の**縁**しか取れない (半区間より長い一括作業は自分の過去に対して平常に見える)
- 合成での機構の確認 (iid p 0.5・20/s・10 h に 15 分の一括作業 4 回、10 s 窓・300 s 区間・履歴 2 h):

  | | 平常の量の var z | \|z\|≥2 | \|z\|≥3 | −0.1・1 窓の検出 |
  |---|---|---|---|---|
  | 履歴そのまま | 0.321 | 0.52% | 0.06% | 10/118 |
  | reference で除外 | **0.938** | 3.70% | 0.30% | **43/118** |
  | trailing で除外 | 0.399 | 0.61% | 0.06% | — |
  | (iid の対照) | 0.963 | 3.74% | 0.28% | 40/118 |

  → **構成の変化を含む履歴は、平常の量で帰無を保守的にし、検出を落とす**。この機構は合成で再現する。実データの 0.533 がこれで説明できるかが 1b の問い
- **除外した帰無はそれ自体を帰無にはできない** — 偽データで、参照が一括作業の中にある試行では残りの履歴が「低い」として除かれ、
  γ̂ が一括作業の中だけから作られて自由すぎる側へ行き過ぎた (汚染 0.2 以上の帯で分散 2.29)。診断としてだけ使う
- **読み方は実データを流す前に固定した** (`historyMixReading`、reference の除外で、腕ごと): **支持** = 除外で平常の量の var z が 0.15 以上広がり、
  かつ履歴そのままで最も汚染された帯 (0.1 以上、200 窓以上) が最も汚染の少ない帯より狭い。**不支持** = 広がりが 0.05 未満 (保守性は別の所にある)。
  それ以外は**不明**。除外後が var > 1.25 か |z|≥3 > 0.8% なら「行き過ぎ」と添える

**手元で回すもの** (どちらも探索。保留は全部使用済みで `--holdout` は拒否)
- `node dist/run-history-mix-report.js --from 2026-10-26 --to 2026-11-01` (第 4 段階の週。10-31 (土) の崩れも日ごとに見える) と
  `--from 2026-10-01 --to 2026-10-21` (対照の 3 週)
- `node dist/run-sensitivity-report.js --from 2026-10-26 --to 2026-11-01` (腕ごとの名乗る MDE と、埋め込みでの検出率。
  偽データ 3 日・4 事象/秒で 38 秒)
- 結果を受けて 2 手目を決める (H-mix 支持なら率の側の帰無の変更は user 判断)

テスト 593 件 (curator 6・ハーネス 6 を追加。この環境では dcp-core が無いので、それを読む 2 ファイル 30 件を除く 563 件を実行して全 green)。

## 2026-11-02 (3) — 1 手目の実データ読み (C2): H-mix は V-a で支持・3 週で不明、MDE は名乗りより上に出た

手元で 3 本を回した (どれも探索。保留は全部使用済み)。出力は `data/logs/history-mix-stage4week-20261102.txt` /
`history-mix-3wk-20261102.txt` / `sensitivity-stage4week-20261102.txt`。コードは 1 手目 (`dda80b6`) のまま、判定は変えていない。
テストは dcp-core のある手元で 593 件 green。読みは実データを流す前に固定した `historyMixReading` (reference の除外) のまま。

**1b: H-mix の診断** (平常の量の窓の z の分散。履歴そのまま → 量の外れた窓を除いた履歴)

| 週 | 腕 | 履歴の汚染 | var z | \|z\|≥2 | \|z\|≥3 | −0.1 の検出 | 読み |
|---|---|---|---|---|---|---|---|
| 第 4 段階 (10-26〜11-01) | V-a (60 s) | 46.8% | 0.533 → 1.101 | 1.58% → 4.54% | 0.13% → 1.10% | 16/453 → 55/453 | **支持 (+0.568)・行き過ぎ** |
| 第 4 段階 | H1-10s | 23.4% | 0.655 → 1.031 | 2.09% → 5.53% | 0.21% → 0.57% | 47/944 → 114/944 | **支持 (+0.377)** |
| 3 週 (10-01〜10-21) | V-a | 38.8% | 0.833 → 0.965 | 3.63% → 4.75% | 0.24% → 0.42% | 70/1478 → 93/1478 | **不明 (+0.132)** |
| 3 週 | H1-10s | 33.3% | 0.807 → 0.986 | 2.95% → 4.70% | 0.18% → 0.39% | 184/3015 → 284/3015 | **支持 (+0.179)** |

- 汚染の多い試行ほど分散が狭い勾配は全ての読みで出た。第 4 段階の週の V-a は、汚染の帯 0.2〜1 (848/915 試行) で分散が 0.521、
  除くと 1.118。日ごとでは 10-27 (汚染 68.8%) 0.171 → 1.030、10-28 (70.6%) 0.291 → 1.715 (行き過ぎ)、10-31 (土) は除かなくても 0.956
- **解釈**: 11-02 の「V-a 分散 0.533」の保守性は、履歴に混ざった構成の変化でおおむね説明できる。第 4 段階の週は汚染が重い (V-a で履歴の
  約 46%) ので広がりも大きく、汚染の軽い 3 週では V-a の広がりは +0.132 に縮み、読みは線 (0.15) の手前で**不明**。機構は量の外れた窓の
  割合に比例して効いている (支持の線をまたぐのは強さの違い) と読めるが、3 週の V-a を「支持」と言い直しはしない (規則は動かさない)
- 除外した帰無は本番の帰無にできない: 第 4 段階の週の V-a で \|z\|≥3 が 1.10% (行き過ぎ)、10-28 は分散 1.715。1b の設計ノートどおり
- 3 週の V-a の分散 0.833 は平常の量で既に 11-02 以前の読み (0.83、10-22 (4)〜(7)) と一致。**保守性は週ごとの汚染の量で動く**

**1a: MDE の検算** (第 4 段階の週・variogram の帰無。名乗った 1 窓の MDE ちょうどを埋め込み、名目 80%)

| 腕 | 向き | 検出 (許容 ±2 SE) | 対照 | 到達不能 |
|---|---|---|---|---|
| V-b (1 s) | dip / spike | 86.4% / 82.2% (77.9〜82.1 / 77.7〜82.3) | 0.9% / 0.4% | 25 / 213 |
| H1-10s | dip / spike | 91.1% / 89.4% (77.4〜82.6) | 0.4% / 0.5% | 22 / 37 |
| V-a (60 s) | dip / spike | 93.5% / 89.5% (77.0〜83.0 / 76.6〜83.4) | 2.0% / 0.5% | 205 / 361 |

- 予告どおり、帰無が保守的な腕 (V-a・H1-10s) の検出は名乗りの 80% より上 (89〜94%)。**H-mix とは独立の 2 つ目の読み**で、同じ向きを指す
- 名乗りより 1.1 倍以上大きい変化が埋め込まれたビンは 77〜81% に落ちる (10 s・60 s の dip)。MDE は埋め込みの揺らぎの外側で名乗りどおり
- V-b の spike だけが許容の範囲内。dip は上に出る (薄い窓の厳密な裾の側)。対照 (V-a dip 2.0%) はやや高いが、1 窓の埋め込みの副作用の範囲

**決まったこと (user「この路線で進むしかないだろう」)**: 2 手目は H-mix 支持の側。量を独立した採点チャネルにする (C3)。
**率の側の帰無の変更は、10-22 (7) の「帰無の改良は打ち切り」に触れるので、設計を示してから着手する** (C4、状態: 提案)。
較正の常時監視 (`$F` の最初の読み手) は分岐に依らず進める (C5)。MDE の常設表示・ダッシュボードの reach 行は 1 手目のまま運用する。

## 2026-11-02 (4) — C3: 量を独立した採点チャネルにした。1 s 窓は較正が合い、10 s・60 s 窓は合わない

user「正当な順で進めてくれ」→ 台帳の順 (C1 → C3 → C5)。C1 は収集器が止まっていて閉じられない (C1 節の点検の結果)。C3 を実装・測定した。

**実装** (率の gate は 1 つも動かさない)
- `CurationOptions.volumeChannel` (opt-in) → `SnapshotPackage.volume` (`VolumeChannel`: `units` / `tiles` / `scores`)。窓の量 = `weightTotal` (疎化された参照は
  代表する事象数で数える。コピーを作らず既存の述語を使った)。物差しは unit ごとの参照窓の ln(量): 中心 = 中央値、尺度 = 1.4826·MAD、下限は Poisson の 1/√典型量、
  比較 SE に参照の有限性 (×√(1+1/m))。参照の窓が `MIN_VOLUME_REFERENCE_WINDOWS` (8) 未満は **盲目** で何も採点しない。ゲートは同じ `spikeZThreshold` の Šidák
  (family = 量で採点した窓)
- 頑健推定にした理由: 構成の変化のある流れの参照は、このチャネルが拾いたい窓そのものを含む。率の側で頑健な γ̂ を却下した (10-14 (4)(5)) のとは逆で、
  こちらは「量が普段の範囲か」が問いそのもの
- **測って足したもの**: MAD の尺度は参照の窓数が有限なので z が t 的になる。補正なしで合成の iid (参照 60 窓・観測 60 窓) の package 誤警報が 13.3%
  (設計 4.55%)。MAD の効率 0.37 から df = 0.37·(m−1) を出して t の裾を通す (`MAD_EFFICIENCY`) と、診断では 2.5〜7.8% に収まる
  (試験の iid は 600 試行で上限 8.5%)
- **観測区間に収まらない窓は採点しない** (`CurationContext.span`、`Comparator` が観測区間を渡す)。replay の [from, from+k·W] は末尾に事象 1 つの 1 ms 窓を作り、
  量を採点すると「大きく落ちた」と読んでしまう。dashboard.ts の `liveSpans` の注記と同じ窓
- 本番: ライブの `comparator` だけ `volumeChannel: true` (§A の `gateComparator` と Brain は読まない)。dashboard の snapshot 欄 (live / replay の両列) に破線の
  量タイル + 注記 (「stream の make-up、率の finding ではない」、盲目なら「盲目」と書く)
- 既定の出力は不変: curator の package は HEAD のビルドと **360 件 (3 帰無 × 窓スコア記録の有無 × MDE の有無 × 30 seed) でバイト一致**、
  `run-volume-report` の 10-19 の 1 日も出力が一致。有効時も率の側は 3 帰無で同一 (試験)。テストは 604 件 (+11)

**実データの較正** (`run-volume-channel-report`、variogram の率の側と同じ試行。探索・保留は使用済み。出力は `data/logs/volume-channel-*-20261102.txt`)

| 腕 | 窓 | 3 週 (10-01〜10-21): var z / \|z\|≥2 / \|z\|≥3 | package 発火 | 第 4 段階の週: var z / \|z\|≥2 | package 発火 |
|---|---|---|---|---|---|
| V-b | 1 s | 0.973 / 3.77% / 0.91% | 5.6% | 0.955 / 3.73% | 5.7% |
| H1-10s | 10 s | 1.388 / 8.94% / 1.54% | 14.4% | 1.610 / 9.88% | 24.1% |
| V-a | 60 s | 1.845 / 12.37% / 3.18% | 26.6% | 4.187 / 18.61% | 44.5% |

- **1 s 窓 (約 20 事象) は合う。10 s・60 s 窓は合わない** — 日別でも静かな日 (3 週の 10-10 土曜、V-a) で var z 1.26・\|z\|≥2 7.05% で、稀な出来事だけでは説明できない
  底上げ。原因の見立て: 窓あたりの量は時間依存の過程 (日周の勾配と構成の変化の混合) で、直前 1 時間の参照では静的な尺度が合わない。率の側が参照から離れるほど外れた
  (10-14 (4)) のと同じ形。未検証 (測っていない)
- 無標識の実データなので、発火には本物の構成の変化も入る (stage 3 の教訓)。「設計値との差」は出来事の数と物差しの誤差の合計
- **構成の変化の捕捉** (率の gate が構成の変化でだけ発火したエピソードのうち、量チャネルも同じエピソード中に発火した割合):
  V-a 73% (19/26)・10 s 48% (71/149)・1 s 8% (176/2232) / 第 4 段階の週は V-a 91%・10 s 87%・1 s 8%。**10-19 は V-a で 3/7 (43%)**、10 s で 3/5。
  台帳が期待した「7」には届かない。1 s 窓は 20 事象で量の振れの方が構成の変化より大きく、捕捉できない
- 量を変えない変化 (bot 比率の埋め込みは窓の事象数を変えない) は量チャネルに現れない — 構成上 (埋め込み = 事象の値の反転) 自明で、試験 (有効時も率は不変) が押さえる
- ライブの粗窓は参照が 3 窓 (`LIVE_REFERENCE_WINDOW_COUNT`) で **盲目**。実サーバ (RC 45 秒の SSE) で確認: 粗窓は盲目と表示、replay の細窓 × agent 別は参照 15 窓で
  4 agent とも盲目でなく、バースト中も量の誤警報なし (率の \`dip\` 10.0σ・6.4σ は従来どおり)。ブラウザでの描画は未確認 (ペイロードと DOM の配線まで)

**C3 が示したこと**
- H-mix の対処の前半 (量を別の問いにする) は機構として入った。ただし**量の物差しが 10 s・60 s で時間依存を持たない**ので、C4 (率の帰無から量の外れた窓を除く) が頼る
  「量の外れ」の判定を、このチャネルでそのまま置き換えると、除外が行き過ぎる側 (V-a の \|z\|≥2 が 12〜19%) に振れる。C4 の前に量の帯の物差しを時間依存にする
  必要がある → 台帳 C7 (提案)

## 2026-11-02 (5) — C5: `$F` の較正の常時監視 (`$F` の最初の読み手)

台帳の順 (C1 は収集の判断待ちで進まない) で C5。`$F` は作られ・採点され・表示されるが、その区間が約束を守っているかを誰も読まなかった
(2026-08-25 の `aggFuncUnscored` と同じ「印はあるが読み手がいない」形)。

**実装** (`forecast-monitor.ts`、予見・採点・判定のどれも動かさない)
- `ForecastMonitor` が view ごとに、予見の目標窓が全部確定した起点を **1 分に 1 つ** (`MONITOR_ORIGIN_EVERY_MS`、窓の整数倍に切り上げ) 採点して記録に溜める。
  窓要約は 1 時間しか残らない (`HISTORY_WINDOW_MS`) ので、昨日の予見は再現できない = 再計算でなく蓄積でないと 24 時間は読めない。記録は
  メモリのみ (再起動で全 span が blind に戻る = 空の記録の正直な読み)。lens / 宣言が変わったら記録を捨てる (違う宣言の予見を混ぜない)
- `readCalibration` (純関数): span (1 時間・24 時間、目標窓の終わりで区切る) × 地平ごとに z の平均・分散・|z|≥2/3 の率・区間の被覆率。
  **状態は通常の量の窓だけで読む** (`ORDINARY_VOLUME_BAND`、構成の変化では全ての予見が外れる = 分散 1.4〜2.1 (2026-10-22 (8)) で、それは量チャネルの finding であって
  物差しの失敗ではない)。全窓の数字は `all` で併記。`ORDINARY_VOLUME` (ハーネス) はこの定義の別名にして 1 箇所にした
- 状態と閾値 (根拠は実測の記録値):
  | 状態 | 条件 | 意味 |
  |---|---|---|
  | blind (盲目) | 通常の量の目標窓 < 30 | 「健全」ではない。足りない |
  | overconfident (過敏) | var z − 2SE > 1 | 区間が狭すぎ、予見が言い過ぎ |
  | conservative (保守的) | var z + 2SE < 0.7 | 区間が広すぎ (実測の基準 0.85 を有意に下回る) |
  | healthy (健全) | それ以外 | |
  SE = √(2/(n−1)) (n 個の分散の標本誤差)。近接する窓は相関するので SE は狭めに出る = **overconfident の方が信頼できる判定**。n = 60 で 1.5 以上が過敏、
  0.7 未満・1.3 は健全。span の状態は地平のうち最悪 (blind は全地平が blind のとき)
- 本番: `index.ts` の tick で `update` (失敗は 1 度だけ警告し tick を巻き込まない)、`GET /forecast` の `calibration` 欄、dashboard の Forecast パネルに
  「calibration — 1 h: … · 24 h: …」(状態ごとに色、blind は「通常の量の窓がここまで n」)。テストは 616 件 (+12)

**実サーバでの確認 (RC 無し・約 4 分)**: 起動直後は全 span が blind で readings 空。約 3 分後、fine view に 3 地平 × 数窓が溜まり (地平 1: 通常の量 4 窓・全 8 窓)、
全て blind (30 窓未満)。coarse は最長地平が 5 分先なのでまだ空。**blind → healthy / overconfident の遷移は実サーバでは見ていない** (30 窓 = fine で約 30 分〜、
coarse で約 30 分+5 分かかる)。状態の遷移は合成の試験で押さえた。fine view の窓は約 50 事象で、通常の量の帯 (0.8〜1.25) は Poisson の揺れだけで窓の約 2 割を外す
(全 8 窓のうち通常 4 窓) = fine は blind が長引く。

## 2026-11-02 (6) — 収集の再開と次の保留期間 (第 5 段階) の封印

**収集の再開** (user「C6 は再開して問題ない」): 点検 (C1) で収集器が 11-02 18:39 JST から止まり、タスクが Disabled だったのを見つけた (誰がいつ止めたかは不明)。
20:52 JST にタスクを Enable して起動 (PID 21888)。遡り取得で追いつき (最新の事象が実時間から 2〜3 秒遅れ)、`2026-11-02.jsonl` の ts は 11-01T23:59:59Z から
連続 (5 秒超の穴なし)、`gaps.jsonl` は 80 件のまま。停止の 2 時間強は EventStreams の保持範囲内で埋まった。C1 を閉じた。

**第 5 段階の保留期間を封印** (user「1 の日付の決定を、推奨通りで良い」): **2026-11-09〜11-15** (月〜日の 1 週間)。`HOLDOUTS` に未使用として登録し、
レポート (`explorationRangeRefusal`) は範囲がこの週に触れる読みを拒否する (実機で `--from 2026-11-08 --to 2026-11-09` が拒否されることを確認)。試験 +2 (618 件)。
- なぜ今か: 第 1〜4 段階の保留は全て使用済みで、確認に使える未使用の期間がなかった。C4 (率の帰無から量の外れた窓を除く)・C7 (量の物差しを時間依存に) は帰無・
  物差しの変更で、変更後の確認には「変更を決めた後に生まれたデータ」が要る。封印は読む前にしか入れられない (後からは封印できない) ので、設計の前に入れた
- 前提: その前の 11-02〜11-08 は探索データ。C7 → C4 の設計と探索での確認をこの 1 週間で済ませ、11-16 以降に 1 回だけ集計する
- **何を主張するかは、この週の前に設計と一緒に事前登録する** (封印したのは期間だけ。主張・判定規則・成功/失敗の線は C7 / C4 の設計で固定する。
  これまでの教訓: 規則の検出力分析なし・曜日交絡・設計値ちょうどでも支持 72.5% だった 10-22 (4)〜(7))
- 保持期限は未決のまま (C6): 急がない (空き 223 GB、1 日 70〜240 MB)

## 2026-11-02 (7) — C7 の下調べ: 量の z の外れは「時間依存」より「裾の重さ」が主で、目標を var z にするのは誤り

user「C7 は簡単なのか？ 問題なければ進めてくれ」。簡単ではない (率の側の半変動図は古典推定量で、構成の変化の窓が履歴に混ざると膨らむ = H-mix と同じ。量チャネルが頑健であることと衝突する)。
設計の前に、2026-11-02 (4) の見立て「量の物差しが時間依存を持たないから外れる」を探索日 (10-22〜24、3 日、使用済みの週ではない) で確かめた。
スクリプトは使い捨て (scratchpad)。量チャネルと同じ中心・尺度 (ln 量の中央値・1.4826·MAD・Poisson 下限) の z を、観測窓の位置 (参照の終わりからの距離、5 区分) で分けた。

| 窓 | 位置 | 窓数 | var z | 中央値 |z| (正規 0.674) | |z|≥1.5 (正規 13.4%) | |z|≥3 (正規 0.27%) |
|---|---|---|---|---|---|---|
| 60 s (参照 60 窓) | 0 (参照に最も近い) | 4,680 | 1.95 | 0.766 | 19.9% | 3.2% |
| 60 s | 4 (最も遠い) | 4,680 | 2.68 | 0.932 | 28.7% | 6.1% |
| 10 s (参照 30 窓) | 0 | 25,710 | 2.34 | 0.735 | 19.5% | 3.5% |
| 10 s | 4 | 25,710 | 2.66 | 0.820 | 24.2% | 4.8% |

- **本体 (中央値 |z|) の尺度の過小は小さい**: 60 s で参照に最も近い窓が 1.14 倍 (0.766/0.674)・最も遠い窓が 1.38 倍、10 s で 1.09 倍 → 1.22 倍。距離とともに増える分
  (時間依存) は 60 s で +0.24、10 s で +0.13 の尺度比にすぎない
- **var z と |z|≥2 の大きな超過は裾の重さが主**: 参照に最も近い窓でも |z|≥3 が正規の 12〜13 倍 (3.2〜3.5%)。時間依存の帰無はこれを直せない。裾は
  (a) 本物の構成の変化 (bot の一括作業の開始・停止) と (b) 量そのものの重い裾の合計で、無標識のデータでは分けられない
- 窓の位置を変える予測子の比較: 参照の直近 4 分の 1 の中央値は全体の中央値と同等、Theil–Sen の直線を外挿するとかえって悪い (var z 3.9〜4.3)。傾きの外挿は不安定
- **含意**: C7 の目標を「var z を 1 に近づける」にするのは誤り。量チャネルは外れ値を拾う道具なので、本体の較正 (中央値 |z| が正規に合う) を目標にし、裾は出来事として読む
  (被覆の主張は「裾の率は設計値に合う」ではなく「本体が合い、構成の変化を拾う」)。必要なのは尺度を距離の関数で拡大する小さな補正で、全体の半変動図ではない
- 1 時間しか残らない窓要約 (60 s で 60 窓) では、率の側のように長いラグの半変動図を作れない。尺度の拡大を実データの定数で置くと探索データへの調整になるので、
  確認は封印した 11-09〜11-15 の週で 1 回行う (この週の前に主張・判定規則を固定する)

## 2026-11-02 (8) — C7 の見直し: 下調べの数字は「物差しの誤り」の証拠にならない (C7 は保留、C4 は C7 待ちから外すことを提案)

user「C7 をみてくれ、問題があったようだ」→「無駄な実装は避けたい、記録とアドバイスを残してくれ」。**コード変更なし**。
根拠は main の `scoreVolume` の読みと、合成のシミュレーション (scratchpad の使い捨て、コミットしない) だけ。実データは手元にしかないので、実データでの再試算はしていない。

**結論** — (7) の下調べが「本体の尺度の過小、距離とともに増える」と読んだ数字は、**物差しが正しく、構成の変化 (一括作業の開始・停止) だけがある流れ**で
ほぼそのまま出る。物差しの時間依存の証拠にはならず、距離で SE を拡大する補正は、量チャネルの目的である構成の変化の捕捉を半分以下にする。
判断待ちの 2 点 (本体の較正に絞る / 探索で定数を置き封印週で確認する) は、どちらも今の形では採らないことを勧める。

**1. 出来事だけで (7) の表が出る** — 模型: ln 量 = 本体 N(0, 1) + 水準。水準は窓ごとに確率 r で切り替わる (0 → ±(1〜3)σ の一括作業、またはその停止で 0 に戻る)。
物差しは `scoreVolume` と同じ (参照 m 窓の ln 量の中央値・1.4826·MAD・×√(1+1/m)、Poisson の下限は効かない設定)。観測 m 窓を (7) と同じく 5 区分、6000 試行。

| 窓 | | 位置 0 (参照に最も近い): 中央値 \|z\| の比 / \|z\|≥1.5 / \|z\|≥3 | 位置 4 (最も遠い) |
|---|---|---|---|
| 60 s (m = 60) | (7) の実データ | 1.14 / 19.9% / 3.2% | 1.38 / 28.7% / 6.1% |
| | **物差しは正しく出来事だけ (r = 0.01)** | 1.12 / 19.2% / 2.0% | 1.36 / 28.7% / 5.5% |
| | 同 (r = 0.004) | 1.06 / 16.7% / 1.3% | 1.18 / 22.2% / 3.5% |
| 10 s (m = 30) | (7) の実データ | 1.09 / 19.5% / 3.5% | 1.22 / 24.2% / 4.8% |
| | **物差しは正しく出来事だけ (r = 0.01)** | 1.08 / 18.1% / 2.0% | 1.23 / 24.7% / 4.5% |

- 距離とともに増えるのは、参照の後に一括作業が始まっている確率が距離とともに上がるから。(7) の「時間依存の分」(60 s で +0.24、10 s で +0.13) と同じ大きさが出来事だけで出る
- r = 0.01 は 60 s 窓で約 1.7 時間に 1 回の切り替わりで、10-22 (4) の「1〜2 時間の出来事」と同じ桁。var z と |z|≥3 は実データの方が重い (実データの裾はもっと重い) が、
  (7) が補正の根拠にした中央値 |z| と |z|≥1.5 はほぼ一致する

**2. 距離で SE を拡大した場合の代償** — 量チャネル自身の gate (df = 0.37·(m−1) の t の裾・Šidák)、参照に出来事のない試行、r = 0.01。拡大の係数は (7) の補正案どおり
「出来事だけの流れで測った中央値 |z| の比」を位置ごとに当てた。

| 窓 | 構成の変化の捕捉 (今 → 拡大) | 静かな試行の package 誤警報 (今 → 拡大、設計 4.55%) |
|---|---|---|
| 60 s | 48.5% → **15.7%** | 3.0% → 0.4% |
| 10 s | 30.9% → **15.5%** | 2.3% → 0.9% |

今の物差しはこの流れで既に較正が合っている (静かな試行で設計値の内側)。拡大すると捕捉が半分以下になり、保守的すぎる側に倒れる。

**3. (7) が比べた基準線** — 生の z を N(0, 1) と比べていた。尺度を参照の MAD から推定するので、帰無が正しくても生の z は t 的になる (中心も中央値で、その揺れも乗る)。
iid の帰無で、m = 60 なら var 1.07・|z|≥3 0.56%、m = 30 なら var 1.14・|z|≥3 0.98% (中央値 |z| は 0.674 で正規と同じ)。「|z|≥3 が正規の 12〜13 倍」は 2〜3.6 倍ほど誇張。
C3 の較正表 (2026-11-02 (4)) は t の裾を通した `gateZ` で集計していて、こちらは正しい。

**4. 分けられないこと** — 分位点の広がり方 (出来事は上の分位点だけ、尺度の誤りは全分位点を同じ倍率で広げる、という見分け方) も試したが弱い。一括作業は長く続くので、
遠い位置では試行の約 4 割で水準がずれ、出来事も分位点をほぼ均等に広げる (位置 4 で q25〜q90 が 1.34〜1.47 倍。拡散・日周的な傾き 1.10〜1.11 倍、尺度 1.3 倍の誤り 1.29 倍一定)。
1 時点の |z| の分布では、出来事と物差しの誤りは分けられない。言えるのは「(7) の数字は時間依存の証拠にならない」までで、「実データに時間依存はない」ではない
(日周のなめらかな変化はありうる)。

**アドバイス (判断は user)**
- **判断待ち 1「本体 (中央値 |z|) の較正に絞る」→ 採らない。** 中央値 |z| も世界の出来事の数で動く (物差しを変えずに r を 0.004 → 0.01 にすると、近い窓の比 1.06 → 1.12、
  遠い窓 1.18 → 1.36)。封印週の合否が、その週の一括作業の回数で決まる。主張 V (10-22 (4)) と同じ失敗の弱い形
- **判断待ち 2「探索で定数を置き、封印週で確認」→ 採らない。** 定数は探索日の出来事の頻度を写す。**封印週 (11-09〜11-15) は C7 に使わない**
- **C7 は保留。新しい物差しは作らない。** 量チャネルは今の物差しのまま「構成の変化の検出器」として運用し、評価は実データの z の分散ではなく
  捕捉率 (C3 のレポートが既に出す) で読む。量の段差を埋め込む検出力の測定は、必要になってから
- **時間依存を直すなら、先に「何を出来事と呼ばないか」を決める (設計判断で、統計の推定ではない)。** 候補: 時間単位のなめらかな変化 (日周) だけを平常とし、
  量の日周の形を前の日々から作る参照 (F1 の量版) を探索日で試す。率では F1 は効かなかった (10-14 (11)) が、量の日周はより規則的かもしれない。
  本番は窓要約を 1 時間しか持たないので 1 日分の日周の形を別に持つ実装が要る — **効くとハーネスで分かってから**
- **C4 は C7 待ちから外す。** 除外の判定は 1b の「参照の中央値に対する量の帯」(`historyMixReading` で使ったもの) で作れる。設計には行き過ぎの上限
  (参照が一括作業の中にある試行の扱い、第 4 段階の週の V-a で |z|≥3 1.10%・10-28 で var z 1.715) を含める。封印週を使うなら C4 の方
- 2026-11-02 (4) の「量の帰無は時間依存を持たない (から 10 s・60 s で外れる)」は未検証の見立てのまま。外れの少なくとも一部は出来事で説明できる

## 2026-11-02 (9) — C4 の設計のための測定: 履歴の除外は「履歴全体の中央値が基準」なら行き過ぎず、検出力の伸びは小さい

user「continue」(C7 保留の後)。C4 (率の帰無の履歴から量の外れた窓を除く) の設計に要る測定。1b の診断器 (curator は触らない) に「量の外れ」の読みを 2 つ足した:
`clean: "history"` (その試行の履歴全体の中央値に対する量の帯 [0.8, 1.25]) と `clean: "centered"` (前後 ±1 区間の窓の中央値に対する量の帯、`centeredVolumeRatios`)。
既存の `reference` / `trailing` の出力は変えていない (試験 619 件、+1)。第 4 段階の週・3 週 (探索)、variogram の帰無、履歴 24 区間 (ハーネスの設定)。出力は `data/logs/history-mix-c4-*-20261102.txt`。

平常の量の窓の gate z (var z / |z|≥3) と、−0.1 を 1 窓に埋め込んだ検出:

| 週・腕 | 履歴そのまま | reference (1b) | trailing | **history** (除いた割合) | centered (除いた割合) |
|---|---|---|---|---|---|
| 第 4 段階の週・V-a | 0.533 / 0.13% / 3.5% | 1.101 / **1.10%** / 12.1% | 0.705 / 0.32% / 5.7% | **1.094 / 0.92% / 10.8%** (32.6%) | 0.673 / 0.24% / 5.5% (6.6%) |
| 第 4 段階の週・10 s | 0.655 / 0.21% / 5.0% | 1.031 / 0.57% / 12.1% | 0.953 / 0.55% / 10.8% | **1.063 / 0.78% / 12.6%** (15.9%) | 0.942 / 0.52% / 11.3% (8.8%) |
| 3 週・V-a | 0.833 / 0.24% / 4.7% | 0.965 / 0.42% / 6.3% | 0.968 / 0.49% / 7.0% | **0.975 / 0.39% / 5.9%** (28.1%) | 0.980 / 0.49% / 7.1% (11.9%) |
| 3 週・10 s | 0.807 / 0.18% / 6.1% | 0.986 / 0.39% / 9.4% | 0.974 / 0.39% / 9.2% | **0.996 / 0.43% / 9.4%** (25.1%) | 0.977 / 0.39% / 9.3% (18.1%) |

- **history が最もまとまっている**: 4 つの条件すべてで var z が 1.0〜1.09 に戻る。1b の reference は第 4 段階の週・V-a で |z|≥3 が 1.10% の行き過ぎだったのが、
  history では 0.92% (行き過ぎの線 0.8% をわずかに越える)。10 s は 0.78% で線の内側。参照が一括作業の中にあっても、履歴全体の中央値が基準なので残りの履歴が「低い」とは読まれない
- **centered は長い一括作業を取りこぼす**: 第 4 段階の週・V-a で除くのが 6.6% しかなく var z は 0.673 (trailing の 0.705 と同じ)。一括作業が区間 (60 分) より長いと内側が「普通」に見える。
  10 s 窓と 3 週では history と同等
- **検出力の伸びは小さい**: −0.1 の 1 窓の検出は 3.5〜6.1% → 5.9〜12.6% にとどまる。得るのは主に**較正** (保守的すぎる帰無が 1.0 に戻る) で、小さな変化の検出ではない
- 履歴の 15〜33% を除く。ハーネスの履歴は 24 区間 (V-a で 24 時間) だが、窓要約は 1 時間しか残らない (本番の履歴は 60 s 窓で 60 窓)。1 時間の履歴の中央値で同じに動くかは測っていない。
  また本番のライブの比較行は独立の帰無で、variogram は本番では opt-in (2b) — C4 の本番での効き先は variogram を使う replay / opt-in の比較行

**C4 の設計案** (承認待ち。curator は変えない — 除外は `Comparator` が履歴を渡す前に行う)
- 規則: 履歴の窓のうち、履歴全体の中央値に対する量の帯 [0.8, 1.25] の外を除いて γ̂ を作る。`$Q[compare]` に `history_clean: "median"` (省略時は除かない = 既定の出力は不変) で宣言し、
  package が `comparison.history` に除いた窓数を名乗る
- 行き過ぎの上限: 除く割合が大きいとき (履歴の中央値自体が信用できない) は履歴をそのまま使い、そう名乗る。**この割合は未決** — 試行ごとの分布を見て、封印週の前に固定する
  (第 4 段階の週の平均は V-a で 32.6%)
- 封印週 (11-09〜11-15) で確認する主張 (案): 平常の量の窓の gate z が V-a・10 s の両腕で var z ∈ [0.8, 1.25] かつ |z|≥3 ≤ 0.8%、履歴そのままの数字を併記、−0.1 の検出が履歴そのままを下回らない。
  許容は探索日の 7 日ブートストラップ (run-volume-report と同じ作り) で置き、規則の検出力分析を事前に行う (10-22 (4) の失敗の繰り返しを避ける)
- 懸念: 探索の第 4 段階の週・V-a (|z|≥3 0.92%) に今の主張を当てると落ちる。行き過ぎの上限の置き方で変わるので、封印週の前に探索で確かめる
- 却下の選択肢もある: 得るのは較正で検出力ではなく、本番では variogram 以外に効かない。小さな変化は 30 s 窓などレンズで扱う道 (11-02 (2) 次の 3 手の 2) もある

## 2026-11-02 (10) — C4 の実装 (opt-in) と、出荷する形での測定

user「do continue」(C4 の設計案への続行)。**実装は opt-in で既定の出力は不変**。除く割合の上限を測って 0.5 に固定し、出荷する形で測り直した。封印週の主張・許容は承認待ち。

**実装** (curator は変えていない — 除外は `Comparator` が履歴を渡す前に行う)
- `$Q[compare]` の `history_clean: "median"` (`history_ms` が要る = variogram のとき。省略 = 履歴そのまま)。書込時に検証 (履歴なしの宣言・未知の値は RangeError)。`/control/compare?history_clean=median|none`
- `cleanHistoryByMedian` (comparison.ts): 履歴の窓のうち、**系列自身の中央値**に対する量 (`weightTotal` = 疎化された窓は代表する事象数) が [0.8, 1.25] の外を除く。
  グループ付きレンズは各グループをそれぞれの中央値で。除く割合が **0.5 を超える系列は除かずに使い**、package が `comparison.history.cleaned` に `{ rule, kept, removed, declined? }` を名乗る。
  診断器 (`clean: "history"`) も同じ関数を呼ぶ = 測ったものと出荷するものが同一
- 既定の出力は不変: curator の package は HEAD のビルドと 360 件でバイト一致 (3 帰無 × 窓スコア × MDE)。テスト 624 件 (+5)
- 本番の効き先: variogram を使う比較行 (replay / opt-in)。ライブ行は独立の帰無のままで変わらない。ハーネスの履歴は 24 区間だが本番の窓要約は 1 時間 — 1 時間の履歴での効きは未測定

**上限 0.5 の根拠** (履歴の汚染割合を細かい帯で見た。`--fine-bins`)
- 3 週: V-a は汚染 0.5 以下のみで、全ての帯で除いた後の var z が 0.92〜1.04。10 s は 0.5 を超える試行が少数 (36/3020) で 0.80〜1.06
- 第 4 段階の週: 0.5 以下は 1.0〜1.3 (V-a の 0.3〜0.5 帯が 1.30・1.26 で |z|≥3 1.6・1.1% とやや行き過ぎ)、**0.5 を超える帯は不安定** (V-a 0.5〜0.6 で 0.613、0.6 超で |z|≥3 2.33%)。
  0.5 = 履歴の中央値自体が普通でない。0.3 にすると V-a の 3 週の 4 割の試行が除かれず、保守的な帰無のままになるので採らない

**出荷する形 (上限 0.5) での測定** (平常の量の窓の var z / |z|≥3、−0.1 の 1 窓の検出)

| 腕・期間 | 履歴そのまま | 上限つきで除く (除いた割合) |
|---|---|---|
| V-a・第 4 段階の週 | 0.533 / 0.13% / 3.5% | **1.012 / 0.77% / 9.5%** (22.4%) |
| 10 s・第 4 段階の週 | 0.655 / 0.21% / 5.0% | **1.043 / 0.75% / 12.5%** (12.6%) |
| V-a・3 週 | 0.833 / 0.24% / 4.7% | 0.975 / 0.39% / 5.9% (28.1%) |
| 10 s・3 週 | 0.807 / 0.18% / 6.1% | 0.993 / 0.43% / 9.4% (24.4%) |

- 4 つの週 (3 週を 7 日ずつ 3 つ + 第 4 段階の週) の週別: 除いた後の var z は **0.907〜1.043**・|z|≥3 は **0.24〜0.77%** (履歴そのままは 0.53〜0.87)。行き過ぎの線 (var > 1.25、|z|≥3 > 0.8%) の内側だが、
  |z|≥3 は最悪の週 (0.77%) が線の手前 0.03 pt
- 得るのは較正で、検出力の伸びは小さい (−0.1 の 1 窓: 3.5〜6.1% → 5.9〜12.5%)。対照 (埋め込みなし) は 0.5〜1.9% で履歴そのままと同等

**封印週 (11-09〜11-15) の主張の案 — 承認待ち** (許容は上の 4 週の広がりから置いた。規則の検出力分析はまだ)
- 腕 V-a・10 s のそれぞれで、平常の量の窓の gate z が var z ∈ [0.8, 1.25] かつ |z|≥3 ≤ 0.8%、履歴そのままの数字を併記、−0.1 の検出が履歴そのままを下回らない
- 注意: |z|≥3 の線は探索の最悪の週 (0.77%) とほぼ同じで、4 週の平均 (約 0.45%) と標準偏差 (約 0.2 pt) から見て、**この線は偶然だけで落ちる確率が 1 割前後ある**。
  線を 1.0% に上げるか、通過を var z だけで判定して |z|≥3 を併記に回すかを承認時に決める。検出力分析 (日のブートストラップ) は線が決まってから行う

## 2026-11-02 (11) — 第 5 段階 (封印週 2026-11-09〜11-15) の主張を固定 (事前登録)

user「推奨通りで良い」: 通過は平常の量の分散だけで判定し、|z|≥3 は併記する。封印週を読む前に、主張・判定規則・許容を固定する。C4 はこれで閉じ、封印週の集計は C8 に切り出した。

**主張 H-clean** — variogram の帰無 (履歴 24 区間、`history_clean: "median"`・除く割合の上限 0.5) が、平常の量の窓で較正される。腕 V-a (60 s 窓・60 分) と 10 s (10 s 窓・300 s) のそれぞれ。
読みは `run-history-mix-report --clean history --max-removed 0.5` (診断器 `runHistoryMixCalibration`、出荷する `cleanHistoryByMedian` を呼ぶ) と同じ試行・同じ平常の量の帯 [0.8, 1.25]。

| 判定 | 規則 |
|---|---|
| **支持** | 両腕で、除いた後の平常の量の gate z の分散が [0.8, 1.25]、かつ −0.1 の 1 窓の検出が履歴そのままを下回らない |
| **棄却** | どちらかの腕で、除いた後の分散が 0.7 未満または 1.4 超 |
| **保留** | それ以外 (0.7〜0.8、1.25〜1.4、または検出が下回る) |
| **判定なし** | 収集の欠落で盲目になった試行が 20% 超 |

- **併記し判定しないもの**: |z|≥2・|z|≥3、履歴そのままの数字、日別、汚染の帯別、除かなかった (declined) 系列の割合。**|z|≥3 は判定に使わない** — 稀な事象の率で週ごとの揺れが大きく、
  探索の分布で 0.8% の線は V-a で 10.8% が偶然で落ちる (10 s は 2.6%)
- **許容の根拠** (探索 4 週・28 日、上限つき): 週の var z は V-a 0.907〜1.033・10 s 0.948〜1.043。日のブートストラップ (28 日から 7 日を復元抽出、2 万回) の 95% は
  V-a 0.859〜1.103・10 s 0.946〜1.056。**帯 [0.8, 1.25] を外す確率は V-a 0.1%・10 s 0.0%** (偶然で落ちない)。棄却の線 0.7 / 1.4 は履歴そのままの重い週 (0.53) を除き、探索の広がりから十分離れる
- **分散の帯だけでは「除いたから通った」とは言えない** (規則の検出力の限界): 履歴そのままでも、軽い週は 0.77〜0.87 で帯の近くに入る (3 週の週別 V-a 0.866・0.846・0.769、10 s 0.806・0.809・0.796)。
  この主張は「除いた帰無が較正される」であって、履歴そのままに対する優位ではない。優位は検出が下回らないこと (非劣性) と、併記する履歴そのままとの差で読む。
  探索では除くと分散が +0.12〜+0.48 広がった (重い週ほど大きい)
- 封印週が重い週なら履歴そのままは 0.5 台で帯を外れ、除いた後が帯に入れば、優位も読める。軽い週なら非劣性までしか言えない

## 2026-11-02 (12) — C8 の準備: 判定関数・入口・予行運転 (封印週は読んでいない)

user「continue」。封印週 (11-09〜11-15) の単一の集計 (C8) を、読む前に準備した。**封印週のデータには触れていない。**

- `stage5Verdict` (real-data-harness.ts): (11) の規則どおり。両腕の除いた後の平常の量の var z が [0.8, 1.25] かつ −0.1 の検出が履歴そのままを下回らなければ SUPPORTED
  (履歴そのままも帯の中なら「優位は主張しない」と添える)、どちらかの腕が 0.7 未満か 1.4 超なら REJECTED、それ以外 HELD、盲目の試行が 20% 超・試行なし・埋め込みなしは NO VERDICT。
  \|z\|≥3 は併記するだけで判定に使わない (試験で、10% の裾でも判定が変わらないことを押さえた)
- `stage5HoldoutRefusal`: `--holdout` は封印週の範囲そのものだけ、**2026-11-16 より前は拒否**、`HOLDOUTS` の stage 5 に `spentOn` が入った後は拒否 (1 回きり)
- `run-history-mix-report --holdout --from 2026-11-09 --to 2026-11-15`: 事前登録の規則 (除外 history・上限 0.5・両腕) だけを走らせ、他のオプションを拒否し、最後に `STAGE 5 VERDICT` を出す。
  実機で、早すぎる実行・範囲違い・封印週に触れる探索・`--holdout` と `--rehearse` の併用・規則を変えるオプションの全てが拒否されることを確認した
- **`--rehearse`**: 同じ規則・同じ出力・同じ判定を探索日で走らせる予行運転 (出力に「REHEARSAL」と入る。封印週に触れる範囲は拒否)。第 4 段階の週で走らせると、判定は
  **SUPPORTED** (V-a: var 1.012 / 履歴そのまま 0.533、検出 43/453 対 16、10 s: 1.043 / 0.655、118/944 対 47)。(10) の測定と数字が一致し、本番の経路が通ることの確認。
  出力は `data/logs/stage5-rehearsal-stage4week-20261102.txt`
- 試験 630 件 (+6)。残りは 2026-11-16 以降の 1 回の集計と、その後の `spentOn` の記入 (C8 の完了条件 2・3)

## 2026-11-06 — C6: 日別 gz の保持期限 (user「案通りでやってくれて良い」)

収集器の点検 (11-06) は異常なし: PID 21888 が 11-02 から稼働、gaps.jsonl は 80 件のまま、11-03〜11-06 は時刻順で 5 秒超の穴なし、空き 218 GiB。封印週のデータには触れていない。

- 規則: 空きが 100 GiB を切ったときだけ、古い日の gz から、120 GiB になるまで消す (毎日走らないよう目標を線より上に置いた)。
  消さないもの: 直近 14 日、全ての保留の週 (使用済みは判定の記録、未使用は 11-16 以降の 1 回の読みの材料) と、レポートが読む前 2 日・後 2 日の幅、完了した日別 gz 以外 (当日の生ファイル・gaps.jsonl・collector-state.json)
- **気づいた罠**: ハーネスは範囲内の日別ファイルが無いと「事象ゼロ」として読み、穴にも盲目にもならない。削除した日が静穏と読まれるので、
  削除は先に `pruned.jsonl` へ記録し (途中で落ちても「記録はあるがファイルも残る」側に倒れる)、`loadWikiDir` がその日に触れる範囲 (後 2 日の遅着分を含む) を拒否する
- 収集器の常駐には組み込まない (記録だけをする役を保つ)。ディスクを点検するときに `node dist/run-wiki-retention.js` で見て、必要なら `--apply`。試験 637 件 (+7)

## 2026-11-10 — 監査: 検証した構成を本番は動かせない。提案 C9〜C15 を起票 (実装なし)

user「直近で苦しんでいる課題について監査をし提案をして欲しい」→「実装はしなくて良いから起票をしてくれ」。記録とコードを読み直した。封印週の値は読んでいない (時刻と事象 ID だけ)。

**収集器の点検 (11-10) と、11-09 の報告の訂正**
- OS が 11-09 00:07 JST に再起動し、収集器はタスクで自動起動した (PID 15168)。**ただし起動後、約 16.5 時間つながらなかった** (ログの統計行から推定して 00:07〜16:40 JST 頃 = 11-08T15:07Z〜11-09T07:40Z、`connection error: fetch failed` が続いた)。
  封印週の最初の約 7.7 時間にあたる。再接続後の遡り取得で埋まり、11-08〜11-10 のファイルを時刻順に並べて 5 秒超の穴は 0、`gaps.jsonl` は 80 件のまま、`openGaps` は空、再起動をまたぐ重複は 1 件。
  11-09 の時点の点検は「穴なし」とだけ報告し、この不通を見落としていた。穴にならなかったのは EventStreams 側の保持のおかげで、不通に気づく仕組みはない
- 遡り取得の事象は到着日のファイルに入る: `2026-11-09.jsonl.gz` に ts が 11-08 の事象が 1,335,101 件ある (10-22 の件と同じ形。`loadWikiDir` は対応済み)
- `2026-11-08.jsonl` が gz 化されずに残っている。起動時の掃除は「今日 (UTC) より前」だけを gz 化し、再起動後の最初の書き込みには前の日のファイルが無いので、次の再起動まで残る。ハーネスは生ファイルを読めるので害はない

**監査で分かったこと**
1. **検証した構成と本番の構成が別物** (コードで確認)。第 5 段階の腕は履歴 24 区間 (V-a で 24 時間、10 s 腕で 2 時間。`run-history-mix-report.ts` の `historyMs: 24 * arm.span`)。本番の窓要約は 1 時間が上限で
   (`index.ts` の `HISTORY_WINDOW_MS`)、書込ゲートがそれ以上を拒否する。ライブの比較行は independent のまま。ハーネスは curator を直接呼び、`Comparator`・`WindowHistory`・`RetentionBuffer` を通らない。
   実データは本番の配線を一度も流れていない。封印週で SUPPORTED が出ても、出荷されている構成については何も言えない。(10) の「1 時間の履歴での効きは未測定」は注記どまりだった
2. **第 5 段階の判定は情報量が小さい**。探索の 4 週は全部が帯の中で、偶然で外れる確率は 0.1% ((11))。(9) で約束した「規則の検出力分析」は、(11) では偶然で落ちる確率だけになり、何が起きていれば落ちるのかは示されていない。
   読み (測っていない): 平常の量の履歴で推定し平常の量の窓で評価するので分散は 1 付近に戻りやすく、除くと帰無が狭まるので検出の非劣性もほぼ自動で通る
3. **真値がない**。「構成の変化の捕捉 73〜91%」(C3) は、同じ量 (窓の事象数) を帯と z の 2 通りで読んだ一致率で、独立した正解ではない (捕捉の母数は「発火した窓が全部量の外れ」の出来事、捕捉は量チャネルの発火)。
   記録 (v1) には user が無く、一括作業を別の信号で印付けできない。第 3 段階の棄却も C7 の保留も、「出来事か、物差しの誤りか」を決める材料がないことから来ている
4. **検出力は弱いまま**。除いた後でも −0.1 の 1 窓の検出は 6〜12.5%、60 s 窓の 0.2 は 25〜54% (11-02)。C4 で得たのは較正で、検出ではない
5. **対象ドメインから離れている**。約 6 週間を Wikimedia の bot 比率に使い、その成果 (variogram・history_clean・量チャネル・予見) は全部 opt-in で、ライブは iid の模擬の流れ。量チャネルも `ForecastMonitor` もライブでは盲目のまま
6. **運用**: 上の不通。集計の入口 (`stage5HoldoutRefusal`) は日付しか見ないので、週末に同じことが起き、遡り取得が終わる前に集計すると、穴として記録されないまま後ろが欠けた読みになる (第 3 段階の 63.7 h/72 h と同じ形)

**起票 (台帳、どれも実装していない)**: C9 集計の前検査・C10 C4 を 1 時間の履歴で測る・C11 履歴の上限を窓数で (C10 の後)・C12 実データを本番の配線に流す再生口・C13 真値つきの埋め込み・
C14 各判定で何を変えるかを読む前に書く・C15 C8 の後の検証の場 (C8 の後)。C9 と C14 は 11-16 の集計の前に要る。勧めた順は C9・C10・C14 を先に、待ち時間に C12・C13

## 2026-11-12 — C14: 第 5 段階の各判定で何を変えるか (封印週を読む前、C10 の結果を見る前に固定)

user「c14 & 9 をやろう」。規則・判定・許容 (`STAGE5_RULE`、2026-11-02 (11)) は変えない。ここに書くのは、**判定が出たあとの扱い**だけ。封印週のデータにも C10 の結果にも触れていない。

**先に認めること: どの判定でも、本番の振る舞いは変わらない。** `history_clean` は `$Q[compare]` の opt-in で、ライブの比較行は independent のまま、variogram は本番では履歴 1 時間の上限の中でしか宣言できない
(`index.ts` の `HISTORY_WINDOW_MS`)。第 5 段階は 24 区間の履歴 (V-a で 24 時間) の構成で測るので、出荷されている構成については何も言えない (2026-11-10 の監査の 1)。
したがって第 5 段階は**回帰の確認**であり、外向きの主張にはしない。判定で変わるのは、記録の書き方と、次に何をするかの順序だけ。

| 判定 | `history_clean` の扱い | 記録に書くこと | 次にやること |
|---|---|---|---|
| **支持 (SUPPORTED)** | opt-in のまま。既定にしない。ライブ行に入れない | 「ハーネスの 24 区間の構成で、平常の量の窓の分散が帯に入った」。**言わないこと**: 本番 (履歴 1 時間) で効く・履歴そのままに優る (履歴そのままも帯の内なら優位は主張しない)・検出が伸びた (伸びは小さく、非劣性は仕組みからほぼ自動で通る) | 順序は変えない。C10 (1 時間の履歴で測る) が本番の構成への最初の問いで、その結果が C11 を起こすかを決める。C12 を決めるときは、その構成で `history_clean` を履歴そのままと並べて測る |
| **棄却 (REJECTED)** | opt-in のまま、「較正されていない」と記録する。上限 0.5・帯 [0.8, 1.25] を封印週の数字で調整しない | どの腕がどちらの線を越えたか (0.7 未満 = 保守的すぎる・1.4 超 = 過敏)、履歴そのままの数字、日別と汚染の帯別 | 規則を直さない。使用済みになった週は探索データなので原因は探索日で調べられるが、**直した規則の確認は新しい封印週で** (2026-10-22 の改訂)。新しい封印週を立てるかは user 判断 (C15) |
| **保留 (HELD)** | 棄却と同じ (opt-in のまま・較正済みとは書かない) | どの線の間か、または検出が履歴そのままを下回ったか | 棄却と同じ。再度の読みはしない |
| **判定なし (NO VERDICT)** | 変えない | 盲目の試行が 20% 超・試行なし・埋め込みなしのどれか | 出力は印字されたので封印週は**使用済みにする** (見た数字は消せない)。H-clean は判定されないまま。取り直すなら新しい封印週 (user 判断) |

- **共通**: `spentOn` の記入 (C8 の完了条件 3) はどの判定でも行う。判定は取り直さない。出力は `data/logs/` に保存し、数字は devlog に転記する。結果を読んでから C14 のこの表を書き換えない
- **C10 との関係**: C10 は探索日だけを読み、C8 の規則を変えるためには使わない。C10 で「履歴 1 時間では V-a が成り立たない」と分かっても、第 5 段階の判定は 24 区間の構成のまま読む (別の構成の主張になるため)
- **この表で何も変わらない部分**: ライブの比較行・既定の出力・dashboard は、どの判定でも同じ。変わるのは台帳の次の項目の優先度 (C10〜C13 を急ぐか) と、C15 (次の検証の場) の判断材料だけ

## 2026-11-12 (2) — C9: 封印週の集計の前検査を入れた (規則・判定・許容は不変)

- `range-coverage.ts` (`checkRangeCoverage` / `rangeCoverageRefusal` / `describeCoverage`): `--holdout` と `--rehearse` は、日付の検査の後、本体を読む前に、範囲の事象の**時刻だけ**を数える (行ごとの `"ts":` の一致のみ。値・キーは読まない)。
  次のとき拒否して理由を出す: 範囲に事象がない・最初の事象が範囲の始まりから 60 秒超・最後の事象が範囲の終わりの 60 秒超前・`collector-state.json` が無い/読めない/未確定の穴 (`openGaps`) を持つ。
  未確定の穴は範囲外のものでも拒否する (線より厳しい。集計は収集器が落ち着くのを待ってから)。5 秒超の時刻の穴で `gaps.jsonl` に記録のないものは、出力の先頭に列挙するだけ (判定は変えない。記録済みの穴は従来どおり盲目)
- 日別ファイルの選び方 (範囲の日 + 後 2 日の遅着・生ファイルが .gz を隠す) を `listDayFiles` に切り出し、`loadDayFiles` と前検査が同じ関数を呼ぶ (3 コピー目を作らない)。`loadDayFiles` の挙動は不変
- 試験 9 件 (合成の日別ファイル): 全部ある・終わりが欠ける・始まりが欠ける・端の線の内外・`openGaps`/状態ファイルの欠落と破損・空の範囲・次の日のファイルに入った遅着・記録の有無で穴の列挙が変わる・値を読まない。全体 646 件
- 第 4 段階の週の `--rehearse` (10-26〜11-01、37,105,160 件): 判定と数字は 11-02 の出力と一致 (差は先頭に増えた coverage の 4 行だけ)。前検査は 10-28 の 5.9 秒の穴 2 件を「記録なし」、132 秒の穴を「記録済み」と数えた (C1 の記録と一致)。出力は `data/logs/stage5-rehearsal-stage4week-20261112.txt`
- **別に残る問い** (C9 の範囲外): 収集器が長くつながらないときに気づく手段。今回も 11-12 02:35 JST の OS 再起動の後、収集器はログオンの 09:21 まで止まっていた (約 6.8 時間、封印週の内。タスクはログオン時起動のため、再起動だけでは上がらない)。遡り取得で埋まる見込みだが、気づいたのは点検したときだけ

## 2026-11-12 (3) — C10: C4 を本番の履歴の長さで測る。10 s 腕は 1 時間で成り立ち、V-a は成り立たない

user「できるものから do」。探索日だけ (10-26〜11-01 の第 4 段階の週と 10-01〜10-21)。封印週にも C8 の規則にも触れていない。出力は `data/logs/c10-*-20261112b.txt`。

**測り方**: 本番の履歴は `Comparator` が [参照の始まり − `history_ms`, 参照の終わり] を窓要約から読み (`comparison.ts`)、窓要約は新しい窓から 1 時間分しか残らない (`HISTORY_WINDOW_MS`)。
つまり履歴は**参照を中に含めて全体で 1 時間**。診断器に `--history-total-ms N` を足し (`historyMsForTotal`: N − 参照の長さ = 参照の前に取る長さ。残らない・窓の整数倍でないときは腕を走らせず NOT RUN と出す)、
出力に「履歴を使い切った (declined) 試行の割合」を足した (`--declined` か `--history-total-ms` のとき。既定の出力は第 4 段階の週で 11-02 の出力とバイト一致)。`--holdout` / `--rehearse` はこの 2 つを拒否する。試験 647 件 (+1)

平常の量の窓の gate z の分散 (履歴そのまま → 除く)・|z|≥3 (除く)・−0.1 の 1 窓の検出 (そのまま → 除く)・履歴を使い切った割合。第 4 段階の週 (3 週は右端):

| 腕・履歴 | var z | \|z\|≥3 | −0.1 の検出 | declined | 3 週 (var z / \|z\|≥3 / 検出 / declined) |
|---|---|---|---|---|---|
| 10 s 腕・24 区間 (参照の前 2 時間、既定) | 0.655 → 1.043 | 0.75% | 47 → 118 / 944 (5.0 → 12.5%) | 4.7% | 0.807 → 0.993 / 0.43% / 184 → 282 / 3015 (6.1 → 9.4%) / 1.2% |
| **10 s 腕・全体 1 時間 (本番の形)** | 0.678 → **1.045** | 0.68% | 56 → 115 / 944 (5.9 → 12.2%) | 3.4% | 0.815 → **0.999** / 0.45% / 186 → 289 / 3015 (6.2 → 9.6%) / 1.4% |
| 10 s 腕・全体 2 時間 | 0.657 → 1.034 | 0.71% | 48 → 117 (5.1 → 12.4%) | 4.8% | — |
| 10 s 腕・全体 6 時間 | 0.620 → 1.028 | 0.71% | 46 → 107 (4.9 → 11.3%) | 8.9% | — |
| V-a・24 時間 (既定) | 0.533 → 1.012 | 0.77% | 16 → 43 / 453 (3.5 → 9.5%) | 16.8% | 0.833 → 0.975 / 0.39% / 70 → 87 / 1478 (4.7 → 5.9%) / 0% |
| **V-a・全体 1 時間 (本番の形)** | **実行できない** | — | — | — | — |
| V-a・全体 2 時間 | 0.411 → 0.442 | 0.05% | 0 → 1 / 453 (0.0 → 0.2%) | 2.8% | — |
| V-a・全体 6 時間 | 0.305 → 0.399 | 0.04% | 0 → 1 / 453 (0.0 → 0.2%) | 7.1% | — |

**読み**
1. **10 s 腕は本番の履歴 (全体 1 時間) でも同じに効く**。24 区間・2 時間・6 時間・1 時間のどれでも除いた後の var z は 1.03〜1.05 (3 週は 0.99〜1.00)、検出の伸びも同じ (5〜6% → 約 12%)。
   履歴を使い切る割合は 1 時間で 3.4% (24 区間で 4.7%)。C4 の本番での効き先 (variogram を使う比較行) の 10 s 窓については、24 区間の測定がそのまま本番の履歴にあてはまる
2. **V-a (60 s 窓・参照 60 分) は本番の履歴では動かない**。参照の 60 窓が履歴 1 時間の全部で、参照の前に何も残らない (2026-10-14 (10) で拒否していた「参照が履歴の代わり」= 自由度 1 と同じ形)。
   しかも**履歴を伸ばせば動く、でもない**: 全体 2 時間・6 時間では除いても分散 0.44・0.40 で、−0.1 の検出は 0/453 (24 時間なら 16 → 43)。24 時間では 1.012 に戻るので、V-a の較正は 24 時間級の履歴に依っている。
   6〜24 時間の間は測っていない。短い履歴で保守的になる理由 (γ̂ の長いラグや自由度) は調べていない。**H-mix では説明できない** (除いても動かない)
3. **C14 の「第 5 段階は本番の構成について何も言えない」を裏づける**。封印週の V-a の腕は 24 時間の履歴の構成で読むので、SUPPORTED が出ても本番の履歴 (1 時間) で成り立つ証拠にはならない。10 s 腕は成り立つ
4. 本番のビューは粗い 10 s と細かい 1 s で、60 s 窓のビューは無い (`index.ts`)。V-a の構成が要るのは 60 s 窓の比較行を本番に持つときだけ。1 s 窓 (V-b) は量の帯が計数ノイズと区別できないので H-mix の診断から外してあり (2026-10-22 (5))、ここでも測っていない

**C11 の扱い**: 「粗い窓の variogram が 1 時間では成り立たない」は V-a で確かめられたが、そのビューが本番に無いので急がない。C11 は保留から**提案**に戻し、起こす条件を「60 s 窓の比較行を本番に持つと user が決めたとき」にした
(案: 上限を窓数で持つ。60 s 窓で 24 時間は 1440 件の要約)。C8 の規則・判定・許容は変えない。

## 2026-11-17 — C8: 第 5 段階の封印週を 1 回だけ集計した。判定は SUPPORTED (主張 H-clean)

user「やって」。封印週 2026-11-09〜11-15 を `run-history-mix-report --holdout --from 2026-11-09 --to 2026-11-15` で **1 回だけ**読んだ。出力は `data/logs/stage5-holdout-20261117.txt`。
規則・判定・許容は 2026-11-02 (11) と C14 (2026-11-12) のまま、変えていない。入口検査 (C9) は通過: 事象 21,324,451 件、最初 11-09T00:00:00.001Z・最後 11-15T23:59:59.973Z、
5 秒を超える時刻の穴 0、未確定の穴 0、gaps.jsonl は 80 行のまま。盲目の試行は 0。収集は 11-12 09:21 から無停止。

**判定 (`stage5Verdict`): SUPPORTED**。平常の量の窓の gate z (variogram の帰無・`history_clean: median`・上限 0.5)。

| 腕 | 試行 | 履歴から除いた割合 | var z (履歴そのまま → 除く) | \|z\|≥3 (そのまま → 除く) | −0.1 の 1 窓の検出 (そのまま → 除く) |
|---|---|---|---|---|---|
| V-a (60 s 窓・60 分) | 990 | 18.3% | 0.882 → **1.044** | 0.43% → 0.71% | 24 → 35 / 495 (4.8 → 7.1%) |
| 10 s 腕 (300 s) | 1008 | 17.2% | 0.769 → **1.005** | 0.14% → 0.45% | 71 → 129 / 1008 (7.0 → 12.8%) |

**C14 の表に従った読み**
1. 帯 [0.8, 1.25] に入った (V-a 1.044・10 s 腕 1.005)。|z|≥3 は両腕とも過敏の線 0.8% の下 (0.71%・0.45%)。非劣性の検出も通った。
2. **「除いたから入った」と言えるのは 10 s 腕だけ**。10 s 腕は履歴そのままだと 0.769 で帯の外、除くと 1.005。V-a は履歴そのままでも 0.882 で帯の内なので、**V-a では履歴を除くことの優位は主張しない** (C14 の「履歴そのままも帯の内なら優位は主張しない」)。
3. 検出の伸び (V-a 24 → 35、10 s 腕 71 → 129) は事前の線 (非劣性) を通ったという意味にとどめ、伸びたとは言わない。
4. 判定の外の事実 (読み直しても判定は変えない): V-a の日別 (除く) は 0.68〜1.40 に散る。11-13 (金) 1.296 と 11-14 (土) 1.395 が帯の上に出て、11-15 (日) は 0.676 と低い。10 s 腕の日別は 0.96〜1.03 で揃う。
   V-a の 3 日を除けば帯に入るが、これは探索の読みで、封印週の判定を直すものではない。第 4 段階の週で V-a だけ崩れた日 (10-31 土) があったのと同じく、V-a は週末の日で振れる。

**この判定が言うこと・言わないこと** (C14): ハーネスの 24 区間の履歴の構成で、平常の量の窓の分散が帯に入った。**言わない**: 本番 (履歴 1 時間) で効く (C10 は V-a が 1 時間では動かないと示した)・履歴そのままに優る (V-a は優位なし)。
本番は変えない。`history_clean` は opt-in のまま、既定にもライブ行にも入れない。C11 は提案のまま (起こす条件は user の判断)。

**後始末**: `HOLDOUTS` の stage 5 に `spentOn: "2026-11-17"` を入れ、`--holdout` は拒否になった (確認済み)。封印週は使用済み = 探索データ (事前登録の改訂 2026-10-22)。
試験をこれに合わせて直した (封印の状態は試験内で作り直す)。試験 647 件、すべて通る。

## 2026-11-17 (2) — C15: 次の実データは公開 CI の試験結果。Wikimedia の収集を停止

user「ようやく少し進んだ、と言える結果だろうか」への答え: 測り方の規律は進んだが、灯台が目的に近づいたかでは、ほとんど進んでいない (第 5 段階は回帰確認・本番は不変・約 6 週間を対象外の流れに使った)。
user 決定: 「A で必要な部分があれば B を取り込めば良い」「wikimedia do stop」。

**決まったこと**
- 次の実データは **公開 CI の試験結果** (候補: Kubernetes の Prow の junit・Mozilla の Treeherder)。足りない部分は自前の試験実行の記録 (このリポジトリの 647 件など) で補う。
  選んだ理由: 過去分が公開されていれば収集を週単位で待たずに済む・revert や flaky の記録から真値を作れる見込み・`test_result:v1` にほぼ写せる形。**候補はどれも実地では未確認**で、確かめるのが C16
- 進め方は 3 段: 形の調査 (C17) → 本番の配線に通す (C12 を書き直し) → 既知の回帰で検出を数える (C13 を書き直し)。
  試験の実流は「ほぼ全部 pass・実行ごとに固まって届く」見込みで、今の 10 s 窓や参照の作り方では採点できない窓が多いかもしれない。判定の前にそれを数える
- 保留期間の繰り返しはしない。事前登録と保留期間は外向きの主張に絞る (2026-11-02 (2))
- C11 (履歴の上限を窓数で持つ) は提案のまま

**Wikimedia の収集の停止**: 2026-11-17T01:44Z に収集器 (PID 14824) を止め、タスク `dcp-lighthouse-wiki-collector` を無効化した。止める直前の統計は gaps 0・未確定の穴 0、`gaps.jsonl` は 80 行のまま。
データ (09-29〜11-17) は保持する。最後の `2026-11-17.jsonl` は 01:44Z までの途中の日で、未圧縮のまま残る。「収集器の不通に気づく手段」は不要になったので作らない。保持は C6 の `run-wiki-retention` のまま。

## 2026-11-17 (3) — C16: 公開 CI の試験結果を実地で確かめた。データ源は Kubernetes の Prow

user「コミットと push and continue」。2 候補を実際に取得して確かめた (User-Agent は一般名、認証なし)。標本は `data/ci-samples/` (gitignore 済み)。

| | Kubernetes の Prow | Mozilla の Treeherder |
|---|---|---|
| 取得の口 | GCS の公開バケット `kubernetes-ci-logs` (一覧は JSON API、中身は静的ファイル)。旧バケット `kubernetes-jenkins` は匿名では 401 | REST API (`/api/project/autoland/...`)。User-Agent が要る |
| 認証なし | 取れた | 取れた |
| 過去分 | **90 日** (3 ジョブとも最古のビルドが 2026-08-18。日ごとに古い側が消えていく見込み) | ジョブは 10-15 の push では取れ、4-28 の push では空。境目は未測定 |
| 粒度 | **試験単位** (junit の `testcase`) | **ジョブ単位** (1 ジョブ = 多数の試験の束)。試験単位は別の成果物 (ログ) が要り、未確認 |
| 件数 | 定期ジョブは 5372 種。測った 3 つ: unit 24 ビルド/日 × 約 1544 件、integration-master 24 × 142、e2e-gci-gce 34 × 約 3355 (うち約 6 割は skipped) | 1 push で 241 ジョブ (標本 1 件) |
| 失敗の密度 | 直近 24〜30 ビルドで testcase の失敗は 4/37043 (unit)・2/3266 (integration)・4/97162 (e2e)。失敗したビルドは 4/24・2/23・2/29 | 標本の push で testfailed 20/241 |
| 真値に使える記録 | 人の付けた印は無い。`started.json` の `repo-commit` と失敗した試験名は取れるので、同じ commit での合否の割れ (flaky)・commit をまたいで続く失敗 (回帰) を**導出する**形になる。導出が成り立つかは未確認 | **人が付けた分類がある** (`failure_classification_id`: fixed by commit・intermittent・infra など。標本で 16・3 件) |
| 注意 | testcase に時刻が無い (suite の `timestamp` と各件の `time` だけ)。取得頻度の上限は公式の記述を確かめていない | `who`・`author` にメールアドレスが入る (保存するなら落とすかハッシュにする) |

**`test_result:v1` への写し (Prow)**: ts = suite の `timestamp` (Go の unit は package ごとに suite があり細かい。e2e は 1 ビルド 1 suite で全件が同じ時刻になる) / testId = `classname` + `name` / agentId = ジョブ名 / areas = 試験名の `[sig-…]` ラベル /
result = passed・failure・skipped (flaky は導出) / duration = `time` / weight = 1 / commitHash = `started.json` の `repo-commit` (古いビルドは `started.json` が無いことがある。最古のビルドで確認)。
Treeherder は ts = submit・start・end / testId = `job_type_name` / agentId = platform / areas = `job_group_name` / result = success・testfailed・busted・retry・exception / commitHash = push の revision。試験単位ではない。

**選択: Prow**。理由: 試験単位の記録が静的ファイルでそのまま取れる・90 日分を待たずに取り込める・`[sig-…]` が area に写せる。弱点は真値で、導出を作る必要がある。
Treeherder は人の分類という独立した真値を持つのが強みだが、粒度がジョブで、メールアドレスの扱いも要る。**C13 で Prow の導出が成り立たなかったときの代わり**として残す。

**見えたこと (C17 への引き継ぎ)**
- 予想どおり「ほぼ全部 pass・実行ごとに固まって届く」。失敗は testcase の 1 万件に 1 件程度で、1 時間に 1〜1.5 ビルド。今の 10 s 窓・1 s 窓ではビルドの来ない窓が大半になり、全 pass の参照は分散 0 で `isReferenceUsable` が偽になる
- 時刻の置き方 (suite の時刻そのまま / ビルドの開始〜終了に広げる) は形の調査の中で決める。事象の単位を testcase にするかビルドにするかも同じ
- 取り込む対象は unit・integration-master・e2e-gci-gce の 3 ジョブから始める (junit は 3 ジョブ・90 日で数 GB の見込み)。90 日の窓は毎日古い側が消えるので、取り込みは早い方がよい
- C17 の完了条件はこの選択で成り立つ (2 週間以上の範囲・testId と agentId にあたる単位・採点できる窓の割合)。直す行は無い

## 2026-11-17 (4) — C17: Prow の試験結果を取り込み、形を調べた。本番の 2 つのビューは失敗のある窓を 1 つも採点できない

user「commitandpush then continue」。判定ではなく形の調査 (gate も主張も無い)。範囲は 2026-10-26〜11-15 の 21 日、unit・integration-master・e2e-gci-gce の 3 ジョブ。
出力は `data/logs/prow-shape-3wk-20261117.txt`。取り込めなかったビルドは 0 (盲目 0)。試験 671 件 (+24)。

**作ったもの**
- `prow-import.ts` / `run-prow-import.ts`: 公開バケットから日別にビルドを取り込む (ビルドは予定された日に振り分け、`data/prow/<job>/<日>.jsonl.gz`)。保存するのは junit が言う事実 (suite の時刻・件名・時間・状態) で、事象への写しは後段。
  **取れなかったビルドは `days.jsonl` のその日の行に missing として残し、読み手に渡す。取り込んでいない日を含む範囲は `loadProwRange` が拒否する** (試験の無い日として読まれるため)。
  終わって 12 時間たっていない日・バケットの最古のビルドより前に始まる日も拒否。e2e のジョブは commit が `started.json` に無く、`finished.json` の版の文字列 (`…+04d3cc7a37391a`) から取る
- `prow-events.ts`: `test_result:v1` への変換。2026-11-17 (3) の写しのとおり。skipped は事象にしない。flaky は作らない (1 つの junit からは分からない)。e2e の実行器の手順 (`junit_runner.xml`) は試験ではないので除く。
  時刻の置き方は 2 通り: suite の時刻そのまま (junit の言うとおり) / ビルドの実行時間に均等に広げる (作った間隔)
- `prow-shape.ts` / `run-prow-shape-report.ts`: 形の調査。窓の割合は**空の窓も含めた格子の全部**を分母にし、採点できるか・参照が使えるかは curator 自身の述語 (`isScorable`・`isReferenceUsable`・`poolStats`。後ろ 2 つを export した) で数える

**流れの形** (3 ジョブを 1 本にして、21 日)

| | unit | integration-master | e2e-gci-gce | 3 ジョブ |
|---|---|---|---|---|
| ビルド/日 | 23.9 | 23.9 | 35.3 | 83.1 |
| 事象/日 | 36,021 | 3,343 | 45,114 | 84,479 |
| 失敗 | 50 (1/15,129) | 32 (1/2,194) | 56 (1/16,918) | 138 (1/12,855) |
| 失敗した件を含むビルド | 10.0% | 6.2% | 7.1% | 7.7% |
| そのビルドの中の失敗の件数 | 全部 1 | 中央値 1・最大 2 | 中央値 1・最大 3 | 中央値 1・p90 1・最大 3 |
| 試験の種類・area (SIG) | 1,548・17 | 142・12 | 1,286・12 | 2,976・17 |
| 一度でも失敗した試験 / 2 ビルド以上で失敗 | 15 / 5 | 14 / 7 | 31 / 10 | 60 / 22 |
| ビルドの間隔 (分、中央値) | 60.0 | 60.0 | 41.0 | 15.5 |
| ビルドの長さ (分、中央値) | 23.0 | 38.9 | 40.3 | 38.6 |

- 予想どおり「ほぼ全部 pass・実行ごとに固まって届く」。失敗は 1 万 3 千件に 1 件で、失敗したビルドでもほぼ必ず 1 件だけ
- **日周が無い**。UTC の時間帯別の事象数は 3,331〜3,861/時でほぼ平ら (定期ジョブなので)。Wikimedia で手間をかけた日周・量の変動は、この流れには無い
- e2e は skipped が 1,455,508 件で、事象 (947,402 件) より多い。SUCCESS でないのに失敗した件が junit に無いビルドが 31 (失敗が試験の外にある)
- 同じ commit を複数のビルドが走る (commit あたり中央値 2・最大 58)。「同じ commit で合否が割れる = flaky」の導出の材料はある (C13)

**どの幅の窓が採点できるか** (3 ジョブを 1 本、suite の時刻。参照は直前の N 窓)

| 窓 | 格子の窓 | 採点できる | そのうち全 pass | 参照が使える (N=6 / 30) | 使えない理由が「参照が全 pass」(N=6 / 30) | 失敗のある窓のうち参照が使えるもの (N=6 / 30) |
|---|---|---|---|---|---|---|
| **1 s (本番の細)** | 1,814,400 | 6.1% | 99.9% | 0.057% / 0.2% | 92.2% / 98.8% | **0/77 / 0/77** |
| **10 s (本番の粗)** | 181,440 | 33.6% | 99.8% | 0.7% / 3.4% | 96.6% / 96.0% | **0/113 / 2/113** |
| 60 s | 30,240 | 67.0% | 99.4% | 2.8% / 12.7% | 95.2% / 87.3% | 3/127 / 9/127 |
| 10 分 | 3,024 | 97.0% | 95.6% | 24.6% / 74.6% | 75.3% / 25.4% | 26/130 / 95/130 |
| 1 時間 | 504 | 100% | 75.6% | 80.2% / 98.8% | 19.6% / 1.0% | 99/123 / 122/123 |
| 6 時間 | 84 | 100% | 19.0% | 98.8% / 98.8% | 0% / 0% | 67/68 / 67/68 |

**読み**
1. **本番の 2 つのビュー (10 s・1 s) は、失敗のある窓をほぼ 1 つも採点できない** (0/77・0〜2/113)。理由は事象の少なさではない (採点できる窓は 6〜34% ある)。
   **参照が全部 pass で分散が 0 になり、`isReferenceUsable` が偽になる**からで、使えない参照の 92〜99% がこれ。curator は参照が使えないと採点しないので、「失敗が 1 件も無かった直後に失敗が出た」という一番知りたい場面で盲目になる
2. **時刻の置き方のせいではない**。ビルドの実行時間に均等に広げても同じ (10 s 窓で 0〜3/138、60 s 窓で 5〜15/138)。空の窓は減るが、参照が全 pass なのは変わらない
3. **今の作りのまま採点できるのは 1 時間以上の窓**。1 時間窓・参照 30 窓 (= 30 時間) なら失敗のある窓の 122/123 に参照がある。10 分窓・参照 30 窓 (5 時間) で 95/130。ただし本番の窓要約の履歴は 1 時間 (`HISTORY_WINDOW_MS`)、鮮度ゾーンは 2 分で、この長さの参照は本番の配線には無い
4. **率の動きは小さい**。失敗のある窓でも 1,300〜1,500 件中 1 件で、pass 率は 1.0 → 0.9993。回帰 (同じ試験が続けて落ちる) も 1 ビルドに 1 件の形で現れる見込みで、窓の率の dip として拾える大きさかは未測定。試験ごとに分ければ信号は濃くなるが、グループが約 3,000 になり Šidák の family が膨らむ (H2 の機序)

**次に測る構成の案** (C12・C13・C18 に渡す。どれも user の判断待ち)
- a. **今の作りで動く構成を本番の配線に通す**: 1 時間窓 (または 10 分窓) × 参照 30 窓、3 ジョブ 1 本と `group_by: agentId` (ジョブ別)。平常で静かか、既知の失敗を拾うかを数える。履歴と参照の長さが本番の定数 (1 時間・20 分) を超えるので、どこを伸ばすかも測る → C12
- b. **全 pass の参照でも採点できる帰無**: 参照が全 pass のときに盲目にせず、「n 件中 0 件」という証拠から失敗率の上限を持つ帰無 (厳密な裾の経路は事前分布つきなので形は近い) にする。帰無の変更なので user の判断 → C18 として提案
- c. **窓を時間ではなく実行で切る**: 事象は実行 (ビルド) の単位で届き、間は空。count 窓か、ビルドを 1 窓とするレンズの方が流れの形に合う。a・b の結果を見てから
- d. 真値: 同じ commit で合否が割れる (flaky)・commit をまたいで同じ試験が落ち続ける (回帰) の導出を、判定を見る前に固定する → C13

**残り**: 90 日分 (08-19〜) の取り込みは裏で進行中で、この節を書いた時点で unit が 10-01、e2e が 09-11 まで。古い日はバケットから毎日消えていくので、終わるまで回す (取り込み済みの日は飛ばすので再実行できる)。

## 2026-11-17 (5) — C12: 試験結果の実流を本番の配線に通した。出荷時の構成は 99.8% 盲目、1 時間窓 × 参照 30 窓なら静かで、1 時間に 2 件以上の失敗を拾う

user「とりあえず出来る事から始めてくれれば良い」。C12 を最初の 1 回分 (再生口と最初の測定) として実施。判定も事前登録も無い、数えるだけ。
範囲は C17 と同じ 2026-10-26〜11-15・3 ジョブ (1,745 ビルド・1,774,055 事象・失敗 138)。出力は `data/logs/prow-replay-3wk-20261117.txt` (全腕) と `prow-replay-stretched-3wk-20261117.txt` (伸ばした腕、失敗の件数別つき)。試験 675 件 (+4)。
なお 90 日分 (08-19〜11-15) の取り込みは完了: 3 ジョブとも 89 日・7,242 ビルド・取れなかったビルド 0 (`data/prow/`、234 MB)。

**作ったもの**: `prow-replay.ts` (`replayThroughShippedWiring`) と `run-prow-replay-report.ts`。記録済みの事象を `RetentionBuffer` (鮮度ゾーン + 疎化つき参照ゾーン) → `WindowHistory` → `Comparator` → `SnapshotCurator` に、index.ts と同じクラス・同じ並び・同じオプション (independent の帰無・`spikeZThreshold` 2.0・`sensitivityPower` 0.8) で流す。
差し替えるのは時計だけ (事象の時刻)。表示用のタイルの上限は外す (2026-10-14 (9) の教訓)。評価は格子の境界ごとに 1 回で、ライブのビューが出す package と同じ (`liveSpans`: 直近 3 窓を、その前の区間と比べる)。
数えるもの: 盲目 (参照が使えない)・警報 (変化を主張するタイル)・観測区間に失敗があったか (事象から数える。**回帰の真値ではない**。単発の失敗の多くは flaky)。実データが本番の部品の並びを通ったのはこれが初めて (2026-11-10 の監査の 1)。

**結果** (3 ジョブを 1 本)

| 腕 | 変えたもの | 問うた package のうち盲目 | 失敗の無い区間での警報 | 失敗のある窓のうち下向きのタイルが付いたもの | 失敗の件数別 (1 件 / 2 件 / 3 件以上) |
|---|---|---|---|---|---|
| **出荷時 10 s** | なし | **99.8%** (130,703/131,019) | 2/314 | 0/135 (134 は盲目の package の中だけ) | — |
| **出荷時 1 s** | なし | **100.0%** (669,317/669,510) | 0/193 | 0/135 (135 が盲目の中だけ) | — |
| 1 時間・参照は観測と同じ長さ | 窓 1 時間・鮮度ゾーン 7 時間 | 43.6% | 0/119 | 1/123 | 0/110 · 0/11 · 1/2 |
| **1 時間 × 参照 30 窓** | 窓・`reference_windows` 30・鮮度ゾーン 34 時間 (疎化なし) | **1.2%** | **0/213** | 9/123 | **0/110 · 7/11 · 2/2** |
| 同、参照を疎化 | 鮮度 4 時間 + 参照ゾーン 31 時間 (1/2 に疎化) | 7.4% | 0/191 | 8/123 | 1/110 · 5/11 · 2/2 |
| 同、ジョブ別 (`group_by: agentId`) | + group_by | 1.2% | 0/213 | 3/123 | 0/110 · 2/11 · 1/2 |
| 同、area 別 (`group_by: area`) | + group_by | 1.2% | 0/213 | 1/123 | 0/110 · 1/11 · 0/2 |
| 10 分 × 参照 30 窓 | 窓 10 分・鮮度ゾーン 5.7 時間 | 25.9% | 0/1,952 | 15/130 | 12/123 · 2/6 · 1/1 |
| 6 時間 × 参照 30 窓 | 窓 6 時間・鮮度ゾーン 204 時間 | 1.2% | 0/1 | 2/68 | 0/31 · 0/17 · 2/20 |

**読み**
1. **出荷時の構成は、この流れに対して何も言えない**。問うた package の 99.8〜100% が盲目で、失敗のある窓 135 のうち 134〜135 は盲目の package の中にしか現れない。C17 の「参照が全 pass」に加えて、参照が観測の直前の 30 秒・3 秒しかなく (ビルドの前は空)、鮮度ゾーンも 2 分しかないため
2. **1 時間窓 × 参照 30 窓なら、同じ部品で静かに動く**。盲目は 1.2%、失敗の無い区間での警報は 0/213。本番の疎化つきの参照ゾーンを通しても同じ形 (盲目 7.4%・0/191)。部品は直さずに済み、足りないのは窓と保持の長さ
3. **単発の失敗には反応せず、1 時間に 2 件以上で反応する** (1 件 0/110・2 件 7/11・3 件以上 2/2)。参照の 30 時間が「1 万 3 千件に 1 件」の平常の失敗を含むので、1 件はその範囲内と読む。単発の多くが flaky なら望ましい振る舞いだが、**それが正しいかは真値が無いと言えない** (単発の中に本物の回帰の始まりがあっても拾わない)
4. **参照を観測と同じ長さにする出荷時の既定は、この流れには短い** (盲目 43.6%・1/123)。`reference_windows` を長く宣言する必要がある
5. **分けると弱くなる**。ジョブ別で 3/123、area 別で 1/123。グループを増やすと family が膨らむ (H2 の機序) のと、グループごとの参照が薄くなるため。ジョブを 1 つだけ流した場合も、単発しか無い unit・integration は 0/50・0/32
6. 10 分窓は単発にも反応する (12/123) が、盲目が 25.9% ある。窓が薄い (1 窓の事象が少ない) と 1 件の重みが増えるためで、flaky に反応しているだけかもしれない

**言えないこと**: 警報が付いた 9 窓が本物の回帰か、同じ時間に重なった flaky かは分からない。検出力も誤警報も、真値を固定してからでないと数えられない (C13)。この節の数字は「部品が動くか・静かか・何に反応する作りか」の確認まで。

**次の案** (判断待ち)
- C13 (真値): 同じ commit で合否が割れる試験を flaky、commit をまたいで落ち続ける試験を回帰と導出し、上の 9 窓と単発 110 窓がどちらに当たるかを数える。次の一手として勧める (これが無いと、どの構成が良いかを言えない)
- C19 (新規・提案): 試験の流れ向けの本番の定数。1 時間窓のビュー・`reference_windows` 30・それを支える保持 (鮮度ゾーンか参照ゾーンを 34 時間級に)。メモリは 3 ジョブで約 12 万事象 (疎化すれば半分)
- C18 (全 pass の参照の帰無): 1 時間 × 30 窓では参照が全 pass になるのは 1.2% だけで、急がなくなった。短い窓を使うときに要る

## 2026-11-17 (6) — C13: 記録から真値を導出した。この流れに回帰はほぼ無く (89 日で 1 件)、灯台が拾っているのは「失敗が固まった時間」

user「do proceed」。範囲は取り込んだ全部 (2026-08-19〜11-15 の 89 日・3 ジョブ・7,242 ビルド・7,290,630 事象・失敗 717)。出力は `data/logs/prow-truth-89d-20261117.txt` (最初の突き合わせは `prow-truth-89d-first-20261117.txt`)。試験 684 件 (+9)。判定も主張も無い。

**規則** (`prow-truth.ts` の頭に書き、試験で固定してから突き合わせた。その時点で見ていたのは C17 の合計と C12 の件数別の数だけで、試験ごとの並びは読んでいない)
- 結果: ジョブごと・試験ごとに、ビルドでの結果は fail (どれかの件が失敗)・pass・無し (skipped・未実行)。無しのビルドは飛ばす
- エピソード: 1 つの試験が連続するビルドで fail し続けた区間
- **flaky** = 同じコードがその試験を通してもいる (エピソードの commit のどれかで pass したビルドがある、または同じビルドの中で同じ試験の別の件が pass)
- **regression** = 割れが無く、2 ビルド以上続いた。**isolated** = 割れが無く 1 ビルドだけ (その commit は二度と走らず、記録からは言えない)
- regression は「同じコードで一度も通らず落ち続けた」という記録が支える最も強い主張で、人の判定ではない (続く基盤の障害も同じに見える)

**真値の表** (89 日)

| | エピソード | 失敗したビルド | 試験の種類 | 長さ (ビルド) |
|---|---|---|---|---|
| flaky | 599 (87%) | 623 | 258 | 中央値 1・最大 5 |
| isolated | 89 (13%) | 89 | 71 | 1 |
| **regression** | **1** | 3 | 1 | 3 (同じ commit で 1.3 時間、e2e の KubeProxy の試験) |

**読み**
1. **この流れには回帰がほぼ無い**。89 日・689 エピソードのうち regression は 1 件。unit と integration は 0。定期ジョブは merge 済みの master を走らせていて、回帰の大半は merge 前の検査 (presubmit) で止まっているはず。**この 3 ジョブでは、回帰の検出力は測れない** (陽性が 1 件しか無い)
2. 失敗の 87% は flaky と導出される。単発の失敗を拾わない C12 の振る舞いは、この流れについては筋が通る
3. **代わりにあるのは、1 つのビルドで多数の試験が同時に落ちる固まり** (最初の突き合わせの後に足した集計。規則は変えていない)。失敗した試験を持つ 469 ビルドのうち 445 は 1 件だけだが、**10 件以上落ちたビルドが 10 あり、失敗の 225 件 (31%) を占める**。
   すべて e2e-gci-gce で、09-01 に 58 件、09-06〜07 に同じ commit (`b2ec8b6fefac`) で 14〜28 件が 5 ビルド。同じ commit の他のビルドは通っているので、試験ごとの規則は flaky と呼ぶ。コードの回帰ではなく実行環境の出来事に見える (確かめてはいない)

**灯台が何を拾ったか** (1 時間窓 × 参照 30 窓、3 ジョブを 1 本、89 日)

| 窓の中の失敗の件数 | 窓 | 下向きのタイルが付いた |
|---|---|---|
| 1 件 | 379 | 2 (0.5%) |
| 2 件 | 39 | 29 (74%) |
| 3〜9 件 | 6 | 5 |
| 10 件以上 | 10 | **10 (100%)** |

- 盲目は 0.6%、失敗の無い区間での警報は 0/1,082。固まりは全部拾い、単発はほぼ拾わない。最初の失敗したビルドの開始から、タイルの付いた窓の終わりまでは中央値 0.2〜0.6 時間 (窓が閉じるのを待つ分)
- 唯一の regression (3 ビルド) は、3 ジョブを 1 本にした構成では拾えず (各窓に 1 件ずつ)、ジョブ別 (`group_by: agentId`) では拾えた。1 件なので何も言えない
- エピソード単位で数えると flaky 269/599・isolated 38/89 が「拾われた」ことになるが、これは固まりの窓に乗っていた試験の数で、検出力の数字ではない

**結論**
- 灯台は今の作り (窓と保持だけ伸ばす) で、この流れの「失敗が平常より多い時間」を静かに・漏らさず拾う。これは言える
- それが報告に値する出来事かは、ここでは決まらない。固まりを「出来事」と呼ぶか、flaky の束として黙らせるかは user が決めること (C7 の「何を出来事と呼ばないか」と同じ問い)
- **回帰を拾えるかは、この流れでは答えが出ない**。陽性がある流れが要る → C20 として提案

**副産物**: `RetentionBuffer.evict` は事象ごとに配列の先頭を `splice` する。本番の 2 分の鮮度ゾーンでは問題ないが、34 時間 (約 12 万事象) を保持すると 1 事象ごとに配列全体が動き、89 日の再生に数分かかる (204 時間では終わらず打ち切った)。C19 で保持を伸ばすなら先に直す。

## 2026-11-17 (7) — C20: 記録済みの流れに回帰を植えて検出を測った。5 試験以上はほぼ必ず 1 時間以内、1 試験だけは 1 時間ごとのジョブで 2〜3 割

user「先にやる価値のある物から取り組んでくれ」。選んだ順: (1) C19 の前提の `RetentionBuffer.evict` の遅さ、(2) C20 の案 b (台帳の勧め)。範囲は C12 と同じ 3 週 (2026-10-26〜11-15・3 ジョブ・1,745 ビルド)。出力は `data/logs/prow-plant-3wk-20261117.txt`。試験 694 件 (+10)。判定も主張も無い。

**(1) evict**: 鮮度ゾーン・参照ゾーンとも、事象ごとの `splice(0, n)` をやめて先頭位置を進めるだけにし、死んだ先頭が 1024 件以上かつ配列の半分以上になったときだけ詰める。C12 の 1h-fresh の出力は修正前とビット一致。打ち切った 6h 腕 (保持 204 時間) は 3 週で 18 秒 (`data/logs/prow-replay-6h-20261117.txt`。6 時間窓は 1 件の失敗の窓 0/31・3 件以上 2/20 で 1 時間窓より鈍い)

**規則** (`prow-plant.ts` の頭。再生の前に固定)
- 植え方: ジョブ 1 つ・開始ビルド 1 つ・長さ n ビルド (3 と 12)。その間、対象の試験の skipped でない件を全部 failed にする。無い・skipped の件はそのまま
- 対象: 開始ビルドで pass した試験から seed つきで 1 試験 / 5 試験 / 1 つの SIG ラベルの全部 (ラベルは一様に選ぶので、試験数は中央値で unit 61・integration 8・e2e 11、最大 530)
- 検出: ある境界で下向きのタイル (dip・step_down) が植えた失敗を含む窓を覆い、同じ切り出しを植えずに再生したときはその境界でその窓を覆っていない。グループ別の腕ではタイルのグループが植えた失敗のグループと一致すること。遅れ = その境界 − 最初の植えた失敗
- **改訂 (同日、全数の前)**: ジョブあたり 2 開始の予行で、C13 の規則が植えた回帰の 6 件中 5 件を regression と呼ばなかった。定期ジョブのビルドの約半分は直前と同じ commit の再実行で (1 週で unit 167 ビルド・80 commit、e2e 246・84)、commit の途中で植え始めると同じコードの pass が隣に残るため。回帰は commit とともに入り commit とともに直るので、開始はその commit の最初のビルド、終わりは n ビルド目の commit の最後のビルドまで延ばす、に改めた。予行で見たのは 2 開始ぶんの検出の数で、全数は改めた規則で 1 度だけ回した

**結果** (ジョブあたり 20 開始。数は 検出/20、長さ 3 ビルド。12 ビルドでの違いは括弧)

| 腕 | 大きさ | unit | integration | e2e | 遅れ 中央値 |
|---|---|---|---|---|---|
| 1h-fresh (3 ジョブを 1 本) | 1 試験 | 4 (6) | 6 (9) | 16 | 1.4〜2.9 h |
| | 5 試験 | **20** | **20** | **20** | 0.4〜0.6 h |
| | 1 area | 17 | 17 (18) | 20 | 0.5〜0.8 h |
| 1h-fresh-by-job | 1 試験 | 3 (5) | 3 (4) | 12 (14) | 1.6〜3.5 h |
| | 5 試験 | 20 | 20 | 20 | 0.5〜0.9 h (p90 3.2〜3.7 h) |
| 1h-fresh-by-area | 5 試験 | 11 | 14 (15) | 17 (19) | 0.6〜2.5 h |
| 10min-fresh | 1 試験 | 1 (2) | 15 (20) | 0 | |
| | 5 試験 | 20 | 20 | 20 | 0.1〜0.4 h |

- C13 の規則は植えた回帰を **360/360 regression** と呼ぶ (切り出しの中で読んだので、外にある同じ commit の pass は見ていない)
- 失敗の無い区間の警報は C12・C13 で 0/213・0/1,082。植えた再生は植えない再生との差だけを数えるので、ここに誤警報の数は無い

**読み**
1. **5 試験以上が同時に壊れる回帰は、今の部品のまま (窓と保持だけ伸ばす) 1 時間窓 × 参照 30 窓で、植えた 60/60 を中央値 0.4〜0.6 時間で拾う**。3 ジョブを 1 本にした構成が一番よい
2. **1 試験だけの回帰は、窓に入る失敗の件数で決まる**。unit と integration は 1 時間に 1 ビルドなので窓の失敗は 1 件 = 平常の flaky と同じ大きさで、2〜3 割しか拾えない (C12 の「単発は拾わない」の裏側)。e2e は約 41 分ごとで 1 時間窓に 2 ビルド入ることが多く 16/20。integration は 1 ビルド 142 件と小さいので 10 分窓なら 1 件で 15/20 (12 ビルドで 20/20)
3. **分けると悪くなる**。ジョブ別・area 別は Šidák の family が増えて閾値が上がり、遅れの p90 が 3 時間台に伸びる。area 別は 5 試験が別々の area に散ると各 area で 1 件になる
4. 10 分窓は速い (0.1〜0.4 時間) が、植えた最初の数時間は参照が全 pass で盲目 (3 ビルドの植え込みで境界 9〜14 個)。C18 の問題がそのまま出る
5. 1 area の植え込みが 17/20 に留まるのは、ラベルを一様に選ぶので試験の少ない area を引いた回だと見ている (確かめていない)

**次** (どれも user が決めること)
- C21 (提案): 1 試験の回帰は、窓の pass 率ではなく「同じ試験が同じコードで続けて落ちる」(C13 の規則そのもの) で拾うのが筋。植えた回帰を 360/360 regression と呼んだ規則を、流れに沿って 2 ビルド目で名乗る形にする案
- C19: 本番の定数を決めるなら、1 時間窓 × 参照 30 窓・3 ジョブを 1 本・鮮度ゾーン 34 時間がこの測定での最良。保持の遅さはもう障害ではない
- 案 a (presubmit) は、C21 をどうするか決めてからでよい


## 2026-11-17 (8) — C21: 1 つの試験が続けて落ちることを流れに沿って名乗る検出器。植えた回帰は 180/180、記録 89 日での名乗りは 2 件 (うち 1 件が誤)

user「ok continue」(判断箇所への推奨を承認)。台帳を反映: C21 を決定 (規則を流れに沿って走らせる検出器を作り先に測る・窓の統計とは別の名乗り)・C19 を opt-in の構成と「同時多発」の名乗りで決定・C18 を保留 (再開の条件 = 短い窓のビューを本番に持つと決めたとき)。出力は `data/logs/prow-persist-20261117.txt`。試験 703 件 (+9)。判定も主張も無い。

**規則** (`prow-persist.ts` の頭。検出器をどのデータにも流す前に固定)
- 結果は C13 と同じ (ジョブごと・試験ごと、fail / pass / 無し。無しは飛ばす)
- ビルド B で試験 T が fail し、(1) T の直前の結果が fail (B は失敗の連なりの 2 ビルド目)、(2) その時点までにどのビルドも B の commit でも直前のビルドの commit でも T を通していない、(3) 2 つのビルドのどちらでも T の別の件が pass していない、なら「持続」と名乗る。1 つの連なりにつき 2 ビルド目で 1 回だけ。名乗りが知られるのは B の終了時刻
- C13 の regression から未来を除いたもの。同じ commit で後から pass が出る (C13 が flaky と読む) ケースは、この規則からは見えない。その代償を測るのが目的

**記録 89 日 (3 ジョブ・7,242 ビルド)**
- C13 の真値: エピソード 689 = regression 1・isolated 89・flaky 599。長さ 2 以上は 18 (うち flaky 17)
- 名乗り **2 件**: e2e の唯一の regression (C13 と同じ 3 ビルドの KubeProxy の試験) と、integration の flaky 1 件 (誤名乗り)。長さ 2 以上の flaky 17 件のうち誤って名乗ったのは 1 件。名乗りのあった日は 2/89
- 09-06〜07 の同じ commit の 5 ビルドで 14〜28 試験が続けて落ちた固まりからは名乗りが 0 件。理由は、同じ commit のほかのビルドで通っていたためと見ているが、確かめていない。固まりは窓の統計の側 (C19) で拾う
- 件数が少ない (regression 1・誤 1)。精度の数字にはならず、「89 日で誤名乗りが 1 件」までしか言えない

**C20 と同じ切り出しの植え込み (3 ジョブ × 20 開始 × 3 大きさ = 180、3 ビルド)**
- 180/180、対象の試験の 100% が名乗られた。遅れは最初の植えた失敗から名乗りまで中央値 1.2〜1.6 時間・最大 1.7 時間 (2 ビルド分 + 実行時間)
- **これは自明に近い**: 植え込みの定義 (連続するビルドで落とす) と検出の規則が同じ形で、拾えるのは構成上。言えるのは遅れと、記録での誤名乗りの少なさだけ。本物の回帰が「同じ commit の途中で直る」「間欠的に落ちる」形だと、この規則は 2 ビルド目では名乗れない (本物の姿は案 a の presubmit でしか見えない)
- 長さ 12 の植え込みは 3 と同じ数字になるので、3 だけ回した (検出器は 2 ビルド目で名乗り、以降は黙る)

**結論**
- 窓の統計が拾えなかった 1 試験だけの回帰 (C20: unit 4〜6/20、integration 6〜9/20) を、流れに沿った規則は 2 ビルド分の遅れで拾い、記録では 89 日に誤名乗り 1 件
- 窓の統計 (5 試験以上・固まり) と持続の規則 (1 試験) は拾う形が違い、重ならない。2 つの名乗りで役割が分かれる
- 灯台の出力にするか・どこに置くかは C22 (提案)。検出器はビルドの並びと commit を前提にし、`test_result:v1` の事象だけでは足りないので、ドメイン非依存の層に入れるのは筋が悪い

**副産物**: 植え込みの開始ビルドの選び方を `pickPlantStarts` として `prow-plant.ts` に出した (C20 の起動口は同じ手続きに置き換え、`--per-job 2` の出力が移し替えの前後で一致)。

## 2026-11-19 — C19: 試験の流れ向けの定数を opt-in のプロファイルにし、package が失敗数と同時多発を名乗るようにした

user「ok do 19」。C19 の完了条件 4 つを実施。

**作ったもの**
- `stream-profile.ts`: 起動時の定数の束を名前で選ぶ。`mock` は index.ts が出荷してきた定数そのまま (10 s・1 s のビュー、鮮度ゾーン 2 分、疎化つき参照ゾーン 20 分、履歴 1 時間)。`test-stream` は C12/C13/C20 が測った構成 = 1 時間窓・`reference_windows` 30・鮮度ゾーン 34 時間 (観測 3 窓 + 参照 30 窓 + 余り 1 窓)・疎化つき参照ゾーンなし・3 ジョブを 1 本 (ジョブ別・area 別は C20 で悪化)。選ぶのは環境変数 `LIGHTHOUSE_PROFILE` (未設定 = `mock`、未知の名前は起動時に例外)。
- 再生の `1h-fresh` の腕を、このプロファイルから作る (`wiringFromProfile`)。測った構成と動かす構成が同じ数字から出るので、2026-11-10 の監査が見つけた「検証した構成と出荷した構成のずれ」が起きない。試験で固定。
- `CurationOptions.failureCount` (opt-in): package に `failures` = 観測した窓ごとの失敗した試験の数と、閾値以上の窓 (`bursts`)。窓要約の count × (1 − mean) から数える (値が 0 か 1 のときだけ厳密。重みつきの窓・0.5 を含む窓は `unjudgedWindows` に数え、静かとは読まない)。参照が使えない package でも名乗る (窓自身の数なので)。採点・閾値・タイルは何も動かず、オプションなしの package はビット一致。原因は名乗らない (欄は `burstAt`・`windows`・`bursts`・`unjudgedWindows` だけ)。閾値 10 は 89 日の記録の読み (10 件以上が同時に落ちた 10 ビルドに失敗の 31%) で、統計ではない。
- `test-stream` では `$F` の行を宣言しない (1 時間窓で予見は測っていない)。`GET /forecast` は「宣言なし」と答える。

**完了条件**
1. opt-in で選べ、選ばないときの出力は同一: `mock` の定数は SHIPPED_WIRING と一致する試験・他の腕は `failureCount` を持たない試験・`failureCount` なしの package が従来とビット一致する試験。`LIGHTHOUSE_PROFILE=test-stream` で実サーバが起動し警告なし (live で確かめたのは起動と `/status`・`/forecast`。1 時間窓が埋まる時間は流していない)。
2. 89 日の再生 (3 ジョブ・7,242 ビルド・7,290,630 事象・失敗 717): 盲目 0.6% (12/2,134)・失敗の無い区間の警報 0/1,082・10 件以上の窓 10/10。`run-prow-truth-report` の `1h-fresh`・`1h-fresh-by-job` の節は 11-17 の出力と一字違わない (他の 2 腕は 11-17 の出力に無かったので比べていない)。
3. 失敗数と同時多発: package が名乗った 10 窓は、事象から数えた 10 窓と窓も件数も一致 (取りこぼし 0・食い違い 0)。盲目の package の中でも名乗る。
4. 試験 718 件 (+15)。README・CLAUDE.md・台帳を合わせた。

**メモ**
- 89 日の `run-prow-replay-report` は `--max-old-space-size=6144` でも 4 GB 既定でも落ち、10240 で通った (空きメモリ 6 GB 台の機械で)。再生が 7.3M 事象を 2 つの配列 (読み込んだ事象と変換後) で持つためと見ている (測っていない)。truth の報告は 6144 で通る。3 週分の README の手順は変わらない。メモリの増えた原因が今回の変更かは、変更前の出力と比べていない。
- 本番のライブで 1 時間窓の package が実データで動く姿は未確認 (流れが Prow の記録で、ライブの入口が無い)。C22 の前に要るのは、記録を流す入口か本物の回帰での姿 (案 a)。

## 2026-11-22 — レビュー: 直近の成果が CLI に閉じ、観測層と判断層がまだ繋がっていない。提案 C23〜C25 を起票 (実装なし)

user「直近の実装でもあまり進捗というか使えるシステムには遠いようなのだ、レビューをして改善案があればして欲しい」「観察と推奨として記録を残してやってくれ 起票できることはしてよい」。過去の記録 (`ROADMAP_BRIEF.md`・`LIGHTHOUSE_MODEL.md`・台帳) と本番配線 (`index.ts`・`dashboard.ts`・`rule-brain.ts`・`claude-brain.ts`・`testor-adapter.ts`・`dashboard/app.js`) を突き合わせた。コードは変えていない。

**観察 (使えるシステムに遠く見える 4 つの断絶)**
1. **入口と出口の断絶 (直近の成果が CLI の報告に閉じている)**: C19 で `LIGHTHOUSE_PROFILE=test-stream` (1 時間窓・`reference_windows` 30・鮮度ゾーン 34 時間・`failureCount`) が `stream-profile.ts` に入り、2026-11-10 の監査の 1 (検証した定数と出荷した定数のずれ) は解消された。しかし `index.ts` は `LIGHTHOUSE_PROFILE=test-stream` で起動しても `MockStreamGenerator` (50 evt/s の乱数) を流すだけで、記録済みの Prow の流れ (`data/prow/`) や外部の試験結果を本番サーバ (`index.ts` → `DashboardServer`) に流す入口が無い (2026-11-19 のメモ末尾)。さらに `dashboard/app.js` は C3 の量チャネルや C5 の `$F` の較正までは描画しているが、C19 で足した `SnapshotPackage.failures` (窓ごとの失敗数と同時多発 `bursts`) も C21 の試験ごとの持続 (`PersistenceDetector`) もまだ画面に出していない。C17〜C21 の成果がすべて `run-prow-*-report.ts` のコンソール出力で止まっている。
2. **観測層と判断層の断絶 (`index.ts` の中で 2 本のパイプラインが並走している)**: 今、`index.ts` の事象の流れは 2 つの独立した系統に分かれている。
   - **系統 A (観測層)**: `RetentionBuffer` → `WindowHistory` → `Comparator` → `SnapshotCurator` (`$Q` のレンズ・Šidák・連続性補正・2 値厳密裾・variogram・MDE・量チャネル・`failureCount` を持つ `SnapshotPackage`)。**これを読んでいるのは SSE の配信 (`dashboard.broadcast`) と shadow ログの事後裏取り (`isReroutedAgentBacked`) だけ**。
   - **系統 B (Brain 判断層)**: `TestorAdapter` (`$Q` を読まない 5 秒固定窓、`index.ts` L158) → `STSnapshot` → `RuleBrain` / `ClaudeBrain`。
   2026-08-18 (L3) で「ゲートはコード側 (curator) に置き、Brain にはレンズ選択を渡す (未実装)」、2026-09-27 の実地レビューでも「curator が持っている較正と『沈黙か盲目か』の規律が、判断を出す側に届いていない」と記録されたが、その日は `RuleBrain` の 5 秒窓 EWMA に `SE_Z = 3.5` を足す処置で閉じたため、primary の判断経路は今も `SnapshotPackage` を一切読んでいない。結果として、`LIGHTHOUSE_PROFILE=test-stream` (1 時間窓) で動かしても `TestorAdapter` は 5 秒窓・`RuleBrain` は 1 秒 tick と 5 秒窓前提 (RC の提案も `REPLAY_FINE_WINDOW_MS = 1000` の 1 秒窓固定) のままで、実 CI の流れを通しても Brain は動かない (1 秒窓は C17・C12 で 100% 盲目)。
3. **粗窓の検知と遡及的再観測 (RC) の未結線**: C20 で「常時から `group_by` (ジョブ別・area 別) に分けると Šidák の family が膨らみ参照も薄くなって検出力が落ちる。3 ジョブを 1 本にした 1 時間窓が一番よい (5 試験の回帰 60/60・同時多発 10/10)」と分かった。一方、3 ジョブ 1 本の粗窓で下向きタイル (`dip` / `step_down`) や同時多発 (`failures.bursts`) が出ただけでは、どのジョブ (`agentId`)・どの領域 (`domain` / `area`) が落としたかは分からない。「普段は合算の 1 時間粗窓で静かに見張り (誤警報 0・検出力最大)、発火した窓の区間 `[fromTs, toTs]` だけを `group_by` つきのレンズで遡及再観測 (replay) して原因のジョブ・領域を掘り出す」のが灯台モデル (`LIGHTHOUSE_MODEL.md` §5) の本領であり C20 の統計的制約を解く形だが、まだ 1 段目をハーネスで数えただけで 2 段目の replay に繋がっていない。
4. **データ源の陽性の少なさ**: Prow の定期 3 ジョブ (merge 後の master) は 89 日で真の回帰が 1 件しか無く (C13)、残りは flaky (599) と同時多発の固まり (10 ビルド)。C20・C21 の検出力は植えた回帰でしか測れていない (C21 の 180/180 は規則の定義上ほぼ自明)。本物の回帰が入る流れ (presubmit = PR の merge 前検査、または自前の試験実行) で確かめる段階が残っている。

**推奨 (過去の規律・既定 `mock` のビット一致を壊さずに結線する順序)**
1. **入口と画面の結線 (`C23` 新規提案 + `C22` の具体化)**:
   - 先に、`LIGHTHOUSE_PROFILE=test-stream` で記録済みの Prow の流れ (`data/prow/`、または外部の試験結果) を本番サーバ (`index.ts` → `DashboardServer`) に流せる再生/投入の入口を作り、`dashboard/app.js` に C19 の `SnapshotPackage.failures` (窓の失敗数と同時多発 `bursts`) を表示する (`C23`)。時計は事象の時刻 (`ts`) で進める。
   - `C22` (試験ごとの持続 `PersistenceDetector` の置き場所) は、ビルドの区切りと `commit` を前提にしていて `test_result:v1` の事象だけでは足りないため、**ドメイン非依存の `SnapshotCurator` / `lens.ts` には入れず、試験の流れ向けのドメイン層に置いて `GET /persistence` と SSE ペイロードの別欄に出し、`dashboard/app.js` に並べる**形を推奨する。
2. **観測層と Brain の再観測の結線 (`C24` 新規提案)**:
   - 2026-08-18 (L3) と 2026-09-27 からの宿題である「curator の `SnapshotPackage` を引き金にして Brain がレンズを操作する」を `test-stream` (または opt-in) で繋ぐ。
   - 合算の 1 時間粗窓の `SnapshotPackage` に下向きタイル (`dip` / `step_down`) または同時多発 (`failures.bursts`) が出たとき、その窓の `[fromTs, toTs]` に対して `group_by: ["agentId"]` (ジョブ別) や `group_by: ["domain"]` (領域別) の `replayRequest` を自動で出し、「合算粗窓で異常検知 → 遡及再観測で落ちたジョブ・領域を特定」の 2 段ループを本番の配線と UI で動かす。
3. **本物の回帰がある流れでの確認 (`C25` 新規提案)**:
   - 上の配線が動いた上で、Prow の presubmit (PR の merge 前検査、2026-11-17 (7) の案 a) または自前の試験実行 (`npm test` 等の結果投入) を通し、植え込みでない回帰に対して粗窓 + 再観測 (`C19` + `C24`) と試験ごとの持続 (`C21` + `C22`) がどう名乗るかを確かめる。

**起票・整備 (台帳、実装なし)**: 別の AI にそのまま実装を依頼できるよう、推奨順に `## 予定` を `C23 → C22 → C24` とし、それぞれに `#### 完了条件` を付けた (`C23`: 記録流を本番サーバと UI に流す入口と C19 の画面表示、`C22`: 持続の名乗りをドメイン層・`GET /persistence`・SSE・UI に置く、`C24`: 粗窓発火からのグループ別自動 replay、`C25`: 本物の回帰がある流れでの確認 = `保留(C24 の後)`)。

## 2026-11-22 (2) — C23: 記録済みの Prow の流れを本番サーバと dashboard に流す入口と C19 の画面表示

**作ったもの**
- `prow-live.ts`: 取り込み済みの `data/prow/` の日 (`loadProwRange` で検証・未取り込みの日を含む範囲は拒否) を仮想時計で保持し、時刻が来た事象を順に渡す `ProwLiveSource` と `prowEventExtractor` (`prowLensEvent` そのまま、job = `agentId`・SIG = `area`)。
- `index.ts`: 環境変数 `LIGHTHOUSE_SOURCE=prow` (既定 `mock`、未知の名前や `LIGHTHOUSE_PROFILE=test-stream` 以外との組・日付欠落・`BRAIN_MODE !== "rule"` は起動時に例外) で、`MockStreamGenerator` の代わりに `ProwLiveSource` を仮想時計 (`PROW_REPLAY_SPEED` 既定 `3600` = 1 時間/秒) で `RetentionBuffer` → `WindowHistory` → `Comparator` → `DashboardServer` に流す。既定 (`mock`) の動作・出力は不変。
- `dashboard.ts`: `livePackage(ts)` を切り出し、`replayStatus` が渡されたときは `/status` と SSE (`/events/snapshot`) に `replay` の進捗 (`virtualNow`・`progress`・`fed`/`total`・`finished`) を載せ、`/demo/start` を 409 で拒否 (`streamRunning` は `!replay.finished`)。
- `dashboard/index.html`・`dashboard/app.js`: `SnapshotPackage.failures` (窓ごとの失敗した試験の数と同時多発 `bursts`、原因は名乗らない) を live・replay 両欄に描画 (`failures` の無い `mock` の package では空のまま)。再生時はヘッダのバッジに仮想時刻と進捗を出す。

**確認と完了条件**
1. 試験 (`prow-live.test.ts` 9 件、全体 727 件パス): 仮想時計・単調送出・進捗・不正入力拒否、本番の `DashboardServer.livePackage(t)` が境界ごとに `prow-replay` (`1h-fresh`) と盲目・下向きタイル・同時多発 (`bursts`) が一致すること、`failureCount` 無しでは `failures` が `undefined` のままであること、`/demo/start` 409 と `/status` の `replay` 欄を固定。
2. 実サーバ確認: `LIGHTHOUSE_PROFILE=test-stream LIGHTHOUSE_SOURCE=prow PROW_REPLAY_FROM=2026-10-26 PROW_REPLAY_TO=2026-11-15 PROW_REPLAY_SPEED=43200` で起動 (1,745 ビルド・1,774,055 事象・欠落 0)、`/status` の進捗と `/events/snapshot` SSE の 11 配信 (`scored: 11`, `blind: 0`, `haveFailures: 11`)、`node --check dashboard/app.js` を確認。
   **注 (2026-11-22 (6)、C26)**: 速度 43200 (12 時間/秒) では live の観測区間 (直近 3 窓) を tick ごとに 12 窓ずつ飛び越えるので、窓の約 3/4 は一度も採点されていない。「11 配信」はその条件の数。今はこの速度は起動時に拒否される (上限 7200)。
3. README・CLAUDE.md・devlog・台帳を合わせた。次は C22 (持続の名乗りを本番サーバと UI に配線)。

## 2026-11-22 (3) — C22: 試験ごとの持続の名乗りをドメイン層・`GET /persistence`・SSE・dashboard に配線

**作ったもの**
- `prow-live.ts` (`ProwPersistenceFeed`): `PersistenceDetector` (`prow-persist.ts`) をドメイン非依存層 (`SnapshotCurator` / `lens.ts`) に入れず、試験の流れ向けのドメイン層として仮想時計に載せた。ビルドは `scheduledMs` 順で検出器に渡し、各名乗り (`Announcement`) は `atMs` (`finishedMs`) に達した時点で初めて表に出す (`loadProwLive` が同じビルド列から生成)。
- `dashboard.ts`: `GET /persistence` を新設 (非稼働時は `GET /brain` と同じく 200 `{ active: false, announcements: [] }`、稼働時は `{ active: true, announcements }`)。SSE (`/events/snapshot`) のペイロードにも `SnapshotPackage` とは別のトップレベル欄 `persistence` として載せる (`mock` 時は省略、既存出力とバイト一致)。あわせて `sseHeaders` に `res.flushHeaders()` を足し、SSE 接続直後にヘッダが返るようにした。
- `index.ts`: `LIGHTHOUSE_SOURCE=prow` 時に `prowPersistence.advanceTo(vnow)` を tick ごとに進め、新たな名乗りをログ出力しつつ `DashboardServer` に渡す。
- `dashboard/index.html`・`dashboard/app.js`: `#panel-persistence` (`mock` 時は `hidden`) を追加し、`job`・`testId`・`buildId`・`firstBuildId`・時刻 (`atMs` / `firstMs` UTC) を描画。

**確認と完了条件**
- 試験 (`prow-live.test.ts` +2 件、全体 729 件): `ProwPersistenceFeed` が `atMs` まで名乗りを伏せ、全ビルド通過後に `detectPersistence` と完全一致すること、`GET /persistence` と SSE (`/events/snapshot`) が `SnapshotPackage` の外に一致する名乗りを出し、`mock` では `active: false`・SSE 欄なしであることを固定。
- README・CLAUDE.md・devlog・台帳を合わせた。次は C24 (粗窓発火を契機にしたグループ別自動 replay)。

## 2026-11-22 (4) — C24: 粗窓の発火を契機にグループ別の遡及的再観測を自動で回す

**作ったもの**
- `coarse-replay-trigger.ts` (`CoarseReplayTrigger`): 粗窓の `SnapshotPackage` から下向きタイル (`dip`・`step_down`、`referenceUsable` 時) または同時多発 (`failures.bursts`、盲目時も含む) の窓区間 `[start, end)` を拾い、同一区間の重複発火を抑止 (`seen` 集合、上限 1024 で古い順に破棄) したうえで、`group_by: ["agentId"]` (設定可)・`align: "epoch"`・`fromTs: start`・`toTs: end - 1` の `replayRequest` を返す。同一窓で dip と burst が両方出た場合は 1 件にまとめる。
- `index.ts`: `profile.name !== "mock"` (`LIGHTHOUSE_PROFILE=test-stream`) のときだけ `CoarseReplayTrigger({ groupBy: ["agentId"] })` を生成し、`compare:test_result:v1#fine` にも `profile.coarseCompare` (`reference_windows: 30`) を宣言 (これがないと 1 時間窓の grouped replay が 1 窓参照に落ちて盲目になる)。tick ごとに `dashboard.livePackage(snapshot.ts)` を評価して `decisions` に載せ、既存の `replayRequest` 経路で `Comparator.compare` → `dashboard.broadcastReplay` に流す。既定 (`mock`) の `RuleBrain` (AR/CG/RC) の動作・出力は一切不変。

**確認と完了条件**
1. 試験 (`coarse-replay-trigger.test.ts` 4 件、全体 733 件パス): dip/step_down のみ発火 (spike/baseline 無視)・盲目時の burst 発火・重複抑止と dip+burst の統合・3 ジョブ合成流での 2 段ループ (合算粗窓で検知 → 自動 `group_by: ["agentId"]` replay → `/events/decisions` SSE の `replay_snapshot` で `ci-e2e` のみに帰属) を固定。
2. 実データ確認 (2026-08-30〜09-09 の 11 日・3 ジョブ・873 ビルド、09-01 の 58 件および 09-06〜07 の同時多発を含む区間): 本番配線 + `CoarseReplayTrigger` で **発火 13 窓 (うち同時多発 9 窓 = 9/9)**、自動 `group_by: ["agentId"]` replay の下向きタイルによる帰属 **12/13 (同時多発は 9/9)**、帰属先はすべて **`ci-kubernetes-e2e-gci-gce`** (他 2 ジョブへの誤帰属 0)。
   **注 (2026-11-22 (5)(6)、C28)**: この区間の固まりは C13 で e2e-gci-gce のものと分かっていたので、これは配線確認 (既知の 1 ジョブの固まりを指した) であって、ジョブを見分ける力の証拠ではない。見分ける力は C28 の植え込みで測った。
3. README・CLAUDE.md・devlog・台帳を合わせた。C23・C22・C24 の 3 項目を完了し、C25 (本物の回帰がある流れでの確認) を `保留(C24 の後)` から `提案` に戻した。

## 2026-11-22 (5) — C22〜C24 の評価: 配線は妥当、C24 の帰属の数字は識別の証拠ではない。C26〜C28 を起票 (実装なし)

user「外部AIから知見と実装があるはず、確認して評価を」。8a9c695〜1328e67 の 4 コミットを読み、試験 733 件のパスを確認した。レビューの診断 (成果が CLI に閉じ、`SnapshotPackage` を Brain が読まない) は正確で、既定 `mock` の不変・opt-in・起動時の例外・C22 をドメイン層に置く判断・C23 のライブ package と C12 再生 (`1h-fresh`) の一致の固定は既存の規律どおり。見つけた問題は 3 つ。

1. **C24 の「帰属 12/13・誤帰属 0」は識別の証拠になっていない**: 確認区間 08-30〜09-09 は既知の固まり (09-01 の 58 件・09-06〜07) を含むように選ばれ、その固まりが全部 e2e-gci-gce であることは C13 の節 (2026-11-17 (6)) で分かっていた。失敗が 1 ジョブにしか無い窓でそのジョブを指しただけで、他のジョブが落ちる窓を 1 つも含まないので誤帰属 0 は自明。実データ確認の速度とスクリプトも記録に無く再現できない。**この数字は「配線確認 (既知の 1 ジョブの固まりを指した)」として読む** → C28 で他ジョブへの植え込みで測る。
2. **`PROW_REPLAY_SPEED` が大きいと窓を黙って飛ばす**: `livePackage` は直近 `LIVE_REFERENCE_WINDOW_COUNT` (3) 窓だけを採点し、tick は 1 秒。1 時間窓なら速度 10800 (3 時間/秒) を超えると採点されない窓が出て、C24 の自動 replay もそこでは発火しない。C23 の実サーバ確認は 43200 (12 時間/秒) で、窓の約 3/4 は一度も採点されていない (「11 配信」はその条件の数)。既定の 3600 は安全 → C26。
3. **自動 replay がライブの `$Q` 行を書き換える**: `CoarseReplayTrigger` の `replayRequest` は既存経路で `registry.set("observe:test_result:v1#fine", …)` を通るので、replay のたびに細窓のライブビューが 1 時間窓・`group_by: agentId` に変わったまま残る。replay は保持データを別レンズで見直すことで、ライブの状態を変える副作用は意図と違う。prow 入力では RuleBrain が何もしないので実害は画面だけ → C27。

順序は C26 → C27 → C28 (測る前に入口と副作用を直す)。C25 (本物の回帰の流れ) はその後。

## 2026-11-22 (6) — C26・C27・C28: 再生速度の上限、自動 replay の専用行、植え込みでの帰属

user「do and 出来る所は調整を no team」。(5) で起票した 3 件を順に実装した。試験 742 件 (+9)。

**C26 再生速度の上限**: `maxReplaySpeed(windowMs, observedWindows, tickMs)` (`prow-live.ts`) = (観測窓数 − 1) × 窓幅 ÷ tick。1 窓分は tick の遅れの余裕 (上限ちょうどで tick/(n−1) 遅れても全窓が採点される)。`index.ts` は `LIGHTHOUSE_SOURCE=prow` でこれを超える `PROW_REPLAY_SPEED` を起動時に拒否し、上限を名乗る (1 時間窓で 7200)。試験: 上限ちょうど・tick を交互に最大まで遅らせても 21 日の全窓が観測区間に入る、43200 では 7 割超の窓が採点されない。tick ごとに飛ばした境界をまとめて採点する案は、1 tick の費用と SSE の形が変わるので採らなかった。

**C27 自動 replay の専用行**: `CoarseReplayTrigger` の既定の scope を `observe:test_result:v1#regroup` (`COARSE_REPLAY_VIEW`) にし、`index.ts` は C24 で `compare:#fine` に足した 30 窓参照を `compare:#regroup` へ移した。自動 replay はライブの `#fine` の `$Q[observe]` / `$Q[compare]` 行を書き換えない (試験で固定)。replay の package は 30 窓の参照を名乗る。RuleBrain の RC が `#fine` に書く経路 (L2 の書込面) は不変。

**C28 帰属を植え込みで測る**: `prow-attribution.ts` (`replayCoarseThenRegroup`・`classifyAttribution`) と起動口 `run-prow-attribution-report.ts`。`replayThroughShippedWiring` に `onPackage` の口を足し (既存の集計は不変)、本番と同じ部品の並びで、境界ごとに粗窓の package を `CoarseReplayTrigger` に渡し、決定ごとにその窓を同じバッファから `group_by: ["agentId"]` で再観測する。規則は計測の前に固定: 名乗り = 窓を覆う下向きタイルのグループ、真値 = その窓に植えた失敗があるジョブ。exact / partial (真の一部だけ) / extra (真と偽が混在) / wrong (偽だけ) / none (何も名乗らない)。植えない slice で既に発火した窓は coincided として除く。

範囲 2026-10-26〜11-15 (C20 と同じ 21 日・1,745 ビルド)、種 20261122、各ジョブ 20 起点、植え込みは 3 ビルド、全境界を評価 (C26 の上限以下の再生と同じ)。出力は `data/logs/c28-attribution-20261122.txt`、同じ引数で再実行して出力が一致することを確認。

| 植えた先 / 大きさ | exact | partial | extra | wrong | none | 発火せず | coincided | 遅れ中央値 |
|---|---|---|---|---|---|---|---|---|
| unit / 1 試験 | 1 | 0 | 0 | 0 | 4 | 14 | 1 | 1.9 h |
| unit / 5 試験 | 15 | 0 | 0 | 0 | 5 | 0 | 0 | 0.3 h |
| integration / 1 試験 | 1 | 0 | 0 | 0 | 4 | 14 | 1 | 2.5 h |
| integration / 5 試験 | 18 | 0 | 0 | 0 | 2 | 0 | 0 | 0.8 h |
| e2e / 1 試験 | 6 | 0 | 0 | 0 | 5 | 9 | 0 | 1.4 h |
| e2e / 5 試験 | 17 | 0 | 0 | 0 | 3 | 0 | 0 | 0.6 h |
| unit + integration / 1 | 0 | 1 | 0 | 0 | 16 | 3 | 0 | 1.3 h |
| unit + integration / 5 | 11 | 5 | 0 | 0 | 4 | 0 | 0 | 0.3 h |
| unit + e2e / 1 | 0 | 5 | 0 | 0 | 11 | 4 | 0 | 1.1 h |
| unit + e2e / 5 | 15 | 1 | 0 | 0 | 4 | 0 | 0 | 0.3 h |
| integration + e2e / 1 | 1 | 8 | 0 | 0 | 9 | 2 | 0 | 1.4 h |
| integration + e2e / 5 | 18 | 1 | 0 | 0 | 1 | 0 | 0 | 0.8 h |

対照 (植えない 21 日): 発火 9 (同時多発 0)、名乗り none 7・e2e 2。

読み:
- **誤帰属は 0** (wrong・extra は全 240 植え込みで 0)。名乗ったときは、植えたジョブの中からだけ名乗る。外れ方はすべて「名乗らない (none)」= 盲目側に倒れる。
- **5 試験の回帰は粗窓では 120/120 発火**し、そのうち正しいジョブだけを名乗ったのは 1 ジョブで 50/60 (75〜90%)、2 ジョブ同時で 44/60 (55〜90%)。残りは none か partial (片方だけ)。none になるのは、ジョブ別にすると family が 3 倍になり参照も薄くなる (C20 の制約がそのまま再観測の段にも効く)。
- **1 試験の回帰は粗窓自体がほぼ発火しない** (C20 と同じ: 窓に 1 件 = flaky と同じ大きさ)。発火しても名乗らないことが多い。
- 対照の発火 9 のうち名乗ったのは 2 (e2e)。植えない記録では、粗窓の発火のほとんどはジョブ別に分けると根拠が足りなくなる大きさ。
- C24 の「12/13」は既知の固まりの配線確認として読み替えた (2026-11-22 (4) の節に注記)。

次: C25 (本物の回帰がある流れ) の判断待ち。

## 2026-11-25 — C25 の方針決定: 1 本の統合ブランチ上の本物の回帰で検証を閉じ、その後で実用入口 (C30) へ

user が推奨案 (案 3、2 段構え) を承認。

**落とし穴の整理**
- **Prow presubmit** は無関係な多数の PR が並行して走るため、「1 本の統合ブランチの時系列 (C19)」と「同じコードの連続 2 ビルド (C21/C22)」の前提がそのままでは崩れる。
- **自前の試験実行 (`npm test` 等)** は実用化の最短距離だが、不定期で実行数が少なく、検出力・誤警報率を測る母数にはなりにくい (時間窓が空だらけになりやすい)。

**決定した進め方 (台帳 `## 予定`: `C25 → C29`、`C30` は `保留(C29 の後)`)**
1. **C25 (決定・着手可)**: 1 本の統合ブランチ上で本物の回帰が流れる 2 候補 — **(1-A) Prow の非ゲート定期ジョブ (slow / serial / alpha / feature 等、既存 `prow-import.ts` で取得可)** と **(1-B) Mozilla Treeherder `autoland` (C16 の控え、人の付けた分類 `fixed by commit` / `intermittent` / `infra` 付き)** — を小標本で実地確認し、1 本に決める。
2. **C29 (`ブロック(C25 の後)`)**: 選んだデータ源を 2 週間以上取り込み、本番と同じ配線 (C19・C21/C22・C24/C28) で本物の回帰に対する検出率・遅れ・誤名乗り・誤帰属を測り、検証フェーズを閉じる。
3. **C30 (`保留(C29 の後)`)**: 検証を閉じたあと、自前の試験実行・CI 結果をリアルタイム投入できる入口 (`POST /ingest/build`) を作って実用化へ繋ぐ。

## 2026-11-25 (2) — 実装以外の整備の棚卸し: C31〜C33 を起票 (提案・実装なし)

user「実装以外の整備があればそれも起票を」。リポジトリ内のドキュメント・スキル・ローカルデータを点検し、次の 3 件を `状態: 提案` として台帳に起票した。

1. **C31 (`CLAUDE.md` のスリム化)**: 84 KB (715 行)、27 行目の 1 セルだけで 8,000 文字超。毎セッション・全ワーカーで常時読み込まれるトークンの大半を占めている。過去の時系列詳細は devlog に逃がし、現在地・ファイル地図・不変条件・起動手順に圧縮する案。
2. **C32 (`ROADMAP_BRIEF.md` のアーカイブ分割)**: 単一ファイルで 637 KB (7,171 行)。完了済みの Phase 0/1・L1〜L5 および Wikimedia/OTel 較正期間を `docs/devlog/archive/` に切り出し (1 バイトも捨てない)、冒頭に索引を置いて現行フェーズを追記先にする案。
3. **C33 (運用ドキュメント・スキルの最新化とローカル残骸の棚卸し)**: `README.md` の古い記述 (350 行目「次は C16・C17」、C26 速度上限・C22 `/persistence`・C28 起動口の抜け)、`run-lighthouse` スキルの `test-stream` / `prow` 未反映、`wiki-collector-ops` スキルの停止済み明記、および untracked の `data/wikimedia/` (4.46 GB)・`data/otel*` (2.24 GB)・`server/strategy-b-*` の扱い (削除可否は user 承認)。

## 2026-11-25 (3) — C31: `CLAUDE.md` を 84 KB・715 行から 11 KB・144 行へスリム化

user「C31 を最初にやる」。常時読み込みの `CLAUDE.md` から、このログと重複していた過去の時系列 (L1〜L5・較正期間の第 1〜5 段階・F2・C2〜C10 など、旧 250〜700 行目) と、8,000 文字超の状態表のセルを削った。

- 削る前に、旧本文の主な節の語 (対策A・isScorable・decay_anchor・lensGate・2026-08-25・2026-09-27・H-clean・ForecastMonitor ほか) がこのログに存在することを grep で確認した。全文は `git show 2cab5b2:CLAUDE.md` に残る
- 残したのは、現在地 (2026-11-25)・起動/テスト手順 (`npm test` は `dist/*.test.js`・`BRAIN_MODE=claude` は実課金)・ディレクトリ地図・不変条件・常設ルール・`@CLAUDE.local.md`
- 不変条件は節ごとの経緯ではなく規則として書き直した: 既定の出力をバイト同一に保つ opt-in・`count` は実保持事象数のまま・採点可能性の述語は 1 つ・沈黙と盲目の区別・読み手のないガードを作らない・規則は測る前に固定し使用済みの保留は探索データ・発火は curator でレンズ選択だけ LLM・primary は RuleBrain
- 経緯を引く方法を冒頭に書いた (`grep -n "^## " ROADMAP_BRIEF.md` で見出しを引き、該当節だけ読む)

## 2026-11-25 (4) — C32 は見送り、C33 は文書の最新化に絞って実施 (`data/` は残す)

user「新しく出した項目を先に評価して」→「yes continue」。C31 の後で C32・C33 を見直した。

- **C32 見送り**: 起票の理由 (重さ) の大半は常時読み込みの `CLAUDE.md` で、C31 で解消した。devlog は自動では読まれず、見出しを grep して節だけ読むので 1 ファイル 640 KB でも費用はほぼ変わらない。分割すると「ROADMAP_BRIEF.md <日付>」の参照 229 か所 (`server/src` の 51 ファイルのコメントを含む) が索引経由の遠回りになる。利点は全文を読むときだけで、それは避けるべき読み方
- **C33 の起票文の検算**: README 315 行目 (「判断待ち C25」)・350 行目 (「次は C16・C17」) は事実どおり。`run-prow-attribution-report`・`PROW_REPLAY_SPEED`・`/persistence` は状態の行には出ていたので、「抜け」はコマンド一覧と環境変数の表に限った話だった。skill 2 件の指摘は事実どおり
- **実施**: README の上記 4 か所、`wiki-collector-ops` の description と冒頭を「停止済み・参照専用・OS 再起動の後に再起動しない」に (旧 description は「OS 再起動の後に使う」で、停止済みの収集器を再開させる方向に発動しえた)、`run-lighthouse` に `test-stream` + `prow` の節 (起動・速度の上限 7200 = (観測 3 窓 − 1) × 1 時間 ÷ 1 秒 tick・`/status`・`/persistence`・SSE の `replay`/`persistence`/`failures` 欄・自動 replay と `#regroup`)
- **`data/` は消さない**: `data/wikimedia/` (4.4 GB) と `data/otel*` (約 2.2 GB) は第 1〜5 段階の判定の生データで、EventStreams は数日しか遡れず再取得できない。空きは 211 GB で C6 の「100 GiB 未満で古い日から」にも当たらない。`server/strategy-b-*` (33 KB) は対策B (2026-08-17) の課金実測の生出力で残骸ではない。古い `*.pid`・空の `collector.err*.log` は影響が無いのでそのまま

## 2026-11-27 — C25: 本物の回帰がある流れを 2 候補で確かめた。データ源は Treeherder `autoland`

user「ok c25 に進んでくれ」。2026-11-25 の方針どおり、2 候補を小標本で取得して比べた (User-Agent は一般名、認証なし)。標本は `data/ci-samples/` (gitignore 済み)。

**1-A Prow の非ゲート定期ジョブ** — ジョブはビルドの頻度だけを見て選んだ (失敗数は選んだ後に初めて見た): `ci-kubernetes-e2e-gci-gce-slow` (26.6 ビルド/日)・`-alpha-features` (13.3)・`-serial` (5.4)。
2026-11-19〜11-25 の 7 日を既存の `run-prow-import` で `data/ci-samples/prow-nongating/` に取り込み (欠落 0)、`run-prow-truth-report` (C13 の規則のまま) を流した。出力は `data/logs/c25-prow-nongating-truth-20261127.txt`。

| ジョブ | ビルド | 間隔 (中央値) | 実行された試験/ビルド | commit (数ビルドごとに更新) | 失敗 (試験, ビルド) | regression | isolated | flaky |
|---|---|---|---|---|---|---|---|---|
| slow | 184 | 0.9 h | 494 | 28 種 | 3 | 0 | 0 | 3 |
| alpha-features | 93 | 1.9 h | 120 | 26 種 | 0 | 0 | 0 | 0 |
| serial | 38 | 4.4 h | 318 | 16 種 | 3 | 0 | 1 | 2 |

- 7 日・315 ビルドで失敗は 6 件、回帰は 0。ゲートの 3 ジョブ (C13: 89 日で回帰 1) よりさらに静か。e2e は試験の大半が skipped (slow で 85%) で、1 ビルドに走る試験も少ない
- 「非ゲートなら回帰が残る」という見込みは外れた。C29 の母数 (本物の回帰) が 2〜4 週間で数件にも届かない見込み

**1-B Mozilla Treeherder `autoland`** — 2026-11-24〜11-25 の 2 日を取得 (`data/ci-samples/treeherder/c25/`、取得 `th-sample.mjs`・集計 `th-analyze.mjs` も同じ場所)。push の `author`・ジョブの `who`・コミットメッセージは**保存の前に落とし**、push には backout かどうかの真偽だけを残した (保存物にメールアドレスの形が 0 件であることを確認)。出力は `data/logs/c25-treeherder-autoland-20261127.txt`。

- 量: push 495 (212・283/日、間隔の中央値 2 分)・revision 1,040・backout の push 53。ジョブ 178,404 (push あたり中央値 129・p90 425・最大 4,632)、tier 1 が 140,552
- 失敗したジョブ (testfailed・busted・exception) 3,431、うち tier 1 は 2,488。人 (と自動分類) の分類: **fixed by commit 804** (tier 1 は 700)・intermittent 2,137・expected fail 217・infra 5・未分類 (1・6) 258
- fixed by commit は 185 push・294 ジョブ種に付き、3 push 以内で続くものをまとめると **2 日で 26 の固まり** (まとめ方は集計の後に決めた記述用)。どの固まりも 1〜25 push 後 (多くは 10 以内) に backout の push がある
- 試験名: tier 1 の testfailed 2,151 件すべての `bug_suggestions` を取り、1,754 件で `TEST-UNEXPECTED-… | <試験のパス>` が取れた (fixed by commit は 621/658)。fixed by commit の試験は 74 種、1 試験あたり失敗したジョブ 中央値 9・push 中央値 3
- **pass した試験は取れない**。試験単位の名前は失敗の行にしか出ず、ジョブの success は「そのジョブの試験が全部通った」としか言えない (どの試験がそのジョブで走ったかは API に無い。`group_results` は試した push で空)
- **同じジョブが毎 push 走らない**。tier 1 の試験ジョブ 3,251 種は、それぞれ push の中央値 5% (p90 7%) でしか走らず、同じジョブ種の次の実行は中央値 20 push 後 (試験の選び出し。走らなかった push は「通った」ではなく盲目)
- 分類の遅れ: 未分類の割合は 11-24 の push で 60/1,408、11-25 で 198/2,023 (取得は 11-27)。2 日経っても 1 割近く残る
- 過去分: 09-01・09-29・10-13・10-27・11-10 の各日で push とジョブが取れた (C16 では 4-28 の push が空)。2 週間以上は遡って取れる
- 取得の落とし穴: push の一覧は `count` 1000 が上限 (2000 は HTTP 400)。backout は git 移行後 `Revert "Bug …" for causing …` と書かれ、`Backed out` では 0 件になる (直近 200 push で 13/331 revision が `Revert`)

**選択: Treeherder `autoland`**。理由: 本物の回帰が 2 日で 26 の固まり (1-A は 7 日で 0) あり、人の付けた分類 (fixed by commit / intermittent / infra) が導出に頼らない真値になる。1 本の統合ブランチで push が時系列に並び、backout が回帰の終わりを示す。
弱点は粒度 (ジョブ単位。試験単位は失敗だけ) と、ジョブが push ごとに飛び飛びにしか走らないこと。Prow (定期 3 ジョブ・非ゲート 3 ジョブ) は回帰の無い流れとして、植え込みの対照に残す。

**C29 の完了条件はこの選択で成り立つか** — 行ごとに確かめた:
1. 2 週間以上の取り込み・欠落の記録: 成り立つ (過去分あり)。ただし Prow の `days.jsonl` に相当する取り込み器 (取れなかった push を盲目として残す) を `server/src` に作る必要がある。分類の遅れがあるので、取り込む日は数日おいて決着してから (Prow の `PROW_SETTLE_MS` に当たる)
2. 本番と同じ配線に流す: **そのままでは一部が成り立たない**
   - C19 (1 時間粗窓 + 同時多発): 成り立つ。事象 = ジョブの結果 (testId = ジョブ種、agentId・area はジョブの platform / group)。1 時間に約 10 push・数千ジョブ
   - C21/C22 (持続): 規則の「同じ commit で pass が無い」は試験単位では確かめられない (pass が取れない)。ジョブ種単位なら「同じジョブ種の連続する 2 回の実行で落ちる」として測れるが、次の実行が中央値 20 push 後なので遅れの物差しが Prow と違う
   - C24/C28 (粗窓からの自動グループ別 replay): グループの鍵 (platform か job group か) を測る前に決める必要がある
   - 真値: 人の分類を使う (fixed by commit = 回帰、intermittent = flaky、infra は別)。未分類は真値なしとして数え、静穏に入れない
3. 植え込みとの違いの記録: 成り立つ

直しの提案 (C29 の完了条件、user の判断待ち): (a) 事象の単位をジョブにし、試験単位は失敗の名前の補助に留める、(b) 持続の検出はジョブ種単位で「同じジョブ種の連続する実行」に読み替え、遅れは時間と push 数の両方で書く、(c) replay のグループの鍵と真値の対応 (fixed by commit の付いた push・ジョブ種) を計測の前に頭書きに固定する、(d) 取り込み器は Treeherder 用に新設し、tier 1 だけを対象にする。

試験: 742 件 (`snapshot-curator.test.ts` の 1 件が 2 回の `curate()` の `generatedAt` (実時刻) まで比べていて 1 ms ずれると落ちていたので、比較から外した)。

## 2026-11-27 (2) — C29: Treeherder `autoland` の本物の回帰 156 件に対して、本番と同じ配線が何を名乗るかを測った

user「ok do」で C29 の完了条件の直し (a)〜(d) が承認された。取り込み器 `treeherder-import.ts` (起動口 `run-treeherder-import`)・写しと真値 `treeherder-stream.ts`・計測 `run-treeherder-c29-report.ts` を作った。
写し・真値・グループの鍵の規則は範囲を読む前に頭書きに固定し、計測の前にコミットした (`3a9839c`)。それまでに読んだのは範囲外の C25 の標本 (11-24〜25) だけ。

- 範囲: 2026-11-07〜11-22 を取り込み (2,226 push・tier 1 のジョブ 909,165・欠落 0、保存物にメールアドレスの形 0)。採点は 11-09〜11-22 の 14 日で、前の 2 日は参照の助走
- 写し: 1 ジョブ = 1 事象 (success → pass、testfailed・busted → fail、それ以外は事象にせず数える)、ts = ジョブの終わり、testId = ジョブ種、agentId = OS の系統 5 つ、area = job group
- 真値: fixed by commit のジョブを、注記が名乗る修正の revision ごとにまとめて 1 件の回帰。始まり = 最初の失敗ジョブの終わり、直った時刻 = 修正の push が入った時刻
- 出力は `data/logs/c29-treeherder-20261127.txt`。同じ引数の再実行で出力がバイト一致。試験 754 件 (+12)

**流れの形**: 採点範囲の事象 740,572・失敗 16,160 (2.2%)。失敗の分類は regression 6,212・intermittent 8,284・expected 1,198・unclassified 340・infra 126。
回帰は 156 件 (修正の revision が名乗られたのは 155、範囲の前から続く 13 件は除いた)。1 件あたりの失敗ジョブは中央値 17 (p90 96)・ジョブ種 6、**OS の系統を 1 つだけ触るのは 57/156** で、残りは 2〜5 系統にまたがる。
**人 (sheriff) の物差し**: 修正の push は最初の失敗から中央値 0.4 時間 (p90 1.1 時間) で入り、その間に 8 push (p90 28) が積まれる。1 時間窓の半分 (171/332) が回帰の失敗を含み、失敗の無い窓は 22/332 しか無い。

| 読み手 | 回帰の捕捉 | 遅れ (最初の失敗から、中央値・p90) | 遅れ (push 数、中央値) | 修正の push より先 | 誤名乗りの対照 |
|---|---|---|---|---|---|
| A 粗窓の下向きタイル (C19) | 57/156 (36.5%) | 0.8 h・1.5 h | 16 | 16/56 | 回帰の無い失敗窓 12/139 (8.6%)・intermittent だけの窓 3/89・失敗の無い窓 0/22 |
| A 粗窓の同時多発 (10 件以上) | 153/156 (98.1%) | 0.5 h・0.9 h | 11 | 61/151 | 回帰の無い失敗窓 79/139 (56.8%)・intermittent だけの窓 35/89 (39.3%) |
| B ジョブ種の持続 (C21/C22) | 140/156 (89.7%) | 0.2 h・0.7 h | 9 | **105/140** | 名乗り 1,817 (130/日) のうち両方の失敗が回帰でないもの 729 (intermittent 621) |
| C 自動グループ別 replay (C24/C28) | 回帰を含む窓の発火 163: exact 11・partial 48・extra 6・wrong 10・none 88 | — | — | — | 回帰の無い窓の発火 81 のうち 23 が系統を名乗った |

読み:
- **同時多発 (固定の 10 件) はこの流れでは「忙しい時間」の検出器**。窓の失敗は中央値 33 件で、回帰の無い窓の 57% でも発火する。98% の捕捉は、窓の半分が回帰を含む流れで「ほぼ常に発火する」ことの裏返しで、見分ける力の証拠ではない (回帰を含む窓で 95%・含まない失敗窓で 57%)。
- **下向きタイルは静かだが取りこぼす**。精度は 39/51 で、回帰の無い失敗窓での発火は 8.6%。それでも回帰の 37% しか拾わない。参照の 30 窓そのものが回帰を含むので (窓の半分)、回帰の失敗率が「平常」に溶ける。植え込み (C20: 5 試験の回帰は 60/60) との差はここ。小さい回帰 (失敗ジョブ 2〜4) は 3/18。
- **ジョブ種単位の持続が一番効く**。回帰の 90% を中央値 0.2 時間・9 push で名乗り、名乗れたうち 3/4 (105/140) は sheriff の修正の push より先。ただし誤名乗りが多い: 名乗りの 40% は回帰を含まない (intermittent が 2 回続いた 607 件など、1 日 44 件)。Prow の 89 日で誤名乗り 1 件 (C21) とは桁が違う。flaky の多い流れでは、規則 (2 回連続・同じ push に pass が無い) だけでは足りない。仕組み上拾えない回帰 (どのジョブ種も 2 回落ちていない) は 18/156。
- **OS の系統での帰属は弱い**。回帰を含む窓の発火で正しく名乗れたのは exact 11 + partial 48 = 59/163 で、半分 (88) は何も名乗らない。誤帰属 (wrong 10・extra 6) と、回帰の無い窓での名乗り 23/81 が出た。植え込み (C28: 誤帰属 0) と違い、本物の回帰は多くが 2 系統以上にまたがり、系統ごとの参照には他の回帰と intermittent が混ざる。鍵は測る前に固定したもので、この結果を見て鍵を替えると探索になる。

**植え込みとの違い (本物の回帰の癖)**:
- 回帰は例外ではなく常態 (窓の半分)。植え込みは静かな流れに 1 件だけ足すので、参照が汚れない。本物では参照自体に回帰が入り、窓の統計の物差しが鈍る
- 1 件の回帰は複数の platform・ジョブ種に広がる (中央値 6 種・2 系統以上が 99/156)。植え込みは 1 ジョブの中だけ
- 修正が速い (中央値 0.4 時間)。修正の後も、修正前の push の上で走っていたジョブや backfill の失敗が届き続ける。遅れの物差しは「修正の push より先か」が意味を持つ
- intermittent が回帰に混ざる。持続の名乗りの組み合わせに intermittent→regression 119・regression→intermittent 60 があり、真値の境目そのものが揺れる
- 取れなかったものは無い (欠落 0)。分類の遅れは 3 日寝かせることで避けた (未分類は失敗の 2.1%)

**次の提案 (起票)**: C34 同時多発を参照に対する割合で名乗る (固定の件数は流れの規模に依存する)・C35 持続の名乗りに flaky の履歴を持たせる (intermittent の多い流れでの誤名乗り)。どちらも user の判断待ち。グループの鍵の見直しは、C35 の後に要るかを決める。

## 2026-11-27 (3) — C35: 持続の名乗りに flaky の履歴を添えた。確認範囲で、札は回帰と intermittent の連続を分けた

user の決定 (選択肢から): C35 を先に・名乗りは落とさず度合いを添える・確認範囲は C29 の前の 14 日 (10-24〜11-06)。

**機構**: `PersistenceDetector` の opt-in `flakyHistory: { runs: N }` (`prow-persist.ts`)。名乗りに `history: { runs, fails }` = 連続失敗が始まる前 (最初の失敗の手前まで) の、そのジョブ種 (試験) の直近 ≤ N 回の結果を添える。その連続自体の失敗は数えない。N 回に満たないときは `runs` < N のまま出す (盲目を静穏として読まない)。名乗りは 1 件も落とさない。オプション無しの出力は C29 のレポートの再実行でバイト一致。試験 757 件 (+3)。

**手順**: 確認範囲の取り込み (件数と欠落だけを出す) を先に走らせ、その間に使用済みの C29 範囲 (11-09〜11-22) で N ∈ {10, 20, 40} × F ∈ {5, 10, 20}% を探索した。N を伸ばしても分け方は良くならず、履歴不足 (short) が 43 → 107 → 246 件に増えるだけだったので N=10・F=10% にした。
判定の線 2 本と、成り立った/成り立たなかったときに何をするかを `run-treeherder-c35-report.ts` の頭書きに書き、確認範囲を読む前にコミット (`e2fc395`)。確認範囲は 1 回だけ読んだ。

- quiet = 直近 10 回がそろっていて失敗が 10% 以下・flaky = 10% 超・short = 10 回に満たない。正しい名乗り = 2 回の失敗のどちらかが fixed by commit (C29 の真値)
- (i) 「回帰を名乗らない名乗りに flaky が付く割合」−「回帰を名乗る名乗りに付く割合」≥ 15 ポイント
- (ii) quiet か short の名乗りで拾える回帰 ≥ どれかの名乗りで拾える回帰の 90%

| 範囲 | 名乗り (/日) | 全体の精度 | quiet の精度 | flaky の精度 | short | 札の差 (i) | 捕捉 quiet+short / どれか (ii) |
|---|---|---|---|---|---|---|---|
| C29 範囲 (探索・使用済み) | 1,817 (130) | 59.9% | 70.6% (1,315 件) | 32.5% (459) | 43 | 42.5% − 13.7% = 28.8 | 134/140 = 95.7% |
| 確認 10-24〜11-06 (回帰 161 件・2,220 push・欠落 0) | 2,600 (186) | 47.7% | 60.3% (1,604) | 26.7% (969) | 27 | 52.2% − 20.9% = **31.4** | **134/144 = 93.1%** |

出力は `data/logs/c35-treeherder-20261127.txt` (確認)・`c35-explore-c29range-20261127.txt` (探索、既定値で)・取り込みは `c35-treeherder-import-20261127.txt`。保存物にメールアドレスの形 0 件。

読み:
- **2 つの判定はどちらも成り立った**。そのジョブ種が普段から落ちているかどうかは、この流れで回帰と intermittent の連続を分ける情報を持つ。確認範囲は C29 範囲より名乗りが多く精度が低い (186/日・48%) が、札の差はむしろ広がった
- **分け方は穏やか**。quiet の名乗りでも 4 割は回帰ではない (intermittent→intermittent 574 件、1 日 41 件)。回帰の 21% には flaky の札が付く (同じジョブ種を以前の回帰が壊していた、など)。札は「疑わしさの順位」で、名乗りを落とす根拠にはならない — 落とすなら 10 件の回帰を失う (144 → 134)
- 履歴の失敗の割合と精度は単調: 0 で 66.9%・10% で 47.0%・10〜20% で 32.5%・20〜40% で 27.8%・40% 超で 17.8%。N=10 なので帯 (0, 5%] は構造上 0 件
- 遅れは変わらない: quiet か short で拾う回帰も、最初の失敗から中央値 0.2 時間・9 push。修正の push より先は 96/131

次: 頭書きで決めたとおり、本番の `/persistence` に `history` を載せる項目を C36 として起票した (提案・opt-in)。Prow (1 時間ごと) では N=10 は約 10 時間で、そこでは測っていない。

## 2026-11-27 (4) — C36: 持続の名乗りの flaky の履歴を、本番の `/persistence`・SSE・dashboard に opt-in で載せた

user の決定 (選択肢から): C36 を次に・環境変数で opt-in・値はこの流れで未測定と名乗る。

- `LIGHTHOUSE_PERSIST_HISTORY=N` (`prow-live.ts` の `parsePersistHistory`): `LIGHTHOUSE_SOURCE=prow` 以外・正の整数以外は起動時に拒否 (誤設定を黙って無視しない)。`loadProwLive` → `ProwPersistenceFeed` → `PersistenceDetector` の `flakyHistory` (C35)
- `prow-persist.ts`: C35 の値 `C35_FLAKY_HISTORY` (N=10・F=10%)・札 `flakyTag` (quiet / flaky / short)・説明 `describeFlakyHistory`。説明の `basis` は「C35 が Treeherder autoland で決めて確かめた値で、<流れ> では測っていない」を必ず含み、N が 10 以外なら「その N はどこでも測っていない」も足す
- `dashboard.ts`: `/persistence` に `flakyHistory`、SSE に `persistenceHistory` (どちらも設定したときだけ)。`dashboard/app.js`: 各名乗りの下に札と「直近 N ビルドのうち何回落ちたか」、パネルの先頭に読み方と `basis`。札は名乗りを隠さない
- 起動ログの `[persistence]` 行にも `history f/N failed (札)` を足す (設定したときだけ)
- 試験 761 件 (+4): 未設定では `history` が無いこと (C22 の試験は無修正で通る)・設定時に feed が `detectPersistence` と一致し `/persistence`・SSE が説明を運ぶこと・起動時の拒否・札の境目

実サーバ (`test-stream`・`prow`・11-02〜11-04・7200 倍、確認用スクリプトで起動 → 再生終了を待って取得 → 停止): 付けたとき `/persistence` の 1 件 (e2e・KubeProxy CLOSE_WAIT、11-04 14:14Z) に `history: {runs: 10, fails: 2}` と `flakyHistory`、SSE に `persistenceHistory`。付けないとき従来の形 (キーも同じ)。dashboard の描画はブラウザでは見ていない (app.js の構文検査と SSE の中身まで)。

Prow の 89 日 (全取り込み) の名乗り 2 件に札を当てると: C13 が回帰と呼ぶ e2e の 1 件は 2/10 = flaky、C13 が flaky と呼ぶ integration の 1 件は 1/10 = quiet。札と真値が逆向きだが、2 件では何も言えない。Prow で札を読めるかは未測定のまま (応答の `basis` もそう名乗る)。

## 2026-11-28 — C25〜C36 レビューの反映と小修正 (厳密採点の注記・述語統一・`passedOn` 有界化)

`742725b`〜`b35c2a6` をレビューし、4,446 push・1,638,069 ジョブ (`data/treeherder/`) の裏取りを実施 (完了ジョブの `end_timestamp <= 0` は 0 件、`fixedBy` プレフィックス割れによる回帰の二重計上も 0 件)。

**厳密採点 (同一回帰の 2 連続) による C29・C35 の補足**
- C29・C35 のレポートは `correct` を「2 回の失敗のどちらかが regression」として採点していたため、片側が intermittent 等の混在 (C29 で 199 件) や別回帰同士の連続 (`crossIncReg`: C29 で 27 件・C35 で 68 件) が捕捉に計上され、C29 で規則上拾えない 18/156 を含む 140/156 (`140 + 18 = 158 > 156`)・1 ジョブだけの回帰 `1/3` が捕捉扱いになっていた。
- 厳密基準 (`first.incident === trig.incident`、同一回帰の 2 連続) での数字:
  - **C29 (11-09〜22, 156 件)**: 捕捉 **129/156 (82.7%)** (報告 140 = 89.7%)、quiet 精度 **56.2%** (報告 70.6%)、札の差 (i) **+22.7 pt**、quiet+short 保持率 (ii) **119/129 = 92.2%**。
  - **C35 確認 (10-24〜11-06, 161 件)**: 捕捉 **130/161 (80.7%)** (報告 144 = 89.4%)、quiet 精度 **44.6%** (報告 60.3%)、札の差 (i) **+27.5 pt** (≥ 15 で頑健に成立)、quiet+short 保持率 (ii) **115/130 = 88.5%** (90% の境界付近)。
- **小修正**: (1) `run-treeherder-c35-report.ts` の `C35_HISTORY_RUNS` / `C35_QUIET_MAX` / `tagOf` を `prow-persist.ts` の `C35_FLAKY_HISTORY` / `flakyTag` 参照に統一、(2) `PersistenceDetector` の `passedOn` をテストあたり既定 256 commit (`DEFAULT_MAX_PASSED_COMMITS`) の FIFO に有界化し常駐サーバでの無制限増加を防止、(3) `dashboard/index.html` に `.persist-short` の明示スタイルを追加、(4) `CLAUDE.md` の見出し日付を更新。

## 2026-11-28 (2) — C34: 参照 30 窓に対する相対的な同時多発検出 (opt-in) と未使用範囲での確認

固定件数 10 (`CurationOptions.failureCount`, C19) は Prow (失敗 1 万件に 1 件) では固まりだけを拾ったが、Treeherder (窓の失敗中央値 33 件) では回帰の無い失敗窓の 57%・intermittent だけの窓の 39% でも発火していた (C29)。これを参照窓 (`reference.windows`) の失敗数分布に対する外れとして測る opt-in チャネル `CurationOptions.relativeFailureBurst` (`SnapshotPackage.relativeFailures`) を実装し、事前登録した 3 基準を未使用の確認範囲で 1 回だけ検証した。

**規則 (`C34_RELATIVE_BURST`、`snapshot-curator.ts`)** — 使用済み探索データ (Treeherder C29 `2026-11-09..11-22` + Prow 89 日) のみで決定し、確認範囲を読む前にコミット (`9950fdb`):
- 参照窓のうち非加重かつ二値 (0/1) の窓数 `M` を数える。`M < 8` のときは `blind: true`・`bursts: []` を返し、沈黙と盲目を混同しない。
- 上位 10% をトリム (`trimTop = 0.1`、30 窓なら下位 27 窓) した平均 `refMean`・標本分散 `refVar` から `refScale = max(1, sqrt(max(refMean, refVar)))`、`threshold = refMean + 3 * refScale` を算出。上位トリムを外すと Prow 09-06〜07 の連続バースト 5 件で直前のバーストが参照の広がりを膨らませ 2〜5 件目を隠す (5/10 しか拾えない)。
- 観測窓が `failed >= 3` かつ `failed > threshold` なら `bursts` に載せる (全 pass 参照でも `refScale = 1`・`threshold = 3` で 4 件以上を拾い、1〜2 件の孤立失敗では鳴らない)。
- 既定 (`relativeFailureBurst` 未指定 / `false`) は `relativeFailures` 自体を出力せず、`mock`・`test-stream` の既定パッケージとバイト同一。単体試験 +7 件 (`snapshot-curator.test.ts`)。

**探索範囲での基準確認 (使用済みデータ、`data/logs/c34-explore-c29range-20261128.txt`)**:
- Treeherder C29 (`11-09..11-22`、助走 `11-07`〜、333 package・盲目 0): 回帰あり窓 31/171 (18.1%、`fixed10` 95.3%)・回帰なし失敗窓 **7/139 (5.0%**、`fixed10` 56.8%、−51.8 pt)・intermittent のみ 2/89 (2.2%、`fixed10` 39.3%)・incident 捕捉 53/156 (34.0%)。

**未使用の確認範囲での 1 回実行 (`data/logs/c34-treeherder-20261128.txt`、コミット `9950fdb` の固定規則のまま再調整なし)**:
- Treeherder `2026-10-24..11-06` (助走 `10-22`〜、2,220 push・欠落 0・768,847 事象・324 package・盲目 0・回帰 161 件):
  - 回帰あり窓 (`158`): `fixed10` 154/158 (97.5%) → `relative` **34/158 (21.5%)**
  - 回帰なし失敗窓 (`131`): `fixed10` 80/131 (61.1%) → `relative` **6/131 (4.6%)** (−56.5 pt)
  - intermittent のみ失敗窓 (`76`): `fixed10` 29/76 (38.2%) → `relative` **5/76 (6.6%)**
  - incident 捕捉 (`161`): `fixed10` 160/161 (99.4%) → `relative` **64/161 (39.8%)**
- Prow 89 日 (`2026-08-19..11-15`、`test-stream` 配線、2,134 package・盲目 8):
  - `>=10` 失敗 (`10`): `relative` **10/10** (C19 を完全保持)
  - `3–9` 失敗 (`6`): `relative` **3/6** / `2` 失敗 (`39`): **0/39** / `1` 失敗 (`379`): **0/379**
- **事前登録した 3 基準の判定**:
  - (i) Treeherder 回帰なし失敗窓 ≤ 15% かつ `fixed10` 比 −30 pt 以上: **4.6% (−56.5 pt) → PASS**
  - (ii) Treeherder 回帰あり窓 − 回帰なし失敗窓 ≥ 8 pt: **+16.9 pt (21.5% − 4.6%) → PASS**
  - (iii) Prow 89 日 `>=10` で 10/10 かつ単発失敗で 0/379: **10/10・0/379 → PASS**
  - **総合: PASS (3/3)**。C34 は opt-in (`relativeFailureBurst`) のまま閉じた (`test-stream` の既定や固定 `failures` は不変)。

## 2026-11-28 (3) — C30: 自前の試験実行・CI 結果をリアルタイム投入できる入口 (`POST /ingest/build`・`LIGHTHOUSE_SOURCE=ingest`)

検証フェーズ (C25・C29・C34〜C36) に続き、普段の開発 (`node --test --test-reporter=junit` 等) や CI のテスト結果を HTTP 経由で灯台サーバへリアルタイム投入し、`RetentionBuffer`・`ObservationOverlay`・`PersistenceDetector`・`Dashboard` で監視できる入口を opt-in (`LIGHTHOUSE_SOURCE=ingest`) で実装した。

**構成 (`server/src/ingest-build.ts`・`prow-live.ts`・`dashboard.ts`・`index.ts`・`dashboard/app.js`)**:
- `parseIngestBuildJson` / `parseIngestBuildJunit`: ビルド単位の JSON (`job`・`cases` 必須、`buildId`・`commit`・`startedMs`・`finishedMs` 任意) と JUnit XML (`prow-import.ts` の `parseJunit` を再利用し Node 24 の `node --test --test-reporter=junit` 出力にも対応) の両方を `ProwBuild` へ正規化。不正形式は `RangeError` (HTTP 400)。
- `LiveBuildIngestor`: `PersistenceDetector` (FIFO 有界 `passedOn`・任意 `flakyHistory`) を先に評価して順序違反 (`scheduledMs` 逆行) を下流へ流さず拒否し、`buildToEvents` で `test_result:v1` (`ProwEvent`) を `RetentionBuffer` と `ObservationOverlay` へ供給。保持する名乗りも FIFO 上限 (`DEFAULT_MAX_INGEST_ANNOUNCEMENTS = 1000`) で有界化。
- `POST /ingest/build`: `Content-Type: application/xml` / `text/xml` (または `?format=junit`) で JUnit XML (`?job=...&commit=...&buildId=...`)、それ以外で JSON を受理。上限 10 MiB (`413`)、非稼働時は `409`、`GET` 等は `405`。`LIGHTHOUSE_SOURCE=ingest` 時は `/demo/start` を `409` で拒否し、`/status` と SSE に `ingest` 集計を載せる。`mock`・`prow` 時は出力・挙動とも不変。
- `parsePersistHistory` (`prow-live.ts`): `LIGHTHOUSE_PERSIST_HISTORY=N` を `prow` に加えて `ingest` でも許可 (説明 `basis` は `"the ingested build stream"` で未測定と明記)。`index.ts` は `PORT` 環境変数にも対応。
- `dashboard/app.js`: 接続バッジに `ingest <builds> builds (<failed> failed)` を表示 (`node --check` 通過、ブラウザ描画は未確認)。

**検証**:
- 単体・HTTP・SSE 試験 (`server/src/ingest-build.test.ts`、+9 件): JSON / JUnit XML 投入、2 ビルド連続失敗での持続名乗り (`/persistence`・SSE・`flakyHistory`)、`409` / `405` / `400` / `413` ガード、`mock` 不変を固定。
- 実サーバのスモーク検証 (`LIGHTHOUSE_PROFILE=test-stream LIGHTHOUSE_SOURCE=ingest LIGHTHOUSE_PERSIST_HISTORY=10 PORT=3099 node dist/index.js`): JUnit XML + JSON の 2 ビルド投入で `events=4`・`failed=2`・`/persistence` 名乗り 1 件 (`flakyHistory.runs=10`)・`/status` 集計・`/demo/start` の `409` を確認。
- 全テストスイート: **778 / 778 件通過** (0 件失敗)。

## 2026-11-28 (4) — C30 の後追い fix (`ingest` の盲目起動・再送の二重計上・経路の前方一致)

C30 のコードを読み直して 3 点を直した。既定の `mock`・`prow` の出力は不変。

- **`ingest` を `test-stream` 以外で起動できた**: `prow` は起動時に拒否していたが、`ingest` は既定の `mock` プロファイル (10 秒 / 1 秒の窓) でも黙って動き、窓は採点できないまま (C12) 何も言わなかった。「沈黙と盲目を区別する」に反する。判定を `prow-live.ts` の `checkSourceProfile(source, profileName)` に切り出し、`prow` と `ingest` の両方で起動時に落とす。実際に `LIGHTHOUSE_SOURCE=ingest` だけで起動して拒否されることを確認した。
- **同じビルドの再送を二重に数えた**: `PersistenceDetector` は `scheduledMs` が同じなら順序どおりとして受けるため、CI のリトライが同じ結果を送り直すと事象も失敗も 2 倍になり、1 ビルドの失敗が「連続失敗」として名乗られうる。`LiveBuildIngestor` が `(job, buildId)` を FIFO で記憶し (既定 1 万件、`maxSeenBuilds`)、再送は何も触らずに `DuplicateBuildError` → HTTP `409`。同じ `buildId` でも別ジョブは別のビルドとして受ける。
- **経路の前方一致**: `url.startsWith("/ingest/build")` が `/ingest/buildX` も受けていたので、`/ingest/build` と `/ingest/build?…` の完全一致に。

試験 781 件 (+3: 再送の拒否・記憶の FIFO・`checkSourceProfile`。HTTP 試験に `409` 再送と `404` を追加)、全 green。

## 2026-11-28 (5) — C37: 自前のプロジェクトの試験を `ingest` で常時流す (送り手・再起動をまたぐ保持・常駐)

C30 の入口を普段の開発で使う。対象は dcp-lighthouse と agent-hub (どちらも `node --test`)。

**再起動をまたぐ保持 (`server/src/ingest-log.ts`、`LIGHTHOUSE_INGEST_LOG=<path>`、opt-in・`ingest` 専用)**:
- 動機: `LiveBuildIngestor` はメモリだけで、test-stream は 1 時間窓 × 参照 30 窓なので、再起動のたびに 30 時間盲目に戻っていた。機械の不正終了も続いている。
- 受理したビルド (正規化済みの `ProwBuild`) を 1 行 1 ビルドで追記し、書くたびに fsync する。起動時に、overlay のビューと `$Q` の bind ができた後で `LiveBuildIngestor.restore` が同じ経路に順に流し戻す。
  buffer・窓要約の履歴・持続検出器はどれもストリーム時刻に錨を置くので、元の状態に戻る。復元時は書き直さず、`onAnnouncement` も呼ばない (名乗りは `announcements()` に戻る)。
- 書く順: 再送の拒否 → `PersistenceDetector.checkOrder` (新設。状態を触らずに順序違反を投げる) → 追記 → 反映。拒否されたビルド (`400`・`409`) は書かれず、書けないビルドは何も反映せず `500` (seen にも入らないので回復後に送り直せる)。
- 末尾の書きかけの行 (改行なし) は切り落として起動時に警告、途中の壊れた行は起動を拒否 (黙って抜かさない)。`ingest` 以外で設定すると起動時に落ちる。

**送り手 (`server/scripts/lighthouse-test.mjs`、依存なし)**:
- `node lighthouse-test.mjs [--job NAME] [--cwd DIR] -- <node の引数 (--test を含む)>`。`LIGHTHOUSE_INGEST_URL` が無ければ素の `node` を走らせるだけ。あれば `--test` の直後に spec (stdout) と junit (一時ファイル) の 2 つの reporter を足し、終わったら JUnit XML を送る (タイムアウト 5 秒)。
  送れない・拒否されたときは stderr に警告 1 行で、終了コードは試験のまま。`npm test` (server/) はこれを通る。
- コミットは、きれいな木なら HEAD、変更があれば `HEAD+dirty.<git diff HEAD --binary の sha1 先頭 12 桁>`。持続検出器は「この試験はこのコミットで pass したことがある」を flaky と読むので、同じ HEAD の上の別の変更を同じコミットにすると、本物の連続失敗を黙らせる。追跡外のファイルはハッシュに入らない。
- 落とし穴: node の試験の中から `node --test` を起こすと、子が `NODE_TEST_CONTEXT` を継いで親へ報告する形で走る。送り手の試験 (`lighthouse-test-script.test.ts`) はこれを消して起こす。

**常駐 (`server/scripts/run-lighthouse-ingest.ps1`)**: test-stream + ingest + `LIGHTHOUSE_PERSIST_HISTORY=10` + `LIGHTHOUSE_INGEST_LOG=data/ingest/builds.jsonl`。`conhost.exe --headless` 経由で窓を出さず、ログは `data/logs/`、PID は `data/lighthouse-ingest.pid` (Wikimedia 収集器と同じ形)。タスク登録はしていない。

**実地確認 (2026-11-28、PORT 3001)**:
- dcp-lighthouse の `npm test` (未コミットの変更あり → `+dirty.` のコミット): 793 件・失敗 0 の 1 ビルドとして届いた。
- agent-hub (リポジトリは変えず `--cwd` で外から): 888 件中 5 件失敗。5 件は送り手を通さない `npm test` でも同じに落ちる、agent-hub 側に元からある失敗 (C126 のフックの試験)。
  2 回目の送信で 5 件とも持続の名乗りになった (`history` 0/0 = 履歴不足)。
- サーバを止めて起動し直すと `restored 3 builds (5 persistence announcements)`。`/persistence` と `/status` の `ingest` は再起動の前後で JSON が一致した。
- 保存は 3 ビルドで 484,286 バイト (1 ビルド約 16 万バイト)。日に 30 回なら約 5 MB/日。切り詰めはまだ無く、起動時の流し戻しの時間も件数に比例する。

試験 793 件 (+12: 保持 9・送り手 3)、全 green。`mock`・`prow`、および `ingest` で `LIGHTHOUSE_INGEST_LOG` 未設定のときの挙動は従来のまま (起動ログに「メモリだけ」の 1 行が増える)。

## 2026-11-28 (6) — C37 レビュー修正 (中断ラン送信抑止・diff 失敗の安全側処理・`/status` 参照状態・時刻単調化)

C37 (`5000e0b`) をレビューし、運用で踏みうる 4 点を修正した (`mock`・`prow` の出力と挙動は不変)。

- **中断ランの送信抑止 (`server/scripts/lighthouse-test.mjs`)**: `run()` が `{ code, signal }` を返すようにし、シグナル終了または Ctrl+C (`SIGINT` 受信・Windows `0xC000013A`・POSIX `130`) のときは途中書きの JUnit XML を `/ingest/build` へ送らず警告 1 行のみで終了コードを返す。
- **`git diff` 失敗時の安全側処理 (`server/scripts/lighthouse-test.mjs`)**: `formatCommit(head, diff)` を切り出し、`git diff HEAD --binary` が失敗して `undefined` のときに素の `HEAD` を返さず `undefined` (不明コミット) を返すように変更。dirty ツリーの pass が `HEAD` の `passedOn` に混入して連続失敗を flaky 誤認するのを防ぐ。
- **`GET /status` にライブ参照の状態を追加 (`server/src/dashboard.ts`)**: `LIGHTHOUSE_SOURCE=ingest` のときだけ `liveReference` (`referenceUsable`・`referenceCoverage`・`aggFuncUnscored`・`window_ms`・`scoredWindowCount`) を返すようにし、台帳の設計メモどおり「緑続きで何も言わない状態」が沈黙か盲目かを `/status` だけで読めるようにした (`mock`・`prow` は出力不変)。
- **複数ジョブ間の時刻単調化 (`server/src/ingest-build.ts`)**: `LiveBuildIngestor.apply()` の `lastScheduledMs` 更新を `Math.max(this.lastScheduledMs, build.scheduledMs)` に変更し、別ジョブの先行開始ビルドで巻き戻らないようにした。
- **試験**: 797 件 (+4: `formatCommit` 失敗時・中断ラン送信抑止・複数ジョブ間 `lastScheduledMs` 単調性・`/status` `liveReference` の盲目→使用可能遷移)、全 green。

## 2026-11-28 (7) — 訂正: (5) の実サーバの再起動確認は再起動になっていなかった (nvm の shim の PID)

(5) に「サーバを止めて起動し直すと `/persistence` と `/status` の `ingest` が一致した」と書いたが、**止まっていなかった**。

- `run-lighthouse-ingest.ps1` の既定の `-Node` は `(Get-Command node).Source` で、nvm for Windows では `nvm\.nodejs\node.exe` (shim) に解決される。
  shim は本物の `nvm\installs\<ver>\node.exe` を子として起こすので、`Start-Process` が返して PID ファイルに書いた番号は shim のもの。
  `Stop-Process` は shim だけを落とし、本物のサーバは 3001 を握ったまま孤児として残った。
- 新しい起動は `restored 3 builds (5 persistence announcements)` まで出してから `EADDRINUSE` で落ち、比較は古いプロセスに対して行っていた (一致して当然)。
  /status に `liveReference` が出ない (レビュー修正前のコードのまま) ことで気付いた。
- 修正: 既定の `-Node` を `node -p process.execPath` (本物の node.exe) にした。PID ファイルの番号と 3001 の待受のプロセスが一致することを確かめた。
- やり直し: 孤児を落として起動 (ファイルから 3 ビルド・名乗り 5 件を復元) → PID ファイルで停止 → 3001 が空いたことを確認 → 起動 (PID 5216 → 13676)。
  `/persistence` (名乗り 5 件) と `/status` の `ingest` は JSON で一致した。保持の挙動そのものは HTTP の試験 (`ingest-log.test.ts`) が別のサーバ実体で固定していた。
- 同じ形は `run-wiki-collector.ps1` にもある (収集器は 2026-11-17 から停止中なので触っていない。再開するときに同じ修正が要る)。

## 2026-11-28 (8) — C38: 受けたビルドの保存を、名乗りを変えずに切り詰める (チェックポイントへの畳み込み)

C37 の積み残しのうち user が 3 つを選んだ: 常駐のタスクスケジューラ登録・`LIGHTHOUSE_INGEST_URL` の常設・保存の切り詰め (C38)。

**ただ消すと何が壊れるか**: `PersistenceDetector` は連続失敗の 2 回目で名乗る。切れ目が続いている連続失敗の中に落ちると、再起動の後は残った最初の失敗から新しい連続として数え直し、同じ失敗をもう一度名乗る。
試験で再現した (13 時間の毎時ビルド・b は h1 から最後まで失敗・6 時間で切る): 全部を流すと名乗りは `firstBuildId: h1` の 1 件、h6 以降だけを流すと `h6` の 1 件が出る。
ほかに flaky の履歴 (`recent`)・通った commit (`passedOn`)・`/status` の通算・再送の記憶 (409) も欠ける。

**畳み込み (`ingest-log.ts`、opt-in `LIGHTHOUSE_INGEST_LOG_KEEP_HOURS=N`)**:
- 起動時に、ファイルの先頭から続く「最後の時点 (終了か、それより後の事象) が最新より N 時間以上古いビルド」を数える。最初の新しいビルドで止めるので、残りは受けた順の後ろの部分 (ジョブごとの時間順は崩れない)
- そのビルドまで流した直後の `LiveBuildIngestor.checkpoint()` (検出器の状態・名乗りの一覧・通算・再送の記憶・`seq`) を先頭行 `{"$checkpoint": …}` に書き、残りのビルドを続ける。tmp に書いて fsync してから rename。書けなければ警告して元のファイルのまま起動を続ける
- 畳んだビルドもその起動では流すので、その起動のバッファは畳まない場合と同じ。次の起動はチェックポイントを読んでから残りを流す
- N は保持の幅 (`test-stream` で 34 時間) 未満を起動時に拒否 (参照を黙って縮めない)。ログ無しでの指定も拒否
- チェックポイントの検出器の設定 (flaky の履歴の N・`maxPassedCommits`) が今回の起動と違えば起動を拒否 (`LIGHTHOUSE_PERSIST_HISTORY must match the boot that wrote it`)。チェックポイントが 2 行目以降にあっても拒否
- `PersistenceDetector.exportState / importState` (commit は表に引いて番号で持つ)。分割点を全部試す試験で、畳んで JSON を往復した後の名乗りと状態が全部を流した場合と一致

**試験**: 807 件 (+10)、全 green。HTTP の試験で、畳む起動・畳んだファイルからの起動の 2 回とも `/persistence`・`/status` の `ingest`・保持の事象数が一致し、畳んだビルドの再送は 409、続いている連続失敗は二度と名乗らない。

**実データ**: 実の `builds.jsonl` (3 ビルド・484,286 バイト・名乗り 5 件) の写しで、切れ目を 1 件目の後・2 件目の後に置いて 2 回ずつ起動し、名乗りと `/status` が畳まない場合と一致した。
チェックポイントは約 43 万バイト (dcp-lighthouse と agent-hub の試験 約 1,700 件ぶんの状態) で、ビルド約 3 件ぶん。畳むのが 1〜2 件の初回はファイルが大きくなる (535,607・597,770 バイト)。
ファイルは「チェックポイント (試験の数で決まる。`passedOn` は試験ごとに 256 件まで) + N 時間ぶんのビルド」で頭打ちになる。

**常駐**: `run-lighthouse-ingest.ps1` に `-KeepHours` (既定 168 = 1 週間。生のビルドを振り返れる分を残す)。
タスク `dcp-lighthouse-ingest` (ログオン時・時間制限なし・失敗時 1 分ごとに 5 回まで再起動、`conhost --headless` 経由) に登録し、タスクから起こして PID が本物の node.exe であること・3 ビルドと名乗り 5 件が戻ることを確かめた。
ユーザ環境変数 `LIGHTHOUSE_INGEST_URL=http://localhost:3001` を置いた (以後に起こした shell の `npm test` が送る)。いまは 168 時間より古いビルドが無いので、実の常駐ではまだ畳んでいない。

## 2026-11-28 (9) — C18 の下調べ: 全 pass 参照の帰無を素直に開くと何が壊れるか (実測と修正案)

C37/C38 で自前 `ingest` の常駐運用が始まり、全 pass の流れで粗窓が盲目になる C18 の状況をコードと Prow 実データ (3 週 `2026-10-26〜11-15`・89 日 `2026-08-19〜11-15`) で調べた。実装はまだ触っていない (帰無の変更は user 判断待ち)。

**実機ログの切り分け**: `data/logs/lighthouse-ingest-20261128-100250.err.log` および `GET /status` の `liveReference.referenceUsable: false` は、現時点では 3 ビルド (計 2,569 件) がすべて同じ 1 時間窓に入り直前 30 時間の参照が空 (`referenceCoverage: 0`) であるウォームアップ不足による盲目。これは C18 では解除されない (データが無いなら盲目のままが正しい)。C18 が対象とするのは、参照に十分な pass が溜まった後 (`effectiveN >= MIN_VALID_COUNT` かつ `variance === 0`) に起きる盲目。

**実測で分かったこと (なぜ C18 は 10 分以下だけの話ではなく、素直に開くと詰まるか)**

1. **単発 flaky ($k=1$) の暴発**: 全 pass 参照 ($0 / N_{\text{ref}}$) で 2 値厳密帰無の失敗 1 件確率はほぼ比率 $n / N_{\text{ref}}$ で決まる。$N_{\text{ref}} / n$ が大きい薄い観測窓や長期蓄積では、Jeffreys `Beta(0.5, 0.5)`・Laplace `Beta(1, 1)`・Clopper-Pearson 95%/99% 上限のいずれでも単発失敗 1 件で 3 窓 Šidák 閾値 (`2.423σ`) を越える。

| 条件 (全 pass 参照 $0/N_{\text{ref}}$) | $k$ | `BB(0.5)` mid | `BB(0.5)` exact | `BB(1.0)` exact | `CP95` exact | 参考: 参照に 1 件失敗あり (`BB(0.5)` mid / 正規近似) |
|---|---|---:|---:|---:|---:|---:|
| `ingest` 3 ビルド ($N=2400, n=800$) | 1 / 2 / 3 | 1.41 / 2.16 / 2.72 | 1.11 / 1.95 / 2.55 | 0.67 / 1.53 / 2.16 | −0.34 / 0.63 / 1.41 | 0.74 / 1.48 / 2.06 (norm: 1.00 / 2.50 / 4.00) |
| `ingest` 30 ビルド ($N=24000, n=800$) | 1 / 2 / 3 | 2.39 / 3.54 / 4.40 | 2.14 / 3.36 / 4.25 | 1.85 / 3.08 / 3.99 | 1.31 / 2.60 / 3.61 | 1.96 / 3.09 / 3.96 (norm: 5.21 / 10.60 / 15.99) |
| `ingest` 100 ビルド ($N=80000, n=800$) | 1 / 2 | 2.81 / 4.12 | 2.58 / 3.96 | 2.33 / 3.72 | 1.89 / 3.33 | 2.43 / 3.74 (norm: 9.85 / 19.80) |
| Prow `10min` 薄い窓 ($N=17500, n=142$) | 1 / 2 | 2.87 / 4.22 | 2.65 / 4.06 | 2.41 / 3.83 | 1.98 / 3.44 | 2.51 / 3.84 (norm: 10.97 / 22.02) |

   Prow 3 週の実データ (全 pass 参照になった失敗窓での発火数):
   - `10min × 30w` (全 pass 参照 747/2,933 = 25.5%、失敗窓 $k=1$: 35・$k\ge 2$: 0): `BB(0.5)` mid・exact・`BB(1.0)`・`CP95` すべて $k=1$ で 3/35 発火 (`CP99` でも 1/35)。原因は $n=23\text{–}44$ に対し $N_{\text{ref}} \approx 18{,}000$ ($N_{\text{ref}}/n = 401\text{–}768$)。`BB(0.5)` exact + $k \ge 2$ なら 0/35。
   - `60s × 30w` (全 pass 参照 17,687/20,258 = 87.3%、失敗窓 $k=1$: 114・$k\ge 2$: 3): $k=1$ の誤発火は `BB(0.5)` mid 52/114・exact 39/114・`BB(1.0)` exact 16/114・`CP95` 10/114・`CP99` 4/114 (端切れ suite $n=3\text{–}6$ に対し $N_{\text{ref}} \approx 2{,}600$、$N_{\text{ref}}/n = 464\text{–}873$)。一方で $k \ge 2$ の 3 窓は 1 ビルドまるごと入った $n \approx 1{,}300$ に対し参照が $N_{\text{ref}} = 709\text{–}1{,}177$ ($N_{\text{ref}}/n < 1$) で、どの帰無でも 0/3。60 秒窓は参照長そのものが不足しており、帰無だけでは救えない。

2. **`EXACT_MAX_COUNT = 2_000` の壁と正規近似フォールバックの爆発 (`snapshot-curator.ts:2526`)**:
   - `exactZ` は `n > 2000` で一律 `null` を返して通常 Z 検定 (`comparisonSE`) へ落とす。全 pass 参照では `se === 0` になり `curate()` (`L1065`) でスキップされて採点不能になる。
   - Prow 1 時間合算 (約 3,500 件/時)、`e2e` 単体の全 pass 参照窓の 51% (22/43 窓)、自前 `ingest` の初回 1 時間窓 (2,569 件) がいずれも 2,000 を超える。
   - さらに参照に失敗 1 件 ($c_0 = 1$) あるときも、`n > 2000` で正規近似に落ちると $k=1$ が `5.21σ` に跳ね上がる不連続がある。$O(n^2)$ になるのは 3 値だけで、2 値 (`levels === 2`) の Beta-Binomial 裾確率は失敗数 $k$ 側から対数比漸化式で足せば $O(k)$〜$O(n)$ で $n = 10^5$ でも厳密・高速に計算できる。

3. **`categoricalModel()` の全 pass 非対称 (`snapshot-curator.ts:2507`)**:
   - `if (!(max > min)) return null;` のため、参照・観測とも全 pass (`min === max === 1`) のときは `null` になり、失敗が出た瞬間だけ `min=0, max=1` で採点可能になる矛盾が生じる。連続値の定数メトリクスと区別するため、2 値ドメイン `[0, 1]` を opt-in オプション側で明示する必要がある。

4. **`ref.variance > 0` / `se > 0` に暗黙依存する 6 箇所の連鎖と `#regroup` の盲目**:
   - `isReferenceUsable` (`L2165`) だけを緩めると、(a) パッケージ `referenceUsable` (`L975`)、(b) 窓ループの `!(se > 0)` スキップと `z = (mean - ref.mean) / se` の `0/0`・`-Infinity` (`L1064–1067`)、(c) `buildScoringUnits()` のグループ除外 (`L1670`)、(d) `collectUnreachableTails()` (`L2251, L2256`)、(e) `windowMde()` / `exactWindowMde()` (`L1435–1603`)、(f) `detectSteps()` (`L2830, L2849`) が連鎖的に破綻・無言スキップする。
   - 89 日間 Prow の `1h × 30w` (ウォームアップ 2 日後) を実測すると、合算では全 pass 参照 `0.0%` (0/2,087) だが、**ジョブ別 (`group_by: ["agentId"]` = 自動 replay `#regroup`) では `unit` 16.5% (339/2,060)・`integration` 19.2% (396/2,066)・`e2e` 2.6% (54/2,078、うち失敗窓 11・$k \ge 2$ が 10 窓) が全 pass 参照で `unscoredGroups` に落ちている**。C18 は 10 分以下だけでなく、現行 1 時間窓の `#regroup` 帰属と自前 `ingest` の定常状態にも直接効く。

5. **0 件失敗参照と 1 件失敗参照の非単調な段差**:
   - 全 pass ($c_0 = 0$) だけ `CP95` 等の保守的な別モデルにし、$c_0 = 1$ で従来の `BB(0.5)` へ戻すと、「0 件失敗の参照 ($1.31\sigma$) より 1 件失敗の参照 ($1.96\sigma$) のほうが発火しやすい」逆転が起きる。

**修正案 (実装は user の決定後)**
- **本案 (C18、opt-in `allPassBinaryNull`)**:
  1. `CurationOptions` に opt-in を追加 (既定 `false`、`mock`・既定 `test-stream` はバイト同一)。unweighted かつ全値が `{0, 1}` の参照 (`effectiveN >= MIN_VALID_COUNT`、`variance === 0`、`mean === 1`) のみを対象とし、重み付きや `{0, 1}` 以外の値が混じれば従来どおり盲目へ退避。全 pass 観測でも明示的に 2 値モデル `[0, 1]` を構築し `referenceUsable: true` (静穏) を返す。
  2. 2 値 (`levels === 2`) の `exactZ` / `exactWindowMde` を $O(k)$ 対数比漸化式にして `EXACT_MAX_COUNT` 制限を外し、$c_0 = 0$ と $c_0 \ge 1$ を同一の Beta-Binomial 帰無で単調に接続する。
  3. 全 pass 参照の窓では `minFailures: 2` (既定) 未満の単発失敗で dip タイルを立てない (`gateZ` は `windowScores` に正直に残す)。1 試験の継続失敗はすでに C21/C22 (`PersistenceDetector`) が担っており、役割分担とも一致する (`BB(0.5)` exact + $k \ge 2$ で Prow `10min` 0/35・`60s` 0/114 の誤発火ゼロ、自前 `ingest` 30 ビルドで $k=2$ が `3.36σ`、3 ビルドの起動直後は $k=3$ から `2.55σ`)。
  4. `isUnitReferenceUsable` を curator 内部で共通化し、`curate` ループ (有限の等価正規 $z$ と説明文での明示)・`buildScoringUnits`・`collectUnreachableTails` (上側 `spike` は到達不能、下側 `dip` は $k=n$ で判定)・`windowMde`・`detectSteps` (全 pass 参照では step 検定を抑止し窓の `dip` に委ねる) の 6 箇所を整合させる。
- **補助案 (C37 自前運用向けの即効策)**: 既に全 pass 参照で動く C34 (`countRelativeFailureBursts`: 参照 8 窓以上で稼働、4 件以上で発火) が `stream-profile.ts` / `index.ts` / `coarse-replay-trigger.ts` には未配線。これを opt-in 接続すれば、固定 10 件未満の 4〜9 件同時失敗でも粗窓発火 → 自動 `#regroup` replay に繋がる (本案と併用すると `#regroup` 側でも全 pass ジョブが `unscoredGroups` に落ちず帰属できる)。

## 2026-11-28 (10) — C39: C34 の相対の同時多発を本番の粗窓と自動 replay につなぐ (`LIGHTHOUSE_RELATIVE_BURST=1`)

(9) の補助案を実装した。規則 (`C34_RELATIVE_BURST`) は動かしていない。

**配線**:
- `coarse-replay-trigger.ts`: `parseRelativeBurst` (`"1"` だけを受ける。`test-stream` 以外・`"1"` 以外は起動時に拒否)・`describeRelativeBurst` (値と「Treeherder・Prow で決めて確かめた値で、この流れでは未測定。盲目は沈黙ではない」)。`CoarseReplayTrigger.evaluate` が `relativeFailures.bursts` の窓でも `#regroup` を発火する (`relative burst (k failed > 閾値)`)。重複抑止は従来の窓区間ごと、固定 10 件や dip と同じ窓なら 1 件にまとめる。`blind: true` の channel からは発火しない
- `index.ts`: 本番の `Comparator` に `relativeFailureBurst: true`。起動ログに値と basis。replay の package にも (結合の数えとして) `relativeFailures` が載る
- `dashboard.ts`: SSE の payload と `/status` に `relativeBurst` (値・basis・`live` = 直近の live package の `blind`・`refWindows`・`refMean`・`threshold`・`bursts`)。盲目に落ちたとき・戻ったときに 1 行ずつ警告。未設定なら payload・`/status` はキーごと無い
- `dashboard/app.js`・`index.html`: 失敗数パネルの注記に相対の channel の状態 (盲目なら `BLIND … not quiet`)、相対だけが拾った窓を破線のタイルで描く (固定 10 件と同じ窓は固定のタイル 1 枚)。**ブラウザでは見ていない** (このセッションにブラウザの道具が無い。`node --check` の構文検査と SSE・`/status` の中身までは確認)

**分かったこと (試験に固定)**: 全 pass の参照の上で 1 ジョブに 6 件の同時失敗を置くと、opt-in なしでは `#regroup` に届かず (dip も固定 10 件も立たない)、opt-in ありでは 1 回だけ届く。
ただし届いた replay は **3 ジョブとも `unscoredGroups`** (ジョブ別の参照も全 pass で分散 0) で、帰属しない。C39 は replay まで運ぶだけで、帰属は C18 の帰無が要る。

**本番の配線での Prow 89 日** (`run-prow-c39-report`、2026-08-19〜11-15・7,290,630 事象・使用済みの探索データ): `replayThroughShippedWiring` (`RetentionBuffer` → `WindowHistory` → `Comparator`) と C34 レポートの省メモリの数え (`prow-c34-stream.ts` に切り出した) を窓ごとに突き合わせた。
相対 13 窓・固定 10 件 10 窓とも、窓も件数も一致 (片側だけ 0・件数違い 0)。package 2,134・相対の盲目 8 も一致。分けると `>=10` 10/10・3〜9 件 3/6・2 件 0/39・1 件 0/379 (C34 の記録どおり)。本番側は 19.9 秒。切り出し後の C34 レポートの出力も記録どおり。

**実サーバ** (別ポート 3011、`prow` 2026-09-24〜26 を 3600 倍): 起動直後は相対の channel が盲目 (参照 0 窓) と警告し、8 窓で戻る。相対だけが拾う窓の 1 つ (2026-09-26 01 時、5 件) が `coarse dip (11.6σ) + relative burst (5 failed > 3.0)` として `#regroup` に届いた (この窓は参照に失敗があり dip も立った)。`/status` の `relativeBurst.live` に同じ窓。常駐の受け手 (3001) では有効にしていない (C39 の決めどおり、自前の流れでは未測定)。

**試験**: 815 件 (+8)、全 green。発火する経路・盲目で発火しない経路 (SSE と `/status` が盲目と言う)・未設定で package と `/status` にキーが無い・不正な値と `mock` での起動拒否 (子プロセスで `index.js` を起こし、listen する前に落ちることまで)。

## 2026-11-28 (11) — C40: 2 値の厳密な裾を 2,000 件を越えても計算する (`exactBinaryTail`)

(9) の 2 番を実装した。C18 の前提。opt-in の `CurationOptions.exactBinaryTail` (既定 `false`) で、2 値 (`levels === 2`) の窓を件数によらず厳密な Beta-Binomial の mid-p で読む。3 値と未設定は従来のまま。

**計算** (`snapshot-curator.ts` の `betaBinomialTail`): 観測した個数 $j$ の確率を $\ln\Gamma$ で 1 回だけ出し、その先は比 $t(i) = \frac{(n-i)(i+a)}{(i+1)(n-i-1+b)}$ を線形のまま掛けて外向きに足す (log を取らない。溢れる前に $\ln$ へ繰り込む)。
打ち切りは証明できる場合だけにした。$t = A \cdot B$ と分けると、この先の $A$ は $\max(A(i+1), 1)$ 以下、$b \ge 1$ なら $B$ は $B(i+1)$ 以下なので、その積 $\rho < 1$ で残りは $\text{term} \cdot \rho / (1-\rho)$ 以下。これが和の $10^{-17}$ 未満で止める。
$b < 1$ だと $J = n$ の側で確率が上がり直すので打ち切らず最後まで足す。pass/fail の窓では、失敗が少ない側は $k$ 項だけ、失敗が多い側は $b$ が pass の側の値 ($\gg 1$) なので $k$ の数十項先で止まる。
opt-in のときは、$n \le 2{,}000$ を含む全ての 2 値の厳密経路 (gate・`unreachableTails`・`exactWindowMde` の power の裾) がこの和を通る。2,000 の前後で計算を切り替えないので、継ぎ目が無い。`selection.exactBinaryTail: true` が、この経路で読んだことを package に名乗る。報告する `z` (生の正規の z) は変えていない。

**継ぎ目** (参照 30 窓 × 2,000 件、失敗は通算 1 件): 既定では gate の z が 2,000 件と 2,001 件の間で跳ねる。

| 失敗 $k$ | 生の z | 既定 $n=2{,}000$ | 既定 $n=2{,}001$ | C40 $n=2{,}000$ | C40 $n=2{,}001$ |
|---:|---:|---:|---:|---:|---:|
| 0 | 0.18 | 0.060 | 0.000 | 0.060 | 0.060 |
| 1 | −5.21 | −1.961 | −2.514 | −1.961 | −1.960 |
| 2 | −10.60 | −3.090 | −7.901 | −3.090 | −3.090 |
| 3 | −15.98 | −3.960 | −13.287 | −3.960 | −3.959 |

(9) の「$k=1$ で `5.21σ`」は生の z の値で、本番の gate (連続性補正つきの正規近似) では −1.96 → −2.51 だった。跳ねは失敗 2 件以上で大きくなる。

**$n = 10^5$ の窓 1 つの時間** (窓 1 つ・参照 30 窓 × 3,000 件の `curate` 全体、20 回の平均。手元の Windows 機): 参照に失敗 1 件で $k=1$ が 0.07 ms、$k=5$ が 0.04 ms、失敗率 0.002 で $k=260$ が 0.02 ms、失敗率 0.3 で $k=30{,}500$ が 0.03 ms (既定の正規近似は 0.02〜0.10 ms)。
`sensitivityPower: 0.8` を足すと 0.14〜1.57 ms (失敗率 0.3 が最も重い: power の裾が分布の中心を跨いで足すため)。

**試験** (+5、`snapshot-curator.test.ts`): $n \le 2{,}000$ で既存の厳密計算と一致する (independent・overdispersed、5〜2,000 件の窓 100 窓超、gate の z の差 $10^{-7}$ 以内・MDE の差 $10^{-9}$ 以内・`unreachableTails`・タイルの一致)。
継ぎ目が無い (上の表。差 0.01 未満、既定は跳ねることも固定)。$n = 10^5$ で、組み合わせを全て足す独立の総当たりと $10^{-6}$ 以内で一致。$5 \times 10^4$ 件の窓の感度が厳密な裾で出て、正規近似と 3% 以内。3 値と、未設定・`false` の package が変わらない。
全体で 820 件、全 green。本番の配線 (`#regroup`・`ingest`) には入れていない。C18 の opt-in が内側でこれを有効にする。

## 2026-11-29 — C18: 全 pass の参照を 2 値の厳密な帰無で採点する (`allPassBinaryNull`) と、探索データでの読み・確認の線

(9) の本案を実装した。opt-in の `CurationOptions.allPassBinaryNull` (既定 `false`、`true` = `minFailures: 2`)。内側で C40 の `exactBinaryTail` を有効にする。

**実装** (`snapshot-curator.ts`):
- 採点可能性の述語を `referenceYardstick(ref, binary?)` 1 つにした (`"variance"` / `"allPassBinary"` / 盲目)。`isReferenceUsable` はその窓なし版の薄い包み。`"allPassBinary"` は、参照が unweighted・`effectiveN >= MIN_VALID_COUNT`・分散ちょうど 0・平均ちょうど 1、かつ参照と観測の全窓が unweighted で値が {0, 1} のときだけ。観測側も見るのは、厳密な帰無が失敗の「件数」についての主張で、重みつきや 0/1 以外の窓には件数が無いから (見ないと黙って飛ばされる)
- これを package の `referenceUsable`・`buildScoringUnits` (グループ別)・採点ループ・`collectUnreachableTails`・`windowMde`・`detectSteps` の前が読む。`categoricalModel` は全 pass の単位では水準を観測範囲でなく {0, 1} の定義域で取る (全 pass の観測 × 全 pass の参照で model が null になり、失敗が 1 件出た瞬間だけ採点できる非対称を解消)
- 全 pass の単位: 報告する `z` は厳密な裾の等価正規 z (= `gateZ`。生の z は 0 除算)。`minFailures` 未満の失敗の窓は下向きタイルを立てず `allPassNull.units[].suppressed` に名乗る (`windowScores` には残す)。spike は到達不能 (`unreachableTails`)、dip の到達は「全件失敗」の窓で判定し、窓の件数が `minFailures` 未満なら到達不能。感度 (`exactWindowMde`) の臨界数も `n − minFailures` で頭打ちにする。step は検定しない (`stepsTested: false`)
- package に `allPassNull: { minFailures, units }` (option が on のときは単位が 0 でも出す)
- 試験 +11 (全体 831、全 green): 既定と `false` がバイト同一・全 pass でない参照では C40 単独と `allPassNull` 以外同じ・0 件と 1 件の参照の単調性と総当たりとの一致・グループ別・{0,1} 以外/重みつき/平均 1 未満は盲目のまま・到達不能・感度の頭打ち・step 非検定・3 つの帰無で同じ読み・`minFailures` の検証

**探索の読み** (`run-prow-c18-report`、使用済みの Prow 2026-08-19〜11-15、植え込みは C20 と同じ 2026-10-26〜11-15・1 ジョブ 20 回。off = 出荷のまま / c40 = `exactBinaryTail` のみ / on = C18)。出力は `data/logs/c18-explore-20261129.txt`
- 毎時の境界を `1h-fresh-by-job` (観測 3 窓 × 参照 30 窓・ジョブ別) で採点 (最初の 48 時間は数えない): ジョブ自身の参照が盲目の境界は unit 16.6% → 0.0%、integration 19.1% → 0.0%、e2e 7.4% → 0.0% (各 2,089 境界)。(9) の 16.5%・19.2%・2.6% と e2e だけ違うのは、(9) は「全 pass 参照」を、ここは「盲目」を数えたため
- 誤発火は増えない: ジョブ自身の失敗 0 件の窓 0/5,778、1 件の窓 0/429 (3 モードとも)。`minFailures` で抑止した窓は 0。1 時間窓 × 30 窓では参照/観測の比が約 30 で、単発の失敗は Šidák の閾値 (族 9) に届かない。**`minFailures` が効くのは薄い窓と自前 `ingest` で、この配線では効いていない**
- 全 pass の参照に対する失敗 2 件以上の窓は 89 日で 1 窓 (e2e の k=2)。on で新たに拾ったのはそれだけ
- 本物の 2 段 (出荷の粗窓 → `CoarseReplayTrigger` → 窓をジョブ別に replay): 発火 46・失敗したジョブ 73 のうち参照が盲目で採点されなかったのが 9 → 0。帰属 (exact 18・partial 1・none 27) は変わらない (盲目だった 9 は採点されて静か)
- 植え込み: few・area の捕捉数は c40 と on で同じで、植えた区間のうちの捕捉が c40 211 → on 222 (全 pass の直後でも盲目にならず早く拾う)。one は e2e で off 12/20 → c40 7/20 → on 6/20 (3 ビルド)、14/20 → 9/20 → 7/20 (12 ビルド)。**落ちた分の約 8 割は C40**: 出荷の gate は 2,000 件超の窓で正規近似に落ち、失敗 1〜2 件を大きく読んでいた (C40 の継ぎ目)。実データでもその分で e2e の k=2 の窓を 2 つ拾っていた (5/9 → c40 3/9)。C18 自身の分 (unit −2、e2e −1〜2) は採点する窓が増えて族が広がった分。1 試験の回帰は持続の名乗り (C21) が 180/180 で拾う
- 本番へ配線するとき (別項目) の判断材料: C18 は C40 込みなので、出荷の gate の膨らみで拾っていた 1 試験の回帰を失う。較正の側に寄せる変更である

**確認の線** (2026-11-29 user 承認。確認範囲 Prow 2026-11-16〜11-27・前の 2 日 (使用済み) を流すだけで数えない。`run-prow-c18-report --confirm` が判定する。on で 3 ジョブそれぞれ):
1. 誤発火: ジョブ自身の失敗が 1 件の窓のうち、そのジョブの下向きタイルがかかった割合 ≤ 2%。失敗 0 件の窓では 0
2. 盲目: ジョブが観測された境界のうち、自分の参照が盲目の割合 ≤ 1%
3. 植え込み (C20 の規則・確認範囲で 1 ジョブ 20 回): (a) few の捕捉が各ジョブ・各長さで ≥ 90%。(b) few と area の植えた区間のうちの捕捉の合計が on ≥ c40。(c) one は線なしで、C40 の分と C18 の分を分けて書く

確認範囲は 12 日で、全 pass の参照に対する本物の k≥2 は 0〜1 窓しか見込めない。得をする側は実質 (3b) でしか測れない。

## 2026-11-29 (2) — C18 の確認: 線は 16/16 成立。得をする側は確認範囲では現れなかった

線のコミット (`3cc081d`) の後に Prow 2026-11-16〜11-27 を取り込み (3 ジョブ・987 ビルド・欠落 0)、`run-prow-c18-report --confirm` で 1 回だけ読んだ。前の 2 日 (11-14・11-15、使用済み) は流すだけで数えていない。出力は `data/logs/c18-confirm-20261129.txt`、取り込みのログは `data/logs/prow-import-c18-confirm-20261129.txt`。

**判定: ALL 16 HOLD**
- 1 誤発火 (on): 失敗 1 件の窓 unit 0/22・integration 0/37・e2e 0/27。失敗 0 件の窓 0/266・0/247・0/262
- 2 盲目 (on): 3 ジョブとも 0/289 境界。off で盲目だったのは unit の 51/289 (17.6%) だけで、integration と e2e はこの 12 日は off でも 0%
- 3a few: 3 ジョブ × 2 長さで 20/20
- 3b few と area の植えた区間のうちの捕捉: on 232・c40 232 (off 233)。**等号で成立**。C18 が検出を遅らせないことは言えるが、探索で見えた「全 pass の直後でも早く拾う」得 (211 → 222) はこの範囲では現れなかった (off で盲目の境界が unit にしかなく、unit の植え込みは off でも全部区間内に拾っていた)

**対照と、線の無い数**
- unit の盲目が解けた 51 境界の窓は失敗 0 件が 49・1 件が 2 で、新しい発火は 0。integration の k=2 の 2/4 は参照が分散ありの窓で、3 モード同じ
- 本物の 2 段 (粗窓 → `#regroup`): 発火 7・失敗したジョブ 14 のうち盲目 1 → 0。帰属 (exact 1・partial 1・none 5) は 3 モード同じ
- 3c one: unit・integration は 3 モードとも 1/20。**e2e は off 9/20 → c40 5/20 → on 5/20 (3 ビルド)、11/20 → 5/20 → 5/20 (12 ビルド)。落ちた分は全部 C40** (C18 自身の分は 0)。探索 (12 → 7 → 6、14 → 9 → 7) と同じ向きで、出荷の gate が 2,000 件超の窓を正規近似で読み、1 試験の失敗を大きく読んでいた分が消える
- area の e2e/12 は off 20/20 → c40 19/20 → on 19/20 (これも C40)

**読み**: C18 は確認範囲で、盲目を解き (unit 17.6% → 0)、誤発火を増やさず、5 試験以上の植え込みの捕捉と時期を変えなかった。全 pass の参照の上の本物の失敗の塊は 12 日に 0 件で、得の側は実データでは未確認のまま。本番に配線するときの判断点は、C18 が C40 込みであるため e2e の 1 試験の回帰の捕捉 (粗い 1 時間窓・ジョブ別) が約半分になることで、1 試験の回帰は持続の名乗り (C21、植え込み 180/180) の担当になる。

## 2026-11-29 (3) — C41: C18 の全 pass の帰無を本番の `#regroup` につなぐ (`LIGHTHOUSE_ALL_PASS_NULL=1`)

user 決定 (2026-11-29): C18 は C40 込みなので、配線すると e2e の 1 試験の回帰の捕捉 (1 時間窓・ジョブ別) が約半分になる (確認範囲 9/20 → 5/20、全部 C40 の分) が、それを受け入れて opt-in で配線する。1 試験の回帰は持続の名乗り (C21) の担当。線 (`minFailures` 2) は動かしていない。

**配線**:
- `coarse-replay-trigger.ts`: `parseAllPassNull` (`"1"` だけ。`test-stream` 以外・`"1"` 以外は起動時に拒否)・`describeAllPassNull` (view `regroup`・`minFailures`・`exactBinaryTail: true`・「Prow 08-19〜11-15 で決め 11-16〜11-27 で確かめた線で、この流れでは未測定」・1 試験の回帰の捕捉が落ちること)・`replayComparator(view, live, regroup)` (`#regroup` のときだけ専用の Comparator を返す)
- `index.ts`: 出荷の Comparator の options を `liveComparatorOptions` に切り出し、opt-in のときだけ `{ ...liveComparatorOptions, allPassBinaryNull: true }` の `regroupComparator` を作る (同じ `windowHistory`)。replay は scope の view で選ぶので、粗窓・RuleBrain の RC replay・`/control/replay` は従来のまま。`prow-attribution.ts` の `regroupOptions` (C18 を測った分け方) と同じ。replay ごとに、全 pass の帰無で採点したジョブと `minFailures` で抑止した窓を 1 行ずつ出す。起動ログに値と basis
- `dashboard.ts`: `allPassNull` を持つ replay の SSE に読み方 (`allPassNull`) を添え、`/status` に `allPassNull` (読み方 + `live`: 起動からの replay 数・採点したジョブ数・抑止した窓数・直近の replay の単位)。数えは購読者の有無の前に行う (ブラウザが無くても `/status` が言える)。未設定なら両方キーごと無い
- `dashboard/app.js`: replay パネルの感度の行の後ろに「all-pass null scored …」(抑止があればその数)・「no group needed it」。**ブラウザでは見ていない** (`node --check` の構文検査は通る)

**試験** (+7、全体 838、全 green): 起動拒否 (子プロセスで `index.js`)・`replayComparator` の選び分け・1 ジョブに 6 件の失敗を全 pass の参照の上に置くと opt-in で `e2e` にだけ dip が立ち `unscoredGroups` が空 (未設定では 3 ジョブとも unscored、C39 の記録どおり)・粗窓の package は opt-in の有無で `generatedAt` を除いて同一・未設定では `/status` と replay の SSE のキーが従来どおり・薄い窓 (20 件) の失敗 1 件は gate を越えるがタイルにならず `suppressed` に名乗る・flaky (0.5) を含む窓のジョブは opt-in でも盲目のまま。
試験を書いて分かったこと: flaky を含む窓は粗窓でも発火しない (この試験は trigger を経ずに同じ replay を直接呼んだ)。

**実サーバ** (別ポート 3011、`prow` 2026-09-24〜26 を 3600 倍、`LIGHTHOUSE_RELATIVE_BURST=1` と併用。使用済みの探索データで、配線の確認だけ): replay は 2 回。
- 09-24 07 時 (`coarse dip (4.7σ)`、参照は流し始めから 7 時間で `THIN` 23%): unit (10,521 件) と integration (822 件) が全 pass の参照のまま採点された (未設定なら `unscoredGroups`)。タイル 1 枚
- 09-26 01 時 (`coarse dip (11.6σ) + relative burst (5 failed > 3.0)`、C39 で見た窓): 3 ジョブとも参照に失敗があり、`allPassNull.units` は空 (出番なし)
- `/status` の `allPassNull.live` は replays 2・scoredGroups 2・suppressedWindows 0

常駐の受け手 (3001) では有効にしていない (C39 と同じく自前の流れでは未測定。有効にするかは user 判断)。

## 2026-11-29 (4) — C42: グループ別の全 pass の帰無で、package の `referenceUsable` とタイルが食い違う不整合

C41 の後のレビューで起票された項目 (台帳 C42) を、手元で再現して範囲を確かめてから直した。

**再現** (ビルド済みの `Comparator`、`allPassBinaryNull: true`、`group_by: ["agentId"]`、3 ジョブ × 30 時間の全 pass の参照、観測 1 時間で `ci-e2e` に 6 件の失敗): `ci-unit` の 1 件を `flaky` (lens の値 0.5) にすると `{ referenceUsable: false, unscoredGroups: ["ci-unit"], dips: ["ci-e2e"] }`。flaky なしなら `referenceUsable: true`。
原因は `curate()` が package の `referenceUsable` を、分ける前の窓 (参照も観測も) に対する `referenceYardstick` で決めていたこと。全 pass の帰無は観測の窓も {0,1} であることを求めるので、1 ジョブの 0.5 で分ける前の判定だけが落ち、グループごとの採点 (`buildScoringUnits`) は進む。C18 で入った食い違いで、2026-08-18 に潰した「`referenceUsable: false` と異常タイルの同居」のグループ版。

**範囲** (起票の文面より狭い):
- 読み手: `index.ts` の replay は「replay reference UNUSABLE」と誤って警告する (package は捨てずに流す)。`prow-attribution.ts` の `replayCoarseThenRegroup` はタイルを捨てて `blind: true` と数える。`dashboard.ts` の `isReroutedAgentBacked` は `gateComparator` (全 pass の帰無なし) を使うので、この食い違いは起きない
- 今の流れでは起きない: Prow (`prow-events.ts`) と `ingest` (`ingest-build.ts`) は pass/fail だけを出し、skipped は捨てる。`test-stream` は疎化しないので重みも付かない。{0,1} だけの unweighted な流れでは、あるグループが採点できるなら分ける前も採点できる (分ける前が偽になるのは参照が薄いか全件失敗のときで、どのグループも採点できない)。よって C18 の Prow の探索・確認の数えはこの修正で変わらない (レポートは回し直していない。この論理による)
- trigger 経由でも届かない: 分ける前の参照が全 pass のとき、出荷の粗窓 (全 pass の帰無なし) はこの窓で盲目になり、失敗数の数えも 0.5 の窓を数えない。C41 の flaky の試験は replay を直接呼んでいる

**修正** (`snapshot-curator.ts`): 分ける前の判定を `pooledUsable` に分け、`referenceUsable = pooledUsable || (全 pass の帰無が on && グループ別 && 採点できた単位が 1 つ以上)`。
起票の完了条件にあった「全グループが unscored なら偽」は採らなかった。off のときは分ける前で真ならグループが全部 unscored でも真で、on だけ意味を変えないため。`globalStats.stdDev` は分ける前の判定のまま (全 pass なら 0)。`SnapshotPackage.referenceUsable` の説明に追記。

**試験** (+1、全体 839、全 green): curator で、1 ジョブが 0.5 を含み別ジョブが失敗する窓で `referenceUsable: true`・`unscoredGroups: ["job-unit"]`・dip は `job-e2e` だけ。off は従来どおり盲目で全グループ unscored、全ジョブが 0.5 なら盲目、pass/fail だけなら C18 のまま。C41 の flaky の試験にも `referenceUsable: true` を足した。

## 2026-11-30 — C43: 常駐の受け手で C39・C41 を有効にし、保持幅は 34 時間のままにする

**user 決定**: 常駐の `ingest` 受け手 (3001) で `LIGHTHOUSE_RELATIVE_BURST=1` (C39) と `LIGHTHOUSE_ALL_PASS_NULL=1` (C41) をセットで有効にする。粗窓の保持幅は 34 時間のままで、自前の `ingest` の主力は `/persistence` とする。どちらの線も自前の流れでは未測定で、値は動かしていない。

**きっかけ**: 受け手は動いていたが、最後の受信が 11-28 10:15 (4 ビルド) で止まっていた。C39〜C42 の作業中の試験は 1 件も届いていない。
この日の `npm test` (839 件、全 green) は、受け手を再起動せずに届いた (4 → 5 ビルド、events 3,376 → 4,215)。受け手が受信できない状態のままだったわけではない。
当時の送り手側に `LIGHTHOUSE_INGEST_URL` が無かった (常設より前に開いたエディタ・shell) 可能性が高いが、当時の実行ログが無く原因は確定していない。受け手も 11-28 10:12 に起動したまま (C39 より前のコード) だった。

**変更**: `run-lighthouse-ingest.ps1` に環境変数 2 行と冒頭の説明。サーバのコードは変えていない。`-KeepHours` (168、保存ファイルの話) は粗窓の保持幅とは別物で、そのまま。

**確認** (タスク `dcp-lighthouse-ingest` から再起動。`dist` は同じ日の `npm test` でビルドしたもの):
- 起動ログに両方の値と basis。`/status` に `relativeBurst`・`allPassNull` (どちらも「not measured on the ingested build stream」)
- `restored 5 builds (5 persistence announcements)`。`builds.jsonl` のハッシュと `/persistence` の応答は再起動の前後で同一
- 粗窓は `referenceCoverage: 0`、相対の同時多発は `blind: true` (`refWindows` 0)。`allPassNull.live` は replays 0

**読み**: 確かめたのは起動と名乗りまでで、常駐の流れで C39 の発火・C41 の採点はまだ起きていない (配線そのものは C39・C41 で 3011 の Prow で確認済み)。
台帳の提案にあった「4 件以上の同時失敗は C39 → C41 が担う」は、参照が足りているときだけ成り立つ。C39 は判定できる参照が 8 窓 (参照は直前の 30 窓) 溜まるまで盲目で、散発的に走らせる流れでは間が空くたびにそこへ戻る。
その間も固定 10 件の同時多発は参照を使わずに発火する (旧プロセスのログでは、粗窓の参照が盲目のまま `coarse burst (10 failed)` で replay が出ている)。続く失敗は `/persistence` が受け持つ。

## 2026-12-02 — C7: 量チャネルの尺度補正を不採用にする (user 決定)

2026-11-02 (8) の見直しで根拠が崩れた案を、台帳でも閉じた。量チャネルは今の物差しのまま「構成の変化の検出器」として運用し、評価は捕捉率 (C3) で読む。
閉じた理由: 今の実データ (試験結果の流れ) の主力は持続・相対の同時多発・全 pass の帰無で、いずれも量の日周を平常にする必要がない。
日周だけを平常にすると push の増減を異常に数える恐れがあり、1 日分の形の保持は常駐の保持設計 (34 時間・168 時間のチェックポイント) にも触れる。
再開の条件 (user が「何を出来事と呼ばないか」を決める) は据え置く。そのときは F1 の量版をハーネスで試してから本番を検討する。

## 2026-12-03 — 次フェーズの整備: 将来柱 (F3・Curated Brain) と自前運用の実地化を C45〜C48 として提案

Phase 0/1・実データ較正 (第 1〜5 段階)・公開 CI 実流検証 (C12〜C42)・常駐 `ingest` 運用 (C30・C37〜C43)・C7 却下・`LIGHTHOUSE_MODEL.md` への総括 (`ff270cd`) までが一区切り付いたため、次フェーズへ着実に進むための作業単位を台帳 (`docs/roadmap.md`) に `状態: 提案` として 4 件整理した (いずれも user 決定前は着手しない)。

**構成と順序の考え方** (すべて opt-in・既定出力バイト同一・前提から小さく積む):
- **`C45` (共通前提、課金ゼロ)**: 決定の型ごとの可逆性宣言 (`brain-adapter.ts`: `replayRequest` = 可逆 / 断定系 = `assertive` / `noAction` = `noop`) と、`ClaudeBrain` 審議の生出力の JSONL 永続保存 (`LIGHTHOUSE_BRAIN_LOG`)。2026-10-08 の作法 2・3 と 2026-11-02 (2) の足りない箇所 D の回収で、`C46` と `C47` の両方の土台になる
- **`C46` (L3 次段階: Curated Brain、前提 `C45`)**: 2026-08-18 の分業方針 (発火は curator、LLM には σ やタイル判定を渡さずレンズ選択だけを渡し、提案は可逆な `replayRequest` に限る) を shadow アダプタとして実装。まずスタブ `AskFn` で課金ゼロのまま全経路を試験で固定し、実課金測定 (`curated_context` アーム含む) は別途予算判断とする
- **`C47` (F3: `$F` の読み手と仮想ストリーム常設、前提 `C45`)**: F2 (`forecast.ts`) と C5 (`forecast-monitor.ts`) の予測区間から楽観・基準・悲観の 3 シナリオを `virtual: true` の独立軸で並走させ、`ForecastMonitor` が `healthy` のときだけ事前名乗りを出す (未較正時は盲目を申告)。まずハーネスで先読み幅と誤名乗り率を事前登録で測ってから本番へ載せる
- **`C48` (自前 `ingest` 運用の実地化、前提だった `C44` は同日に閉じた、上の柱と並走可能)**: 他プロジェクトへの送り手拡張、168 時間経過 (`2026-12-05` 以降) 後の C38 実機初回チェックポイント畳み込み確認、未実施のまま残る C36/C39/C41 の実ブラウザ目視確認、および自前蓄積での初回読みをまとめて回収する

## 2026-12-03 (2) — C45: 決定の型ごとの可逆性宣言と、`ClaudeBrain` の審議の生出力の永続保存

C46 (Curated Brain) と C47 (F3) の共通の前提を、課金ゼロ・既定出力不変の opt-in で入れた。

**可逆性はコードで 1 か所に宣言する**。2026-08-18 の分解で、LLM の誤提案の大半は戻せる `replayRequest` で、断定的な誤警報は 1/22 だった。散文で「慎重に」と頼んでもチャネル別の証拠の物差しにはならなかったので、境界をプロンプトではなく `brain-adapter.ts` の `DECISION_REVERSIBILITY` に置いた (`replayRequest` = `reversible`、`rerouteSchema`・`quarantine`・`schemaUpdate` = `assertive`、`noAction` = `noop`)。読み手は `reversibilityOf` を呼ぶ 3 か所 (`ShadowBrain` の通算・`/brain`・ログの再生) だけで、コピーは作らない。C46 で LLM に許す型を `reversible` に絞るときもこれを引く。

**審議の生出力を残す**。これまで `ClaudeBrain` の審議はメモリ内の `DeliberationRecord` (シナリオごと・prompt なし) だけで、終われば読めず、関所を変えたらどうなったかを知るには実課金の再走が要った。`onDeliberation` の継ぎ目を足し、`LIGHTHOUSE_BRAIN_LOG=<path>` で 1 行 1 審議 (`version: 1`・`recordedAt`・`snapshotTs`・`latencyMs`・`replayScope`・`prompt`・`rawAnswer`・`answerMeta`・`decisions`・`rejected`・`unparseable`・`error`・`discarded`) を fsync で追記する。規律は `ingest-log.ts` と同じ (末尾の未完行は切って名乗り、途中の壊れた行は起動を拒否)。書けなかった行は `onError` で警告し `/brain` の `brainLog.writeFailures` に数える — 黙って欠けたログは「静かなモデル」に見える。

- reset() に捨てられた答えも `discarded: true` で残す。課金はされており、抜くと切り替えの速い走行が静かな走行に見える。再生は既定でこれを除く (`includeDiscarded`)
- `onDeliberation` が投げても審議の失敗 (`stats.failures`) には数えず、`onError` へ回す。記録は Brain の読み手で、決定の経路ではない
- `parseBrainLogPath` は `BRAIN_MODE=claude` かつ `LIGHTHOUSE_SOURCE=mock` 以外を起動時に拒否する (誰も書かないファイルを作らない)

**再生** (`replayBrainLog`): 記録済みの `rawAnswer` を `parseBrainAnswer` に別の `lensGate` / `replayScope` で通し直し、記録時と再パースの決定数・棄却数・型別・可逆性別を並べる。API は呼ばない。

確認: 試験 843 → 856 件 (新規 13 件、スタブ `AskFn` のみ)。スタブの Messages API を `ANTHROPIC_BASE_URL` に置いて本番の配線を `BRAIN_MODE=claude` で走らせ、JSONL に審議が残ること・`/brain` の `tally.byReversibility` と `brainLog`・再起動での未完行の切り落とし (17 バイト) を確認した。その 7 審議を静的な関所 (`validateObserveParams`) だけで再生すると、本番の関所 (`refuseUnrunnableLens`、参照ゾーンを疎化しているので median を拒む) が落とした median のレンズ 7 件が戻る (棄却 7 → 0、`reversible` 7 → 14)。実の答えでの再生はまだ無い (実課金の走行をしていない)。

## 2026-12-03 (3) — C46: Curated Brain を shadow で配線する (`BRAIN_MODE=curated`、スタブのみ)

2026-08-18 の分業方針 (断定は較正済みの curator がゲート、LLM には観測チャネル = レンズ選択だけ) を、課金ゼロのスタブで動く shadow として入れた。実モデルでの測定は含めない (user 依頼の範囲)。

**作り**: 2 つ目の Brain クラスは作らず、`ClaudeBrain` に継ぎ目 `planner` (`BrainPlanner.plan(history, snapshot) → DeliberationPlan | null`) を足した。支出ガード・in-flight の閂・reset の世代・C45 のログはそのまま共有で、`planner` が無ければ L3 のまま (毎回 `renderBrainPrompt`、全型)。`plan` は閂と間隔の検査を通った tick でだけ呼ばれ、null なら呼び出しも間隔の消費もしない。`DeliberationPlan` は prompt に加えて `allowedTypes` (外の型は拒否して `outOfChannel` に数える。`rejectedProposals` にも含む) と `span` (replay の span をコードが入れ、答えの fromTs/toTs は読まない) を持つ。どちらも `parseBrainAnswer` の第 4 引数 (`ParseReading`) で、C45 のトレースに記録し `replayBrainLog` が同じ読み方で再生する。

**`CuratedPlanner`** (`curated-brain.ts`):
- 発火は curator: `dashboard.livePackage(ts)` に baseline 以外のタイルか (盲目でない) 相対の同時多発があるとき (`curatorFlagged`)
- プロンプト (`renderCuratedPrompt`) は、レンズ・実効窓幅・span・保持 (鮮度ゾーンと参照ゾーン)・`group_by` に使えるキー・MDE (`sensitivity` の 1 窓の最小検出の中央値を down / up で)・参照の健全性 (`referenceUsable`・`referenceCoverage`・`unscoredGroups`) だけ。タイル・z・σ・形の名前・大きさは渡さない。試験は、タイルの説明・gateZ・magnitude・stdDev の値と、tile / σ / z / dip / spike / baseline などの語が出ないことを固定した (§12 の転写の罠)
- 許す型は `DECISION_REVERSIBILITY` が `assertive` と呼ばないもの (= `replayRequest`・`noAction`) を引く。応答スキーマ (`CURATED_ANSWER_SCHEMA`) も同じ列挙で、agentId・domain・fromTs/toTs の欄が無い

**重複の抑え方を一度直した**。最初は「同じ span は 2 度訊かない」にしたが、live の span は格子 1 つごとに滑るので、スタブの実走で AR の 1 つの dip を 4 回訊いた。キーを「旗の立った領域の絶対時刻」(タイルの `regionStart`・同時多発の `windowStart`) に変え、span から外れた領域は忘れる。これは planner (コード) がタイルを読むだけで、プロンプトには出ない。

**確認**: 試験 856 → 865 件。スタブの Messages API (`ANTHROPIC_BASE_URL`) で `BRAIN_MODE=curated` を走らせた: 静かな 34 tick で planner は `quiet` 34・呼び出し 0。AR を起こして 40 秒で 3 回 (`repeated` 15)、続けて RC で 4 回。スタブの答えの `rerouteSchema` は全部 `outOfChannel`、median のレンズは本番の関所が拒否し、残った replayRequest の span は curator の span だった。AR は続く回帰なので新しい窓ごとに旗が立ち、窓 1 つにつき最大 1 回訊く (既定の間隔 15 秒がさらに上限をかける)。

**未確認**: 実モデルがこの文脈でどのレンズを選ぶか、静穏時の呼び出しが本当に 0 に近いか (モックの静穏で curator の誤警報が出る率は設計値 4.55% で、そのぶん訊く)。準備済みの `curated_context` アームや shadow の実走は、予算を決めてから別の項目で起こす。

## 2026-12-03 (4) — C48 案 3: C36・C39・C41 のブラウザ目視確認と、dashboard の配信の不具合 3 つ

user 依頼で C48 の案 3 (実ブラウザでの描画確認) を行った。常駐の受け手 (3001、ingest 12 ビルド) は 3 つとも「まだ出ていない」状態 (C36 は `short · 0 of 0`、C39 は盲目 0/8、C41 は replay 1 回・採点 0) なので、出ている状態は記録済み Prow を別ポートで本番の配線に流して見た (3 つの opt-in を全部有効、`test-stream` + `prow`)。

| | 出ていない状態 | 出ている状態 |
|---|---|---|
| C36 flaky の札 | 3001: `short · failed in 0 of the last 0` | 11-02〜11-04: e2e の KubeProxy CLOSE_WAIT に `flaky · failed in 2 of the last 10` (11-04 14:14Z) |
| C39 相対の同時多発 | 3001: `relative channel BLIND (0 of 8)`。11-02〜04: `relative: 0 above 3.4 (reference mean 0.37 over 27 windows)` | 09-05 だけを 300 倍で: 赤い破線のタイル `9 failed — above this stream's usual (3.2)`、09-05 20:00 の窓、8.8 scales |
| C41 全 pass の帰無 | 11-02〜04: replay の到達範囲の行に `all-pass null: no group needed it` | 08-30〜09-09 の replay 12 回すべてに説明が載り、`integration-master`・`unit` を採点 (抑止 0)。ただし SSE での確認で、採点されたグループ名が並ぶ注記を画面では見ていない |

08-30〜09-09 では相対の同時多発 10 窓のうち 8 窓が固定 10 件と重なり、重なる窓は設計どおり実線 1 枚で描かれる。破線になるのは固定 10 件未満の 2 窓 (09-05 20:00・09-06 11:00、どちらも 9 件) だけだった。

**直した不具合 (dashboard の配信)**:
1. `app.js` の接続先が `http://localhost:3001` に固定されていた。skill の §6 のとおり常駐の横に `PORT=3002` で立てると、そのページは常駐の流れを映していた。ページを配信したサーバ (`location.origin`) につなぐ
2. SSE のエラーのたびに `connect()` が `EventSource` を 2 本作り直し、古い組を閉じていなかった。閉じない `EventSource` は自分で再接続してエラーを出し続けるので、サーバが落ちている間は接続が数秒ごとに倍になり、Chrome が約 7 GB に膨れて落ちた (検証用のサーバを止めたとき)。常駐の再起動でも、開いていたタブで起き得た。エラーでは両方を閉じて 1 回だけつなぎ直す
3. `replay_snapshot` はその時点の購読者にしか送られず、後から開いたページは「No replay yet.」と表示していた (常駐では 12-03 11:00 の窓、固定 10 件の同時多発に `#regroup` の replay が 1 回出ていた。結果は baseline だけで、C44 の前の偽の失敗とみられる)。届いていないことを「まだ無い」と表示していたことになる。サーバが直近の replay のメッセージを 1 件持ち、`/events/decisions` に接続した直後に送る。replay 前は何も送らない (試験 1 件、866 件)

**残した見た目の課題**: C39 の注記に C34 の basis の全文が埋め込まれていて、狭い粗窓の欄で 10 行以上を占める。ingest・prow でも Scenario AR/CG/RC のボタンが出ていて (押すと 409)、FINE 欄の見出しが「LAST RC REPLAY」のまま。常駐は再起動するまで 3 の修正が効かない (`app.js` はリクエストごとに読むので 1・2 はすぐ効く)。

## 2026-12-05 — C48 案 2: C38 の畳み込みを常駐の実機で初めて走らせた

user 依頼。常駐の受け手 (3001、`-KeepHours 168`) の `data/ingest/builds.jsonl` で、最古のビルド (11-28 09:23 JST) が 168 時間を越えたので再起動した。

- **1 回目の再起動では畳まれなかった**。畳み込みの切れ目は時計ではなく「ログの中で最も新しいビルドの時刻 − 168 時間」(`foldCount`、`ingest-log.ts`) で、最新が 12-03 22:00 JST のままだったため。台帳の「`2026-12-05` 以降の再起動で」は不正確で、正しくは「最古から 168 時間より後のビルドが 1 件届いてからの再起動で」。受信が止まっている間は何も畳まない (設計どおり。止まった流れの古い分を時計だけで捨てない)
- `npm test` を 1 件送って (866 件・失敗 0) 14 ビルドにしてから再起動すると、`folded the 4 builds older than 168 h into the checkpoint` (11-28 の 4 件、切れ目 11-28 22:39 JST)。ファイルは 14 行・2,330,658 バイト → 11 行 (チェックポイント 1 行 426,577 バイト + 10 ビルド)・2,138,860 バイト
- さらにもう 1 回再起動し、チェックポイントから起こした (`restored 10 builds + 4 from its checkpoint`)。畳む前・畳んだ直後・チェックポイントから起こした後の 3 時点で、`/persistence` の応答は全文一致 (名乗り 5 件)、`/status` の `ingest` (14 ビルド・12,176 事象・失敗 20) も一致
- 今回は 4 件を畳んで約 19 万バイト減っただけ。チェックポイント 1 行 (約 43 万バイト) は畳んだ 4 件 (約 61 万バイト) より小さいが、ビルドが少ないうちは畳んだ効果はまだ小さい

## 2026-12-05 (2) — C48 の再設計: 残りを C49・C50・C51 に分ける

user 依頼で C48 の設計を見直した。案 2 (畳み込みの実走、12-05) と案 3 (ブラウザ目視、12-03 (4)) は済み。残る案 1 (他プロジェクトの送り手) と案 4 (初読み) は性質が違う作業で、台帳の「項目は依頼 1 回の大きさ」にも合わないので分けた。

**分ける根拠になった数字**: 常駐が 11-28〜12-05 の 7 日で受けたビルドは 14 件 (畳んだ 4 件を含む。残る 10 件は dcp-lighthouse 6・agent-hub 4)。どれも人が手で打った `npm test` か `--cwd` の送り手から来た。
- 案 4 の「各ジョブ 10 ビルド以上」は、この速さでは agent-hub で 2 週間以上先になる。案 4 は待っているだけでは進まず、案 1 が律速になっている
- C39 は直前 30 窓 (1 時間窓) のうち、判定できる窓が 8 個要る。日に数回の散発では 30 時間の中に 8 個の時間帯は埋まらず、常に盲目に戻る (C43 の読み)。2 つのプロジェクトの送信は同じ粗窓に入るので、送り手が増えることがそのまま C39 が目を開ける条件になる
- agent-hub の試験を一番多く走らせているのは、人ではなく agent-hub のチーム (deployer など) のセッションで、彼らは usage.md のとおり `npm test` しか打たない。外から `--cwd` で包むラッパーは人が覚えて打ったときにしか効かず、この 7 日の 4 件がその量だった

**送り手の形 (C49 で user が決める)**:
- A. agent-hub の `npm test` が、環境変数 (例 `LIGHTHOUSE_TEST_SENDER` = 送り手スクリプトの絶対パス) があるときだけ送り手を通す。無ければ今と同じく node を直に起こす。リポジトリにはパスを書かず、CI (変数なし) は素通し。コードを変えるのは agent-hub なので、実装の項目は agent-hub の台帳に起票する。量が増える案はこれだけ
- B. 外のラッパーのまま (リポジトリ不変)。量は今のまま
- 採らない案: `NODE_OPTIONS` で全ての `node --test` に送る reporter を差す。どのプロジェクトの試験も、試験の中から起こす子の試験も (agent-hub の統合試験は shim を実プロセスで起こす) 黙って送ることになり、どこから来たビルドかを名乗れない

A でも B でも守ること: `test:coverage` など同じ試験の 2 回目の実行は送らない。持続の検出器は同じ commit の失敗を連続として数えるので、同じ実行を 2 回送ると名乗りまでの実行回数が半分になる。

**初読み (C50) は判定ではなく記述**: 自前の流れには本物の回帰の真値がほとんど無い (人の分類もない) ので、検出力や警報率は読まない。読むのは、3 つの opt-in がこの流れで盲目だった割合・出た名乗りの一件ずつの中身 (本物か、C44 のような環境の偽物か)・C36 の札が埋まったか。数える項目は読む前に台帳に固定する。

**見た目の残り (C51)**: 12-03 (4) で残した 2 つ (C39 の注記に basis の全文、ingest・prow でシナリオのボタンと「LAST RC REPLAY」) と、C41 の採点グループ名の注記を画面で見ていないことを 1 項目にした。

**user 決定 (同日)**: C48 は案 2・3 の記録で閉じた。C49 は案 A で、送るのはまず agent-hub。実装の項目は agent-hub の台帳に C199 として起票した (`npm test` が `LIGHTHOUSE_TEST_SENDER` のあるときだけ送り手を通る・無い・空・指すファイルが無いの 3 通りを試験・`test:coverage` と CI は通らない)。

## 2026-12-05 (3) — C49: agent-hub の `npm test` を常駐の受け手へ送る形を常設した

user 依頼 (チームを使わずこのセッションで)。案 A の実装を agent-hub の C199 として先に済ませ、受け手側の確認をここで行った。

- **agent-hub の C199** (agent-hub の commit `e808a71`、レビューなしで user の言葉で閉じた): `npm test` の入口を `tools/dev/test.mjs` にした。`LIGHTHOUSE_TEST_SENDER` がファイルを指していれば `node <送り手> --job agent-hub -- --import tsx --test "src/**/*.test.ts"`、無い・空なら従来どおり node を直に起こす、指すファイルが無ければ警告 1 行で従来どおり。終了コードは試験のもの。`test:coverage` は自前の `coverage.mjs` を起こすので送り手を通らず、CI は変数を持たない
- **ユーザ環境変数** `LIGHTHOUSE_TEST_SENDER` = 送り手 `server/scripts/lighthouse-test.mjs` の絶対パスを常設した (user 決定)。`LIGHTHOUSE_INGEST_URL` は 11-28 から常設済みなので、新しい shell の agent-hub の `npm test` (チームのセッションを含む) は常駐へ送る
- **到着の確認**: VS Code から起こした shell は新しい値を持たないので、レジストリのユーザ・システムの環境変数で環境を組み直して走らせた。`npm test` は 930 件・失敗 0 で `sent agent-hub build …` を出し、常駐の `/status` の `ingest` は 15 → 16 ビルド (最新は job `agent-hub`)。続く `npm run test:coverage` では `[lighthouse]` の行が出ず、ビルド数は 16 のまま
  - その直前に、この shell の中だけで変数を与えた実行でも 14 → 15 件 (同じく job `agent-hub`、930 件・失敗 0)
  - 組み直した PATH には Git の `sh` が無く、送り手は C44 のとおり Git の `usr\bin` を先頭に足すと名乗った。送り手を通らない `test:coverage` では agent-hub の C126 の hook の試験 5 件が `sh` を起こせず落ちた (終了コード 1)。PowerShell から走らせたときの既知の現象で、C199 の変更によるものではない。送らないので偽の名乗りにはならない
- これで agent-hub の流れの量はチームのセッションの実行回数に比例する。C50 の「各ジョブ 10 ビルド以上」と、C39 の参照 (直前 30 窓のうち判定できる 8 窓) が埋まるかは、この後の蓄積で見る

## 2026-12-05 (4) — C51: dashboard の見た目の残りと C41 の注記の目視

user 依頼。12-03 (4) で残した見た目の課題 2 つを dashboard だけで直した (サーバは `replay` / `ingest` の有無ですでにソースを名乗っている)。確認は記録済み Prow を `PORT=3002` で (C36・C39・C41 を全部有効、`test-stream` + `prow`)、常駐 (3001、ingest) はそのまま新しい `app.js` を配信させて、user が画面を見た。

- **C39 の注記**: basis の全文をやめ、`line fixed by C34` の一句と `(basis)` (`<details>`、開いたときだけ全文) にした。粗窓の欄で 10 行以上 → 4〜5 行
  - 最初の一句「line fixed on other streams, not measured on this one」は Prow の 08-19〜11-15 では誤り (C34 が線を決めた探索データそのもの)。どの流れでも正しい形にした。C41 の「line fixed on Prow, not measured on this stream」も同じ理由で `line fixed by C18` + `(basis)` (replay のメッセージの `allPassNull.basis`) に揃えた
  - 注記は SSE のたびに作り直すので、開いたかを要素の id ごとに持つ
- **mock 以外のソース**: Scenario AR/CG/RC と Stop (どれも mock の生成器を動かす) を隠す。FINE 欄の見出しは常に「fine (last replay)」。prow の再生が流れ切ったときの帯は「Starting a scenario resumes it」ではなく「Recorded stream finished — no more events will arrive.」
- **見つけて直した順番の不具合**: サーバは接続直後に直近の replay を送る (12-03 (4) の修正 3) ので、basis を運ぶ最初の snapshot より先に replay 欄が描かれ、replay 欄の failures の注記にだけ C34 の一句が付かなかった。basis が変わったら直近の replay を描き直す
- **C41 の注記を画面で見た**: 08-30〜08-31 だけを流して 08-30 20:00 の `#regroup` replay を最後に残し、`all-pass null scored ci-kubernetes-integration-master, ci-kubernetes-unit — line fixed by C18 (basis)` を確認。08-30〜09-09 では 3 回のうちグループ名が出たのはこの 1 回目だけで、後の 2 回は `no group needed it`
- 順番の修正後の replay 欄の failures の注記は、閉じた後に user が画面で確認した (`relative: 0 above 3.0 (reference mean 0.00 over 18 windows) · line fixed by C34 (basis)`)。画面で見ていないのは `(basis)` を開いたまま更新をまたいで保つことだけ。dashboard に試験は無い (866 件は不変)

## 2026-12-05 (5) — C47 の決定: F3 は記録済み Wikimedia の植え込みで、相対の目標水準で測る (事前登録)

user 依頼で C47 (F3) の着手前に、測る対象と目標水準の決め方を整理した。推奨どおりで user 決定。規則と基準は台帳の C47 に固定し、データは読んでいない。

**設計に効いた事実**
- 本番で `$F` を宣言しているのは `mock` だけ。`test-stream` は 1 時間窓で `$F` を測っておらず (`stream-profile.ts` の `forecast: false`)、窓要約の履歴は 1 時間なので 1 時間窓では履歴が 1 窓になる (C11)。自前の `ingest` に F3 を届けるには C11 と 1 時間窓の `$F` の較正が先に要る
- 通常 kriging は重みの和が 1 で、予見の平均はほぼ観測した値の範囲に収まる (傾きをほぼ外挿しない)。「悲観が目標を割る」は下り坂の先読みではなく、今の水準と区間の幅から見た「次の窓が L を越える確率」の読み。curator の dip (参照からの相対の変化) とは問いが違うので、先に名乗れる場面があり得るが、仮定せず測る
- Wikimedia は bot の割合で、自然な目標水準も本物の異常の真値も無く、保留期間は使い切っている (全部が探索データ)。mock のシナリオは段差だけで下り坂が無い

**決めたこと** (詳細は台帳の C47)
- 60 秒窓・直近 60 窓・地平 1・5・15・γ̂ は 24 時間の履歴 (F2 の 60 s の腕と同じ)、起点は 1 分ごと。L = 直前 24 時間の窓平均の中央値 − 0.10
- 植え込みは 15 窓で 0.15 下げて 15 窓保つ下り坂を 3 時間に 1 つ、1 つずつ別の写しへ。名乗りと curator (V-a) の dip は、同じ起点で植え込みなしの写しが出していないものだけを植え込みに帰属させる
- 基準 K1 (80% 以上を植え込みの区間の中で名乗る)・K2 (curator の最初の dip より中央値で 1 窓以上先)・K3 (植え込みなしの誤名乗り 5% 以下、シャッフルの対照を並べる)。3 つとも成立したときだけ、本番 (mock の `/forecast`・SSE・dashboard、`ForecastMonitor` が healthy でないときは止めて名乗る) を別の項目として起票する
- 期間は 10-22〜11-16 (F2 の測定 10-01〜10-21 と重ならない日。第 4・5 段階で使用済みの探索データ)

## 2026-12-06 — C47 (F3) の測定: K2 は成立、K1・K3 は不成立。本番の項目は起票しない

2026-12-05 (5) で固定した規則のまま、記録済み Wikimedia の 10-22〜11-16 (読み込みは 10-20 から) で `run-f3-report` を走らせた (コードは走らせる前に commit `9a14c61`、出力 `data/logs/f3-report-20261205.txt`、約 20 分)。

**植え込みなしの流れ (K3)**
| | 起点 | 名乗り | 誤名乗り (起点に対する割合) | 15 窓以内に実際に L を下回った起点 | 名乗りのうち実際に越えた割合 |
|---|---|---|---|---|---|
| 記録 | 36,556 (盲目 884) | 23,467 (64.2%) | 8,095 (**22.1%**) | 16,369 (44.8%) | 65.5% |
| シャッフル | 36,556 | 0 | 0 | 45 (0.12%) | — |

名乗りの引き金は地平 15 が最も多い (1: 18,032・5: 20,735・15: 23,421、重複あり)。

**植え込み (K1・K2)**: 枠 208、盲目 7、評価 201 (割合が 0.15 未満で植えなかった枠は 0)
- F3 の名乗り (帰属したもの): 30 窓以内 79・31〜45 窓 9・無し 113。開始からの窓数の中央値 12 (四分位 7〜18)
- curator (V-a) の dip (帰属したもの): 30 窓以内 39・31〜45 窓 7・無し 155。中央値 20 (16〜25)
- 両方が発火した 23 件で、curator − F3 の中央値 11 窓 (F3 が先 19・同じ窓 2・curator が先 2)

**判定 (事前登録)**: K1 不成立 (79/201 = 39.3%、要 80%)・K2 成立 (中央値 11 窓、要 1)・K3 不成立 (22.1%、要 5% 以下)。3 つそろわないので、本番 (mock の `/forecast`・SSE・dashboard) の項目は起票しない。

**読み方**
- 外れの主因は目標水準 L の置き方にある。植え込みなしでも起点の 44.8% で 15 窓以内に L (24 時間の中央値 − 0.10) を下回る。bot の割合は 1 日の中で 0.10 以上動くのがふつうで、L はこの流れでまれな水準ではなかった。F3 はそれを読んで起点の 64% で名乗り、その 65.5% は実際に越えた。シャッフルでは時間の構造が消え、名乗りは 0 で、L を下回る起点も 0.12%
- K1 の低さも同じ根から来ている。植え込みなしの写しがすでに名乗っている起点は植え込みに帰属させない規則なので、名乗りの多い時間帯に入った植え込みは数えられない (113 件が「無し」)
- K2 の成立は、相関のある実データでは kriging が直近の窓に重みを寄せ、V-a の dip (参照 60 分との相対の比較。第 4 段階で保守的と出ていた、var z 0.533) より早く下がりを拾うことを示す。ただし 23 件だけで、植え込みは清潔なので上限。合成の iid の流れでは逆になる (試験で固定)
- L を作り直す (Δ を広げる・参照を変える) のは、使用済みのデータで線を合わせることになるので行わない。F3 をもう一度測るなら、目標水準を流れの外の意味 (たとえば利用者が宣言する絶対の線) から決め、まだ使っていないデータで事前登録し直す。新しい項目として user が決める

## 2026-12-06 (2) — C45〜C51 の概念レビューの留保: F3 の適用境界・Curated Brain の帰無・JSONL のゼロフィル

C45〜C51 (および C47) の実装を概念面から見直し、次の判断で踏み抜きやすい留保を 3 点記録しておく (コード変更なし)。

1. **F3 (Predictive Control) の適用境界 — 内生的な相対水準 `L` × Ordinary Kriging には居場所がない**
   - C47 で `L = 24h median − 0.10` が K1・K3 とも落ちたのは Δ の値だけの問題ではない。ストリーム自身の過去統計から `L` を合成すると「日周変動に弱い第 2 の簡易 Curator」を作ることに帰着する一方、外生的な絶対基準が無い流れで先読みしたい対象は本来「傾き (ドリフト) の外挿」だが、Ordinary Kriging は重みの和が 1 で傾きを外挿しない
   - したがって、傾きを外挿しない `$F` の予測区間シナリオが意味を持つのは、**目標水準 `L` がストリームの外から与えられる絶対制約 (SLA 境界・ディスク空き容量・エラーバジェット上限など) である対象に限る**。外生制約の無いストリームにはこのパターンを適用しない
   - また K2 (両方発火した 23 件で中央値 11 窓先) は、起点の 64.2% で鳴る浅い線と保守的な V-a (`var z ≈ 0.53`) の**動作点の差**が混ざっているため、「kriging 単独の先行力が実証された」とは読まず、23 件・清潔な植え込みの上限という留保を保つ

2. **Curated Brain (`BRAIN_MODE=curated`) の情報遮断の逆説 — 実モデル測定時は定数ルールを帰無仮説に置く**
   - C46 (`renderCuratedPrompt`) は §12 の転写の罠を断つためタイル・z・σ・形の名前をすべて伏せている。その裏返しとして、ライブレンズが pooled (`group_by` なし) のとき、モデルに渡る固有情報は実質 `windowMs`・`span`・pooled の `mde` 1 行・`groupKeys` の名前リストだけになる
   - 短時間バーストか特定グループの局在かを区別する観測上の手がかりがプロンプトに無いため、合理的なモデルほど「毎回 `group_by` と細窓を固定パターンで出す定数ポリシー」に収束しやすい
   - 次に予算を取って実モデルで `BRAIN_MODE=curated` を測るときは、**決定論の定数ルール (C24 の `#regroup` 自動発火や固定の細窓 replay) を帰無仮説に置き**、軸が多く全組み合わせを自動 replay できない状況や MDE・保持制約・`unscoredGroups` を読んだレンズ選択で何が上乗せされるかを先に定義してから走らせる

3. **JSONL 永続ログ (`BrainLog`・`ingest-log`) の異常停止時ゼロフィル (`\0`)**
   - `brain-log.ts` と `ingest-log.ts` は起動時に「末尾の改行なし未完行」を切り落とすが、Windows の異常停止やスリープ断では改行の直後に NUL バイト塊 (`\0`) が残り、次回起動の追記がその直後に繋がって `\0\0...{...}\n` という行ができることがある (姉妹プロジェクトの実運用ログで観測)
   - 現状の実装はその行を「途中行の破損」として起動を拒否する。黙って壊れるより安全なので挙動は変えないが、将来 `unreadable line` で起動拒否に遭遇したときはまず行頭の `\0` パディングを疑うこと (必要になった時点で警告つき行頭 `\0` 除去を検討する)

## 2026-12-18 — C50: 自前の `ingest` の蓄積の初読み (記述。判定ではない)

読む項目は読む前に台帳へ固定した。その時点で見えていた値は、ジョブごとのビルド数・名乗り 5 件がすべて C126・現在の C39 が盲目・今回の起動の C41 が 0 回。
読んだのは常駐の `data/ingest/builds.jsonl` (畳んだ 17 件はチェックポイントの ID と検出器の状態、残り 10 件は生) と常駐のログ。線は動かしていない。時刻は UTC。

**ビルド (27 件)**

| ジョブ | 件数 | 期間 | 送信のあった日数 |
|---|---|---|---|
| dcp-lighthouse | 10 | 11-28〜12-09 | 5 |
| agent-hub | 11 | 11-28〜12-14 | 4 |
| cairn | 5 | 12-15〜12-16 | 2 |
| traffic-flock | 1 | 12-16 | 1 |

**C36 (flaky の履歴)**: 次の名乗りは `short` を抜ける。最新ビルドの試験のうち 10 本の履歴がそろうのは dcp-lighthouse 791/873 (90.6%、すべて quiet)、agent-hub 870/922 (94.4%、quiet 865)。
quiet でない 5 本は C126 で、C44 の偽の失敗が直近 10 本に残っている。抜けるまでは、本当に壊れても `flaky` の札が付く。出た名乗り 5 件の札はすべて `short` (0/0)。

**C39 (相対の同時多発)**: 一度も目が開かない。参照 30 窓 (30 時間) の中で事象のある 1 時間窓は最大 6 (要 8)。最初のビルドから 493 時間、C43 (11-30) から 431 時間の、どちらも盲目でなかった時間は 0%。発火 0。
これはビルドの開始時刻からの数え (畳んだ分は時刻しか残らない) で、実行が正時をまたぐ分は数えていない。常駐の実測 (判定できる参照窓 2 など) とは食い違わない。送り手が 4 つになった 12-15〜16 も最大は 6。

**C41 (全 pass の帰無の replay)**: C43 以後の replay は 1 窓 (12-03T11)。きっかけは固定 10 件の同時多発 (C24) で、中身は C126 の偽の失敗。参照が使えず、採点したグループは 0 (起動のたびに引き直すので、ログには複数行ある)。
抑止の件数は起動内のメモリだけでログに残らない。C43 より前の 11-28T00 の replay も同じ C126。偽を除くと replay は 0。

**名乗りと失敗の分類** (失敗は通算 22 件)

- 20 件: agent-hub の C126 の hook 試験 5 本 × 4 ビルド (11-28〜12-03)。PATH に `sh` が無い環境の偽物 (C44)。名乗り 5 件はすべてこれで、除くと名乗りは 0
- 2 件: agent-hub 12-14T15:25 の C181・C185 の再試行の試験。3 分後に同じ commit・同じ未コミット差分のハッシュで通った → 回帰ではなく flaky の形 (追跡外のファイルはハッシュに入らない)。1 回だけなので名乗らないのは規則どおり

**読み**: この送信の量で働いているのは持続の名乗り (`/persistence`) だけで、C39・C41 は有効でも何もしていない。C39 の 8 窓は、30 時間のうち 8 つの別々の時間帯に試験が走ることを要り、人とチームの散発の実行では届いていない。
本物の回帰は観測されていないので、名乗りが役に立つかはまだ言えない。

## 2026-12-20 — 隣接知見メモ: Anthropic Rattle（AI 生成コード向け形式検証言語）と灯台モデルの補完関係

Anthropic が公開した研究プレビュー言語 **Rattle** (`anthropics/rattle`: Rust 風システム言語 + `requires`/`ensures` 契約 + 並列キャッシュ型証明チェッカ `AnTT` + x86-64 機械語バイト列までの意味論保存検証) を調査し、DCP / 灯台モデルとの関係を整理した (`docs/LIGHTHOUSE_MODEL.md` §7 にも追記)。コード・台帳の変更は無し。

1. **問題設定の一致と軸の直交（静的演繹 vs 動的較正ストリーム）**
   - Rattle は `LIGHTHOUSE_MODEL.md` §2 と同じ前提（「AI 生成コードの物量に対し、人間の行単位レビューもサンプル点だけの単体テストもスケールしない」）から出発し、コンパイル時の全称証明で解こうとする
   - Rattle自体は x86-64 Linux 限定・未監査・メンテ対象外の研究プレビューであり実装乗り換えの対象ではないが、「コンパイル時の閉じた論理（Rattle 等）」と「その外側を連続監視する較正つきストリーム観測（DCP / 灯台）」は競合せず対（つい）のレイヤーになる

2. **Collusion（共謀）の移動と、灯台が見張るべき境界の純化**
   - `LIGHTHOUSE_MODEL.md` §6.5 の Test/code collusion（同一エージェントが実装とテストを書くと甘いテストで素通りする問題）は、形式検証でも **Specification collusion（エージェントが契約まで書けば、自明に通る弱い `ensures` や現実とズレた `requires` で通せてしまう問題）** に形を変えて残る
   - さらに外部 API・分散タイミング・非定常な実運用ストリームは閉じた定理の外にある。静的検証が強くなるほど、灯台の監視対象は実装バグから ① `spec_author` と `impl_author` の分離監視、② 未証明の仮定（`admit`/`sorry`）やキャッシュ失効の面積推移（§3 `gap_vec` の証明版）、③ 静的契約の外側にある実ストリームの較正・盲目管理へと純化される

3. **散発テストの疎問題（C50）と `weight_source`（§6）への示唆**
   - C50 で人間・チームの散発的なビルド単位 `npm test` は時間窓統計（C39）に対して疎すぎることが分かり、また §6 の `weight` は mutation test の計算コストの高さから `1.0` 固定になっていた
   - `AnTT` が狙うサブ 100 ms 級のインクリメンタル証明キャッシュ再検証は、重いビルド単位テストより遥かに細粒度・高頻度（関数・補題単位）の検証イベント流を生む。将来 `weight_source` の語彙を広げる際、`uniform` / `property_based` / `mutation` の上位に `formal_contract`（証明済み契約）や証明穴イベントを位置づけると、フルスイート再実行コストなしに検証強度の濃淡を `$ST` ベクトルへ載せられる

4. **「極小の決定論チェッカ + AI の提案探索」の同型性と `$Q` 契約**
   - LLM の推論自体は信用せず候補（実装 + 証明項）だけを出させ、極小の決定論カーネル (`AnTT`) が受理・拒否する構造は、§12 の転写の罠を経て C45・C46 で到達した `CuratedBrain`（可逆なレンズ提案のみ）+ 決定論コア (`isScorable`・`lensGate`・`DECISION_REVERSIBILITY`) と同型である
   - Rattle がソースから機械語バイト列まで意味論保存を契約で縛るのと同様、現在 `CLAUDE.md` に散文で置いている統計層の不変条件（`median` のプール不可、疎化時の実保持 `count` 保存、`allPassBinaryNull` の `{0,1}` 無加重制約など）を、将来 `$Q` レンズ合成の宣言的な事前・事後条件（パイプライン契約）として表現する方向は有力な設計候補になる

## 2026-12-20 (2) — C52〜C55 の起票: `$Q` の層間書込契約・`CuratedPlanner` の制約整合・送り手の未追跡ファイル

現状の実装 (`server/src/`・`server/scripts/`) を点検し、実行時へ漏れる契約の隙間と日常 `ingest` 運用の改善を **C52〜C54** (決定) と **C55** (提案) に分けて `docs/roadmap.md` へ起票した。実装は別チームへ依頼する。

- **C52 (`$Q` の層をまたぐ書込契約と `/control/replay` の格子指定)**
  - `q-registry.ts` の `QWriteGate` は `(params)` しか受け取らず `scope` (`target`・`view`) を知らないため、`observe`・`compare`・`forecast` の単層検証は通っても、同じビューに跨る不変条件 (`assertComparable`・`summarizable`・対応する `observe` の有無) が `registry.set` 時に閉じない。結果として、不整合な組が swap history (`registry.rows()`) に採用済みとして残ったあと、毎秒の `forecastMonitor` や `/forecast` で `RangeError` を投げる経路が残っている。フォールバック行 (`compare:test_result:v1` など `#view` なし) への書込が、それを継承する `#coarse`・`#fine` に波及する点も書込関所で検査する
  - あわせて `dashboard.ts` の `/control/replay` は `{ window_ms }` 固定 (`align` 省略 = `"first_event"`) のため、`/control/compare` を `null_model=variogram` に切り替えると 400 で手動 replay 不能になる。未指定時の既定出力はバイト同一に保ったまま、任意の `align` (および `origin`) クエリ引数を通す
- **C53 (`CuratedPlanner` のプロンプトと `lensGate` の契約整合)**
  - `curated-brain.ts` の `CURATED_PREAMBLE` は `align` を案内せず、`decay` を無条件に案内しているため、リプレイ先の `compare` が `variogram` (要約履歴つき) になったり疎化つきの保持構成と組み合わさると、プロンプトに忠実な提案ほど `index.ts` の `refuseUnrunnableLens` で `gateRejected` になる。`CuratedEnvironment` / `CuratedContext` に有効なレンズ制約を渡し、禁止語秘匿 (`curated-brain.test.ts` の転写防止テスト) を保ったまま案内を `lensGate` と一致させる
- **C54 (`lighthouse-test.mjs` の未追跡ファイル込み dirty ハッシュ)**
  - `commitUnderTest` が `git diff HEAD --binary` のみを読むため、`git add` 前の新規ファイル追加・編集中の試験実行が clean `HEAD` と同一 commit になり、`PersistenceDetector` の「同一 commit で一度 pass した試験は flaky とみなす」抑止が誤って効き得る (C50 のログ読みでも確認した境界)。`git ls-files --others --exclude-standard` で拾える未追跡ファイルをサイズ上限・fail-closed つきで dirty ハッシュへ織り込む
- **C55 (`CuratedBrain` の対・定数 replay 評価ハーネス、提案)**
  - 有料 API を走らせる前に、決定論の固定 replay (`#regroup` 等) を帰無仮説として `CuratedPlanner` の上乗せを測るハーネス。対象ストリーム・シナリオ・基準の事前登録が要るため `提案` で置く

## 2026-12-20 (3) — C52 レビューの指摘 2 件への対応 (関所の一本化・空の `origin`)

- **関所の乖離 (構造)**: `index.ts` の `refuseUnrunnableLens` は `compare#fine` と疎化しか見ず、`registry.set` が C52 から課す `forecast#fine` の `summarizable` (mock で常設) を知らなかった。shadow が `align` 省略や `decay` つきのレンズを出すと `lensGate` は通し、適用経路なら弾かれる二重コピーのズレ (C52・C53 の「took the default without an answer」で未起票だった分)
  - 案 ① (関所の一本化) を採った。`QRegistry.check(scope, params)` を切り出し (`set` の検査部分そのもの・書込なし)、`refuseUnrunnableLens` は `registry.check("observe:test_result:v1#fine", lens)` + 疎化の検査だけになった。`validateObserveParams`・`assertComparable` の直呼びは消えた
  - 案 ② (単発 replay を常設 `#fine` と別ビューへ) は採らなかった。RuleBrain の RC replay の書込先と mock の出力が変わり、既定の出力のバイト同一を崩す。自由なレンズが要るなら別項目で起票する
  - C53 の `lensConstraintsOf` は関所に問うので自動で揃う: mock (`forecast#fine` あり) で `{ epochAlign: true, decay: false, quantiles: false }`、`forecast#fine` が無い構成では従来どおり `{ false, true, true }` (dist に対する手動確認)。mock の `BRAIN_MODE=claude/curated` の shadow はこれまで通っていた `first_event`・`decay`・中央値の提案が `gateRejected` に数えられるようになる
- **空の `?origin=` (軽微)**: `Number("") = 0` で暗黙に epoch 格子へ切り替わっていた。空白のみの `origin` は `NaN` にしてレンズの規則で 400 (空の `align` と揃えた)
- 確認: 追加 1 件 (`q-registry.test.ts` の `check()`)、`dashboard.test.ts` の 400 の列に `origin=`・`origin=%20`・`align=` を追加。npm test 899 件成功

## 2026-12-20 (4) — C53 レビュー: 合格・指摘なし。関所の純粋性を前提として明記

- C52 で挙がった関所の乖離は (3) の案 ① で閉じ、`lensConstraintsOf` は `curated-brain.ts` を触らずに追随した (レビューの見立てどおり)
- 留意点「gate は審議ごとに最大 4 回試し呼びされるので純粋な検査であること」を、`lensConstraintsOf` と `QWriteGate` の注記に書いた (`check()` も書かれない行で書込関所を走らせる)。現在の関所 (`index.ts` の compare・forecast の 2 つと層間の関所) は throw だけで副作用なし。拒否の計数は関所の外 (`ClaudeBrain` の `gateRejected`)

## 2026-12-20 (5) — C54 レビュー: 合格・指摘なし

- 3 条件すべて達成。リポジトリのトップから列挙・パス順なので実行場所によらず同じハッシュ、1 MiB 超は size + mtime、長さつきの区切りでファイル境界の衝突なし、未追跡 0 件なら従来の追跡差分だけのハッシュと一致、`lstatSync` で壊れた symlink・入れ子リポジトリでも落ちない、失敗は `undefined`
- 台帳の「took the default」(常設の未追跡 `.claude/settings.local.json.bak`) は、中身が変わらない限り毎回同じ `HEAD+dirty.<hash>` になり、`PersistenceDetector` の同一 commit での flaky 抑止はそのまま効く。対応不要

## 2026-12-20 (6) — C55 を決定に上げる: モックの合成植え込み 4 種・同じ replay 回数の特定率・スタブだけ

user 決定。対象はモックへの合成の植え込み (① 1 agent 局在 ② agent をまたぐ domain 局在 ③ 粗窓より短いバースト ④ agent × domain の交差、と植え込みなしの対照)。基準は同じ replay 回数 (発火 1 回に 1 本) での特定率。課金はしない (実モデルの実行は別項目)。判定の線は台帳 C55 に測る前に固定した (50 シード、② ③ ④ で +0.20、① で −0.05 以内、対照の誤警報率は +0.02 以内)。

- 予想される逆説 (2026-12-06 (2) の 2): `renderCuratedPrompt` は形の手がかりを伏せているため、プロンプトだけを読む方針は ② と ③ を区別できず、1 本の replay では両方で固定ルールを上回れない見込みが高い。ハーネスはこれを数字で確かめる場所で、線を割っても失敗ではなく結果として記録する
- 「プロンプトの文字列だけを読む」スタブを置くのは、package や真値を読む方針が実モデルより強く見えてしまう漏れを防ぐため

## 2026-12-20 (7) — C55: 固定 replay を帰無にしたハーネスの結果 (スタブ 2 方針・50 シード。実モデルは走らせていない)

`server/src/c55-{plants,harness,stubs}.ts`、起動口は `run-c55-report.ts` (`npm run build && node dist/run-c55-report.js`、数分・API 呼び出しなし)。

**植え込み** (強さは検出を走らせる前に決めた): ① agent-C の pass 0.95→0.70 (AR と同じ低下) 20 秒、② auth domain を 16.6% 反転 20 秒、④ agent-C × auth を 51.5% 反転 20 秒 (② ④ は pooled の低下幅を ① に揃え、発火の理由は同じで失敗の置き場所だけが違う)、③ agent-C の 2 秒バースト (RC と同じ pass 0.20)。開始は 60 秒の助走のあと 0〜10 秒のシードつきのずれ。対照は植え込みなしで 600 秒。

**採点の決め方**
- 発火 = 本番の `CuratedPlanner` が尋ねた tick。固定ルールもその発火の同じ区間・同じ保持を読む (違いはレンズだけ)。固定ルールのレンズはライブの粗窓 (10 秒) に `group_by: ["agentId"]` (本物の `#regroup` は旗の立った 1 窓だけを再生するが、ここでは区間を揃えた)
- 特定 = replay の `group_by` のキーが植えたセルのキーと一致し、そのグループに baseline 以外のタイルが立ち、窓が植えた区間と重なる。粗い/細かいグループと pooled は数えない。発火が無いシードはどの方針も未特定
- replay の採点はタイル数の上限なし (`maxTiles: Infinity`)。`lensGate` は mock の `$Q` 行を組んだ `registry.check` (index.ts の `refuseUnrunnableLens` が足す拒否は `forecast#fine` の `summarizable` が先に拒む)。行は index.ts から import できないのでハーネスに写してある

| policy | ① agent | ② domain | ③ burst | ④ agent×domain | 対照の誤警報率 | gateRejected | discarded |
|---|---|---|---|---|---|---|---|
| fixed | 0.98 (49/50) | 0.00 | 0.62 (31/50) | 0.00 | 0.21 (19/90) | 0 | 0 |
| constant (常に agentId) | 0.98 (49/50) | 0.00 | 0.62 (31/50) | 0.00 | 0.21 (19/90) | 0 | 0 |
| prompt-reading (出ているキー全部) | 0.00 | 0.00 | 0.00 | 1.00 (50/50) | 0.04 (4/90) | 0 | 0 |

発火 (発火したシード): ① 157 (49)、② 155 (50)、③ 44 (34)、④ 157 (50)、対照 90 (43)。

**判定 (台帳の線)**: constant は FAIL (② ③ ④ 未達、① と誤警報は達成)。prompt-reading は FAIL (① ② ③ 未達、④ と誤警報は達成)。

**読み**
- ③ の線はこの植え込みと発火の規則では**どのレンズでも届かない**: 発火したシードが 34/50 で、固定ルールがすでに 31。上回れるのは最大 3 シード (+0.06)。pooled の 10 秒窓が鳴るほど強いグループ局在のバーストは、agent に割った 10 秒窓ではもっと強く見える。「粗窓より短い」を固定ルールへの難問にするには、発火が replay より粗くない形 (別の発火器か、agent キーでは名指せないバースト) が要る
- ② ④ の固定ルールは構造上 0 (agentId のグループは domain やセルを名指せない)。この 2 本の線が測るのは「キーの選び方」だけ
- プロンプトだけを読む方針は、どこに失敗が置かれたかを読めないので、1 本の replay では 1 種類の切り方にしか当たらない (2026-12-20 (6) の予想どおり)。②・④ の両方を 1 つの固定したキー集合で取ることは、特定の定義上できない
- 対照の誤警報率 0.21 は「pooled が偶然鳴った区間を、同じデータで割り直した replay」の条件つきの率で、設計値 4.55% と比べるものではない

**測定器の欠陥 (直した)**: 最初の実行は `mock-stream-generator.ts` の `seededRng` を使っていた。この関数は mulberry32 の加算定数が無く、**全シードが周期 37,956 の同じサイクルに落ちる** (約 70 秒分の事象)。50 シードが独立でなく、pooled の誤警報率が 1 package あたり 0.16% だった。`calibration.ts` の `mulberry32` に替えると 5.3% (20 シード・1220 package)。上の表は差し替え後。最初の実行の表は破棄した (fixed ① 50/50・③ 39/50・対照 0/4)。植え込みの比率の元になる domain の割合も数え直した。`seededRng` を使うのは試験 (`mock-stream-generator`・`rule-brain`・`e2e-verify`) だけで、較正と A/B の測定は別の `mulberry32` なので影響しない。`seededRng` 自体は変えていない。

## 2026-12-22 (1) — C56: `seededRng` を `mulberry32` に揃えたら、RuleBrain の baseline の誤警報 34% が出た (C58 を起票)

**直したこと**: `mock-stream-generator.ts` の `seededRng` は `calibration.ts` の `mulberry32` を呼ぶだけにした (PRNG のコピーは 1 つ)。名前と呼び出し側の形は同じ。本番の既定 (`Math.random`)・較正・A/B・C55 のハーネスは `mulberry32` 自体を変えていないのでバイト同一。

**試験**: 「シード 1 と 2 の先頭 100,000 個が 3 個連続の並びを 1 つも共有しない」と「同じシードなら同じ 100,000 個」。要素ごとの不一致は旧実装でも通る (同じサイクルのずれた位置でも要素ごとには違う) ので使わない。値 1 個の一致は 2^32 の中で偶然に起きる (`mulberry32` でもシード 2 の 15,153 個目がシード 1 の 10 万個の中にあった) ので、3 個の並びにした。旧実装ではシード 2 の 9,031 個目から並びが一致し (尾を抜けてサイクルに合流)、新しい試験は落ちることを確かめた。`seededRng` と `mulberry32` が 1000 個一致する試験も足した。

**落ちた試験 2 件 (シードは選び直さず、線を保ったまま todo にした。user 決定)**
- `e2e-verify` の baseline quiet (本番の設定 `windowMs` 5000・tick 1 秒・600 秒・20 シードで決定 0): 8/20 のシードで `rerouteSchema` が出る。シード 1〜200 では 68/200 (34.0%) で、agent はほぼ均等 (A 20・B 21・C 21・D 24)。それまでの「20 シードで 0」と、試験の注記にある per-agent baseline の修正の効果 (大域 0.80 で約 30% → 0) は、全シードが同じサイクルに落ちる旧 `seededRng` での 1 標本だった。本番の mock は `Math.random` なので、ダッシュボードの primary もおそらく同じ率で誤警報している
- `e2e-verify` の live AR (実タイマ、シード 42): 全体の実行で 1 回落ち、単独では 5 回中 1 回落ちた。注記の「30 回で 0」も旧 `seededRng` での測定
- シードを静かなものに選び直すのは、警報率を設計値に合わせて調整するのと同じなのでしなかった。2 件は `{ todo }` で走り続ける。直すのは C58

**ほかの `seededRng` の使い手** (`mock-stream-generator`・`rule-brain` のシード 2025・`e2e-verify` の残り) は列が変わっても通った。

**受け手の JUnit の読み (直した)**: 落ちた todo は node の JUnit で `<skipped type="todo">` と `<failure>` の両方を持ち、`prow-import.ts` の `parseJunit` は「failure が skipped に勝つ」ので失敗と読んでいた。node 自身は落ちた todo を実行の失敗に数えない。todo の印を付けた試験が毎回の新しい失敗として数えられないよう、`<skipped type="todo">` はどちらの順でも `failure` より勝つことにした (試験を 1 件追加)。`data/` の記録済み Prow・Treeherder・ingest に `type="todo"` は無いので、既存の読みはバイト同一。
- todo にする前の全体の実行 (build `1797939429752-22640`、2 件失敗) と、todo にした後・この修正の前の実行 (build `1797939895080-1744`) が常駐へ送られ、後者で**持続の名乗り 2 件**が出た。これは偽物で、`/persistence` の名乗りの履歴に残る。常駐はビルドして再起動するまでこの修正を持たない。

## 2026-12-22 (2) — C56 のレビュー: `parseJunit` が名前に `>` を含む試験を潰していた (C59)

**レビュー**: `6ecc8ca` を `/code-review medium` に通した。C56 の変更自体に直すべきバグは無し。指摘を実物の node の出力で確かめる途中で、C56 より前からの不具合が見つかった。

**不具合**: タグの正規表現が最初の `>` で切れていた。node の JUnit reporter は属性の中の `>` をエスケープしない (XML としては正しい) ので、`a > b` という名前の試験は名前・classname・時間を失い、ジョブの中で同じ `testId` (`::`) に潰れる。`data/ingest/builds.jsonl` の各ジョブの最新ビルドで名前が空だったケースは agent-hub 19/964・cairn 9/456・dcp-lighthouse 3/917・traffic-flock 2/606。

**直したこと**: 引用符の中の `>` ではタグを閉じない。試験 1 件を追加し、`>` を含む名前がある試験ファイル 3 つの実際の JUnit (169 件) で、空の名前が 0 件になることを確かめた。
- 該当する試験の `testId` が変わるので、持続・flaky の履歴はそこで切れる
- 常駐はビルドして再起動するまで旧い読みのまま

**PRNG の写し**: (1) の「PRNG のコピーは 1 つ」は誤りで、`ab-fixture.ts` と `dashboard.test.ts` に同じ実装の写しが残っていた。`server/src/prng.ts` に 1 つだけ置き、`calibration.ts` はそこから再輸出する。生成器は較正のモジュール群を読み込まなくなった。実装は同じなので乱数列は変わらない。

## 2026-12-24 — C58: `RuleBrain` の baseline の誤警報 34% の内訳と、線の決め直し

**内訳 (直す前、シード 1〜200、本番の設定 600 秒)**
- 誤警報したシード 68 本 (34%)、決定 169 件 (`rerouteSchema` 86・`replayRequest` 83。RC も同じ揺れから出ていた)。agent はほぼ均等
- 1 agent-tick が線の下に入る確率は 7.8e-4。3.5σ の名目 (正規近似 2.3e-4) の 3 倍以上で、二項の歪み (p が 1 に近い) による。線のちょうど上の裾は約 1e-3
- 線の下の tick の次の tick も下である確率は 38%。5 秒窓を 1 秒ごとに読むので、2 tick 連続は同じ失敗の見直し
- 学習した baseline のずれは主因ではない (真の率を baseline にした同じ線では 90/200 でむしろ多い)

**決めた線 (測ったあと・直す前に固定。α は user 決定)**
- 線は `min(baseline − delta, 正確な二項の下側の裾の線)`。裾は `TAIL_ALPHA = 2e-6` = 10 分・4 agent で 0.1% の予算を、非重複の 5 秒窓 480 個に Šidák で割った値。率に合わせた当てはめではない
- n≈62 での発火線: agent-A/C 0.850 → 0.774、B 0.736 → 0.645、D 0.767 → 0.677。小さい退行は捕まえにくくなる
- baseline を学ぶのは `baseline − delta` 以上の tick だけ (C58 まではこれが発火線と同じだった)。線まで学ぶと、窓が埋まる途中の退行が baseline を引き下げた (live AR、200 ms tick で 0.92→0.88、発火せず)

**AR の遅れを見て `REGRESSION_TICKS` を 2 → 1 (user 決定)**
α を決めたときの「AR の 5 秒は届く」は期待値だけの見積もりで誤りだった。仮想時計の AR (agent-C 0.95→0.70) をシード 1〜200 で測った 5 秒以内の割合と、純粋な baseline で誤警報したシード:

| 線 | 5 秒以内 | 8 秒超 (30 秒で未発火を含む) | 誤警報 |
|---|---|---|---|
| C58 の前 (3.5σ、2 tick) | 93% (186) | 5 | 68/200 |
| 正確な裾、2 tick | 61% (122) | 30 | 0/200 |
| 正確な裾、1 tick (採用) | 87% (173) | 17 | 2/200 (シード 121・148) |

- 採用した構成の誤警報 1% は、α を決めた予算 0.1% を超える (予算は独立な窓を数えており、1 秒 tick の重なる窓は数えていない)。α は合わせ直していない
- §10 の「5 秒以内」はシードしだいで満たさない。仮想時計の試験はシード 42 の 1 標本

**試験**
- live AR は本番と同じ窓 5 秒・tick 1 秒 (`timingScale` 0.5) にした。3 秒窓は n≈37 で 0.70 の窓が線の下に入るのが 58%、200 ms tick は EWMA が本番の 5 倍速く動く
- baseline quiet (固定の 20 シード) と live AR の todo を外した。線もシードも変えていない
- 200 シードの数えは `node dist/run-rule-brain-quiet-report.js`

**レビューで足した測定 (同日)**: RC も同じ発火線を使う。agent-C の pass 率 0.20 が 2 秒 (20 s〜22 s) の植え込みを、本番の設定でシード 1〜200 に流すと、RC の `replayRequest` は直す前 (`7993d3d`) 200/200、直した後 190/200。同じ 2 秒バーストで AR の `rerouteSchema` も出る (200 → 195)。AR が短いバーストにも出るのは C58 の前からで、変わっていない

## 2026-12-25 — prompt-audit (2 回目): 応答スキーマの `lens` を閉じ、`claude` モードのプロンプトを関所に揃えた (実 API で受理を確認)

1 回目は 2026-09-27 (`7d5bf48`)。今回の変更は `b686f51`。

- **応答スキーマ**: `BRAIN_ANSWER_SCHEMA` と `CURATED_ANSWER_SCHEMA` の `lens` が、キーを挙げない開いたオブジェクトだった。structured outputs は全オブジェクトに `additionalProperties: false` を求める。`LENS_ANSWER_SCHEMA` (名前と型だけ、全欄任意) にして 2 つで共有した。値の合否は従来どおり関所が決める
- **プロンプトと関所のずれ**: mock では `forecast#fine` があるので関所は `first_event`・`align` の省略・`decay` を拒否するが、`claude` モードのプロンプトは案内し続けていた (C53 で直したのは `curated` だけ)。`lensConstraints` を渡し、審議ごとに関所へ問う
- **レンズの助言を削除**: 「細い `window_ms` と `group_by` の両方が要る」は RC の答えそのものだった。2026-08-18 の shadow 実走とはプロンプトが違うので、件数を直接比べない

**実 API の確認** (`claude-sonnet-5`、effort low、作り物の入力で各モード 1 回): 両方とも受理、`end_turn`、棄却 0、`unparseable` なし。出力は `claude` 286・`curated` 252 トークン。2026-09-27 の節の (e)「実 API 未通過」はこれで閉じる。

- `claude` は 2 tick の agent-C 0.95→0.70 に、1 秒窓 × `agentId`・`align: "epoch"` の replay と reroute を出した。`curated` は `noAction`
- 確かめたのはスキーマの受理と読み取りまで。各 1 回なので、レンズ選択の質は何も言えない (C46 の実モデル測定は未実施のまま)。`lensGate` は既定の `validateObserveParams` で通し、本番の関所での実走ではない。修正前のスキーマが本当に拒否されるかも試していない
- `npm test` 925 件成功 (追加 3 件: 制約つきのプロンプト、審議ごとの読み直し、スキーマの全オブジェクトが閉じていること)
