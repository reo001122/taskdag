/**
 * 描画の保持(#19, D-18)
 *
 * 新しいスナップショットを受け取るたびに、その回の描画のスコープが丸ごと残る漏れが
 * あった。型検査もテストも通り、画面も正常に見える。出るのは長く使ったあとのメモリだけ。
 *
 * 見るのは、取り消すものが無い状態で Cmd+Z を打ち続けたときの、強制 GC 後のヒープの
 * 増え。IPC から直接送る形では setSnapshot を通らず見えない(#8 はそれで見逃した)ので、
 * 本物のキーで送る。
 */

const TASKS = 100;
const PRESSES = 200;
/**
 * 許す増え(MB)。
 *
 * 実測(この規模・この回数): 漏れなし 約 0.9、漏れあり 約 10.6。
 * 差が10倍以上あるので、揺らぎに対して余裕を持たせてある。
 */
const LIMIT_MB = 3;

export default {
  name: 'memory',
  description: '#19 取り消すものが無い Cmd+Z を繰り返しても、描画の保持が増えない',

  async run(ctx) {
    const { evaluate } = ctx;

    // 履歴を持たない状態にするため、作ってから再起動する(取り消すものを残さない)。
    await evaluate(`
      const ids = [];
      for (let i = 0; i < ${TASKS}; i++) {
        const r = await window.api.send({
          type: 'createTask',
          title: '作業 ' + (i + 1),
          position: { x: 80 + (i % 10) * 320, y: 80 + Math.floor(i / 10) * 200 },
        });
        ids.push(r.createdId);
      }
      for (let i = 0; i < ${TASKS / 2}; i++) {
        await window.api.send({ type: 'connect', from: ids[i], to: ids[i + 1] });
      }
      return 1;
    `);
    const next = await ctx.restart();
    const { waitFor, key, wait, evaluate: ev, heapUsedMB, check } = next;
    await waitFor(
      'Task が現れる',
      `return document.querySelectorAll('.react-flow__node-task').length > 0`,
      15000,
    );
    await ev(`document.activeElement?.blur?.(); return 1;`);
    await wait(300);

    const before = await heapUsedMB();
    for (let i = 0; i < PRESSES; i += 1) await key({ key: 'z', code: 90, meta: true });
    const after = await heapUsedMB();
    const grew = after - before;
    check(`Cmd+Z を ${PRESSES} 回打っても、ヒープが ${LIMIT_MB}MB 以上増えない`, grew < LIMIT_MB, {
      beforeMB: +before.toFixed(1),
      afterMB: +after.toFixed(1),
      grewMB: +grew.toFixed(2),
    });
  },
};
