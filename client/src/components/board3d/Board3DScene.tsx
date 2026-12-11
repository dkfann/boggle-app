import { useEffect, useLayoutEffect, useMemo } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { Board, Path } from '../../../../shared/src/protocol';
import { BOARD_DIM } from '../../../../shared/src/rules';
import Die3D from './Die3D';
import { CAP_BLEED, DECK_MATERIAL, KEYCAP_DEPTH } from './diceMaterials';
import { redrawOnFontReady } from './letterTexture';

interface Board3DSceneProps {
  board: Board;
  path: Path;
  /** A pointer is physically down on the board right now. */
  pressed?: boolean;
  hidden?: boolean;
}

/**
 * One world unit is exactly one grid cell, and the canvas shows exactly
 * BOARD_DIM of them - so the scene's cell grid is the same grid gridMath.ts
 * hit-tests against (it splits the board into BOARD_DIM equal fractions), and
 * every key is drawn dead-centre on the zone that selects it. The gap between
 * keys is a property of the keycap's own width, not of this spacing, which is
 * why the caps can sit a keyboard-realistic hair apart without the cells
 * themselves drifting away from their hit targets.
 */
const CELL_PITCH = 1;
const BOARD_SPAN = BOARD_DIM * CELL_PITCH;

function worldX(col: number): number {
  return (col - (BOARD_DIM - 1) / 2) * CELL_PITCH;
}

/** Row 0 is screen-top; world Y+ is up, so this flips the axis. */
function worldY(row: number): number {
  return ((BOARD_DIM - 1) / 2 - row) * CELL_PITCH;
}

/**
 * Keeps the orthographic camera's frustum in exact lockstep with the
 * canvas's own pixel size. This - plus never rotating or moving the camera
 * off dead-center - is what keeps every die's rendered position an exact
 * uniform scale+offset of its grid cell, so the invisible hit-testing
 * buttons and the SVG trace overlay stay perfectly aligned with what's
 * actually drawn, with no changes needed on their end.
 */
function CameraRig() {
  const camera = useThree((state) => state.camera) as THREE.OrthographicCamera;
  const size = useThree((state) => state.size);
  const invalidate = useThree((state) => state.invalidate);

  useEffect(() => {
    const aspect = size.width / size.height || 1;
    // The last row/column's caps lean past BOARD_SPAN's nominal edge - there's
    // no neighbour past the border to absorb that overhang into, unlike every
    // interior seam, so without this the frustum clips their corner square.
    const half = BOARD_SPAN / 2 + CAP_BLEED;
    const halfX = aspect >= 1 ? half * aspect : half;
    const halfY = aspect >= 1 ? half : half / aspect;
    camera.left = -halfX;
    camera.right = halfX;
    camera.top = halfY;
    camera.bottom = -halfY;
    camera.near = 0.1;
    camera.far = 50;
    camera.position.set(0, 0, 10);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    invalidate();
  }, [camera, size.width, size.height, invalidate]);

  return null;
}

/**
 * `frameloop="demand"` only renders when told to. R3F auto-invalidates for
 * changes made through its own JSX props on mount/update, but that has
 * proven unreliable here in practice (confirmed by hand: a tap that changes
 * `path` sometimes never repaints without this) - so rather than depend on
 * it, explicitly request a frame whenever the props that actually drive the
 * board's appearance change. This is what keeps every tap/drag, and hidden
 * mode's reveal/conceal, visible immediately rather than only-sometimes.
 */
function SceneInvalidator({ board, path, pressed, hidden }: Board3DSceneProps) {
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    invalidate();
  }, [board, path, pressed, hidden, invalidate]);
  return null;
}

function FontReadyRedraw() {
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    redrawOnFontReady(invalidate);
  }, [invalidate]);
  return null;
}

/** How many frames to force-invalidate after mount - see InitialRender below. */
const SETTLE_FRAMES = 20;

/**
 * With `frameloop="demand"`, a single invalidate() right at mount can land
 * before the canvas has a real size, or before a StrictMode remount/layout
 * transition has actually settled - and since nothing else about this
 * otherwise-static scene calls invalidate() again on its own, that leaves it
 * permanently blank. Rather than chase the exact timing (mount order across
 * Canvas/StrictMode/container-resize interacts in ways that vary by exactly
 * *when* this component is first rendered - e.g. at page load vs. mid-app
 * when the lobby switches to a live round), force a render on every frame
 * for a short settle window after every mount. Cheap - a few hundred ms of
 * `frameloop="always"`-equivalent behavior, once - and correct regardless of
 * which race caused the first invalidate() to be wasted.
 */
function InitialRender() {
  const invalidate = useThree((state) => state.invalidate);
  useLayoutEffect(() => {
    let frame = 0;
    let raf: number;
    const tick = () => {
      invalidate();
      if (++frame < SETTLE_FRAMES) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [invalidate]);
  return null;
}

function Board3DScene({ board, path, pressed = false, hidden = false }: Board3DSceneProps) {
  const order = useMemo(() => {
    const map = new Map<number, number>();
    path.forEach((cell, index) => map.set(cell, index));
    return map;
  }, [path]);

  return (
    <Canvas
      orthographic
      dpr={[1, 2]}
      frameloop="demand"
      // R3F defaults to ACES filmic tone mapping, which is built for
      // photographic HDR and desaturates these warm caps into flat grey.
      // `flat` turns it off for the clean, punchy product-render look the
      // keycaps are going for.
      flat
      gl={{ antialias: true, alpha: true }}
      // "soft" (PCFSoftShadowMap) was removed from this three.js version;
      // "percentage" (PCFShadowMap) is the closest still-supported option.
      shadows="percentage"
    >
      <CameraRig />
      <SceneInvalidator board={board} path={path} pressed={pressed} hidden={hidden} />
      <FontReadyRedraw />
      <InitialRender />

      {/* Intensities are ~PI x what they'd be pre-r155: three.js dropped the
          legacy lighting scale, so a Lambert surface reflects irradiance/PI.
          Anything tuned by eye against the old units renders muddy. */}
      <ambientLight intensity={0.35} color="#fff4e0" />
      {/* Deliberately raking rather than head-on: it's the difference in
          shading between a cap's top face and its exposed walls - bright on
          the lit side, shadowed on the far side - that makes the keys read as
          moulded objects. A head-on light flattens them into tiles. */}
      {/* Steep and from the upper left: steep so the caps' top faces stay the
          brightest thing on the board, off-axis so the walls the shear exposes
          catch roughly 60% of that - the mid-tone that reads as a side rather
          than as another top. */}
      <directionalLight
        position={[-2.2, 1.8, 6]}
        intensity={2.9}
        castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-bias={-0.0005}
      />
      <directionalLight position={[3, -2.5, 1.5]} intensity={0.6} color="#cfe0ff" />

      <mesh position={[0, 0, -KEYCAP_DEPTH - 0.02]} receiveShadow>
        <planeGeometry args={[BOARD_SPAN * 1.3, BOARD_SPAN * 1.3]} />
        <primitive object={DECK_MATERIAL} attach="material" />
      </mesh>

      {board.map((letter, cell) => {
        const row = Math.floor(cell / BOARD_DIM);
        const col = cell % BOARD_DIM;
        const index = order.get(cell);
        const selected = index !== undefined;
        const head = selected && index === path.length - 1;
        return (
          <Die3D
            key={cell}
            letter={letter}
            x={worldX(col)}
            y={worldY(row)}
            selected={selected}
            head={head}
            pressed={pressed && head}
            hidden={hidden}
          />
        );
      })}
    </Canvas>
  );
}

export default Board3DScene;
