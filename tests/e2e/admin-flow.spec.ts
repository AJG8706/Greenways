import { expect, test } from "@playwright/test";
import path from "node:path";
import { ADMIN_EMAIL, adminApi, signIn } from "./helpers";

const KML_PATH = path.join(__dirname, "../../data/lot4_gaines_acres.kml");
const MASTER_KML_PATH = path.join(__dirname, "../../data/warren_land_plan.kml");
const EDITOR_EMAIL = "e2e-editor@texasgreenerpastures.com";
const E2E_PROPERTY = "E2E Broussard Lot 4";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Clean slate for re-runs.
  const supabase = adminApi();
  await supabase.from("properties").delete().ilike("slug", "e2e-%");
  await supabase.from("invites").delete().eq("email", EDITOR_EMAIL);
  const { data: users } = await supabase.auth.admin.listUsers();
  for (const u of users?.users ?? []) {
    if (u.email === EDITOR_EMAIL) await supabase.auth.admin.deleteUser(u.id);
  }
  await supabase.from("team_users").delete().eq("email", EDITOR_EMAIL);
});

test("sign-in never says whether an email is on the team", async ({ page }) => {
  // An unknown email gets the same neutral answer as a real one (no
  // enumeration oracle) — and no magic link actually goes out for it:
  // the auth.users invite trigger stays the hard gate.
  await page.goto("/admin/sign-in");
  await page.getByRole("textbox").fill("stranger@example.com");
  await page.getByRole("button", { name: /sign-in link/i }).click();
  await expect(page.getByRole("status")).toContainText(
    /if there's a team account/i,
  );
  const { data: users } = await adminApi().auth.admin.listUsers();
  expect(users?.users.some((u) => u.email === "stranger@example.com")).toBe(
    false,
  );
});

test("invited admin signs in via magic link", async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  await expect(page).toHaveURL(/\/admin\/properties/);
  await expect(page.getByTestId("properties-table")).toBeVisible();
});

test("create property → import KML → corners numbered clockwise from entrance", async ({
  page,
}) => {
  await signIn(page, ADMIN_EMAIL);

  await page.getByTestId("new-property").click();
  await page.getByRole("textbox").first().fill(E2E_PROPERTY);
  await page.getByPlaceholder("Jefferson").fill("Jefferson");
  await page.getByTestId("create-property").click();
  await expect(page.getByTestId("property-title")).toHaveText(E2E_PROPERTY);

  await page.getByTestId("tab-corners").click();
  await page.getByTestId("kml-input").setInputFiles(KML_PATH);

  const table = page.getByTestId("corners-table");
  await expect(table.locator("tbody tr")).toHaveCount(4);
  await expect(table).toContainText("C1");
  await expect(table).toContainText("C4");
  await expect(page.getByTestId("entrance-coords")).toBeVisible();
  await expect(page.getByTestId("drawn-map")).toBeVisible();

  // Import defaults the entrance to the first edge (KML order starts at NE),
  // so C1 = NE until the entrance is confirmed.
  const firstRow = table.locator("tbody tr").first();
  await expect(firstRow).toContainText("30.1737");
  await expect(firstRow).toContainText("-94.1956");

  // Move the entrance to the Broussard Rd frontage (top of the drawn map):
  // numbering re-derives to the Gate 1 layout, C1 = NW (30.173932, −94.196061).
  await page.getByRole("button", { name: "Move entrance" }).click();
  const map = page.getByTestId("drawn-map");
  const box = await map.boundingBox();
  if (!box) throw new Error("drawn map not visible");
  await map.click({ position: { x: box.width / 2, y: box.height * 0.09 } });
  await expect(firstRow).toContainText("30.1739");
  await expect(firstRow).toContainText("-94.1960");

  // Verify and lock (CAD-verified); as admin the unlock action appears.
  await page.getByTestId("lock-corners").click();
  await expect(page.getByTestId("unlock-corners")).toBeVisible();

  // Re-import while locked must refuse (guardrail #2).
  await expect(page.getByTestId("import-kml")).toBeDisabled();
});

