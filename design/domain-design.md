# ドメイン設計 v1

ステータス: 初稿。`requirements.md` のv1(MVP)スコープを対象とする。永続化(SQLite)・UI・MCPは扱わず、**Electron非依存の純粋なTypeScript層**として設計する(`design/development-process.md` Phase 1)。

## 設計の前提

- このレイヤーは、UI経由の操作とAI(MCP)経由の操作の**唯一の合流点**である(FR-7.5)。ここに書かれていないルールは、どちらの経路からも守られない。
- 外部依存を持たない。SQLite・Electron・Reactを参照しない。グラフ全体をメモリ上のデータとして受け取り、結果を返す。
- 規模の前提は数十〜百Task(NFR-1)。アルゴリズムの計算量は実用上ボトルネックにならないため、**単純さを優先する**。

## 1. ドメインモデル

```mermaid
flowchart LR
  P["Project — 矩形"]
  T["Task"]
  C["ChildTask"]
  T -- "childTaskIds の配列順" --> C
  T -- "DependencyEdge" --> T
  P -. "所属は導出" .-> T
  C -. "親の所属を継承" .-> P
```

実線は保存される参照、破線は導出される関係を表す。Project から Task への矢印が
破線であること —— 所属を表す列がどこにも無いこと —— がこのモデルの要点である(FR-4)。

```ts
type TaskId      = string & { readonly __brand: 'TaskId' };
type ChildTaskId = string & { readonly __brand: 'ChildTaskId' };
type ProjectId   = string & { readonly __brand: 'ProjectId' };
type EdgeId      = string & { readonly __brand: 'EdgeId' };

/** 軸b: 本人が申告する状態(FR-5) */
type Progress = 'not_done' | 'in_progress' | 'done';

/** 軸a: 依存グラフから導出される状態(FR-5)。永続化しない */
type Readiness = 'ready' | 'blocked';

type Position = { x: number; y: number };

type Task = {
  id: TaskId;
  title: string;
  progress: Progress;
  // projectId を持たない  → Project の矩形に含まれているかで導出(FR-4)
  position: Position;            // 手動配置(FR-6)
  collapsed: boolean;            // 折りたたみ状態(FR-6)
  memo: string;                  // 自由記述。空文字はメモなし(FR-10)
  childTaskIds: ChildTaskId[];   // 配列の順序が childTask の表示順(FR-2)
};

type ChildTask = {
  id: ChildTaskId;
  parentId: TaskId;
  title: string;
  progress: Progress;
  memo: string;          // 自由記述。空文字はメモなし(Task と同じ扱い。FR-10)
  // projectId を持たない  → 親から導出(FR-4)
  // position を持たない   → 親ノード内に描画される
  // readiness を持たない  → v1では軸aを持たない(FR-5)
};

type DependencyEdge = {
  id: EdgeId;
  from: TaskId;  // 先行(こちらがDoneになると to が解放される)
  to: TaskId;    // 後続
};

type Project = {
  id: ProjectId;
  name: string;
  position: Position;    // 矩形の左上
  width: number;
  height: number;
  colorIndex: number;    // 表示側の配色表の何番目か。色そのものは持たない
};

/** アーカイブした childTask の写し(FR-11)。id も親子の参照も持たない */
type ArchivedChildTask = {
  title: string;
  progress: Progress;
  memo: string;
};

/** アーカイブした Task の記録(FR-11)。読むためだけの写し。グラフには参加しない */
type ArchivedTask = {
  id: TaskId;                    // アーカイブ前の id。グラフには存在しない。記録の識別用
  title: string;
  memo: string;
  childTasks: ArchivedChildTask[];
  archivedAt: number;            // エポックミリ秒。ドメインは時計を持たないので外から渡される
  projectName: string | null;    // アーカイブの時点の名前の写し(所属は保存しないため、残すにはここしかない)
};

type TaskGraph = {
  tasks: ReadonlyMap<TaskId, Task>;
  childTasks: ReadonlyMap<ChildTaskId, ChildTask>;
  edges: ReadonlyMap<EdgeId, DependencyEdge>;
  projects: ReadonlyMap<ProjectId, Project>;
  archived: readonly ArchivedTask[];   // アーカイブの記録(FR-11, D-15)
};
```

