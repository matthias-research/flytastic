// Local Z is vertical after Cesium's glTF axis correction. The shared source
// meshes span -.10 to .976, with a crown radius of .20 at unit scale.
const tau=2*Math.PI;
const add=(a,b,s=1)=>a.map((v,i)=>v+s*b[i]);
const cross=([x,y,z],[u,v,w])=>[y*w-z*v,z*u-x*w,x*v-y*u];
const unit=v=>v.map(x=>x/Math.hypot(...v));
const radial=(a,z=0)=>[Math.cos(a),Math.sin(a),z];
function randomSequence(seed){
  return ()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
}

export function treeMesh(variant,close){
  const pine=variant>=2,random=randomSequence(9382+variant*979);
  const vertices=[],indices=[],clusters=[];
  function vertex(p,n,u,v,material,shade){
    vertices.push(...p,...n,u,v,material,shade);
    return vertices.length/10-1;
  }
  function quad(a,b,c,d){indices.push(a,b,c,a,c,d);}
  function branch(path,radii,sides){
    let distance=0;
    for(let i=0;i<path.length;i++){
      const p=path[i],prev=path[Math.max(0,i-1)];
      const axis=unit(add(path[Math.min(path.length-1,i+1)],prev,-1));
      const side=unit(cross(axis,Math.abs(axis[2])>.9?[1,0,0]:[0,0,1])),other=cross(axis,side);
      distance+=Math.hypot(...add(p,prev,-1));
      for(let j=0;j<=sides;j++){
        const a=tau*j/sides,n=add(side.map(x=>x*Math.cos(a)),other,Math.sin(a));
        const k=vertex(add(p,n,radii[i]),n,j/sides,distance,0,.78+.22*Math.min(1,p[2]*5));
        if(i&&j)quad(k-sides-2,k-sides-1,k,k-1);
      }
    }
  }
  const lean=radial(random()*tau),bend=pine?.009:.032;
  const trunk=z=>add([0,0,z],lean,bend*Math.sin(z*4)*Math.max(z,0));
  if(close)branch([-.10,0,.045,.18,.33,.52,.72,.92,.976].map(trunk),
    [.026,.022,.016,.014,.012,.009,.006,.003,.0004],7);
  else branch([-.10,0,.33,.976].map(trunk),[.026,.018,.012,.0004],4);
  // Both meshes use the same branch angles and tips. At a distance group
  // the foliage on each main limb into one volume instead of five or three.
  const limbs=pine?38:18;
  for(let i=0;i<limbs;i++){
    const t=i/limbs,a=i*2.39996+random()*.44;
    const z=(pine?.25:.21)+t*(pine?.69:.61);
    const reach=(pine?.165*(1-.91*t):.145*Math.sqrt(1-(t-(variant?.36:.18))**2))*(.76+.28*random());
    const base=trunk(z),height=pine?.018:.105+.04*random();
    const elbow=add(add(base,radial(a-.13),reach*.56),[0,0,height*(pine?-.85:.52)]);
    const tip=add(add(base,radial(a),reach),[0,0,height]);
    const radius=(pine?.004:.007)*(1-.74*t);
    if(close)branch([base,elbow,tip],[radius,radius*.64,.0008],3);
    function fork(start,angle,length,depth){
      for(const sign of [-1,1]){
        const az=angle+sign*(.58+random()*.52),rise=(pine?.12:.5)+random()*.36;
        const end=add(start,radial(az,rise),length);
        if(depth>1)fork(end,az,length*.56,depth-1);
        else {
          const r=(pine?.054*(1-.68*t):.058)*(.83+.33*random());
          if(close)clusters.push({p:end,r,a:az});
        }
      }
    }
    fork(elbow,a,reach*.46,pine?1:2);
    const r=(pine?.048*(1-.75*t):.054)*(.85+.3*random());
    if(close)clusters.push({p:tip,r,a,sprays:2});
    else clusters.push({p:add(elbow,add(tip,elbow,-1),.54),r:r*(pine?1.55:1.84),a,
      base:pine?base:undefined,sprays:pine?i%2:1});
  }
  clusters.push({p:trunk(.94),r:.038,a:0,sprays:close?2:0});
  for(const {p,r,a,base,sprays=2} of clusters){
    // Larger foliage volumes replace sunlit sprays on the lighter mesh.
    const shade=(.78+.35*random())*(close?1:1.09);
    const size=pine?[1.25,1.12,variant===2?.82:1.02]:[1,1,1.22];
    const point=(v,s)=>add(p,v.map((x,i)=>x*size[i]),s*r);
    if(base){
      // Four triangles span a conifer bough from the trunk to the needles.
      const side=radial(a+tau/4),outer=add(p,radial(a),r*.48);
      const k=vertex(base,[0,0,-1],0,0,1,shade*.72);
      vertex(add(outer,side,r),side,0,0,1,shade);
      vertex(add(outer,side,-r),radial(a-tau/4),0,0,1,shade);
      vertex(add(p,[0,0,1],r*.92),unit(radial(a,1)),0,0,1,shade*1.1);
      indices.push(k,k+1,k+2,k,k+2,k+3,k,k+3,k+1,k+1,k+3,k+2);
    }else{
      // Irregular octahedra keep the crown full from above and below.
      const core=close?.81:1;
      // Tilt the grouped lobes along different limbs. Aligned vertical
      // apices otherwise create a row of sharp points across the silhouette.
      const pole=close?[0,0,1]:unit(radial(a+.8,1.35));
      const side=close?[1,0,0]:unit(cross(pole,[0,0,1])),other=cross(pole,side);
      const lower=vertex(point(pole,-core),pole.map(x=>-x),0,0,1,shade*.7);
      for(let i=0;i<4;i++){
        const phi=a+tau*i/4;
        const n=add(side.map(x=>x*Math.cos(phi)),other,Math.sin(phi));
        const k=vertex(point(n,core*(.7+random()*.55)),n,0,0,1,shade*(.88+.2*random()));
        const next=lower+1+(i+1)%4;
        indices.push(lower,next,k,k,next,lower+5);
      }
      vertex(point(pole,core),pole,0,0,1,shade);
    }
    // Double-sided sprays face outwards and downwards as well as up.
    for(let j=0;j<sprays;j++){
      const az=a+j*2.4,dir=unit(radial(az,(pine?-.6:-1.6)+random()*(pine?1.05:3.2)));
      const tilt=random()*2-1,side=unit(radial(az+Math.PI/2,tilt)),width=.88*r;
      const start=point(dir,.05),end=point(dir,.93+random()*.48);
      const k=vertex(add(start,side,-width),dir,0,0,2,shade);
      vertex(add(start,side,width),dir,1,0,2,shade);
      vertex(add(end,side,width),dir,1,1,2,shade*1.18);
      vertex(add(end,side,-width),dir,0,1,2,shade*1.18);
      quad(k,k+1,k+2,k+3);
    }
  }
  // Fit every variant to the measured footprint without moving the root.
  let radius=0,top=0;
  for(let i=0;i<vertices.length;i+=10){
    radius=Math.max(radius,Math.hypot(vertices[i],vertices[i+1]));top=Math.max(top,vertices[i+2]);
  }
  for(let i=0;i<vertices.length;i+=10){
    vertices[i]*=.20/radius;vertices[i+1]*=.20/radius;
    if(vertices[i+2]>0)vertices[i+2]*=.976/top;
  }
  return {vertices:new Float32Array(vertices),indices:new Uint16Array(indices)};
}

// A small mipmapped cutout shared by all sprays. Draw twigs with paired
// leaflets, retaining fine gaps when seen from underneath.
export function foliageTexture(){
  const canvas=new OffscreenCanvas(256,256),ctx=canvas.getContext('2d'),random=randomSequence(402);
  function twig(x,y,a,len,width){
    const u=Math.sin(a),v=Math.cos(a);
    ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+u*len,y+v*len);
    ctx.lineWidth=width;ctx.strokeStyle='#787878';ctx.stroke();
    for(let j=0;j<9;j++){
      const d=(j+1)*len/10,sign=j%2?1:-1,b=a+sign*(.45+.75*random());
      const size=8+random()*8;
      ctx.beginPath();ctx.ellipse(x+u*d+Math.sin(b)*size*.8,y+v*d+Math.cos(b)*size*.8,
        size*.4,size,-b,0,tau);ctx.fillStyle='hsl(0 0% '+(40+random()*59)+'%)';ctx.fill();
    }
  }
  twig(128,0,0,224,5);
  for(let i=0;i<13;i++)twig(128,14+i*15,(i%2?1:-1)*(.68+random()*.66),105-3*i,2.5);
  return new Uint8Array(ctx.getImageData(0,0,256,256).data.buffer);
}