test("assemble: KML attached at creation imports corners in the same step", async ({
  page,
}) => {
  await signIn(page, ADMIN_EMAIL);

  await page.getByTestId("new-property").click();
  await page.getByRole("textbox").first().fill("E2E Assemble Lot");
  await page.getByPlaceholder("Jefferson").fill("Jefferson");
  await page.getByTestId("new-property-kml").setInputFiles(KML_PATH);
  await page.getByTestId("create-property").click();
  await expect(page.getByTestId("property-title")).toHaveText(
    "E2E Assemble Lot",
  );

  // Overview checklist: geometry landed with creation, verify is the next step.
  await expect(page.getByTestId("assembly-checklist")).toBeVisible();
  await expect(page.getByTestId("stage-geometry")).toHaveText(/done/i);
  await expect(page.getByTestId("stage-verify")).toHaveText(/next/i);
  await expect(page.getByTestId("next-step")).toContainText(/lock/i);

  await page.getByTestId("tab-corners").click();
  await expect(
    page.getByTestId("corners-table").locator("tbody tr"),
  ).toHaveCount(4);
});

test("assemble: a master KML at creation splits into lot properties", async ({
  page,
  request,
}) => {
  await signIn(page, ADMIN_EMAIL);

  await page.getByTestId("new-property").click();
  await page.getByRole("textbox").first().fill("E2E Warren Master");
  await page.getByTestId("new-property-kml").setInputFiles(MASTER_KML_PATH);
  await page.getByTestId("create-property").click();
  await expect(page.getByTestId("property-title")).toHaveText(
    "E2E Warren Master",
  );
  const masterUrl = page.url();

  // Master overview shows the lots table instead of the assembly checklist.
  await expect(page.getByTestId("lots-card")).toBeVisible();
  await expect(page.getByTestId("assembly-checklist")).toHaveCount(0);
  await expect(page.getByTestId("lots-table").locator("tbody tr")).toHaveCount(
    10,
  );

  // Reorder: move the first lot down one slot, then Sort by name puts it back
  // (the seeded names carry their lot numbers, and the sort is natural order).
  const firstLotLink = () =>
    page
      .getByTestId("lots-table")
      .locator("tbody tr")
      .first()
      .getByRole("link");
  const firstName = await firstLotLink().innerText();
  await page.locator('[data-testid^="lot-down-"]').first().click();
  await expect(firstLotLink()).not.toHaveText(firstName, { timeout: 15_000 });
  await page.getByTestId("sort-lots-by-name").click();
  await expect(firstLotLink()).toHaveText(firstName, { timeout: 15_000 });

  // Bulk edit: one apply touches every lot; each stays editable on its own.
  // A successful apply reloads the page — the flipped pills are the receipt.
  await page.getByTestId("bulk-sale-select").selectOption("under_contract");
  await page.getByTestId("bulk-apply").click();
  await expect(
    page.getByTestId("lots-table").locator("tbody .pill-contract"),
  ).toHaveCount(10, {
    timeout: 15_000,
  });
  const { data: lotRows } = await adminApi()
    .from("properties")
    .select("sale_status")
    .like("slug", "e2e-warren-master-lot-%");
  expect(lotRows?.map((r) => r.sale_status)).toEqual(
    Array(10).fill("under_contract"),
  );

  // Properties list: masters collapse; lots expand on the chevron.
  await page.goto("/admin/properties");
  const toggle = page.locator('[data-testid^="toggle-master-"]');
  await expect(toggle).toHaveCount(1);
  await expect(page.locator('tr[data-lot="true"]')).toHaveCount(0);
  await toggle.click();
  await expect(page.locator('tr[data-lot="true"]')).toHaveCount(10);

  // Master Publish tab: link + QR + publish-all (nothing ready yet) + sign.
  await page.goto(masterUrl);
  await page.getByTestId("tab-publish").click();
  await expect(page.getByTestId("master-publish-hint")).toBeVisible();
  await expect(page.getByTestId("qr-image")).toBeVisible();
  await expect(page.getByTestId("master-publish-tally")).toContainText(
    "0 of 10",
  );
  await expect(page.getByTestId("publish-all-lots")).toBeDisabled();
  await expect(page.getByTestId("gate-sign-link")).toBeVisible();

  // Printable gate sign renders the big QR for the picker.
  await page.goto(`/admin/sign/${masterUrl.split("/").pop()}`);
  await expect(page.getByTestId("sign-qr")).toBeVisible();
  await expect(page.getByTestId("print-sign")).toBeVisible();

  // Master Photos tab: the bulk intake replaces the per-lot checklist.
  await page.goto(masterUrl);
  await page.getByTestId("tab-photos").click();
  await expect(page.getByTestId("bulk-photo-intake")).toBeVisible();

  // Master Analytics tab: per-lot rollup, one row per lot + totals.
  await page.getByTestId("tab-analytics").click();
  await expect(
    page.getByTestId("master-analytics").locator("tbody tr"),
  ).toHaveCount(11);

  // The funnel table sits under the rollup: one row per lot, five stages,
  // and the bar column carries its color-keyed label.
  await expect(
    page.getByTestId("funnel-table").locator("tbody tr"),
  ).toHaveCount(10);
  await expect(page.getByTestId("funnel-bar-label")).toContainText("Opened");

  // Column headers sort: clicking Walks marks the column sorted and keeps
  // every lot row (plus totals) in the table.
  await page.getByTestId("sort-rollup-walks").click();
  await expect(
    page.locator('[data-testid="master-analytics"] th[aria-sort]'),
  ).toHaveCount(1);
  await expect(
    page.getByTestId("master-analytics").locator("tbody tr"),
  ).toHaveCount(11);

  // Portfolio analytics: the sidebar page rolls every property up with the
  // same tables; the seeded prospect links put at least one row in it.
  await page.goto("/admin/analytics");
  await expect(page.getByTestId("portfolio-analytics")).toBeVisible();
  await expect(page.getByTestId("analytics-tiles")).toBeVisible();
  await expect(page.getByTestId("stat-active-props")).toBeVisible();

  // Filters live in the URL and re-render the report server-side.
  await page.getByTestId("filter-range").selectOption("30");
  await page.waitForURL("**/admin/analytics?*range=30*");
  await expect(page.getByTestId("portfolio-analytics")).toBeVisible();
  await page.getByTestId("filter-kind").selectOption("prospect");
  await page.waitForURL("**/admin/analytics?*kind=prospect*");
  await expect(page.getByTestId("analytics-tiles")).toBeVisible();

  // Buyer side: a fully-draft subdivision does not exist for the public —
  // the picker page itself (name, lot counts) is team-only until something
  // publishes. The `request` fixture carries no session cookie.
  const anonMaster = await request.get("/walk/e2e-warren-master");
  expect(anonMaster.status()).toBe(404);

  // For the signed-in team the master link is the lot picker. Every
  // platted lot is listed so the picker matches the scarcity line, but
  // nothing is locked yet, so all ten render as non-clickable
  // "coming soon" tiles — and the scarcity line counts sale status across
  // ALL platted lots (the bulk edit above put all 10 under contract).
  await page.goto("/walk/e2e-warren-master");
  await expect(page.getByTestId("lot-picker").locator("li")).toHaveCount(10);
  await expect(page.getByTestId("lot-picker").getByRole("link")).toHaveCount(0);
  await expect(page.getByTestId("lots-remaining")).toContainText("0 of 10");

  // A lot is a full property with corners of its own and a way back up.
  await page.goto(masterUrl);
  await page
    .getByTestId("lots-table")
    .locator("tbody tr")
    .first()
    .getByRole("link")
    .click();
  await expect(page.getByTestId("lot-breadcrumb")).toContainText(
    "E2E Warren Master",
  );
  await expect(page.getByTestId("assembly-checklist")).toBeVisible();
  await page.getByTestId("tab-corners").click();
  await expect(
    page.getByTestId("corners-table").locator("tbody tr"),
  ).toHaveCount(4);

  // Duplicate a lot: a fresh DRAFT sibling with the same geometry, corners
  // copied UNLOCKED (the CAD lock step re-runs on the copy), nothing
  // property-scoped (photos, links, publish state) carried over.
  await page.goto(masterUrl);
  await page.locator('[data-testid^="duplicate-"]').first().click();
  await expect(page.getByTestId("lots-table").locator("tbody tr")).toHaveCount(
    11,
    {
      timeout: 15_000,
    },
  );
  const { data: copy } = await adminApi()
    .from("properties")
    .select("id, status, es_reviewed, sale_status, corners(locked)")
    .like("slug", "e2e-warren-master-lot-%-copy")
    .single();
  expect(copy!.status).toBe("draft");
  expect(copy!.es_reviewed).toBe(false);
  expect(copy!.sale_status).toBe("available");
  expect(copy!.corners.length).toBeGreaterThanOrEqual(3);
  expect(copy!.corners.every((c: { locked: boolean }) => !c.locked)).toBe(true);

  // Folder semantics: deleting the master deletes its lots with it.
  // (The breadcrumb lives on the Overview tab; we're on Corners — go direct.)
  await page.goto(masterUrl);
  await expect(page.getByTestId("lots-card")).toBeVisible();
  await page.getByTestId("delete-property").click();
  await page.getByTestId("delete-confirm-input").fill("E2E Warren Master");
  await page.getByTestId("delete-confirm").click();
  await expect(page).toHaveURL(/\/admin\/properties$/);
  await expect(page.getByTestId("properties-table")).not.toContainText(
    "E2E Warren Master",
  );
  const { data: leftovers } = await adminApi()
    .from("properties")
    .select("id")
    .like("slug", "e2e-warren-master%");
  expect(leftovers).toEqual([]);
});

