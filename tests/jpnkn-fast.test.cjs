const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fast = require('../bbs/jpnkn-fast');
const { FeedSession, RECONCILE_MS } = require('../bbs/feed-session');

const fastPayload = (thread, no, body, board = 'sapio') => Buffer.from(JSON.stringify({ bbsid: board, threadkey: thread, no, body }));
const datLine = (name, body, title = '') => `${name}<><>d<>${body}<>${title}\n`;
const response = (status, body, headers = {}) => ({
  status, ok: status >= 200 && status < 300,
  headers: new Map(Object.entries({ 'content-type': 'text/plain; charset=Shift_JIS', ...headers })),
  arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length)
});

/** dat を配信する偽サーバー（Range に対応） */
function fakeDatServer(initial) {
  const server = { content: Buffer.from(initial), requests: [] };
  server.fetch = async (url, { headers = {} } = {}) => {
    server.requests.push(url);
    if (headers.Range) {
      const start = Number(/bytes=(\d+)-/.exec(headers.Range)[1]);
      if (start >= server.content.length) return response(416, Buffer.alloc(0));
      return response(206, server.content.subarray(start));
    }
    return response(200, server.content);
  };
  server.add = (text) => { server.content = Buffer.concat([server.content, Buffer.from(text)]); };
  return server;
}

test('jpnkn Fast targets and messages are validated', () => {
  assert.deepEqual(fast.parseFastTarget('https://bbs.jpnkn.com/test/read.cgi/sapio/123/l50', false), { board: 'sapio', thread: '123', boardUrl: 'https://bbs.jpnkn.com/sapio/' });
  assert.equal(fast.parseFastTarget('https://bbs.jpnkn.com/test/read.cgi/sapio/123/', true).thread, null);
  assert.equal(fast.parseFastTarget('sapio', true).board, 'sapio');
  assert.equal(fast.parseFastTarget('sapio', false), null);
  assert.equal(fast.parseFastTarget('https://bbs.jpnkn.com:8080/sapio/', true), null);
  assert.equal(fast.parseFastTarget('https://evil.example/test/read.cgi/sapio/1/', false), null);
  const message = fast.parseFastMessage('bbs/sapio', fastPayload('123', 5, 'name<>sage<>2026/10/25(日) 10:00:00 ID:abc<>hello'));
  assert.deepEqual([message.key, message.res.number, message.res.body, message.res.id], ['sapio/123/5', 5, 'hello', 'abc']);
  assert.equal(fast.parseFastMessage('bbs/other', fastPayload('123', 5, 'a<>b<>c<>d')), null, 'topic must match the board');
  assert.equal(fast.parseFastMessage('bbs/sapio', fastPayload('12x', 5, 'a<>b<>c<>d')), null);
  assert.equal(fast.parseFastMessage('bbs/sapio', fastPayload('123', 0, 'a<>b<>c<>d')), null);
  assert.equal(fast.parseFastMessage('bbs/sapio', Buffer.from('not json')), null);
});

/** MQTT の偽クライアント。どのサーバーにつながったかを記録する */
function fakeMqtt(failFirst) {
  const opened = [];
  const connect = (options) => {
    const client = new EventEmitter();
    client.options = options;
    client.end = () => { client.ended = true; };
    client.subscribe = (topic, opts, callback) => { client.topic = topic; callback(null, [{ topic, qos: 0 }]); };
    opened.push(client);
    setImmediate(() => {
      if (opened.length <= failFirst) client.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
      else client.emit('connect');
    });
    return client;
  };
  return { connect, opened };
}

test('Fast client subscribes read-only, alternates to the backup server, and ignores retained messages', async () => {
  const mqtt = fakeMqtt(1);
  const client = new fast.FastClient('sapio', { connect: mqtt.connect, retryDelay: () => 1 });
  const states = [];
  const messages = [];
  client.on('state', (s) => states.push(s));
  client.on('message', (m) => messages.push(m));
  client.start();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(mqtt.opened.map((c) => `${c.options.host}:${c.options.port}`), ['bbs.jpnkn.com:1883', 'a.mq.jpnkn.com:1884']);
  assert.deepEqual([mqtt.opened[1].options.username, mqtt.opened[1].options.password, mqtt.opened[1].topic], ['genkai', '7144', 'bbs/sapio']);
  assert.equal(states.at(-1).connected, true);
  const live = mqtt.opened[1];
  live.emit('message', 'bbs/sapio', fastPayload('1', 2, 'a<>b<>c<>old'), { retain: true });
  live.emit('message', 'bbs/sapio', fastPayload('1', 3, 'a<>b<>c<>new'), { retain: false });
  assert.deepEqual(messages.map((m) => m.res.body), ['new']);
  client.stop();
  assert.equal(live.ended, true);
});

