// 配信向けの窓の操作窓（キャンセル・移動・サイズ・×、タイマーなら開始と停止・リセット）
(() => {
  const api = window.streamAPI;
  for (const button of document.querySelectorAll('button')) {
    const action = button.dataset.action;
    if (action === 'move' || action === 'size') {
      // 押している間、メインプロセスがカーソルに合わせて窓を動かす
      button.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        button.setPointerCapture(event.pointerId);
        api.barAction(action);
      });
      const end = () => api.barAction('drag-end');
      button.addEventListener('pointerup', end);
      button.addEventListener('pointercancel', end);
      button.addEventListener('lostpointercapture', end);
    } else {
      button.addEventListener('click', () => api.barAction(action));
    }
  }
  // メニューの幅を、表示しているボタンの合計に合わせてもらう
  const reportWidth = () => api.barResize(Math.ceil(document.body.getBoundingClientRect().width));
  api.onBar(({ timer }) => {
    for (const button of document.querySelectorAll('[data-action^="timer-"]')) button.hidden = !timer;
    reportWidth();
  });
  reportWidth();
})();
