// 初めの重み（サーバーの COLORS と同じ）
const DEFAULT_WEIGHTS={white:50,blue:25,yellow:12,green:8,red:4,rainbow:1};

export async function initReplyLottery(){
  const panel=document.getElementById('replyLotteryHost'),api=window.electronAPI?.replyLottery;if(!panel||!api)return;
  await import('../reply-lottery-view.js');panel.hidden=false;
  const check=document.getElementById('replyLotteryAllowed'),status=document.getElementById('replyLotteryStatus'),view=ReplyLotteryView.create(document.getElementById('replyLotteryPreview'));
  let revision=0;
  function render(event){const state=event.state;check.checked=!!state.allowed;status.textContent=!state.allowed?'停止中':!state.enabled?'ホスト開始待ち':'新着レスごとに抽選中（過去レスは対象外）';view.render(event);}
  const off=api.onChanged(event=>{revision++;render(event);});
  check.addEventListener('change',async()=>{check.disabled=true;try{render({kind:'state',state:await api.allow(check.checked)});}catch(error){check.checked=!check.checked;status.textContent=error.message;}finally{check.disabled=false;}});
  window.addEventListener('pagehide',()=>{off();view.destroy();},{once:true});
  initWeights(api).catch(error=>console.error('ガラガラの確率を読めませんでした',error));
  const seen=revision;const state=await api.getState();if(seen===revision)render({kind:'state',state});
}

// 色ごとの重みの欄。数字を変えると割合（％）を出し直し、「確率を保存」で保存する
async function initWeights(api){
  const grid=document.getElementById('replyLotteryWeights'),save=document.getElementById('replyLotteryWeightsSave'),reset=document.getElementById('replyLotteryWeightsReset'),note=document.getElementById('replyLotteryWeightsStatus');
  if(!grid||!api.getWeights)return;
  const inputs={},percents={};
  for(const [id,[name,color]] of Object.entries(ReplyLotteryView.palette)){
    const row=document.createElement('label');row.className='lottery-weight';
    const dot=document.createElement('span');dot.className='lottery-dot';dot.style.background=color;
    const label=document.createElement('span');label.textContent=name;
    const input=document.createElement('input');input.type='number';input.min='0';input.max='10000';input.step='1';
    const percent=document.createElement('span');percent.className='lottery-weight-percent';
    row.append(dot,label,input,percent);grid.append(row);inputs[id]=input;percents[id]=percent;
    input.addEventListener('input',update);
  }
  function read(){const out={};for(const [id,input] of Object.entries(inputs)){const n=Number(input.value);if(input.value.trim()===''||!Number.isInteger(n)||n<0||n>10000)return null;out[id]=n;}return out;}
  function update(){
    const weights=read(),total=weights?Object.values(weights).reduce((a,b)=>a+b,0):0;
    for(const [id,el] of Object.entries(percents))el.textContent=weights&&total?`${Math.round(weights[id]/total*1000)/10}％`:'';
    save.disabled=!weights||!total;note.textContent=!weights?'0〜10000の整数を入れてください':!total?'合計が0では抽選できません':'';
  }
  function fill(weights){for(const [id,input] of Object.entries(inputs))input.value=String(weights[id]??0);update();}
  save.addEventListener('click',async()=>{const weights=read();if(!weights)return;save.disabled=true;try{fill(await api.setWeights(weights));note.textContent='保存しました';}catch(error){note.textContent=error.message;update();}});
  reset.addEventListener('click',()=>{fill(DEFAULT_WEIGHTS);note.textContent='「確率を保存」で反映します';});
  fill(await api.getWeights());
}
