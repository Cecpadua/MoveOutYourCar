'use strict';
const http=require('node:http');
const {randomBytes,timingSafeEqual}=require('node:crypto');
const {promises:fs}=require('node:fs');
const {join}=require('node:path');
const {isIPv4}=require('node:net');
const {networkInterfaces}=require('node:os');
const {invalid}=require('./projection');
const assets={'/':['index.html','text/html; charset=utf-8'],'/style.css':['style.css','text/css; charset=utf-8'],'/app.js':['app.js','text/javascript; charset=utf-8']};
function isLan(ip) {return isIPv4(ip)&&/^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(ip);}
function addresses() {
  const found=new Map();
  for(const [label,items] of Object.entries(networkInterfaces())) for(const e of items??[]) {
    if(!e.internal&&isLan(e.address)&&!(/^(utun|tun|tap|tailscale|wg|docker|veth)/i.test(label))) found.set(e.address,{host:e.address,label});
  }
  return [...found.values()];
}
const CSP="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
async function body(req) {
  if(req.headers['content-type']?.split(';')[0].trim()!=='application/json') throw Object.assign(new Error('需要 JSON 请求'),{status:415});
  const buf=[];let len=0;
  if(Number(req.headers['content-length'])>32768) throw Object.assign(new Error('请求过大'),{status:413});
  for await (const part of req) {
    len+=part.length;
    if(len>32768) throw Object.assign(new Error('请求过大'),{status:413});
    buf.push(part);
  }
  try {
    const content=JSON.parse(Buffer.concat(buf).toString('utf8'));
    if(!content||typeof content!=='object'||Array.isArray(content)) throw Error();
    return content;
  } catch {throw invalid('请求 JSON 格式无效');}
}
async function startLan({host,port=18796,action,assetRoot=join(__dirname,'mobile'),allowTestLoopback=false}) {
  if (!(allowTestLoopback&&host==='127.0.0.1') && !addresses().some(a=>a.host===host)) throw invalid('请选择此电脑的局域网地址');
  const files=Object.fromEntries(await Promise.all(Object.entries(assets).map(async([url,[file,type]])=>[url,{data:await fs.readFile(join(assetRoot,file)),type}])));
  const token=randomBytes(16).toString('hex'), secret=Buffer.from(token);
  let authority;
  const openSockets=new Set();
  const server=http.createServer({requestTimeout:7000,headersTimeout:5000,connectionsCheckingInterval:1000,maxHeaderSize:8192},async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',CSP);
    const json=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
    try {
      if(req.headers.host!==authority || (req.headers.origin&&req.headers.origin!=='http://'+authority)) return json(403,{error:'来源不受信任'});
      const validPeer=isLan(req.socket.remoteAddress)||(allowTestLoopback&&req.socket.remoteAddress==='127.0.0.1');
      if(!validPeer) return json(403,{error:'仅支持局域网'});
      if(req.headers['sec-fetch-site']==='cross-site') return json(403,{error:'来源不受信任'});
      if(req.method==='GET' && req.url==='/favicon.ico') {res.writeHead(204);return res.end();}
      if(req.method==='GET' && Object.hasOwn(files,req.url)) {
        const f=files[req.url];res.writeHead(200,{'Content-Type':f.type});return res.end(f.data);
      }
      const api={'/api/state':'GET','/api/show':'POST','/api/settings':'POST','/api/stop':'POST'};
      if(!Object.hasOwn(api,req.url)) return json(404,{error:'找不到该页面'});
      if(req.method!==api[req.url]) return json(405,{error:'不支持的请求方式'});
      const v=req.headers.authorization;
      if(typeof v!=='string'||!/^Bearer [0-9a-f]{32}$/.test(v)||!timingSafeEqual(secret,Buffer.from(v.slice(7)))) return json(401,{error:'配对码无效或已过期'});
      if(req.method==='POST' && req.headers.origin!=='http://'+authority) return json(403,{error:'需要从同一控制页发起操作'});
      const input=req.method==='POST'?await body(req):undefined;
      return json(200,await action(req.url,input));
    } catch (e) {
      if(!res.destroyed&&!res.headersSent) json(e.status??500,{error:e.status?e.message:'操作失败，请检查投影电脑'});
    }
  });
  server.maxConnections=32;
  server.on('connection',s=>{openSockets.add(s);s.on('close',()=>openSockets.delete(s));});
  await new Promise((ok,no)=>{
    server.once('error',no);
    server.listen(port,host,()=>{server.removeListener('error',no);authority=host+':'+server.address().port;ok();});
  });
  return {host,url:'http://'+authority+'/',token,close:()=>new Promise(ok=>{server.close(()=>ok());for(const s of openSockets)s.destroy();})};
}
module.exports={addresses,isLan,startLan};
