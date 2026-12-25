'use strict';
const card=document.getElementById('card'),label=document.getElementById('car-text');
let model=null,last=null;
document.getElementById('close').addEventListener('click',()=>window.banner.close());
function draw(){
  if(!model)return;
  const {options,startedAt,revision}=model;
  const i=Math.floor(Math.max(0,Date.now()-startedAt)/options.interval)%options.carList.length;
  const item=options.carList[i];
  if(!item||last===revision+'-'+i)return;
  last=revision+'-'+i;
  label.textContent=[item.brand,item.model,item.color,item.license,'请挪车'].filter(Boolean).join(' ');
  const {width,height}=card.getBoundingClientRect();
  window.banner.measure({width,height,revision});
}
window.banner.render(value=>{
  model=value;
  card.style.maxWidth=value.maxWidth+'px';
  card.style.color=value.options.color;
  card.style.backgroundColor=value.options.backgroundColor;
  card.style.fontSize=value.options.fontSize+'px';
  card.style.fontFamily=value.options.fontFamily;
  draw();
});
setInterval(draw,100);
