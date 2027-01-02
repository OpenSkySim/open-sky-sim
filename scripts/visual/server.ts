/**
 * Serves one build of the game to the visual check: its own output folder,
 * and the baked terrain straight from the repo as tools/modserver.ts does.
 * Not that server itself: it always serves dist/, which any other session may
 * be rebuilding, and its imported aircraft differ from machine to machine.
 */
import fs from 'node:fs';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import path from 'node:path';
import * as tfs from '../../tools/bake/tileFs';

const TYPES: Record<string, string> = {
    '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
};
/** Baked files stored gzipped, inflated by the browser (see modserver's setTileHeaders). */
const GZIPPED = new Set(['.ptm', '.ptx', '.ptr', '.pfl', '.pbh', '.pbd', '.pbr', '.ptw']);
const TERRAIN = /^\/assets\/(planet|terrain|terrain-[a-z0-9-]+)\//;

export function serveBuild(root: string, dist: string): Promise<{ url: string; close: () => void }> {
    const server = http.createServer((req, res) => {
        // Isolated, as the shared-memory link to the sim worker needs.
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        try {
            const name = decodeURIComponent((req.url ?? '/').split('?')[0]);
            const base = TERRAIN.test(name) ? root : dist;
            const file = path.resolve(base, '.' + (name === '/' ? '/index.html' : name));
            if (!file.startsWith(base + path.sep) || !tfs.existsSync(file) || !tfs.statSync(file).isFile()) {
                res.writeHead(404).end();
                return;
            }
            const ext = path.extname(file);
            res.setHeader('Content-Type', TYPES[ext] ?? 'application/octet-stream');
            if (GZIPPED.has(ext)) {
                res.setHeader('Content-Encoding', 'gzip');
            }
            res.end(tfs.readFileSync(file));
        } catch (err) {
            console.error(`[visual] ${req.url}: ${(err as Error).message}`);
            res.writeHead(500).end();
        }
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve({
            url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
            close: () => {
                server.close();
                server.closeAllConnections();
            },
        }));
    });
}

export function requireBuild(dist: string): void {
    if (!fs.existsSync(path.join(dist, 'index.html'))) {
        throw new Error(`no build in ${dist}; run without --no-build`);
    }
}