`archived` を `TaskGraph` の中に置くのは、Undo がグラフ全体のスナップショットを積む方式(§4, D-3)
だからである。記録がグラフの外にあると、Cmd+Z でグラフだけが戻って記録が残る。
`projectName` は所属の導出(§3.5)の結果の写しだが、「導出できるものは保存しない」の例外に
当たらない —— Task が消えれば導けなくなり、Project の名前も後から変わるため、残すなら
写すしかない。

### 設計判断: `DependencyEdge` に `kind` を持たせない

v1は厳密(strict)な依存のみ(要件・用語)。緩やか(loose)な依存は v1 の後に検討する(`requirements.md` で持ち越し事項)。**v1では持たせない**。

- 理由: 常に同じ値しか取らないフィールドは、読み手に「他の値があるのでは」と誤読させる。
- 拡張時の影響範囲を最小化するため、**緩やかな依存が影響しうる唯一の箇所であるReadiness導出を、単一の関数に閉じ込める**(後述)。緩やかな依存を入れるときは、その関数と、エッジのフィルタ条件だけを変更すればよい。
- SQLiteの `ALTER TABLE ADD COLUMN` はデフォルト値付きで容易であり、後付けのコストは低い。

## 2. 不変条件(Invariants)

ドメイン層が常に保証する。破れた場合は例外を投げる(コーディング規約 5項)。

| # | 不変条件 | 根拠 |
|---|---|---|
| INV-1 | 依存エッジの `from` / `to` は、いずれも存在するTaskを指す | FR-3 |
| INV-2 | 依存エッジは childTask を指さない | FR-3(childTaskは依存グラフに参加しない) |
| INV-3 | 依存グラフに循環が存在しない | FR-3 |
| INV-4 | 同一の `(from, to)` を持つエッジは高々1本 | FR-3(重複エッジの禁止) |
| INV-5 | `from === to` のエッジは存在しない | INV-3の特殊ケース |
| INV-6 | childTask は必ず1つの親Taskに属する | FR-2 |
| INV-7 | childTask は childTask を持たない | FR-2(深さ1の上限) |
| INV-8 | `Task.childTaskIds` は、その親を指す childTask の集合と過不足なく一致する | FR-2(順序と実体の整合) |

INV-7は**型で表現されている**(`ChildTask` に子を持つフィールドがない)ため、実行時チェックを必要としない。型で防げるものは型で防ぐ。

INV-8は「順序を持つ配列」と「親への参照」という2つの表現が同じ関係を指すことによる冗長性から生じる。childTaskの追加・削除・並べ替えの全てで両者を同時に更新する必要がある。

## 3. 主要ロジック

### 3.1 循環検知(FR-3)

エッジ `A → B` を追加してよいかの判定:

```
canConnect(graph, A, B):
  A === B            → 不可(INV-5)
  既に A→B が存在     → 不可(INV-4)
  B から A へ到達可能  → 不可(循環になるため)
  それ以外            → 可
```

「BからAへ到達可能か」は、Bを起点に有向エッジを辿る深さ優先探索で判定する。到達可能であれば `A→B` の追加は `A→B→…→A` の循環を作る。

React Flow の `isValidConnection` から呼び出せるよう、**副作用のない純粋な判定関数として独立させる**(接続を確定する前に呼ばれるため)。

### 3.2 Task削除と依存エッジの再接続(FR-3)

削除対象Task `T` について:

- `P` = `T` を指すエッジの `from` の集合(先行Task群)
- `S` = `T` から出るエッジの `to` の集合(後続Task群)

| 条件 | 挙動 |
|---|---|
| `|P| = 1` かつ `|S| = 1` | `P[0] → S[0]` を再接続 |
| `|P| > 1` かつ `|S| = 1` | 各 `p ∈ P` について `p → S[0]` を再接続 |
| `|P| = 1` かつ `|S| > 1` | 各 `s ∈ S` について `P[0] → s` を再接続 |
| `|P| > 1` かつ `|S| > 1` | 再接続しない |
| `|P| = 0` または `|S| = 0` | 再接続しない(繋ぐ相手が存在しない) |

```mermaid
flowchart LR
  subgraph one["先行1・後続1 — 繋ぐ"]
    direction LR
    p1["P1"] --> t1(["T"]) --> s1["S1"]
    p1 -. "再接続" .-> s1
  end
  subgraph fan["先行2・後続1 — 全て繋ぐ"]
    direction LR
    p2["P1"] --> t2(["T"]) --> s2["S1"]
    p3["P2"] --> t2
    p2 -. "再接続" .-> s2
    p3 -. "再接続" .-> s2
  end
  subgraph none["先行2・後続2 — 繋がない"]
    direction LR
    p4["P1"] --> t3(["T"]) --> s3["S1"]
    p5["P2"] --> t3
    t3 --> s4["S2"]
  end
```

