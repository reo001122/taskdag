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
    await wait(300);

    // 6. 同じ Task の childTask が2つ。上の名前を編集中に、下の ✎ を押す(逆も)。
    //    編集が閉じると行の高さが変わり、下のボタンは動く。実際に動くことを測ってから押す。
    await addTask('親C', [
      '長い名前の子ども1 '.repeat(6).trim(),
      '長い名前の子ども2 '.repeat(6).trim(),
    ]);
    await fitView();
    const rectOf = (nth) =>
      evaluate(`
        const child = [...document.querySelectorAll('.react-flow__node')]
          .find((n) => n.getAttribute('aria-label')?.startsWith('親C、'))
          .querySelectorAll('.child')[${nth}];
        const r = [...child.querySelectorAll('.state-button')].find((b) => b.title === 'メモ').getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      `);
    const editChildOfC = async (nth) => {
      await evaluate(
        `[...document.querySelectorAll('.react-flow__node')]
          .find((n) => n.getAttribute('aria-label')?.startsWith('親C、'))
          .querySelectorAll('.child-title')[${nth}].click(); return 1;`,
      );
      await waitFor(
        'childTask の入力欄が開く',
        `return !!document.querySelector('.child .text-input')`,
      );
      await waitForFocus();
    };
    /** 押した瞬間に pointerdown を受けた要素を記録する。 */
    await evaluate(`
      window.__pd = [];
      document.addEventListener('pointerdown', (e) => {
        window.__pd.push((e.target.title || e.target.className || e.target.tagName) + '');
      }, true);
      return 1;
    `);
    const pressAtNow = async (nth) => {
      const at = await rectOf(nth);
      await evaluate(`window.__pd.length = 0; return 1;`);
      await mouse('mousePressed', at.x, at.y, { buttons: 1 });
      await mouse('mouseReleased', at.x, at.y, { buttons: 0 });
      await wait(500);
      return { at, got: await evaluate(`return window.__pd.slice()`) };
    };
    const childMemo = () =>
      evaluate(`
        const m = document.querySelectorAll('.memo-input');
        return { n: m.length, inChild: m.length === 1 && !!m[0].closest('.child'),
          owner: m[0]?.closest('.child')?.querySelector('.child-title')?.textContent ?? null,
          focus: document.activeElement === m[0],
          inputs: document.querySelectorAll('.text-input').length };
      `);

    for (const [editNth, pressNth, label] of [
      [0, 1, 'M-6 上を編集中に下の ✎'],
      [1, 0, 'M-7 下を編集中に上の ✎'],
      [0, 0, 'M-8 上を編集中に上の ✎'],
      [1, 1, 'M-9 下を編集中に下の ✎'],
    ]) {
      await editChildOfC(editNth);
      const editing = await rectOf(pressNth);
      await key({ key: 'Escape', code: 27 });
      await wait(300);
      const closed = await rectOf(pressNth);
      await editChildOfC(editNth);
      await type('Q');
      const r = await pressAtNow(pressNth);
      const m = await childMemo();
      const shifted = editing.y !== closed.y;
      check(
        label +
          '(編集中 ' +
          JSON.stringify(editing) +
          ' / 閉じた後 ' +
          JSON.stringify(closed) +
          ' / 押した先 ' +
          JSON.stringify(r.got) +
          ')',
        m.n === 1 && m.inChild && m.focus && m.inputs === 0,
        { m, r, editing, closed, shifted },
      );
      console.log('  shift(' + label + ') dy=' + (closed.y - editing.y));
      await key({ key: 'Escape', code: 27 });
      await wait(300);
      await undo();
    }
  },
};
