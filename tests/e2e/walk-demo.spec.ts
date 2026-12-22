import { expect, test, type Page } from "@playwright/test";
import { ADMIN_EMAIL, adminApi, signIn } from "./helpers";

// The first-walk tutorial shows once per device; these tests exercise the
// walk itself, so mark it seen up front (the dedicated tutorial test below
// clears the flag before starting).
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("gw-tutorial-seen", "1");
    } catch {
      // storage unavailable in this context — tutorial may appear
    }
  });
});

/**
 * Simulated-walk E2E (Gate 3 acceptance: demo mode plays a full walk).
 * Uses the seeded broussard-lot-4 property, published by the local seed;
 * no sign-in — buyers are anonymous. Draft walks are team-only (see the
 * draft-gate test at the bottom).
 * The demo source runs the same filters/arrival/boundary code path as the
 * field walk; "jump to arrival" exercises the teleport re-seed + arrival.
 */

async function completeWalk(page: Page) {
  await page.goto("/walk/broussard-lot-4?demo=clean");
  await expect(page.getByTestId("start-walking")).toBeVisible();
  await page.getByTestId("start-walking").click();

  // Demo mode goes straight to the HUD (no device permissions to ask for).
  await expect(page.getByTestId("hud-arrow")).toBeVisible();
  await expect(page.getByTestId("tracked-name")).toBeVisible();
  await expect(page.getByTestId("found-count")).toContainText("0");
  // Slide-to-interest rides the HUD the whole walk.
  await expect(page.getByTestId("swipe-interest")).toBeVisible();

  await page.getByTestId("demo-tray-toggle").click();

  // The media specs give C1/C2 real stake photos on this same shared DB,
  // but C3/C4 never get one — so somewhere in the walk the arrival card
  // must fall back to the standard example-pin image with its caption.
  let sawDefaultPin = false;
  for (let i = 0; i < 4; i++) {
    await page.getByTestId("demo-jump").click();
    await expect(page.getByTestId("arrival-card")).toBeVisible({
      timeout: 20000,
    });
    // Interest is offered before the walk is finished, at every arrival.
    if (i === 0) await expect(page.getByTestId("interest-open")).toBeVisible();
    sawDefaultPin =
      sawDefaultPin ||
      (await page
        .getByTestId("stake-photo-default")
        .isVisible()
        .catch(() => false));
    await page.getByTestId("arrival-next").click();
  }
  expect(sawDefaultPin).toBe(true);

  await expect(page.getByTestId("done-title")).toBeVisible();
}

test("demo walk finds all four corners to completion (desktop)", async ({
  page,
}) => {
  await completeWalk(page);

  // One-tap exit feedback: "Not for me" asks one optional follow-up, a
  // reason tap sends the single walk_feedback event and thanks the buyer.
  await expect(page.getByTestId("exit-feedback")).toBeVisible();
  await page.getByTestId("feedback-not-for-me").click();
  await page.getByTestId("feedback-reason-price").click();
  await expect(page.getByTestId("feedback-thanks")).toBeVisible();

  // Share-the-walk is offered on the done screen (native share or copy).
  await expect(page.getByTestId("share-walk")).toBeVisible();

  // The done screen's "I'm interested" card: a phone number is enough, and
  // the submit lands in walk_leads via the service-role API route.
  await page.getByTestId("interest-phone").fill("409-555-0137");
  await page.getByTestId("interest-send").click();
  await expect(page.getByTestId("interest-sent")).toBeVisible({
    timeout: 15000,
  });
});

test("demo walk completes on a phone viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await completeWalk(page);
});

