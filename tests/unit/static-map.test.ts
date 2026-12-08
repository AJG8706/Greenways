import { describe, expect, it } from "vitest";
import { mapboxStaticUrl, mercatorFrame } from "@/lib/geo/static-map";
import { distanceFt, makeProjection } from "@/lib/geo/project";

// A ~1000 × 1000 ft square at FM 1504's latitude.
const LAT = 32.639;
const LNG = -95.939;
const DLAT = 1000 / 364567; // ≈ 1000 ft of latitude
const DLNG = DLAT / Math.cos((LAT * Math.PI) / 180);
const SQUARE = [
  { lat: LAT, lng: LNG },
  { lat: LAT + DLAT, lng: LNG },
  { lat: LAT + DLAT, lng: LNG + DLNG },
  { lat: LAT, lng: LNG + DLNG },
];

describe("mercatorFrame", () => {
  const frame = mercatorFrame(SQUARE, 400, 48);

  it("is north-up: +lat goes up the screen, +lng goes right", () => {
    const south = frame.toScreen(SQUARE[0]!);
    const north = frame.toScreen(SQUARE[1]!);
    const east = frame.toScreen(SQUARE[2]!);
    expect(north.y).toBeLessThan(south.y);
    expect(east.x).toBeGreaterThan(north.x);
  });

  it("centers the frame and keeps the padding", () => {
    for (const p of SQUARE) {
      const s = frame.toScreen(p);
      expect(s.x).toBeGreaterThanOrEqual(47);
      expect(s.x).toBeLessThanOrEqual(353);
      expect(s.y).toBeGreaterThanOrEqual(47);
      expect(s.y).toBeLessThanOrEqual(353);
    }
    const c = frame.toScreen(frame.center);
    expect(c.x).toBeCloseTo(200, 0);
    expect(c.y).toBeCloseTo(200, 0);
  });

  it("preserves ground distances to within 1% at parcel scale", () => {
    const proj = makeProjection(SQUARE[0]!);
    const groundFt = distanceFt(proj.toLocal(SQUARE[0]!), proj.toLocal(SQUARE[2]!));
    const a = frame.toScreen(SQUARE[0]!);
    const b = frame.toScreen(SQUARE[2]!);
    const screenPx = Math.hypot(b.x - a.x, b.y - a.y);
    // Both edges of the square must map at the same px/ft rate.
    const edge1 = frame.toScreen(SQUARE[1]!);
    const pxPerFt = Math.hypot(edge1.x - a.x, edge1.y - a.y) / 1000;
    expect(screenPx / (groundFt * pxPerFt)).toBeGreaterThan(0.99);
    expect(screenPx / (groundFt * pxPerFt)).toBeLessThan(1.01);
  });

  it("clamps zoom for a single point instead of blowing up", () => {
    const f = mercatorFrame([SQUARE[0]!], 400, 48);
    expect(f.zoom).toBeLessThanOrEqual(20);
    expect(Number.isFinite(f.toScreen(SQUARE[0]!).x)).toBe(true);
  });
});

describe("mapboxStaticUrl", () => {
  it("builds the satellite request for the same window", () => {
    const frame = mercatorFrame(SQUARE, 400, 48);
    const url = mapboxStaticUrl("pk.test", frame, 400);
    expect(url).toContain("mapbox/satellite-v9/static/");
    expect(url).toContain(`,${frame.zoom}/400x400@2x`);
    expect(url).toContain("access_token=pk.test");
    expect(url).toContain("logo=false");
  });
});
