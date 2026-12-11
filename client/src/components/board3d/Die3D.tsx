import { memo, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { CAP_MATERIALS, KEYCAP_GEOMETRY, KEYCAP_TOP_SIZE } from './diceMaterials';
import { getLetterTexture } from './letterTexture';

interface Die3DProps {
  letter: string;
  x: number;
  y: number;
  selected: boolean;
  head: boolean;
  /** Pointer is physically down on this (the head) die right now. */
  pressed: boolean;
  hidden: boolean;
}

const LIFT_SELECTED = 0.06;
const LIFT_HEAD = 0.11;
const SCALE_SELECTED = 1.04;
const SCALE_HEAD = 1.08;
/** A held press pushes the cap down toward the deck instead of lifting it -
 * it springs back up to its selected/head height the moment you let go,
 * which is what reads as a keypress rather than just a highlight. */
const PRESS_DIP = -0.05;
const PRESS_SCALE = 0.97;

/**
 * Spring constants tuned for a quick pop with a light overshoot - the bouncy,
 * tactile feel of a real keycap springing back, rather than the flatter
 * ease-toward-target motion a plain lerp gives.
 */
const SPRING_STIFFNESS = 190;
const SPRING_DAMPING = 16;
const SETTLED_EPSILON = 0.0008;

/** The cap's origin is its top face, so the legend just clears it. */
const LETTER_Z = 0.002;
/** Legend size, as a fraction of the top face it's printed on. */
const LETTER_SIZE = KEYCAP_TOP_SIZE * 0.87;

interface SpringState {
  value: number;
  velocity: number;
}

/** Advances one critically-damped-ish spring toward `target` by `dt`; returns whether it's still moving. */
function stepSpring(state: SpringState, target: number, dt: number): boolean {
  const accel = (target - state.value) * SPRING_STIFFNESS - state.velocity * SPRING_DAMPING;
  state.velocity += accel * dt;
  state.value += state.velocity * dt;
  return Math.abs(target - state.value) > SETTLED_EPSILON || Math.abs(state.velocity) > SETTLED_EPSILON;
}

function Die3D({ letter, x, y, selected, head, pressed, hidden }: Die3DProps) {
  const capRef = useRef<THREE.Group>(null);
  const invalidate = useThree((state) => state.invalidate);
  const zSpring = useRef<SpringState>({ value: 0, velocity: 0 });
  const scaleSpring = useRef<SpringState>({ value: 1, velocity: 0 });

  const material = hidden ? CAP_MATERIALS.hidden : head ? CAP_MATERIALS.head : selected ? CAP_MATERIALS.selected : CAP_MATERIALS.default;
  const texture = useMemo(
    () => getLetterTexture(letter, hidden ? 'hidden' : 'normal'),
    [letter, hidden]
  );

  const targetZ = pressed ? PRESS_DIP : head ? LIFT_HEAD : selected ? LIFT_SELECTED : 0;
  const targetScale = pressed ? PRESS_SCALE : head ? SCALE_HEAD : selected ? SCALE_SELECTED : 1;

  // The canvas renders on demand (see Board3DScene), so this spring must
  // explicitly ask for another frame while it's still settling - otherwise
  // it would freeze after the one frame the prop change itself triggered.
  useFrame((_state, delta) => {
    const cap = capRef.current;
    if (!cap) return;
    const dt = Math.min(delta, 1 / 30);
    const zMoving = stepSpring(zSpring.current, targetZ, dt);
    const scaleMoving = stepSpring(scaleSpring.current, targetScale, dt);
    cap.position.z = zSpring.current.value;
    cap.scale.setScalar(scaleSpring.current.value);
    if (zMoving || scaleMoving) invalidate();
  });

  return (
    <group position={[x, y, 0]}>
      <group ref={capRef}>
        {/* No receiveShadow: at this raking angle a neighbor's cast shadow
            reaches past the hairline gap and lands on the next cap's top
            face, smudging the one surface that's supposed to stay uniformly
            lit. Only the deck (see Board3DScene) receives cap shadows. */}
        <mesh geometry={KEYCAP_GEOMETRY} material={material} castShadow />
        <mesh position={[0, 0, LETTER_Z]}>
          <planeGeometry args={[LETTER_SIZE, LETTER_SIZE]} />
          <meshBasicMaterial map={texture} transparent depthTest />
        </mesh>
      </group>
    </group>
  );
}

export default memo(Die3D);
