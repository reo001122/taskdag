/**
 * 名前の編集中にメモのボタンを押したら、名前を確定してメモの入力へ移る(#22, FR-1)
 *
 * キーでは Ctrl+Enter で同じことができる。マウスでも同じ流れになること。
 * 本物のマウスで押し、その後の DOM(名前・開いている入力欄・フォーカス)と、
 * Undo 1回で戻る範囲(履歴を余分に積んでいないこと)を見る。
 */ import { actions } from '../actions.mjs';

export default {
  name: 'memoclick',
  description: '名前の編集中に ✎ を押すと、名前を確定してメモの入力へ移る',

  async run(ctx) {
    const { evaluate, waitFor, waitForFocus, wait, key, type, mouse, check } = ctx;
    const { addTask, fitView } = actions(ctx);

    await addTask('親A', ['子a']);
    await addTask('親B');
    await fitView();

    const state = () =>
      evaluate(`
        const a = document.activeElement;
        const owner = (el) => el?.closest('.task')?.querySelector('.task-title, .task-head .text-input')?.textContent
          ?? el?.closest('.task')?.querySelector('.task-head .text-input')?.value ?? null;
        return {
          titles: [...document.querySelectorAll('.task-title')].map((t) => t.textContent),
          children: [...document.querySelectorAll('.child-title')].map((t) => t.textContent),
          textInputs: [...document.querySelectorAll('.text-input')].map((i) => i.value),
          memoInputs: [...document.querySelectorAll('.memo-input')].map((m) => ({
            task: m.closest('.task')?.getAttribute('aria-label') ?? null,
            inChild: !!m.closest('.child'),
          })),
          focus: a.tagName + '.' + (a.className?.toString?.() ?? ''),
          focusInMemo: a.classList?.contains('memo-input') ?? false,
        };
      `);

    /** 名前で指した Task の、中のボタンを本物のマウスで押す。child を渡すと childTask 側。 */
    const press = async (taskName, title, child = false) => {
      const at = await evaluate(`
        const task = [...document.querySelectorAll('.react-flow__node')]
          .find((n) => n.getAttribute('aria-label')?.startsWith(${JSON.stringify(taskName + '、')}))
          ?.querySelector('.task');
        if (!task) throw new Error('Task が見つからない: ' + ${JSON.stringify(taskName)});
        const scope = ${child} ? task.querySelector('.child') : task.querySelector('.task-actions');
        const btn = [...scope.querySelectorAll('.state-button')].find((b) => b.title === ${JSON.stringify(title)});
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

    const editTitle = async (nth) => {
      await evaluate(`document.querySelectorAll('.task-title')[${nth}].click(); return 1;`);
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

    // 1. 同じ Task の名前を編集中に、その ✎ を押す
    await editTitle(0);
    await type('X');
    await press('親A', 'メモ');
    let s = await state();
    check('M-1a 名前が確定している', s.titles[0] === 'X', s);
    check('M-1b 名前の入力欄は閉じている', s.textInputs.length === 0, s);
    check(
      'M-1c 開いたメモ入力は1つで、フォーカスが入っている',
      s.memoInputs.length === 1 && s.focusInMemo,
      s,
    );
    await type('メモ1');
    await key({ key: 'Escape', code: 27 });
    await wait(300);
    await undo();
    s = await state();
    check('M-1d Undo 1回で名前が元に戻る(履歴は1件)', s.titles[0] === '親A', s);

    // 2. 別の Task の ✎ を押す
    await editTitle(0);
    await type('Y');
    await press('親B', 'メモ');
    s = await state();
    check('M-2a 編集していた名前が確定している', s.titles[0] === 'Y', s);
    check(
      'M-2b 押した Task(B)のメモが開き、フォーカスが入る',
      s.memoInputs.length === 1 && s.focusInMemo,
      s,
    );
    check(
      'M-2c 開いたメモは B のもの',
      await evaluate(
        `return document.activeElement.closest('.task')?.querySelector('.task-title')?.textContent === '親B'`,
      ),
    );
    await key({ key: 'Escape', code: 27 });
    await wait(300);

    // 3. childTask の名前を編集中に、親の ✎ を押す
    await evaluate(`document.querySelector('.child-title').click(); return 1;`);
    await waitFor(
      'childTask の入力欄が開く',
      `return !!document.querySelector('.child .text-input')`,
    );
    await waitForFocus();
    await type('Z');
    await press('Y', 'メモ');
    s = await state();
    check('M-3a childTask の名前が確定している', s.children[0] === 'Z', s);
    check(
      'M-3b 親のメモが開き、フォーカスが入る',
      s.memoInputs.length === 1 && !s.memoInputs[0].inChild && s.focusInMemo,
      s,
    );
    await key({ key: 'Escape', code: 27 });
    await wait(300);

    // 4. childTask の名前を編集中に、その childTask の ✎ を押す
    await evaluate(`document.querySelector('.child-title').click(); return 1;`);
    await waitFor(
      'childTask の入力欄が開く',
      `return !!document.querySelector('.child .text-input')`,
    );
    await waitForFocus();
    await type('W');
    await press('Y', 'メモ', true);
    s = await state();
    check('M-4a childTask の名前が確定している', s.children[0] === 'W', s);
    check(
      'M-4b その childTask のメモが開き、フォーカスが入る',
      s.memoInputs.length === 1 && s.memoInputs[0].inChild && s.focusInMemo,
      s,
    );
    await key({ key: 'Escape', code: 27 });
    await wait(300);

    // 5. Task の名前を編集中に、同じ Task の childTask の ✎ を押す
    await editTitle(0);
    await type('V');
    await press('Y', 'メモ', true);
    s = await state();
    check('M-5a Task の名前が確定している', s.titles[0] === 'V', s);
    check(
      'M-5b childTask のメモが開き、フォーカスが入る',
      s.memoInputs.length === 1 && s.memoInputs[0].inChild && s.focusInMemo,
      s,
    );
    await key({ key: 'Escape', code: 27 });
  },
};
