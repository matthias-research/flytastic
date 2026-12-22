import {SIZE,frameCorners,homography,project,faceToAtlas,atlasToFace,barycentric,interpolateTriangle,faceBaseColor} from './house-geometry.js';
import {rasterTriangle} from './house-atlas-layout.js';

export async function readImage(url) {
  const image=new Image();image.src=url;await image.decode();
  if(image.width*image.height>24_000_000)throw Error('Image exceeds 24 megapixels. Resize it before uploading.');
  return image;
}
export function facePath(ctx,face) {
  ctx.beginPath();
  for(const t of face.atlasTriangles||face.points.map(t=>t.map(p=>faceToAtlas(face,p)))){t.forEach((p,i)=>ctx[i?'lineTo':'moveTo'](...p));ctx.closePath();}
}
// Portable GLB export flattens a copy; stored photos stay independent of colors.
export async function flattenAtlas(house,image,colors){
  if(typeof image==='string')image=await readImage(image);
  const edits=Object.fromEntries(house.faces.map(face=>[face.id,{color:faceBaseColor(house,face,colors)}]));
  const canvas=await bakeAtlas(house,edits);canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);return canvas;
}
export async function bakeAtlas(house,edits,highlight,baseAtlas) {
  if(house.version===4)return bakeIndexedAtlas(house,edits,highlight,baseAtlas);
  const size=house.size||SIZE,atlas=document.createElement('canvas');atlas.width=atlas.height=size;const ctx=atlas.getContext('2d');

  if(typeof baseAtlas==='string')baseAtlas=await readImage(baseAtlas);
  if(baseAtlas)ctx.drawImage(baseAtlas,0,0,size,size);
  const cache=new Map(),pixelCache=new Map();
  for(const face of house.faces) {
    if(baseAtlas&&!edits[face.id])continue;
    const gutter=house.gutter??(house.version>=3?3:4),left=Math.max(0,face.rect.x-gutter),top=Math.max(0,face.rect.y-gutter);
    const layer=document.createElement('canvas');layer.width=Math.min(size,face.rect.x+face.rect.w+gutter)-left;layer.height=Math.min(size,face.rect.y+face.rect.h+gutter)-top;
    const out=layer.getContext('2d');out.translate(-left,-top);
    const edit=edits[face.id];
    if(edit?.color){facePath(out,face);out.fillStyle=edit.color;out.fill();}
    if(edit?.preserve&&baseAtlas){out.save();facePath(out,face);out.clip();out.drawImage(baseAtlas,0,0,size,size);out.restore();}
    if(edit&&!edit.color) {
      const image=cache.get(edit.image)||await readImage(edit.image);cache.set(edit.image,image);
      let pixels=pixelCache.get(edit.image);
      if(!pixels){const input=document.createElement('canvas');input.width=image.width;input.height=image.height;const source=input.getContext('2d',{willReadFrequently:true});source.drawImage(image,0,0);pixels=source.getImageData(0,0,image.width,image.height).data;pixelCache.set(edit.image,pixels);}
      const h=edit.mapPoint?undefined:homography(frameCorners(face),edit.handles),r=face.rect;
      const patch=document.createElement('canvas');patch.width=r.w;patch.height=r.h;const pc=patch.getContext('2d'),data=pc.createImageData(r.w,r.h);
      for(let y=0;y<r.h;y++)for(let x=0;x<r.w;x++) {
        const point=atlasToFace(face,[r.x+x+.5,r.y+y+.5]);
        if(edit.visible&&!edit.visible(point))continue;
        const [sx,sy]=edit.mapPoint?edit.mapPoint(point):project(h,point);
        if(!Number.isFinite(sx)||!Number.isFinite(sy))continue;
        if(sx<0||sy<0||sx>=image.width||sy>=image.height)continue;
        const ix=Math.floor(sx),iy=Math.floor(sy),jx=Math.min(image.width-1,ix+1),jy=Math.min(image.height-1,iy+1),fx=sx-ix,fy=sy-iy,at=(y*r.w+x)*4;
        for(let c=0;c<4;c++)data.data[at+c]=(1-fx)*(1-fy)*pixels[(iy*image.width+ix)*4+c]+fx*(1-fy)*pixels[(iy*image.width+jx)*4+c]+(1-fx)*fy*pixels[(jy*image.width+ix)*4+c]+fx*fy*pixels[(jy*image.width+jx)*4+c];
      }
      pc.putImageData(data,0,0);out.save();facePath(out,face);out.clip();out.drawImage(patch,r.x,r.y);out.restore();
    }
    if(face.id===highlight){facePath(out,face);out.fillStyle='#e7b84b66';out.fill();}
    // Dilate the actual polygon, so neighboring islands may use its empty corners.
    for(let d=gutter;d>=1;d--)for(const [dx,dy] of [[d,0],[-d,0],[0,d],[0,-d],[d,d],[-d,d],[d,-d],[-d,-d]])ctx.drawImage(layer,left+dx,top+dy);
    ctx.drawImage(layer,left,top);
  }
  return atlas;
}

