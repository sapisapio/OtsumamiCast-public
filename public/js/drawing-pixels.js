// 共有キャンバスは約250色＋透明の画素（1画素1バイト）で表現し、配信者とブラウザで同じ描画処理を使う。
(function (root) {
  // 並び順が画素の番号になる。既存の色の番号は変えず、末尾に足す。
  const colors = ['#222222', '#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#a855f7', '#ec4899', '#ffffff',
    '#64748b', '#fde047', '#38bdf8', '#1e3a8a', '#92400e', '#fdba74', '#bef264',
    '#000000', '#991b1b', '#fca5a5', '#166534', '#bfdbfe', '#d8b4fe', '#fbcfe8', '#fef3c7',
    '#d1d5db', '#fde0cc', '#d9a07a', '#0f766e', '#99f6e4', '#4c1d95', '#451a03',
    // パレットの並べ直しで足した色
    '#a16207', '#4d7c0f', '#84cc16', '#bbf7d0', '#14b8a6', '#0369a1', '#bae6fd', '#9d174d', '#475569', '#94a3b8'];
  const hex = rgb => '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('');
  const toRgb = color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  function hsl(hue, saturation, lightness) {
    const a = saturation * Math.min(lightness, 1 - lightness);
    const f = n => { const k = (n + hue * 12) % 12; return Math.round(255 * (lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
    return [f(0), f(8), f(4)];
  }
  // 「色の編集」で選んだ色を寄せる先。灰色10段と、16色相の鮮やかな7段・くすんだ5段。
  for (let i = 1; i <= 10; i++) { const v = Math.round(i * 255 / 11); colors.push(hex([v, v, v])); }
  for (let h = 0; h < 16; h++) {
    for (const l of [0.18, 0.28, 0.38, 0.5, 0.62, 0.74, 0.86]) colors.push(hex(hsl(h / 16, 0.85, l)));
    for (const l of [0.2, 0.32, 0.45, 0.58, 0.72]) colors.push(hex(hsl(h / 16, 0.35, l)));
  }
  for (let i = colors.length - 1; i >= 0; i--) if (colors.indexOf(colors[i]) !== i) colors.splice(i, 1);
  const white = 7, transparent = 255;
  if (colors.length >= transparent) throw Error('お絵かきの色が多すぎます');
  const colorIndex = new Map(colors.map((color, index) => [color, index]));
  // 画面のパレット。灰色を黒から白へ、残りは色相ごとに濃い・中間・淡いの順。
  const palette = {
    grays: [['#000000', '黒'], ['#222222', '墨色'], ['#475569', '濃いグレー'], ['#94a3b8', 'グレー'], ['#d1d5db', '薄いグレー'], ['#ffffff', '白']],
    hues: [['赤', '#991b1b', '#ef4444', '#fca5a5'], ['橙', '#92400e', '#f59e0b', '#fdba74'], ['黄', '#a16207', '#fde047', '#fef3c7'],
      ['黄緑', '#4d7c0f', '#84cc16', '#bef264'], ['緑', '#166534', '#22c55e', '#bbf7d0'], ['青緑', '#0f766e', '#14b8a6', '#99f6e4'],
      ['水色', '#0369a1', '#38bdf8', '#bae6fd'], ['青', '#1e3a8a', '#3b82f6', '#bfdbfe'], ['紫', '#4c1d95', '#a855f7', '#d8b4fe'],
      ['桃', '#9d174d', '#ec4899', '#fbcfe8'], ['茶', '#451a03', '#d9a07a', '#fde0cc']]
  };
  // 任意の色に一番近い色（人の目に合わせて重みを付けたRGBの距離）。
  function nearest(color) {
    if (!/^#[0-9a-f]{6}$/i.test(color)) return null;
    const [r, g, b] = toRgb(color.toLowerCase());
    let best = colors[0], distance = Infinity;
    for (const candidate of colors) {
      const [cr, cg, cb] = toRgb(candidate), mean = (r + cr) / 2;
      const d = (2 + mean / 256) * (r - cr) ** 2 + 4 * (g - cg) ** 2 + (2 + (255 - mean) / 256) * (b - cb) ** 2;
      if (d < distance) { distance = d; best = candidate; }
    }
    return best;
  }
  const minWidth = 2, maxWidth = 48;

  function include(bounds, x, y, right = x, bottom = y) {
    bounds.left = Math.min(bounds.left, x);
    bounds.top = Math.min(bounds.top, y);
    bounds.right = Math.max(bounds.right, right);
    bounds.bottom = Math.max(bounds.bottom, bottom);
  }

  const empty = () => ({ left: Infinity, top: Infinity, right: -1, bottom: -1 });

  function create(width, height, background = transparent) {
    const pixels = new Uint8Array(width * height).fill(background);
    const queue = new Int32Array(pixels.length);
    const visited = new Uint32Array(pixels.length);
    let fillNumber = 0;

    // reference は塗りつぶしの範囲を決める画素（前面と背面を重ねた見た目）。省略時はこの面だけで決める。
    function draw(stroke, record, reference = index => pixels[index]) {
      const bounds = empty();
      const color = stroke.tool === 'eraser' ? transparent : colorIndex.get(stroke.color);
      function set(index) {
        pixels[index] = color;
        record?.(index, color);
      }

      if (stroke.tool === 'fill') {
        const [x, y] = stroke.points[0];
        const start = Math.min(y, height - 1) * width + Math.min(x, width - 1);
        const previous = reference(start);
        fillNumber = (fillNumber + 1) >>> 0;
        if (!fillNumber) { visited.fill(0); fillNumber = 1; }
        let head = 0, tail = 0;
        function visit(index) {
          if (visited[index] !== fillNumber && reference(index) === previous) {
            visited[index] = fillNumber;
            queue[tail++] = index;
          }
        }
        visit(start);
        while (head < tail) {
          const index = queue[head++];
          const column = index % width, row = (index - column) / width;
          set(index);
          include(bounds, column, row);
          if (column > 0) visit(index - 1);
          if (column + 1 < width) visit(index + 1);
          if (row > 0) visit(index - width);
          if (row + 1 < height) visit(index + width);
        }
        return bounds;
      }

      // 各行で線の長方形と両端の円が占める範囲を塗る。
      const radius = stroke.width / 2;
      const points = stroke.points;
      for (let i = 0; i < Math.max(1, points.length - 1); i++) {
        const [x1, y1] = points[i], [x2, y2] = points[i + 1] || points[i];
        const dx = x2 - x1, dy = y2 - y1, length = Math.hypot(dx, dy);
        const ox = length ? -dy * radius / length : 0, oy = length ? dx * radius / length : 0;
        const corners = [[x1 + ox, y1 + oy], [x2 + ox, y2 + oy], [x2 - ox, y2 - oy], [x1 - ox, y1 - oy]];
        const top = Math.max(0, Math.ceil(Math.min(y1, y2) - radius - 0.5));
        const bottom = Math.min(height - 1, Math.floor(Math.max(y1, y2) + radius - 0.5));
        for (let row = top; row <= bottom; row++) {
          const y = row + 0.5;
          let left = Infinity, right = -Infinity;
          for (const [x0, y0] of [points[i], points[i + 1] || points[i]]) {
            const distance = radius * radius - (y - y0) ** 2;
            if (distance >= 0) {
              const half = Math.sqrt(distance);
              left = Math.min(left, x0 - half);
              right = Math.max(right, x0 + half);
            }
          }
          for (let corner = 0; corner < 4; corner++) {
            const [ax, ay] = corners[corner], [bx, by] = corners[(corner + 1) % 4];
            if (ay !== by && y >= Math.min(ay, by) && y <= Math.max(ay, by)) {
              const x = ax + (bx - ax) * (y - ay) / (by - ay);
              left = Math.min(left, x);
              right = Math.max(right, x);
            }
          }
          const first = Math.max(0, Math.ceil(left - 0.5));
          const last = Math.min(width - 1, Math.floor(right - 0.5));
          if (first > last) continue;
          include(bounds, first, row, last);
          const offset = row * width;
          for (let column = first; column <= last; column++) set(offset + column);
        }
      }
      return bounds;
    }

    // 1画素1バイトで並べ、同じバイトの並びを圧縮する。写真や任意画像は受け取らない。
    function encode(bounds = { left: 0, top: 0, right: width - 1, bottom: height - 1 }) {
      if (bounds.right < 0) return null;
      const { left: x, top: y, right, bottom } = bounds;
      const w = right - x + 1, h = bottom - y + 1;
      const packed = new Uint8Array(w * h);
      for (let row = 0; row < h; row++) {
        const offset = (y + row) * width + x;
        packed.set(pixels.subarray(offset, offset + w), row * w);
      }
      const encoded = [];
      for (let i = 0; i < packed.length;) {
        let count = 1;
        while (count < 128 && packed[i] === packed[i + count]) count++;
        if (count > 2) {
          encoded.push(127 + count, packed[i]);
          i += count;
          continue;
        }
        const start = i++;
        while (i < packed.length && i - start < 128 &&
               !(i + 2 < packed.length && packed[i] === packed[i + 1] && packed[i] === packed[i + 2])) i++;
        encoded.push(i - start - 1, ...packed.subarray(start, i));
      }
      let binary = '';
      for (let i = 0; i < encoded.length; i += 8192) binary += String.fromCharCode(...encoded.slice(i, i + 8192));
      return { x, y, w, h, data: btoa(binary) };
    }

    function apply(patch) {
      if (!patch) return empty();
      const { x, y, w, h, data } = patch;
      if (![x, y, w, h].every(Number.isInteger) || x < 0 || y < 0 || w < 1 || h < 1 ||
          x + w > width || y + h > height || typeof data !== 'string') throw Error('共有画像の形式が不正です');
      const size = w * h, packed = new Uint8Array(size);
      if (data.length > Math.ceil((size + Math.ceil(size / 128)) / 3) * 4)
        throw Error('共有画像のデータが大きすぎます');
      const binary = atob(data);
      let offset = 0;
      for (let i = 0; i < binary.length;) {
        const control = binary.charCodeAt(i++);
        const repeated = control >= 128;
        const count = repeated ? control - 127 : control + 1;
        if (offset + count > size || i + (repeated ? 1 : count) > binary.length)
          throw Error('共有画像のデータが不正です');
        if (repeated) packed.fill(binary.charCodeAt(i++), offset, offset + count);
        else for (let j = 0; j < count; j++) packed[offset + j] = binary.charCodeAt(i++);
        offset += count;
      }
      if (offset !== size) throw Error('共有画像のデータが途中で切れています');
      for (const value of packed) if (value >= colors.length && value !== transparent) throw Error('共有画像の色が不正です');
      for (let row = 0; row < h; row++) {
        const start = (y + row) * width + x;
        pixels.set(packed.subarray(row * w, row * w + w), start);
      }
      return { left: x, top: y, right: x + w - 1, bottom: y + h - 1 };
    }

    return { width, height, pixels, draw, encode, apply };
  }

  const api = { colors, colorIndex, palette, nearest, white, transparent, minWidth, maxWidth, empty, include, create };
  if (typeof module !== 'undefined') module.exports = api;
  else root.DrawingPixels = api;
})(globalThis);
