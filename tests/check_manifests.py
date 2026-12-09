#!/usr/bin/env python3
"""Validate sidecar plugin manifests: protocol, runtime, identity and methods."""
import json
import pathlib

for manifest in sorted(pathlib.Path('plugins').glob('*/plugin.json')):
    spec = json.loads(manifest.read_text())
    assert spec.get('protocol') == 1, f"{manifest}: protocol must be 1"
    assert spec.get('runtime') in (None, 'cargo', 'command'), f"{manifest}: bad runtime"
    for key in ('id', 'version', 'name'):
        assert spec.get(key), f"{manifest}: missing {key}"
    assert isinstance(spec.get('methods'), list) and spec['methods'], f"{manifest}: methods required"
print('sidecar manifests OK:', ', '.join(sorted(m.parent.name for m in pathlib.Path('plugins').glob('*/plugin.json'))))