test("walk terms: sheet opens from the welcome line; Start records agreement", async ({
  page,
}) => {
  await page.goto("/walk/broussard-lot-4?demo=clean");
  await expect(page.getByTestId("start-walking")).toBeVisible();

  // Full terms open from the agree line and close without starting the walk.
  await page.getByTestId("terms-link").click();
  await expect(page.getByTestId("walk-terms")).toBeVisible();
  await expect(page.getByTestId("walk-terms")).toContainText(/own risk/i);
  await expect(page.getByTestId("walk-terms")).toContainText(/not liable/i);
  await page.getByTestId("terms-close").click();
  await expect(page.getByTestId("walk-terms")).toHaveCount(0);

  // Starting is agreeing: the acknowledgment event goes out with the batch.
  const ack = page.waitForRequest(
    (req) =>
      req.url().includes("/api/walk-events") &&
      (req.postData() ?? "").includes("disclaimer_acknowledged"),
  );
  await page.getByTestId("start-walking").click();
  await expect(page.getByTestId("hud-arrow")).toBeVisible();
  await ack;

  // The receipt must actually land in walk_events, not just leave the phone
  // (the ingest route whitelists event names).
  const supabase = adminApi();
  await expect(async () => {
    const { data } = await supabase
      .from("walk_events")
      .select("name")
      .eq("name", "disclaimer_acknowledged")
      .limit(1);
    expect(data?.length).toBe(1);
  }).toPass({ timeout: 15_000 });
});

test("map mode shows the lot line, pins and distance badge", async ({
  page,
}) => {
  await page.goto("/walk/broussard-lot-4?demo=clean");
  await page.getByTestId("start-walking").click();
  await expect(page.getByTestId("hud-arrow")).toBeVisible();
  await page.getByTestId("toggle-map").click();
  await expect(page.getByTestId("mini-map")).toBeVisible();

  // Zoomable: a wheel/pinch takes the frame over and offers Recenter,
  // which hands the view back to auto-follow.
  await page.getByTestId("mini-map").hover();
  await page.mouse.wheel(0, -400);
  await expect(page.getByTestId("map-recenter")).toBeVisible();
  await page.getByTestId("map-recenter").click();
  await expect(page.getByTestId("map-recenter")).toHaveCount(0);

  await page.getByTestId("toggle-map").click();
  await expect(page.getByTestId("hud-arrow")).toBeVisible();
});