破線が再接続で作られるエッジ。少なくとも一方が単数のときだけ繋ぐ。両方が複数の場合に
総当たりで繋ぐと、組み合わせが `|P| × |S|` に増え、ユーザーの意図とも一致しないため繋がない
(失われる依存は削除前に提示する。FR-1)。

再接続で作るエッジが既存エッジと重複する場合は、**新規作成せず既存を維持する**(INV-4、冪等)。

削除は以下を1つの不可分な操作として行う:
1. `T` に接続する全エッジを削除
2. 上表に従って再接続
3. `T` の childTask を全て削除(FR-1)
4. `T` を削除

#### 再接続は循環を作らない(証明)

**主張**: 上記の再接続によって循環が生じることはない。したがって削除操作で循環検知を行う必要はない。

**証明**: 再接続で追加されるエッジ `p → s` は、削除前に `p → T → s` という経路が存在していたペアに限られる。すなわち削除前から `p` は `s` へ到達可能であった。よって再接続は**新たな到達可能性を一切増やさない**。削除前のグラフが非循環(INV-3)であり、到達可能性が増えない以上、削除後も非循環である。∎

系として、`p = s` となることもない(`p → T → p` は削除前に循環が存在したことを意味し、INV-3に反するため)。したがってINV-5も保たれる。

**ただしテストでは明示的に検証する。** 証明は前提(INV-3)が守られている限り正しいが、実装のミスは証明では防げない。

**前提が破れた場合の扱い(敵対的レビューを受けて追加)**: この証明は INV-3 が成立していることに依存する。
公開APIからは循環を作れないため通常は問題ないが、**DBファイルが破損・手編集された場合**は循環したまま
読み込めてしまい、そこから削除すると自己ループ等のさらに壊れた状態を生む。
そのため**永続化層の `load()` で循環を検証し、検知したら読み込みを拒否する**(`db/repository.ts`)。
ドメイン層の削除処理自体は、証明どおり循環検知を行わない。

### 3.3 Readiness(Ready/Blocked)の導出(FR-5)

```
readiness(graph, T):
  incoming = T を指す全エッジ
  incoming が空                                → 'ready'
  incoming の全ての from が progress === 'done' → 'ready'
  それ以外                                      → 'blocked'
```

```mermaid
flowchart LR
  subgraph r1["入力なし → ready"]
    direction LR
    a1(["T"])
  end
  subgraph r2["全ての from が done → ready"]
    direction LR
    b1["A: done"] --> b3(["T"])
    b2["B: done"] --> b3
  end
  subgraph r3["1つでも未done → blocked"]
    direction LR
    c1["A: done"] --> c3(["T"])
    c2["B: not_done"] --> c3
  end
```

- **永続化しない**(コーディング規約 4項)。常に導出する。
- 入力エッジを持たないTaskは `ready`(FR-5で明示済み)。
- 判定は**直接の先行Taskのみ**を見る。推移的に辿る必要はない。`A→B→C` で `A` が未Doneなら `B` は blocked、`B` が未Doneなら `C` も blocked となり、結果として正しく伝播する。
- **この関数が、v1 の後に緩やかな依存を入れるときに変更される唯一の箇所**。緩やかなエッジは `incoming` から除外することになる。

#### 意図的な帰結: 「Blocked かつ Done」が起こりうる

軸aと軸bは独立している(FR-5)。したがって `A → B` で `A` が未Doneのまま、ユーザーが `B` を Done にすることは**許可されている**。この場合:

- `B` は「Blocked かつ Done」という状態になる
- `B` の後続 `C` は、`B` が Done であるため **Ready になる**

これは不具合ではなく、2軸独立モデルの正しい帰結である。ユーザーが「先行タスクは終わっていないが、この作業は完了した」と判断した場合を表現できる。UIはこの状態を破綻なく表示できる必要がある。

### 3.4 childTaskの順序(FR-2)

順序は `Task.childTaskIds` の**配列順**として表現する。`ChildTask` 側に順序番号を持たせない。

