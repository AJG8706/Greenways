import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { zipSync } from "fflate";
import { kmlTextFromUpload, parseKml, parseKmlMulti } from "@/lib/kml";

const lot4 = readFileSync(
  join(__dirname, "../../data/lot4_gaines_acres.kml"),
  "utf8",
);

describe("KML import (buyer-lot-map standard)", () => {
  it("parses the Lot 4 pilot file", () => {
    const parsed = parseKml(lot4);
    expect(parsed.name).toContain("Lot 4");
    expect(parsed.description).toContain("Jefferson");
    expect(parsed.ring).toHaveLength(5); // 4 corners + closing vertex
    expect(parsed.ring[0]).toEqual({ lat: 30.1737303, lng: -94.1956948 });
    expect(parsed.point).toEqual({ lat: 30.1730626, lng: -94.195866 });
  });

  it("rejects KML without a polygon", () => {
    expect(() =>
      parseKml(
        `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><Point><coordinates>-94,30,0</coordinates></Point></Placemark></Document></kml>`,
      ),
    ).toThrow(/polygon/i);
  });

  it("rejects malformed coordinates", () => {
    expect(() =>
      parseKml(
        `<?xml version="1.0"?><kml><Document><Placemark><Polygon><outerBoundaryIs><LinearRing><coordinates>foo,bar baz</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>`,
      ),
    ).toThrow(/coordinate/i);
  });

  it("handles a Folder wrapper and multiple placemarks", () => {
    const parsed = parseKml(
      `<?xml version="1.0"?><kml><Folder><Placemark><name>pin</name><Point><coordinates>-94.1,30.1,0</coordinates></Point></Placemark><Placemark><name>lot</name><Polygon><outerBoundaryIs><LinearRing><coordinates>-94,30,0 -94,30.001,0 -94.001,30.001,0 -94,30,0</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Folder></kml>`,
    );
    expect(parsed.name).toBe("lot");
    expect(parsed.ring).toHaveLength(4);
    expect(parsed.point).toEqual({ lat: 30.1, lng: -94.1 });
  });
});

describe("kmlTextFromUpload (KMZ support)", () => {
  it("passes plain KML text through untouched", () => {
    const xml = readFileSync(join(__dirname, "../../data/lot4_gaines_acres.kml"), "utf8");
    const out = kmlTextFromUpload(new TextEncoder().encode(xml), "lot4.kml");
    expect(parseKml(out).ring.length).toBeGreaterThan(3);
  });

  it("extracts doc.kml from a KMZ and parses identically", () => {
    const xml = readFileSync(join(__dirname, "../../data/lot4_gaines_acres.kml"), "utf8");
    const kmz = zipSync({ "doc.kml": new TextEncoder().encode(xml), "images/ignored.png": new Uint8Array([1]) });
    const out = kmlTextFromUpload(kmz, "lot4.kmz");
    expect(parseKml(out).ring).toEqual(parseKml(xml).ring);
  });

  it("rejects a KMZ with no KML inside", () => {
    const kmz = zipSync({ "readme.txt": new TextEncoder().encode("nope") });
    expect(() => kmlTextFromUpload(kmz, "broken.kmz")).toThrow(/no .kml/i);
  });

  it("handles stored (uncompressed) entries and a KML in a subfolder", () => {
    const xml = readFileSync(join(__dirname, "../../data/lot4_gaines_acres.kml"), "utf8");
    // level 0 = stored, like some GIS exporters; no doc.kml at the root.
    const kmz = zipSync(
      { "files/boundary.kml": new TextEncoder().encode(xml), "files/overlay.png": new Uint8Array(64) },
      { level: 0 },
    );
    const out = kmlTextFromUpload(kmz, "export.kmz");
    expect(parseKml(out).ring).toEqual(parseKml(xml).ring);
  });
});

describe("CAD plat KMZ (layer folders, tract polygon + lot-line LineStrings)", () => {
  // The FM 1504 final plat: CAD layers exported as folders. TEXT is 31
  // letter-outline polygons, FLATWORK/ESMT/UTIL/ADJOINER are drafting
  // noise, and the lots exist only as 11-BOUNDARY line work whose lot
  // lines end ON the tract ring mid-edge (T-junctions), not at shared
  // vertices. The import must yield the 8 platted lots — nothing else.
  const kmz = readFileSync(join(__dirname, "../../data/fm1504_cad_plat.kmz"));

  it("recovers the 8 platted lots and none of the drafting noise", () => {
    const xml = kmlTextFromUpload(new Uint8Array(kmz), "final.kmz");
    const multi = parseKmlMulti(xml);
    expect(multi.polygons.length).toBe(8);

    const acres = multi.polygons.map((poly) => {
      expect(poly.ring[0]).toEqual(poly.ring[poly.ring.length - 1]); // closed
      const lat0 = (poly.ring[0]!.lat * Math.PI) / 180;
      let s = 0;
      for (let i = 0; i < poly.ring.length - 1; i++) {
        const p = poly.ring[i]!;
        const q = poly.ring[i + 1]!;
        s += p.lng * Math.cos(lat0) * q.lat - q.lng * Math.cos(lat0) * p.lat;
      }
      return (Math.abs(s / 2) * 364567 * 364567) / 43560;
    });
    // Every face is a plausible acreage lot (letter glyphs are square feet).
    for (const a of acres) {
      expect(a).toBeGreaterThan(9);
      expect(a).toBeLessThan(23);
    }
    // The lots tile the 103.9-acre tract.
    const total = acres.reduce((x, y) => x + y, 0);
    expect(total).toBeGreaterThan(102.5);
    expect(total).toBeLessThan(104.5);
  });
});

describe("deed-plot KMZ (survey line work, no Polygon)", () => {
  const kmz = readFileSync(join(__dirname, "../../data/broussard_road.kmz"));

  it("polygonizes the line work into the four platted lots", () => {
    const xml = kmlTextFromUpload(new Uint8Array(kmz), "broussard_road.kmz");
    const multi = parseKmlMulti(xml);
    // Two ~1.49 ac and two ~1.00 ac lots; the ~4.99 ac outer face (the
    // whole tract) and the label leader lines never become lots.
    expect(multi.polygons.length).toBe(4);
    for (const poly of multi.polygons) {
      expect(poly.ring.length).toBeGreaterThanOrEqual(4);
      expect(poly.ring[0]).toEqual(poly.ring[poly.ring.length - 1]);
      for (const p of poly.ring) {
        expect(p.lat).toBeGreaterThan(30.17);
        expect(p.lat).toBeLessThan(30.18);
        expect(p.lng).toBeGreaterThan(-94.2);
        expect(p.lng).toBeLessThan(-94.19);
      }
    }
  });
});
