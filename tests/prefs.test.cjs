const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanPrefs, PREF_KEYS } = require('../ipc/prefs-handlers');

test('only known short string prefs are kept', () => {
  const value = cleanPrefs({ theme: 'dark', otsumamiStampScale: '80', evil: 'x', otsumamiStampBaseSize: 220, 'otsumami-role': 'h'.repeat(65) });
  assert.deepEqual(value, { theme: 'dark', otsumamiStampScale: '80' });
  assert.deepEqual(cleanPrefs(null), {});
  assert.ok(PREF_KEYS.includes('theme'));
});

test('pages read prefs through appPrefs, not localStorage, for the saved keys', () => {
  const fs = require('fs');
  const path = require('path');
  const files = ['stamps.js', 'tabs/otsumami-tab-init.js', 'tabs/stamps-tab-init.js', 'theme-switcher.js', 'ui/role-switcher.js'];
  for (const file of files) {
    const text = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', file), 'utf8');
    for (const key of PREF_KEYS) assert.ok(!text.includes(`localStorage.getItem('${key}')`), `${file}: ${key}`);
  }
  for (const page of ['index.html', 'listener.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', page), 'utf8');
    assert.ok(html.indexOf('js/prefs.js') < html.indexOf('js/theme-switcher.js'), page);
  }
});
