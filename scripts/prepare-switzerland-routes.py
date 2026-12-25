"""Generate tiled route overlays from a Geofabrik Switzerland PBF.
Install: python -m pip install --target .local/osm-python osmium==4.4.0
Run: python scripts/prepare-switzerland-routes.py [.local/switzerland-latest.osm.pbf]
"""
import sys, json, math, gzip, hashlib
from pathlib import Path
from datetime import datetime, timezone
from collections import Counter, defaultdict
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / '.local/osm-python'))
import osmium
SOURCE = Path(sys.argv[1]) if len(sys.argv)>1 else ROOT / '.local/switzerland-latest.osm.pbf'
OUT = ROOT / 'public/overlays/routes'
STEP = 0.1
ROAD = {'motorway':'motorway','trunk':'motorway','primary':'primary','secondary':'secondary','tertiary':'secondary','residential':'local','living_street':'local','unclassified':'local'}
RAIL = {'rail','narrow_gauge','light_rail','tram','funicular'}
BAD = {'private','no'}

def classify(tags, memberships=()):
    if tags.get('area')=='yes' or tags.get('indoor')=='yes': return []
    highway=tags.get('highway','').removesuffix('_link')
    base='rail' if tags.get('railway') in RAIL else ROAD.get(highway)
    foot=tags.get('foot',tags.get('access')) not in BAD
    if not base and highway in {'path','footway','steps','track'} and foot and tags.get('footway') not in {'sidewalk','crossing'}:
        if highway=='path' or any(tags.get(k) for k in ('sac_scale','trail_visibility')) or tags.get('hiking')=='yes' or 'trails' in memberships: base='trails'
    if base and tags.get('tunnel','no')!='no': base='tunnels'
    layers=[base] if base else []
    if 'trails' in memberships and foot and 'trails' not in layers: layers.append('trails')
    cycle=highway=='cycleway' or 'cycle' in memberships or any(k.startswith('cycleway') and v not in {'no','none','separate'} for k,v in tags.items())
    if cycle and tags.get('bicycle',tags.get('access')) not in BAD: layers.append('cycle')
    if tags.get('piste:type')=='downhill' or 'pistes' in memberships: layers.append('pistes')
    return layers

class Relations(osmium.SimpleHandler):
    def __init__(self):
        super().__init__(); self.relations={}; self.memberships=defaultdict(set)
    def relation(self,r):
        tags=dict(r.tags)
        layer={'bicycle':'cycle','mtb':'cycle','hiking':'trails','foot':'trails'}.get(tags.get('route'))
        if tags.get('piste:type')=='downhill': layer='pistes'
        members=[(m.type,m.ref) for m in r.members if m.type in {'w','r'}]
        # Store all child relation links so route superrelations can be expanded.
        self.relations[r.id]=(layer,members)
    def expand(self):
        for rid,(layer,_) in self.relations.items():
            if not layer: continue
            todo=[rid]; seen=set()
            while todo:
                current=todo.pop()
                if current in seen: continue
                seen.add(current)
                for kind,ref in self.relations.get(current,(None,[]))[1]:
                    if kind=='w': self.memberships[ref].add(layer)
                    else: todo.append(ref)

class Ways(osmium.SimpleHandler):
    def __init__(self,memberships):
        super().__init__(); self.memberships=memberships; self.tiles=defaultdict(list); self.counts=Counter(); self.count=0
    def way(self,w):
        tags=dict(w.tags); layers=classify(tags,self.memberships.get(w.id,()))
        if not layers: return
        coordinates=[]
        for n in w.nodes:
            if not n.location.valid(): raise ValueError(f'Missing coordinates on way {w.id}')
            coordinates.extend([round(n.lon,7),round(n.lat,7)])
        if len(coordinates)<4: return
        # Assign a way to every cell crossed by a segment, including long segments.
        cells=set()
        for i in range(2,len(coordinates),2):
            x0,y0,x1,y1=coordinates[i-2:i+2]
            for x in range(math.floor(min(x0,x1)*10),math.floor(max(x0,x1)*10)+1):
                for y in range(math.floor(min(y0,y1)*10),math.floor(max(y0,y1)*10)+1): cells.add((x,y))
        way={'id':w.id,'tags':tags,'layers':layers,'coordinates':coordinates}
        for cell in cells: self.tiles[cell].append(way)
        self.counts.update(layers); self.count+=1

print('Reading route relation memberships...',flush=True)
relations=Relations(); relations.apply_file(str(SOURCE)); relations.expand()
print(f'{len(relations.memberships):,} route member ways; reading geometry...',flush=True)
ways=Ways(relations.memberships); ways.apply_file(str(SOURCE),locations=True,idx='flex_mem')
if ways.count<100000 or any(ways.counts[k]==0 for k in ['motorway','primary','secondary','local','rail','tunnels','trails','cycle','pistes']): raise ValueError('Incomplete national extract')
with osmium.io.Reader(str(SOURCE)) as reader:
    timestamp=reader.header().get('osmosis_replication_timestamp')
source={'url':'https://download.geofabrik.de/europe/switzerland-latest.osm.pbf','provider':'Geofabrik / OpenStreetMap','sourceBaseVersion':timestamp,'retrievedAt':datetime.fromtimestamp(SOURCE.stat().st_mtime,timezone.utc).isoformat(),'sha256':hashlib.file_digest(SOURCE.open('rb'),'sha256').hexdigest(),'attribution':'© OpenStreetMap contributors','attributionUrl':'https://www.openstreetmap.org/copyright','license':'ODbL-1.0','licenseUrl':'https://opendatacommons.org/licenses/odbl/1-0/'}
OUT.mkdir(parents=True,exist_ok=True)
manifest={'format':'flytastic-route-index-v1','source':source,'step':STEP,'count':ways.count,'counts':dict(ways.counts),'tiles':{}}
for (x,y),items in sorted(ways.tiles.items()):
    key=f'{x}-{y}'
    raw=json.dumps({'format':'flytastic-ways-v1','ways':items},ensure_ascii=False,separators=(',',':')).encode()
    data=gzip.compress(raw,mtime=0)
    # Content addressing prevents an old index fetching tiles from a new snapshot.
    name=f'{key}-{hashlib.sha256(data).hexdigest()[:16]}.json.gz'
    (OUT/name).write_bytes(data)
    manifest['tiles'][key]={'file':name,'count':len(items),'bytes':len(data),'layers':sorted({layer for way in items for layer in way['layers']})}
(OUT/'index.json').write_text(json.dumps(manifest,ensure_ascii=False,separators=(',',':'))+'\n',encoding='utf-8')
print(json.dumps({'ways':ways.count,'layers':dict(ways.counts),'tiles':len(ways.tiles),'compressedBytes':sum(t['bytes'] for t in manifest['tiles'].values())}),flush=True)
