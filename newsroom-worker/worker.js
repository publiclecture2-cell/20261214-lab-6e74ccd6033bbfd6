const encoder = new TextEncoder();
const cookieName = 'cosmos_admin';
const maxAge = 8 * 3600;
const maxImage = 10 * 1024 * 1024;
const types = {'image/png':'png','image/jpeg':'jpg','image/webp':'webp'};
const assets = /^(seed-[1-4]\.png|[0-9a-f-]{36}\.(png|jpg|webp))$/;
const client = new Set(['editor.css','editor.js','motion.js','html2canvas.min.js','seed.json']);
const protectedHeaders = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'};

const hex = (data) => Array.from(new Uint8Array(data), (v) => v.toString(16).padStart(2,'0')).join('');
const digest = async (value) => hex(await crypto.subtle.digest('SHA-256',encoder.encode(value)));
function equal(a,b) {
  if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;
  let mismatch=0;
  for(let i=0;i<a.length;i++)mismatch|=a.charCodeAt(i)^b.charCodeAt(i);
  return mismatch===0;
}
async function sign(value,key){
  const signingKey=await crypto.subtle.importKey('raw',encoder.encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return hex(await crypto.subtle.sign('HMAC',signingKey,encoder.encode(value)));
}
async function authenticated(request, env) {
  if(!env.SESSION_KEY)return false;
  const cookie=(request.headers.get('Cookie')||'').split(/;\s*/).find((v)=>v.startsWith(cookieName+'='));
  const token=cookie?.slice(cookieName.length+1)||'';
  const match=/^(\d{10})\.([0-9a-f-]{36})\.([0-9a-f]{64})$/.exec(token);
  if(!match || Number(match[1])<=Date.now()/1000)return false;
  return equal(await sign(match[1]+'.'+match[2],env.SESSION_KEY),match[3]);
}
function reply(value,status=200){
  return Response.json(value,{status,headers:protectedHeaders});
}
function redirect(path,token){
  const headers={...protectedHeaders,Location:path};
  if(token!==undefined) headers['Set-Cookie']=cookieName+'='+token+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+(token?maxAge:0);
  return new Response(null,{status:303,headers});
}
async function serveAsset(env,url,name,asHtml=false){
  const asset=await env.ASSETS.fetch(new Request(new URL('/admin-editor/'+name,url)));
  const headers=new Headers(asset.headers);
  for(const [key,value] of Object.entries(protectedHeaders))headers.set(key,value);
  if(asHtml)headers.set('Content-Type','text/html; charset=utf-8');
  return new Response(asset.body,{status:asset.status,headers});
}
function integer(value,min,max){return Number.isInteger(value)&&value>=min&&value<=max;}
function color(value){return typeof value==='string'&&/^#[a-f0-9]{6}$/i.test(value);}
function validDeck(data){
  if(!data||typeof data.title!=='string'||data.title.length>250||typeof data.url!=='string'||data.url.length>1000)return false;
  if(data.url){
    try {if(!['http:','https:'].includes(new URL(data.url).protocol))return false;}
    catch{return false;}
  }
  if(!Array.isArray(data.cards)||data.cards.length!==4)return false;
  return data.cards.every((card)=>card&&color(card.background)&&Array.isArray(card.items)&&card.items.length<=80&&card.items.every((item)=>{
    if(!item||typeof item.id!=='string'||!integer(item.w,40,1080)||!integer(item.x,0,1080-item.w)||!integer(item.y,0,1349))return false;
    if(item.kind==='image')return typeof item.asset==='string'&&assets.test(item.asset)&&integer(item.h,40,1350-item.y);
    return item.kind==='text'&&typeof item.text==='string'&&item.text.length<=2400&&color(item.color)&&integer(item.size,8,220)&&
      ['sans','serif','mono'].includes(item.font)&&['left','center','right'].includes(item.align)&&[400,600,800].includes(item.weight);
  }));
}
async function bounded(request, limit){
  const size=Number(request.headers.get('Content-Length'));
  if(size>limit)throw new RangeError();
  const reader=request.body?.getReader();
  if(!reader)throw new RangeError();
  const chunks=[];
  let total=0;
  while(true){
    const {value,done}=await reader.read();
    if(done)break;
    total+=value.length;
    if(total>limit){await reader.cancel();throw new RangeError();}
    chunks.push(value);
  }
  if(!total)throw new RangeError();
  const buffer=new Uint8Array(total);
  let offset=0;
  for(const chunk of chunks){buffer.set(chunk,offset);offset+=chunk.length;}
  return buffer;
}
function imageSignature(bytes,mime){
  if(mime==='image/png')return [137,80,78,71,13,10,26,10].every((value,i)=>value===bytes[i]);
  if(mime==='image/jpeg')return bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
  if(mime==='image/webp')return String.fromCharCode(...bytes.slice(0,4))==='RIFF'&&String.fromCharCode(...bytes.slice(8,12))==='WEBP';
  return false;
}
async function admin(request, env, url, path){
  const method=request.method;
  const read=method==='GET'||method==='HEAD';
  const origin=request.headers.get('Origin');
  if(!read&&(origin&&origin!==url.origin||['cross-site','same-site'].includes(request.headers.get('Sec-Fetch-Site')))){
    return reply({error:'이 페이지에서 요청해 주세요.'},403);
  }
  if(path==='/admin/login'){
    if(read)return serveAsset(env,url,'login.html',true);
    if(method==='POST'){
      if(!env.ADMIN_PASSWORD_HASH||!env.SESSION_KEY)return reply({error:'관리자 설정을 확인해 주세요.'},503);
      const parameters=new URLSearchParams(new TextDecoder().decode(await bounded(request,3000)));
      if(!equal(await digest(parameters.get('password')||''),env.ADMIN_PASSWORD_HASH))return reply({error:'비밀번호를 확인해 주세요.'},401);
      const token=Math.floor(Date.now()/1000+maxAge)+'.'+crypto.randomUUID();
      return redirect('/admin',token+'.'+await sign(token,env.SESSION_KEY));
    }
  }
  if(!await authenticated(request,env)){
    if(path.startsWith('/admin/api/')||!read)return reply({error:'관리자 로그인이 필요합니다.'},401);
    return redirect('/admin/login');
  }
  if(path==='/admin/logout'&&method==='POST')return redirect('/','');
  if((path==='/admin'||path==='/admin/')&&read)return serveAsset(env,url,'index.html',true);
  if(path.startsWith('/admin-editor/')&&read){
    const name=path.slice('/admin-editor/'.length);
    if(client.has(name))return serveAsset(env,url,name);
  }
  if(path==='/admin/api/deck'){
    if(method==='GET'){
      const raw=await env.DB.prepare('SELECT data FROM deck WHERE id=1').first('data');
      return reply({deck:raw?JSON.parse(raw):null});
    }
    if(method==='PUT'){
      const data=JSON.parse(new TextDecoder().decode(await bounded(request,800000)));
      if(!validDeck(data))return reply({error:'카드 또는 기사 정보를 확인해 주세요.'},400);
      await env.DB.prepare('INSERT INTO deck (id,data) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').bind(JSON.stringify(data)).run();
      return reply({ok:true});
    }
    if(method==='DELETE'){
      await env.DB.prepare('DELETE FROM deck WHERE id=1').run();
      return reply({ok:true});
    }
  }
  if(method==='POST'&&(path==='/admin/api/assets'||path==='/admin/api/exports')){
    const finished=path.endsWith('/exports');
    const mime=request.headers.get('Content-Type')?.split(';')[0];
    const bytes=await bounded(request,maxImage);
    if(!imageSignature(bytes,mime)||(finished&&mime!=='image/png'))return reply({error:'지원되는 이미지 파일을 올려 주세요.'},415);
    const name=crypto.randomUUID()+'.'+types[mime];
    await env.IMAGES.put((finished?'exports/':'')+name,bytes,{httpMetadata:{contentType:mime}});
    return reply({name},201);
  }
  if(method==='GET'&&path==='/admin/api/exports'){
    const files=[];
    let cursor;
    do{
      const page=await env.IMAGES.list({prefix:'exports/',limit:1000,cursor});
      files.push(...page.objects.map((entry)=>({name:entry.key.slice('exports/'.length),saved:entry.uploaded.toISOString()})));
      cursor=page.truncated?page.cursor:undefined;
    }while(cursor);
    files.sort((a,b)=>b.saved.localeCompare(a.saved));
    return reply({files:files.slice(0,20)});
  }
  if(read&&path.startsWith('/admin/api/exports/')){
    const name=path.slice('/admin/api/exports/'.length);
    if(assets.test(name)&&name.endsWith('.png')){
      const object=await env.IMAGES.get('exports/'+name);
      if(object)return new Response(method==='HEAD'?null:object.body,{headers:{...protectedHeaders,'Content-Type':'image/png','Content-Disposition':'attachment; filename="'+name+'"'}});
    }
  }
  if(read&&path.startsWith('/admin/api/assets/')){
    const key=path.slice('/admin/api/assets/'.length);
    if(assets.test(key)){
      const object=await env.IMAGES.get(key);
      if(object) {
        const headers=new Headers(protectedHeaders);
        object.writeHttpMetadata(headers);
        return new Response(method==='HEAD'?null:object.body,{headers});
      }
    }
  }
  return reply({error:'페이지를 찾을 수 없습니다.'},404);
}
export default {
  async fetch(request,env){
    const url=new URL(request.url);
    let path;
    try {path=decodeURIComponent(url.pathname).replace(/\/{2,}/g,'/');}
    catch {return new Response('Bad request',{status:400});}
    if(path==='/admin'||path==='/admin-editor'||path.startsWith('/admin/')||path.startsWith('/admin-editor/')){
      try {return await admin(request,env,url,path);}
      catch(error){
        if(error instanceof SyntaxError||error instanceof RangeError)return reply({error:'요청 형식이나 파일 크기를 확인해 주세요.'},400);
        console.error(String(error));
        return reply({error:'관리자 저장소 요청에 실패했습니다.'},500);
      }
    }
    if(path==='/')return env.ASSETS.fetch(new Request(new URL('/index.html',url),request));
    return env.ASSETS.fetch(request);
  }
};
