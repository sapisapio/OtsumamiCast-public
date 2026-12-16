// PC側の接続案内。スマホの閲覧画面はこの画面と別のLAN用入口から出す。
export function initLanMonitorButton() {
  const opener = document.getElementById('openLanMonitorBtn');
  const api = window.electronAPI?.lanMonitor;
  if (!opener || !api) return;
  const dialog = document.createElement('dialog'); dialog.className = 'lan-dialog';
  const header = document.createElement('div'); header.className = 'lan-dialog-head';
  const title = document.createElement('h2'); title.textContent = 'スマホで確認';
  const close = document.createElement('button'); close.type = 'button'; close.textContent = '閉じる'; close.addEventListener('click', () => dialog.close());
  header.append(title, close);
  const help = document.createElement('p'); help.textContent = 'PCと同じWi-Fi・LANにつないだスマホで、QRコードを読み取ってください。新着レスとスタンプを確認できます。';
  const select = document.createElement('select'); select.setAttribute('aria-label', 'スマホと同じLAN接続');
  const start = document.createElement('button'); start.type = 'button'; start.textContent = '確認を開始';
  const stop = document.createElement('button'); stop.type = 'button'; stop.textContent = '確認を停止';
  const actions = document.createElement('div'); actions.className = 'lan-dialog-actions'; actions.append(select, start, stop);
  const status = document.createElement('p'); status.className = 'lan-dialog-status'; status.setAttribute('role', 'status');
  const connection = document.createElement('div'); connection.className = 'lan-dialog-connection'; connection.hidden = true;
  const qr = document.createElement('img'); qr.alt = 'スマホ確認画面の接続用QRコード'; qr.width = 288; qr.height = 288;
  const input = document.createElement('input'); input.readOnly = true; input.setAttribute('aria-label', 'スマホ確認用URL');
  const copy = document.createElement('button'); copy.type = 'button'; copy.textContent = 'URLをコピー';
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(input.value); status.textContent = '確認用URLをコピーしました'; }
    catch { input.select(); status.textContent = 'URLを選択しました。コピーしてください'; }
  });
  const urlRow = document.createElement('div'); urlRow.className = 'lan-dialog-url'; urlRow.append(input, copy);
  connection.append(qr, urlRow);
  const note = document.createElement('p'); note.className = 'lan-dialog-note';
  note.textContent = '開けない場合は、同じWi-Fiへの接続、端末間通信、Windowsのプライベートネットワークの許可を確認してください。停止・アプリ終了でこの接続は使えなくなります。';
  dialog.append(header, help, actions, status, connection, note); document.body.appendChild(dialog);
  let busy = false;
  function render(info) {
    const selected = info.address || select.value;
    select.replaceChildren(...info.interfaces.map((nic) => new Option(`${nic.name} — ${nic.address}`, nic.address)));
    if ([...select.options].some((option) => option.value === selected)) select.value = selected;
    start.disabled = !info.interfaces.length;
    stop.disabled = !info.enabled;
    connection.hidden = !info.enabled;
    if (info.enabled) { qr.src = info.qr; input.value = info.url; }
    else { qr.removeAttribute('src'); input.value = ''; }
    opener.textContent = info.enabled ? 'スマホ確認（利用中）' : 'スマホで確認';
    status.textContent = info.enabled ? '接続を受け付けています。この窓を閉じても利用できます。'
      : info.interfaces.length ? 'スマホと同じ接続を選んで「確認を開始」を押してください。' : 'LAN接続が見つかりません。Wi-Fiや有線LANを確認してください。';
  }
  async function run(task) {
    if (busy) return;
    busy = true; start.disabled = stop.disabled = select.disabled = true;
    try { render(await task()); }
    catch (error) { status.textContent = String(error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); start.disabled = !select.options.length; stop.disabled = false; }
    finally { busy = false; select.disabled = false; }
  }
  start.addEventListener('click', () => run(() => api.start(select.value)));
  stop.addEventListener('click', () => run(() => api.stop()));
  opener.addEventListener('click', () => { if (!dialog.open) dialog.showModal(); run(() => api.info()); });
}
