/**
 * データの置き場所。ZIP を展開した「おつまみキャスト」フォルダの中、exe の横にすべて置く。
 *
 *   おつまみキャスト\
 *     おつまみキャスト.exe
 *     stamps\    投稿されたスタンプ（画像・動画とサムネイル）
 *     images\    プロフィール画像など
 *     settings\  設定ファイル（スタンプ一覧・スタンプ設定・プロフィールなど）
 *     cache\     画面の一時ファイル（消してもよい）
 *
 * 場所は起動のたびに exe の場所から決める。設定ファイルには場所を書かないので、
 * フォルダごと別の場所へ動かしてもそのまま使える。
 * 開発中（npm start）はプロジェクトの dev-data\ を使う（git には入れない）。
 */
const fs = require('fs');
const path = require('path');

const FOLDERS = { stamps: 'stamps', images: 'images', settings: 'settings', cache: 'cache' };

/**
 * @param {{ isPackaged: boolean, getAppPath: () => string }} app
 * @param {string} execPath 実行中の exe
 */
function resolveDataPaths(app, execPath = process.execPath) {
  const root = process.env.OTS_DATA_ROOT
    || (app.isPackaged ? path.dirname(execPath) : path.join(app.getAppPath(), 'dev-data'));
  const paths = { root };
  for (const [key, name] of Object.entries(FOLDERS)) paths[key] = path.join(root, name);
  return paths;
}

/**
 * フォルダを作り、書き込めるかを確かめる（Program Files の下などは書き込めない）
 * @returns {string|null} 書き込めないときの理由
 */
function checkWritable(paths) {
  try {
    for (const key of Object.keys(FOLDERS)) fs.mkdirSync(paths[key], { recursive: true });
    const probe = path.join(paths.settings, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
    return null;
  } catch (error) {
    return error.message;
  }
}

module.exports = { FOLDERS, resolveDataPaths, checkWritable };
