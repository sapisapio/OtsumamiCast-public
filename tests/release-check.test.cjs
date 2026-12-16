const test = require('node:test');
const assert = require('node:assert/strict');
const { checkLatestRelease } = require('../ipc/release-check');

const response = body => async () => ({ ok: true, json: async () => body });
const release = tag_name => ({ tag_name, prerelease: false, draft: false });

test('新しい正式版を桁ごとに比較し、固定のリポジトリへのリンクを返す', async () => {
  const update = await checkLatestRelease('0.2.99', async (url, options) => {
    assert.equal(url, 'https://api.github.com/repos/sapisapio/OtsumamiCast-public/releases/latest');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    return { ok: true, json: async () => ({ ...release('v0.10.0'), html_url: 'https://example.org/' }) };
  });
  assert.deepEqual(update, { version: '0.10.0', url: 'https://github.com/sapisapio/OtsumamiCast-public/releases/tag/v0.10.0' });
  assert.equal((await checkLatestRelease('0.2.50', response(release('0.2.51')))).version, '0.2.51');
});

test('同じ版、古い版、試用版、壊れた応答、通信失敗では通知しない', async () => {
  for (const payload of [release('v0.2.50'), release('v0.2.49'), release('v9.0.0-rc.1'),
    release('v9.0.0/other'), release('v9.0.0\n'), { ...release('v9.0.0'), prerelease: true },
    { ...release('v9.0.0'), draft: true }, null, {}]) {
    assert.equal(await checkLatestRelease('0.2.50', response(payload)), null);
  }
  assert.equal(await checkLatestRelease('0.2.50', async () => ({ ok: false, status: 404 })), null);
  assert.equal(await checkLatestRelease('0.2.50', async () => { throw Error('通信できません'); }), null);
});
