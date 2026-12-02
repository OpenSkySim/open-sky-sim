#!/usr/bin/env python3
"""Serve the Lowpoly Hangar locally with storage: what the published Hangar keeps in its database
(paint shapes, skins, sections, reference placements) is kept here as JSON files, so it survives a
reload and the build tools can read it.

    python hangar_server.py [PORT]        (default 8000; serves this folder)

Storage lives in db/<collection path>/<doc id>.json next to this file, e.g.
db/aircraft/su25utg/skins/<skin id>.json. The page talks to it at /db/:

    GET    /db/                      {"db": true}   (the page checks this to switch storage on)
    GET    /db/<collection>          [{"id": ..., "data": {...}}, ...]
    PUT    /db/<collection>/<id>     body: the document (JSON object)
    DELETE /db/<collection>/<id>
"""
from __future__ import annotations

import json
import re
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
DB = HERE / 'db'
SEG = re.compile(r'^[A-Za-z0-9_\-.~:@+]{1,200}$')


def _parts(url_path: str) -> list[str] | None:
    """The path segments after /db/, or None when one is not a safe name."""
    rest = url_path.split('?', 1)[0][len('/db/'):].strip('/')
    parts = [p for p in rest.split('/') if p]
    if any(not SEG.match(p) or p in ('.', '..') for p in parts):
        return None
    return parts


class Handler(SimpleHTTPRequestHandler):
    def _json(self, code: int, body) -> None:
        data = json.dumps(body).encode('utf8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if not self.path.startswith('/db/'):
            return super().do_GET()
        parts = _parts(self.path)
        if parts is None:
            return self._json(400, {'error': 'bad path'})
        if not parts:
            return self._json(200, {'db': True})
        if len(parts) % 2 == 0:                      # collections have an odd number of segments
            return self._json(400, {'error': 'not a collection'})
        folder = DB.joinpath(*parts)
        docs = []
        if folder.is_dir():
            for f in sorted(folder.glob('*.json')):
                try:
                    docs.append({'id': f.stem, 'data': json.loads(f.read_text(encoding='utf8'))})
                except (OSError, ValueError):
                    pass
        return self._json(200, docs)

    def do_PUT(self):
        parts = _parts(self.path) if self.path.startswith('/db/') else None
        if not parts or len(parts) % 2:
            return self._json(400, {'error': 'not a document'})
        try:
            body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'null')
        except ValueError:
            return self._json(400, {'error': 'not JSON'})
        if not isinstance(body, dict):
            return self._json(400, {'error': 'a document is a JSON object'})
        f = DB.joinpath(*parts[:-1]) / f'{parts[-1]}.json'
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(body, indent=1), encoding='utf8')
        return self._json(200, {'ok': True})

    def do_DELETE(self):
        parts = _parts(self.path) if self.path.startswith('/db/') else None
        if not parts or len(parts) % 2:
            return self._json(400, {'error': 'not a document'})
        f = DB.joinpath(*parts[:-1]) / f'{parts[-1]}.json'
        f.unlink(missing_ok=True)
        return self._json(200, {'ok': True})

    def end_headers(self):
        if not self.path.startswith('/db/'):
            self.send_header('Cache-Control', 'no-cache')   # re-baked models show without a hard reload
        super().end_headers()


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    server = ThreadingHTTPServer(('127.0.0.1', port), partial(Handler, directory=str(HERE)))
    print(f'Lowpoly Hangar on http://localhost:{port} (storage in {DB})', flush=True)
    server.serve_forever()
