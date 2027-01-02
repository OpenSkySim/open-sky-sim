// Start the sim with one aircraft in headless Chrome and report how it sits: landed, crashed, strut compression,
// how far below the aircraft's origin each wheel reaches, and any page error. Uses the project's visual-test harness.
//
//   npx webpack --mode=development --output-path <dist>          (from the repo root)
//   node --import tsx .claude/skills/lowpoly-model/scripts/start_test.mts --dist <dist> --id <aircraft id>
//        [--mode runway] [--shot out.png] [--root <repo>]
//
// The aircraft must be listed in src/script/state/builtinPacks.ts of the build.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const arg = (name: string, fallback?: string) => {
    const i = process.argv.indexOf('--' + name);
    if (i > 0) return process.argv[i + 1];
    if (fallback === undefined) throw new Error(`missing --${name}`);
    return fallback;
};
const root = path.resolve(arg('root', process.cwd()));
const dist = path.resolve(arg('dist'));
const id = arg('id');
const mode = arg('mode', 'runway');
const shot = arg('shot', '');
const load = (file: string) => import(pathToFileURL(path.join(root, file)).href);
const { Chrome } = await load('scripts/visual/chrome.ts');
const { serveBuild } = await load('scripts/visual/server.ts');
const KEY = fs.readFileSync(path.join(root, 'src/script/config/settingsStorage.ts'), 'utf8').match(/STORAGE_KEY = '([^']+)'/)![1];

const server = await serveBuild(root, dist);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lowpoly-start-'));
const chrome: any = await Chrome.launch(profile);
const send = chrome.send.bind(chrome);
let session = '';
chrome.send = async (m: string, p: any, s: string) => {
    const r = await send(m, p, s);
    if (m === 'Target.attachToTarget') session = r.sessionId;
    return r;
};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const REPORT = `(()=>{const p=__player,g=p.modelLandingGear;const o={};p.flightModel.getStrutCompression(o);
const V=p.displayPosition.constructor;const wheels={};for(const n of ["NoseWheelL","MainWheelL","MainWheelR"]){
const m=g?.nodeMeshes(n)[0];if(!m)continue;m.updateMatrix();const a=m.geometry.attributes.position;let lo=1e9;const v=new V();
for(let i=0;i<a.count;i++){v.fromBufferAttribute(a,i).applyMatrix4(m.matrix).applyQuaternion(p.displayQuaternion).add(p.displayPosition);
lo=Math.min(lo,v.y);}wheels[n]={belowOrigin:+(p.displayPosition.y-lo).toFixed(3),lowest:+lo.toFixed(3)};}
return JSON.stringify({y:+p.displayPosition.y.toFixed(3),landed:p.isLanded,crashed:p.isCrashed,
speed:+p.velocityVector.length().toFixed(2),struts:o,wheels});})()`;

try {
    const settings = JSON.stringify({ aircraftId: id, spawnMode: mode, volume: 0, adaptiveDetail: true });
    const page = await chrome.open(server.url, 1280, 720, `localStorage.setItem('${KEY}', ${JSON.stringify(settings)});`);
    const booted = '!!globalThis.__player && (!document.getElementById("boot-progress-bottom") || '
        + 'getComputedStyle(document.getElementById("boot-progress-bottom")).visibility==="hidden" || '
        + '!document.getElementById("boot-progress-bottom").offsetParent)';
    const until = Date.now() + 120000;
    while (!await page.evaluate(booted)) {
        if (Date.now() > until) throw new Error('did not load: ' + page.errors.join(' | '));
        await sleep(300);
    }
    await sleep(5500);
    const key = (code: string, k: string, type = 'keydown') => page.evaluate(
        `void document.body.dispatchEvent(new KeyboardEvent('${type}',{code:'${code}',key:'${k}',bubbles:true,cancelable:true}))`);
    // outside view, swung round to the side and pulled in
    await key('F2', 'F2');
    await sleep(800);
    for (const [code, k] of [['Numpad4', '4'], ['NumpadMultiply', '*']]) {
        await key(code, k);
        await sleep(1500);
        await key(code, k, 'keyup');
    }
    console.log('START', id, mode, await page.evaluate(REPORT));
    if (shot) {
        const r = await send('Page.captureScreenshot', { format: 'png' }, session);
        fs.writeFileSync(shot, Buffer.from(r.data, 'base64'));
    }
    console.log('ERRORS', page.errors.length ? page.errors.join(' | ').slice(0, 600) : 'none');
} catch (e) {
    console.log('FAIL', id, mode, e);
    process.exitCode = 1;
} finally {
    await chrome.close();
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