- 理由: 順序番号を各childTaskが持つと、並べ替えのたびに複数レコードの番号を振り直す必要があり、番号の重複・欠番といった不整合の余地が生まれる。配列は順序を一意に表現でき、不整合が構造的に発生しない。
- 「1番目・2番目」という番号は、配列のインデックスから表示時に導出する。**保持しない**(Readinessと同じく、導出できるものは導出する)。

`reorderChildTask(id, newIndex)` は、対象を配列から取り出し、指定位置に挿入し直す。

**永続化時の注意**: SQLiteには配列型がないため、`child_tasks` テーブルに `order_index` カラムを持たせて表現することになる(永続化設計で扱う)。その際、**DBの表現とドメインの表現が異なる**点に注意する。ドメイン層は常に配列を正とし、DBとの変換は永続化層の責務とする。この規模(1Taskあたり数個〜十数個のchildTask)では、並べ替え時に該当Taskの全childTaskの `order_index` を振り直す単純な実装で十分。

### 3.5 Project への所属の導出(FR-4)

**Project はキャンバス上の領域であり、タグではない**(Phase 3 で訂正)。
所属は Task が矩形に含まれているかで決まり、**保存しない**。

```
projectOfTask(graph, T):
  T の左上の点を含む Project のうち、面積が最小のもの
  同面積なら id の小さいもの
  含むものがなければ null
```

```mermaid
flowchart TD
  T(["Task の左上の点"]) --> Q{"含む枠の数"}
  Q -- "0枚" --> N["null — どこにも属さない"]
  Q -- "1枚" --> P["その Project に属する"]
  Q -- "2枚以上" --> R["面積が最小、同面積なら id 順"]
  C(["ChildTask"]) -. "親の位置で判定" .-> T
```

枠どうしは重ならない(D-11)ため、通常たどるのは「0枚」か「1枚」の経路である。
「2枚以上」は DB を手で編集した場合のための規則であり、`task_project` ビューと同じ順序に
しておくために決められている。

- **判定は Task の左上の点で行う。** 中心点のほうが直感には近いが、それには描画サイズが
  必要で、サイズは表示側の都合であってドメインが知るべきものではない。
- **面積の小さいほうを選ぶ**のは、大きな枠の中に小さな枠を置いたとき、より限定的なほうが
  意図に近いため。同面積での決着を id 順にしているのは、SQL 側のビューと同じ順序に
  しないと同じ問い合わせで違う答えが出るため。
- childTask は親の位置から導出される。親を動かせば子の所属も自動的に追従する。

`moveProject` は枠と中身を一緒に動かす。中身を置き去りにすると枠から外れて所属が消えるため。
`resizeProject` は枠だけを変える —— 広げれば取り込み、狭めれば外れる。

### 3.6 完了した Task のアーカイブ(FR-11)

アーカイブは「削除して、読むための記録を残す」操作である。

```
archiveTasks(graph, ids, newId, archivedAt):
  ids の順に1件ずつ:
    Task が完了(done)していなければ task_not_done
    記録を作る(名前・メモ・childTask の写し・archivedAt・属していた Project の名前)
    deleteTask(graph, id, newId)      ← 3.2 の関数をそのまま呼ぶ
    archived に記録を追加
```

- **グラフから外す部分は `deleteTask` を呼ぶ。** childTask を道連れにすることも、依存の
  繋ぎ直し(FR-3)も3.2のままになる。規則を書き写さないので、削除とアーカイブで結果が
  食い違うことはない。
- **まとめて移す(`archiveCompletedTasks`)は、1件ずつの適用を `graph.tasks` の並びの順に
  繰り返したもの**である。「1件ずつ順に適用した結果と一致する」を実装で保証している。
  順序が結果に効きうるのは両側複数になる境界だけで、その場合も並びが決まっているので
  同じグラフからは同じ結果になる。
- **1件でも完了していなければ全体を失敗にする。** 部分的には移さない。
- `projectName` は、Task が消える前に `projectOfTask`(3.5)で求めて名前を写す。時刻は
  引数で受ける —— ドメインは時計を持たない。
- 戻す操作は持たない。直後の Undo だけが戻せる。
- アーカイブした Task はグラフにいないので、Ready/Blocked の導出にも、先行としても現れない。
  先行がアーカイブされたあとの後続の状態は、3.2で繋ぎ直された先行で決まる。

