const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const imageStore = require('./image-store');
const { atomicWriteBuffer } = require('./json-store');
const generated = /^vcast-expression-[a-f0-9]{64}\.(png|gif|webp|jpg)$/;

async function readImage(src, server, allowed) {
  if(imageStore.isImageDataUrl(src)) {
    const parsed=imageStore.parseDataUrl(src);
    if(!parsed) throw Error('画像データが不正です');
    return Buffer.from(parsed.data,'base64');
  }
  if(typeof src!=='string' || (allowed && !allowed.has(src))) throw Error('登録されていない表情画像です');
  const url=new URL(src,'http://local');
  if(url.origin!=='http://local') throw Error('画像はファイルから登録してください');
  const pathname=decodeURIComponent(url.pathname);
  const isImage=pathname.startsWith('/images/'), isStamp=pathname.startsWith('/stamps/');
  if(!isImage && !isStamp) throw Error('画像の場所が不正です');
  const dir=path.resolve(isImage?server.IMAGE_DIR:server.STAMP_DIR);
  const file=path.resolve(dir,pathname.slice(8));
  if(!file.startsWith(dir+path.sep)) throw Error('画像の場所が不正です');
  const stat=await fs.stat(file);
  if(stat.size>100*1024*1024) throw Error('画像サイズが上限を超えています');
  return fs.readFile(file);
}
async function metadata(buffer) {
  let meta;
  try {meta=await sharp(buffer,{animated:true,limitInputPixels:16000000}).metadata();}
  catch {throw Error('画像を読み込めません。サイズやファイルの内容を確認してください');}
  const height=meta.pageHeight || meta.height, pages=meta.pages || 1;
  if(!['png','gif','webp','jpeg'].includes(meta.format)) throw Error('PNG・GIF・WebP・JPEGを選択してください');
  if(!meta.width || !height || meta.width>2048 || height>2048 || pages>120 || meta.width*height*pages>16000000) throw Error('表情画像は最大2048px、120コマ、合計1600万画素以内にしてください');
  return {...meta,height,pages};
}
function number(value,min,max,label){const n=Number(value);if(!Number.isFinite(n)||n<min||n>max)throw Error(`${label}の範囲が不正です`);return n;}
async function save(manager,payload,server) {
  const current=manager.getAll(), next={...current,...payload};
  const allowed=new Set(['blink','mouth'].flatMap(kind=>(current[kind]?.frames || []).map(x=>x.src)));
  const pending=[], tracks={};let bytes=0,pixels=0;
  const hasFrames=['blink','mouth'].some(kind=>next[kind]?.frames?.length);
  let base;
  if(hasFrames){base=await metadata(await readImage(next.avatarImage,server));if(base.pages>1)throw Error('瞬き・口パクの通常画像は静止画にしてください');}
  for(const kind of ['blink','mouth']) {
    const input=next[kind] || {},frames=input.frames || [];
    if(!Array.isArray(frames)||frames.length>16)throw Error('各表情は16枚までです');
    tracks[kind]={frames:[]};
    if(kind==='blink') tracks[kind].interval=number(input.interval ?? 4,.5,15,'瞬きの間隔');
    else {
      tracks[kind].duration=number(input.duration ?? .3,.1,1,'口パク1回の長さ');
      if(input.source!==undefined && !['mic','reading'].includes(input.source))throw Error('口パクの入力元が不正です');
      tracks[kind].source=input.source || 'mic';
    }
    for(const item of frames){
      const buffer=await readImage(item?.src,server,allowed);bytes+=buffer.length;
      if(buffer.length>5*1024*1024 || bytes>20*1024*1024)throw Error('表情画像は1枚5MB、全体20MB以内にしてください');
      const meta=await metadata(buffer);
      pixels+=meta.width*meta.height*meta.pages;
      if(pixels>32000000)throw Error('表情全体の画像量が大きすぎます（合計3200万画素まで）');
      if(meta.width!==base.width || meta.height!==base.height)throw Error('通常画像と表情画像の寸法を揃えてください');
      if(meta.pages>1 && frames.length!==1)throw Error('アニメーション画像は各設定に1個だけ指定してください');
      const ext=meta.format==='jpeg'?'jpg':meta.format;
      const filename=`vcast-expression-${crypto.createHash('sha256').update(buffer).digest('hex')}.${ext}`;
      pending.push({filename,buffer});
      tracks[kind].frames.push({src:`${server.IMAGE_PUBLIC_PATH}/${filename}`,name:String(item.name || '表情画像').slice(0,100),animated:meta.pages>1});
    }
  }
  await fs.mkdir(server.IMAGE_DIR,{recursive:true});
  for(const item of pending) await atomicWriteBuffer(path.join(server.IMAGE_DIR,item.filename),item.buffer);
  if(payload.avatarImage){const stored=await imageStore.maybeStoreImage({value:payload.avatarImage,imageDir:server.IMAGE_DIR,publicBasePath:server.IMAGE_PUBLIC_PATH,baseName:'vcast-avatar',maxBytes:100*1024*1024});payload={...payload,avatarImage:stored.value};}
  await manager.update({...payload,...tracks});
  // この機能で作った画像だけを、設定保存に成功してから整理する。
  const used=new Set(pending.map(x=>x.filename));
  for(const name of await fs.readdir(server.IMAGE_DIR))if(generated.test(name)&&!used.has(name))await fs.unlink(path.join(server.IMAGE_DIR,name)).catch(()=>{});
  return manager.getAll();
}
function update(manager,payload,server){
  const work=(manager._expressionQueue || Promise.resolve()).catch(()=>{}).then(()=>save(manager,payload,server));
  manager._expressionQueue=work;return work;
}
module.exports={update};