test("photos tab records a property capture (upload twice = replace)", async ({
  page,
}) => {
  await signIn(page, ADMIN_EMAIL);
  await page.getByRole("link", { name: E2E_PROPERTY }).click();
  await page.getByTestId("tab-photos").click();

  const tinyJpeg = {
    name: "aerial.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from(
      "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a" +
        "HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAA" +
        "AAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
      "base64",
    ),
  };

  await expect(page.getByTestId("photo-state-aerial")).toContainText(
    /missing/i,
  );
  await page.getByTestId("photo-input-aerial").setInputFiles(tinyJpeg);
  await expect(page.getByTestId("photo-state-aerial")).toContainText(/ready/i, {
    timeout: 15_000,
  });

  // Second upload replaces the capture row (the old upsert 500'd here:
  // ON CONFLICT cannot match the partial capture unique index).
  await page.getByTestId("photo-input-aerial").setInputFiles(tinyJpeg);
  await expect(page.locator(".banner-error")).toHaveCount(0);
  await expect(page.getByTestId("photo-state-aerial")).toContainText(/ready/i);
});

test("admin invites a second team member from the Team tab", async ({
  page,
}) => {
  await signIn(page, ADMIN_EMAIL);
  await page.goto("/admin/team");
  await page.getByTestId("invite-email").fill(EDITOR_EMAIL);
  await page.getByTestId("invite-role").selectOption("editor");
  await page.getByTestId("send-invite").click();
  await expect(page.getByTestId("team-table")).toContainText(EDITOR_EMAIL);
});

