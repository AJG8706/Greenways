import { describe, expect, it } from "vitest";
import * as React from "react";
import { createElement } from "react";
(globalThis as Record<string, unknown>).React = React;
import { renderToString } from "react-dom/server";
import en from "../../messages/en.json";
import { CornersEditor } from "@/components/admin/corners-editor";

const t = (k: string) => {
  const parts = `admin.corners.${k}`.split(".");
  let cur: unknown = en;
  for (const p of parts) cur = (cur as Record<string, unknown>)[p];
  if (typeof cur !== "string") throw new Error(`missing message admin.corners.${k}`);
  return cur;
};

const warren = [
  { id: "a1", n: 1, lat: 30.58623565, lng: -94.35750826, name: { en: "Northeast - Corner", es: "Noreste - Esquina" }, stake: { en: "", es: "" }, approachPhoto: null, stakePhoto: null, locked: true },
  { id: "a2", n: 2, lat: 30.58544333, lng: -94.3574355, name: { en: "Southeast - Corner", es: "Sureste - Esquina" }, stake: { en: "", es: "" }, approachPhoto: null, stakePhoto: null, locked: true },
  { id: "a3", n: 3, lat: 30.58542277, lng: -94.35978806, name: { en: "Southwest - Corner", es: "Suroeste - Esquina" }, stake: { en: "", es: "" }, approachPhoto: null, stakePhoto: null, locked: true },
  { id: "a4", n: 4, lat: 30.5862142, lng: -94.35996343, name: { en: "Northwest - Corner", es: "Noroeste - Esquina" }, stake: { en: "", es: "" }, approachPhoto: null, stakePhoto: null, locked: true },
];

describe("repro: corners tab SSR with prod rows", () => {
  it("renders Warren lot 1 exactly as prod serves it", () => {
    const labels = {
      ...Object.fromEntries(
        ["title","importKml","source","verified","locked","lock","lockHint","unlock","undo","order","entrance","stakeDesc","mapSource","mapDrawn","mapSatellite","mapGoogle","testLot","placeTestSquare","placeTestSquarePrompt","testLotNote","useMyLocation","locating","noGeolocation","setFromGps","gpsCaptured"].map((k) => [k, t(k)]),
      ),
      corner: t("cols.corner"), lat: t("cols.lat"), lng: t("cols.lng"), stake: t("cols.stake"), photos: t("cols.photos"),
    };
    const html = renderToString(
      createElement(CornersEditor as never, {
        propertyId: "b7c4ae02",
        mapboxToken: "pk.prod-like-token",
        googleKey: "AIza-prod-like-key",
        corners: warren,
        entrance: { lat: 30.58583949, lng: -94.35747188 },
        geometrySource: "Land Plan.kml · lot 1",
        isTestLot: false,
        lastLockEvent: { action: "corner_locked", at: "2026-09-24 19:01:27.039315+00" },
        labels,
      } as never),
    );
    expect(html.length).toBeGreaterThan(1000);
  });
});
