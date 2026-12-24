/**
 * Early depth rejection for programs that write their own (logarithmic)
 * depth. A program that writes gl_FragDepth is normally shaded in full before
 * the depth test, hidden or not. EXT_conservative_depth lets it promise that
 * what it writes is no nearer than the rasteriser's own depth, and the GPU may
 * then drop a fragment whose rasterised depth is already behind. The written
 * depths, and so the picture, stay the same; TIGHT_DEPTH_VERTEX (logDepth.ts)
 * supplies a rasterised depth that keeps the promise.
 */

/**
 * A line of its own in the programs that take part, in both stages. A define,
 * so that a comment that names it does not opt a program in.
 */
export const WANTS_TIGHT_DEPTH = '#define WANTS_TIGHT_DEPTH';

const OPTS_IN = new RegExp(`^[ \\t]*${WANTS_TIGHT_DEPTH}[ \\t]*\\r?$`, 'm');

/**
 * Define TIGHT_DEPTH in the programs of `gl` that ask for it, if it can do
 * this. In the source on its way to the compiler, because an #extension line
 * must stand before the declarations three puts ahead of a material's own.
 */
export function enableTightDepth(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
    if (!gl.getExtension('EXT_conservative_depth')) {
        return false;
    }
    const shaderSource = gl.shaderSource.bind(gl);
    gl.shaderSource = (shader, source) => shaderSource(shader, withTightDepth(source));
    return true;
}

export function withTightDepth(source: string): string {
    const version = /^#version 300 es[^\n]*\n/.exec(source);
    if (!version || !OPTS_IN.test(source)) {
        return source;
    }
    return `${version[0]}#extension GL_EXT_conservative_depth : enable\n#define TIGHT_DEPTH\n${source.slice(version[0].length)}`;
}