- **繋ぎ直しを外す(`keep`)。** 1件なら `deleteTask` の `keep` にそのまま渡す。複数のときは、
  全てを順に適用し終えたあとで、**新しくできた依存のうち `keep` に無いものを除く**(元から
  あった依存は触らない)。確認に出る繋ぎ直しは `planArchive` が全体を順に適用した最終形で、
  途中で繋ぎ直されて後で消えた依存は出ない。段ごとに `keep` で絞ると、確認に出ていない
  途中の依存を指定できてしまい、最終形が確認とずれうる。最後に絞れば、確認に出たものから
  外した分を引いたものが、実際にできるものと一致する。絞り込みにしかならない点は
  `deleteTask` と同じで、新しくできた依存以外を `keep` に書いても無視する。

`planArchive(ids)` は `archiveTasks` を試しに走らせ、前後のエッジを(id でなく from/to の
組で)比べる。見せた内容と実際に起きることが、同じコードから出るので食い違わない。
途中で繋ぎ直されて後で消えた依存は、前後の差に現れない。

## 4. Undo / Redo(FR-8)

### 方式: スナップショット方式を採用する

2つの選択肢を比較した。

| | コマンドパターン(逆操作を保持) | **スナップショット方式** |
|---|---|---|
| 実装の複雑さ | 操作ごとに正しい逆操作を実装する必要がある。削除+再接続の逆操作は特に複雑 | グラフ全体をコピーして積むだけ |
| 正しさ | 逆操作の実装ミスが状態を壊す。全操作分の検証が必要 | 構造的に間違えようがない |
| メモリ | 小さい | グラフ全体 × 履歴数 |

**スナップショット方式を採用する。** 規模の前提(数十〜百Task)ではグラフ全体が数百KB程度に収まり、履歴50件でも実用上問題にならない。削除+再接続という複雑な操作の逆操作を正しく書くリスクを負う理由がない。

```
UndoStack = {
  past:   TaskGraph[];   // 直近が末尾
  present: TaskGraph;
  future: TaskGraph[];   // Redo用
}
```

操作実行時: `past.push(present)` → `present = 新しいグラフ` → `future = []`(新しい操作でRedo履歴は破棄)

### 決定事項(要件の「要決定」への回答)

- **深さ**: 50。それを超えたら古いものから破棄する。
- **セッション跨ぎ**: **v1では対応しない**(アプリ再起動でUndo履歴は消える)。FR-8の主目的は「AIの予想外の操作からの復旧」であり、これはセッション内で発生する。永続化は複雑さに見合わない。
- **1操作の粒度**: **ドメインAPIの1回の呼び出し = Undo 1回分**。
  - ただし、複数の変更を1単位にまとめる `batch()` を提供する。AIが「5つのTaskをまとめて削除」を1回のMCP呼び出しで行った場合、Undo 1回で全て戻せるようにするため。
  - AIが5回に分けて呼んだ場合は、Undoも5回必要になる。これは操作の実態に即しており、妥当と判断する。

### 注意: ドラッグ操作をUndo履歴に積まない

ノードのドラッグ中は座標変更が高頻度で発生する。これを毎回スナップショットすると、履歴がドラッグの中間状態で埋まりUndoが機能しなくなる。

**ドラッグ確定時(マウスを離した時)にのみ1回スナップショットを取る。** 中間状態はドメインに渡さず、renderer側で保持する。これは「rendererにロジックを書かない」規約の例外ではなく、**確定していない一時的な表示状態はrendererが持ってよい**という整理による。

整列操作(FR-6)は1回の確定操作なので、通常通り1回分の履歴として積む。

## 5. ドメインAPI

全ての書き込み操作はここを通る(FR-7.5)。

### コマンド(状態を変える)

失敗しうる操作は `Result` を返す(コーディング規約 5項)。

```ts
type DomainError =
  | { type: 'task_not_found'; id: TaskId }
  | { type: 'child_task_not_found'; id: ChildTaskId }
  | { type: 'edge_not_found'; id: EdgeId }
  | { type: 'project_not_found'; id: ProjectId }
  | { type: 'would_create_cycle'; from: TaskId; to: TaskId }
  | { type: 'edge_already_exists'; from: TaskId; to: TaskId }
  | { type: 'self_loop'; id: TaskId }
  | { type: 'index_out_of_range'; index: number; length: number }
  | { type: 'projects_overlap'; a: ProjectId; b: ProjectId }
  | { type: 'cannot_nest_into_itself'; id: TaskId }
  | { type: 'task_not_done'; id: TaskId };
```

#### Task