test("corner picker re-targets the arrow", async ({ page }) => {
  await page.goto("/walk/broussard-lot-4?demo=clean");
  await page.getByTestId("start-walking").click();
  await expect(page.getByTestId("tracked-name")).toBeVisible();
  await page.getByTestId("open-picker").click();
  await expect(page.getByTestId("picker-sheet")).toBeVisible();
  await page.getByTestId("pick-c3").click();
  await expect(page.getByTestId("picker-sheet")).toHaveCount(0);
  await expect(page.getByTestId("strip-c3")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("boundary scenario raises the warning banner, which is dismissible", async ({
  page,
}) => {
  test.slow(); // real-time 1 Hz walker: the excursion takes ~30 s of wall clock
  await page.goto("/walk/broussard-lot-4?demo=boundary");
  await page.getByTestId("start-walking").click();
  await expect(page.getByTestId("hud-arrow")).toBeVisible();
  await page.getByTestId("demo-tray-toggle").click();
  // Let the walker leave the entrance's 40 ft exemption radius first,
  // then push it sideways across the line twice so it stays out > 3 s.
  await page.waitForTimeout(15000);
  await page.getByTestId("demo-outside").click();
  await page.waitForTimeout(3000);
  await page.getByTestId("demo-outside").click();
  await expect(page.getByTestId("boundary-banner")).toBeVisible({
    timeout: 45000,
  });
  // Dismiss if it hasn't already cleared itself on re-entry.
  await page
    .getByTestId("boundary-banner")
    .getByRole("button")
    .click()
    .catch(() => undefined);
  await expect(page.getByTestId("boundary-banner")).toHaveCount(0, {
    timeout: 15000,
  });
});

test("the walk is fully bilingual via the cookie locale", async ({
  page,
  context,
}) => {
  await context.addCookies([
    { name: "NEXT_LOCALE", value: "es", url: "http://localhost:3000" },
  ]);
  await page.goto("/walk/broussard-lot-4?demo=clean");
  await expect(
    page.getByText("Camine el terreno. Encuentre cada esquina."),
  ).toBeVisible();
  await page.getByTestId("start-walking").click();
  await expect(page.getByText("Buscando", { exact: false })).toBeVisible({
    timeout: 10000,
  });
});

test("PWA assets serve: manifest and service worker", async ({
  page,
  request,
}) => {
  const manifest = await request.get("/manifest.webmanifest");
  expect(manifest.ok()).toBeTruthy();
  const json = (await manifest.json()) as { name?: string; icons?: unknown[] };
  expect(json.name).toBe("Greenways");
  expect((json.icons ?? []).length).toBeGreaterThan(1);

  const sw = await request.get("/sw.js");
  expect(sw.ok()).toBeTruthy();
  expect(sw.headers()["content-type"]).toContain("javascript");

  await page.goto("/walk/broussard-lot-4?demo=clean");
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    "href",
    /manifest\.webmanifest/,
  );
});

/**
 * Demo is opt-in per property. The Hillmont test lot ships with demo_mode off
 * (it exists to exercise real device GPS), so `?demo=` must not put a
 * simulated walker on it — the guarantee that a stray demo link can never
 * replace a real walker's position with a simulation. It's an unpublished
 * test lot, so a team session is what reaches it at all.
 */
test("a property with demo mode off ignores ?demo= and asks for real GPS", async ({
  page,
  context,
}) => {
  await context.clearPermissions();
  await signIn(page, ADMIN_EMAIL);
  await page.goto("/walk/hillmont-gps-test?demo=clean");
  await expect(page.getByTestId("start-walking")).toBeVisible();
  await page.getByTestId("start-walking").click();

  // Live path: the walk asks for the device's sensors instead of dropping
  // straight into the HUD, and the demo tray never mounts.
  await expect(page.getByTestId("allow-sensors")).toBeVisible();
  await expect(page.getByTestId("demo-tray-toggle")).toHaveCount(0);
  await expect(page.getByTestId("hud-arrow")).toHaveCount(0);
});

/**
 * Drafts are team-only, demo mode or not: an anonymous request to an
 * unpublished walk resolves to nothing, and the exact same URL serves once
 * a team member's session cookie is present.
 */
test("a draft walk is team-only: anonymous 404, signed-in team 200", async ({
  page,
}) => {
  const supabase = adminApi();
  const SLUG = "e2e-draft-gate";
  await supabase.from("properties").delete().eq("slug", SLUG);
  const { data: property, error } = await supabase
    .from("properties")
    .insert({
      slug: SLUG,
      name: { en: "E2E Draft Gate", es: "Lote borrador" },
      county: "Jefferson",
      entrance_lat: 30.1745,
      entrance_lng: -94.196,
      demo_mode: true,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  await supabase.from("corners").insert(
    [
      { n: 1, lat: 30.1745, lng: -94.1965 },
      { n: 2, lat: 30.1745, lng: -94.1955 },
      { n: 3, lat: 30.1738, lng: -94.1955 },
    ].map((c) => ({ property_id: property!.id, ...c, locked: true })),
  );

  const anonymous = await page.request.get(`/walk/${SLUG}`);
  expect(anonymous.status()).toBe(404);

  await signIn(page, ADMIN_EMAIL);
  const team = await page.request.get(`/walk/${SLUG}`);
  expect(team.status()).toBe(200);

  await supabase.from("properties").delete().eq("slug", SLUG);
});

test("first walk shows the tutorial once, skippable", async ({ page }) => {
  await page.goto("/walk/broussard-lot-4?demo=clean");
  // Clear the seen flag this file's beforeEach set: this is the first walk.
  await page.evaluate(() => localStorage.removeItem("gw-tutorial-seen"));
  await page.getByTestId("start-walking").click();
  await expect(page.getByTestId("tutorial-overlay")).toBeVisible();
  await expect(page.getByTestId("tutorial-step-1")).toBeVisible();
  await page.getByTestId("tutorial-skip").click();
  await expect(page.getByTestId("hud-arrow")).toBeVisible();

  // Second start on the same device: straight past the tutorial.
  await page.goto("/walk/broussard-lot-4?demo=clean");
  await page.getByTestId("start-walking").click();
  await expect(page.getByTestId("hud-arrow")).toBeVisible();
  await expect(page.getByTestId("tutorial-overlay")).toHaveCount(0);
});
