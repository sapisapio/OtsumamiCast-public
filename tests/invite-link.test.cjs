const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const file = path.join(__dirname, '..', 'public/js/tabs/admin-tab-init.js');
const source = fs.readFileSync(file, 'utf8');
const update = source.slice(source.indexOf('async function updateInviteLink()'), source.indexOf('async function loadBanList()'));

function screen(current, saved, localPort = '7245') {
  const input = { value: '', placeholder: '' };
  const context = { input, Number, location: { port: localPort, hostname: '127.0.0.1', protocol: 'http:' },
    document: { getElementById: () => input }, console: { error() {}, warn() {} },
    window: { state: { role: 'host' }, electronAPI: { getServerPort: async () => ({ current, saved }) } },
    fetch: async () => ({ ok: true, json: async () => ({ ip: '203.0.113.8' }) }) };
  vm.createContext(context);
  vm.runInContext(`let cachedInviteLink = ''; ${update}; this.refresh = updateInviteLink; this.link = () => cachedInviteLink;`, context);
  return context;
}

test('参加URLは画面の7245ではなくリスナー用の7244を使う', async () => {
  const page = screen(7244, 7244);
  await page.refresh();
  assert.equal(page.input.value, 'http://203.0.113.8:7244');
  assert.equal(page.link(), page.input.value);
});

test('参加URLは次回起動用の番号や自分用の空きポートに影響されない', async () => {
  const page = screen(8123, 9000, '56321');
  await page.refresh();
  assert.equal(page.input.value, 'http://203.0.113.8:8123');
});

test('ポートの取得に失敗したときは古い参加URLをコピーさせない', async () => {
  const page = screen(7244, 7244);
  await page.refresh();
  page.window.electronAPI.getServerPort = async () => { throw Error('IPC失敗'); };
  await page.refresh();
  assert.equal(page.link(), '');
  assert.equal(page.input.value, '');
  assert.match(page.input.placeholder, /取得できません/);
});


test('外部IPの取得失敗や不正な応答では参加URLを空にし、再試行で復帰する', async () => {
  const page = screen(7244, 7244);
  await page.refresh();
  for (const fetch of [
    async () => { throw Error('通信失敗'); },
    async () => ({ ok: false }),
    async () => ({ ok: true, json: async () => { throw Error('JSON不正'); } }),
    ...[{}, { ip: '' }, { ip: '127.0.0.1' }, { ip: '999.1.1.1' }, { ip: 123 }].map((data) => async () => ({ ok: true, json: async () => data }))
  ]) {
    page.fetch = fetch;
    await page.refresh();
    assert.equal(page.link(), '');
    assert.equal(page.input.value, '');
    assert.match(page.input.placeholder, /外部IPを取得できません/);
  }
  page.fetch = async () => ({ ok: true, json: async () => ({ ip: '203.0.113.9' }) });
  await page.refresh();
  assert.equal(page.link(), 'http://203.0.113.9:7244');
  assert.equal(page.input.placeholder, '');
});
