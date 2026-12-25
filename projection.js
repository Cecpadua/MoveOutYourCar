'use strict';

const positions = /^(top|center|bottom)\|(left|center|right)$/;
const fonts = ['Arial', 'system-ui', 'sans-serif', 'serif', 'monospace', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC'];
const defaults = {displayId:null, position:'top|center', backgroundColor:'#ffdf4a', color:'#16181e', fontSize:48, fontFamily:'Arial', interval:3000, carList:[]};
const invalid = text => Object.assign(new Error(text), {status:400});
const bounded = (x, min, max) => Number.isInteger(x) && x >= min && x <= max;
const plain = x => x && typeof x === 'object' && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
function shortText(x, label, max) {
  if (typeof x !== 'string' || /[\x00-\x1f\x7f]/.test(x) || [...x.trim()].length > max) throw invalid(label+'格式不正确');
  return x.trim();
}
function normalize(patch, existing, displays) {
  if (!plain(patch)) throw invalid('参数格式不正确');
  for (const k of Object.keys(patch)) if (!Object.hasOwn(defaults,k)) throw invalid('不支持的参数：'+k);
  const x = {...existing,...patch};
  if (x.displayId == null) x.displayId = displays[0]?.id ?? null;
  if (!Number.isInteger(x.displayId) || !displays.some(d=>d.id===x.displayId)) throw invalid('找不到所选显示器，请重新选择');
  if (typeof x.position!=='string' || !positions.test(x.position)) throw invalid('投放位置无效');
  for (const k of ['backgroundColor','color']) if (typeof x[k]!=='string'||!/^#[0-9a-f]{6}$/i.test(x[k])) throw invalid('颜色格式不正确');
  if (!bounded(x.fontSize,16,160)) throw invalid('字号须为 16–160');
  if (!fonts.includes(x.fontFamily)) throw invalid('字体不受支持');
  if (!bounded(x.interval,1000,30000)) throw invalid('轮播间隔须为 1–30 秒');
  if (!Array.isArray(x.carList) || x.carList.length>30) throw invalid('最多可投放 30 辆车');
  const seen=new Set();
  x.carList=x.carList.map(c=>{
    if(!plain(c)) throw invalid('车辆格式不正确');
    const license=shortText(c.license,'车牌',18).toUpperCase();
    if (!license || !/^[\p{L}\p{N} -]+$/u.test(license) || !/[\p{L}\p{N}]/u.test(license)) throw invalid('请输入有效车牌');
    const key=license.replace(/[ -]/g,'');
    if(seen.has(key)) throw invalid('车牌重复：'+license);
    seen.add(key);
    return {license,brand:shortText(c.brand??'','品牌',24),model:shortText(c.model??'','型号',24),color:shortText(c.color??'','颜色',16)};
  });
  return x;
}
function bannerBounds(area, size, position, margin=12) {
  const [v,h]=position.split('|');
  const fit=(len,want)=>{
    const pad=Math.min(margin,Math.floor(Math.max(0,len-1)/2));
    return {pad,dim:Math.min(Math.max(1,Math.ceil(want)),Math.max(1,len-2*pad))};
  };
  const w=fit(area.width,size.width),z=fit(area.height,size.height);
  const align=(n,d,p,side)=>side==='center'?Math.round((n-d)/2):side==='left'||side==='top'?p:n-d-p;
  return {x:area.x+align(area.width,w.dim,w.pad,h),y:area.y+align(area.height,z.dim,z.pad,v),width:w.dim,height:z.dim};
}
function createProjection(displays, clock=Date.now) {
  let options={...defaults},active=false,startedAt=null;
  const state=()=>{
    const now=displays();
    return {active,options:{...options,displayId:now.some(d=>d.id===options.displayId)?options.displayId:(now[0]?.id??null)},displays:now,startedAt,serverTime:clock()};
  };
  function action(path,body) {
    if(path==='/api/state') return state();
    if(path==='/api/stop') {active=false;startedAt=null;return state();}
    if(path!=='/api/show' && path!=='/api/settings') throw Object.assign(new Error('找不到该操作'),{status:404});
    if(path==='/api/settings' && (!plain(body)||Object.hasOwn(body,'carList'))) throw invalid('外观调整不能修改车辆队列');
    const next=normalize(body,state().options,displays());
    if(path==='/api/show' && next.carList.length===0) throw invalid('请先添加一辆车');
    if (path==='/api/show'||(active&&next.interval!==options.interval)) startedAt=clock();
    options=next;
    if(path==='/api/show') active=true;
    return state();
  }
  return {state,action,reset:()=>{options={...defaults};active=false;startedAt=null;}};
}
module.exports={bannerBounds,createProjection,normalize,defaults,invalid};
