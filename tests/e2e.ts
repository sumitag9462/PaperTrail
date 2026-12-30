import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import raw from "../orders.json";
import { createApp } from "../server/app";
import { openDatabase } from "../server/db";
import { createLogger } from "../server/logger";

function findLocalChromium(): string | undefined {
  const candidates = [
    join(
      homedir(),
      "Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
    ),
    join(
      homedir(),
      "Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
    )
  ];
  return candidates.find((p) => existsSync(p));
}

async function main() {
  const executablePath = findLocalChromium();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {})
  });
  const dir = mkdtempSync(join(tmpdir(), "papertrail-e2e-"));
  const db = await openDatabase(join(dir, "e2e.db"));
  const staff = createApp(db, true, {
    today: "2027-01-11",
    logger: createLogger("silent")
  }).listen(0, "127.0.0.1");
  const customer = createApp(db, false, {
    today: "2027-01-11",
    logger: createLogger("silent"),
    customerRateLimit: 100
  }).listen(0, "127.0.0.1");
  await Promise.all([once(staff, "listening"), once(customer, "listening")]);
  const opsUrl = `http://127.0.0.1:${(staff.address() as AddressInfo).port}`;
  const custUrl = `http://127.0.0.1:${(customer.address() as AddressInfo).port}`;

  // Separate weekend listener to verify BUG-003 regression ("Deadline passed", not "Due today").
  const weekendStaff = createApp(db, true, {
    today: "2027-01-10",
    logger: createLogger("silent")
  }).listen(0, "127.0.0.1");
  await once(weekendStaff, "listening");
  const weekendUrl = `http://127.0.0.1:${(weekendStaff.address() as AddressInfo).port}`;

  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  try {
    // 1. Desktop ops workflow, filters, search, multi-tab OCC, delivery cancel/confirm + Today's Focus promotion.
    const ctx1 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx1.newPage();
    p.on("pageerror", (e) => pageErrors.push(`ops: ${e.message}`));
    p.on("console", (m) => {
      if (
        m.type() === "error" &&
        !m.text().includes("404") &&
        !m.text().includes("409") &&
        !m.text().includes("500")
      ) {
        consoleErrors.push(`ops: ${m.text()}`);
      }
    });

    await p.goto(opsUrl, { waitUntil: "networkidle" });
    await p.locator("tbody tr").first().waitFor();
    assert.equal(await p.locator("tbody tr").count(), 12);

    // Search input hit target height check (>= 24px WCAG 2.5.8).
    const searchBox = await p.getByLabel("Search orders").boundingBox();
    assert.ok(
      searchBox && searchBox.height >= 24,
      `Search input too short: ${searchBox?.height}`
    );

    // Combined filter: Late + On hold -> PT-1009
    await p.getByRole("button", { name: /^Late/ }).click();
    await p.waitForFunction(() => document.querySelectorAll("tbody tr").length === 4);
    await p.getByLabel("Stage", { exact: true }).selectOption("ON_HOLD");
    await p.waitForFunction(() => document.querySelectorAll("tbody tr").length === 1);
    assert.ok(
      (await p.locator("tbody tr .col-ref").textContent())?.includes("PT-1009")
    );
    await p.getByRole("button", { name: "Clear all" }).click();
    await p.waitForFunction(() => document.querySelectorAll("tbody tr").length === 12);

    // Search Priya -> 2 orders
    await p.getByLabel("Search orders").fill("Priya");
    await p.waitForFunction(() => document.querySelectorAll("tbody tr").length === 2);
    await p.getByRole("button", { name: "Clear all" }).click();
    await p.waitForFunction(() => document.querySelectorAll("tbody tr").length === 12);

    // 320px Today's Focus regression check (no overflow, no cell bounding-box overlap).
    await p.setViewportSize({ width: 320, height: 568 });
    await p.getByRole("button", { name: /Today’s Focus/ }).click();
    await p.getByRole("heading", { name: "Today’s Focus" }).waitFor();
    await p.locator("tbody tr").first().waitFor();
    const layout320 = await p.evaluate(() => {
      const overflow = document.documentElement.scrollWidth > window.innerWidth;
      const overlaps: string[] = [];
      for (const tr of document.querySelectorAll("tbody tr")) {
        const ref = tr.querySelector(".col-ref")?.textContent?.trim() ?? "?";
        const cols = [
          ".col-ref",
          ".col-customer",
          ".col-stage",
          ".col-due",
          ".col-reason",
          ".col-action"
        ]
          .map((sel) => [sel, tr.querySelector(sel)] as const)
          .filter(([, el]) => el !== null)
          .map(([sel, el]) => [sel, el!, el!.getBoundingClientRect()] as const);
        for (let i = 0; i < cols.length; i++) {
          for (let j = i + 1; j < cols.length; j++) {
            const [s1, , a] = cols[i]!;
            const [s2, , b] = cols[j]!;
            if (
              a.right > b.left + 1 &&
              b.right > a.left + 1 &&
              a.bottom > b.top + 1 &&
              b.bottom > a.top + 1
            ) {
              overlaps.push(`${ref}:${s1}/${s2}`);
            }
          }
        }
        for (const [sel, el] of cols) {
          if (el.scrollWidth > el.clientWidth + 2) {
            overlaps.push(
              `CLIP:${ref}:${sel}(sw=${el.scrollWidth},cw=${el.clientWidth})`
            );
          }
        }
      }
      return { overflow, overlaps };
    });
    assert.equal(layout320.overflow, false, "320px horizontal overflow");
    assert.deepEqual(layout320.overlaps, [], "320px overlapping cells");

    // Multi-tab OCC conflict on PT-1002 + hold Cancel clears stale draft.
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.getByRole("button", { name: /All orders/ }).click();
    await p.getByRole("heading", { name: "Order management" }).waitFor();

    const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p2 = await ctx2.newPage();
    await p2.goto(opsUrl, { waitUntil: "networkidle" });

    await p.getByRole("button", { name: "PT-1002" }).click();
    await p.getByRole("dialog").waitFor();
    await p.getByRole("button", { name: "Put on hold" }).click();
    await p.getByLabel("Internal hold reason").fill("Temporary draft");
    await p.getByRole("button", { name: "Cancel" }).click();
    await p.getByRole("button", { name: "Put on hold" }).click();
    assert.equal(await p.getByLabel("Internal hold reason").inputValue(), "");

    await p2.getByRole("button", { name: "PT-1002" }).click();
    await p2.getByRole("dialog").waitFor();
    await p.getByLabel(/Your name/).fill("Tab One");
    await p.getByLabel("Internal hold reason").fill("E2E hold note");
    await p.getByRole("button", { name: "Confirm hold" }).click();
    await p.getByRole("dialog").waitFor({ state: "hidden" });

    await p2.getByLabel(/Your name/).fill("Tab Two");
    await p2.getByRole("button", { name: "Mark as Submitted" }).click();
    await p2.getByText(/Order changed elsewhere/).waitFor();
    await p2.getByText("E2E hold note").first().waitFor();
    await p2.getByRole("button", { name: /Resume at Documents checked/ }).click();
    await p2.getByRole("dialog").waitFor({ state: "hidden" });
    await ctx2.close();

    // Deliver PT-1010 -> PT-1004 enters Today's Focus rank #10.
    await p.getByRole("button", { name: "PT-1010" }).click();
    await p.getByRole("dialog").waitFor();
    await p.getByLabel(/Your name/).fill("QA Lead");
    await p.getByRole("button", { name: "Mark as Delivered" }).click();
    await p.getByRole("button", { name: "Confirm delivery" }).click();
    await p.getByRole("dialog").waitFor({ state: "hidden" });
    await p.getByRole("button", { name: /Today’s Focus/ }).click();
    await p.waitForFunction(() =>
      [...document.querySelectorAll("tbody tr .col-ref")].some((el) =>
        el.textContent?.includes("PT-1004")
      )
    );
    const refs = await p.locator("tbody tr .col-ref").allTextContents();
    assert.equal(refs.length, 10);
    assert.ok(refs[9]?.includes("PT-1004"));

    // Friendly React NotFound page on unknown browser route.
    await p.goto(opsUrl + "/missing-route", { waitUntil: "networkidle" });
    await p.getByRole("heading", { name: "Page not found" }).waitFor();
    await ctx1.close();

    // 2. Weekend business date check (Sunday 2027-01-10): PT-1012 (due Fri 2027-01-08) shows "Deadline passed", not "Due today".
    const wctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const wp = await wctx.newPage();
    await wp.goto(weekendUrl, { waitUntil: "networkidle" });
    const pt1012Row = wp.locator("tbody tr").filter({ hasText: "PT-1012" });
    await pt1012Row.waitFor();
    const rowText = (await pt1012Row.textContent()) ?? "";
    assert.ok(rowText.includes("Late"), `Expected Late on Sunday: ${rowText}`);
    assert.ok(
      rowText.includes("Deadline passed"),
      `Expected Deadline passed on Sunday: ${rowText}`
    );
    assert.equal(rowText.includes("Due today"), false, rowText);
    await wctx.close();

    // 3. Customer portal privacy across all 12 fictional records.
    const cctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const cp = await cctx.newPage();
    const seenKeys = new Set<string>();
    cp.on("response", async (r) => {
      if (r.url().endsWith("/api/status") && r.status() === 200) {
        const body = (await r.json()) as Record<string, unknown>;
        for (const k of Object.keys(body)) seenKeys.add(k);
        const text = JSON.stringify(body);
        assert.equal(text.includes("Passport"), false);
        assert.equal(text.includes("E2E hold note"), false);
        assert.equal(text.includes("@example.com"), false);
      }
    });
    await cp.goto(custUrl + "/track", { waitUntil: "networkidle" });
    for (const order of raw) {
      await cp.getByLabel("Order reference").fill(order.reference);
      await cp.getByLabel("Email address").fill(order.email.trim().toLowerCase());
      await cp.getByRole("button", { name: /Check order status/ }).click();
      await cp.getByRole("button", { name: "Track another order" }).waitFor();
      await cp.getByRole("button", { name: "Track another order" }).click();
      await cp.getByLabel("Order reference").waitFor();
    }
    assert.deepEqual([...seenKeys].sort(), [
      "message",
      "reference",
      "service",
      "status"
    ]);
    await cctx.close();

    // 4. Customer portal 320px progress-steps non-overlap check.
    const cmCtx = await browser.newContext({ viewport: { width: 320, height: 568 } });
    const cmp = await cmCtx.newPage();
    await cmp.goto(custUrl + "/track", { waitUntil: "networkidle" });
    await cmp.getByLabel("Order reference").fill("PT-1003");
    await cmp.getByLabel("Email address").fill("mei.tanaka@example.com");
    await cmp.getByRole("button", { name: /Check order status/ }).click();
    await cmp.getByRole("heading", { name: "Order received" }).waitFor();
    const stepOverlaps = await cmp.evaluate(() => {
      const items = [...document.querySelectorAll(".progress-step")].map((el) =>
        el.getBoundingClientRect()
      );
      let hits = 0;
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i]!;
          const b = items[j]!;
          if (
            a.right > b.left + 1 &&
            b.right > a.left + 1 &&
            a.bottom > b.top + 1 &&
            b.bottom > a.top + 1
          ) {
            hits++;
          }
        }
      }
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        hits
      };
    });
    assert.equal(stepOverlaps.overflow, false, "customer 320px overflow");
    assert.equal(stepOverlaps.hits, 0, "customer 320px progress-step overlap");
    await cmCtx.close();

    // 5. Priorities faster than orders must NOT flash "No orders yet".
    const rCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const rp = await rCtx.newPage();
    await rp.route("**/api/orders?*", async (route) => {
      await new Promise((r) => setTimeout(r, 300));
      await route.continue();
    });
    await rp.route("**/api/dashboard/summary", async (route) => {
      await new Promise((r) => setTimeout(r, 300));
      await route.continue();
    });
    await rp.goto(opsUrl, { waitUntil: "domcontentloaded" });
    await rp.waitForTimeout(160);
    assert.equal(
      await rp.getByRole("heading", { name: "No orders yet" }).count(),
      0,
      "Empty-state flashed before orders finished loading"
    );
    await rp.locator("tbody tr").first().waitFor();
    await rCtx.close();

    // 6. Out-of-range page clamps back to last valid page instead of showing "21–20" (BUG-AUTO-001).
    const pgCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pgp = await pgCtx.newPage();
    let shrinkPhase = 1;
    let cachedPageRows: Array<Record<string, unknown>> = [];
    await pgp.route("**/api/orders?*", async (route) => {
      const u = new URL(route.request().url());
      const pageNum = Number(u.searchParams.get("page") ?? "1");
      const base = await route.fetch();
      const json = (await base.json()) as {
        orders: Array<Record<string, unknown>>;
        meta: {
          total: number;
          page: number;
          pageSize: number;
          totalPages: number;
          businessDate: string;
        };
      };
      if (cachedPageRows.length === 0 && json.orders.length > 0) {
        cachedPageRows = json.orders;
      }
      if (shrinkPhase === 1) {
        const sample0 = cachedPageRows[0]!;
        const fakeOrders =
          pageNum === 2
            ? [{ ...sample0, reference: "PT-PAGE-21" }]
            : cachedPageRows.map((o, i) => ({ ...o, reference: `PT-PAGE-${i + 1}` }));
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ...json,
            orders: fakeOrders,
            meta: {
              total: 21,
              page: pageNum,
              pageSize: 20,
              totalPages: 2,
              businessDate: "2027-01-11"
            }
          })
        });
      } else {
        const fakeOrders =
          pageNum === 1
            ? cachedPageRows.map((o, i) => ({ ...o, reference: `PT-PAGE-${i + 1}` }))
            : [];
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ...json,
            orders: fakeOrders,
            meta: {
              total: 20,
              page: pageNum,
              pageSize: 20,
              totalPages: 1,
              businessDate: "2027-01-11"
            }
          })
        });
      }
    });
    await pgp.goto(opsUrl, { waitUntil: "networkidle" });
    await pgp.getByRole("button", { name: "Next" }).click();
    await pgp.getByText("Page 2 of 2").waitFor();
    shrinkPhase = 2;
    await pgp.getByRole("button", { name: "Refresh orders" }).click();
    await pgp.waitForFunction(() =>
      document
        .querySelector(".panel-footer")
        ?.textContent?.includes("Showing 1–12 of 20")
    );
    const pgFooter = (await pgp.locator(".panel-footer").textContent()) ?? "";
    assert.equal(pgFooter.includes("21–20"), false, pgFooter);
    await pgCtx.close();

    // 7. Double Escape preserves hold draft (F66-005) & Hold-vs-Hold 409 clears stale hold mode (F66-001).
    const hCtx1 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const hCtx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const hp1 = await hCtx1.newPage();
    const hp2 = await hCtx2.newPage();
    await hp1.goto(opsUrl, { waitUntil: "networkidle" });
    await hp2.goto(opsUrl, { waitUntil: "networkidle" });
    await hp1.getByRole("button", { name: "PT-1006" }).click();
    await hp1.getByRole("button", { name: "Put on hold" }).click();
    await hp1.getByLabel("Internal hold reason").fill("Keep this draft");
    await hp1.keyboard.press("Escape");
    await hp1.getByRole("alertdialog", { name: "Discard draft hold note" }).waitFor();
    await hp1.keyboard.press("Escape");
    assert.equal(
      await hp1.getByRole("alertdialog", { name: "Discard draft hold note" }).count(),
      0
    );
    assert.equal(
      await hp1.getByLabel("Internal hold reason").inputValue(),
      "Keep this draft"
    );

    await hp2.getByRole("button", { name: "PT-1006" }).click();
    await hp2.getByLabel(/Your name/).fill("Hold Tab Two");
    await hp2.getByRole("button", { name: "Put on hold" }).click();
    await hp2.getByLabel("Internal hold reason").fill("Tab Two won");
    await hp2.getByRole("button", { name: "Confirm hold" }).click();
    await hp2.getByRole("dialog").waitFor({ state: "hidden" });

    await hp1.getByLabel(/Your name/).fill("Hold Tab One");
    await hp1.getByRole("button", { name: "Confirm hold" }).click();
    await hp1.getByText(/Order changed elsewhere/).waitFor();
    assert.equal(await hp1.getByLabel("Internal hold reason").count(), 0);
    await hp1.getByRole("button", { name: "Close details" }).click();
    assert.equal(
      await hp1.getByRole("alertdialog", { name: "Discard draft hold note" }).count(),
      0
    );
    await hp1.getByRole("dialog").waitFor({ state: "hidden" });
    await hCtx1.close();
    await hCtx2.close();

    // 8. Refresh failure after 409 stays visible even when stale row exists (F66-003).
    const eCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const ep = await eCtx.newPage();
    await ep.goto(opsUrl, { waitUntil: "networkidle" });
    await ep.getByRole("button", { name: "PT-1004" }).click();
    await ep.getByLabel(/Your name/).fill("ErrQA");
    await ep.route("**/api/orders/PT-1004/changes", (r) =>
      r.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "VERSION_CONFLICT", message: "Conflict", requestId: "e2e" }
        })
      })
    );
    await ep.route("**/api/orders/PT-1004", (r) =>
      r.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "INTERNAL_ERROR", message: "Simulated GET failure" }
        })
      })
    );
    await ep.getByRole("button", { name: /Resume at Received/ }).click();
    await ep.getByText(/Couldn’t refresh order details/).waitFor();
    await ep.getByText(/couldn’t refresh the latest details/i).waitFor();
    await eCtx.close();

    // 9. Delayed pre-mutation search fetch must NOT overwrite post-mutation refreshAll (F66-002).
    const sCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const sp = await sCtx.newPage();
    let holdSlowGrace = true;
    await sp.route("**/api/orders?*", async (route) => {
      const u = new URL(route.request().url());
      if (u.searchParams.get("search") === "Grace" && holdSlowGrace) {
        holdSlowGrace = false;
        const resp = await route.fetch();
        const body = await resp.text();
        await new Promise((r) => setTimeout(r, 700));
        await route.fulfill({ status: 200, contentType: "application/json", body });
      } else {
        await route.continue();
      }
    });
    await sp.goto(opsUrl, { waitUntil: "networkidle" });
    await sp.getByLabel("Search orders").fill("Grace");
    await sp.waitForTimeout(340);
    await sp.getByRole("button", { name: "PT-1012" }).click();
    await sp.getByLabel(/Your name/).fill("RaceQA");
    await sp.getByRole("button", { name: "Mark as Submitted" }).click();
    await sp.getByRole("dialog").waitFor({ state: "hidden" });
    await sp.waitForTimeout(850);
    const pt1012Stage = await sp
      .locator("tbody tr")
      .filter({ hasText: "PT-1012" })
      .locator(".stage-badge")
      .textContent();
    assert.equal(pt1012Stage?.trim(), "Submitted");
    await sCtx.close();

    // 10. Focus falls back to main heading instead of BODY when mutation filters out clicked row (F66-004).
    const fCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const fp = await fCtx.newPage();
    await fp.goto(opsUrl, { waitUntil: "networkidle" });
    await fp.getByLabel("Stage", { exact: true }).selectOption("RECEIVED");
    await fp.locator("tbody tr").filter({ hasText: "PT-1003" }).waitFor();
    await fp.getByRole("button", { name: "PT-1003" }).click();
    await fp.getByLabel(/Your name/).fill("FocusQA");
    await fp.getByRole("button", { name: "Move to Documents checked" }).click();
    await fp.getByRole("dialog").waitFor({ state: "hidden" });
    const activeTag = await fp.evaluate(() => document.activeElement?.tagName ?? "");
    assert.notEqual(activeTag, "BODY", "Focus dropped to BODY after row filtered out");
    await fCtx.close();

    // 11. Search input caps at 80 chars, single accessible clear button (PT-VIS-001),
    // deterministic refresh coordination across fast/slow & partial failure (PT-CODE-002),
    // and 200 OK non-JSON shows clean message instead of raw TypeError (AUTO-FE-001/002/003).
    const regCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const regP = await regCtx.newPage();
    const prioResolvers: Array<() => void> = [];
    let holdPrio = false;
    const orderResolvers: Array<() => void> = [];
    let holdOrders = false;
    let failPrioOnce = false;
    await regP.route("**/api/orders/priorities", async (route) => {
      if (failPrioOnce) {
        failPrioOnce = false;
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "INTERNAL_ERROR",
              message: "Simulated priorities failure.",
              requestId: "req-e2e-prio"
            }
          })
        });
        return;
      }
      if (holdPrio) {
        await new Promise<void>((res) => {
          prioResolvers.push(res);
        });
      }
      await route.continue();
    });
    await regP.route("**/api/orders?*", async (route) => {
      if (holdOrders) {
        await new Promise<void>((res) => {
          orderResolvers.push(res);
        });
      }
      await route.continue();
    });
    await regP.goto(opsUrl, { waitUntil: "networkidle" });
    await regP.locator("tbody tr").first().waitFor();
    // PT-UX-001: 95-char paste capped at 80; no error panel; clear restores 12 rows.
    await regP.getByLabel("Search orders").fill("A".repeat(95));
    assert.equal((await regP.getByLabel("Search orders").inputValue()).length, 80);
    await regP.waitForTimeout(350);
    assert.equal(
      await regP.getByRole("heading", { name: "Unable to load orders" }).count(),
      0
    );
    // PT-VIS-001: Native WebKit/Chromium search cancel button hidden via stylesheet, single custom Clear search button accessible.
    const cancelRuleFound = await regP.evaluate(() =>
      [...document.styleSheets].some((sheet) => {
        try {
          return [...sheet.cssRules].some(
            (rule) =>
              rule.cssText.includes("search-cancel-button") &&
              rule.cssText.includes("display: none")
          );
        } catch {
          return false;
        }
      })
    );
    assert.equal(
      cancelRuleFound,
      true,
      "Missing ::-webkit-search-cancel-button hide rule"
    );
    assert.equal(await regP.locator(".clear-search").count(), 1);
    await regP.getByRole("button", { name: "Clear search" }).focus();
    await regP.keyboard.press("Enter");
    await regP.locator("tbody tr").first().waitFor();
    assert.equal((await regP.getByLabel("Search orders").inputValue()).length, 0);

    // PT-CODE-002 Scenario 1: orders fast, priorities held -> Refresh stays disabled until released.
    holdPrio = true;
    await regP.getByRole("button", { name: "Refresh orders" }).click();
    await regP.waitForFunction(() => {
      const b = document.querySelector(
        'button[aria-label="Refresh orders"]'
      ) as HTMLButtonElement | null;
      return !!b && b.disabled;
    });
    await regP.waitForTimeout(80);
    assert.equal(
      await regP.getByRole("button", { name: "Refresh orders" }).isDisabled(),
      true,
      "Refresh re-enabled while priorities still pending"
    );
    holdPrio = false;
    while (prioResolvers.length > 0) prioResolvers.shift()?.();
    await regP.waitForFunction(() => {
      const b = document.querySelector(
        'button[aria-label="Refresh orders"]'
      ) as HTMLButtonElement | null;
      return !!b && !b.disabled;
    });

    // PT-CODE-002 Scenario 2: priorities fast, orders held -> Refresh stays disabled until orders released.
    holdOrders = true;
    await regP.getByRole("button", { name: "Refresh orders" }).click();
    await regP.waitForFunction(() => {
      const b = document.querySelector(
        'button[aria-label="Refresh orders"]'
      ) as HTMLButtonElement | null;
      return !!b && b.disabled;
    });
    await regP.waitForTimeout(80);
    assert.equal(
      await regP.getByRole("button", { name: "Refresh orders" }).isDisabled(),
      true,
      "Refresh re-enabled while orders still pending"
    );
    holdOrders = false;
    while (orderResolvers.length > 0) orderResolvers.shift()?.();
    await regP.waitForFunction(() => {
      const b = document.querySelector(
        'button[aria-label="Refresh orders"]'
      ) as HTMLButtonElement | null;
      return !!b && !b.disabled;
    });

    // PT-CODE-002 Scenario 3: priorities fails 500 while orders succeeds -> ops table remains visible & spinner clears.
    failPrioOnce = true;
    await regP.getByRole("button", { name: "Refresh orders" }).click();
    await regP.waitForFunction(() => {
      const b = document.querySelector(
        'button[aria-label="Refresh orders"]'
      ) as HTMLButtonElement | null;
      return !!b && !b.disabled;
    });
    assert.equal(await regP.locator("tbody tr").count(), 12);

    // AUTO-FE-003: 200 OK non-JSON shows clean message instead of raw TypeError.
    await regP.route("**/api/orders?*", (r) =>
      r.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<html>unexpected proxy body</html>"
      })
    );
    await regP.goto(opsUrl, { waitUntil: "networkidle" });
    await regP.getByRole("heading", { name: "Unable to load orders" }).waitFor();
    const errPanelMsg = (await regP.locator(".error-panel").textContent()) ?? "";
    assert.equal(errPanelMsg.includes("Unexpected response"), true, errPanelMsg);
    assert.equal(errPanelMsg.includes("Cannot read properties"), false, errPanelMsg);
    await regCtx.close();

    assert.equal(pageErrors.length, 0, pageErrors.join("; "));
    assert.equal(consoleErrors.length, 0, consoleErrors.join("; "));
    console.log(
      "E2E PASS: ops, 320px focus, OCC, delivery, 404 page, weekend urgency, 12 customer lookups"
    );
  } finally {
    await browser.close();
    await Promise.all([
      new Promise<void>((r) => staff.close(() => r())),
      new Promise<void>((r) => customer.close(() => r())),
      new Promise<void>((r) => weekendStaff.close(() => r()))
    ]);
    await db.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