const ownerCache=new WeakMap();
function atlasOwners(house) {
  let owners=ownerCache.get(house);if(owners)return owners;
  owners=new Uint32Array(house.size*house.size);
  house.uvIndices.forEach((ids,index)=>rasterTriangle(ids.map(i=>house.uvs[i]),(x,y)=>{owners[y*house.size+x]=index+1;},house.size));
  ownerCache.set(house,owners);return owners;
}

async function bakeIndexedAtlas(house,edits,highlight,baseAtlas) {
  const size=house.size,atlas=document.createElement('canvas');atlas.width=atlas.height=size;
  const ctx=atlas.getContext('2d');
  if(typeof baseAtlas==='string')baseAtlas=await readImage(baseAtlas);
  if(baseAtlas)ctx.drawImage(baseAtlas,0,0,size,size);
  const output=ctx.getImageData(0,0,size,size),pixels=output.data,owners=atlasOwners(house),images=new Map(),changed=new Set();
  for(const face of house.faces) {
    const edit=edits[face.id];if(baseAtlas&&!edit&&face.id!==highlight)continue;
    let photo,h;
    if(edit&&!edit.color){
      photo=images.get(edit.image);
      if(!photo){const image=await readImage(edit.image),input=document.createElement('canvas');input.width=image.width;input.height=image.height;const c=input.getContext('2d',{willReadFrequently:true});c.drawImage(image,0,0);photo={width:image.width,height:image.height,pixels:c.getImageData(0,0,image.width,image.height).data};images.set(edit.image,photo);}
      if(!edit.mapPoint)h=homography(frameCorners(face),edit.handles);
    }
    const color=edit?.color?[1,3,5].map(i=>parseInt(edit.color.slice(i,i+2),16)):(face.color||[.65,.63,.58]).map(v=>Math.round(v*255));
    face.members.forEach((member,index)=>{
      changed.add(member+1);const uv=face.atlasTriangles[index],local=face.points[index];
      rasterTriangle(uv,(x,y)=>{
        const at=(y*size+x)*4;if(owners[y*size+x]!==member+1)return;
        if(!baseAtlas||!edit?.preserve){pixels.fill(0,at,at+4);if(edit?.color){pixels.set(color,at);pixels[at+3]=255;}}
        if(photo){
          const weights=barycentric(uv,[x+.5,y+.5]),p=interpolateTriangle(local,weights);
          const world=edit.mapWorldPoint?interpolateTriangle(house.mesh[member].points,weights):undefined;
          const visible=edit.worldVisible&&world?edit.worldVisible(world):!edit.visible||edit.visible(p);
          if(!visible)return;
          const [sx,sy]=world?edit.mapWorldPoint(world):edit.mapPoint?edit.mapPoint(p):project(h,p);
          if(!Number.isFinite(sx)||!Number.isFinite(sy)||sx<0||sy<0||sx>=photo.width||sy>=photo.height)return;
          const ix=Math.floor(sx),iy=Math.floor(sy),jx=Math.min(photo.width-1,ix+1),jy=Math.min(photo.height-1,iy+1),fx=sx-ix,fy=sy-iy;
          for(let c=0;c<4;c++)pixels[at+c]=(1-fx)*(1-fy)*photo.pixels[(iy*photo.width+ix)*4+c]+fx*(1-fy)*photo.pixels[(iy*photo.width+jx)*4+c]+(1-fx)*fy*photo.pixels[(jy*photo.width+ix)*4+c]+fx*fy*photo.pixels[(jy*photo.width+jx)*4+c];
        }
        if(face.id===highlight)for(let c=0;c<3;c++)pixels[at+c]=pixels[at+c]*.6+[231,184,75][c]*.4;
      },size);
    });
  }
  // Dilate only into empty atlas space. Adjacent editable faces inside a shared
  // chart protect each other's pixels just like unselected faces elsewhere.
  const visited=new Uint8Array(owners.length);let frontier=[];
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const at=y*size+x;if(!changed.has(owners[at]))continue;
    if((x>0&&!owners[at-1])||(x<size-1&&!owners[at+1])||(y>0&&!owners[at-size])||(y<size-1&&!owners[at+size]))frontier.push(at);
  }
  for(let d=0;d<Math.ceil(house.gutter??3)&&frontier.length;d++){
    const next=[];
    for(const at of frontier){
      const x=at%size,y=Math.floor(at/size);
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
        const nx=x+dx,ny=y+dy;if(nx<0||ny<0||nx>=size||ny>=size)continue;
        const to=ny*size+nx;if(owners[to]||visited[to])continue;
        visited[to]=1;pixels.copyWithin(to*4,at*4,at*4+4);next.push(to);
      }
    }
    frontier=next;
  }
  ctx.putImageData(output,0,0);return atlas;
}
