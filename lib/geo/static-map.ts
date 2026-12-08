// North-up Web Mercator framing for the walk mini-map's satellite backdrop.
// Pure, so the pixel math is unit-testable: a Mapbox Static Images request
// for {center, zoom, viewPx²} covers exactly the window that toScreen maps
// into — overlaying the SVG on the image lines the lot up with the ground.

import type { LatLng } from "./types";

export type MapFrame = {
  center: LatLng;
  zoom: number;
  /** lat/lng → viewBox px. North is always up (+lat → smaller y). */
  toScreen: (p: LatLng) => { x: number; y: number };
};

const TILE = 256;

/** Web Mercator world coordinates in [0,1]². */
function toWorld(p: LatLng): { x: number; y: number } {
  const sin = Math.sin((p.lat * Math.PI) / 180);
  return {
    x: (p.lng + 180) / 360,
    y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI),
  };
}

function fromWorld(w: { x: number; y: number }): LatLng {
  return {
    lng: w.x * 360 - 180,
    lat: (2 * Math.atan(Math.exp((0.5 - w.y) * 2 * Math.PI)) - Math.PI / 2) * (180 / Math.PI),
  };
}

/**
 * Frame every point with `padPx` of margin inside a square view of
 * `viewPx` CSS pixels, at the largest zoom that fits (clamped to Mapbox's
 * supported range).
 */
export function mercatorFrame(points: LatLng[], viewPx: number, padPx: number): MapFrame {
  const ws = points.map(toWorld);
  const minX = Math.min(...ws.map((w) => w.x));
  const maxX = Math.max(...ws.map((w) => w.x));
  const minY = Math.min(...ws.map((w) => w.y));
  const maxY = Math.max(...ws.map((w) => w.y));
  const center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };

  // ~15 ft in world units, so a single point still gets a sane zoom.
  const minSpan = 1e-7;
  const span = Math.max(maxX - minX, maxY - minY, minSpan);
  const scale = (viewPx - 2 * padPx) / span; // world → px
  const zoom = Math.min(20, Math.max(1, Math.log2(scale / TILE)));
  const pxPerWorld = TILE * Math.pow(2, zoom);

  return {
    center: fromWorld(center),
    zoom: Math.round(zoom * 1e4) / 1e4,
    toScreen: (p: LatLng) => {
      const w = toWorld(p);
      return {
        x: viewPx / 2 + (w.x - center.x) * pxPerWorld,
        y: viewPx / 2 + (w.y - center.y) * pxPerWorld,
      };
    },
  };
}

/**
 * Mapbox Static Images URL for exactly the window `mercatorFrame` maps —
 * satellite backdrop, retina, no baked-in logo (attribution is rendered by
 * the caller, as Mapbox's terms ask when auto attribution is off).
 */
export function mapboxStaticUrl(token: string, frame: MapFrame, viewPx: number): string {
  const lng = frame.center.lng.toFixed(6);
  const lat = frame.center.lat.toFixed(6);
  return (
    `https://api.mapbox.com/styles/v1/mapbox/satellite-v9/static/` +
    `${lng},${lat},${frame.zoom}/${viewPx}x${viewPx}@2x` +
    `?access_token=${encodeURIComponent(token)}&logo=false&attribution=false`
  );
}
