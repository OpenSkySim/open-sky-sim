import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { trackGpuMemory } from './gpuMemory';

/** A context that only knows its bindings; every constant is a number of its own. */
function fakeGl() {
    const constants = new Map<string, number>([
        ['TEXTURE_CUBE_MAP_POSITIVE_X', 0x8515], ['TEXTURE_CUBE_MAP_NEGATIVE_Z', 0x851A],
    ]);
    const bound = new Map<number, object | null>();
    const nop = () => { };
    const own: Record<string, unknown> = {
        getParameter: (p: number) => bound.get(p) ?? null,
        bufferData: nop, deleteBuffer: nop, texStorage2D: nop, texStorage3D: nop,
        texImage2D: nop, texImage3D: nop, deleteTexture: nop,
    };
    const gl = new Proxy(own, {
        get: (o, k: string) => {
            if (k in o) return o[k];
            if (!constants.has(k)) constants.set(k, 1 + constants.size);
            return constants.get(k);
        },
    }) as unknown as WebGL2RenderingContext;
    return { gl, bind: (binding: number, object: object | null) => bound.set(binding, object) };
}

describe('trackGpuMemory', () => {
    it('counts mesh buffers, once each, until they are deleted', () => {
        const { gl, bind } = fakeGl();
        const memory = trackGpuMemory(gl);
        const a = {} as WebGLBuffer, b = {} as WebGLBuffer;
        bind(gl.ARRAY_BUFFER_BINDING, a);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(10), gl.STATIC_DRAW);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(20), gl.STATIC_DRAW);
        bind(gl.COPY_WRITE_BUFFER_BINDING, b);
        gl.bufferData(gl.COPY_WRITE_BUFFER, 1000, gl.STATIC_DRAW);
        assert.equal(memory.meshBytes, 1080);
        gl.bufferData(gl.UNIFORM_BUFFER, 512, gl.STATIC_DRAW);
        assert.equal(memory.meshBytes, 1080);
        gl.deleteBuffer(a);
        gl.deleteBuffer(a);
        assert.equal(memory.meshBytes, 1000);
    });

    it('counts textures with their mips, layers and faces', () => {
        const { gl, bind } = fakeGl();
        const memory = trackGpuMemory(gl);
        const flat = {} as WebGLTexture, array = {} as WebGLTexture, cube = {} as WebGLTexture;
        bind(gl.TEXTURE_BINDING_2D, flat);
        gl.texStorage2D(gl.TEXTURE_2D, 3, gl.RGBA8, 4, 4);
        assert.equal(memory.textureBytes, (16 + 4 + 1) * 4);
        gl.deleteTexture(flat);
        bind(gl.TEXTURE_BINDING_2D_ARRAY, array);
        gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 2, gl.R8, 4, 4, 8);
        assert.equal(memory.textureBytes, (16 + 4) * 8);
        gl.deleteTexture(array);
        bind(gl.TEXTURE_BINDING_CUBE_MAP, cube);
        gl.texStorage2D(gl.TEXTURE_CUBE_MAP, 1, gl.RGBA16F, 2, 2);
        assert.equal(memory.textureBytes, 6 * 4 * 8);
        gl.deleteTexture(cube);
        assert.equal(memory.textureBytes, 0);
    });

    it('replaces an image given again', () => {
        const { gl, bind } = fakeGl();
        const memory = trackGpuMemory(gl);
        bind(gl.TEXTURE_BINDING_2D, {});
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 8, 8, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, { width: 4, height: 4 } as ImageBitmap);
        assert.equal(memory.textureBytes, 64);
    });
});
