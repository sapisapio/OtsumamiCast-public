// 本体とレス別窓の文字選択・リンク操作。外部起動はHTTP/HTTPSだけを許可する。
const { Menu, shell, clipboard } = require('electron');
const { isAppPageUrl, isSafeExternalUrl } = require('./window-security');

function openExternal(url) {
  if (!isSafeExternalUrl(url)) return;
  return shell.openExternal(url).catch((error) => console.error('[TextActions] ブラウザを開けません:', error));
}

function attachTextActions(win) {
  win.webContents.on('context-menu', (_event, params) => {
    const template = [];
    const selected = String(params.selectionText || '').trim();
    if (params.isEditable) template.push({ label: '切り取り', role: 'cut', enabled: !!params.editFlags?.canCut });
    if (selected || params.isEditable) template.push({ label: 'コピー', role: 'copy', enabled: !!params.editFlags?.canCopy });
    if (params.isEditable) template.push({ label: '貼り付け', role: 'paste', enabled: !!params.editFlags?.canPaste });
    if (selected) template.push({ label: '選択した文字をGoogleで検索',
      click: () => openExternal('https://www.google.com/search?q=' + encodeURIComponent(selected.slice(0, 2000))) });
    if (isSafeExternalUrl(params.linkURL) && !isAppPageUrl(params.linkURL)) {
      if (template.length) template.push({ type: 'separator' });
      template.push({ label: 'リンクをブラウザで開く', click: () => openExternal(params.linkURL) },
        { label: 'リンクのURLをコピー', click: () => clipboard.writeText(params.linkURL) });
    }
    if (params.isEditable) template.push({ type: 'separator' }, { label: 'すべて選択', role: 'selectAll' });
    if (template.length) Menu.buildFromTemplate(template).popup({ window: win });
  });
}

module.exports = { attachTextActions };
