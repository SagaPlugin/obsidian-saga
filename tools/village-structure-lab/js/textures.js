/* eslint-disable */
// Presentation only. Shared by the file:// Lab and production's existing texture
// cache; deliberately outside the generation/worker initialiser registry.
(function () {
  'use strict';
  const names=['village-grass','village-meadow','village-earth','village-field','village-wood'],size=256;
  function random(seed){let s=seed>>>0;return()=>{s=(Math.imul(s,1664525)+1013904223)>>>0;return s/4294967296;};}
  const fade=k=>Math.max(0,Math.min(1,(k-.4)/1.2));
  function paint(ctx,name){
    const mode=names.indexOf(name);if(mode<0)throw Error('Unknown Village texture: '+name);
    const R=random(89213+mode*6197),image=ctx.createImageData(size,size),data=image.data;
    // Periodic value fields, at three frequencies. Every level wraps exactly;
    // continuous pigment variation sits beneath the fine, low-contrast grain.
    const grids=[4,16,64].map(n=>({n,v:Float32Array.from({length:n*n},R)}));
    const sample=(g,x,y)=>{const u=x/size*g.n,v=y/size*g.n,i=Math.floor(u),j=Math.floor(v),fx=u-i,fy=v-j,sx=fx*fx*(3-2*fx),sy=fy*fy*(3-2*fy),mask=g.n-1,lo=j*g.n,hi=((j+1)&mask)*g.n,next=(i+1)&mask;return (g.v[lo+i]*(1-sx)+g.v[lo+next]*sx)*(1-sy)+(g.v[hi+i]*(1-sx)+g.v[hi+next]*sx)*sy;};
    const colours=mode===2?[[99,78,49],[232,216,173]]:mode===3?[[116,91,46],[239,219,151]]:mode===4?[[46,59,28],[165,159,95]]:[[61,86,35],[221,221,151]];
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const cloud=(sample(grids[0],x,y)-.5)*.5+(sample(grids[1],x,y)-.5)*.32+(sample(grids[2],x,y)-.5)*.18,micro=R()-.5,tone=cloud+micro*.32,light=tone>0,c=colours[light?1:0],i=(y*size+x)*4;
      data[i]=c[0];data[i+1]=c[1];data[i+2]=c[2];data[i+3]=Math.min(52,Math.round((Math.abs(cloud)*.22+Math.abs(micro)*.16)*255));
    }
    ctx.putImageData(image,0,0);
    const wrap=(x,y,draw)=>{for(const dx of [-size,0,size])for(const dy of [-size,0,size])draw(x+dx,y+dy);};
    const dot=(x,y,r,colour)=>{ctx.fillStyle=colour;wrap(x,y,(u,v)=>{ctx.beginPath();ctx.arc(u,v,r,0,Math.PI*2);ctx.fill();});};
    const stroke=(x,y,dx,dy,width,colour)=>{ctx.strokeStyle=colour;ctx.lineWidth=width;wrap(x,y,(u,v)=>{ctx.beginPath();ctx.moveTo(u,v);ctx.lineTo(u+dx,v+dy);ctx.stroke();});};
    ctx.lineCap='round';
    if(mode===0||mode===1){
      // Tiny irregular blades in patches, not a field of parallel hatch marks.
      for(let j=0;j<170;j++){const x=R()*size,y=R()*size,count=2+Math.floor(R()*5);for(let k=0;k<count;k++){const angle=-Math.PI/2+(R()-.5)*2.2,len=.6+R()*1.8;stroke(x+(R()-.5)*7,y+(R()-.5)*5,Math.cos(angle)*len,Math.sin(angle)*len,.45+R()*.45,R()<.6?'rgba(55,79,29,.27)':'rgba(225,224,158,.35)');}}
      for(let j=0;j<(mode===1?13:6);j++){const x=R()*size,y=R()*size;for(let k=0;k<7;k++){const a=R()*Math.PI*2,r=R()*11;dot(x+Math.cos(a)*r,y+Math.sin(a)*r,.45+R()*.7,R()<.55?'rgba(232,226,174,.6)':'rgba(211,196,107,.45)');}}
    }else if(mode===2){
      for(let j=0;j<420;j++)dot(R()*size,R()*size,.3+R()*.65,R()<.55?'rgba(92,76,51,.19)':'rgba(241,226,187,.32)');
      for(let j=0;j<22;j++)stroke(R()*size,R()*size,R()*2.8,R()*.8,.5,'rgba(118,95,62,.17)');
    }else if(mode===3){
      for(let j=0;j<380;j++)stroke(R()*size,R()*size,R()*1.8,.3+R()*.6,.45+R()*.3,R()<.5?'rgba(113,92,48,.2)':'rgba(236,219,154,.26)');
    }else{
      for(let j=0;j<280;j++)dot(R()*size,R()*size,.5+R()*1.1,R()<.6?'rgba(55,56,27,.25)':'rgba(181,170,103,.24)');
      for(let j=0;j<36;j++)stroke(R()*size,R()*size,(R()-.5)*5,(R()-.5)*4,.55,'rgba(104,92,53,.24)');
    }
  }
  globalThis.SagaVillageTextures={names,size,span:24,fade,paint};
})();
