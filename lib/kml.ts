import { unzipSync } from "fflate";
import { XMLParser } from "fast-xml-parser";
import type { LatLng } from "./geo/types";

export type ParsedKml = {
  name: string | null;
  description: string | null;
  /** Outer boundary of the first polygon, raw vertex order, closing vertex kept. */
  ring: LatLng[];
  /** First Point placemark, if any (reference pin — not assumed to be the entrance). */
  point: LatLng | null;
};

export type ParsedKmlPolygon = {
  /** Placemark name if the file carries one (subdivision exports often don't). */
  name: string | null;
  description: string | null;
  ring: LatLng[];
};

export type ParsedKmlMulti = {
  /** Every polygon in the file, in file order (surveyor exports run in plat order). */
  polygons: ParsedKmlPolygon[];
  point: LatLng | null;
};

/**
 * Parse a buyer-lot-map KML (the CAD-verified geometry standard). Only the
 * first Polygon placemark counts; anything else in the file is ignored.
 */
export function parseKml(xml: string): ParsedKml {
  const multi = parseKmlMulti(xml);
  const first = multi.polygons[0];
  if (!first) throw new Error("KML has no polygon boundary");
  return { name: first.name, description: first.description, ring: first.ring, point: multi.point };
}

/**
 * CAD plat exports keep drawing layers as KML folders. The layers that hold
 * parcel geometry are named like BOUNDARY / LOTS / TRACT / PLAT; everything
 * else (TEXT letter outlines, UTIL, ESMT, FNC, FLATWORK, ADJOINER parcels)
 * is drafting noise that must never become a lot.
 */
const PLAT_LAYER_RE = /bound|plat|parcel|tract|lot/i;
const NON_PLAT_LAYER_RE = /adjoin/i;

/** Letter glyphs and symbols come through as tiny closed polygons. A real
 * lot — even a townhouse pad — clears this floor by an order of magnitude. */
const MIN_LOT_SQFT = 900;

/**
 * Parse every polygon in a KML — the master-tract case, where one surveyor
 * export carries a whole subdivision's lots. Folders recurse to any depth
 * (Google Earth Pro nests Shapes → <layer> → Placemark).
 *
 * Handles three surveyor-export shapes:
 *  1. one closed Polygon per lot (the buyer-lot-map standard);
 *  2. no Polygons at all — pure line work, polygonized into faces;
 *  3. CAD plats: ONE tract Polygon plus lot lines as LineStrings, with
 *     text/utility/adjoiner layers as decoy polygons — plat layers are
 *     preferred, glyphs dropped, and the tract + lot lines polygonized.
 */
export function parseKmlMulti(xml: string): ParsedKmlMulti {
  const parser = new XMLParser({
    ignoreAttributes: true,
    isArray: (tagName) => tagName === "Placemark" || tagName === "Folder",
  });
  const doc: unknown = parser.parse(xml);

  const kml = get(doc, "kml");
  const root = get(kml, "Document") ?? kml;
  const collected: CollectedGeometry = { polygons: [], segments: [], placemarks: 0, point: null };
  collectGeometry(root, null, collected);
  if (collected.placemarks === 0) throw new Error("KML has no Placemark");
  const point = collected.point;

  // Prefer the plat layers when the file has them: a TEXT or FLATWORK
  // polygon must never outrank the BOUNDARY layer's geometry.
  const isPlat = (layer: string | null) =>
    layer !== null && PLAT_LAYER_RE.test(layer) && !NON_PLAT_LAYER_RE.test(layer);
  let polygons = collected.polygons;
  let segments = collected.segments;
  const platPolygons = polygons.filter((p) => isPlat(p.layer));
  const platSegments = segments.filter((s) => isPlat(s.layer));
  if (platPolygons.length + platSegments.length > 0) {
    polygons = platPolygons;
    segments = platSegments;
  }

  // Drop glyph/symbol polygons — unless that's all the file has.
  const realPolygons = polygons.filter((p) => ringAreaSqFt(p.ring) >= MIN_LOT_SQFT);
  if (realPolygons.length > 0 || segments.length > 0) polygons = realPolygons;

  const asResult = (list: { name: string | null; description: string | null; ring: LatLng[] }[]) =>
    ({ polygons: list.map(({ name, description, ring }) => ({ name, description, ring })), point });

  if (polygons.length >= 2) return asResult(polygons);

  // Deed plots and CAD plats: lots live in the line work. Seed the face
  // extraction with the lot lines plus the tract ring (when there is one) —
  // dangling leaders prune away, every enclosed face becomes a lot, and the
  // outer face (the whole tract) is dropped so the result feeds the same
  // single-vs-subdivision logic as polygons.
  if (segments.length > 0) {
    const faces = polygonizeSegments([
      ...segments.map((s) => s.pts),
      ...polygons.map((p) => p.ring),
    ]);
    const facesReal = faces.length >= 2 && faces.every((r) => ringAreaSqFt(r) >= MIN_LOT_SQFT);
    if (polygons.length === 1) {
      // With a tract polygon present, only accept faces that actually tile
      // it — otherwise stray lines (paths, easements) could shred a plain
      // single-lot file into nonsense.
      const tract = ringAreaSqFt(polygons[0]!.ring);
      const sum = faces.reduce((s, r) => s + ringAreaSqFt(r), 0);
      if (facesReal && sum >= tract * 0.6 && sum <= tract * 1.1) {
        return asResult(faces.map((ring) => ({ name: null, description: null, ring })));
      }
    } else if (faces.length > 0) {
      return asResult(faces.map((ring) => ({ name: null, description: null, ring })));
    }
  }

  return asResult(polygons);
}

