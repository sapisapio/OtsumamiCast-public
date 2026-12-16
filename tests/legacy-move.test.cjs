const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cleanupLegacyLeftovers, plan, measure, copyRecursive } = require('../migration/legacy-move');

function fakeLocalAppData(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-local-'));
  const saved = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  t.after(() => { process.env.LOCALAPPDATA = saved; });
  return dir;
}

test('leftovers of the installer version are cleaned only after it is uninstalled', (t) => {
  const local = fakeLocalAppData(t);
  const programs = path.join(local, 'Programs', 'otsumamicast');
  const updater = path.join(local, 'otsumamicast-updater');
  fs.mkdirSync(programs, { recursive: true });
  fs.mkdirSync(updater, { recursive: true });
  fs.writeFileSync(path.join(updater, 'installer.exe'), Buffer.alloc(10));
  // まだインストールされている（アンインストーラーがある）ときは触らない
  fs.writeFileSync(path.join(programs, 'Uninstall おつまみキャスト.exe'), '');
  assert.deepEqual(cleanupLegacyLeftovers(), []);
  assert.ok(fs.existsSync(updater));
  // アンインストール後：空のフォルダとインストーラーの控えを消す
  fs.unlinkSync(path.join(programs, 'Uninstall おつまみキャスト.exe'));
  assert.equal(cleanupLegacyLeftovers().length, 2);
  assert.ok(!fs.existsSync(programs) && !fs.existsSync(updater));
});

test('a program folder that still has files is kept', (t) => {
  const local = fakeLocalAppData(t);
  const programs = path.join(local, 'Programs', 'otsumamicast');
  fs.mkdirSync(programs, { recursive: true });
  fs.writeFileSync(path.join(programs, 'something.dll'), 'x');
  cleanupLegacyLeftovers();
  assert.ok(fs.existsSync(path.join(programs, 'something.dll')));
});

test('stamps, images and the setting files are copied to the folders next to the exe', () => {
  const from = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-legacy-'));
  const to = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-zip-'));
  fs.mkdirSync(path.join(from, 'stamps', 'thumbs'), { recursive: true });
  fs.writeFileSync(path.join(from, 'stamps', 's_1.png'), Buffer.alloc(20));
  fs.writeFileSync(path.join(from, 'stamps', 'thumbs', 's_1.png'), Buffer.alloc(5));
  fs.writeFileSync(path.join(from, 'stamp-list.json'), '{}');
  fs.writeFileSync(path.join(from, 'Preferences'), 'chromium internals are not copied');
  const paths = { stamps: path.join(to, 'stamps'), images: path.join(to, 'images'), settings: path.join(to, 'settings') };
  const items = plan(from, paths);
  assert.deepEqual(items.map(([, target]) => path.relative(to, target)).sort(), [path.join('settings', 'stamp-list.json'), 'stamps']);
  for (const [source, target] of items) copyRecursive(source, target);
  assert.deepEqual(measure(paths.stamps), { files: 2, bytes: 25 });
  assert.ok(!fs.existsSync(path.join(to, 'settings', 'Preferences')));
});

