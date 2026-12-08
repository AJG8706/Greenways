"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  fromWorld,
  gestureFrame,
  mapboxStaticUrl,
  mercatorFrame,
  mercatorFrameAt,
  toWorld,
  type MapFrame,
} from "@/lib/geo/static-map";
import type { LatLng, PointFt } from "@/lib/geo/types";
import type { WalkCorner } from "@/lib/walk/types";

/**
 * Map mode (HUD spec §10): ALWAYS north-up, framed on the whole lot (plus
 * the buyer when they wander outside it), with a Mapbox satellite backdrop
 * under the drawn layer whenever a token is configured and the image loads
 * — offline or tokenless it degrades to the drawn map, never to nothing.
 * Pinch, drag and scroll-wheel zoom work like any map app: the gesture
 * transforms the view live, and on release the satellite window refetches
 * for the new frame. A Recenter chip puts the lot back. The buyer dot
 * carries a heading wedge, Google-Maps style.
 */
export function MiniMap({
  corners,
  buyer,
  fromLocal,
  headingDeg,
  trackedId,
  foundIds,
  distanceFt,
  mapboxToken,
}: {
  corners: WalkCorner[];
  /** Filtered fix in local feet; fromLocal turns it back into lat/lng. */
  buyer: PointFt | null;
  fromLocal: (p: PointFt) => LatLng;
  /** True heading in degrees (0 = north), or null before the first reading. */
  headingDeg: number | null;
  trackedId: string;
  foundIds: ReadonlySet<string>;
  distanceFt: number | null;
  mapboxToken: string | null;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const VIEW = 400;
  const PAD = 48;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [override, setOverride] = useState<{ center: LatLng; zoom: number } | null>(null);
  const [live, setLive] = useState<{ ox: number; oy: number; dx: number; dy: number; s: number } | null>(null);

  const buyerLL = buyer ? fromLocal(buyer) : null;

  // Auto frame: the whole lot; include the buyer only when they're outside
  // it, quantized so a walker drifting around doesn't refetch imagery.
  const autoFrame = useMemo(() => {
    const ring: LatLng[] = corners.map((c) => ({ lat: c.lat, lng: c.lng }));
    const pts = [...ring];
    if (buyerLL) {
      const inLat = buyerLL.lat >= Math.min(...ring.map((p) => p.lat)) && buyerLL.lat <= Math.max(...ring.map((p) => p.lat));
      const inLng = buyerLL.lng >= Math.min(...ring.map((p) => p.lng)) && buyerLL.lng <= Math.max(...ring.map((p) => p.lng));
      if (!inLat || !inLng) {
        pts.push({
          lat: Math.round(buyerLL.lat * 1000) / 1000,
          lng: Math.round(buyerLL.lng * 1000) / 1000,
        });
      }
    }
    return mercatorFrame(pts, VIEW, PAD);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- quantized buyer key
  }, [corners, buyerLL && `${Math.round(buyerLL.lat * 1000)}:${Math.round(buyerLL.lng * 1000)}`]);

  const frame: MapFrame = override
    ? mercatorFrameAt(override.center, override.zoom, VIEW)
    : autoFrame;
  const frameRef = useRef(frame);
  frameRef.current = frame;
  const autoRef = useRef(autoFrame);
  autoRef.current = autoFrame;

  // ---- gestures: pinch to zoom, drag to pan, wheel for desktop ----
  const wrapRef = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gestureRef = useRef<{
    center: LatLng;
    zoom: number;
    mid: { x: number; y: number };
    dist: number | null;
  } | null>(null);
  const liveRef = useRef(live);
  liveRef.current = live;

  const localPoint = (e: { clientX: number; clientY: number }) => {
    const rect = wrapRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top, w: rect.width };
  };

  const applyGesture = (
    startPx: { x: number; y: number },
    endPx: { x: number; y: number },
    scale: number,
    base: { center: LatLng; zoom: number },
    widthPx: number,
  ) => {
    const k = VIEW / Math.max(widthPx, 1);
    const next = gestureFrame(
      base.center,
      base.zoom,
      VIEW,
      { x: startPx.x * k, y: startPx.y * k },
      { x: endPx.x * k, y: endPx.y * k },
      scale,
    );
    // Never zoom far below the lot view, and never lose the lot entirely:
    // instead of dropping a runaway pan (which snapped the view back), pull
    // the center in just enough to keep the lot within reach.
    next.zoom = Math.max(next.zoom, autoRef.current.zoom - 1.5);
    const check = mercatorFrameAt(next.center, next.zoom, VIEW);
    const lotAt = check.toScreen(autoRef.current.center);
    const limit = VIEW * 1.2;
    const offX = lotAt.x - VIEW / 2;
    const offY = lotAt.y - VIEW / 2;
    const pullX = Math.min(Math.max(offX, -limit), limit) - offX;
    const pullY = Math.min(Math.max(offY, -limit), limit) - offY;
    if (pullX !== 0 || pullY !== 0) {
      const pxPerWorld = 256 * Math.pow(2, next.zoom);
      const w = toWorld(next.center);
      next.center = fromWorld({ x: w.x - pullX / pxPerWorld, y: w.y - pullY / pxPerWorld });
    }
    // Back near the automatic view = hand the frame back to auto-follow.
    const autoAt = mercatorFrameAt(next.center, next.zoom, VIEW).toScreen(autoRef.current.center);
    if (
      Math.abs(next.zoom - autoRef.current.zoom) < 0.05 &&
      Math.hypot(autoAt.x - VIEW / 2, autoAt.y - VIEW / 2) < 24
    ) {
      setOverride(null);
      return;
    }
    setOverride(next);
  };

  const snapshot = () => {
    const pts = [...pointers.current.values()];
    if (pts.length === 0) {
      gestureRef.current = null;
      return;
    }
    const mid = {
      x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
      y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
    };
    const dist =
      pts.length >= 2 ? Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y) : null;
    gestureRef.current = {
      center: frameRef.current.center,
      zoom: frameRef.current.zoom,
      mid,
      dist,
    };
  };

  const commit = () => {
    const g = gestureRef.current;
    const l = liveRef.current;
    if (g && l && wrapRef.current) {
      applyGesture(
        g.mid,
        { x: g.mid.x + l.dx, y: g.mid.y + l.dy },
        l.s,
        { center: g.center, zoom: g.zoom },
        wrapRef.current.getBoundingClientRect().width,
      );
    }
    setLive(null);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    wrapRef.current?.setPointerCapture(e.pointerId);
    commit();
    pointers.current.set(e.pointerId, localPoint(e));
    snapshot();
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId) || !gestureRef.current) return;
    pointers.current.set(e.pointerId, localPoint(e));
    const g = gestureRef.current;
    const pts = [...pointers.current.values()];
    const mid = {
      x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
      y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
    };
    const dist =
      pts.length >= 2 ? Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y) : null;
    // Clamp the LIVE scale to the same zoom limits the commit enforces, so
    // what's under the fingers is what lands when they lift.
    const raw = g.dist && dist ? dist / g.dist : 1;
    const sMin = Math.pow(2, autoRef.current.zoom - 1.5 - g.zoom);
    const sMax = Math.pow(2, 20 - g.zoom);
    const s = Math.min(Math.max(raw, sMin), sMax);
    setLive({ ox: g.mid.x, oy: g.mid.y, dx: mid.x - g.mid.x, dy: mid.y - g.mid.y, s });
  };
  const onPointerEnd = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    commit();
    pointers.current.delete(e.pointerId);
    snapshot();
  };

  // Wheel zoom (desktop / demo): needs a non-passive listener to stop the
  // page from scrolling under the map.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const p = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      applyGesture(p, p, Math.exp(-e.deltaY * 0.0018), {
        center: frameRef.current.center,
        zoom: frameRef.current.zoom,
      }, rect.width);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
     
  }, []);

  const rawUrl = mapboxToken ? mapboxStaticUrl(mapboxToken, frame, VIEW) : null;
  const imageUrl = rawUrl && rawUrl !== failedUrl ? rawUrl : null;

  const ringPath =
    corners
      .map((c, i) => {
        const s = frame.toScreen({ lat: c.lat, lng: c.lng });
        return `${i === 0 ? "M" : "L"}${s.x.toFixed(1)},${s.y.toFixed(1)}`;
      })
      .join(" ") + " Z";

  const trackedCorner = corners.find((c) => c.id === trackedId)!;
  const trackedS = frame.toScreen({ lat: trackedCorner.lat, lng: trackedCorner.lng });
  const buyerS = buyerLL ? frame.toScreen(buyerLL) : null;
  const label =
    (locale === "es" ? trackedCorner.name.es : trackedCorner.name.en) ||
    t("common.cornerShort", { n: trackedCorner.n });

  return (
    <div className="relative mx-auto w-full" style={{ maxWidth: 340 }} data-testid="mini-map">
      <div
        ref={wrapRef}
        style={{ touchAction: "none", overflow: "hidden", borderRadius: "var(--gw-r-3, 16px)" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <div
          style={
            live
              ? {
                  transform: `translate(${live.dx}px, ${live.dy}px) scale(${live.s})`,
                  transformOrigin: `${live.ox}px ${live.oy}px`,
                }
              : undefined
          }
        >
          <svg
            viewBox={`0 0 ${VIEW} ${VIEW}`}
            className="w-full"
            style={{ background: "var(--gw-pine-3)", aspectRatio: "1", display: "block" }}
          >
            {/* satellite backdrop: same mercator window the overlay is drawn in */}
            {imageUrl ? (
              <image
                href={imageUrl}
                x={0}
                y={0}
                width={VIEW}
                height={VIEW}
                onError={() => setFailedUrl(imageUrl)}
                data-testid="mini-map-satellite"
              />
            ) : null}

            {/* lot line: casing + Trailhead Green */}
            <path d={ringPath} fill="rgba(141,186,94,.08)" stroke="var(--gw-pine-shadow)" strokeWidth={6} strokeLinejoin="round" />
            <path d={ringPath} fill="none" stroke="var(--gw-trailhead-green)" strokeWidth={2.5} strokeLinejoin="round" />

            {/* guide line buyer → tracked pin */}
            {buyerS ? (
              <>
                <line x1={buyerS.x} y1={buyerS.y} x2={trackedS.x} y2={trackedS.y} stroke="var(--gw-pine-shadow)" strokeWidth={5} />
                <line x1={buyerS.x} y1={buyerS.y} x2={trackedS.x} y2={trackedS.y} stroke="var(--gw-trailhead-green)" strokeWidth={2} strokeDasharray="6 6" />
              </>
            ) : null}

            {/* corner pins in screen pixels */}
            {corners.map((c) => {
              const p = frame.toScreen({ lat: c.lat, lng: c.lng });
              const found = foundIds.has(c.id);
              const isTracked = c.id === trackedId;
              return (
                <g key={c.id} transform={`translate(${p.x}, ${p.y})`}>
                  {isTracked ? (
                    <circle r={22} fill="rgba(141,186,94,.25)" className="motion-reduce:hidden">
                      <animate attributeName="r" values="16;26;16" dur="2s" repeatCount="indefinite" />
                    </circle>
                  ) : null}
                  <circle
                    r={isTracked ? 14 : 10}
                    fill={found ? "var(--gw-trailhead-green)" : isTracked ? "var(--gw-trailhead-green)" : "var(--gw-harvest-gold)"}
                    stroke="var(--gw-prairie-cream)"
                    strokeWidth={isTracked ? 3 : 2}
                  />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    style={{ font: "700 11px var(--gw-font-ui)", fill: "var(--gw-pine-shadow)" }}
                  >
                    {found ? "✓" : c.n}
                  </text>
                </g>
              );
            })}

            {/* tracked corner label, clamped inside the view */}
            <text
              x={Math.min(Math.max(trackedS.x, 50), VIEW - 50)}
              y={trackedS.y > 46 ? trackedS.y - 26 : trackedS.y + 34}
              textAnchor="middle"
              paintOrder="stroke"
              style={{
                font: "600 13px var(--gw-font-display)",
                fill: "var(--gw-prairie-cream)",
                stroke: "rgba(27,36,26,.85)",
                strokeWidth: 3,
              }}
            >
              {label}
            </text>

            {/* buyer dot with a heading wedge (which way you're facing/moving) */}
            {buyerS ? (
              <g transform={`translate(${buyerS.x}, ${buyerS.y})`} data-testid="buyer-dot">
                {headingDeg !== null ? (
                  <g transform={`rotate(${headingDeg})`}>
                    <path
                      d="M0,-19 L7,-8 L-7,-8 Z"
                      fill="var(--gw-trailhead-green)"
                      stroke="var(--gw-prairie-cream)"
                      strokeWidth={1.5}
                      strokeLinejoin="round"
                    />
                  </g>
                ) : null}
                <circle r={8} fill="var(--gw-trailhead-green)" stroke="var(--gw-prairie-cream)" strokeWidth={3} />
              </g>
            ) : null}

            {/* N chip — the view never rotates: up is always north */}
            <g transform="translate(26, 26)">
              <circle r={13} fill="rgba(27,36,26,.55)" />
              <text textAnchor="middle" dominantBaseline="central" style={{ font: "700 12px var(--gw-font-ui)", fill: "var(--gw-prairie-cream)" }}>
                N
              </text>
            </g>
          </svg>
        </div>
      </div>
      {/* distance badge lower right (§10) */}
      <span
        className="hud-chip num absolute"
        style={{ right: 8, bottom: 8, background: "var(--gw-pine-2)", pointerEvents: "none" }}
      >
        {distanceFt ?? "—"} {t("common.ft")} {t("hud.away")}
      </span>
      {override ? (
        <button
          type="button"
          className="hud-chip absolute"
          style={{ right: 8, top: 8, background: "var(--gw-pine-2)" }}
          onClick={() => setOverride(null)}
          data-testid="map-recenter"
        >
          ⌖ {t("map.recenter")}
        </button>
      ) : null}
      {imageUrl ? (
        <span
          className="absolute"
          style={{ left: 8, bottom: 8, font: "400 9px var(--gw-font-ui)", color: "rgba(245,243,233,.75)", textShadow: "0 0 3px rgba(27,36,26,.9)", pointerEvents: "none" }}
        >
          © Mapbox © Maxar
        </span>
      ) : null}
    </div>
  );
}
