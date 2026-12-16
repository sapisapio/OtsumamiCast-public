/**
 * electron-builder が組み立てたあと（afterPack）に、使わない言語ファイルを外す。
 * 画面の言語は日本語だけなので、Chromium の言語ファイル（locales\*.pak、55か国語で約45MB）は
 * 日本語と、何かのときの予備の英語だけを残す。
 */
const fs = require('fs');
const path = require('path');

const KEEP = new Set(['ja.pak', 'en-US.pak']);

exports.default = async function afterPack(context) {
  const locales = path.join(context.appOutDir, 'locales');
  if (!fs.existsSync(locales)) return;
  let removed = 0;
  for (const name of fs.readdirSync(locales)) {
    if (name.endsWith('.pak') && !KEEP.has(name)) {
      fs.unlinkSync(path.join(locales, name));
      removed += 1;
    }
  }
  console.log(`  • afterPack: 言語ファイルを ${removed} 個外しました（日本語と英語を残す）`);
};
