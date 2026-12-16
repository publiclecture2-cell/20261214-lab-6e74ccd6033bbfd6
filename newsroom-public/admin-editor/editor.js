'use strict';

const get = (id) => document.getElementById(id);
const stage = get('canvas');
const viewport = get('viewport');
const history = [];
const fonts = {
  sans: '"Noto Sans CJK KR", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif',
  serif: '"Noto Serif CJK KR", "AppleMyungjo", serif',
  mono: '"D2Coding", "Noto Sans Mono CJK KR", monospace'
};
const blank = () => ({title:'',url:'',cards:Array.from({length:4},() => ({
  id:crypto.randomUUID(),background:'#f4f3df',items:[]
}))});
let deck, cardIndex = 0, chosen;
let motion = [];
const card = () => deck.cards[cardIndex];
const selected = () => card().items.find((item) => item.id === chosen);
const limit = (value,min,max) => Math.round(Math.min(max,Math.max(min,value)));
const message = (value) => { get('status').textContent = value; };

function snapshot() {
  history.push({deck:structuredClone(deck),cardIndex,chosen});
  if (history.length > 60) history.shift();
  get('undo').disabled = false;
}

async function api(path, options) {
  const response = await fetch(path, {cache:'no-store',...options});
  if (response.status === 401) {
    location.href = '/admin/login';
    throw new Error('로그인이 필요합니다.');
  }
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || '요청 실패 ' + response.status);
  return response;
}
const jsonOptions = (method, data) => ({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
const assetUrl = (name) => '/admin/api/assets/' + encodeURIComponent(name);

function place(node,item) {
  Object.assign(node.style,{
    left:item.x+'px',top:item.y+'px',width:item.w+'px',
    height:item.kind==='image'?item.h+'px':'auto',
    fontFamily:fonts[item.font]||'',fontSize:item.size?item.size+'px':'',color:item.color||'',
    fontWeight:item.weight||'',textAlign:item.align||''
  });
}

function fit(node,item) {
  item.w = limit(item.w,40,1080);
  item.x = limit(item.x,0,1080-item.w);
  if (item.kind==='image') item.h = limit(item.h,40,1350);
  place(node,item);
  if (item.kind==='text' && node.offsetHeight>1350) {
    item.w=1080;
    item.x=0;
    place(node,item);
    while(node.offsetHeight>1350 && item.size>8){
      item.size--;
      place(node,item);
    }
  }
  item.y=limit(item.y,0,Math.max(0,1350-node.offsetHeight));
  place(node,item);
}

function drag(event,item,node,resize) {
  if(event.button!==0)return;
  event.preventDefault();
  event.stopPropagation();
  choose(item.id);
  const scale=viewport.clientWidth/1080;
  const x0=event.clientX,y0=event.clientY;
  const start={...item};
  const target=event.currentTarget;
  let moved=false;
  const move=(e)=>{
    const dx=(e.clientX-x0)/scale,dy=(e.clientY-y0)/scale;
    if(!moved && Math.hypot(dx,dy)<4)return;
    if(!moved)snapshot();
    moved=true;
    if(resize){
      item.w=limit(start.w+dx,40,1080-start.x);
      if(item.kind==='image')item.h=limit(start.h+dy,40,1350-start.y);
    }else{
      item.x=limit(start.x+dx,0,1080-item.w);
      item.y=limit(start.y+dy,0,Math.max(0,1350-node.offsetHeight));
    }
    fit(node,item);
  };
  target.setPointerCapture(event.pointerId);
  target.addEventListener('pointermove',move);
  target.addEventListener('lostpointercapture',()=>{
    target.removeEventListener('pointermove',move);
    if(moved){sync();message('수정했습니다. 저장을 누르면 반영됩니다.');}
  },{once:true});
}

function build(parent, model, interactive) {
  parent.replaceChildren();
  parent.style.backgroundColor=model.background;
  for(const item of model.items){
    const node=document.createElement('div');
    node.className='item'+(item.cover?' back':'');
    node.dataset.item=item.id;
    if(item.kind==='image'){
      const image=document.createElement('img');
      image.alt='';
      image.src=assetUrl(item.asset);
      node.append(image);
    }else node.textContent=item.text;
    if(interactive){
      node.addEventListener('pointerdown',(event)=>drag(event,item,node,false));
      const grip=document.createElement('span');
      grip.className='grip';
      grip.hidden=true;
      grip.addEventListener('pointerdown',(event)=>drag(event,item,node,true));
      node.append(grip);
    }
    parent.append(node);
    if(interactive)fit(node,item);
    else place(node,item);
  }
}

function sync(){
  const item=selected();
  get('layer').disabled=!item;
  if(!item)return;
  const text=item.kind==='text';
  for(const id of ['copy','font','size','color','align'])get(id).disabled=!text;
  for(const id of ['height','replace'])get(id).disabled=text;
  get('width').value=item.w;
  get('height').value=item.h||'';
  if(text)for(const [key,id] of [['text','copy'],['font','font'],['size','size'],['color','color'],['align','align']])get(id).value=item[key];
}
function choose(id){
  if(id)stopMotion();
  chosen=id;
  for(const node of stage.children){
    const active=node.dataset.item===id;
    node.classList.toggle('selected',active);
    node.querySelector('.grip').hidden=!active;
  }
  sync();
}
function scale(){stage.style.transform='scale('+viewport.clientWidth/1080+')';}
function render(){
  stopMotion();
  get('article-title').value=deck.title;
  get('article-url').value=deck.url;
  get('background').value=card().background;
  get('earlier').disabled=cardIndex===0;
  get('later').disabled=cardIndex===3;
  build(stage,card(),true);
  choose(chosen);
  scale();
  get('pages').replaceChildren(...deck.cards.map((_,i)=>{
    const button=document.createElement('button');
    button.textContent=(i+1)+'장';
    button.setAttribute('aria-current',i===cardIndex?'true':'false');
    button.onclick=()=>{cardIndex=i;chosen=null;render();};
    return button;
  }));
}
function setDeck(value){
  deck=value;cardIndex=0;chosen=null;render();
}
function reorder(delta){
  snapshot();
  const [moved]=deck.cards.splice(cardIndex,1);
  cardIndex+=delta;
  deck.cards.splice(cardIndex,0,moved);
  render();
}
async function upload(file){
  if(!file || !['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('PNG, JPEG 또는 WebP 이미지가 필요합니다.');
  if(file.size>10*1024*1024)throw new Error('이미지는 10MB까지 올릴 수 있습니다.');
  const bitmap=await createImageBitmap(file);
  const dimensions=[bitmap.width,bitmap.height];
  bitmap.close();
  const response=await api('/admin/api/assets',{method:'POST',body:file,headers:{'Content-Type':file.type}});
  return {...await response.json(),dimensions};
}
async function insertImage(input,flattened,replace){
  const file=input.files[0];
  input.value='';
  if(!file)return;
  if(flattened && card().items.length && !confirm('현재 카드에 합쳐진 이미지를 바탕으로 넣을까요?'))return;
  const target=card(),item=selected();
  const image=await upload(file);
  snapshot();
  if(replace && item?.kind==='image')item.asset=image.name;
  else{
    const [w,h]=image.dimensions;
    const factor=Math.min((flattened?1080:650)/w,(flattened?1350:900)/h);
    const layer={kind:'image',id:crypto.randomUUID(),asset:image.name,w:Math.max(40,Math.round(w*factor)),h:Math.max(40,Math.round(h*factor))};
    layer.x=Math.round((1080-layer.w)/2);
    layer.y=Math.round((1350-layer.h)/2);
    if(flattened)target.items.unshift(layer);
    else target.items.push(layer);
    if(target===card())chosen=layer.id;
  }
  render();message('이미지를 올렸습니다. 저장하면 카드에서 다시 불러올 수 있습니다.');
}
async function exportPng(){
  const number=cardIndex+1;
  const copy=document.createElement('div');
  copy.className='card';
  Object.assign(copy.style,{position:'absolute',left:'0',top:(window.scrollY+window.innerHeight+20)+'px'});
  build(copy,card(),false);
  document.body.append(copy);
  try{
    await Promise.all([...copy.querySelectorAll('img')].map((img)=>img.decode()).concat(document.fonts.ready));
    const canvas=await html2canvas(copy,{width:1080,height:1350,scale:1,logging:false});
    const blob=await new Promise((resolve)=>canvas.toBlob(resolve,'image/png'));
    if(!blob)throw new Error('PNG를 만들 수 없습니다.');
    await api('/admin/api/exports',{method:'POST',body:blob,headers:{'Content-Type':'image/png'}});
    await refreshExports();
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');link.href=url;link.download='카드뉴스-'+number+'.png';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
    message(number+'장 PNG를 보관했고 다운로드를 시작했습니다.');
  } finally {copy.remove();}
}
function stopMotion(){
  for(const animation of motion)animation.cancel();
  motion=[];
}
function playMotion(){
  stopMotion();
  if(!card().items.length){message('글자나 이미지를 올린 뒤 움직임을 재생하세요.');return;}
  choose(null);
  motion=cardMotion.play(stage,card(),cardIndex);
  message('카드 움직임을 재생합니다.');
}
async function downloadMotion(){
  if(!card().items.length)throw new Error('글자나 이미지를 올린 뒤 동영상을 내려받으세요.');
  const number=cardIndex+1;
  const data=structuredClone(card());
  get('video').disabled=true;
  try{
    message('동영상에 넣을 글자와 사진을 준비합니다.');
    const blob=await cardMotion.record(data,number-1,build,message);
    if(!blob.size)throw new Error('동영상이 비어 있습니다.');
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=url;
    link.download='움직이는-카드뉴스-'+number+(blob.type.includes('mp4')?'.mp4':'.webm');
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
    message(number+'장 동영상을 다운로드했습니다.');
  }finally{get('video').disabled=false;}
}

function action(id,callback){
 get(id).onclick=async()=>{
  try {await callback();}
  catch(error){message(error.message);}
 };
}
async function refreshExports(){
 const files=(await (await api('/admin/api/exports')).json()).files;
 const host=get('exports');
 host.replaceChildren();
 for(const file of files){
   const link=document.createElement('a');
   link.href='/admin/api/exports/'+file.name;
   link.textContent=new Date(file.saved).toLocaleString('ko-KR')+' PNG';
   host.append(link);
 }
}

async function initialize(){
 const result=await (await api('/admin/api/deck')).json();
 setDeck(result.deck||blank());
 new ResizeObserver(scale).observe(viewport);
 refreshExports().catch((error)=>message(error.message));
 for(const key of ['title','url'])get('article-'+key).addEventListener('change',(e)=>{snapshot();deck[key]=e.target.value.trim();});
 let copyEdited=false;
 get('copy').addEventListener('focus',()=>{copyEdited=false;});
 get('copy').addEventListener('input',(event)=>{
   const item=selected();
   if(!item||item.kind!=='text')return;
   if(!copyEdited){snapshot();copyEdited=true;}
   item.text=event.target.value;
   build(stage,card(),true);
   choose(item.id);
 });
 get('background').addEventListener('change',(e)=>{snapshot();card().background=e.target.value;render();});
 for(const [id,key] of [['font','font'],['size','size'],['color','color'],['align','align'],['width','w'],['height','h']]){
   get(id).addEventListener('change',(e)=>{
     const item=selected();
     if(!item)return;
     snapshot();
     item[key]=['size','w','h'].includes(key)?Number(e.target.value):e.target.value;
     if(key==='size')item.size=limit(item.size,14,220);
     render();
   });
 }
 for(const [id,flat,replace] of [['image',false,false],['flattened',true,false],['replace',false,true]])
   get(id).addEventListener('change',(e)=>insertImage(e.target,flat,replace).catch((error)=>message(error.message)));
 action('load',async()=>{const seed=await(await api('/admin-editor/seed.json')).json();snapshot();setDeck(seed);});
 action('new',()=>{snapshot();setDeck(blank());});
 action('undo',()=>{const old=history.pop();if(!old)return;({deck,cardIndex,chosen}=old);get('undo').disabled=!history.length;render();});
 action('earlier',()=>reorder(-1));
 action('later',()=>reorder(1));
 action('text',()=>{snapshot();const item={id:crypto.randomUUID(),kind:'text',text:'새 문구',x:100,y:120,w:850,font:'sans',size:78,color:'#192b25',weight:800,align:'left'};card().items.push(item);chosen=item.id;render();get('copy').focus();});
 action('remove',()=>{if(!selected())return;snapshot();card().items=card().items.filter((item)=>item.id!==chosen);chosen=null;render();});
 action('save',async()=>{
   deck.title=get('article-title').value.trim();deck.url=get('article-url').value.trim();
   if(deck.url && !/^https?:\/\//.test(deck.url))throw new Error('원문 주소는 http 또는 https 주소로 입력해 주세요.');
   await api('/admin/api/deck',jsonOptions('PUT',deck));message('저장했습니다.');
 });
 action('delete',async()=>{
   if(!confirm('저장된 카드뉴스를 삭제할까요?'))return;
   await api('/admin/api/deck',{method:'DELETE'});
   history.length=0;get('undo').disabled=true;setDeck(blank());message('저장본을 삭제했습니다.');
 });
 action('png',exportPng);
 action('motion',playMotion);
 action('video',downloadMotion);
}

initialize().catch((error)=>message(error.message));
