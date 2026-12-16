const DrawingPixels = require('../public/js/drawing-pixels');
const UNDO_LIMIT = 5;

class SharedDrawing {
  constructor(width, height) {
    this.raster = { width, height, pixels:new Uint8Array(width * height).fill(DrawingPixels.transparent) };
    this.layers = [DrawingPixels.transparent, DrawingPixels.transparent].map(background => ({
      background,
      raster:DrawingPixels.create(width, height, background),
      base:new Float64Array(width * height),
      used:false
    }));
    this.groups = new Map();
    // 戻した操作の線（人ごとに直近5つ）。「進む」でもう一度描く。新しく描くと消える。
    this.redoStacks = new Map();
    this.nextGroup = 0;
    this.freeLayer = null;
  }

  forgetRedo(owner) {
    this.redoStacks.delete(owner);
  }

  start(owner, layer = 1) {
    if (this.groups.size === UNDO_LIMIT) {
      const oldest = this.groups.values().next().value;
      this.commit(oldest);
    }
    const group = { id: ++this.nextGroup, owner, layer, values: this.takeLayer(), bounds: DrawingPixels.empty(), strokes: [] };
    this.groups.set(group.id, group);
    return group;
  }

  takeLayer() {
    const layer = this.freeLayer ?? new Float64Array(this.raster.pixels.length);
    this.freeLayer = null;
    return layer;
  }

  visit(bounds, update) {
    const { width } = this.raster;
    for (let y = bounds.top; y <= bounds.bottom; y++) {
      for (let x = bounds.left; x <= bounds.right; x++) update(y * width + x, x, y);
    }
  }

  release(group) {
    this.groups.delete(group.id);
    if (!this.freeLayer) {
      this.freeLayer = group.values;
      this.visit(group.bounds, index => { this.freeLayer[index] = 0; });
    }
    group.values = null;
    group.owner = null;
    group.strokes = null;
  }

  commit(group) {
    // 同じ場所で筆運びが交差しても、最後に塗られた色を下絵に残す。
    const { base } = this.layers[group.layer - 1];
    this.visit(group.bounds, index => {
      if (group.values[index] > base[index]) base[index] = group.values[index];
    });
    this.release(group);
  }

  compose(index) {
    const top = this.layers[1].raster.pixels[index];
    this.raster.pixels[index] = top === DrawingPixels.transparent ? this.layers[0].raster.pixels[index] : top;
  }

  snapshot() {
    return { patch:this.layers[0].raster.encode(), upper:this.layers[1].used ? this.layers[1].raster.encode() : null };
  }

  stroke(group, stroke, version) {
    const layer = this.layers[group.layer - 1];
    const values = group.values ?? layer.base;
    layer.used = true;
    const bounds = layer.raster.draw(stroke, (index, color) => {
      values[index] = version * 256 + color;
      this.compose(index);
    }, index => this.raster.pixels[index]);
    if (group.values && bounds.right >= 0)
      DrawingPixels.include(group.bounds, bounds.left, bounds.top, bounds.right, bounds.bottom);
    group.strokes?.push({ tool:stroke.tool, color:stroke.color, width:stroke.width, points:stroke.points });
  }

  redo(owner, version) {
    const entry = this.redoStacks.get(owner)?.pop();
    if (!entry) return null;
    const group = this.start(owner, entry.layer);
    for (const stroke of entry.strokes) this.stroke(group, stroke, version);
    const layer = this.layers[group.layer - 1];
    return { group:group.id, layer:group.layer, patch:layer.raster.encode(group.bounds) };
  }

  undo(owner) {
    const group = Array.from(this.groups.values()).findLast(gesture => gesture.owner === owner);
    if (!group) return null;
    const changed = DrawingPixels.empty();
    const layer = this.layers[group.layer - 1];
    this.visit(group.bounds, (index, x, y) => {
      if (!group.values[index]) return;
      let top = layer.base[index];
      for (const other of this.groups.values()) {
        if (other !== group && other.layer === group.layer && other.values[index] > top) top = other.values[index];
      }
      const color = top ? top % 256 : layer.background;
      if (layer.raster.pixels[index] === color) return;
      layer.raster.pixels[index] = color;
      this.compose(index);
      DrawingPixels.include(changed, x, y);
    });
    const stack = this.redoStacks.get(owner) ?? [];
    stack.push({ layer:group.layer, strokes:group.strokes });
    if (stack.length > UNDO_LIMIT) stack.shift();
    this.redoStacks.set(owner, stack);
    this.release(group);
    group.undone = true;
    return { group:group.id, layer:group.layer, patch:layer.raster.encode(changed) };
  }

  disconnect(owner) {
    for (const group of this.groups.values()) if (group.owner === owner) group.owner = null;
    this.forgetRedo(owner);
  }
}

module.exports = { SharedDrawing, UNDO_LIMIT };
