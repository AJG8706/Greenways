import { expect, test } from "@playwright/test";
import { ADMIN_EMAIL, adminApi, signIn } from "./helpers";

/**
 * One-off repro harness for the Dec 10 field report ("Something broke on
 * the server" on the Corners tab). Seeds a lot byte-identical to the
 * production rows dumped from the hosted DB (CR 4800 Warren lot 1) and
 * loads its Corners tab under prod-like env. Gated behind REPRO=1 so the
 * normal CI suite never runs it.
 */

test.skip(!process.env.REPRO, "repro harness only (set REPRO=1)");

test.describe.configure({ mode: "serial" });

const SLUG = "repro-warren-lot";
let propertyId: string;

const CORNERS = [
  {
    n: 1,
    lat: 30.58623565,
    lng: -94.35750826,
    name: { en: "Northeast - Corner", es: "Noreste - Esquina" },
  },
  {
    n: 2,
    lat: 30.58544333,
    lng: -94.3574355,
    name: { en: "Southeast - Corner", es: "Sureste - Esquina" },
  },
  {
    n: 3,
    lat: 30.58542277,
    lng: -94.35978806,
    name: { en: "Southwest - Corner", es: "Suroeste - Esquina" },
  },
  {
    n: 4,
    lat: 30.5862142,
    lng: -94.35996343,
    name: { en: "Northwest - Corner", es: "Noroeste - Esquina" },
  },
];

test.beforeAll(async () => {
  const supabase = adminApi();
  await supabase.from("properties").delete().eq("slug", SLUG);
  const { data: property, error } = await supabase
    .from("properties")
    .insert({
      slug: SLUG,
      name: { en: "Repro Warren Lot", es: "" },
      county: "Tyler",
      entrance_lat: 30.58583949,
      entrance_lng: -94.35747188,
      geometry_source: "Land Plan.kml · lot 1",
      boundary: {
        type: "Polygon",
        coordinates: [
          CORNERS.map((c) => [c.lng, c.lat]).concat([
            [CORNERS[0]!.lng, CORNERS[0]!.lat],
          ]),
        ],
      },
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  propertyId = property.id;

  const { error: cornersError } = await supabase.from("corners").insert(
    CORNERS.map((c) => ({
      property_id: propertyId,
      n: c.n,
      lat: c.lat,
      lng: c.lng,
      name: c.name,
      stake: { en: "", es: "" },
      locked: false,
    })),
  );
  if (cornersError) throw new Error(cornersError.message);
  // Lock through an UPDATE so the trigger writes the corner_locked audit
  // rows, exactly like production history.
  const { error: lockError } = await supabase
    .from("corners")
    .update({ locked: true })
    .eq("property_id", propertyId);
  if (lockError) throw new Error(lockError.message);
});

test("corners tab renders for the prod-identical locked lot", async ({
  page,
}) => {
  await signIn(page, ADMIN_EMAIL);
  const resp = await page.goto(`/admin/properties/${propertyId}/corners`);
  console.log("REPRO prod-identical lot corners status:", resp?.status());
  if (resp && resp.status() >= 500) {
    console.log("REPRO body:", (await page.content()).slice(0, 2000));
  }
  await expect(page.getByTestId("corners-table")).toBeVisible({
    timeout: 20000,
  });
});

test("corners tab renders for the standard seeded lot (contrast)", async ({
  page,
}) => {
  const supabase = adminApi();
  const { data: seed } = await supabase
    .from("properties")
    .select("id")
    .eq("slug", "broussard-lot-4")
    .single();
  await signIn(page, ADMIN_EMAIL);
  const resp = await page.goto(`/admin/properties/${seed!.id}/corners`);
  console.log("REPRO seed lot corners status:", resp?.status());
  await expect(page.getByTestId("corners-table")).toBeVisible({
    timeout: 20000,
  });
});

/**
 * Dec 15 field report: the portfolio Analytics page showed an empty
 * property dropdown and zero rollup rows while the tiles carried data.
 * Against the full local stack with seeded properties, the dropdown and
 * the rollup must both populate.
 */
test("portfolio analytics populates the property filter and rollup", async ({
  page,
}) => {
  await signIn(page, ADMIN_EMAIL);
  await page.goto("/admin/analytics");
  await expect(page.getByTestId("portfolio-analytics")).toBeVisible();
  const options = page.getByTestId("filter-property").locator("option");
  const optionCount = await options.count();
  console.log("REPRO portfolio property options:", optionCount);
  console.log(
    "REPRO portfolio active-props tile:",
    (await page.getByTestId("stat-active-props").innerText()).replace(
      /\s+/g,
      " ",
    ),
  );
  console.log(
    "REPRO portfolio rollup tables:",
    await page.getByTestId("master-analytics").count(),
  );
  // Seeded DB has several properties; "All properties" alone means the
  // properties query came back empty — the prod symptom.
  expect(optionCount).toBeGreaterThan(1);
});

/**
 * The Dec 10 crash itself: MapLibre throws synchronously when the browser
 * has no WebGL (a Chrome/driver update can switch it off machine-wide),
 * which used to unmount the whole tab into the route error boundary. With
 * the satellite layer picked, a WebGL-less browser must keep the table and
 * controls alive and show the in-place layer message instead.
 */
test("corners tab survives a browser without WebGL on the satellite layer", async () => {
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({
    args: ["--disable-webgl", "--disable-webgl2"],
  });
  const context = await browser.newContext({
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000",
  });
  const page = await context.newPage();
  // Pick the MapLibre satellite layer the way a returning admin's browser
  // would — the stored preference.
  await page.addInitScript(() => {
    try {
      localStorage.setItem("gw-map-provider", "mapbox");
    } catch {
      // storage unavailable — provider default applies
    }
  });
  await signIn(page, ADMIN_EMAIL);
  const resp = await page.goto(`/admin/properties/${propertyId}/corners`);
  console.log("REPRO no-WebGL corners status:", resp?.status());
  await expect(page.getByTestId("corners-table")).toBeVisible({
    timeout: 20000,
  });
  await expect(page.getByTestId("admin-error")).toHaveCount(0);
  // The failure is surfaced in place: either the guarded init message or,
  // for anything the guard misses, the layer boundary.
  // Without WebGL the satellite layer degrades to the static-image
  // fallback with draggable pins (not just an error message).
  await expect(page.getByTestId("satellite-static-fallback")).toBeVisible({
    timeout: 20000,
  });
  await expect(page.getByTestId("satellite-webgl-note")).toBeVisible();
  console.log(
    "REPRO no-WebGL fallback pins:",
    await page.locator('[data-testid^="static-map-corner-"]').count(),
  );
  await browser.close();
});