function fakeFastFactory() {
  const made = [];
  const createFast = (board) => {
    const client = new EventEmitter();
    client.board = board;
    client.start = () => { client.started = true; };
    client.stop = () => { client.stopped = true; };
    made.push(client);
    return client;
  };
  return { createFast, made };
}

test('thread session merges Fast replies with HTTP, skips polling while connected, and recovers gaps', async () => {
  const server = fakeDatServer(datLine('a', 'one', 'T') + datLine('b', 'two'));
  const sent = [];
  let clock = 1000;
  const factory = fakeFastFactory();
  const session = new FeedSession({ send: (channel, payload) => sent.push([channel, payload]), createFast: factory.createFast, fetch: server.fetch, now: () => clock });
  const opened = await session.openThread('https://bbs.jpnkn.com/test/read.cgi/sapio/77/', { useFast: true, live: true });
  assert.equal(opened.responses.length, 2);
  const client = factory.made[0];
  assert.deepEqual([client.board, client.started], ['sapio', true]);
  client.emit('state', { connected: true, text: 'Fast 受信中' });

  // つながった直後は、切れていた間の分を HTTP で補う
  const before = server.requests.length;
  await session.update();
  assert.equal(server.requests.length, before + 1);

  // Fast で 3 が届く。あとで dat にも 3 が載るが、二重には足さない
  client.emit('message', fast.parseFastMessage('bbs/sapio', fastPayload('77', 3, 'c<><>d<>three')));
  const pushes = () => sent.filter(([c]) => c === 'bbs-push').map(([, p]) => p.responses.map((r) => r.body));
  assert.deepEqual(pushes(), [['three']]);
  server.add(datLine('c', 'three') + datLine('d', 'four'));

  // つながっている間は1分ごとの照合まで HTTP を控える
  clock += 1000;
  assert.equal((await session.update()).responses.length, 0);
  assert.equal(server.requests.length, before + 1);
  clock += RECONCILE_MS;
  assert.deepEqual((await session.update()).responses.map((r) => [r.number, r.body]), [[4, 'four']]);

  // 番号が飛んだら知らせて、次の更新で取り直す
  client.emit('message', fast.parseFastMessage('bbs/sapio', fastPayload('77', 9, 'x<><>d<>nine')));
  assert.equal(sent.at(-1)[0], 'bbs-recover');
  server.add(datLine('e', 'five'));
  assert.deepEqual((await session.update()).responses.map((r) => r.number), [5]);

  // 他のスレの書き込みは無視する
  const count = pushes().length;
  client.emit('message', fast.parseFastMessage('bbs/sapio', fastPayload('88', 6, 'x<><>d<>other')));
  assert.equal(pushes().length, count);

  // 自動更新を切ると Fast も止まる
  session.setLive(false);
  assert.equal(client.stopped, true);
});

test('HTTP-only mode never starts Fast', async () => {
  const server = fakeDatServer(datLine('a', 'one', 'T'));
  const factory = fakeFastFactory();
  const session = new FeedSession({ send: () => {}, createFast: factory.createFast, fetch: server.fetch });
  await session.openThread('https://bbs.jpnkn.com/test/read.cgi/sapio/77/', { useFast: false, live: true });
  assert.equal(factory.made.length, 0);
  assert.equal(session.info.fast, null);
});

test('board feed numbers replies by arrival, links the source thread, and drops repeats', async () => {
  const subject = Buffer.from('77.dat<>Main thread (5)\n');
  const fetch = async () => response(200, subject);
  const sent = [];
  const factory = fakeFastFactory();
  const session = new FeedSession({ send: (channel, payload) => sent.push([channel, payload]), createFast: factory.createFast, fetch });
  const opened = await session.openBoard('https://bbs.jpnkn.com/sapio/', { live: true });
  assert.deepEqual([opened.kind, opened.info.feed, opened.info.count], ['feed', true, 0]);
  const client = factory.made[0];
  const hello = fast.parseFastMessage('bbs/sapio', fastPayload('77', 12, 'x<><>d<>hello'));
  client.emit('message', hello);
  client.emit('message', hello); // 再接続で同じものがもう一度来る
  client.emit('message', fast.parseFastMessage('bbs/sapio', fastPayload('88', 1, 'y<><>d<>first<>New thread')));
  const pushed = sent.filter(([c]) => c === 'bbs-push').map(([, p]) => p.responses[0]);
  assert.deepEqual(pushed.map((r) => [r.number, r.sourceNumber, r.sourceTitle, r.body]), [[1, 12, 'Main thread', 'hello'], [2, 1, 'New thread', 'first']]);
  assert.equal(pushed[0].sourceUrl, 'https://bbs.jpnkn.com/test/read.cgi/sapio/77/');
  assert.equal((await session.update()).responses.length, 0);
});
