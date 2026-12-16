const test=require('node:test'),assert=require('node:assert/strict');
const {cleanPrefs}=require('../ipc/prefs-handlers');
const load=()=>import('../public/js/tabs/host-tab-layout.mjs');
test('タブ順は重複・不明項目を除き、新しく追加した項目を末尾へ残す',async()=>{
 const {normalizeOrder}=await load();assert.deepEqual(normalizeOrder('["stamps","retired","stamps"]',['profile','stamps','admin']),['stamps','profile','admin']);assert.deepEqual(normalizeOrder('壊れた設定',['profile','admin']),['profile','admin']);assert.deepEqual(normalizeOrder('{}',['profile']),['profile']);
});
test('前後への移動で項目を失わず、無効な移動では順番を変えない',async()=>{
 const {moveOrder}=await load(),order=['profile','stamps','asobi','admin'];assert.deepEqual(moveOrder(order,'admin','profile'),['admin','profile','stamps','asobi']);assert.deepEqual(moveOrder(order,'profile','asobi',false),['stamps','asobi','profile','admin']);assert.deepEqual(moveOrder(order,'missing','profile'),order);assert.deepEqual(moveOrder(order,'profile','profile'),order);assert.equal(order[0],'profile');
});
test('1段に入る先頭の項目だけを残し、境目では余裕を取る',async()=>{
 const {fitCount}=await load();assert.equal(fitCount([100,80,90],200),2);assert.equal(fitCount([100,80],180),1);assert.equal(fitCount([100],107),0);assert.equal(fitCount([100],108),1);assert.equal(fitCount([100],0),0);assert.equal(fitCount([],0),0);
});
test('保存するタブ順だけ長めの設定を許し、型・重複・任意文字列を断る',()=>{
 const order=JSON.stringify(['profile','otsumami','stamps','ohinerimaki','vcast','asobi','admin']);assert.ok(order.length>64);assert.equal(cleanPrefs({hostTabOrder:order}).hostTabOrder,order);
 for(const invalid of ['["profile","profile"]','{}','["../path"]','[1]','null','["<script>"]','x'.repeat(513)])assert.equal(cleanPrefs({hostTabOrder:invalid}).hostTabOrder,undefined);
 assert.equal(cleanPrefs({theme:'x'.repeat(65)}).theme,undefined);assert.equal(cleanPrefs({hostTabOrder:'[]',theme:'dark'}).theme,'dark');
});
