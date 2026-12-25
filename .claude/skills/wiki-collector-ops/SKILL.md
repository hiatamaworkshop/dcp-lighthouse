---
name: wiki-collector-ops
description: Reference for the Wikimedia EventStreams collector (server/src/wikimedia-collector.ts), STOPPED since 2026-11-17 (scheduled task disabled, data kept in data/wikimedia/). Use only when the user explicitly asks to restart collection, to inspect or prune the stored days, or before touching the collector's code or its scheduled task. Do NOT restart it after an OS restart or sleep.
---

# Wikimedia 収集器 — 状態確認と運用

> **2026-11-17 に停止済み (参照専用)**。タスクスケジューラのタスクは無効化、`data/wikimedia/` のデータは第 1〜5 段階の判定の生データとして保持
> (EventStreams は数日分しか遡れず、消すと再取得できない。2026-11-25 の C33 で「残す」と決定)。
> OS 再起動やスリープの後に**再起動しない**。収集を再開するのは user が明示したときだけで、その場合は下の手順と、
> 事前登録の規則 (欠落 = 盲目) をそのまま使う。いまの実データは Prow の試験結果 (`data/prow/`、README の「実データ較正期間の運用」)。

実データ較正期間 (ROADMAP_BRIEF.md 2026-09-27 (3)) の収集器を点検・再起動するときの手順。
**事前登録の規則 5「収集の欠落は盲目として扱う」** を守るのがこの収集器の唯一の追加責務。
欠落を黙って埋めたことにしてはいけないし、埋まった区間を盲目のまま残すのもデータの無駄になる。

保留期間はコードの `HOLDOUTS` (real-data-harness.ts) が正本 (2026-11-17 時点で未使用の保留は無い。第 5 段階の 11-09〜11-15 も 11-17 に使用済み)。
**未使用の保留期間があるときは、そのデータを最終集計まで開かない**。点検で見るのはプロセス・ログ・gaps の件数と
時刻の穴だけにし、値 (bot 比率など) の集計はしない。判定を記録した後の保留期間は探索データとして読める
(事前登録の改訂 2026-10-22)。

## 0. 日別 gz の保持 (C6)

空きが 100 GiB を切ったときだけ、古い日から消す。点検のついでに `cd server && node dist/run-wiki-retention.js` (dry run) で見て、必要なら `--apply`。
直近 14 日と全ての保留の週は消さない。**消した日は `data/wikimedia/pruned.jsonl` に載り、その日に触れる範囲はレポートが拒否する** (欠けた日は静穏と読まれるため)。手で日別ファイルを消すときも同じ行を足すこと。

## 1. 点検 (user の指示で収集を再開している間、再起動・スリープのたび)

```powershell
$pidf = Get-Content data\collector.pid
Get-Process -Id $pidf -ErrorAction SilentlyContinue          # 生きているか
Get-ScheduledTask -TaskName dcp-lighthouse-wiki-collector | Get-ScheduledTaskInfo   # LastRunTime / LastTaskResult
(Get-CimInstance Win32_OperatingSystem).LastBootUpTime
Get-ChildItem data\wikimedia, data\logs | Select-Object Name,Length,LastWriteTime
```

- ログは `data/logs/collector-<起動時刻>.{out,err}.log` (起動ごとに別ファイル、上書きしない)。
  2026-09-30 より前の手動起動分は `data/collector.*.log`
- `LastTaskResult = 3221225786` (`0xC000013A`) = コンソールを閉じられた / Ctrl+C。§3 参照
- out.log の統計行 `{"written","duplicates","malformed","gaps","reconnects"}` は 60 秒ごと。
  `malformed` は 1 日数十件が平常

**本当に取りこぼしたかは、gaps.jsonl ではなく時刻を並べ替えて判定する**
(到着順で見ると、遡り取得中は偽の穴だらけに見える):

```bash
node -e '
const fs=require("fs"),L=fs.readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean);
const ts=[];for(const l of L){try{ts.push(JSON.parse(l).ts)}catch{}}ts.sort((a,b)=>a-b);
for(let i=1;i<ts.length;i++)if(ts[i]-ts[i-1]>5000)console.log(new Date(ts[i-1]).toISOString(),"→",new Date(ts[i]).toISOString());
' data/wikimedia/<UTC日>.jsonl
```

## 2. 起動と停止

- 常用はタスクスケジューラ `dcp-lighthouse-wiki-collector` (ログオン時起動)。
  中身は `conhost.exe --headless powershell.exe ... -File server/scripts/run-wiki-collector.ps1 -Node <node.exe>`
- 手で起動するとき: `Start-ScheduledTask -TaskName dcp-lighthouse-wiki-collector`
  (直接 `node` を叩くとコンソール窓とログの行き先がタスク経由と食い違う)