type CollectedGeometry = {
  polygons: { name: string | null; description: string | null; ring: LatLng[]; layer: string | null }[];
  segments: { pts: LatLng[]; layer: string | null }[];
  placemarks: number;
  point: LatLng | null;
};

function collectGeometry(node: unknown, layer: string | null, out: CollectedGeometry): void {
  if (node === null || typeof node !== "object") return;
  const direct = get(node, "Placemark");
  for (const pm of Array.isArray(direct) ? direct : direct ? [direct] : []) {
    out.placemarks += 1;
    const polyCoords = get(
      get(get(get(pm, "Polygon"), "outerBoundaryIs"), "LinearRing"),
      "coordinates",
    );
    if (typeof polyCoords === "string") {
      const ring = parseCoordinates(polyCoords);
      if (ring.length >= 4) {
        out.polygons.push({
          name: asString(get(pm, "name")),
          description: asString(get(pm, "description")),
          ring,
          layer,
        });
      }
    }
    const lineCoords = get(get(pm, "LineString"), "coordinates");
    if (typeof lineCoords === "string") {
      const pts = parseCoordinates(lineCoords);
      if (pts.length >= 2) out.segments.push({ pts, layer });
    }
    const pointCoords = get(get(pm, "Point"), "coordinates");
    if (out.point === null && typeof pointCoords === "string") {
      out.point = parseCoordinates(pointCoords)[0] ?? null;
    }
  }
  const folders = get(node, "Folder");
  for (const f of Array.isArray(folders) ? folders : folders ? [folders] : []) {
    const name = asString(get(f, "name"));
    collectGeometry(f, name ?? layer, out);
  }
}

const FT_PER_DEG_LAT = 364567;

/** Planar ring area in square feet (equirectangular — fine at parcel scale). */
function ringAreaSqFt(ring: LatLng[]): number {
  if (ring.length < 3) return 0;
  const lat0 = (ring[0]!.lat * Math.PI) / 180;
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    s += p.lng * Math.cos(lat0) * q.lat - q.lng * Math.cos(lat0) * p.lat;
  }
  return Math.abs(s / 2) * FT_PER_DEG_LAT * FT_PER_DEG_LAT;
}

/**
 * Planar face extraction over survey line work: snap endpoints to canonical
 * nodes (CAD exports land coincident points within a fraction of a foot of
 * each other, not on identical coordinates), split edges at T-junctions (a
 * lot line that ends ON the tract boundary mid-edge, not at a shared vertex
 * — the FM 1504 plat shape), build the segment graph, prune dangling chains
 * (label leaders, ties), then trace every face by always taking the next
 * edge clockwise. Interior faces are the lots; the single largest face is
 * the outside of the tract and is discarded. Each returned ring carries its
 * closing vertex, like a KML LinearRing. True segment crossings with no
 * vertex at the crossing are out of scope — plats don't draw those.
 */
