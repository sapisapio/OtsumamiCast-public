/**
 * electron-builder が作った dist\win-unpacked を、「おつまみキャスト」フォルダに入れた ZIP にする。
 * ZIP を展開すると「おつまみキャスト」フォルダが1つ出てくる形（データはその中の exe の横に作られる）。
 * stamps・images・settings・cache は入れない（上書きで展開しても、使っている人のデータを消さないため）。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const { version } = require('../package.json');
const unpacked = path.join(root, 'dist', 'win-unpacked');
const stage = path.join(root, 'dist', 'zip-stage');
const folder = path.join(stage, 'おつまみキャスト');
const zip = path.join(root, 'dist', `おつまみキャスト-${version}.zip`);

if (!fs.existsSync(path.join(unpacked, 'おつまみキャスト.exe'))) {
  console.error('dist\win-unpacked がありません。先に electron-builder --win --dir を実行してください。');
  process.exit(1);
}
for (const name of ['stamps', 'images', 'settings', 'cache']) {
  if (fs.existsSync(path.join(unpacked, name))) {
    console.error(`dist\win-unpacked に ${name} があります（試しに起動したデータ）。消してから作り直してください。`);
    process.exit(1);
  }
}
// Node 24 の fs.rmSync（recursive）と fs.cpSync は、日本語を含むパスでエラーも出さずに落ちる
// （Windows）。そのため、消すのもコピーも1つずつ自前で行う
const removeRecursive = (target) => {
  if (!fs.existsSync(target)) return;
  if (fs.lstatSync(target).isDirectory()) {
    for (const name of fs.readdirSync(target)) removeRecursive(path.join(target, name));
    fs.rmdirSync(target);
  } else {
    fs.unlinkSync(target);
  }
};
removeRecursive(stage);
fs.mkdirSync(stage, { recursive: true });
const copyRecursive = (source, target) => {
  if (fs.statSync(source).isDirectory()) {
    fs.mkdirSync(target, { recursive: true });
    for (const name of fs.readdirSync(source)) copyRecursive(path.join(source, name), path.join(target, name));
  } else {
    fs.copyFileSync(source, target);
  }
};
copyRecursive(unpacked, folder);
if (fs.existsSync(zip)) fs.unlinkSync(zip);
// 開発用依存として明示した 7-Zip で固める。-mcu=on で日本語のファイル名も UTF-8 で正しく書く
const { path7za } = require('7zip-bin');
const result = spawnSync(path7za, ['a', '-tzip', '-mx=7', '-mcu=on', zip, 'おつまみキャスト'], { cwd: stage, encoding: 'utf8', windowsHide: true });
if (result.status !== 0) {
  console.error(result.stdout, result.stderr, result.error);
  process.exit(1);
}
removeRecursive(stage);
console.log(`ZIP を作りました: ${zip}（${(fs.statSync(zip).size / 1024 / 1024).toFixed(0)} MB）`);
