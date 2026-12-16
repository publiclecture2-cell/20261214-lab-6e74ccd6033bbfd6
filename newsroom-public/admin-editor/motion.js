'use strict';

const cardMotion = (() => {
  const duration = 4200;
  const width = 1080, height = 1350;
  const easing = (t) => (1 - Math.cos(Math.PI * t)) / 2;
  const clamp = (t) => Math.max(0, Math.min(1, t));

  function transform(item, index, time, title, bounds) {
    const t = clamp(time / duration);
    if (item.kind === 'image') {
      const directions = [[-1,1],[1,-1],[-1,-1],[1,1]];
      const [directionX,directionY] = directions[index % directions.length];
      const s = easing(t);
      if (item.cover) return {
        scale:1.045 + .09*s,
        x: directionX * item.w * (.012 - .03*s),
        y: directionY * item.h * (.006 - .015*s)
      };
      // A lifted photo stays within the card, including when placed near an edge.
      const size = 1 - .045 * Math.sin(Math.PI * t);
      const x = directionX * Math.min(16, item.w * .025) * Math.sin(Math.PI * t);
      const y = directionY * Math.min(18, item.h * .025) * Math.sin(Math.PI * t);
      return {
        scale:size,
        x:Math.max(-item.x,Math.min(width-item.x-item.w,x)),
        y:Math.max(-item.y,Math.min(height-item.y-item.h,y))
      };
    }
    if (item.id !== title) return {scale:1,x:0,y:0};
    const safeMax = Math.min(1.06, (width-item.x)/Math.max(1,bounds.w), (height-item.y)/Math.max(1,bounds.h));
    const s = t < .28 ? .86 + (safeMax - .86) * easing(t/.28)
      : safeMax + (1 - safeMax) * easing(clamp((t-.28)/.23));
    return {scale:s,x:0,y:0};
  }

  const titleId = (card) => (card.items.find((item)=>item.id==='title') ||
    card.items.find((item)=>item.kind==='text'))?.id;
  const origin = (item) => item.kind === 'image' ? [item.w/2,item.h/2] : [0,0];

  function play(stage, card, index) {
    const title = titleId(card);
    const animations = [];
    for(const [i,item] of card.items.entries()){
      if(item.kind!=='image'&&item.id!==title) continue;
      const layer=stage.children[i];
      const [x,y]=origin(item);
      const bounds={w:layer.offsetWidth,h:layer.offsetHeight};
      const frames=Array.from({length:25},(_,frame)=>{
        const move=transform(item,index,frame*duration/24,title,bounds);
        return {transformOrigin:x+'px '+y+'px',transform:'translate('+move.x+'px,'+move.y+'px) scale('+move.scale+')'};
      });
      animations.push(layer.animate(frames,{duration,easing:'linear'}));
    }
    return animations;
  }

  async function record(card, index, build, notice) {
    if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) {
      throw new Error('이 브라우저에서는 동영상 녹화를 지원하지 않습니다. Chrome에서 다시 열어 주세요.');
    }
    const preferred = ['video/webm;codecs=vp9','video/webm;codecs=vp8','video/mp4']
      .find((value)=>MediaRecorder.isTypeSupported(value));
    const root = document.createElement('div');
    root.className = 'card';
    Object.assign(root.style,{position:'absolute',left:'0',top:(window.scrollY+window.innerHeight+20)+'px'});
    document.body.append(root);
    const layers=[];
    try{
      await document.fonts.ready;
      for(const item of card.items){
        build(root,{background:'transparent',items:[item]},false);
        await Promise.all([...root.querySelectorAll('img')].map((image)=>image.decode()));
        const element=root.firstElementChild;
        const bounds={w:element.offsetWidth,h:element.offsetHeight};
        const bitmap=await html2canvas(root,{width,height,scale:1,logging:false,backgroundColor:null});
        layers.push({item,bitmap,bounds});
      }
    } finally {root.remove();}

    const canvas=document.createElement('canvas');
    canvas.width=width;
    canvas.height=height;
    const ctx=canvas.getContext('2d',{alpha:false});
    const title=titleId(card);
    function draw(time){
      ctx.fillStyle=card.background;
      ctx.fillRect(0,0,width,height);
      for(const {item,bitmap,bounds} of layers){
        const move=transform(item,index,time,title,bounds);
        const [ox,oy]=origin(item);
        const x=item.x+ox,y=item.y+oy;
        ctx.save();
        ctx.translate(x+move.x,y+move.y);
        ctx.scale(move.scale,move.scale);
        ctx.drawImage(bitmap,-x,-y);
        ctx.restore();
      }
    }

    notice('동영상을 녹화하는 중입니다. 이 화면을 열어 두세요.');
    draw(0);
    const stream=canvas.captureStream(30);
    try{
      const recorder=new MediaRecorder(stream,{...(preferred?{mimeType:preferred}:{}),videoBitsPerSecond:5_000_000});
      const chunks=[];
      const result=new Promise((resolve,reject)=>{
        recorder.ondataavailable=({data})=>{if(data.size)chunks.push(data);};
        recorder.onerror=(event)=>reject(event.error);
        recorder.onstop=()=>resolve(new Blob(chunks,{type:recorder.mimeType}));
      });
      recorder.start();
      const start=performance.now();
      function animate(now){
        const elapsed=now-start;
        draw(Math.min(duration,elapsed));
        if(elapsed<duration)requestAnimationFrame(animate);
        else setTimeout(()=>{if(recorder.state==='recording')recorder.stop();},100);
      }
      requestAnimationFrame(animate);
      return await result;
    } finally {stream.getTracks().forEach((track)=>track.stop());}
  }

  return {play,record};
})();
