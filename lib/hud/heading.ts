import { angularDelta } from "@/lib/geo/bearing";

/**
 * Heading low-pass on the circle (HUD spec §3): interpolate the shortest
 * angular path with β = 0.25 per event; displayed rotation quantized to 1°.
 */
export const HEADING_BETA = 0.25;

export function stepHeading(
  current: number | null,
  target: number,
  beta: number = HEADING_BETA,
): number {
  if (current === null) return normalize(target);
  const delta = angularDelta(current, target);
  // A large error means the sensor jumped (a stall ended, or the walker
  // spun): converge at double rate so the arrow corrects in a step or two
  // instead of visibly unwinding while the walker keeps moving the wrong way.
  const b = Math.abs(delta) > 60 ? Math.max(beta, 2 * HEADING_BETA) : beta;
  return normalize(current + b * delta);
}

/**
 * Continuous arrow rotation: returns the new *unbounded* rotation value that
 * moves toward `targetDeg` the short way, so a CSS rotate() transition never
 * sweeps the long way around (§3: delta = ((target − current + 540) % 360) − 180).
 */
export function continuousRotation(
  currentRotation: number,
  targetDeg: number,
): number {
  return currentRotation + angularDelta(normalize(currentRotation), targetDeg);
}

export function normalize(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

export function quantizeDeg(deg: number): number {
  return Math.round(deg);
}
