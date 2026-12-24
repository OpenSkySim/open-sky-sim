import { buildPatches } from './buildingBuild';
import { BuildingReply, BuildingRequest } from './buildingBuilder';
import { decodePbh } from './pbh';

/** Extrudes a tile's buildings off the main thread; see BuildingBuilder. */
self.onmessage = (event: MessageEvent<BuildingRequest>) => {
    const { id, bytes } = event.data;
    let reply: BuildingReply;
    try {
        reply = { id, patches: buildPatches(decodePbh(bytes)) };
    } catch (err) {
        reply = { id, error: String(err) };
    }
    const transfer = (reply.patches ?? []).flatMap(p => Object.values(p)
        .flatMap(v => (ArrayBuffer.isView(v) ? [v.buffer as ArrayBuffer] : [])));
    self.postMessage(reply, { transfer });
};
