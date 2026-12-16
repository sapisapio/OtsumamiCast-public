const REPOSITORY = 'sapisapio/OtsumamiCast-public';
const API_URL = 'https://api.github.com/repos/' + REPOSITORY + '/releases/latest';
const RELEASES_URL = 'https://github.com/' + REPOSITORY + '/releases/tag/';

function stableVersion(tag) {
  if (typeof tag !== 'string' || tag.length > 64) return null;
  const match = /^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.exec(tag);
  if (!match || match[0] !== tag) return null;
  const version = match.slice(1).map(Number);
  return version.every(Number.isSafeInteger) ? version : null;
}

async function checkLatestRelease(installedVersion, request = globalThis.fetch) {
  const installed = stableVersion(installedVersion);
  if (!installed) return null;

  try {
    const response = await request(API_URL, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'OtsumamiCast'
      },
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return null;

    const release = await response.json();
    if (!release || release.draft !== false || release.prerelease !== false) return null;
    const latest = stableVersion(release.tag_name);
    if (!latest) return null;
    const changed = latest.findIndex((part, index) => part !== installed[index]);
    if (changed < 0 || latest[changed] < installed[changed]) return null;

    // API が返したリンクは使わず、このリポジトリのリリースページに限定する。
    return { version: latest.join('.'), url: RELEASES_URL + release.tag_name };
  } catch {
    // オフラインや応答異常でも、更新確認だけを諦めて通常どおり使えるようにする。
    return null;
  }
}

module.exports = { checkLatestRelease };
