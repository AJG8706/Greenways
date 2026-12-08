"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { mapboxStaticUrl, mercatorFrame } from "@/lib/geo/static-map";
import type { LatLng, PointFt } from "@/lib/geo/types";
import type { WalkCorner } from "@/lib/walk/types";

/**
 * Map mode (HUD spec §10): ALWAYS north-up, framed on the whole lot (plus
 * the buyer when they wander outside it), with a Mapbox satellite backdrop
 * under the drawn layer whenever a token is configured and the image loads
 * — offline or tokenless it degrades to the drawn map, never to nothing.
 * The buyer dot carries a heading wedge, Google-Maps style. Everything is
 * drawn in the same Web Mercator frame as the satellite image, so the lot
 * line sits on the ground where it belongs.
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
  const [imageFailed, setImageFailed] = useState(false);

  const buyerLL = buyer ? fromLocal(buyer) : null;

  // Frame the whole lot; include the buyer only when they're outside it, and
  // quantized so a walker drifting around doesn't refetch imagery every fix.
  const frame = useMemo(() => {
    const ring: LatLng[] = corners.map((c) => ({ lat: c.lat, lng: c.lng }));
    const pts = [...ring];
    if (buyerLL) {
      const inLat = buyerLL.lat >= Math.min(...ring.map((p) => p.lat)) && buyerLL.lat <= Math.max(...ring.map((p) => p.lat));
      const inLng = buyerLL.lng >= Math.min(...ring.map((p) => p.lng)) && buyerLL.lng <= Math.max(...ring.map((p) => p.lng));
      if (!inLat || !inLng) {
        // Quantize to ~360 ft steps: context, without imagery churn.
        pts.push({
          lat: Math.round(buyerLL.lat * 1000) / 1000,
          lng: Math.round(buyerLL.lng * 1000) / 1000,
        });
      }
    }
    return mercatorFrame(pts, VIEW, PAD);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- quantized buyer key
  }, [corners, buyerLL && `${Math.round(buyerLL.lat * 1000)}:${Math.round(buyerLL.lng * 1000)}`]);

  const imageUrl = mapboxToken && !imageFailed ? mapboxStaticUrl(mapboxToken, frame, VIEW) : null;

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
      <svg
        viewBox={`0 0 ${VIEW} ${VIEW}`}
        className="w-full rounded-3"
        style={{ background: "var(--gw-pine-3)", aspectRatio: "1" }}
      >
        {/* satellite backdrop: same mercator window the overlay is drawn in */}
        {imageUrl ? (
          <image
            href={imageUrl}
            x={0}
            y={0}
            width={VIEW}
            height={VIEW}
            onError={() => setImageFailed(true)}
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
      {/* distance badge lower right (§10) */}
      <span
        className="hud-chip num absolute"
        style={{ right: 8, bottom: 8, background: "var(--gw-pine-2)" }}
      >
        {distanceFt ?? "—"} {t("common.ft")} {t("hud.away")}
      </span>
      {imageUrl ? (
        <span
          className="absolute"
          style={{ left: 8, bottom: 8, font: "400 9px var(--gw-font-ui)", color: "rgba(245,243,233,.75)", textShadow: "0 0 3px rgba(27,36,26,.9)" }}
        >
          © Mapbox © Maxar
        </span>
      ) : null}
    </div>
  );
}
