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
export function toWorld(p: LatLng): { x: number; y: number } {
  const sin = Math.sin((p.lat * Math.PI) / 180);
  return {
    x: (p.lng + 180) / 360,
    y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI),
  };
}

export function fromWorld(w: { x: number; y: number }): LatLng {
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

/** The frame for an explicit center + zoom (a user's pinch/pan result). */
export function mercatorFrameAt(center: LatLng, zoom: number, viewPx: number): MapFrame {
  const z = Math.round(Math.min(20, Math.max(1, zoom)) * 1e4) / 1e4;
  const c = toWorld(center);
  const pxPerWorld = TILE * Math.pow(2, z);
  return {
    center,
    zoom: z,
    toScreen: (p: LatLng) => {
      const w = toWorld(p);
      return {
        x: viewPx / 2 + (w.x - c.x) * pxPerWorld,
        y: viewPx / 2 + (w.y - c.y) * pxPerWorld,
      };
    },
  };
}

/**
 * Apply a pinch/drag gesture to a frame: the ground point that was under
 * `startPx` ends up under `endPx`, scaled by `scale` (1 = pure pan). All
 * pixel coordinates are in the same viewPx space the frame maps into.
 */
export function gestureFrame(
  prevCenter: LatLng,
  prevZoom: number,
  viewPx: number,
  startPx: { x: number; y: number },
  endPx: { x: number; y: number },
  scale: number,
): { center: LatLng; zoom: number } {
  const zoom = Math.min(20, Math.max(1, prevZoom + Math.log2(Math.max(scale, 1e-6))));
  const prevPxPerWorld = TILE * Math.pow(2, prevZoom);
  const nextPxPerWorld = TILE * Math.pow(2, zoom);
  const c = toWorld(prevCenter);
  // Ground point under the gesture's start…
  const anchor = {
    x: c.x + (startPx.x - viewPx / 2) / prevPxPerWorld,
    y: c.y + (startPx.y - viewPx / 2) / prevPxPerWorld,
  };
  // …pinned under its end at the new zoom.
  const center = fromWorld({
    x: anchor.x - (endPx.x - viewPx / 2) / nextPxPerWorld,
    y: anchor.y - (endPx.y - viewPx / 2) / nextPxPerWorld,
  });
  return { center, zoom: Math.round(zoom * 1e4) / 1e4 };
}

/**
 * Mapbox Static Images URL for exactly the window `mercatorFrame` maps —
 * satellite backdrop, retina, no baked-in logo (attribution is rendered by
 * the caller, as Mapbox's terms ask when auto attribution is off).
 *
 * ZOOM CONVENTION: this module's frame math uses classic 256px-tile zooms
 * (ground resolution = 156543·cos(lat)/2^z m/px). The Styles Static Images
 * API takes Mapbox-GL zooms, which are 512px-tile based and render one
 * level "closer" for the same number — so the request sends zoom − 1, or
 * the imagery comes back 2× magnified under the overlay and the corner
 * pins drift off the ground as you zoom.
 */
export function mapboxStaticUrl(token: string, frame: MapFrame, viewPx: number): string {
  const lng = frame.center.lng.toFixed(6);
  const lat = frame.center.lat.toFixed(6);
  const glZoom = Math.round(Math.min(22, Math.max(0, frame.zoom - 1)) * 1e4) / 1e4;
  return (
    `https://api.mapbox.com/styles/v1/mapbox/satellite-v9/static/` +
    `${lng},${lat},${glZoom}/${viewPx}x${viewPx}@2x` +
    `?access_token=${encodeURIComponent(token)}&logo=false&attribution=false`
  );
}
