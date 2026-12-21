// Work in metres in the same Earth-fixed coordinates as the rendered meshes.
// Intersect a finite segment, ignoring the back of the terrain and skirts.
function hit({points,indices},x,y,z,dx,dy,dz,limit) {
  let closest=limit;
  for(let i=0;i<indices.length;i+=3){
    const a=indices[i]*3,b=indices[i+1]*3,c=indices[i+2]*3;
    const ax=points[a],ay=points[a+1],az=points[a+2];
    const ux=points[b]-ax,uy=points[b+1]-ay,uz=points[b+2]-az;
    const vx=points[c]-ax,vy=points[c+1]-ay,vz=points[c+2]-az;
    const px=dy*vz-dz*vy,py=dz*vx-dx*vz,pz=dx*vy-dy*vx;
    const det=ux*px+uy*py+uz*pz;
    if(det<=1e-9)continue;
    const tx=x-ax,ty=y-ay,tz=z-az,s=tx*px+ty*py+tz*pz;
    if(s<0||s>det)continue;
    const qx=ty*uz-tz*uy,qy=tz*ux-tx*uz,qz=tx*uy-ty*ux;
    const t=dx*qx+dy*qy+dz*qz;
    if(t<0||s+t>det)continue;
    const distance=(vx*qx+vy*qy+vz*qz)/det;
    if(distance>=0&&distance<closest)closest=distance;
  }
  return closest;
}

export function labelAltitude(tiles,eye,{base,up,lon,lat,elevation=0}){
  const [x,y,z]=base,[nx,ny,nz]=up;
  // A vertical ray from well above Switzerland locates the label anchor.
  let depth=6000;
  for(const tile of tiles){
    const [w,s,e,n]=tile.bounds;
    if(lon<w||lon>e||lat<s||lat>n)continue;
    depth=hit(tile,x+6000*nx,y+6000*ny,z+6000*nz,-nx,-ny,-nz,depth);
  }
  if(depth===6000)return;
  const height=Math.max(elevation,6000-depth)+45;
  const dx=x+nx*height-eye[0],dy=y+ny*height-eye[1],dz=z+nz*height-eye[2];
  const distance=Math.hypot(dx,dy,dz),limit=distance-25;
  if(limit<=0)return height/1000;
  const rx=dx/distance,ry=dy/distance,rz=dz/distance;
  for(const tile of tiles){
    const [cx,cy,cz,r]=tile.sphere;
    const a=cx-eye[0],b=cy-eye[1],c=cz-eye[2];
    const t=Math.max(0,Math.min(limit,a*rx+b*ry+c*rz));
    if((a-t*rx)**2+(b-t*ry)**2+(c-t*rz)**2>r*r)continue;
    if(hit(tile,eye[0],eye[1],eye[2],rx,ry,rz,limit)<limit)return;
  }
  return height/1000;
}
