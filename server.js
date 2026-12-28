const express=require('express'),fs=require('fs'),path=require('path'),crypto=require('crypto'),YAML=require('yaml');
const {execFile}=require('child_process');
const FILE=process.env.STACK_FILE||'/stack/compose.yaml',VPN=process.env.VPN_SERVICE||'gluetun',DATA=process.env.DATA_DIR||'/data';
const PASS=process.env.MANAGER_PASSWORD; if(!PASS||PASS.length<8){console.error('Set MANAGER_PASSWORD (8+ characters)');process.exit(1)}
const app=express(),tokens=new Set();app.use(express.json());
const USER=process.env.MANAGER_USERNAME||'admin';
const settings=()=>{try{return JSON.parse(fs.readFileSync(`${DATA}/settings.json`,'utf8'))}catch{return{}}};
const peer=req=>String(req.socket.remoteAddress||'').replace(/^::ffff:/,'');
// Docker's gateway: connections from proxies on the host show up with this address
const gateway=(()=>{try{const h=fs.readFileSync('/proc/net/route','utf8').split('\n').map(l=>l.split('\t')).find(c=>c[1]==='00000000')[2];return h.match(/../g).reverse().map(x=>parseInt(x,16)).join('.')}catch{return''}})();
const isHttps=req=>req.socket.encrypted||(/^(127\.|::1$|172\.(1[6-9]|2\d|3[01])\.)/.test(peer(req))&&req.headers['x-forwarded-proto']==='https');
// Sign-in may be skipped only for a direct connection from a home-network address
function localClient(req){
  if(Object.keys(req.headers).some(k=>/^(x-forwarded|x-real-ip|forwarded|tailscale-|cf-|via)/.test(k)))return false;
  const host=String(req.headers.host||'').replace(/:\d+$/,'');
  if(!/^(\d+\.\d+\.\d+\.\d+|localhost|[\w-]+|[\w-]+\.local)$/.test(host))return false; // blocks DNS rebinding
  const ip=peer(req);return ip!==gateway&&/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}
