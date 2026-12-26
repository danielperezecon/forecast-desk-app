"""Check every saved layer, including files hidden by a later layer."""
import gzip
import json
from pathlib import Path
import sys
import tarfile

marker = Path('app/.env.production').read_bytes().strip()
if len(marker) < 32:
    raise SystemExit('Missing exclusion marker')

with tarfile.open(sys.argv[1]) as archive:
    records = json.load(archive.extractfile('manifest.json'))
    layers = {path for record in records for path in record['Layers']}
    if not layers:
        raise SystemExit('No image layers')
    for path in layers | {record['Config'] for record in records}:
        stream = archive.extractfile(path)
        signature = stream.read(4)
        stream.seek(0)
        if signature.startswith(b'\x1f\x8b'):
            stream = gzip.GzipFile(fileobj=stream)
        if path in layers:
            with tarfile.open(fileobj=stream, mode='r:') as layer:
                for member in layer:
                    if marker in member.name.encode() or (member.isfile() and marker in layer.extractfile(member).read()):
                        raise SystemExit('Excluded input in image')
        elif marker in stream.read():
            raise SystemExit('Excluded input in image configuration')
    print('Excluded marker absent in', len(layers), 'distinct layers and all image configs')
