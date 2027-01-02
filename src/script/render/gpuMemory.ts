/**
 * Bytes held on the GPU by textures (render targets included) and by mesh
 * buffers, for the readout (perfHud.ts). three.js only counts objects, and the
 * terrain pages (tilePages.ts) make theirs without it, so the sizes are taken
 * where every one of them passes: the context's own allocation calls.
 *
 * They are the sizes asked for; what the driver pads is not known here. Not
 * counted: renderbuffers, uniform buffers, and compressed textures, of which
 * the game has none.
 */
export interface GpuMemory {
    textureBytes: number;
    meshBytes: number;
}

type GL = WebGL2RenderingContext;

/** The sized formats that are not 4 bytes a texel. */
const TEXEL_BYTES: ReadonlyArray<[bytes: number, formats: ReadonlyArray<keyof GL>]> = [
    [1, ['R8', 'R8_SNORM', 'R8I', 'R8UI']],
    [2, ['RG8', 'RG8_SNORM', 'RG8I', 'RG8UI', 'R16F', 'R16I', 'R16UI', 'RGB565', 'RGBA4', 'RGB5_A1', 'DEPTH_COMPONENT16']],
    [3, ['RGB8', 'SRGB8', 'RGB8_SNORM', 'RGB8I', 'RGB8UI']],
    [6, ['RGB16F', 'RGB16I', 'RGB16UI']],
    [8, ['RGBA16F', 'RGBA16I', 'RGBA16UI', 'RG32F', 'RG32I', 'RG32UI', 'DEPTH32F_STENCIL8']],
    [12, ['RGB32F', 'RGB32I', 'RGB32UI']],
    [16, ['RGBA32F', 'RGBA32I', 'RGBA32UI']],
];

/** Count what `gl` allocates from here on. Called before anything is uploaded. */
export function trackGpuMemory(gl: GL): GpuMemory {
    const memory: GpuMemory = { textureBytes: 0, meshBytes: 0 };
    const texelBytes = new Map<number, number>();
    for (const [bytes, formats] of TEXEL_BYTES) {
        for (const f of formats) texelBytes.set(gl[f] as number, bytes);
    }
    // Unsized formats, as texImage2D takes them with bytes.
    texelBytes.set(gl.RGB, 3).set(gl.LUMINANCE_ALPHA, 2).set(gl.LUMINANCE, 1).set(gl.ALPHA, 1);
    const bytesPerTexel = (format: number) => texelBytes.get(format) ?? 4;

    const buffers = new WeakMap<WebGLBuffer, number>();
    /** Bytes of each image of a texture, by face and level. */
    const textures = new WeakMap<WebGLTexture, Map<string, number>>();

    const isCubeFace = (target: number) =>
        target >= gl.TEXTURE_CUBE_MAP_POSITIVE_X && target <= gl.TEXTURE_CUBE_MAP_NEGATIVE_Z;
    const boundTexture = (target: number): WebGLTexture | null => gl.getParameter(
        target === gl.TEXTURE_2D ? gl.TEXTURE_BINDING_2D
            : target === gl.TEXTURE_3D ? gl.TEXTURE_BINDING_3D
                : target === gl.TEXTURE_2D_ARRAY ? gl.TEXTURE_BINDING_2D_ARRAY
                    : gl.TEXTURE_BINDING_CUBE_MAP);

    const setImage = (texture: WebGLTexture | null, face: number, level: number, bytes: number) => {
        if (!texture) return;
        let images = textures.get(texture);
        if (!images) textures.set(texture, images = new Map());
        const key = `${face}:${level}`;
        memory.textureBytes += bytes - (images.get(key) ?? 0);
        images.set(key, bytes);
    };
    /** Texels in `levels` of a mip chain; `depth` shrinks along only in a 3D texture. */
    const chainTexels = (target: number, levels: number, width: number, height: number, depth: number) => {
        let texels = 0;
        for (let l = 0; l < levels; l++) {
            const d = target === gl.TEXTURE_3D ? Math.max(1, depth >> l) : depth;
            texels += Math.max(1, width >> l) * Math.max(1, height >> l) * d;
        }
        return texels;
    };

    const bufferData = gl.bufferData.bind(gl) as (...args: unknown[]) => void;
    gl.bufferData = ((...args: unknown[]) => {
        bufferData(...args);
        const [target, data, , offset, length] = args as [number, number | ArrayBufferView | ArrayBuffer | null, number, number?, number?];
        const binding = target === gl.ARRAY_BUFFER ? gl.ARRAY_BUFFER_BINDING
            : target === gl.ELEMENT_ARRAY_BUFFER ? gl.ELEMENT_ARRAY_BUFFER_BINDING
                : target === gl.COPY_WRITE_BUFFER ? gl.COPY_WRITE_BUFFER_BINDING : undefined;
        const buffer = binding === undefined ? null : gl.getParameter(binding) as WebGLBuffer | null;
        if (!buffer) return;
        let bytes = typeof data === 'number' ? data : data?.byteLength ?? 0;
        if (offset !== undefined && ArrayBuffer.isView(data)) {
            // Offset and length count elements of the array.
            const element = (data as Uint8Array).BYTES_PER_ELEMENT ?? 1;
            bytes = length ? length * element : bytes - offset * element;
        }
        memory.meshBytes += bytes - (buffers.get(buffer) ?? 0);
        buffers.set(buffer, bytes);
    }) as GL['bufferData'];

    const deleteBuffer = gl.deleteBuffer.bind(gl);
    gl.deleteBuffer = buffer => {
        deleteBuffer(buffer);
        if (!buffer) return;
        memory.meshBytes -= buffers.get(buffer) ?? 0;
        buffers.delete(buffer);
    };

    const texStorage2D = gl.texStorage2D.bind(gl);
    gl.texStorage2D = (target, levels, format, width, height) => {
        texStorage2D(target, levels, format, width, height);
        const faces = target === gl.TEXTURE_CUBE_MAP ? 6 : 1;
        setImage(boundTexture(target), 0, 0, faces * chainTexels(target, levels, width, height, 1) * bytesPerTexel(format));
    };

    const texStorage3D = gl.texStorage3D.bind(gl);
    gl.texStorage3D = (target, levels, format, width, height, depth) => {
        texStorage3D(target, levels, format, width, height, depth);
        setImage(boundTexture(target), 0, 0, chainTexels(target, levels, width, height, depth) * bytesPerTexel(format));
    };

    const texImage2D = gl.texImage2D.bind(gl) as (...args: unknown[]) => void;
    gl.texImage2D = ((...args: unknown[]) => {
        texImage2D(...args);
        const [target, level, format] = args as number[];
        // With a size of its own, or the size of the picture given last.
        const { width, height } = args.length > 6
            ? { width: args[3] as number, height: args[4] as number }
            : args[5] as { width: number; height: number };
        setImage(boundTexture(target), isCubeFace(target) ? target : 0, level, width * height * bytesPerTexel(format));
    }) as GL['texImage2D'];

    const texImage3D = gl.texImage3D.bind(gl) as (...args: unknown[]) => void;
    gl.texImage3D = ((...args: unknown[]) => {
        texImage3D(...args);
        const [target, level, format, width, height, depth] = args as number[];
        setImage(boundTexture(target), 0, level, width * height * depth * bytesPerTexel(format));
    }) as GL['texImage3D'];

    const deleteTexture = gl.deleteTexture.bind(gl);
    gl.deleteTexture = texture => {
        deleteTexture(texture);
        if (!texture) return;
        for (const bytes of textures.get(texture)?.values() ?? []) memory.textureBytes -= bytes;
        textures.delete(texture);
    };

    return memory;
}