test("invited editor signs in, edits content, and gets the unlock affordance", async ({
  page,
}) => {
  await signIn(page, EDITOR_EMAIL);
  await expect(page).toHaveURL(/\/admin\/properties/);

  // First-ever sign-in lands on the welcome explaining the link-is-your-sign-in
  // model (the invite email confused people expecting a confirmation step).
  await expect(page.getByTestId("welcome-card")).toBeVisible();
  await expect(page.getByTestId("welcome-card")).toContainText(/no password/i);

  await page.getByRole("link", { name: E2E_PROPERTY }).click();
  await page.getByTestId("tab-content").click();
  await page.getByRole("textbox").first().fill(`${E2E_PROPERTY} (edited)`);
  await page.getByTestId("save-content").click();
  await expect(page.getByRole("status")).toContainText(/saved/i);

  // Corners are locked; unlocking is a team action (audit-logged), so the
  // editor sees the same unlock button an admin does.
  await page.getByTestId("tab-corners").click();
  await expect(page.getByTestId("corners-table")).toBeVisible();
  await expect(page.getByTestId("unlock-corners")).toBeVisible();

  // The activity trail is admin-only: no nav entry, and the page bounces.
  await expect(page.getByRole("link", { name: "Activity" })).toHaveCount(0);
  await page.goto("/admin/activity");
  await expect(page).toHaveURL(/\/admin\/properties/);
});

