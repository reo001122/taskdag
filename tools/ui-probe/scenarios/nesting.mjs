/**
 * Task と childTask の入れ替え(W-3)
 *
 * childTask は React Flow のノードではなく、Task ノードの中の DOM でしかない。
 * 掴んで運ぶ仕組みは自前で持っているので、実際にマウスを送って確かめる。
 */ import { actions } from '../actions.mjs';

export default {
  name: 'nesting',
  description: 'W-3. 手順を並べ替える / 別の Task へ移す / 独立させる / 入れ子にする',

  async run(ctx) {
    const { evaluate, wait, waitFor, mouse, check } = ctx;
    const { addTask, fitView, locatePoint, settleLayout, watchViewport, viewportLog } =
      actions(ctx);

    /** Task ごとの childTask の並び。 */
    const structure = () =>
      evaluate(`
        const out = {};
        for (const n of document.querySelectorAll('.react-flow__node-task')) {
          out[n.querySelector('.task-title')?.textContent ?? '?'] =
            [...n.querySelectorAll('.child-title')].map((c) => c.textContent);
        }
        return out;
      `);

    /**
     * Cmd+Z。反映されるまで待つ。
     *
     * 「戻ったこと」の中身はシナリオごとに違う(並びが戻る、消えたものが
     * 戻る、など)ので、何を待つかは呼ぶ側が条件式で渡す。渡さなければ
     * 固定時間で待つが、Undo が効いたことまでは確かめない。
     */
    const undo = async (settleCondition) => {
      await evaluate(`
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }));
        return 1;
      `);
      if (settleCondition) {
        await waitFor('Undo が反映される', settleCondition);
      } else {
        await wait(600);
      }
      // 戻ったあとの Task は寸法を測り直すので、位置が落ち着くまで待つ
      // (CI で、続く取っ手の座標が pane に覆われた —— #15)。
      await settleLayout();
    };

    /**
     * 掴み手の座標。
     *
     * 他の Task に覆われていないことを確かめてから返す。覆われていると押した先が
     * 上に乗っているほうになり、別のものを運んでしまう。同じ名前の childTask が
     * 複数あるときは、探索の側が投げる(locatePoint)。
     */
    const gripOf = (childTitle) =>
      locatePoint({
        container: '.child',
        nameSelector: '.child-title',
        name: childTitle,
        part: '.child-grip',
      });

    /** その行の「手前」に当たる高さ。入れる位置を狙うのに使う。 */
    const aboveRow = (childTitle) =>
      evaluate(`
        const row = [...document.querySelectorAll('.child')]
          .find((c) => c.querySelector('.child-title')?.textContent === ${JSON.stringify(childTitle)});
        const r = row.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 3) };
      `);

    /** その Task の見出しの上。同じ名前の Task が複数あるときは探索の側が投げる。 */
    const headOf = (title) =>
      locatePoint({
        container: '.react-flow__node-task',
        nameSelector: '.task-title',
        name: title,
        part: '.task-head',
        // 見出しの中の要素に当たっても、同じ Task の中であれば構わない
        hitSelector: '.react-flow__node-task',
      });

    /**
     * 掴んで運ぶ。途中の見え方(影・線・光り)も返す。
     *
     * 離したあと、運んでいる間だけ出ていた印(影・線・光り)は消える。ただし
     * それは「見た目の後片付けが終わった」ことしか意味しない —— 実際に
     * childTask が動いたかどうかは、ドメインへの反映を経て別に決まる。
     * **見た目が消えたタイミングで structure() を読むと、まだ反映前の
     * 値を拾うことがある(実測)。** そのため、動いた先の状態を表す条件
     * (settleCondition)を呼ぶ側から渡し、それが満たされるまで待つ。
     * 渡さない場合(例: 何も変わらないはずの操作)は見た目の後片付けだけを待つ。
     */
    const carry = async (from, to, settleCondition) => {
      await watchViewport();
      const vp0 = await evaluate(
        `return document.querySelector('.react-flow__viewport')?.style.transform`,
      );
      await mouse('mousePressed', from.x, from.y, { buttons: 1 });
      /*
        動かし始めたら、**運びが始まったことを先に確かめる。**

        終わりだけを待つ形(「運んでいる印が消える」)だと、一度も始まらなかった
        場合にその待ちが即座に通り、後段の「運んだ結果が反映される」で落ちる ——
        原因が「運べなかった」なのか「反映が遅い」なのか読めなかった。
        全体を並列で走らせると数回に1回これが出た(実測)。

        childTask の行は影と線、Task は React Flow が付ける .dragging で分かる。
      */
      const started = `
        return !!document.querySelector('.drag-ghost')
          || !!document.querySelector('.drop-line')
          || document.querySelectorAll('.is-drop-target').length > 0
          || !!document.querySelector('.react-flow__node.dragging');
      `;
      for (let i = 1; i <= 2; i += 1) {
        await mouse(
          'mouseMoved',
          from.x + ((to.x - from.x) * i) / 8,
          from.y + ((to.y - from.y) * i) / 8,
          { buttons: 1 },
        );
        await wait(20);
      }
      await waitFor('運んでいる印が出る', started);
      for (let i = 3; i <= 8; i += 1) {
        await mouse(
          'mouseMoved',
          from.x + ((to.x - from.x) * i) / 8,
          from.y + ((to.y - from.y) * i) / 8,
          { buttons: 1 },
        );
        await wait(20);
      }
      const mid = await evaluate(`
        const ghost = document.querySelector('.drag-ghost');
        const line = document.querySelector('.drop-line');
        return {
          影: ghost?.textContent ?? null,
          線: line ? Math.round(line.getBoundingClientRect().top) : null,
          光: document.querySelectorAll('.is-drop-target').length,
        };
      `);
      /*
        離す直前に、表示の変換が掴んだ時から動いていないことを確かめる。

        動いていると、掴む前に測った離す点が別の場所を指す(#15)。そのまま離すと
        「運んだ結果が反映されない」という、原因の読めない落ち方をする。
      */
      const vpNow = await evaluate(
        `return document.querySelector('.react-flow__viewport')?.style.transform`,
      );
      if (vpNow !== vp0) {
        const timeline = await viewportLog();
        throw new Error(
          `運んでいる間に画面が動いた(離す点がずれる): ${vp0} → ${vpNow} 離す点 ${JSON.stringify(to)}` +
            ` 掴む点 ${JSON.stringify(from)} 窓 ${await evaluate('return innerWidth + "x" + innerHeight')}` +
            `\n  経過(ms。直前の settleLayout からの分も含む。変換|Task数|dragging数|未測定数):\n    ${(timeline ?? []).join('\n    ')}`,
        );
      }
      await mouse('mouseReleased', to.x, to.y, { buttons: 0 });
      await waitFor(
        '運んでいる印が消える',
        `return !document.querySelector('.drag-ghost') && !document.querySelector('.drop-line')
          && document.querySelectorAll('.is-drop-target').length === 0`,
      );
      if (settleCondition) {
        await waitFor('運んだ結果がグラフに反映される', settleCondition);
      }
      return mid;
    };

    await addTask('親A', ['手順1', '手順2', '手順3']);
    await addTask('親B', ['既にある']);
    await fitView();

    check(
      'W-3-0 前提: 親A に手順が3件ある',
      JSON.stringify((await structure())['親A']) === '["手順1","手順2","手順3"]',
      await structure(),
    );

    // 1. 運んでいる様子が見える(この操作自体が W-3-2a の並べ替えでもある)
    const seen = await carry(
      await gripOf('手順3'),
      await aboveRow('手順1'),
      `
        const n = [...document.querySelectorAll('.react-flow__node-task')]
          .find((x) => x.querySelector('.task-title')?.textContent === '親A');
        const titles = n ? [...n.querySelectorAll('.child-title')].map((c) => c.textContent) : [];
        return JSON.stringify(titles) === '["手順3","手順1","手順2"]';
      `,
    );
    check('W-3-1a 掴んでいるものが影として出る', seen.影 === '手順3', seen);
    check('W-3-1b 入る場所に線が引かれる', typeof seen.線 === 'number', seen);
    check('W-3-1c 受け取る Task が光る', seen.光 === 1, seen);

    // 2. 同じ親の中で、狙った位置へ並べ替わる
    check(
      'W-3-2a 手順1 の手前へ入る',
      JSON.stringify((await structure())['親A']) === '["手順3","手順1","手順2"]',
      await structure(),
    );
    await undo(`
      const n = [...document.querySelectorAll('.react-flow__node-task')]
        .find((x) => x.querySelector('.task-title')?.textContent === '親A');
      const titles = n ? [...n.querySelectorAll('.child-title')].map((c) => c.textContent) : [];
      return JSON.stringify(titles) === '["手順1","手順2","手順3"]';
    `);
    check(
      'W-3-2b 並べ替えは1回の Undo で戻る',
      JSON.stringify((await structure())['親A']) === '["手順1","手順2","手順3"]',
      await structure(),
    );

    // 3. 別の Task の、狙った位置へ移す
    await carry(
      await gripOf('手順1'),
      await aboveRow('既にある'),
      `
        const n = [...document.querySelectorAll('.react-flow__node-task')]
          .find((x) => x.querySelector('.task-title')?.textContent === '親B');
        const titles = n ? [...n.querySelectorAll('.child-title')].map((c) => c.textContent) : [];
        return JSON.stringify(titles) === '["手順1","既にある"]';
      `,
    );
    const moved = await structure();
    check('W-3-3a 元の親から外れる', JSON.stringify(moved['親A']) === '["手順2","手順3"]', moved);
    check(
      'W-3-3b 狙った位置に入る',
      JSON.stringify(moved['親B']) === '["手順1","既にある"]',
      moved,
    );
    // 続きの検査(4)は 親A の childTask を掴むので、3件へ戻っていることを待つ
    await undo(`
      const n = [...document.querySelectorAll('.react-flow__node-task')]
        .find((x) => x.querySelector('.task-title')?.textContent === '親A');
      return (n?.querySelectorAll('.child-title').length ?? 0) === 3;
    `);

    // 4. 余白へ落として独立させる
    const before = await evaluate(`return document.querySelectorAll('.task').length`);
    const empty = await evaluate(`
      const ns = [...document.querySelectorAll('.react-flow__node')].map((n) => n.getBoundingClientRect());
      return {
        x: Math.round(innerWidth / 2),
        y: Math.round(Math.min(innerHeight - 40, Math.max(...ns.map((r) => r.bottom)) + 90)),
      };
    `);
    await carry(
      await gripOf('手順3'),
      empty,
      // 件数が増えるだけでなく、続く手順5が taskBody で掴めるところまで待つ。
      // 独立した直後は React Flow がまだ寸法を測り終えておらず、取っ手の
      // 矩形が0のことがある(実測)。
      `
        if (document.querySelectorAll('.task').length !== ${before} + 1) return false;
        const n = [...document.querySelectorAll('.react-flow__node-task')]
          .find((x) => x.querySelector('.task-title')?.textContent === '手順3');
        const g = n?.querySelector('.task-grip');
        return !!g && g.getBoundingClientRect().width > 0;
      `,
    );
    const promoted = await structure();
    check(
      'W-3-4a Task が1つ増える',
      (await evaluate(`return document.querySelectorAll('.task').length`)) === before + 1,
      { before },
    );
    check(
      'W-3-4b 元の親から外れる',
      JSON.stringify(promoted['親A']) === '["手順1","手順2"]',
      promoted,
    );
    check('W-3-4c 独立した Task として現れる', Object.hasOwn(promoted, '手順3'), promoted);
    check(
      'W-3-4d 独立したものは childTask を持たない',
      JSON.stringify(promoted['手順3']) === '[]',
      promoted,
    );

    /*
      独立させた Task を画面に収める。

      落とす場所は「一番下のカードの 90px 下、ただし窓の下端から 40px まで」で
      決めている。窓が足りないとそこへ置かれ、**カードは下端からはみ出す**。
      そのまま次の手順で取っ手を掴もうとすると、取っ手の中心が窓の外になり、
      elementFromPoint が pane を返して「覆われている」として投げられた
      (実際に数回に1回落ちた。失敗時の画面に、下端で切れたカードが残っていた)。

      ここから先は構造(どれがどれの childTask か)しか見ないので、全体を表示して
      位置を作り直してよい。
    */
    await fitView();

    // 5. Task を、別の Task の見出しへ運んで入れ子にする
    /** Task を掴む点。掴めるのは見出しの取っ手だけ(FR-6)。 */
    const taskBody = (title) =>
      locatePoint({
        container: '.react-flow__node-task',
        nameSelector: '.task-title',
        name: title,
        part: '.task-grip',
      });
    const nestSeen = await carry(
      await taskBody('手順3'),
      await headOf('親B'),
      `
        const n = [...document.querySelectorAll('.react-flow__node-task')]
          .find((x) => x.querySelector('.task-title')?.textContent === '親B');
        const titles = n ? [...n.querySelectorAll('.child-title')].map((c) => c.textContent) : [];
        return JSON.stringify(titles) === '["手順3","既にある"]';
      `,
    );
    check('W-3-5a 入れ子でも、入る場所に線が引かれる', typeof nestSeen.線 === 'number', nestSeen);

    const nested = await structure();
    check('W-3-5b Task が消えて、相手の childTask になる', !Object.hasOwn(nested, '手順3'), nested);
    check(
      'W-3-5c 見出しへ落としたので先頭に入る',
      JSON.stringify(nested['親B']) === '["手順3","既にある"]',
      nested,
    );
    // 独立して戻ってきた直後は、React Flow がまだ寸法を測り終えておらず
    // 取っ手の矩形が0のことがある(実測)。続く手順6が taskBody で掴む点を
    // 求めるので、ここで測り終わるまで待つ。
    await undo(`
      const n = [...document.querySelectorAll('.react-flow__node-task')]
        .find((x) => x.querySelector('.task-title')?.textContent === '手順3');
      const g = n?.querySelector('.task-grip');
      return !!g && g.getBoundingClientRect().width > 0;
    `);
    check(
      'W-3-5d 入れ子は1回の Undo で戻る',
      Object.hasOwn(await structure(), '手順3'),
      await structure(),
    );

    // 6. 何もない場所へ落としたときは、動くだけで入れ子にならない
    const countBefore = await evaluate(`return document.querySelectorAll('.task').length`);
    // 「何も変わらないはず」の操作には待つべき条件が無いので、見た目の
    // 後片付け(carry 内)だけを待って進む。
    await carry(await taskBody('手順3'), empty);
    check(
      'W-3-6 余白へ落としても入れ子にならない',
      (await evaluate(`return document.querySelectorAll('.task').length`)) === countBefore,
      await structure(),
    );
  },
};