- 止めるとき: `Stop-Process -Id (Get-Content data\collector.pid)`。タスクを止めるだけでは
  node が残ることがある
- **二重起動するな**。起動前に §1 で PID が死んでいることを確かめる。
  タスクの `MultipleInstances=IgnoreNew` はタスク同士にしか効かない
- 再起動は安全: 再開位置は `data/wikimedia/collector-state.json` から読まれ、重複は eid で落ちる。
  停止中の区間は再開時に遡って取得される (EventStreams の保持範囲内に限る)

## 3. 踏んだ罠と対策

### コンソール窓を閉じると収集器が死ぬ (2026-09-30)
タスクが `node.exe` を直接起動していたので、ログオン時にコンソール窓が出ていた。
邪魔なので閉じられ、`0xC000013A` で終了し、約 2 時間取りこぼした。ログの行き先も無く、原因が残らなかった。
**対策**: `conhost.exe --headless` を経由した起動に変更し、ログは `data/logs/` へ出す。
タスクの action を直接 `node.exe` / `powershell.exe` に戻さないこと。
「失敗時に 1 分間隔で 5 回再起動」は**起動に失敗したときだけ**効く。起動後に異常終了した場合は再起動されない。

### 遡り取得中に、静かな方のトピックが先に「今」へ着く (2026-09-30)
recentchange は Kafka の `eqiad` / `codfw` 2 トピックで、稼働していない側のデータセンターは
1 時間に数件しか流さない (当日は eqiad が本流、codfw は 5 分に 5 件)。
`since` で数時間分を遡ると、静かなトピックは数秒で現在時刻に追いつき、本流はまだ過去を読んでいる。
そこで起きた症状は 2 つある。
- **偽の欠落**: 最大時刻との差だけで判定していたので、本流がこれから埋める区間を 7 件の穴として記録した
- **本物の取りこぼし**: 遡り取得中に接続が切れると、再接続の `since` が「最大時刻 − 60 s」=
  静かなトピックの現在時刻から計算され、本流の未読区間 (11:21〜13:18Z) を丸ごと飛ばした

**対策 (実装済み)**:
- 再接続は SSE の `id:` 行 (トピックごとの位置) を `Last-Event-ID` に載せ、各トピックを
  それぞれの位置から再開する。`offset:-1` (まだ何も来ていないトピック) は「最新」ではなく、
  その接続の開始時刻に置き換える (`resumeAssignments`)
- 穴はすぐには確定しない。**最も古い開いた穴**が `gapSettleMs` (既定 10 分) の間
  埋まらなかったときに初めて gaps.jsonl に書く。遡り取得は古い順に埋まるので、
  上の穴は下が埋まり終わってから時計を動かし始める (`GapTracker`)
- 未確定の穴と再開位置は `collector-state.json` に保存し、再起動をまたいで引き継ぐ。
  **再生ハーネス (`loadWikiDir`) は未確定の穴も盲目として読む**。状態ファイルが読めなければ
  集計自体を拒否する (読めないのを飛ばすと、その穴を静穏と読んでしまうため)
- `Last-Event-ID` が使えないとき (旧形式のデータ・状態ファイル無し) の `since` は、
  最大時刻ではなく最も古い開いた穴から計算する

**コードを触るなら**: 到着順と時刻順が一致すると仮定しないこと。テストは
`wikimedia-collector.test.ts` の「2026-09-30」付きケースが上の 2 症状を再現している。

### 2026-09-30 の gaps.jsonl は取り直していない
11:12〜13:21Z の記録には偽の穴 (実際には埋まった区間) も含まれるが、判断の誤りにはならず
盲目側に倒れるだけなので、そのまま残している (取りこぼした区間を取り直さないと判断済み)。
gaps.jsonl を**後から書き換えないこと**。

### 日別ファイルは「到着日 (UTC)」で振り分けられる (2026-10-22)
`2026-10-22.jsonl` には `ts` が 10-21 の事象が入りうる。停止 (PC 再起動・ネット不通) が UTC 0 時をまたぐと、
遡り取得の事象は到着日のファイルに書かれる (10-21T15:43Z〜24:00Z の約 99 万件が 10-22 のファイルに入った)。
事象は失われていないので穴ではないが、**ファイル名の日 = `ts` の日と仮定してはいけない**。
- `loadWikiDir` / `loadOtelDir` は `toDay` の後 2 日のファイルも読み、`ts` が範囲内の事象だけ採る (修正済み)
- 点検の走査 (§1) は `ts` の範囲を見る。再起動を挟んだ日をレポートに使う前に、各ファイルの最小・最大 `ts` を確かめる
- 再起動後の点検の順序: PID・タスク → `gaps.jsonl` の件数が増えていないか → 当日ファイルの時刻順の穴 → 停止区間が遡り取得で埋まったか
