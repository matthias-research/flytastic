"""Build local 10 km address tiles from the official swisstopo LV95 CSV ZIP."""
import csv
import gzip
import hashlib
import io
import json
import sys
import zipfile
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "https://data.geo.admin.ch/ch.swisstopo.amtliches-gebaeudeadressverzeichnis/amtliches-gebaeudeadressverzeichnis_ch/amtliches-gebaeudeadressverzeichnis_ch_2056.csv.zip"
archive = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / ".local/swiss-addresses.csv.zip"
output = ROOT / "public/house-numbers"

with archive.open("rb") as source:
    digest = hashlib.file_digest(source, "sha256").hexdigest()

buildings = defaultdict(list)
with zipfile.ZipFile(archive) as zipped:
    (name,) = [n for n in zipped.namelist() if n.endswith(".csv")]
    with io.TextIOWrapper(zipped.open(name), encoding="utf-8-sig", newline="") as source:
        for row in csv.DictReader(source, delimiter=";"):
            if row["ADR_STATUS"] != "real" or row["ADR_OFFICIAL"] != "true":
                continue
            number = row["ADR_NUMBER"].strip()
            egid = int(row["BDG_EGID"] or 0)
            if not number or egid <= 0:
                continue
            # Use the same Swiss grid in metres as the flight camera.
            x = round(float(row["ADR_EASTING"])) - 2000000
            y = round(float(row["ADR_NORTHING"])) - 1000000
            buildings[egid].append((number, x, y))

if len(buildings) < 2000000:
    raise ValueError("Unexpected address coverage")

tiles = defaultdict(dict)
for egid, entrances in buildings.items():
    # A roof centre and its entrance may straddle a cell boundary. Replicate
    # edge records so a building only needs a lookup in its own cell.
    value = entrances[0][0] if len(entrances) == 1 else sorted(entrances)
    for _, x, y in entrances:
        for i in range((x-100)//10000, (x+100)//10000+1):
            for j in range((y-100)//10000, (y+100)//10000+1):
                tiles[f"{i}-{j}"][egid] = value

output.mkdir(parents=True, exist_ok=True)
for key, tile in sorted(tiles.items()):
    data = json.dumps(tile, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    (output / f"{key}.gz").write_bytes(gzip.compress(data, compresslevel=6, mtime=0))

manifest = {
    "source": SOURCE,
    "attribution": "©swisstopo",
    "terms": "https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices",
    "archiveModified": datetime.fromtimestamp(archive.stat().st_mtime, timezone.utc).isoformat(),
    "sha256": digest,
    "buildings": len(buildings),
    "entrances": sum(map(len, buildings.values())),
    "tiles": sorted(tiles),
}
(output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
print(f"Prepared {len(tiles)} tiles for {len(buildings)} buildings")
