/**
 * What the three big panes in the Ulyanovsk's command room reflect: the room
 * itself, its people, consoles and lamps and whoever walks in it, drawn a
 * second time as a mirror in the panes' place shows it (sceneMirror.ts).
 *
 * The panes' frames and the writing on them are in ulyanovsk.glb
 * (tools/ulyanovsk_decks.py command_room); the places here are that
 * builder's. Carrier-local metres, riding with the deck entity.
 */
import * as THREE from 'three';
import { SceneMirror, offerMirror } from '../../render/sceneMirror';
import { LOG_DEPTH_FRAGMENT, LOG_DEPTH_PARS_FRAGMENT, LOG_DEPTH_PARS_VERTEX, LOG_DEPTH_VERTEX } from '../materials/shaders/logDepth';

/** The room (CMD_X0 .. CMD_Z1, its deck and deckhead). */
const ROOM = { x0: 33.15, x1: 39.2, z0: 25.6, z1: 41.35, y0: 8, ceil: 13.25 };
/** Where the reflections are drawn: just on the room's side of the writing (GLASS_OUT). */
export const GLASS_X = ROOM.x1 - 0.965;
/** The panes: up, and along the ship. */
export const PANE_Y: readonly [number, number] = [10.12, 12.9];
const PANES_FROM_Z = ROOM.z0 + 1.5;
const PANE_STEP = (ROOM.z1 - 0.05 - PANES_FROM_Z) / 3;
export const PANES: readonly (readonly [z0: number, z1: number])[] = [0, 1, 2].map(k =>
    [PANES_FROM_Z + PANE_STEP * k + 0.25, PANES_FROM_Z + PANE_STEP * (k + 1) - 0.25] as const);
/** How far outside the room the eye may still look into it from: the camera behind a pilot by the wall. */
const EYE_OUTSIDE_M = 3;

/**
 * How much the glass reflects, looked at square on, and at the flattest:
 * more the flatter the look, as glass does, but kept low, for the writing to
 * read. A lamp is far brighter than the white it is drawn in.
 */
const REFLECTS = 0.045;
const REFLECTS_FLAT = 0.4;
const LAMP_GAIN = 6;

const VERTEX = `
  ${LOG_DEPTH_PARS_VERTEX}
  uniform mat4 uToPicture;
  uniform vec3 uEye;
  varying vec4 vPicture;
  varying vec3 vToEye;
  void main() {
    vPicture = uToPicture * vec4(position, 1.0);
    vToEye = uEye - position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    ${LOG_DEPTH_VERTEX}
  }
`;
const FRAGMENT = `
  precision highp float;
  ${LOG_DEPTH_PARS_FRAGMENT}
  uniform sampler2D uPicture;
  varying vec4 vPicture;
  varying vec3 vToEye;
  void main() {
    ${LOG_DEPTH_FRAGMENT}
    vec3 seen = texture2D(uPicture, vPicture.xy / vPicture.w).rgb;
    float square = clamp(-normalize(vToEye).x, 0.0, 1.0);
    float share = ${REFLECTS.toFixed(3)} + ${(REFLECTS_FLAT - REFLECTS).toFixed(3)} * pow(1.0 - square, 5.0);
    float lamp = smoothstep(0.9, 1.0, min(seen.r, min(seen.g, seen.b)));
    gl_FragColor = vec4(min(seen * share * (1.0 + ${LAMP_GAIN.toFixed(1)} * lamp), vec3(1.0)), 1.0);
  }
`;

/** The panes, as triangles facing the room. */
function panes(): THREE.BufferGeometry {
    const [y0, y1] = PANE_Y, x = GLASS_X;
    const corners = PANES.flatMap(([z0, z1]) => [x, y0, z0, x, y0, z1, x, y1, z1, x, y0, z0, x, y1, z1, x, y1, z0]);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(corners), 3));
    geometry.computeBoundingSphere();
    return geometry;
}

/** Is the spot (carrier-local) in the room, and where it shows in the glass: its mirror image, into `out`. */
export function imageInGlass(x: number, y: number, z: number, out: THREE.Vector3): boolean {
    if (x < ROOM.x0 || x > GLASS_X || y < ROOM.y0 - 0.1 || y > ROOM.ceil || z < ROOM.z0 || z > ROOM.z1) return false;
    out.set(2 * GLASS_X - x, y, z);
    return true;
}

export class CommandRoomGlass {
    readonly object: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    private readonly mirror: SceneMirror;
    private readonly eye = new THREE.Vector3();
    private readonly point = new THREE.Vector3();
    private readonly normal = new THREE.Vector3();
    private readonly matrix = new THREE.Matrix4();
    private readonly frustum = new THREE.Frustum();
    private readonly sphere = new THREE.Sphere();

    constructor() {
        const material = new THREE.ShaderMaterial({
            vertexShader: VERTEX,
            fragmentShader: FRAGMENT,
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: false,
            // Light on top of what shows through the glass.
            blending: THREE.CustomBlending,
            blendSrc: THREE.OneFactor,
            blendDst: THREE.OneFactor,
            blendSrcAlpha: THREE.ZeroFactor,
            blendDstAlpha: THREE.OneFactor,
        });
        this.object = new THREE.Mesh(panes(), material);
        this.object.name = 'commandRoomGlass';
        this.object.visible = false;
        this.mirror = new SceneMirror(this.object);
        material.uniforms = {
            uPicture: this.mirror.picture,
            uToPicture: { value: this.mirror.toPicture },
            uEye: { value: this.eye },
            uDepthPush: { value: 0 },
        };
    }

    /** As seen by `camera`, aboard the ship placed by `ship`; only from in the room, and with a pane in view. */
    update(camera: THREE.Camera, ship: THREE.Object3D): void {
        const eye = ship.worldToLocal(this.eye.copy(camera.position)), out = EYE_OUTSIDE_M;
        this.object.visible = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true
            // The mirrored view is clipped at the glass in the ordinary depth range only.
            && !camera.reversedDepth
            && eye.x > ROOM.x0 - out && eye.x < GLASS_X - 0.05 && eye.y > ROOM.y0 && eye.y < ROOM.ceil
            && eye.z > ROOM.z0 - out && eye.z < ROOM.z1 + out && this.inView(camera, ship);
        if (!this.object.visible) return;
        this.point.set(GLASS_X, 0, 0).applyMatrix4(ship.matrixWorld);
        this.normal.set(-1, 0, 0).transformDirection(ship.matrixWorld);
        this.mirror.aim(camera as THREE.PerspectiveCamera, this.point, this.normal, ship.matrixWorld);
        offerMirror(this.mirror);
    }

    private inView(camera: THREE.Camera, ship: THREE.Object3D): boolean {
        camera.updateMatrixWorld();
        this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(ship.matrixWorld);
        this.frustum.setFromProjectionMatrix(this.matrix);
        const [y0, y1] = PANE_Y;
        return PANES.some(([z0, z1]) => {
            this.sphere.center.set(GLASS_X, (y0 + y1) / 2, (z0 + z1) / 2);
            this.sphere.radius = Math.hypot(y1 - y0, z1 - z0) / 2;
            return this.frustum.intersectsSphere(this.sphere);
        });
    }
}
