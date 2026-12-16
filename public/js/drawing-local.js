// お絵かきスタンプ：描いている間はこのブラウザの中だけで完結する（通信しない・線の数の上限なし）。
// 色は自由、線はなめらか（アンチエイリアス）。戻す・進むは絵の写しで行う。送るのは完成した画像だけ。
window.DrawingLocal = (function () {
  const HISTORY = 30;      // 戻せる回数（1回あたり 512×512×4 バイトの写し）
  const TOLERANCE = 48;    // バケツが同じ色とみなす差（線の縁のにじみを含める）

  function create({ canvas, toolbar: container, statusbar, cursor, notice, onChange = () => {} }) {
    const ctx = canvas.getContext('2d', { willReadFrequently:true });
    const width = canvas.width, height = canvas.height;
    const surface = canvas.parentElement;
    const undoStack = [], redoStack = [];
    let active = null, hover = null, where = '-', content = false;
    const bar = document.createElement('span');
    statusbar.append(bar);

    let toolbar = null;
    toolbar = DrawingToolbar.create(container, { exact:true,
      onChange:state => { showStatus(state); showCursor(hover); },
      onUndo:undo, onRedo:redo });

    function showStatus(state) {
      if (!toolbar) return;
      const size = state.sizes[state.tool === 'eraser' ? 'eraser' : 'pen'];
      bar.textContent = `位置 ${where}　道具 ${toolbar.toolName()}　太さ ${['pen', 'eraser'].includes(state.tool) ? size + ' px' : '-'}`;
    }
    function showCursor(event) {
      if (!toolbar) return;
      const brush = active?.brush ?? toolbar.brush();
      const rect = canvas.getBoundingClientRect();
      const inside = !!event && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
      const visible = inside && event.pointerType !== 'touch' && ['pen', 'eraser'].includes(brush.tool);
      surface.classList.toggle('has-brush-cursor', visible);
      surface.classList.toggle('is-picking', inside && !visible);
      cursor.hidden = !visible;
      if (!visible) return;
      cursor.dataset.tool = brush.tool;
      cursor.style.left = (event.clientX - rect.left) + 'px';
      cursor.style.top = (event.clientY - rect.top) + 'px';
      cursor.style.width = (brush.width * rect.width / width) + 'px';
      cursor.style.height = (brush.width * rect.height / height) + 'px';
    }

    const snapshot = () => ctx.getImageData(0, 0, width, height);
    function isBlank() {
      const data = snapshot().data;
      for (let i = 3; i < data.length; i += 4) if (data[i]) return false;
      return true;
    }
    function changed() {
      content = !isBlank();
      toolbar.setSteps(undoStack.length > 0, redoStack.length > 0);
      onChange();
    }
    function record() {
      undoStack.push(snapshot());
      if (undoStack.length > HISTORY) undoStack.shift();
      redoStack.length = 0;
    }
    function undo() {
      if (active || !undoStack.length) return;
      redoStack.push(snapshot());
      ctx.putImageData(undoStack.pop(), 0, 0);
      changed();
    }
    function redo() {
      if (active || !redoStack.length) return;
      undoStack.push(snapshot());
      ctx.putImageData(redoStack.pop(), 0, 0);
      changed();
    }
    function clear() {
      if (active || !content) return;
      record();
      ctx.clearRect(0, 0, width, height);
      changed();
    }

    function position(event) {
      const rect = canvas.getBoundingClientRect();
      return [
        Math.max(0, Math.min(width, (event.clientX - rect.left) * width / rect.width)),
        Math.max(0, Math.min(height, (event.clientY - rect.top) * height / rect.height))
      ];
    }
    function paint(brush, draw) {
      ctx.save();
      ctx.globalCompositeOperation = brush.tool === 'eraser' ? 'destination-out' : 'source-over';
      ctx.strokeStyle = ctx.fillStyle = brush.color;
      ctx.lineWidth = brush.width;
      ctx.lineCap = ctx.lineJoin = 'round';
      draw();
      ctx.restore();
    }
    const middle = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    // 点と点の中間を結ぶ曲線で描き、速く動かしても角ばらないようにする。
    function extend(point) {
      const { brush, points } = active;
      const last = points.at(-1);
      if (Math.hypot(point[0] - last[0], point[1] - last[1]) < 0.75) return;
      points.push(point);
      const n = points.length;
      const from = n > 2 ? middle(points[n - 3], points[n - 2]) : points[0];
      const to = middle(points[n - 2], points[n - 1]);
      paint(brush, () => {
        ctx.beginPath();
        ctx.moveTo(...from);
        ctx.quadraticCurveTo(...points[n - 2], ...to);
        ctx.stroke();
      });
    }

    function hex(r, g, b) { return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join(''); }
    function fill(point, color) {
      const image = snapshot(), data = image.data;
      const x = Math.min(width - 1, Math.floor(point[0])), y = Math.min(height - 1, Math.floor(point[1]));
      const start = (y * width + x) * 4;
      const base = [data[start], data[start + 1], data[start + 2], data[start + 3]];
      const rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
      if (base[3] === 255 && base[0] === rgb[0] && base[1] === rgb[1] && base[2] === rgb[2]) return false;
      const near = i => Math.abs(data[i + 3] - base[3]) <= TOLERANCE && (base[3] === 0 && data[i + 3] <= TOLERANCE ||
        Math.abs(data[i] - base[0]) <= TOLERANCE && Math.abs(data[i + 1] - base[1]) <= TOLERANCE && Math.abs(data[i + 2] - base[2]) <= TOLERANCE);
      const seen = new Uint8Array(width * height), stack = new Int32Array(width * height);
      let top = 0;
      stack[top++] = y * width + x;
      seen[y * width + x] = 1;
      while (top) {
        const index = stack[--top], offset = index * 4;
        if (!near(offset)) continue;
        data[offset] = rgb[0]; data[offset + 1] = rgb[1]; data[offset + 2] = rgb[2]; data[offset + 3] = 255;
        const column = index % width;
        for (const next of [column ? index - 1 : -1, column < width - 1 ? index + 1 : -1, index - width, index + width]) {
          if (next >= 0 && next < seen.length && !seen[next]) { seen[next] = 1; stack[top++] = next; }
        }
      }
      ctx.putImageData(image, 0, 0);
      return true;
    }
    function pick(point, slot) {
      const x = Math.min(width - 1, Math.floor(point[0])), y = Math.min(height - 1, Math.floor(point[1]));
      const [r, g, b, a] = ctx.getImageData(x, y, 1, 1).data;
      if (a < 128) { notice.textContent = '透明な所の色は拾えません。'; return; }
      toolbar.setColor(slot, hex(r, g, b));
      if (toolbar.state.tool === 'eyedropper') toolbar.returnFromPicker();
    }

    canvas.addEventListener('contextmenu', event => event.preventDefault());
    canvas.addEventListener('pointerenter', event => { hover = event; showCursor(event); });
    canvas.addEventListener('pointerleave', () => { hover = null; where = '-'; showCursor(null); showStatus(toolbar.state); });
    canvas.addEventListener('pointerdown', event => {
      if (active || (event.button !== 0 && event.button !== 2)) return;
      event.preventDefault();
      const slot = event.button === 2 ? 1 : 0, point = position(event);
      if (toolbar.state.tool === 'eyedropper' || event.altKey) { pick(point, slot); return; }
      canvas.focus({ preventScroll:true });
      const brush = toolbar.brush(slot);
      record();
      if (brush.tool === 'fill') {
        if (!fill(point, brush.color)) undoStack.pop();
        changed();
        return;
      }
      active = { id:event.pointerId, brush, points:[point] };
      try { canvas.setPointerCapture(event.pointerId); } catch {}
      paint(brush, () => { ctx.beginPath(); ctx.arc(...point, brush.width / 2, 0, Math.PI * 2); ctx.fill(); });
    });
    canvas.addEventListener('pointermove', event => {
      hover = event;
      showCursor(event);
      const [x, y] = position(event);
      where = `${Math.round(x)}, ${Math.round(y)}`;
      showStatus(toolbar.state);
      if (!active || event.pointerId !== active.id) return;
      event.preventDefault();
      const events = event.getCoalescedEvents?.();
      for (const each of events?.length ? events : [event]) extend(position(each));
    });
    function finish(event) {
      if (!active || event.pointerId !== active.id) return;
      if (event.type === 'pointerup') extend(position(event));
      const { brush, points } = active;
      // 最後の区間（中間点から終点まで）を描き足す。
      if (points.length > 1) paint(brush, () => { ctx.beginPath(); ctx.moveTo(...middle(points.at(-2), points.at(-1))); ctx.lineTo(...points.at(-1)); ctx.stroke(); });
      active = null;
      changed();
      showCursor(hover);
    }
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(name, finish);

    // 送る画像。PNGが大きすぎる時は、透明を保てるWebPで画質を下げて収める。
    function toImage(limit) {
      const png = canvas.toDataURL('image/png');
      if (png.length <= limit) return png;
      for (const quality of [0.95, 0.9, 0.8, 0.7, 0.6]) {
        const webp = canvas.toDataURL('image/webp', quality);
        if (webp.startsWith('data:image/webp') && webp.length <= limit) return webp;
      }
      return null;
    }

    toolbar.refresh();
    changed();
    return { toolbar, clear, toImage, hasContent:() => content, busy:() => !!active };
  }
  return { create };
})();