| 操作 | 失敗しうるか |
|---|---|
| `createTask(title, position)` | しない |
| `updateTaskTitle(id, title)` | Task不在 |
| `setTaskProgress(id, progress)` | Task不在 |
| `setTaskMemo(id, memo)` | Task不在 |
| `setTaskCollapsed(id, collapsed)` | Task不在 |
| `moveTask(id, position)` | Task不在 |
| `deleteTask(id, keep?)` | Task不在。`keep` は繋ぎ直すエッジの指定(FR-1) |
| `archiveTask(id, archivedAt, keep?)` | Task不在 / 完了していない(`task_not_done`)。FR-11。`keep` は繋ぎ直すエッジの指定で、`deleteTask` にそのまま渡す(FR-1) |
| `archiveCompletedTasks(archivedAt, keep?)` | しない。完了した Task が無ければ何もせず、履歴にも積まない。FR-11。`keep` は「最終的に残す繋ぎ直し」の集合(下の 3.6) |

**所属を渡す引数も、所属を付け替える操作も無い。** Project は領域であり、所属は位置から
導出される(§3.5, D-1)。動かせば変わる。

#### childTask

| 操作 | 失敗しうるか |
|---|---|
| `createChildTask(parentId, title)` | 親Task不在(末尾に追加する) |
| `updateChildTaskTitle(id, title)` | childTask不在 |
| `setChildTaskProgress(id, progress)` | childTask不在 |
| `setChildTaskMemo(id, memo)` | childTask不在 |
| `deleteChildTask(id)` | childTask不在 |
| `reorderChildTask(id, newIndex)` | childTask不在 / インデックスが範囲外 |

#### Task と childTask の行き来(FR-2)

| 操作 | 失敗しうるか |
|---|---|
| `demoteTaskToChild(id, newParentId, index)` | Task不在 / 自分自身を指定 |
| `promoteChildTask(id, position)` | childTask不在 / 親Task不在 |
| `moveChildTask(id, newParentId, index)` | childTask不在 / 移す先のTask不在 |

`index` は「表示の並びで何番目の手前に入れるか」。範囲外は端に丸める —— 呼ぶ側が画面から
読んだ数をそのまま渡せるようにするため。

#### 依存エッジ

| 操作 | 失敗しうるか |
|---|---|
| `connect(from, to)` | 循環 / 重複 / 自己ループ / Task不在 |
| `disconnect(edgeId)` | エッジ不在 |

#### Project

| 操作 | 失敗しうるか |
|---|---|
| `createProject(name, position, width, height, colorIndex)` | 既にある枠と重なる |
| `renameProject(id, name)` | Project不在 |
| `setProjectColor(id, colorIndex)` | Project不在 |
| `moveProject(id, position)` | Project不在 / 他の枠と重なる |
| `resizeProject(id, position, width, height)` | Project不在 / 他の枠と重なる |
| `deleteProject(id)` | Project不在 |

枠どうしが重ならないことは、この層だけが守っている(D-11)。DB 側に制約は無い。

#### まとめて行うもの

| 操作 | 失敗しうるか |
|---|---|
| `applyLayout(positions, projectRects?)` | 含まれるTask不在 / 置き直した結果、枠が重なる |
| `batch(fn)` | 内部の操作に従う。1回の Undo で戻る単位になる |
| `undo()` / `redo()` | 履歴がない場合は何もしない(エラーではない)。戻せたかを boolean で返す |
| `resetTo(graph)` | しない。永続化に失敗したときに DB から読み直して戻す用(app-service) |

### クエリ(状態を変えない)

```ts
get graph(): TaskGraph
get canUndo(): boolean
get canRedo(): boolean

readinessOf(id: TaskId): Readiness
getAllReadiness(): ReadonlyMap<TaskId, Readiness>

projectOfTask(id: TaskId): ProjectId | null
getAllTaskProjects(): ReadonlyMap<TaskId, ProjectId | null>

canConnect(from: TaskId, to: TaskId): boolean   // UIの接続可否判定用(3.1)
planDeleteTask(id: TaskId): Result<DeleteTaskPlan, DomainError>  // 削除前の提示(FR-1)
planArchive(ids: readonly TaskId[]): Result<ArchivePlan, DomainError>  // アーカイブ前の提示(FR-11)
completedTaskIds(): TaskId[]                     // アーカイブできる Task(FR-11)
```

導出値(Readiness と所属)は、1件ずつ引くものと全件まとめて引くものの両方がある。
画面は毎回すべての Task について必要とするため、1件ずつ呼ぶと同じ探索を繰り返す。

