/**
 * 名前の編集中に childTask の ↑ ↓ × を押したら、名前を確定してから操作が効く(#22 と同じ型)
 *
 * 編集中は入力欄のぶんノードが広く、押した瞬間に編集が閉じてボタンが動く。
 * onClick だと click が成立せず、名前が確定するだけで操作は一度も効かない。
 * 本物のマウスで押し、並び順・Undo で戻る順序を見る。
 */ import { actions } from '../actions.mjs';

export default {
  name: 'childbuttons',
  description: '名前の編集中に childTask の ↑ ↓ × を押すと、名前の確定のあと操作が効く',

  async run(ctx) {
    const { evaluate, waitFor, waitForFocus, wait, type, mouse, check } = ctx;
    const { addTask, fitView } = actions(ctx);

    await addTask('親A', ['a', 'b', 'c']);
    await fitView();

    const state = () =>
      evaluate(`
        return {
          title: document.querySelector('.task-title')?.textContent ?? null,
          children: [...document.querySelectorAll('.child-title')].map((t) => t.textContent),
          textInputs: document.querySelectorAll('.text-input').length,
          dialogs: document.querySelectorAll('dialog[open]').length,
        };
      `);

    /** n 番目の childTask の、title のボタンを本物のマウスで押す。 */
    const press = async (nth, title) => {
      const at = await evaluate(`
        const child = document.querySelectorAll('.task .child')[${nth}];
        const btn = [...child.querySelectorAll('.state-button')].find((b) => b.title === ${JSON.stringify(title)});
        if (!btn) throw new Error('ボタンが見つからない: ' + ${JSON.stringify(title)});
        const r = btn.getBoundingClientRect();
        const p = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        if (document.elementFromPoint(p.x, p.y) !== btn) throw new Error('ボタンが覆われている');
        return p;
      `);
      await mouse('mousePressed', at.x, at.y, { buttons: 1 });
      await mouse('mouseReleased', at.x, at.y, { buttons: 0 });
      await wait(500);
    };
    /** セレクタで指したボタンを本物のマウスで押す。 */
    const pressSel = async (sel) => {
      const at = await evaluate(`
        const btn = document.querySelector(${JSON.stringify(sel)});
        if (!btn) throw new Error('ボタンが見つからない: ' + ${JSON.stringify(sel)});
        const r = btn.getBoundingClientRect();
        const p = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        if (!btn.contains(document.elementFromPoint(p.x, p.y))) throw new Error('ボタンが覆われている');
        return p;
      `);
      await mouse('mousePressed', at.x, at.y, { buttons: 1 });
      await mouse('mouseReleased', at.x, at.y, { buttons: 0 });
      await wait(500);
    };
    const editChild = async (nth) => {
      await evaluate(`document.querySelectorAll('.child-title')[${nth}].click(); return 1;`);
      await waitFor(
        'childTask の入力欄が開く',
        `return !!document.querySelector('.child .text-input')`,
      );
      await waitForFocus();
    };
    const editTitle = async () => {
      await evaluate(`document.querySelector('.task-title').click(); return 1;`);
      await waitFor(
        '名前が入力欄になる',
        `return !!document.querySelector('.task-head .text-input')`,
      );
      await waitForFocus();
    };
    const undo = async () => {
      await evaluate(
        `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true })); return 1;`,
      );
      await wait(600);
    };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

    // 1. childTask b の名前を編集中に、その ↑ を押す
    await editChild(1);
    await type('B');
    await press(1, '上へ');
    let s = await state();
    check('CB-1a 名前が確定し入力欄は閉じている', s.textInputs === 0, s);
    check('CB-1b ↑ が効いて b が先頭へ動く', same(s.children, ['B', 'a', 'c']), s);
    await undo();
    s = await state();
    check('CB-1c Undo 1回目は並びだけが戻る', same(s.children, ['a', 'B', 'c']), s);
    await undo();
    s = await state();
    check('CB-1d Undo 2回目で名前が戻る', same(s.children, ['a', 'b', 'c']), s);

    // 2. childTask b の名前を編集中に、その ↓ を押す
    await editChild(1);
    await type('B');
    await press(1, '下へ');
    s = await state();
    check('CB-2a ↓ が効いて b が末尾へ動く', same(s.children, ['a', 'c', 'B']), s);
    await undo();
    s = await state();
    check('CB-2b Undo 1回目は並びだけが戻る', same(s.children, ['a', 'B', 'c']), s);
    await undo();
    s = await state();
    check('CB-2c Undo 2回目で名前が戻る', same(s.children, ['a', 'b', 'c']), s);

    // 3. childTask b の名前を編集中に、その × を押す
    await editChild(1);
    await type('B');
    await press(1, '削除');
    s = await state();
    check('CB-3a × が効いて b が消える', same(s.children, ['a', 'c']), s);
    await undo();
    s = await state();
    check('CB-3b Undo 1回目で b が戻る(名前は確定済み)', same(s.children, ['a', 'B', 'c']), s);
    await undo();
    s = await state();
    check('CB-3c Undo 2回目で名前が戻る', same(s.children, ['a', 'b', 'c']), s);

    // 4. 親の名前を編集中に、childTask の ↑ ↓ × を押す
    await editTitle();
    await type('X');
    await press(1, '上へ');
    s = await state();
    check(
      'CB-4a 親の名前が確定し ↑ が効く',
      s.title === 'X' && same(s.children, ['b', 'a', 'c']),
      s,
    );
    await undo();
    s = await state();
    check(
      'CB-4b Undo 1回目は並びだけが戻る',
      s.title === 'X' && same(s.children, ['a', 'b', 'c']),
      s,
    );
    await undo();
    s = await state();
    check('CB-4c Undo 2回目で名前が戻る', s.title === '親A', s);

    await editTitle();
    await type('X');
    await press(1, '下へ');
    s = await state();
    check(
      'CB-4d 親の名前が確定し ↓ が効く',
      s.title === 'X' && same(s.children, ['a', 'c', 'b']),
      s,
    );
    await undo();
    await undo();

    await editTitle();
    await type('X');
    await press(1, '削除');
    s = await state();
    check('CB-4e 親の名前が確定し × が効く', s.title === 'X' && same(s.children, ['a', 'c']), s);
    await undo();
    s = await state();
    check('CB-4f Undo 1回目で b が戻る', s.title === 'X' && same(s.children, ['a', 'b', 'c']), s);
    await undo();
    s = await state();
    check('CB-4g Undo 2回目で名前が戻る', s.title === '親A', s);

    // 5. 名前の編集中に、折りたたみ・状態の四角を押す(どちらも編集中に効くこと)
    const cls = (sel) =>
      evaluate(`return document.querySelector(${JSON.stringify(sel)}).className`);
    await editTitle();
    await type('X');
    const before = await cls('.child .state-toggle');
    await pressSel('.child .state-toggle');
    s = await state();
    check(
      'CB-5a 親の名前の編集中に childTask の四角を押すと、名前が確定し状態が変わる',
      s.title === 'X' && (await cls('.child .state-toggle')) !== before,
      s,
    );

    await editChild(0);
    await type('A');
    const beforeTask = await cls('.task-head .state-toggle');
    await pressSel('.task-head .state-toggle');
    s = await state();
    check(
      'CB-5b childTask の名前の編集中に Task の四角を押すと、名前が確定し状態が変わる',
      s.children[0] === 'A' && (await cls('.task-head .state-toggle')) !== beforeTask,
      s,
    );

    await editTitle();
    await type('Y');
    await pressSel('.task-actions .state-button[title="折りたたむ"]');
    s = await state();
    check(
      'CB-5c 名前の編集中に折りたたみを押すと、名前が確定し畳まれる',
      s.title === 'Y' &&
        (await evaluate(
          `return !!document.querySelector('.task-actions .state-button.is-collapsed')`,
        )),
      s,
    );

    // 6. 同じ Task の childTask が2つ(名前が長く、編集が閉じると行の高さが変わる)。
    //    上の名前を編集中に、下の ↑ ↓ × を押す。下のボタンは編集が閉じると動く。
    await addTask('親B', [
      '長い名前の子ども1 '.repeat(6).trim(),
      '長い名前の子ども2 '.repeat(6).trim(),
    ]);
    await fitView();
    const inB = `[...document.querySelectorAll('.react-flow__node')].find((n) => n.getAttribute('aria-label')?.startsWith('親B、'))`;
    const bChildren = () =>
      evaluate(
        `return [...${inB}.querySelectorAll('.child-title')].map((t) => t.textContent.slice(0, 7) + t.textContent.slice(-1))`,
      );
    const lowerBtn = (title) =>
      evaluate(`
        const child = ${inB}.querySelectorAll('.child')[1];
        const r = [...child.querySelectorAll('.state-button')].find((b) => b.title === ${JSON.stringify(title)}).getBoundingClientRect();
        return Math.round(r.top + r.height / 2);
      `);
    const editUpperOfB = async () => {
      await evaluate(`${inB}.querySelectorAll('.child-title')[0].click(); return 1;`);
      await waitFor('入力欄が開く', `return !!document.querySelector('.child .text-input')`);
      await waitForFocus();
    };
    for (const [title, name] of [
      ['上へ', '↑'],
      ['削除', '×'],
    ]) {
      await editUpperOfB();
      const editingY = await lowerBtn(title);
      await type('Q');
      const at = await evaluate(`
        const child = ${inB}.querySelectorAll('.child')[1];
        const r = [...child.querySelectorAll('.state-button')].find((b) => b.title === ${JSON.stringify(title)}).getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      `);
      await mouse('mousePressed', at.x, at.y, { buttons: 1 });
      await mouse('mouseReleased', at.x, at.y, { buttons: 0 });
      await wait(500);
      const after = await bChildren();
      const closedY = after.length === 2 ? await lowerBtn(title) : null;
      s = await state();
      if (title === '上へ') {
        check(
          `CB-6 上を編集中に下の ${name}(押した y=${at.y} / 編集中 y=${editingY} / 閉じた後 y=${closedY})`,
          s.textInputs === 0 && after.length === 2 && after[0].endsWith('2') && after[1] === 'QQ',
          { after, s },
        );
      } else {
        check(
          `CB-6 上を編集中に下の ${name}(押した y=${at.y} / 編集中 y=${editingY})`,
          s.textInputs === 0 && after.length === 1,
          { after, s },
        );
      }
      await undo();
      await undo();
    }
  },
};
