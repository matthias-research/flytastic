// A curved roof with more than 5,000 triangles and 800 planar editing faces.
export function curvedHouse({segments=64,rings=40}={}) {
  const origin=[6378137,0,0],point=(ring,segment)=>{
    const theta=ring*Math.PI/(2*rings),phi=segment*2*Math.PI/segments;
    return [origin[0]+12*Math.cos(theta),12*Math.sin(theta)*Math.cos(phi),12*Math.sin(theta)*Math.sin(phi)];
  },triangles=[];
  for(let ring=0;ring<rings;ring++)for(let segment=0;segment<segments;segment++){
    const a=point(ring,segment),b=point(ring+1,segment),c=point(ring+1,segment+1),d=point(ring,segment+1);
    triangles.push({points:[a,b,c],color:[.65,.63,.58]});
    if(ring)triangles.push({points:[a,c,d],color:[.65,.63,.58]});
  }
  return triangles;
}
