/** A headless Chrome of its own, driven over the DevTools protocol. */
import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PLACES = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium',
];
const START_MS = 20_000;

type Message = { id?: number; result?: any; error?: { message: string }; method?: string; params?: any; sessionId?: string };

export interface Page {
    evaluate<T>(expression: string): Promise<T>;
    /** Uncaught errors the page has thrown. */
    errors: string[];
    close(): Promise<void>;
}

export class Chrome {
    private nextId = 1;
    private readonly waiting = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void }>();
    private readonly listeners = new Map<string, (m: Message) => void>();

    private constructor(private readonly process: ChildProcess, private readonly socket: WebSocket, private readonly profile: string) {
        socket.addEventListener('message', e => this.receive(JSON.parse(String(e.data)) as Message));
        socket.addEventListener('close', () => {
            for (const w of this.waiting.values()) {
                w.reject(new Error('Chrome went away'));
            }
            this.waiting.clear();
        });
    }

    static async launch(profile: string): Promise<Chrome> {
        const exe = process.env.CHROME ?? PLACES.find(p => fs.existsSync(p));
        if (exe === undefined) {
            throw new Error('no Chrome found; set CHROME to its path');
        }
        fs.mkdirSync(profile, { recursive: true });
        const child = spawn(exe, [
            '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
            '--no-first-run', '--no-default-browser-check', '--mute-audio', '--force-color-profile=srgb',
            // Pages side by side all draw at full rate.
            '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
            // The game and nothing else: no page here talks to the internet.
            '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
            'about:blank',
        ], { stdio: 'ignore' });
        const portFile = path.join(profile, 'DevToolsActivePort');
        const deadline = Date.now() + START_MS;
        for (;;) {
            const lines = fs.existsSync(portFile) ? fs.readFileSync(portFile, 'utf8').split('\n') : [];
            if (lines.length >= 2) {
                const socket = new WebSocket(`ws://127.0.0.1:${lines[0].trim()}${lines[1].trim()}`);
                await new Promise((resolve, reject) => {
                    socket.addEventListener('open', resolve, { once: true });
                    socket.addEventListener('error', () => reject(new Error('cannot reach Chrome')), { once: true });
                });
                return new Chrome(child, socket, profile);
            }
            if (Date.now() > deadline || child.exitCode !== null) {
                child.kill();
                throw new Error('Chrome did not start');
            }
            await new Promise(r => setTimeout(r, 50));
        }
    }

    private receive(m: Message): void {
        if (m.id === undefined) {
            this.listeners.get(m.sessionId ?? '')?.(m);
            return;
        }
        const w = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        if (m.error) {
            w?.reject(new Error(m.error.message));
        } else {
            w?.resolve(m.result);
        }
    }

    private send(method: string, params: object = {}, sessionId?: string): Promise<any> {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.waiting.set(id, { resolve, reject });
            this.socket.send(JSON.stringify({ id, method, params, sessionId }));
        });
    }

    /** Open `url` in a browser context of its own, `before` run ahead of the page's code. */
    async open(url: string, width: number, height: number, before: string): Promise<Page> {
        const { browserContextId } = await this.send('Target.createBrowserContext');
        const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', browserContextId, width, height });
        const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
        const errors: string[] = [];
        this.listeners.set(sessionId, m => {
            if (m.method === 'Runtime.exceptionThrown') {
                const d = m.params.exceptionDetails;
                errors.push(d.exception?.description ?? d.text);
            }
        });
        await this.send('Runtime.enable', {}, sessionId);
        await this.send('Page.enable', {}, sessionId);
        await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
        await this.send('Page.addScriptToEvaluateOnNewDocument', { source: before }, sessionId);
        await this.send('Page.navigate', { url }, sessionId);
        return {
            errors,
            evaluate: async <T>(expression: string) => {
                const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
                if (r.exceptionDetails) {
                    throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
                }
                return r.result.value as T;
            },
            close: async () => {
                this.listeners.delete(sessionId);
                await this.send('Target.disposeBrowserContext', { browserContextId });
            },
        };
    }

    async close(): Promise<void> {
        const gone = new Promise(r => this.process.once('exit', r));
        await this.send('Browser.close').catch(() => undefined);
        await Promise.race([gone, new Promise(r => setTimeout(r, 5000))]);
        this.process.kill();
        // Windows lets go of the profile's files a moment after the exit.
        fs.rmSync(this.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
}