test('ZIP移行はスタンプの実体・複数タグ・タグの順番を保ち、移行先の旧データを分けて残す', async t => {
  const {copyAndVerify,findZip}=require('../migration/legacy-move');
  const {trashVerifiedSource}=require('../migration/copy-data');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ots-move-data-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  function makeRoot(name) {
    const root=path.join(dir,name);
    const paths={root};
    for(const folder of ['stamps','images','settings']){
      paths[folder]=path.join(root,folder);
      fs.mkdirSync(paths[folder],{recursive:true});
    }
    fs.writeFileSync(path.join(root,'おつまみキャスト.exe'),'app');
    return paths;
  }
  const from=makeRoot('古い版'),to=makeRoot('新しい版');
  const list=JSON.stringify({stamps:[{id:'abc',category:['b','a'],url:'/stamps/abc.png'}]});
  const config=JSON.stringify({categories:[{id:'b',label:'料理'},{id:'a',label:'動画'}]});
  fs.writeFileSync(path.join(from.stamps,'abc.png'),'image');
  fs.writeFileSync(path.join(from.images,'avatar.png'),'avatar');
  fs.writeFileSync(path.join(from.settings,'stamp-list.json'),list);
  fs.writeFileSync(path.join(from.settings,'stamp-config.json'),config);
  fs.writeFileSync(path.join(from.settings,'video-request.json'),'saved preference');
  fs.writeFileSync(path.join(from.root,'locales.dat'),'app file');
  fs.writeFileSync(path.join(to.stamps,'previous.png'),'previous image');
  fs.writeFileSync(path.join(to.settings,'stamp-config.json'),'previous tags');
  assert.throws(()=>findZip(to.root,to),/別フォルダ/);
  const result=await copyAndVerify(null,findZip(from.root,to),to,true);
  assert.equal(fs.readFileSync(path.join(to.settings,'stamp-list.json'),'utf8'),list);
  assert.equal(fs.readFileSync(path.join(to.settings,'stamp-config.json'),'utf8'),config);
  assert.equal(fs.readFileSync(path.join(to.settings,'video-request.json'),'utf8'),'saved preference');
  assert.equal(fs.readFileSync(path.join(result.backup,'settings','stamp-config.json'),'utf8'),'previous tags');
  assert.ok(fs.existsSync(path.join(result.backup,'stamps','previous.png')));
  assert.ok(!fs.existsSync(path.join(to.stamps,'previous.png')));
  assert.ok(!fs.existsSync(path.join(to.root,'locales.dat')));
  const trash=[];
  fs.writeFileSync(path.join(from.stamps,'abc.png'),'other'); // 同じサイズの変更も検出する
  await assert.rejects(trashVerifiedSource(result.sourceFiles,p=>trash.push(p)),/一致しません/);
  assert.deepEqual(trash,[]);
  fs.writeFileSync(path.join(from.stamps,'abc.png'),'image');
  await trashVerifiedSource(result.sourceFiles,p=>trash.push(p));
  assert.deepEqual(trash.map(p=>path.basename(p)),['stamps','images','settings']);
});

test('インストール版でもタグ設定とスタンプ一覧をセットで移し、設定以外の旧ファイルは対象外', async t => {
  const {copyAndVerify}=require('../migration/legacy-move');
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'ots-move-install-'));
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
  const dir=path.join(workspace,'旧版'),root=path.join(workspace,'新版');
  fs.mkdirSync(path.join(dir,'stamps'),{recursive:true});
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(dir,'stamps','x.png'),'stamp');
  fs.writeFileSync(path.join(dir,'stamp-list.json'),'{"stamps":[{"id":"x","category":["a"]}]}');
  fs.writeFileSync(path.join(dir,'stamp-config.json'),'{"categories":[{"id":"a","label":"タグ"}]}');
  fs.writeFileSync(path.join(dir,'app-settings.json'),'{"prefs":{"theme":"dark"}}');
  fs.writeFileSync(path.join(dir,'Preferences'),'earlier Electron');
  const paths={root,stamps:path.join(root,'stamps'),images:path.join(root,'images'),settings:path.join(root,'settings')};
  const result=await copyAndVerify(null,{dir},paths);
  assert.equal(result.backup,null);
  for(const name of ['stamp-list.json','stamp-config.json','app-settings.json']){
    assert.deepEqual(fs.readFileSync(path.join(paths.settings,name)),fs.readFileSync(path.join(dir,name)));
  }
  assert.ok(!result.sourceFiles.has(path.join(dir,'Preferences')));
});

test('強制終了でスタンプだけ入れ替わっても、次の起動で旧スタンプと旧タグをそろえて戻す', t => {
  const {DATA_FOLDERS,beginMove,oldFolder,recoverMove}=require('../migration/recovery');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ots-recover-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const paths={root};
  const stage=fs.mkdtempSync(path.join(root,'.引っ越し作業-'));
  const backup=fs.mkdtempSync(path.join(root,'引っ越し前のバックアップ-'));
  for(const name of DATA_FOLDERS){
    paths[name]=path.join(root,name);
    fs.mkdirSync(paths[name]);
    fs.mkdirSync(path.join(stage,name));
    fs.writeFileSync(path.join(paths[name],name+'.json'),'old '+name);
    fs.writeFileSync(path.join(stage,name,name+'.json'),'new '+name);
  }
  beginMove(paths,stage,backup);
  fs.renameSync(paths.stamps,oldFolder(stage,backup,'stamps'));
  fs.renameSync(path.join(stage,'stamps'),paths.stamps);
  fs.renameSync(paths.images,oldFolder(stage,backup,'images'));
  fs.mkdirSync(paths.images); // 起動前チェックでできた空フォルダ
  assert.equal(recoverMove(paths),true);
  assert.equal(recoverMove(paths),null);
  for(const name of DATA_FOLDERS)assert.equal(fs.readFileSync(path.join(paths[name],name+'.json'),'utf8'),'old '+name);
});
