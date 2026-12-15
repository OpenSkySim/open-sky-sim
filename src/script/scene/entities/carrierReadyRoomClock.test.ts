import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { clockHandAngles } from './carrierReadyRoomClock';

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

describe('the ready room clock hands', () => {
    it('point at twelve at noon and midnight', () => {
        for (const h of [0, 12, 24]) {
            close(clockHandAngles(h).hour, 0);
            close(clockHandAngles(h).minute, 0);
        }
    });

    it('show quarter past three in the afternoon', () => {
        const { hour, minute } = clockHandAngles(15.25);
        close(hour, (2 * Math.PI * 3.25) / 12);
        close(minute, Math.PI / 2);
    });

    it('show half past nine in the evening', () => {
        const { hour, minute } = clockHandAngles(21.5);
        close(hour, (2 * Math.PI * 9.5) / 12);
        close(minute, Math.PI);
    });
});
