"use client";

import { useMemo, useRef, useState } from "react";
import {
  fromWorld,
  mapboxStaticUrl,
  mercatorFrame,
  toWorld,
} from "@/lib/geo/static-map";
import type { LatLng } from "@/lib/geo/types";
import type { CornerRow } from "./corners-editor";

/**
 * WebGL-free satellite layer: a Mapbox Static Images backdrop under an SVG
 * overlay in the same mercator frame — the buyer mini-map's proven approach
 * — with draggable corner pins. SatelliteMap falls back to this when the
 * browser can't give MapLibre a WebGL context, so the Satellite button
 * keeps working on machines where the GPU path is broken.
 */

const VIEW = 640;
const PAD = 56;

export function StaticSatelliteMap({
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
  const svgRef = useRef<SVGSVGElement>(null);
  const [imgFailed, setImgFailed] = useState(false);
  const [drag, setDrag] = useState<{ id: string; at: LatLng } | null>(null);
  const movedRef = useRef(false);

  const pts = useMemo(
    () => [
      ...corners.map((c) => ({ lat: c.lat, lng: c.lng })),
      ...(entrance ? [entrance] : []),
    ],
    [corners, entrance],
  );
  const frame = useMemo(
    () => (pts.length ? mercatorFrame(pts, VIEW, PAD) : null),
    [pts],
  );
  if (!frame) return null;

  const url = mapboxStaticUrl(token, frame, VIEW);

  function pointerLatLng(e: { clientX: number; clientY: number }): LatLng {
    const rect = svgRef.current!.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * VIEW;
    const y = ((e.clientY - rect.top) / rect.height) * VIEW;
    const pxPerWorld = 256 * Math.pow(2, frame!.zoom);
    const c = toWorld(frame!.center);
    return fromWorld({
      x: c.x + (x - VIEW / 2) / pxPerWorld,
      y: c.y + (y - VIEW / 2) / pxPerWorld,
    });
  }

  const ringPts = corners
    .map((c) => {
      const live = drag && drag.id === c.id ? drag.at : c;
      const s = frame.toScreen({ lat: live.lat, lng: live.lng });
      return `${s.x},${s.y}`;
    })
    .join(" ");

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${VIEW} ${VIEW}`}
      className="w-full rounded-2"
      style={{
        aspectRatio: "1",
        background: "var(--gw-pine-3)",
        touchAction: "none",
        display: "block",
      }}
      data-testid="satellite-static-fallback"
      onPointerUp={(e) => {
        if (!drag && !movedRef.current) onMapClick(pointerLatLng(e));
      }}
    >
      {!imgFailed ? (
        <image
          href={url}
          x={0}
          y={0}
          width={VIEW}
          height={VIEW}
          onError={() => setImgFailed(true)}
        />
      ) : (
        <text
          x={VIEW / 2}
          y={VIEW / 2}
          textAnchor="middle"
          fill="var(--gw-sage-mist)"
          style={{ font: "var(--gw-t-small)" }}
        >
          Satellite imagery failed to load — check the Mapbox token.
        </text>
      )}

      {corners.length >= 3 ? (
        <>
          <polygon
            points={ringPts}
            fill="#8DBA5E"
            fillOpacity={0.12}
            stroke="#24301F"
            strokeWidth={6}
            strokeOpacity={0.9}
            strokeLinejoin="round"
          />
          <polygon
            points={ringPts}
            fill="none"
            stroke="#8DBA5E"
            strokeWidth={2.5}
            strokeLinejoin="round"
          />
        </>
      ) : null}

      {entrance ? (
        <path
          d="M -6 5 L 0 -6 L 6 5 Z"
          transform={`translate(${frame.toScreen(entrance).x} ${frame.toScreen(entrance).y})`}
          fill="#48712F"
          stroke="#F5F3E9"
          strokeWidth={2}
        />
      ) : null}

      {corners.map((c) => {
        const live = drag && drag.id === c.id ? drag.at : c;
        const s = frame.toScreen({ lat: live.lat, lng: live.lng });
        return (
          <g
            key={c.id}
            transform={`translate(${s.x} ${s.y})`}
            data-testid={`static-map-corner-${c.n}`}
            style={{ cursor: draggable ? "grab" : "default" }}
            onPointerDown={(e) => {
              if (!draggable) return;
              e.stopPropagation();
              movedRef.current = false;
              (e.target as Element).setPointerCapture(e.pointerId);
              setDrag({ id: c.id, at: { lat: c.lat, lng: c.lng } });
            }}
            onPointerMove={(e) => {
              if (!drag || drag.id !== c.id) return;
              movedRef.current = true;
              setDrag({ id: c.id, at: pointerLatLng(e) });
            }}
            onPointerUp={(e) => {
              if (!drag || drag.id !== c.id) return;
              e.stopPropagation();
              const at = drag.at;
              setDrag(null);
              if (movedRef.current) onCornerDragged(c.id, at);
            }}
          >
            <circle r={14} fill="#BCAA6E" stroke="#F5F3E9" strokeWidth={2.5} />
            <text
              y={5}
              textAnchor="middle"
              fill="#24301F"
              style={{ font: "700 13px var(--gw-font-display)" }}
            >
              {c.n}
            </text>
          </g>
        );
      })}

      <text
        x={VIEW - 8}
        y={VIEW - 8}
        textAnchor="end"
        fill="#F5F3E9"
        opacity={0.75}
        style={{ font: "10px var(--gw-font-body)" }}
      >
        © Mapbox © Maxar
      </text>
    </svg>
  );
}