`canConnect` は React Flow の `isValidConnection` から同期的に呼ばれるため、**必ず副作用を持たない**こと。

## 6. テスト観点(TDDで先に書くもの)

`design/development-process.md` の方針に従い、以下は実装前にテストを書く。

**循環検知(FR-3)**
- 自己ループを拒否する
- 既存エッジと重複する接続を拒否する
- 直接の逆方向(`B→A` がある時の `A→B`)を拒否する
- 間接的な循環(`A→B→C` がある時の `C→A`)を拒否する
- 循環にならない接続は許可する

**アーカイブ(FR-11)**
- 完了した Task だけが対象になる(未完了は `task_not_done`)
- `A→B(完了)→C` で B を移すと A→C に繋ぎ直る / 入力・出力とも複数なら繋ぎ直さない
- childTask は完了かどうかに関わらず一緒に移る
- まとめて移した結果が、1件ずつ順に適用した結果と一致する
- Cmd+Z 1回でグラフと記録が揃って戻る
- アーカイブした Task は Ready/Blocked の導出に現れない

**削除と再接続(FR-3)**
- 入力1・出力1 → 再接続する
- 入力複数・出力1 → 全て再接続する
- 入力1・出力複数 → 全て再接続する
- 入力複数・出力複数 → 再接続しない
- 入力なし / 出力なし → 再接続しない
- 再接続先が既存エッジと重複する場合、重複を作らない
- **再接続後も循環が存在しない**(3.2の証明の検証)
- childTaskも同時に削除される(FR-1)

**Readiness導出(FR-5)**
- 入力エッジなし → ready
- 全先行がDone → ready
- 1つでも not_done → blocked
- 1つでも in_progress → blocked(Doneのみが解放条件)
- 「Blocked かつ Done」のTaskの後続が ready になる(3.3の意図的な帰結)

**childTaskの順序(FR-2)**
- 追加したchildTaskが末尾に入る
- 並べ替えが配列順に反映される(先頭へ / 末尾へ / 中間へ)
- 範囲外のインデックスを拒否する
- childTask削除後も残りの順序が保たれる
- 並べ替え後もINV-8(配列と親参照の一致)が保たれる

**Undo/Redo(FR-8)**
- 削除+再接続が1回のUndoで完全に戻る
- `batch()` でまとめた複数操作が1回のUndoで戻る
- Undo後に新しい操作を行うとRedo履歴が破棄される
- 深さ50を超えると古い履歴が破棄される

**不変条件**
- 各操作の後にINV-1〜INV-6が保たれる(プロパティベーステストの候補)

## 7. 未決定・次工程へ

未決定のものはない。決まったものは次のとおり。

- ID の生成方式: UUID v4(`src/main/uuid-ids.ts`。`design/persistence-design.md` §4)。
- `applyLayout` に渡す座標の計算: ドメイン外(renderer 側の `src/renderer/src/layout.ts`)で計算し、結果の座標だけをドメインに渡す。**レイアウト計算はドメインロジックではない**(正しさの問題ではなく見た目の問題であるため)。

## 8. childTaskの順序と、緩やかな依存エッジ(v1の後に検討)は別概念である

**childTaskの順序は、意味論的に中立である。** ユーザーによって「単なる並び」を意味することも、「この順にやる」を意味することもあり、**同じ表現の中に両方が混在する**。これは設計の欠陥ではなく、意図された性質である。

**この曖昧さを、v1の後に検討する緩やかな依存エッジと統合してはならない。** 両者は別の概念である。

| | childTaskの順序 | 緩やかな依存エッジ(v1の後に検討) |
|---|---|---|
| 対象 | 1つのTask内のchildTask間 | トップレベルのTask間 |
| 意味 | 中立(ユーザーの解釈に委ねる) | 明示的に「順序関係がある」と宣言したもの |
| 表現 | 配列の順序(暗黙) | エッジ(明示) |

設計上の方針として、トップレベルのTask間の関係は「意味がユーザーの頭の中にあるのは良くない(記憶に頼らせない)」ものとして扱う。一方、1つのTask内のチェックリストの並びについては、その厳密さを求めない。**スコープが違えば要求される明示性も違う**、という整理である。

したがって実装上も、childTaskの順序から依存関係を導出したり、緩やかな依存エッジをchildTaskの順序で代替したりしてはならない。
