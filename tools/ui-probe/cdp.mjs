/**
 * Chrome DevTools Protocol の薄いラッパ。
 *
 * 依存は足さない。Node 24 の組み込み WebSocket と fetch だけで足りる。
 */

const MODIFIER = { alt: 1, ctrl: 2, meta: 4, shift: 8 };

/**
 * page ターゲットが現れるまで待つ。起動直後は一覧が空で返る。
 *
 * expectedUrlPrefix を渡すと、その配下を開いている page 以外は掴まない。
 * 掴む相手が本当にこちらの起動したアプリかを、ポート以外でも確かめるため。
 */
async function findPage(port, timeoutMs, expectedUrlPrefix) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = targets.find(
        (t) =>
          t.type === 'page' &&
          t.webSocketDebuggerUrl &&
          (!expectedUrlPrefix || (t.url ?? '').startsWith(expectedUrlPrefix)),
      );
      if (page) return page;
    } catch {
      // まだ listen していない
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`期待した page target が ${timeoutMs}ms 以内に現れなかった`);
}

export async function connect(port, { onConsole, expectedUrlPrefix, timeoutMs = 15000 } = {}) {
  const page = await findPage(port, timeoutMs, expectedUrlPrefix);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  const pending = new Map();
  /** 応答を待っている呼び出しを、接続が閉じたときに起こすための控え。 */
  const pendingRejects = new Map();
  let nextId = 0;

  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id !== undefined) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
      return;
    }
    if (message.method === 'Runtime.consoleAPICalled' && onConsole) {
      const text = message.params.args
        .map((a) => a.value ?? a.description ?? JSON.stringify(a.preview ?? {}))
        .join(' ');
      onConsole(message.params.type, text);
    }
  });

  /*
    待ち続けない。

    CDP は、応答が返らないことがある —— 対象のページが消えた、描画側が
    止まっている、そもそも繋がっていない。時間切れを置かないと、その場合に
    プロセスが黙って止まったままになる。実際に CI で起き、job が終わらなかった。
    落ちるのは構わない。何を待っていたかが分かる形で落ちればよい。
  */
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`CDP の接続が ${timeoutMs}ms 以内に開かなかった`)),
      timeoutMs,
    );
    const settle = (fn, value) => {
      clearTimeout(timer);
      fn(value);
    };
    ws.addEventListener('open', () => settle(resolve));
    ws.addEventListener('error', () => settle(reject, new Error('CDP へ接続できなかった')));
    ws.addEventListener('close', () => settle(reject, new Error('CDP の接続が開く前に閉じた')));
  });

  // 接続が閉じたら、応答を待っているものをすべて起こす。
  ws.addEventListener('close', () => {
    for (const [id, reject] of pendingRejects) {
      pending.delete(id);
      reject(new Error('CDP の接続が閉じた(アプリが終了した可能性がある)'));
    }
    pendingRejects.clear();
  });

  const send = (method, params = {}, callTimeoutMs = timeoutMs) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        pendingRejects.delete(id);
        reject(new Error(`${method} の応答が ${callTimeoutMs}ms 以内に返らなかった`));
      }, callTimeoutMs);
      pending.set(id, (message) => {
        clearTimeout(timer);
        pendingRejects.delete(id);
        resolve(message);
      });
      pendingRejects.set(id, (e) => {
        clearTimeout(timer);
        reject(e);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send('Runtime.enable');

  /*
    ページを常にフォーカスされている扱いにする。

    画面に出していない窓は OS から見て前面ではなく、**起動直後に送ったキーが
    どこにも入らないことがある**(並列で起動するようになってから顕在化した)。
    実際に人が使うときは窓が前面にあるので、そちらへ寄せるほうが本番に近い。
  */
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });

  /** renderer 内で式を評価して値を持ち帰る。本文は async 関数の中身として書く。 */
  const evaluate = async (body) => {
    const response = await send('Runtime.evaluate', {
      expression: `(async () => { ${body} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    const details = response.result?.exceptionDetails;
    if (details) {
      throw new Error(`renderer で例外: ${details.exception?.description ?? details.text}`);
    }
    return response.result?.result?.value;
  };

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  /** 条件が満たされるまで待つ。sleep を並べるより、落ちたときに理由が残る。 */
  const waitFor = async (label, body, timeout = 4000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await evaluate(body)) return true;
      await wait(50);
    }
    throw new Error(`条件が満たされないまま ${timeout}ms 経過: ${label}`);
  };

  /**
   * 入力欄にフォーカスが移るまで待ち、待った時間(ms)を返す。移らなければ -1。
   *
   * 打つ前に必ず通すこと。入力欄が現れてから実際にフォーカスが着くまでには
   * 間がある(React Flow がノードを測り終えるまで待つため、実測で 70〜125ms)。
   * 着く前に打つと、最初の文字が黙って落ちる。
   *
   * **画面の中で requestAnimationFrame を回す形をやめ、Node 側から見る形にした。**
   * 「フォーカスは入力欄に着いているのに -1 が返る」という失敗が、数回に1回の
   * 頻度で出ていた(payload に activeClass: text-input が残っていた)。原因を
   * 切り分けるために測ったもの:
   *
   * - 7つのシナリオが同時に走っている間、画面の中の rAF の間隔は最大 21ms から
   *   **166ms** へ伸びた。setTimeout と Node 側からの往復は 18ms のままだった
   * - 起動が重なる瞬間でも、フォーカスが着くまでは 125ms だった
   *
   * どちらも単独では 2000ms を使い切る説明にならない。**間引きと遅さのどちらでも
   * 落ちないように**、待ち方を Node 側へ移し、締め切りを過ぎたあとに**もう一度
   * 確かめてから** -1 を返す。締め切りも 5000ms へ伸ばした —— 通る場合の所要は
   * 変わらず、「本当に着かない」ときに 3 秒遅く落ちるだけである。
   *
   * 見逃しには繋がらない。着かなければ最後の確認でも偽のままで、-1 を返す。
   */
  const waitForFocus = async (timeout = 5000) => {
    const hasFocus = () =>
      evaluate(`return document.activeElement?.classList?.contains('text-input') ?? false`);
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (await hasFocus()) return Date.now() - t0;
      await wait(10);
    }
    // 締め切りの判定と最後の確認の間に着いた場合を拾う。
    return (await hasFocus()) ? Date.now() - t0 : -1;
  };

  /**
   * キーを1打。
   *
   * text を渡すと、既定の動作として文字が入る(改行を入れる Enter など)。
   * 渡さないと rawKeyDown になり、ハンドラは呼ばれるが文字は入らない ——
   * 「押したことに反応するか」を見るときはこちらでよい。
   */
  const key = async ({ key: name, code, shift = false, meta = false, ctrl = false, text }) => {
    const modifiers =
      (shift ? MODIFIER.shift : 0) | (meta ? MODIFIER.meta : 0) | (ctrl ? MODIFIER.ctrl : 0);
    const base = {
      key: name,
      windowsVirtualKeyCode: code,
      nativeVirtualKeyCode: code,
      modifiers,
    };
    await send('Input.dispatchKeyEvent', {
      type: text === undefined ? 'rawKeyDown' : 'keyDown',
      ...base,
      ...(text === undefined ? {} : { text }),
    });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };

  /**
   * 1文字ずつ本物のキーイベントとして送り、入ったことを確かめる。
   *
   * フォーカスが着いた直後でも、まれに打鍵がどこにも入らないことがある
   * (名前が既定のまま残り、後続の検査がまとめて落ちる形で出た)。
   * 入っていなければ、入力欄を空にしてから打ち直す。
   *
   * 入力欄は編集に入った時点で全選択されているので、1回で入れば値は text と
   * 一致する。部分的に入った状態を「入った」と見なさないよう、一致で判定する。
   */
  const type = async (text, attempts = 3) => {
    const valueOfFocused = () =>
      evaluate(`
        const el = document.activeElement;
        return el && 'value' in el ? el.value : null;
      `);
    const clearFocused = () =>
      evaluate(`
        const el = document.activeElement;
        if (!el || !('value' in el)) return 0;
        const set = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set;
        set.call(el, '');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return 1;
      `);

    /*
      打つ前に、入力欄がフォーカスを持っていることを確かめる。

      フォーカスが移るまでには間がある(React Flow がノードを測り終えるのを
      待つため)。移る前に打つと、キーは body へ行って黙って消える。value が
      無い相手には何度打っても入らないので、3回とも空振りして終わる。
      待ちを入れず素通りしていたのを、ここで止める。
    */
    const focusedField = async (timeout = 2000) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if ((await valueOfFocused()) !== null) return true;
        await wait(25);
      }
      return false;
    };

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (!(await focusedField())) continue;
      for (const ch of text) {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, key: ch });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      }
      if ((await valueOfFocused()) === text) return;
      await clearFocused();
    }

    // どこに打っていたのかを添える。「入らなかった」だけでは次に調べようがない。
    const where = await evaluate(`
      const el = document.activeElement;
      return {
        tag: el?.tagName ?? null,
        class: el?.className?.toString?.().slice(0, 40) ?? null,
        value: el && 'value' in el ? el.value : null,
      };
    `);
    throw new Error(`打った文字が入力欄に入らなかった: ${text} — ${JSON.stringify(where)}`);
  };

  /**
   * 実際のマウス入力。React Flow のドラッグは pointer 系を見ているため
   * click() では代替できない。
   *
   * buttons を型から決めつけない。 何も押していない移動を「押したままの移動」
   * として送ると、ホバーが立たない(× が出ない、といった形で出た)。
   * 押している間の移動だけ、呼ぶ側が 1 を渡す。
   */
  const mouse = async (type_, x, y, { button = 'left', buttons = 0, modifiers = 0 } = {}) => {
    await send('Input.dispatchMouseEvent', {
      type: type_,
      x,
      y,
      button,
      buttons,
      clickCount: 1,
      modifiers,
    });
  };

  /**
   * 修飾キーを押したままにして fn を走らせ、終わったら離す。
   *
   * React Flow の範囲選択(Shift)や複数選択(Cmd)は、キーの押下を window で
   * 見ている。マウスイベントに修飾だけ付けても効かない場合があるので、キーの
   * 押下そのものを送り、マウスにも同じ修飾を付ける。fn には修飾の値を渡す。
   */
  const holding = async (name, fn) => {
    const bits = { Shift: MODIFIER.shift, Meta: MODIFIER.meta, Control: MODIFIER.ctrl }[name];
    const codes = { Shift: 16, Meta: 91, Control: 17 };
    const base = {
      key: name,
      windowsVirtualKeyCode: codes[name],
      nativeVirtualKeyCode: codes[name],
      modifiers: bits,
    };
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    try {
      return await fn(bits);
    } finally {
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base, modifiers: 0 });
    }
  };

  /** 2本指スクロール。deltaY だけ渡せば縦、modifiers に 4 を渡すと Cmd 併用。 */
  const wheel = async (at, { deltaX = 0, deltaY = 0, modifiers = 0 } = {}) => {
    await send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: at.x,
      y: at.y,
      deltaX,
      deltaY,
      modifiers,
    });
  };

  const drag = async (from, to, steps = 10, { modifiers = 0 } = {}) => {
    await mouse('mousePressed', from.x, from.y, { buttons: 1, modifiers });
    for (let i = 1; i <= steps; i += 1) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const y = from.y + ((to.y - from.y) * i) / steps;
      await mouse('mouseMoved', x, y, { buttons: 1, modifiers });
      await wait(16);
    }
    await mouse('mouseReleased', to.x, to.y, { buttons: 0, modifiers });
  };

  /**
   * 明暗のテーマを切り替える。'light' | 'dark' | null(端末の設定に戻す)。
   * 配色は両方定義してあるので、片方だけ見て済ませない。
   */
  const emulateColorScheme = async (scheme) => {
    await send('Emulation.setEmulatedMedia', {
      features: scheme ? [{ name: 'prefers-color-scheme', value: scheme }] : [],
    });
  };

  /** 窓の大きさを変える。狭いところでの見え方を確かめる用。 */
  const setViewportSize = async (width, height) => {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 2,
      mobile: false,
    });
  };

  /**
   * 強制 GC の後の、描画側の JS ヒープ使用量(MB)。
   *
   * 生きているものだけが残るので、負荷や時間に左右されない。保持の漏れを見る目的で、
   * GC が走る前の揺らぎを避けるために3回回す。
   */
  const heapUsedMB = async () => {
    for (let i = 0; i < 3; i += 1) await send('HeapProfiler.collectGarbage');
    return (await send('Runtime.getHeapUsage')).result.usedSize / 1048576;
  };

  /** 画面をそのまま撮る。見た目の判断は人に渡すためのもので、自動判定はしない。 */
  const screenshot = async (clip) =>
    (await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) })).result
      ?.data;

  return {
    evaluate,
    waitFor,
    waitForFocus,
    wait,
    key,
    type,
    mouse,
    holding,
    drag,
    wheel,
    emulateColorScheme,
    setViewportSize,
    screenshot,
    heapUsedMB,
    close: () => ws.close(),
  };
}
