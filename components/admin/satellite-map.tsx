"use client";

import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { LatLng } from "@/lib/geo/types";
import type { CornerRow } from "./corners-editor";
import { StaticSatelliteMap } from "./static-satellite-map";

/**
 * MapLibre GL + Mapbox Satellite tiles (locked stack choice). Rendered only
 * when NEXT_PUBLIC_MAPBOX_TOKEN exists; the drawn fallback covers the rest.
 */
export function SatelliteMap({
  token,
  corners,
  entrance,
  draggable,
  onCornerDragged,
  onMapClick,
}: {
  token: string;
  corners: CornerRow[];
  entrance: LatLng | null;
  draggable: boolean;
  onCornerDragged: (cornerId: string, next: LatLng) => void;
  onMapClick: (p: LatLng) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [tileError, setTileError] = useState<string | null>(null);
  const [glFailed, setGlFailed] = useState(false);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const callbacksRef = useRef({ onCornerDragged, onMapClick });
  callbacksRef.current = { onCornerDragged, onMapClick };

  useEffect(() => {
    if (!containerRef.current || glFailed) return;

    const ring = corners.map((c) => [c.lng, c.lat] as [number, number]);
    if (ring.length === 0) return;
    const bounds = ring.reduce(
      (b, p) => b.extend(p),
      new maplibregl.LngLatBounds(ring[0], ring[0]),
    );

    // MapLibre throws synchronously when it can't get a WebGL context (a
    // browser or GPU-driver update can switch WebGL off machine-wide). An
    // uncaught throw here unmounts the whole tab, so fail into the same
    // in-place message the tile errors use.
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: {
          version: 8,
          sources: {
            satellite: {
              type: "raster",
              tiles: [
                `https://api.mapbox.com/v4/mapbox.satellite/{z}/{x}/{y}@2x.jpg90?access_token=${token}`,
              ],
              tileSize: 512,
              // Rural imagery often stops at z18; without this cap MapLibre
              // requests z19+ tiles that 404 and the background goes blank
              // (bit every small lot — fitBounds dives past the imagery).
              // Capping the source makes deeper zooms overscale z18 instead.
              maxzoom: 18,
              attribution: "© Mapbox © Maxar",
            },
          },
          layers: [{ id: "satellite", type: "raster", source: "satellite" }],
        },
        bounds,
        // maxZoom keeps a ~1-acre lot from opening past the imagery depth.
        fitBoundsOptions: { padding: 48, maxZoom: 18 },
        attributionControl: { compact: true },
      });
    } catch {
      // No WebGL context (a browser or GPU-driver update can switch it off
      // machine-wide). Fall back to the static-image satellite layer — same
      // imagery, pins still drag, just no pan/zoom.
      setGlFailed(true);
      return;
    }
    mapRef.current = map;

    map.on("load", () => {
      map.addSource("lot", {
        type: "geojson",
        data: {
          type: "Feature",
          properties: {},
          geometry: { type: "Polygon", coordinates: [[...ring, ring[0]!]] },
        },
      });
      // Trailhead Green over a dark casing so the line reads on canopy (HUD spec §10).
      map.addLayer({
        id: "lot-casing",
        type: "line",
        source: "lot",
        paint: {
          "line-color": "#24301F",
          "line-width": 6,
          "line-opacity": 0.9,
        },
      });
      map.addLayer({
        id: "lot-line",
        type: "line",
        source: "lot",
        paint: { "line-color": "#8DBA5E", "line-width": 2.5 },
      });
    });

    // Tile auth failures otherwise render a silently blank background —
    // surface them with the cause so a token restriction that misses this
    // domain is diagnosed from the page itself.
    map.on("error", (e) => {
      const status = (e.error as { status?: number } | undefined)?.status;
      // Mapbox semantics: 401 = the token itself is invalid (rotated,
      // deleted, or mangled in the env var); 403 = a valid token whose URL
      // restrictions exclude this site. Different dashboards fix each.
      if (status === 401) {
        setTileError(
          "Mapbox says the token is invalid (HTTP 401) — it was rotated, deleted, or mis-pasted. Update NEXT_PUBLIC_MAPBOX_TOKEN in Vercel with the current public token (pk.…) from the Mapbox dashboard, then redeploy.",
        );
      } else if (status === 403) {
        setTileError(
          `Mapbox blocked this site (HTTP 403). In the Mapbox dashboard, add ${window.location.origin} to the token's URL restrictions.`,
        );
      }
    });

    map.on("click", (e) => {
      callbacksRef.current.onMapClick({ lat: e.lngLat.lat, lng: e.lngLat.lng });
    });

    markersRef.current = corners.map((c) => {
      const el = document.createElement("div");
      el.dataset.testid = `map-corner-${c.n}`;
      el.style.cssText =
        "width:28px;height:28px;border-radius:50%;background:#BCAA6E;border:2.5px solid #F5F3E9;display:grid;place-items:center;font:700 13px var(--gw-font-display);color:#24301F;cursor:" +
        (draggable ? "grab" : "default");
      el.textContent = String(c.n);
      const marker = new maplibregl.Marker({ element: el, draggable })
        .setLngLat([c.lng, c.lat])
        .addTo(map);
      marker.on("dragend", () => {
        const pos = marker.getLngLat();
        callbacksRef.current.onCornerDragged(c.id, {
          lat: pos.lat,
          lng: pos.lng,
        });
      });
      return marker;
    });

    if (entrance) {
      const el = document.createElement("div");
      el.style.cssText =
        "width:18px;height:18px;border-radius:4px;background:#F5F3E9;display:grid;place-items:center;";
      el.innerHTML =
        '<svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 9 L5 1 L9 9 Z" fill="#48712F"/></svg>';
      new maplibregl.Marker({ element: el })
        .setLngLat([entrance.lng, entrance.lat])
        .addTo(map);
    }

    return () => {
      markersRef.current.forEach((m) => m.remove());
      map.remove();
      mapRef.current = null;
    };
    // Rebuild the map when geometry or lock state changes.
  }, [token, corners, entrance, draggable, glFailed]);

  if (glFailed) {
    return (
      <div className="stack" style={{ gap: "var(--gw-s-2)" }}>
        <StaticSatelliteMap
          token={token}
          corners={corners}
          entrance={entrance}
          draggable={draggable}
          onCornerDragged={onCornerDragged}
          onMapClick={onMapClick}
        />
        <p className="t-small muted" data-testid="satellite-webgl-note">
          Interactive satellite needs WebGL, which this browser has switched off
          (chrome://gpu shows why; a browser restart or graphics-driver update
          usually restores it). Showing a static satellite image instead — pins
          still drag, but there&apos;s no pan or zoom.
        </p>
      </div>
    );
  }

  return (
    <div className="relative">
      <div
        ref={containerRef}
        className="w-full rounded-2"
        style={{ aspectRatio: "1", background: "var(--gw-pine-3)" }}
        data-testid="satellite-map"
      />
      {tileError ? (
        <div
          className="absolute inset-x-0 top-0 rounded-2 p-3 t-small"
          style={{
            background: "rgba(36,48,31,.92)",
            color: "var(--gw-prairie-cream)",
          }}
          role="alert"
          data-testid="satellite-map-error"
        >
          {tileError}
        </div>
      ) : null}
    </div>
  );
}
