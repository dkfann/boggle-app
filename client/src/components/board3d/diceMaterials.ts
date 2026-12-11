import * as THREE from 'three';

/**
 * A keycap's defining feature, seen from directly above, is the ring of
 * tapered wall around its smaller top face: the wall's normals sweep from
 * horizontal at the key's widest point to vertical at the top, so a raking
 * light shades it bright on one side and dark on the other. That gradient -
 * not an outline or a flat inset border - is what makes a key read as a
 * solid, moulded object rather than a tile.
 *
 * ExtrudeGeometry gives exactly that shape for free: its bevel is inset at
 * both ends and full-width in the middle, so from above you see the top face,
 * the bevel flaring out to the silhouette, and nothing else - the straight
 * wall and the mirrored bottom bevel are hidden behind the widest point.
 */
/**
 * Sized so the cap *plus* the lean below it still leaves a dark seam inside
 * its 1-unit cell: the lean adds SHEAR_PER_UNIT x KEY_DEPTH of width on one
 * side, so a cap sized as if it stood upright would swallow the gap and the
 * board would read as one slab again.
 */
const KEY_SIZE = 0.79;
/**
 * Only a small fillet, not a broad flare. A wide bevel blends the top face
 * into the wall in one smooth gradient, which reads as a pillow; keeping it
 * to a hairline leaves a hard crease between the flat top and the flat wall,
 * which is what makes a keycap look moulded. The wall itself becomes visible
 * via the shear below, not via the bevel.
 */
const BEVEL_SIZE = 0.035;
const BEVEL_THICKNESS = 0.035;
const WALL_DEPTH = 0.3;
const CORNER_RADIUS = 0.085;

/**
 * Every keyboard render worth imitating is shot from three-quarters, where
 * the keys' bodies are what sell the depth. This camera looks straight down,
 * so instead of moving it - which would slide the dice off the invisible
 * buttons they have to line up with - the cap is sheared: each vertex slides
 * sideways in proportion to how far it sits *below* the top face. That is
 * exactly an oblique projection, and because the shear is anchored at z=0,
 * the top face (and the letter on it) doesn't move by a single pixel, while
 * the body below leans out far enough to show its right and bottom walls.
 */
const SHEAR_PER_UNIT = 0.3;
/**
 * How far the shear pushes the cap's lowest point past its top face's
 * footprint, in one world unit - Board3DScene needs this to widen the
 * camera frustum so an edge die's overhanging corner doesn't get clipped
 * by the frustum boundary (there's no neighbouring cap past the last row
 * or column to make the overhang moot, unlike every interior seam).
 */
export const CAP_BLEED = SHEAR_PER_UNIT * (WALL_DEPTH + BEVEL_THICKNESS * 2);

function roundedRectShape(size: number, radius: number): THREE.Shape {
  const h = size / 2;
  const r = Math.min(radius, h);
  const shape = new THREE.Shape();
  shape.moveTo(-h + r, -h);
  shape.lineTo(h - r, -h);
  shape.quadraticCurveTo(h, -h, h, -h + r);
  shape.lineTo(h, h - r);
  shape.quadraticCurveTo(h, h, h - r, h);
  shape.lineTo(-h + r, h);
  shape.quadraticCurveTo(-h, h, -h, h - r);
  shape.lineTo(-h, -h + r);
  shape.quadraticCurveTo(-h, -h, -h + r, -h);
  return shape;
}