app.use((req,res,next)=>settings().httpsOnly&&!isHttps(req)?res.status(403).send('HTTPS only. Open this manager through its https:// address.'):next());
// other websites cannot send JSON here without permission, which stops forged requests
app.use('/api',(req,res,next)=>req.method==='GET'||req.is('application/json')!==false&&String(req.headers['content-type']).startsWith('application/json')?next():res.status(415).json({error:'JSON requests only'}));
app.use(express.static(path.join(__dirname,'public')));
const dc=(...a)=>new Promise((ok,no)=>execFile('docker',['compose','-f',FILE,...a],{maxBuffer:4e6,timeout:600000},(e,o,s)=>e?no(new Error((s||e.message).slice(-600))):ok(o)));
const load=()=>YAML.parseDocument(fs.readFileSync(FILE,'utf8'));
const viaVpn=s=>s.network_mode===`service:${VPN}`;
const infra=(n,s)=>n===VPN||JSON.stringify(s.environment||'').includes('GLUETUN_CONTROL_URL');
// "[ip:]host:container[/proto]" or long syntax
const port=p=>{if(typeof p==='object')return{host:+p.published,cont:+p.target,proto:p.protocol||'tcp'};const [m,proto='tcp']=String(p).split('/'),a=m.split(':');return{host:+a.at(-2),cont:+a.at(-1),proto}};
function guess(n,s){
  const e=s.environment||[],env=(Array.isArray(e)?e:Object.entries(e).map(x=>x.join('='))).join('\n'),get=k=>+(env.match(new RegExp(k+'=(\\d+)'))||[])[1];
  const list=[get('WEBUI_PORT'),get('TORRENTING_PORT')];
  for(const [k,v] of [['qbittorrent',8080],['qbittorrent',6881],['chromium',3001],['metube',8081],['firefox',5800]]) if(String(s.image).includes(k))list.push(v);
  return list.filter(Boolean);
}
function owned(n,s,all){
  if(!viaVpn(s))return s.ports||[];
  const saved=s['x-stack-manager']?.ports; if(saved?.length)return saved;
  const g=guess(n,s);return (all[VPN].ports||[]).filter(p=>g.includes(port(p).cont));
}
let busy=false;
async function change(fn){
  if(busy)throw new Error('Another change is still running');busy=true;
  try{
    const old=fs.readFileSync(FILE,'utf8'),doc=load(),js=doc.toJS();
    if(!js.services?.[VPN])throw new Error(`No "${VPN}" service in the stack file`);
    fn(doc,js);
    fs.mkdirSync(DATA,{recursive:true});fs.writeFileSync(`${DATA}/compose-${Date.now()}.yaml`,old,{mode:0o600});
    fs.writeFileSync(FILE,doc.toString({lineWidth:0}));
    try{await dc('config','-q');await dc('up','-d','--remove-orphans')}
    catch(e){fs.writeFileSync(FILE,old);await dc('up','-d','--remove-orphans').catch(()=>{});throw new Error('Change undone. '+e.message)}
  }finally{busy=false}
}
const route=f=>async(req,res)=>{try{res.json(await f(req)||{ok:true})}catch(e){res.status(400).json({error:e.message})}};
app.post('/api/login',async(req,res)=>{
  const h=x=>crypto.createHash('sha256').update(String(x)).digest();
  if(!(crypto.timingSafeEqual(h(req.body.password),h(PASS))&&req.body.username===USER)){await new Promise(r=>setTimeout(r,1500));return res.status(401).json({error:'Wrong username or password'})}
  const t=crypto.randomBytes(32).toString('hex');tokens.add(t);res.setHeader('Set-Cookie',`sm=${t}; HttpOnly; SameSite=Strict; Path=/${isHttps(req)?'; Secure':''}`);res.json({ok:true});
});
// View mode: visitors who are not signed in get links only. Everything else still needs a session.
const VIEW_HOSTS=String(process.env.VIEW_HOSTS||'').toLowerCase().split(/[ ,]+/).filter(Boolean);
function viewAllowed(req){
  if(!settings().viewMode)return false;
  if(req.headers['tailscale-funnel-request']||req.headers['cf-connecting-ip'])return false; // never over Funnel or Cloudflare
  const host=String(req.headers.host||'').toLowerCase().replace(/:\d+$/,''); // known names only, blocks DNS rebinding
  return /^(\d+\.\d+\.\d+\.\d+|\[[0-9a-f:]+\]|[\w-]+|[\w-]+\.local|[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net)$/.test(host)||VIEW_HOSTS.includes(host);
}
// only web links leave the server, without any user name or password written into them
const webUrl=v=>{try{const u=new URL(v);if(!/^https?:$/.test(u.protocol))return'';u.username='';u.password='';return u.href}catch{return''}};
app.get('/api/view',(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if(!viewAllowed(req))return res.status(401).json({error:'Sign in'});
  try{
    const all=load().toJS().services,custom=icons(),names=stored('names'),links=stored('links'),saved=order(),at=n=>saved.includes(n)?saved.indexOf(n):saved.length;
    // an explicit list of fields, so nothing else from the stack file can slip through
    res.json({apps:Object.entries(all).filter(([n,s])=>!infra(n,s)).sort(([a],[b])=>at(a)-at(b)).map(([name,s])=>{
      const w=owned(name,s,all).map(port).find(p=>p.proto==='tcp'&&p.cont!==6881&&p.host);
      const label=names[name]||name,own=custom[name]||s.labels?.icon||[].concat(s.labels||[]).find(l=>String(l).startsWith('icon='))?.slice(5);
      return{label,icon:webUrl(own)||`https://cdn.jsdelivr.net/gh/selfhst/icons/png/${encodeURIComponent(name)}.png`,
        web:w?{port:w.host,https:!!(s['x-stack-manager']?.https||[3001,443].includes(w.cont))}:null,tailscale:webUrl(links[name])};
    }).filter(a=>a.web||a.tailscale)});
  }catch(e){console.error(e.message);res.status(500).json({error:'Links are not available'})} // no file paths or YAML in the answer
});
app.use('/api',(req,res,next)=>tokens.has((req.headers.cookie||'').match(/(?:^|; )sm=(\w+)/)?.[1])||(settings().noLanLogin&&localClient(req))?next():res.status(401).json({error:'Sign in'}));
app.get('/api/settings',(req,res)=>res.json({noLanLogin:!!settings().noLanLogin,viewMode:!!settings().viewMode,httpsOnly:!!settings().httpsOnly,https:!!isHttps(req),local:localClient(req)}));
app.post('/api/settings',(req,res)=>{
  const next={noLanLogin:!!req.body.noLanLogin,viewMode:!!req.body.viewMode,httpsOnly:!!req.body.httpsOnly};
  // full access without sign-in would defeat view mode, so only one can be on: the newest choice wins
  if(next.noLanLogin&&next.viewMode){if(settings().viewMode)next.viewMode=false;else next.noLanLogin=false}
  if(next.httpsOnly&&!settings().httpsOnly&&!isHttps(req))return res.status(400).json({error:'Open the manager over HTTPS first, otherwise you would lock yourself out.'});
  fs.mkdirSync(DATA,{recursive:true});fs.writeFileSync(`${DATA}/settings.json`,JSON.stringify(next));res.json(next);
});
// custom icons live in the data folder, so changing one restarts nothing
const icons=()=>{try{return JSON.parse(fs.readFileSync(`${DATA}/icons.json`,'utf8'))}catch{return{}}};
// display names and Tailscale links are stored the same way
const stored=f=>{try{return JSON.parse(fs.readFileSync(`${DATA}/${f}.json`,'utf8'))}catch{return{}}};
const store=(f,n,v)=>{const all=stored(f);if(v)all[n]=v;else delete all[n];fs.mkdirSync(DATA,{recursive:true});fs.writeFileSync(`${DATA}/${f}.json`,JSON.stringify(all))};
app.post('/api/logout',(req,res)=>{tokens.delete((req.headers.cookie||'').match(/(?:^|; )sm=(\w+)/)?.[1]);res.setHeader('Set-Cookie','sm=; Max-Age=0; Path=/');res.json({ok:true})});
const order=()=>{try{return JSON.parse(fs.readFileSync(`${DATA}/order.json`,'utf8'))}catch{return[]}};
app.post('/api/order',route(r=>{
  if(!Array.isArray(r.body.order))throw new Error('Invalid order');
  fs.mkdirSync(DATA,{recursive:true});fs.writeFileSync(`${DATA}/order.json`,JSON.stringify(r.body.order.map(String)));
}));
app.get('/api/stack',route(async()=>{
  const all=load().toJS().services,ps=(await dc('ps','-a','--format','json')).trim();
  const rows=!ps?[]:ps[0]==='['?JSON.parse(ps):ps.split('\n').map(JSON.parse);
  const custom=icons(),names=stored('names'),links=stored('links');const saved=order(),at=n=>saved.includes(n)?saved.indexOf(n):saved.length;return{vpn:VPN,services:Object.entries(all).sort(([a],[b])=>at(a)-at(b)).map(([name,s])=>({name,label:names[name]||name,tailscale:links[name]||'',icon:custom[name]||s.labels?.icon||[].concat(s.labels||[]).find(l=>String(l).startsWith('icon='))?.slice(5),image:s.image,vpn:viaVpn(s),infra:infra(name,s),https:s['x-stack-manager']?.https,state:rows.find(r=>r.Service===name)?.State||'not created',ports:(name===VPN?[]:owned(name,s,all)).map(port)}))};
}));
const known=n=>{const s=load().toJS().services;if(!Object.hasOwn(s,n))throw new Error('Unknown app');return s[n]};
app.post('/api/apps/:n/:act(start|stop|restart)',route(async r=>{known(r.params.n);await dc(r.params.act,r.params.n)}));
app.get('/api/apps/:n/logs',route(async r=>{known(r.params.n);return{logs:await dc('logs','--no-color','--tail','150',r.params.n)}}));
app.post('/api/apps/:n/icon',route(r=>{
  known(r.params.n);const url=String(r.body.url||'').trim();
  if(url&&!/^https?:\/\/\S+$/.test(url))throw new Error('Enter a link starting with http:// or https://');
  const all=icons();if(url)all[r.params.n]=url;else delete all[r.params.n];
  fs.mkdirSync(DATA,{recursive:true});fs.writeFileSync(`${DATA}/icons.json`,JSON.stringify(all));
}));
app.post('/api/apps/:n/name',route(r=>{
  known(r.params.n);const v=String(r.body.name||'').trim();
  if(v.length>60)throw new Error('Use 60 characters or fewer');
  store('names',r.params.n,v===r.params.n?'':v);
}));
app.post('/api/apps/:n/tailscale',route(r=>{
  known(r.params.n);let v=String(r.body.url||'').trim();
  if(v){
    if(!/^[a-z][a-z0-9+.-]*:\/\//i.test(v))v='https://'+v;
    let u;try{u=new URL(v)}catch{}
    if(!u||!/^https?:$/.test(u.protocol)||/\s/.test(v))throw new Error('Enter a link such as https://server.tailnet.ts.net:8443');
    v=u.href;
  }
  store('links',r.params.n,v);
}));
// backup and import: names, Tailscale links, icons and order. The stack file is never touched.
const KINDS={names:v=>v.length<=60,links:v=>/^https?:\/\/\S+$/.test(v),icons:v=>/^https?:\/\/\S+$/.test(v)};
app.get('/api/export',(req,res)=>res.json({app:'stack-manager',formatVersion:1,exportedAt:new Date().toISOString(),order:order(),names:stored('names'),links:stored('links'),icons:stored('icons')}));
// only fills in what is missing, so nothing already set is overwritten
app.post('/api/import',route(r=>{
  const b=r.body.backup||{},all=load().toJS().services,has=n=>Object.hasOwn(all,n);
  if(b.formatVersion!==1)throw new Error('This is not a backup from Stack Manager or Tailscale HTTPS Manager');
  if(b.app==='stack-manager'){
    let added=0;const skipped=new Set();
    for(const [kind,valid] of Object.entries(KINDS)){
      const now=stored(kind);
      for(const [n,v] of Object.entries(b[kind]||{})){
        if(!has(n))skipped.add(n+': not in this stack');
        else if(!now[n]&&typeof v==='string'&&valid(v)){store(kind,n,v);added++}
      }
    }
    if(Array.isArray(b.order)){fs.mkdirSync(DATA,{recursive:true});fs.writeFileSync(`${DATA}/order.json`,JSON.stringify([...new Set([...order(),...b.order.map(String).filter(has)])]))}
    return{message:[`Restored ${added} setting(s).`,...[...skipped].map(x=>'Skipped '+x)].join('\n')};
  }
  if(b.app!=='tailscale-https-manager'||!Array.isArray(b.routes)||b.routes.length>500)throw new Error('This is not a backup from Stack Manager or Tailscale HTTPS Manager');
  // a route belongs to the app that publishes the host port the route points at
  const host=String(r.body.host||'');
  if(!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/i.test(host))throw new Error('Enter the Tailscale name of this server, such as server.tailnet.ts.net');
  const apps=Object.entries(all).filter(([n])=>n!==VPN).map(([n,s])=>[n,owned(n,s,all).map(port).filter(p=>p.proto==='tcp').map(p=>p.host)]);
  const added=[],skipped=[];
  for(const x of b.routes){
    const label=`${String(x?.name||'Unnamed route').slice(0,60)} (${Number(x?.httpsPort)} → ${Number(x?.targetPort)})`;
    const n=apps.find(([,ports])=>ports.includes(Number(x?.targetPort)))?.[0],p=Number(x?.httpsPort);
    if(!Number.isInteger(p)||p<1||p>65535)skipped.push(label+': invalid HTTPS port');
    else if(x.enabled===false)skipped.push(label+': route is disabled');
    else if(!n)skipped.push(label+': no app uses that port');
    else if(stored('links')[n])skipped.push(`${label}: ${n} already has a link`);
    else{store('links',n,new URL(`https://${host}:${p}`).href);added.push(n)}
  }
  return{message:[`Added ${added.length} Tailscale link(s)${added.length?': '+added.join(', '):''}.`,...skipped.map(x=>'Skipped '+x)].join('\n')};
}));
app.post('/api/apps/:n/vpn',route(r=>change((doc,js)=>{
  const n=r.params.n,s=js.services[n];if(!s||infra(n,s))throw new Error('This service cannot be switched');
  const on=!viaVpn(s),g=js.services[VPN];
  // ports typed by the user win over detection
  let mine=owned(n,s,js.services);
  if(!on&&r.body.ports){const want=String(r.body.ports).split(/[ ,]+/).map(Number);mine=(g.ports||[]).filter(p=>want.includes(port(p).host))}
  if(!on&&!mine.length&&!r.body.noPorts)throw new Error('NEED_PORTS');
  const rest=(g.ports||[]).filter(p=>!mine.some(m=>JSON.stringify(m)===JSON.stringify(p)));
  const at=['services',n];
  doc.setIn([...at,'x-stack-manager'],{...s['x-stack-manager'],ports:mine});
  if(on){
    const used=(g.ports||[]).map(p=>port(p).cont);
    if(mine.some(p=>used.includes(port(p).cont)))throw new Error('Another VPN app already uses that container port');
    doc.deleteIn([...at,'ports']);doc.deleteIn([...at,'networks']);doc.setIn([...at,'network_mode'],`service:${VPN}`);
    doc.setIn(['services',VPN,'ports'],[...(g.ports||[]),...mine]);
  }else{
    doc.deleteIn([...at,'network_mode']);doc.setIn([...at,'ports'],mine);
    if(g.networks)doc.setIn([...at,'networks'],g.networks);
    doc.setIn(['services',VPN,'ports'],rest);
  }
})));
app.post('/api/apps',route(r=>change((doc,js)=>{
  // accepts "name:" blocks, with or without a top-level "services:"
  let p=YAML.parse(String(r.body.yaml||''));p=p?.services||p;
  const list=p&&typeof p==='object'?Object.entries(p):[];
  if(!list.length)throw new Error('Paste a service block, for example "myapp:" followed by "image:"');
  let shared=[...(js.services[VPN].ports||[])];
  const extra=String(r.body.ports||'').split(/[ ,]+/).filter(Boolean);
  if(extra.length&&list.length>1)throw new Error('Add one app at a time when giving ports');
  for(const [name,s] of list){
    if(js.services[name])throw new Error(name+' already exists');
    if(!s||typeof s!=='object'||!(s.image||s.build))throw new Error(name+' has no image');
    const ports=[...(s.ports||[]),...extra];
    const used=Object.values(js.services).flatMap(x=>x.ports||[]).map(x=>port(x).host);
    if(ports.some(x=>used.includes(port(x).host)))throw new Error('Host port is taken');
    if(viaVpn(s)){
      const inside=shared.map(x=>port(x).cont);
      if(ports.some(x=>inside.includes(port(x).cont)))throw new Error('Container port is taken behind the VPN');
      delete s.ports;delete s.networks;shared.push(...ports);
    }else if(ports.length)s.ports=ports;
    s['x-stack-manager']={ports};
    doc.setIn(['services',name],doc.createNode(s));
  }
  doc.setIn(['services',VPN,'ports'],shared);
})));
app.delete('/api/apps/:n',route(async r=>{await change((doc,js)=>{
  const n=r.params.n,s=js.services[n];if(!s||infra(n,s))throw new Error('This service cannot be removed');
  if(viaVpn(s)){const mine=owned(n,s,js.services).map(p=>JSON.stringify(p));doc.setIn(['services',VPN,'ports'],(js.services[VPN].ports||[]).filter(p=>!mine.includes(JSON.stringify(p))))}
  doc.deleteIn(['services',n]);
});store('names',r.params.n);store('links',r.params.n)}));
app.listen(process.env.PORT||8095,()=>console.log('Stack Manager ready'));
