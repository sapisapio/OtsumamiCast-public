// 保存済みの順番から不明・重複項目を除き、新しいタブは末尾へ追加する。
export function normalizeOrder(saved,names){
  let values;try{values=JSON.parse(saved);}catch{values=[];}
  if(!Array.isArray(values))values=[];
  return [...new Set([...values.filter(n=>names.includes(n)),...names])];
}
export function moveOrder(order,source,target,before=true){
  if(source===target||!order.includes(source)||!order.includes(target))return order.slice();
  const result=order.filter(n=>n!==source),index=result.indexOf(target)+(before?0:1);result.splice(index,0,source);return result;
}
export function fitCount(widths,available){
  let used=0,count=0;for(const width of widths){if(used+width>Math.max(0,available-8))break;used+=width;count++;}return count;
}