function buildKeycap(): THREE.ExtrudeGeometry {
  const geometry = new THREE.ExtrudeGeometry(roundedRectShape(KEY_SIZE, CORNER_RADIUS), {
    depth: WALL_DEPTH,
    bevelEnabled: true,
    bevelThickness: BEVEL_THICKNESS,
    bevelSize: BEVEL_SIZE,
    bevelOffset: 0,
    // Enough segments that the flare's facets blur into a smooth gradient.
    // Left un-welded on purpose: welding would average the top face's normals
    // into the wall's and dome the flat top, softening the crisp top edge.
    bevelSegments: 8,
    curveSegments: 8,
  });
  // Put the origin on the top face, so lift/press offsets and the legend are
  // all expressed relative to the surface you actually see - and so the shear
  // below leaves that face exactly where it is.
  geometry.translate(0, 0, -(WALL_DEPTH + BEVEL_THICKNESS));

  // Lean the body up-and-left, so the walls it exposes are the two facing the
  // key light - they land as a clear mid-tone between the bright top face and
  // the near-black seam, which is what separates one key from the next. Lean
  // it the other way and those walls fall into shadow, merging with the seam
  // until the board reads as flat tiles again. applyMatrix4 carries the
  // normals through the shear, so the exposed walls shade correctly instead
  // of keeping their upright normals.
  geometry.applyMatrix4(
    new THREE.Matrix4().set(
      1, 0, SHEAR_PER_UNIT, 0,
      0, 1, -SHEAR_PER_UNIT, 0,
      0, 0, 1, 0,
      0, 0, 0, 1
    )
  );
  geometry.computeBoundingSphere();
  return geometry;
}

/** Shared by all 16 dice - the shape never varies, only the material does. */
export const KEYCAP_GEOMETRY = buildKeycap();

/** The top face's width, so the legend can be sized against it. */
export const KEYCAP_TOP_SIZE = KEY_SIZE - BEVEL_SIZE * 2;
/** How far the cap hangs below its top face - where the deck sits. */
export const KEYCAP_DEPTH = WALL_DEPTH + BEVEL_THICKNESS * 2;

const ACCENT = '#f5a524';

/**
 * The shear in buildKeycap() doesn't just add a wall on the two sides facing
 * the key light - the same rigid slide retracts the *other* two sides' walls
 * until they point away from the camera entirely. With the default FrontSide,
 * three.js culls those as back faces, so those two edges render as the flat
 * top simply stopping dead against the gap - no wall, no gradient, nothing.
 * That's what reads as a flat cutout rather than a moulded cap: a real
 * keycap has *some* visible shoulder on every side, even the ones turned
 * away from the light. DoubleSide draws those retracted walls too - dim,
 * since they face away from both lights, but present - so every side gets a
 * shoulder instead of two of them just vanishing.
 */
export const CAP_MATERIALS = {
  /** Warm moulded-plastic cream, the app's existing die colour. */
  default: new THREE.MeshPhysicalMaterial({
    color: '#f1e4c9',
    roughness: 0.52,
    metalness: 0,
    clearcoat: 0.32,
    clearcoatRoughness: 0.42,
    side: THREE.DoubleSide,
  }),
  /** Traced dice - the app's gold accent, with a soft emissive glow instead of bloom. */
  selected: new THREE.MeshPhysicalMaterial({
    color: '#f6cf7e',
    roughness: 0.48,
    metalness: 0,
    clearcoat: 0.36,
    clearcoatRoughness: 0.36,
    emissive: ACCENT,
    emissiveIntensity: 0.12,
    side: THREE.DoubleSide,
  }),
  /**
   * The most recently added die in an active trace. Deeper and more saturated
   * than a plain selected die, not lighter - under this much key light a paler
   * gold just reads as another cream cap.
   */
  head: new THREE.MeshPhysicalMaterial({
    color: '#f7bf55',
    roughness: 0.48,
    metalness: 0,
    clearcoat: 0.36,
    clearcoatRoughness: 0.36,
    emissive: ACCENT,
    emissiveIntensity: 0.28,
    side: THREE.DoubleSide,
  }),
  /** Concealed (hidden mode, or pre-round) - duller and flatter, reinforcing "unreadable". */
  hidden: new THREE.MeshPhysicalMaterial({
    color: '#2a3142',
    roughness: 0.85,
    metalness: 0,
    clearcoat: 0,
    side: THREE.DoubleSide,
  }),
} as const;

/** The plate the caps are mounted on - a shade above the CSS tray behind it,
 *  so the seams between keys read as a chassis rather than as empty space. */
export const DECK_MATERIAL = new THREE.MeshStandardMaterial({
  color: '#090c14',
  roughness: 1,
  metalness: 0,
});
