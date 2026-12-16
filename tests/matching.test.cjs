const test = require('node:test');
const assert = require('node:assert/strict');
const { Matching } = require('../server/matching');

test('参加から5秒経つと取り消せる。通信切断なら枠はすぐ空く', () => {
  let now = 0;
  const viewer = { readyState: 1, bufferedAmount: 0 };
  const manager = { hasHost: () => true, clients: new Map([[viewer, { role: 'viewer' }]]), sendTo() {}, getClientIp: () => '203.0.113.1' };
  const matching = new Matching(manager, { now: () => now });
  const { id } = matching.start({ title: '対戦の募集', limit: 1, show: true }).current;

  matching.handle(viewer, { action: 'join', id, name: '参加者' });
  assert.deepEqual(matching.hostSnapshot().names, ['参加者']);
  assert.equal(matching.snapshot(viewer).current.cancelWaitMs, 5000);
  assert.ok(!Object.hasOwn(matching.streamSnapshot().current, 'cancelWaitMs'));
  now = 4999;
  matching.handle(viewer, { action: 'leave', id });
  assert.equal(matching.snapshot(viewer).current.cancelWaitMs, 1);
  assert.equal(matching.hostSnapshot().current.count, 1);
  now = 5000;
  matching.handle(viewer, { action: 'leave', id });
  assert.equal(matching.hostSnapshot().current.count, 0);
  now = 5500;
  matching.handle(viewer, { action: 'join', id, name: '参加者' });
  assert.equal(matching.hostSnapshot().current.count, 1);
  matching.disconnect(viewer);
  assert.equal(matching.hostSnapshot().current.count, 0);
});

test('同じ回線（IP）からは1枠だけ。抜けると同じ回線の別の接続から参加できる', () => {
  let now = 0;
  const ips = new Map();
  const viewer = ip => { const ws = { readyState: 1, bufferedAmount: 0 }; ips.set(ws, ip); return ws; };
  const tabA = viewer('203.0.113.1'), tabB = viewer('203.0.113.1'), other = viewer('203.0.113.2'), unknown = viewer('');
  const manager = { hasHost: () => true, clients: new Map([tabA, tabB, other, unknown].map(ws => [ws, { role: 'viewer' }])), sendTo() {},
    getClientIp: ws => ips.get(ws) };
  const matching = new Matching(manager, { now: () => now });
  const { id } = matching.start({ title: '対戦の募集', limit: 3 }).current;

  matching.handle(tabA, { action: 'join', id, name: 'A' });
  matching.handle(tabB, { action: 'join', id, name: 'B' });
  matching.handle(other, { action: 'join', id, name: 'C' });
  matching.handle(unknown, { action: 'join', id, name: 'D' });
  assert.deepEqual(matching.hostSnapshot().names, ['A', 'C']);
  assert.equal(matching.snapshot(tabB).current.taken, true);
  assert.equal(matching.snapshot(tabA).current.taken, false);
  assert.equal(matching.snapshot(other).current.taken, false);

  matching.disconnect(tabA);
  assert.equal(matching.snapshot(tabB).current.taken, false);
  now = 1000;
  matching.handle(tabB, { action: 'join', id, name: 'B' });
  assert.deepEqual(matching.hostSnapshot().names, ['C', 'B']);
});

test('ホスト解除中は募集の受付と表示を止め、再開すると元の募集に戻る', () => {
  let now=0, hosting=true;
  const a={readyState:1,bufferedAmount:0},b={readyState:1,bufferedAmount:0};
  const clients=new Map([[a,{role:'viewer'}],[b,{role:'viewer'}]]);
  const matching=new Matching({clients,hasHost:()=>hosting,sendTo(){},getClientIp:ws=>ws===a?'203.0.113.1':'203.0.113.2'},{now:()=>now});
  const {id}=matching.start({title:'テスト',limit:2,show:true}).current;
  matching.handle(a,{action:'join',id,name:'A'});
  hosting=false;matching.refreshHosting();now=6000;
  matching.handle(a,{action:'leave',id});
  matching.handle(b,{action:'join',id,name:'B'});
  assert.equal(matching.snapshot(b).current,null);
  assert.equal(matching.streamSnapshot().current,null);
  assert.deepEqual(matching.hostSnapshot().names,['A']);
  hosting=true;matching.refreshHosting();now=7000;
  matching.handle(b,{action:'join',id,name:'B'});
  assert.equal(matching.streamSnapshot().current.id,id);
  assert.deepEqual(matching.hostSnapshot().names,['A','B']);
});