function polygonizeSegments(segments: LatLng[][]): LatLng[][] {
  const flat = segments.flat();
  if (flat.length === 0) return [];
  const lat0 = (flat[0]!.lat * Math.PI) / 180;
  const toXY = (p: LatLng): { x: number; y: number } => ({
    x: p.lng * Math.cos(lat0) * FT_PER_DEG_LAT,
    y: p.lat * FT_PER_DEG_LAT,
  });
  const TOL_FT = 0.75;

  // Canonical nodes: cluster endpoints within survey tolerance.
  const nodes: { x: number; y: number; p: LatLng }[] = [];
  const canonId = (p: LatLng): number => {
    const { x, y } = toXY(p);
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      if (Math.hypot(x - n.x, y - n.y) <= TOL_FT) return i;
    }
    nodes.push({ x, y, p });
    return nodes.length - 1;
  };

  let units: [number, number][] = [];
  for (const seg of segments) {
    for (let i = 1; i < seg.length; i++) {
      const a = canonId(seg[i - 1]!);
      const b = canonId(seg[i]!);
      if (a !== b) units.push([a, b]);
    }
  }

  // Node the T-junctions: any canonical node sitting on another edge's
  // interior splits that edge, or no face can close there. A few passes
  // settle chains of splits.
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    const next: [number, number][] = [];
    for (const [a, b] of units) {
      const A = nodes[a]!;
      const B = nodes[b]!;
      const dx = B.x - A.x;
      const dy = B.y - A.y;
      const len2 = dx * dx + dy * dy;
      const hits: { t: number; id: number }[] = [];
      if (len2 > 0) {
        for (let i = 0; i < nodes.length; i++) {
          if (i === a || i === b) continue;
          const N = nodes[i]!;
          const t = ((N.x - A.x) * dx + (N.y - A.y) * dy) / len2;
          if (t <= 1e-9 || t >= 1 - 1e-9) continue;
          if (Math.hypot(N.x - (A.x + t * dx), N.y - (A.y + t * dy)) <= TOL_FT) {
            hits.push({ t, id: i });
          }
        }
      }
      if (hits.length === 0) {
        next.push([a, b]);
        continue;
      }
      changed = true;
      hits.sort((p, q) => p.t - q.t);
      const chain = [a, ...hits.map((h) => h.id), b];
      for (let j = 1; j < chain.length; j++) {
        if (chain[j - 1] !== chain[j]) next.push([chain[j - 1]!, chain[j]!]);
      }
    }
    units = next;
    if (!changed) break;
  }

  const adj = new Map<number, Set<number>>();
  for (const [a, b] of units) {
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
  }

  // Dangling chains can't bound a face; prune until every node has 2+ edges.
  let pruned = true;
  while (pruned) {
    pruned = false;
    for (const [k, ns] of [...adj]) {
      if (ns.size <= 1) {
        for (const n of ns) adj.get(n)?.delete(k);
        adj.delete(k);
        pruned = true;
      }
    }
  }
  if (adj.size === 0) return [];

  const angle = (from: number, to: number): number => {
    const a = nodes[from]!;
    const b = nodes[to]!;
    return Math.atan2(b.y - a.y, b.x - a.x);
  };
  const visited = new Set<string>();
  const faces: number[][] = [];
  for (const [start, ns] of adj) {
    for (const first of ns) {
      if (visited.has(`${start}|${first}`)) continue;
      let a = start;
      let b = first;
      const cycle: number[] = [];
      let guard = adj.size * 8;
      let closed = false;
      while (guard-- > 0) {
        visited.add(`${a}|${b}`);
        cycle.push(a);
        const base = angle(b, a);
        let best: number | null = null;
        let bestDelta = Infinity;
        for (const n of adj.get(b)!) {
          let delta = base - angle(b, n);
          while (delta <= 1e-9) delta += 2 * Math.PI;
          if (delta < bestDelta) {
            bestDelta = delta;
            best = n;
          }
        }
        if (best === null) break;
        a = b;
        b = best;
        if (a === start && b === first) {
          closed = true;
          break;
        }
      }
      if (closed && cycle.length >= 3) faces.push(cycle);
    }
  }
  if (faces.length < 2) return [];

  const sqft = (ids: number[]): number => {
    let s = 0;
    for (let i = 0; i < ids.length; i++) {
      const p = nodes[ids[i]!]!;
      const q = nodes[ids[(i + 1) % ids.length]!]!;
      s += p.x * q.y - q.x * p.y;
    }
    return Math.abs(s / 2);
  };
  const measured = faces
    .map((ids) => ({ ids, size: sqft(ids) }))
    .filter((f) => f.size > 1)
    .sort((x, y) => y.size - x.size);
  return measured.slice(1).map((f) => {
    const ring = f.ids.map((i) => nodes[i]!.p);
    return [...ring, ring[0]!];
  });
}

/** KML coordinates: whitespace-separated `lng,lat[,alt]` tuples. */
function parseCoordinates(text: string): LatLng[] {
  return text
    .trim()
    .split(/\s+/)
    .map((tuple) => {
      const [lng, lat] = tuple.split(",").map(Number);
      if (
        lng === undefined ||
        lat === undefined ||
        Number.isNaN(lng) ||
        Number.isNaN(lat)
      ) {
        throw new Error(`Bad KML coordinate: "${tuple}"`);
      }
      return { lat, lng };
    });
}

function get(obj: unknown, key: string): unknown {
  if (obj === null || typeof obj !== "object") return undefined;
  return (obj as Record<string, unknown>)[key];
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Accept .kml and .kmz alike: a KMZ is a zip whose main document is a KML
 * (Google Earth saves `doc.kml` at the root). Returns the KML text either
 * way. The extracted size is capped independently of the upload cap so a
 * tiny zip can't expand into something enormous.
 */
export function kmlTextFromUpload(bytes: Uint8Array, filename: string): string {
  const isZip = bytes.length > 3 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!isZip && !/\.kmz$/i.test(filename)) {
    return new TextDecoder().decode(bytes);
  }
  const entries = unzipSync(bytes, {
    filter: (f) => /\.kml$/i.test(f.name) && f.originalSize <= 8 * 1024 * 1024,
  });
  const names = Object.keys(entries);
  if (names.length === 0) throw new Error("KMZ contains no .kml document");
  const main = names.find((n) => /^doc\.kml$/i.test(n)) ?? names.sort()[0]!;
  return new TextDecoder().decode(entries[main]!);
}
