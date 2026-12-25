'use strict';

const { app, BrowserWindow, ipcMain, screen, clipboard }=require('electron');
const {join}=require('node:path');
const {createProjection,bannerBounds}=require('./projection');
const {addresses,startLan}=require('./lan');

const smoke=process.argv.includes('--projection-smoke');
if(smoke) app.setPath('userData',require('node:fs').mkdtempSync(join(app.getPath('temp'),'moveout-smoke-')));
if (!smoke && (require('electron-squirrel-startup') || !app.requestSingleInstanceLock())) app.quit();
else app.whenReady().then(setup).catch(err=>{console.error(err.message);app.exit(1);});

let desk,banner,lan;
let keepAbove;
const list=()=>[...screen.getAllDisplays()].sort((a,b)=>Number(b.id===screen.getPrimaryDisplay().id)-Number(a.id===screen.getPrimaryDisplay().id)).map((d,i)=>({id:d.id,label:d.label||('显示器 '+(i+1)),width:d.workArea.width,height:d.workArea.height}));
const projection=createProjection(list);
let chain=Promise.resolve(), lanChain=Promise.resolve(), renderRevision=0;
function serial(work){const current=chain.then(work);chain=current.catch(()=>{});return current;}
function secure(w) {
  w.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  w.webContents.on('will-navigate',e=>e.preventDefault());
  w.webContents.on('will-attach-webview',e=>e.preventDefault());
  w.webContents.session.setPermissionRequestHandler((_wc,_p,answer)=>answer(false));
}
function webPreferences(file){return {preload:join(__dirname,file),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false};}
const isSender=(e,w)=>w&&!w.isDestroyed()&&e.sender===w.webContents&&e.senderFrame===w.webContents.mainFrame;
function closeBanner() {
  const b=banner;
  clearInterval(keepAbove);keepAbove=null;
  banner=null;
  renderRevision++;
  if(b&&!b.isDestroyed()) b.close();
}
async function render(s){
  if(!s.active){closeBanner();return;}
  const d=screen.getAllDisplays().find(x=>x.id===s.options.displayId);
  if(!d) throw new Error('投影显示器已断开');
  const firstBounds=bannerBounds(d.workArea,{width:250,height:90},s.options.position);
  if(!banner||banner.isDestroyed()){
    const b=new BrowserWindow({...firstBounds,show:false,frame:false,transparent:true,alwaysOnTop:true,skipTaskbar:true,resizable:false,hasShadow:false,webPreferences:webPreferences('banner-preload.js')});
    secure(b); banner=b;
    b.setAlwaysOnTop(true,'screen-saver');
    if(process.platform==='darwin') b.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true});
    if(process.platform==='win32') {
      keepAbove=setInterval(()=>{
        if(b===banner&&!b.isDestroyed()&&b.isVisible()) b.moveTop();
      },1000);
      keepAbove.unref();
    }
    b.on('closed',()=>{
      if(b===banner){clearInterval(keepAbove);keepAbove=null;banner=null;renderRevision++;projection.action('/api/stop');if(desk&&!desk.isDestroyed())desk.webContents.send('control-state-changed');}
    });
    try { await b.loadFile(join(__dirname,'banner.html')); } catch(e){if(!b.isDestroyed()) b.destroy();throw e;}
  }
  if (!banner||banner.isDestroyed()) throw new Error('投影窗口已关闭，请重试');
  banner.webContents.send('banner-render',{...s,revision:++renderRevision,maxWidth:Math.max(1,d.workArea.width-24)});
}
async function action(path,body) {
  if(path==='/api/state') return projection.state();
  return serial(async()=>{
    const s=projection.action(path,body);
    try {await render(s);if(desk&&!desk.isDestroyed())desk.webContents.send('control-state-changed');} catch(e){projection.action('/api/stop');closeBanner();throw Object.assign(e,{status:409});}
    return s;
  });
}
function lanState(){return {enabled:!!lan,addresses:addresses(),...(lan?{host:lan.host,url:lan.url,token:lan.token}:{})};}
async function lanChange(value){
  if(value===undefined) return lanState();
  if(!value||(!addresses().some(a=>a.host===value.host)&&value.host!==null)) throw new Error('请选择本机局域网地址');
  if(lan?.host===value.host) return lanState();
  if(lan){const prev=lan;lan=null;await prev.close();}
  if(value.host!==null){
    try {lan=await startLan({host:value.host,action});}
    catch(e){if(e.code==='EADDRINUSE') throw new Error('端口 18796 已被占用，请关闭占用它的应用');throw e;}
  }
  return lanState();
}
async function setup(){
  desk=new BrowserWindow({width:1140,height:840,minWidth:375,minHeight:560,title:'挪车投影',autoHideMenuBar:true,webPreferences:webPreferences('preload.js')});
  secure(desk);
  ipcMain.handle('control-request',(e,path,body)=>{
    if(!isSender(e,desk)) throw new Error('无权控制');
    return action(path,body);
  });
  ipcMain.handle('lan-control',(e,value)=>{
    if(!isSender(e,desk)) throw new Error('无权控制');
    const next=lanChain.then(()=>lanChange(value));lanChain=next.catch(()=>{});return next;
  });
  ipcMain.handle('control-copy',(e,text)=>{
    if(!isSender(e,desk)||!lan||text!==lan.url+'#token='+lan.token) throw new Error('链接已失效');
    clipboard.writeText(text);
  });
  ipcMain.on('banner-close',e=>{if(isSender(e,banner)) action('/api/stop').catch(()=>{});});
  ipcMain.on('banner-measure',(e,{width,height,revision}={})=>{
    if(!isSender(e,banner)||revision!==renderRevision||![width,height].every(x=>Number.isFinite(x)&&x>0&&x<20000))return;
    const s=projection.state(),d=screen.getAllDisplays().find(x=>x.id===s.options.displayId);
    if(!s.active||!d)return;
    banner.setBounds(bannerBounds(d.workArea,{width,height},s.options.position));
    if(!banner.isVisible()) banner.showInactive();
  });
  screen.on('display-removed',()=>{if(projection.state().active)action('/api/stop').catch(()=>{});});
  screen.on('display-metrics-changed',()=>serial(()=>render(projection.state())).catch(()=>{}));
  app.on('second-instance',()=>{if(desk&&!desk.isDestroyed()){if(desk.isMinimized())desk.restore();desk.focus();}});
  desk.once('closed',()=>app.quit());
  app.on('before-quit',()=>{if(lan)lan.close().catch(()=>{});closeBanner();});
  if(smoke) desk.webContents.on('console-message',event=>{if(event.level==='error')console.error('Desk console:',event.message);});
  await desk.loadFile(join(__dirname,'mobile','index.html'));
  if(smoke) {
    const assert=require('node:assert/strict');
    const run=(w,js)=>w.webContents.executeJavaScript(js);
    async function until(fn,label) {
      for(let i=0;i<100;i++){if(await fn())return;await new Promise(r=>setTimeout(r,80));}
      const detail=await run(desk,"JSON.stringify({status:document.getElementById('connection-text')?.textContent,message:document.getElementById('message')?.textContent,banner:document.getElementById('banner')?.textContent,desktop:!!window.desktop})");
      throw new Error(label+' '+detail);
    }
    await until(()=>run(desk,"!document.getElementById('console').hidden"),'desktop must render initial state');
    const snapshot=await run(desk,"window.desktop.request('/api/state')");
    assert.equal(snapshot.active,false);
    const opts={...snapshot.options,carList:[{license:'DEMO 01',brand:'测试'}]};
    await run(desk,`window.desktop.request('/api/show',${JSON.stringify(opts)})`);
    await until(()=>banner?.isVisible(),'projection must render and show');
    assert.equal(banner.isAlwaysOnTop(),true);
    assert.match(await run(banner,"document.getElementById('car-text').textContent"),/DEMO 01/);
    const network=await startLan({host:'127.0.0.1',port:0,allowTestLoopback:true,action});
    const phone=new BrowserWindow({width:390,height:844,show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
    secure(phone);
    try {
      await phone.loadURL(network.url+'#token='+network.token);
      await until(()=>run(phone,"!document.getElementById('console').hidden && document.getElementById('banner').textContent.includes('DEMO 01')"),'phone must pair and show live preview');
      assert.equal(await run(phone,'location.hash'),'');
      await run(phone,`(() => {
        const f=document.getElementById('control-form');
        const el=f.elements.fontSize;el.value=55;el.dispatchEvent(new Event('input',{bubbles:true}));
        document.getElementById('save-settings').click();
      })()`);
      await until(()=>projection.state().options.fontSize===55,'phone appearance update must reach Electron');
      await run(phone,`(() => {
        const el=document.querySelector('#cars [data-field="license"]');
        el.value='DEMO 02';el.dispatchEvent(new Event('input',{bubbles:true}));
        document.getElementById('show').click();
      })()`);
      await until(()=>banner&&run(banner,"document.getElementById('car-text').textContent.includes('DEMO 02')"),'phone publish must update Electron banner');
      await until(()=>run(desk,"document.getElementById('banner').textContent.includes('DEMO 02')"),'desktop preview must follow phone');
      const output=process.env.MOVEOUT_SCREENSHOT_DIR;
      if(output) {
        const fs=require('node:fs');
        fs.mkdirSync(output,{recursive:true});
        fs.writeFileSync(join(output,'MoveOut-desktop-preview.png'),(await desk.webContents.capturePage()).toPNG());
      }
      await run(phone,"document.getElementById('stop').click()");
      await until(()=>banner===null&&!projection.state().active,'phone cancel must close Electron banner');
      console.log('Electron + mobile: pair, preview, publish, adjust, sync and cancel passed');
    } finally {phone.destroy();await network.close();}
    app.quit();
  }
}