test("activity page shows sign-ins and the audit trail (admin only)", async ({
  page,
}) => {
  await signIn(page, ADMIN_EMAIL);
  await page.getByRole("link", { name: "Activity" }).click();

  // Sign-ins land in the trail via /auth/confirm, so this very session shows.
  const signIns = page.getByTestId("sign-ins-card");
  await expect(signIns).toContainText(
    new RegExp(ADMIN_EMAIL.split("@")[0]!, "i"),
    {
      timeout: 15_000,
    },
  );
  await expect(signIns).toContainText(/last signed in/i);

  // Earlier tests locked corners and imported KML — those actions are here,
  // attributed and readable.
  const table = page.getByTestId("activity-table");
  await expect(table).toContainText("Signed in");
  await expect(table).toContainText("Imported KML geometry");
  await expect(table).toContainText("Locked a corner");
});

test("unreviewed Spanish is noted but no longer blocks publish", async ({
  page,
}) => {
  await signIn(page, ADMIN_EMAIL);
  await page.getByRole("link", { name: new RegExp(E2E_PROPERTY) }).click();
  await page.getByTestId("tab-publish").click();
  await expect(page.getByTestId("es-unreviewed-note")).toBeVisible();
  await expect(page.getByTestId("publish-toggle")).toBeEnabled();
});

test("demo mode is off by default and gates the simulated walk scenarios", async ({
  page,
}) => {
  await signIn(page, ADMIN_EMAIL);
  await page.getByRole("link", { name: new RegExp(E2E_PROPERTY) }).click();
  await page.getByTestId("tab-demo").click();

  // A newly created property is live-GPS only: no simulation offered.
  await expect(page.getByTestId("live-gps-banner")).toBeVisible();
  await expect(page.getByTestId("launch-demo-clean")).toHaveCount(0);
  await expect(page.getByTestId("launch-live-walk")).toHaveAttribute(
    "href",
    /\/walk\/[^?]+$/,
  );

  // Turning demo mode on brings up the scenario launchers, without a reload.
  await page.getByTestId("demo-mode-toggle").click();
  // Button asChild puts the testid on the anchor itself.
  await expect(page.getByTestId("launch-demo-clean")).toHaveAttribute(
    "href",
    /\/walk\/.+\?demo=clean/,
  );
  await expect(page.getByTestId("launch-demo-boundary")).toBeVisible();
  await expect(page.getByTestId("live-gps-banner")).toHaveCount(0);
});

test("archiving keeps a sold property's pages while hiding it from the list", async ({
  page,
}) => {
  await signIn(page, ADMIN_EMAIL);
  await page.getByRole("link", { name: new RegExp(E2E_PROPERTY) }).click();
  await page.getByTestId("archive-property").click();
  await expect(page.getByTestId("archived-banner")).toBeVisible({
    timeout: 15_000,
  });

  // Still fully viewable: analytics renders for the archived property.
  await page.getByTestId("tab-analytics").click();
  await expect(page.getByTestId("tab-analytics")).toBeVisible();

  // Out of the working list, present in the collapsed Archived section.
  await page.goto("/admin/properties");
  await expect(page.getByTestId("properties-table")).not.toContainText(
    E2E_PROPERTY,
  );
  const archived = page.getByTestId("archived-section");
  await expect(archived).toContainText("Archived (1)");
  await archived.locator("summary").click();
  await archived.getByRole("link", { name: new RegExp(E2E_PROPERTY) }).click();

  // Reversible: unarchive from the banner; the list returns to normal.
  await page.getByTestId("archive-property").click();
  await expect(page.getByTestId("archived-banner")).toHaveCount(0, {
    timeout: 15_000,
  });
  await page.goto("/admin/properties");
  await expect(page.getByTestId("properties-table")).toContainText(
    E2E_PROPERTY,
  );
  await expect(page.getByTestId("archived-section")).toHaveCount(0);
});
