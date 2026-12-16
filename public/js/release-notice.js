const link = document.getElementById('releaseUpdateLink');

if (link && window.electronAPI?.checkLatestRelease) {
  window.electronAPI.checkLatestRelease().then(release => {
    if (!release) return;
    link.href = release.url;
    link.textContent = '更新版 v' + release.version;
    link.hidden = false;
  }).catch(() => {});
}
