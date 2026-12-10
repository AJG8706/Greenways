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
  { n: 1, lat: 30.58623565, lng: -94.35750826, name: { en: "Northeast - Corner", es: "Noreste - Esquina" } },
  { n: 2, lat: 30.58544333, lng: -94.3574355, name: { en: "Southeast - Corner", es: "Sureste - Esquina" } },
  { n: 3, lat: 30.58542277, lng: -94.35978806, name: { en: "Southwest - Corner", es: "Suroeste - Esquina" } },
  { n: 4, lat: 30.5862142, lng: -94.35996343, name: { en: "Northwest - Corner", es: "Noroeste - Esquina" } },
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
        coordinates: [CORNERS.map((c) => [c.lng, c.lat]).concat([[CORNERS[0]!.lng, CORNERS[0]!.lat]])],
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

test("corners tab renders for the prod-identical locked lot", async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  const resp = await page.goto(`/admin/properties/${propertyId}/corners`);
  console.log("REPRO prod-identical lot corners status:", resp?.status());
  if (resp && resp.status() >= 500) {
    console.log("REPRO body:", (await page.content()).slice(0, 2000));
  }
  await expect(page.getByTestId("corners-table")).toBeVisible({ timeout: 20000 });
});

test("corners tab renders for the standard seeded lot (contrast)", async ({ page }) => {
  const supabase = adminApi();
  const { data: seed } = await supabase
    .from("properties")
    .select("id")
    .eq("slug", "broussard-lot-4")
    .single();
  await signIn(page, ADMIN_EMAIL);
  const resp = await page.goto(`/admin/properties/${seed!.id}/corners`);
  console.log("REPRO seed lot corners status:", resp?.status());
  await expect(page.getByTestId("corners-table")).toBeVisible({ timeout: 20000 });
});
