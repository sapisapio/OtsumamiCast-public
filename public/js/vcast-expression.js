// 表情の再生順序。通常画像を0、中間画像から最後の画像を1以降として扱う。
(function(root) {
  class Timeline {
    constructor(config = {}, now = 0, random = Math.random) { this.random = random; this.reset(config, now); }
    reset(config, now) { this.config = config; this.cycle = null; this.nextMouth = now; this.nextBlink = now + this.interval(); this.forced = false; }
    interval() { return (this.config.blink?.interval ?? 4) * 1000 * (.8 + this.random() * .4); }
    tick(now, speaking) {
      const blink = this.config.blink?.frames?.length;
      const mouth = this.config.mouth?.frames?.length;
      if (this.cycle && now - this.cycle.start >= this.cycle.duration) {
        if (this.cycle.kind === 'blink') this.nextBlink = now + this.interval();
        this.cycle = null; this.nextMouth = now + 40;
        return null;
      }
      if (!this.cycle) {
        if (blink && (this.forced || now >= this.nextBlink)) {
          this.cycle = {kind:'blink', start:now, duration:this.config.blink.clipDuration || 200}; this.forced = false;
        } else if (mouth && speaking && now >= this.nextMouth) {
          this.cycle = {kind:'mouth', start:now, duration:(this.config.mouth.duration ?? .3) * 1000};
        }
      }
      if (!this.cycle) return null;
      return {kind:this.cycle.kind, progress:Math.min(.999999, (now-this.cycle.start)/this.cycle.duration)};
    }
    blink() { this.forced = true; }
  }
  function frameIndex(count, progress) {
    const step = Math.min(2 * count, Math.floor(progress * (2 * count + 1)));
    return step <= count ? step : 2 * count - step;
  }
  // GIF等もコマに分解して扱い、開始位置と速度を確実に揃える。
  async function decode(src) {
    let blob;
    if (src.startsWith('data:image/')) {
      const match=/^data:(image\/\w+);base64,(.+)$/i.exec(src);
      if(!match) throw Error('画像データが不正です');
      const bytes=Uint8Array.from(atob(match[2]),c=>c.charCodeAt(0));
      blob=new Blob([bytes],{type:match[1].toLowerCase()});
    } else {
      const response=await fetch(src);
      if(!response.ok) throw Error('画像を読み込めませんでした');
      blob=await response.blob();
    }
    if (!['image/png','image/gif','image/webp','image/jpeg'].includes(blob.type)) throw Error('PNG・GIF・WebP・JPEGを選択してください');
    let decoder;
    const frames = [], durations = [];
    try {
      decoder = new ImageDecoder({data:await blob.arrayBuffer(), type:blob.type});
      await decoder.tracks.ready;
      await decoder.completed;
      const count = decoder.tracks.selectedTrack.frameCount;
      if (count > 120) throw Error('アニメーションは120コマ以内にしてください');
      let pixels = 0;
      for (let i=0;i<count;i++) {
        const {image} = await decoder.decode({frameIndex:i});
        try {
          pixels += image.displayWidth * image.displayHeight;
          if (image.displayWidth > 2048 || image.displayHeight > 2048 || pixels > 16000000) throw Error('表情画像が大きすぎます（最大2048px・合計1600万画素）');
          frames.push(await createImageBitmap(image)); durations.push(Math.max(20, (image.duration || 100000) / 1000));
        } finally { image.close(); }
      }
      return {frames, durations, width:frames[0].width, height:frames[0].height, animated:count>1, close(){frames.forEach(f=>f.close());}};
    } catch(error) { frames.forEach(f=>f.close()); throw error; }
    finally { decoder?.close(); }
  }
  class View {
    constructor(container, onError = () => {}) {
      this.container=container; this.onError=onError; this.generation=0; this.resources=[]; this.speaking=false;
      container.classList.add('vcast-face');
      this.image=document.createElement('img'); this.image.alt='アバター';
      this.canvas=document.createElement('canvas'); this.canvas.hidden=true;
      container.replaceChildren(this.image,this.canvas); this.context=this.canvas.getContext('2d');
    }
    timelineConfig(config) {
      const clip=this.tracks.blink[0];
      return {...config,blink:{...config.blink,clipDuration:clip?.animated ? clip.durations.reduce((a,b)=>a+b,0):200}};
    }
    async configure(config) {
      this.config=config;
      const key=JSON.stringify([config.avatarImage,config.blink?.frames,config.mouth?.frames,config.enabled]);
      const timing=JSON.stringify([config.blink?.interval,config.mouth?.duration]);
      if(this.key===key) {
        if(this.timeline && timing!==this.timing) this.timeline.reset(this.timelineConfig(config),performance.now());
        this.timing=timing;
        return;
      }
      this.timing=timing;
      this.key=key; const generation=++this.generation;
      clearTimeout(this.timer); this.release(); this.canvas.hidden=true; this.image.hidden=false;
      this.image.src=config.avatarImage || ''; this.speaking=false;
      if(config.enabled===false || !config.avatarImage || !(config.blink?.frames?.length || config.mouth?.frames?.length)) return;
      const owned=[]; let pixels=0;
      try {
        const base=await decode(config.avatarImage); owned.push(base);
        if(base.animated) throw Error('瞬き・口パクを使う場合、通常画像は静止画にしてください');
        const tracks={};
        for(const kind of ['blink','mouth']) {
          tracks[kind]=[];
          for(const item of config[kind]?.frames || []) {
            const resource=await decode(item.src); owned.push(resource); tracks[kind].push(resource);
            pixels+=resource.width*resource.height*resource.frames.length;
            if(pixels>32000000) throw Error('表情全体の画像量が大きすぎます（合計3200万画素まで）');
            if(resource.width!==base.width || resource.height!==base.height) throw Error('通常画像と表情画像の寸法を揃えてください');
          }
          if(tracks[kind].some(x=>x.animated) && tracks[kind].length!==1) throw Error('アニメーション画像は、各設定につき1個だけ指定してください');
        }
        if(generation!==this.generation) {owned.forEach(x=>x.close());return;}
        this.resources=owned; this.base=base; this.tracks=tracks;
        this.canvas.width=base.width;this.canvas.height=base.height;
        this.timeline=new Timeline(this.timelineConfig(this.config),performance.now());
        this.image.hidden=true;this.canvas.hidden=false;
        this.loop();
      } catch(error) {
        owned.forEach(x=>x.close());
        if(generation===this.generation) {this.key=null;this.onError(error.message);}
      }
    }
    release(){this.resources.forEach(x=>x.close());this.resources=[];this.timeline=null;}
    stop(){++this.generation;clearTimeout(this.timer);this.release();}
    loop(){
      const state=this.timeline.tick(performance.now(),this.speaking);
      let frame=this.base.frames[0];
      if(state) {
        const track=this.tracks[state.kind];
        if(track[0]?.animated) {
          const clip=track[0], total=clip.durations.reduce((a,b)=>a+b,0); let elapsed=state.progress*total,index=0;
          while(index<clip.frames.length-1 && elapsed>=clip.durations[index]) elapsed-=clip.durations[index++];
          frame=clip.frames[index];
        } else {
          const index=frameIndex(track.length,state.progress);
          if(index) frame=track[index-1].frames[0];
        }
      }
      this.canvas.dataset.expression=state?.kind || 'base';
      this.context.clearRect(0,0,this.canvas.width,this.canvas.height);this.context.drawImage(frame,0,0);
      // 配信用の窓が裏に回った場合も表情の更新を止めない。
      this.timer=setTimeout(()=>this.loop(),1000/60);
    }
    setSpeaking(active){this.speaking=active;}
    blink(){this.timeline?.blink();}
  }
  const api={Timeline,frameIndex,decode,View};
  if(typeof module==='object' && module.exports) module.exports=api; else root.VcastExpression=api;
})(globalThis);
