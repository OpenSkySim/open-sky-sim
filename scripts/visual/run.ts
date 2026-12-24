/**
 * The visual check: does the game still look the way it did?
 *
 *   npm run visual:baseline   build the working tree, keep its frames
 *   npm run visual:check      build it again, compare with the kept ones
 *
 * Options, after `--`: `--views city,coast` for some of the views,
 * `--no-build` to use the last build, `--jobs 1` for one page at a time.
 * Exits 1 when a view is under the limits (compare.ts). Frames and the
 * comparison pictures (baseline | now | difference) go to .tmp/visual/.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { Chrome } from './chrome';
import { Frame, compareFrames, differenceFrame, failures } from './compare';
import { preparePage } from './page';
import { requireBuild, serveBuild } from './server';
import { FIXED_SETTINGS, FRAME, VIEWS, View } from './views';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, '.tmp', 'visual');
const DIST = path.join(OUT, 'dist');
const BASELINE = path.join(OUT, 'baseline');
const CURRENT = path.join(OUT, 'current');
const COMPARED = path.join(OUT, 'compared');

const LOAD_MS = 150_000;
const SETTLE_MS = 90_000;
/** Drawn figures unchanged this long: every fade and rebuild has run out. */
const QUIET_MS = 2_500;
/** Frames on the counted clock before the capture: the cloud passes blend over a few dozen. */
const SETTLE_FRAMES = 60;

/** Game time after a view's key, for the camera to get there. */
const KEY_MS = 2_000;

interface Shot {
    gpu: string;
    commit: string;
    /** The view and all else the frame depends on besides the code. */
    setup: string;
    calls: number;
    triangles: number;
    seconds: number;
}

function commit(): string {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
    return git('rev-parse', '--short', 'HEAD') + (git('status', '--porcelain', '--', 'src', 'assets') ? '+changes' : '');
}

function setupOf(view: View): string {
    return JSON.stringify([view, FIXED_SETTINGS, FRAME, SETTLE_FRAMES]);
}

function build(): void {
    console.log('[visual] building...');
    const r = spawnSync('npx', ['webpack', '--mode=development', '--output-path', `"${DIST}"`, '--stats=errors-only'],
        { cwd: ROOT, stdio: 'inherit', shell: true });
    if (r.status !== 0) {
        throw new Error('the build failed');
    }
}

async function shoot(chrome: Chrome, base: string, view: View, dir: string): Promise<Shot> {
    const started = Date.now();
    const settings = { ...FIXED_SETTINGS, ...view.settings };
    // tsx names functions through a helper the page does not have.
    const before = `globalThis.__name ??= f => f; (${preparePage.toString()})(${JSON.stringify(settings)}, ${SETTLE_FRAMES});`;
    const page = await chrome.open(base + (view.camera ? `?${view.camera}` : ''), FRAME.width, FRAME.height, before);
    try {
        const deadline = Date.now() + LOAD_MS;
        while (!await page.evaluate<boolean>('globalThis.__visual?.ready() ?? false')) {
            if (Date.now() > deadline) {
                const label = await page.evaluate<string>('document.getElementById("boot-progress-label")?.textContent ?? ""');
                throw new Error(`did not load in ${LOAD_MS / 1000} s, at "${label}"`);
            }
            await new Promise(r => setTimeout(r, 250));
        }
        // The readout shows this machine's speed, which is not the look.
        await page.evaluate('void (globalThis.__perfHud.enabled = false)');
        if (view.key) {
            await page.evaluate(`void document.body.dispatchEvent(new KeyboardEvent('keydown', { code: '${view.key}', key: '${view.key}', bubbles: true }))`);
            await page.evaluate(`void __visual.pass(${KEY_MS})`);
        }
        const unsettled = await page.evaluate<string | undefined>(`__visual.settle(${QUIET_MS}, ${SETTLE_MS})`);
        if (unsettled) {
            throw new Error(unsettled);
        }
        const png = await page.evaluate<string>('__visual.capture()');
        const { calls, triangles } = await page.evaluate<{ calls: number; triangles: number }>('__visual.drawn()');
        const gpu = await page.evaluate<string>(`(() => { const gl = document.createElement('canvas').getContext('webgl2');
            return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL); })()`);
        const shot: Shot = { gpu, commit: commit(), setup: setupOf(view), calls, triangles, seconds: Math.round((Date.now() - started) / 1000) };
        fs.writeFileSync(path.join(dir, `${view.name}.png`), Buffer.from(png.slice(png.indexOf(',') + 1), 'base64'));
        fs.writeFileSync(path.join(dir, `${view.name}.json`), JSON.stringify(shot, null, 2));
        return shot;
    } catch (err) {
        const thrown = page.errors.length > 0 ? `; the page threw: ${page.errors[0].split('\n')[0]}` : '';
        throw new Error((err as Error).message + thrown);
    } finally {
        await page.close();
    }
}

