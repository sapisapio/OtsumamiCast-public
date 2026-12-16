// 個人スタンプも共有キャンバスも透明から始まり、消しゴムで透明に戻せる。
(function(root){
  const { colors, minWidth, maxWidth } = DrawingPixels;
  function line(canvas,s){
    if(!s||!colors.includes(s.color)||(!Number.isInteger(s.width)||s.width<minWidth||s.width>maxWidth)||!Array.isArray(s.points)||s.points.length>32)return;
    const ctx=canvas.getContext('2d');ctx.save();ctx.globalCompositeOperation=s.tool==='eraser'?'destination-out':'source-over';
    ctx.strokeStyle=s.color;ctx.fillStyle=s.color;ctx.lineWidth=s.width;ctx.lineCap='round';ctx.lineJoin='round';
    if(s.points.length===1){ctx.beginPath();ctx.arc(...s.points[0],s.width/2,0,Math.PI*2);ctx.fill();}
    else if(s.points.length){ctx.beginPath();ctx.moveTo(...s.points[0]);for(const p of s.points.slice(1))ctx.lineTo(...p);ctx.stroke();}ctx.restore();
  }
  function fillMask(canvas,point){
    const w=canvas.width,h=canvas.height,n=w*h,d=canvas.getContext('2d').getImageData(0,0,w,h).data;
    const start=Math.min(h-1,point[1])*w+Math.min(w-1,point[0]),base=Array.from(d.slice(start*4,start*4+4));
    const mask=new Uint8Array(Math.ceil(n/8)),seen=new Uint8Array(n),stack=new Int32Array(n);let top=0;stack[top++]=start;seen[start]=1;
    const matches=i=>base.every((v,k)=>Math.abs(d[i*4+k]-v)<=24);
    while(top){const i=stack[--top];if(!matches(i))continue;mask[i>>3]|=1<<(i&7);
      const x=i%w;for(const j of [x?i-1:-1,x<w-1?i+1:-1,i-w,i+w])if(j>=0&&j<n&&!seen[j]){seen[j]=1;stack[top++]=j;}
    }return mask;
  }
  function fill(canvas,mask,color){const ctx=canvas.getContext('2d'),im=ctx.getImageData(0,0,canvas.width,canvas.height),d=im.data;
    const rgb=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16));for(let i=0;i<canvas.width*canvas.height;i++)if(mask[i>>3]&(1<<(i&7))){d[i*4]=rgb[0];d[i*4+1]=rgb[1];d[i*4+2]=rgb[2];d[i*4+3]=255;}ctx.putImageData(im,0,0);
  }
  function create(canvas){
    let entries=[],removed=new Set();
    function blank(){canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);}
    function apply(e){if(e.stroke.tool==='fill')fill(canvas,e.mask,e.stroke.color);else line(canvas,e.stroke);}
    function append(stroke){
      if(stroke.tool==='undo'){removed.add(stroke.group);blank();for(const e of entries)if(!removed.has(e.stroke.group))apply(e);return;}
      // 塗った領域は固定。後で別の人がUndoしても、ほかの人のバケツ塗りは広がらない。
      const entry={stroke,mask:stroke.tool==='fill'?fillMask(canvas,stroke.points[0]):null};entries.push(entry);apply(entry);
    }
    function reset(strokes=[]){entries=[];removed=new Set();blank();for(const s of strokes)append(s);}
    // スポイト：触れた所に最も近い共有できる色を返す（線の縁は背景と混ざるため）。透明な所は null。
    function pick(x,y){
      const [r,g,b,a]=canvas.getContext('2d').getImageData(Math.min(canvas.width-1,x),Math.min(canvas.height-1,y),1,1).data;
      if(a<128)return null;
      return DrawingPixels.nearest('#'+[r,g,b].map(v=>v.toString(16).padStart(2,'0')).join(''));
    }
    reset();return {append,reset,pick};
  }
  function paint(canvas,strokes){create(canvas).reset(Array.isArray(strokes)?strokes:[]);}
  function createShared(canvas, cover) {
    const lower = DrawingPixels.create(canvas.width, canvas.height);
    const upper = DrawingPixels.create(canvas.width, canvas.height, DrawingPixels.transparent);
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(canvas.width, canvas.height);
    const coverCtx = cover?.getContext('2d');
    const coverImage = coverCtx?.createImageData(canvas.width, canvas.height);
    const clear = [0, 0, 0];
    const rgb = DrawingPixels.colors.map(color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)));
    function render({ left, top, right, bottom }) {
      if (right < 0) return;
      for (let y = top; y <= bottom; y++) {
        for (let x = left; x <= right; x++) {
          const index = y * canvas.width + x;
          const topPixel = upper.pixels[index];
          const pixel = topPixel === DrawingPixels.transparent ? lower.pixels[index] : topPixel;
          const [red, green, blue] = rgb[pixel] ?? clear;
          image.data[index * 4] = red;
          image.data[index * 4 + 1] = green;
          image.data[index * 4 + 2] = blue;
          image.data[index * 4 + 3] = pixel === DrawingPixels.transparent ? 0 : 255;
          if (coverImage) {
            coverImage.data[index * 4] = red;
            coverImage.data[index * 4 + 1] = green;
            coverImage.data[index * 4 + 2] = blue;
            coverImage.data[index * 4 + 3] = topPixel === DrawingPixels.transparent ? 0 : 255;
          }
        }
      }
      ctx.putImageData(image, 0, 0, left, top, right - left + 1, bottom - top + 1);
      coverCtx?.putImageData(coverImage, 0, 0, left, top, right - left + 1, bottom - top + 1);
    }
    // 塗りつぶしの範囲はサーバーと同じく、前面と背面を重ねた見た目で決める。
    const composite = index => upper.pixels[index] === DrawingPixels.transparent ? lower.pixels[index] : upper.pixels[index];
    function reset(patch, upperPatch) {
      lower.pixels.fill(DrawingPixels.transparent);
      upper.pixels.fill(DrawingPixels.transparent);
      lower.apply(patch);
      upper.apply(upperPatch);
      render({ left:0, top:0, right:canvas.width - 1, bottom:canvas.height - 1 });
    }
    function receive(event) {
      const layer = (event.layer ?? event.stroke?.layer) === 2 ? upper : lower;
      render(event.kind === 'stroke' ? layer.draw(event.stroke, null, composite) : layer.apply(event.patch));
    }
    reset();
    // スポイト：前面と背面を重ねた見た目の色を返す。透明な所は null。
    function pick(x, y) {
      const pixel = composite(Math.min(canvas.height - 1, y) * canvas.width + Math.min(canvas.width - 1, x));
      return DrawingPixels.colors[pixel] ?? null;
    }
    return { reset, receive, pick };
  }
  root.DrawingBoard={line,paint,create,createShared,colors};
})(globalThis);
