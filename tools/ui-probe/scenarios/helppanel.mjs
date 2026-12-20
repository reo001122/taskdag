/**
 * 入力欄から入力欄へフォーカスが移るとき、右上の操作ガイドがキャンバスの表示を
 * 経由しないこと(#24)
 *
 * focusout の時点では移り先にまだフォーカスが入っておらず、そこでキャンバス扱いに
 * すると一瞬ちらつく。見るのは「描画されたか」ではなく「DOM に出たか」 —— 見出しの
 * 変化を MutationObserver で全部記録し、途中に「キャンバス」が挟まっていないことを
 * 確かめる(同じフレームの中で元に戻る変化も拾える)。
 */
import { actions } from '../actions.mjs';

export default {
  name: 'helppanel',
  description: '入力欄から入力欄へ移るとき、操作ガイドがキャンバス表示を経由しない',

  async run(ctx) {
    const { evaluate, waitFor, waitForFocus, wait, key, mouse, check } = ctx;
    const { addTask, fitView } = actions(ctx);

    await addTask('親A');
    await addTask('親B');
    await fitView();

    const heading = () =>
      evaluate(`return document.querySelector('.help-head strong')?.textContent ?? null`);

    /** 見出しの変化を記録し始める。以後の見出しを順に並べて返せるようにする。 */
    await evaluate(`
      const head = () => document.querySelector('.help-head strong')?.textContent ?? null;
      window.__modes = [head()];
      new MutationObserver(() => {
        const h = head();
        if (window.__modes[window.__modes.length - 1] !== h) window.__modes.push(h);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
      return 1;
    `);
    const reset = () =>
      evaluate(
        `window.__modes = [document.querySelector('.help-head strong')?.textContent ?? null]; return 1;`,
      );
    const modes = () => evaluate(`return window.__modes.slice()`);

    const pressButton = async (taskName, title) => {
      const at = await evaluate(`
        const task = [...document.querySelectorAll('.react-flow__node')]
          .find((n) => n.getAttribute('aria-label')?.startsWith(${JSON.stringify(taskName + '、')}))
          ?.querySelector('.task');
        const btn = [...task.querySelectorAll('.task-actions .state-button')].find((b) => b.title === ${JSON.stringify(title)});
        const r = btn.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      `);
      await mouse('mousePressed', at.x, at.y, { buttons: 1 });
      await wait(250); // 人の押している時間。この間フォーカスは Task の外枠にある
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
    const clickTitle = async (nth) => {
      const at = await evaluate(`
        const r = document.querySelectorAll('.task-title')[${nth}].getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      `);
      await mouse('mousePressed', at.x, at.y, { buttons: 1 });
      await mouse('mouseReleased', at.x, at.y, { buttons: 0 });
      await wait(500);
    };
    const noCanvas = (list) => list.slice(1, -1).every((m) => m !== 'キャンバス');

    check('H-0 最初はキャンバス', (await heading()) === 'キャンバス');

    // 1. メモ → 別の Task のメモ(✎)
    await pressButton('親A', 'メモ');
    await waitFor('メモが開く', `return !!document.querySelector('.memo-input')`);
    check('H-1a メモの入力中になる', (await heading()) === 'メモの入力中');
    await reset();
    await pressButton('親B', 'メモ');
    let m = await modes();
    check(
      'H-1b メモ→別のメモの間にキャンバスが挟まらない',
      m.every((x) => x === 'メモの入力中'),
      m,
    );

    // 2. 閉じればキャンバスに戻る
    await key({ key: 'Escape', code: 27 });
    await wait(300);
    check('H-2 Escape でキャンバスに戻る', (await heading()) === 'キャンバス', await modes());

    // 3. 名前 → メモ(✎)
    await editTitle(0);
    check('H-3a 名前の入力中になる', (await heading()) === '名前の入力中');
    await reset();
    await pressButton('親A', 'メモ');
    m = await modes();
    check(
      'H-3b 名前→メモの間にキャンバスが挟まらない',
      noCanvas(m) && m[m.length - 1] === 'メモの入力中',
      m,
    );
    await key({ key: 'Escape', code: 27 });
    await wait(300);
    check('H-3c Escape でキャンバスに戻る', (await heading()) === 'キャンバス');

    // 4. 名前 → 別の名前(クリック)
    await editTitle(0);
    await reset();
    await clickTitle(0);
    m = await modes();
    check(
      'H-4a 名前→別の名前の間にキャンバスが挟まらない',
      noCanvas(m) && (await heading()) === '名前の入力中',
      m,
    );
    await key({ key: 'Escape', code: 27 });
    await wait(300);
    check('H-4b Escape でキャンバスに戻る', (await heading()) === 'キャンバス');

    // 5. 何もない所をクリックして編集を終える
    await editTitle(0);
    await reset();
    const blank = await evaluate(`return { x: 5, y: Math.round(window.innerHeight / 2) }`);
    await mouse('mousePressed', blank.x, blank.y, { buttons: 1 });
    await mouse('mouseReleased', blank.x, blank.y, { buttons: 0 });
    await wait(500);
    check(
      'H-5 外をクリックしてキャンバスに戻る',
      (await heading()) === 'キャンバス',
      await modes(),
    );
  },
};
