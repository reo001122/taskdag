/**
 * 読み上げ用の属性と、範囲選択のキー(#12, #13)
 *
 * 画面は変わらない。支援技術に渡る名前と説明が、実際の画面・操作と食い違って
 * いないかを DOM で見る。React Flow は既定で、カードと矢印に「Enter か Space で
 * 選ぶ。Delete で消す」という英語の説明を付ける。このアプリではどれも成り立たない。
 */ import { actions } from '../actions.mjs';

export default {
  name: 'a11y',
  description: '読み上げの名前・説明が実際と食い違わないこと、Shift+ドラッグで範囲選択しないこと',

  async run(ctx) {
    const { evaluate, waitFor, check, holding, mouse, wait } = ctx;
    const { addTask, fitView, connect } = actions(ctx);

    await addTask('調べる');
    await addTask('書く');
    await fitView();
    await connect('調べる', '書く');
    await waitFor(
      '矢印が1本になる',
      `return document.querySelectorAll('.react-flow__edge').length === 1`,
    );

    const nodes = await evaluate(`
      return [...document.querySelectorAll('.react-flow__node')].map((n) => ({
        name: n.querySelector('.task-title')?.textContent,
        label: n.getAttribute('aria-label'),
        describedby: n.getAttribute('aria-describedby'),
      }));
    `);
    check(
      'A-1 カードに React Flow の説明(aria-describedby)が付かない',
      nodes.length === 2 && nodes.every((n) => n.describedby === null),
      nodes,
    );
    check(
      'A-2 カードの名前は Task の名前と状態',
      nodes.length === 2 && nodes.every((n) => n.label === `${n.name}、未着手`),
      nodes,
    );

    const edge = await evaluate(`
      const e = document.querySelector('.react-flow__edge');
      return { label: e.getAttribute('aria-label'), describedby: e.getAttribute('aria-describedby') };
    `);
    check(
      'A-3 矢印の名前は「前 → 後」の Task 名で、id ではない',
      edge.label === '調べる → 書く' && edge.describedby === null,
      edge,
    );

    // 状態を進めると、名前に出ている状態も追従する
    await evaluate(`
      [...document.querySelectorAll('.task')]
        .find((t) => t.querySelector('.task-title')?.textContent === '調べる')
        .querySelector('.state-toggle').click();
      return 1;
    `);
    await waitFor(
      'A-4 状態を進めるとカードの名前も変わる',
      `return [...document.querySelectorAll('.react-flow__node')].some((n) => n.getAttribute('aria-label') === '調べる、着手中')`,
    );

    /*
      Shift を押したままの空白ドラッグは、範囲選択にならない。

      React Flow の既定(selectionKeyCode = Shift)では、複数のカードを一度に
      選べる。このアプリは選択を「印の行」で扱い、複数選択の操作を持たない。
    */
    const area = await evaluate(`
      const rects = [...document.querySelectorAll('.react-flow__node')].map((n) => n.getBoundingClientRect());
      const left = Math.min(...rects.map((r) => r.left));
      const top = Math.min(...rects.map((r) => r.top));
      const right = Math.max(...rects.map((r) => r.right));
      const bottom = Math.max(...rects.map((r) => r.bottom));
      const pane = document.querySelector('.react-flow__pane').getBoundingClientRect();
      return {
        from: { x: Math.max(pane.left + 5, left - 30), y: Math.max(pane.top + 5, top - 30) },
        to: { x: Math.min(pane.right - 5, right + 30), y: Math.min(pane.bottom - 5, bottom + 30) },
      };
    `);
    let sawBox = false;
    await holding('Shift', async (modifiers) => {
      await mouse('mousePressed', area.from.x, area.from.y, { buttons: 1, modifiers });
      for (let i = 1; i <= 10; i += 1) {
        await mouse(
          'mouseMoved',
          area.from.x + ((area.to.x - area.from.x) * i) / 10,
          area.from.y + ((area.to.y - area.from.y) * i) / 10,
          { buttons: 1, modifiers },
        );
        await wait(16);
      }
      sawBox = await evaluate(`return !!document.querySelector('.react-flow__selection')`);
      await mouse('mouseReleased', area.to.x, area.to.y, { buttons: 0, modifiers });
      await wait(300);
    });
    const after = await evaluate(`
      return {
        selected: document.querySelectorAll('.react-flow__node.selected').length,
        selectionRect: !!document.querySelector('.react-flow__nodesselection'),
      };
    `);
    check('A-5 Shift+ドラッグで選択の枠が出ない', !sawBox, { sawBox });
    check(
      'A-6 Shift+ドラッグで複数のカードが選ばれない',
      after.selected === 0 && !after.selectionRect,
      after,
    );
  },
};
