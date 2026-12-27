import { CoverMipReply, CoverMipRequest, buildCoverMips } from './coverMips';

/** Runs buildCoverMips off the main thread; see CoverMipper. */
self.onmessage = (event: MessageEvent<CoverMipRequest>) => {
    const { id, texels, size } = event.data;
    const reply: CoverMipReply = { id, mips: buildCoverMips(texels, size).slice(1) };
    self.postMessage(reply, { transfer: reply.mips.map(m => m.data.buffer as ArrayBuffer) });
};
