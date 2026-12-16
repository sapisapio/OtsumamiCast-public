// 動画スタンプの下ごしらえ（media-worker.html の中で動く）。
// メインプロセス（windows/media-worker.js）から仕事を受け取り、結果を返す。
//   probe  : 動画の幅・高さ・長さ
//   still  : 最初の1コマを、size×size の黒い枠に収めた PNG
//   frames : 最初の2秒を1秒6コマで切り出した PNG の並び（あとで GIF にまとめる）
//   loudness: 音声全体の音量（EBU R128 / ITU-R BS.1770 の「全体の音量」LUFS）
(function () {
  const api = window.mediaWorker;

  function loadVideo(url) {
    return new Promise((resolve, reject) => {
      const video = document.createElement('video');
      video.muted = true;
      video.preload = 'auto';
      video.playsInline = true;
      video.addEventListener('loadeddata', () => resolve(video), { once: true });
      video.addEventListener('error', () => reject(new Error('動画を読み込めません（対応していない形式かもしれません）')), { once: true });
      video.src = url;
    });
  }

  function seek(video, time) {
    return new Promise((resolve, reject) => {
      if (Math.abs(video.currentTime - time) < 1e-6 && video.readyState >= 2) {
        resolve();
        return;
      }
      const done = () => { video.removeEventListener('error', fail); resolve(); };
      const fail = () => { video.removeEventListener('seeked', done); reject(new Error('動画の位置を移せません')); };
      video.addEventListener('seeked', done, { once: true });
      video.addEventListener('error', fail, { once: true });
      video.currentTime = time;
    });
  }

  /** 今のコマを size×size の黒い枠に、縦横比を保って真ん中に収めた PNG（base64） */
  function grab(video, size) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, size, size);
    const scale = Math.min(size / video.videoWidth, size / video.videoHeight);
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, Math.floor((size - width) / 2), Math.floor((size - height) / 2), width, height);
    return canvas.toDataURL('image/png').split(',')[1];
  }

  // ---------- 音量（ITU-R BS.1770-4） ----------

  // K 特性のフィルタ（48kHz 用の係数）。音声は 48kHz に揃えてから測る
  const SHELF = { b: [1.53512485958697, -2.69169618940638, 1.19839281085285], a: [-1.69065929318241, 0.73248077421585] };
  const HIGHPASS = { b: [1.0, -2.0, 1.0], a: [-1.99004745483398, 0.99007225036621] };

  function biquad(input, { b, a }) {
    const out = new Float64Array(input.length);
    let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
    for (let n = 0; n < input.length; n++) {
      const x0 = input[n];
      const y0 = b[0] * x0 + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2;
      x2 = x1; x1 = x0; y2 = y1; y1 = y0;
      out[n] = y0;
    }
    return out;
  }

  /** チャンネルの重み（左・右・中央は1、LFE は数えない、後ろの左右は 1.41） */
  function channelWeights(count) {
    if (count === 6) return [1, 1, 1, 0, 1.41, 1.41];
    return new Array(count).fill(1);
  }

  function integratedLoudness(buffer) {
    const rate = buffer.sampleRate;
    const blockSize = Math.round(rate * 0.4);
    const step = Math.round(rate * 0.1);
    const weights = channelWeights(buffer.numberOfChannels);
    const filtered = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      if (!weights[c]) { filtered.push(null); continue; }
      filtered.push(biquad(biquad(buffer.getChannelData(c), SHELF), HIGHPASS));
    }
    const blocks = []; // ブロックごとの「重み付きの二乗平均」の合計
    for (let start = 0; start + blockSize <= buffer.length; start += step) {
      let sum = 0;
      for (let c = 0; c < filtered.length; c++) {
        const data = filtered[c];
        if (!data) continue;
        let square = 0;
        for (let n = start; n < start + blockSize; n++) square += data[n] * data[n];
        sum += weights[c] * (square / blockSize);
      }
      blocks.push(sum);
    }
    const loudness = (power) => -0.691 + 10 * Math.log10(power);
    const absolute = blocks.filter((power) => power > 0 && loudness(power) > -70);
    if (!absolute.length) return -70;
    const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
    const relativeGate = loudness(mean(absolute)) - 10;
    const gated = absolute.filter((power) => loudness(power) > relativeGate);
    return loudness(mean(gated.length ? gated : absolute));
  }

  async function measureLoudness(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`動画を読めません (${response.status})`);
    const data = await response.arrayBuffer();
    // 48kHz に揃えて取り出す（K 特性の係数が 48kHz 用のため）
    const context = new OfflineAudioContext(1, 1, 48000);
    let buffer;
    try {
      buffer = await context.decodeAudioData(data);
    } catch {
      throw new Error('音声を取り出せません（音声が無いか、対応していない形式です）');
    }
    return integratedLoudness(buffer);
  }

  // ---------- 仕事の受け付け ----------

  async function run(job) {
    if (job.type === 'loudness') return { lufs: await measureLoudness(job.url) };
    const video = await loadVideo(job.url);
    try {
      if (job.type === 'probe') {
        return { width: video.videoWidth, height: video.videoHeight, duration: Number.isFinite(video.duration) ? video.duration : 0 };
      }
      if (job.type === 'still') {
        await seek(video, 0);
        return { png: grab(video, job.size) };
      }
      if (job.type === 'frames') {
        const frames = [];
        const fps = job.fps || 6;
        const seconds = job.seconds || 2;
        const end = Math.min(seconds, Number.isFinite(video.duration) && video.duration > 0 ? video.duration : seconds);
        for (let i = 0; i / fps < end && frames.length < fps * seconds; i++) {
          await seek(video, i / fps);
          frames.push(grab(video, job.size));
        }
        if (!frames.length) {
          await seek(video, 0);
          frames.push(grab(video, job.size));
        }
        return { frames, delayMs: Math.round(1000 / fps) };
      }
      throw new Error(`知らない仕事です: ${job.type}`);
    } finally {
      video.removeAttribute('src');
      video.load();
    }
  }

  api.onJob(async (job) => {
    try {
      api.done({ id: job.id, ok: true, result: await run(job) });
    } catch (error) {
      api.done({ id: job.id, ok: false, error: error?.message || String(error) });
    }
  });
  api.ready();
})();