async function readFrame(file: string): Promise<Frame> {
    const { data, info } = await sharp(file).flatten({ background: '#000' }).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, data };
}

/** Compare one view with its baseline, write the picture, and say what is wrong with it. */
async function check(view: View, now: Shot): Promise<string[]> {
    const file = (dir: string, ext: string) => path.join(dir, `${view.name}.${ext}`);
    if (!fs.existsSync(file(BASELINE, 'json'))) {
        return ['has no baseline'];
    }
    const then = JSON.parse(fs.readFileSync(file(BASELINE, 'json'), 'utf8')) as Shot;
    if (then.setup !== now.setup) {
        return ['the view or its settings changed since the baseline'];
    }
    if (then.gpu !== now.gpu) {
        return [`the baseline is from another GPU (${then.gpu})`];
    }
    const a = await readFrame(file(BASELINE, 'png')), b = await readFrame(file(CURRENT, 'png'));
    const c = compareFrames(a, b);
    const raw = { raw: { width: a.width, height: a.height, channels: 3 as const } };
    await sharp({ create: { width: a.width * 3, height: a.height, channels: 3, background: '#000' } }).composite([
        { input: Buffer.from(a.data), ...raw, left: 0, top: 0 },
        { input: Buffer.from(b.data), ...raw, left: a.width, top: 0 },
        { input: Buffer.from(differenceFrame(a, b).data), ...raw, left: a.width * 2, top: 0 },
    ]).png().toFile(file(COMPARED, 'png'));
    const bad = failures(c);
    console.log(`${bad.length > 0 ? 'FAIL' : 'ok  '} ${view.name.padEnd(14)} ${(c.ssim * 100).toFixed(2)}% alike, `
        + `${c.changedCells}/${c.cells} cells changed, draws ${then.calls} -> ${now.calls}, `
        + `triangles ${(then.triangles / 1000).toFixed(0)}K -> ${(now.triangles / 1000).toFixed(0)}K (baseline ${then.commit})`);
    return bad;
}

async function main(): Promise<void> {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: { views: { type: 'string' }, 'no-build': { type: 'boolean' }, jobs: { type: 'string', default: '3' } },
    });
    const mode = positionals[0];
    if (mode !== 'baseline' && mode !== 'check') {
        throw new Error('say "baseline" or "check"');
    }
    const names = values.views?.split(',');
    const unknown = names?.filter(n => !VIEWS.some(v => v.name === n)) ?? [];
    if (unknown.length > 0) {
        throw new Error(`no view "${unknown.join('", "')}"; there are ${VIEWS.map(v => v.name).join(', ')}`);
    }
    const jobs = Math.max(1, Math.floor(Number(values.jobs)) || 1);
    const views = VIEWS.filter(v => names?.includes(v.name) ?? true);
    const dir = mode === 'baseline' ? BASELINE : CURRENT;
    for (const d of [BASELINE, CURRENT, COMPARED]) {
        fs.mkdirSync(d, { recursive: true });
    }
    if (values['no-build']) {
        requireBuild(DIST);
    } else {
        build();
    }

    const server = await serveBuild(ROOT, DIST);
    const chrome = await Chrome.launch(path.join(OUT, `profile-${process.pid}`));
    const problems: string[] = [];
    try {
        const queue = [...views];
        await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => {
            for (let view = queue.shift(); view !== undefined; view = queue.shift()) {
                try {
                    const shot = await shoot(chrome, server.url, view, dir);
                    if (mode === 'baseline') {
                        console.log(`kept ${view.name.padEnd(14)} draws ${shot.calls}, triangles ${(shot.triangles / 1000).toFixed(0)}K, ${shot.seconds} s`);
                    } else {
                        problems.push(...(await check(view, shot)).map(p => `${view.name}: ${p}`));
                    }
                } catch (err) {
                    problems.push(`${view.name}: ${(err as Error).message}`);
                }
            }
        }));
    } finally {
        await chrome.close();
        server.close();
    }
    if (problems.length > 0) {
        console.error(`\n${problems.join('\n')}`);
        process.exitCode = 1;
    }
    console.log(`\npictures: ${path.relative(ROOT, mode === 'baseline' ? BASELINE : COMPARED)}`);
}

main().catch(err => {
    console.error(`[visual] ${(err as Error).message}`);
    process.exitCode = 1;
});
