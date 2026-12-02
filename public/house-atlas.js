import {SIZE,frameCorners,homography,project,faceToAtlas,atlasToFace} from './house-geometry.js';

export async function readImage(url) {
  const image=new Image();image.src=url;await image.decode();
  if(image.width*image.height>24_000_000)throw Error('Image exceeds 24 megapixels. Resize it before uploading.');
  return image;
}
export function facePath(ctx,face) {
  ctx.beginPath();
  for(const t of face.points){t.forEach((p,i)=>ctx[i?'lineTo':'moveTo'](...faceToAtlas(face,p)));ctx.closePath();}
}
export async function bakeAtlas(house,edits,highlight,baseAtlas) {
  const size=house.size||SIZE,atlas=document.createElement('canvas');atlas.width=atlas.height=size;const ctx=atlas.getContext('2d');
  ctx.fillStyle='#a6a194';ctx.fillRect(0,0,SIZE,SIZE);
  if(typeof baseAtlas==='string')baseAtlas=await readImage(baseAtlas);
  if(baseAtlas)ctx.drawImage(baseAtlas,0,0,size,size);
  const cache=new Map(),pixelCache=new Map();
  for(const face of house.faces) {
    if(baseAtlas&&!edits[face.id])continue;
    const gutter=house.gutter??(house.version>=3?3:4),left=Math.max(0,face.rect.x-gutter),top=Math.max(0,face.rect.y-gutter);
    const layer=document.createElement('canvas');layer.width=Math.min(size,face.rect.x+face.rect.w+gutter)-left;layer.height=Math.min(size,face.rect.y+face.rect.h+gutter)-top;
    const out=layer.getContext('2d');out.translate(-left,-top);
    const edit=edits[face.id];
    const color=face.color||[.65,.63,.58];facePath(out,face);out.fillStyle=`rgb(${color.map(v=>Math.round(v*255)).join(',')})`;out.fill();
    if(edit?.preserve&&baseAtlas){out.save();facePath(out,face);out.clip();out.drawImage(baseAtlas,0,0,size,size);out.restore();}
    if(edit) {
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
