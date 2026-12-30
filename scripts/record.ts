import { chromium, expect } from "@playwright/test";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../server/app";
import { openDatabase } from "../server/db";

const dir = mkdtempSync(join(tmpdir(), "papertrail-recording-"));
const db = await openDatabase(join(dir, "demo.db"));
const server = createApp(db, true).listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
const browser = await chromium.launch();
const size = { width: 1440, height: 1200 };
mkdirSync("tests-output", { recursive: true });
const context = await browser.newContext({
  viewport: size,
  recordVideo: { dir: "tests-output", size }
});
const page = await context.newPage();
const video = page.video()!;
const button = (name: string | RegExp) => page.getByRole("button", { name });
const open = async (ref: string) => {
  await button(ref).click();
  await expect(page.getByRole("dialog")).toBeVisible();
};
async function caption(message: string, seconds = 11) {
  await page.evaluate((text) => {
    const host = document.querySelector("dialog[open]") || document.body;
    document.querySelector("#caption")?.remove();
    const element = document.createElement("div");
    element.id = "caption";
    element.textContent = text;
    const right = host === document.body ? "50%" : "calc(50vw + 190px)";
    element.style.cssText =
      "position:fixed;z-index:9999;pointer-events:none;bottom:22px;" +
      "background:#17273bf7;color:white;border-radius:12px;padding:16px 24px;" +
      "font:500 20px/1.4 Arial,sans-serif;text-align:center;width:760px;" +
      "right:" +
      right +
      ";transform:translateX(50%);box-shadow:0 3px 20px #0002";
    host.appendChild(element);
  }, message);
  await page.waitForTimeout(seconds * 1000);
  await page.evaluate(() => document.querySelector("#caption")?.remove());
}
try {
  await page.goto(origin);
  await expect(page.locator("tbody tr")).toHaveCount(12);
  await caption(
    "PaperTrail • Monday, 11 January 2027. The team has 12 orders, including one already delivered."
  );
  await button(/^Late/).click();
  await expect(page.locator("tbody tr")).toHaveCount(4);
  await caption(
    "Four open orders are late. Day one is the next weekday after receipt. Public holidays count as weekdays."
  );
  await page.getByLabel("Stage", { exact: true }).selectOption("ON_HOLD");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await caption(
    "Combine filters to find late orders on hold. A pause does not move the service deadline."
  );
  await open("PT-1009");
  await caption(
    "PT-1009 was paused after the documents were checked. Its original hold reason is missing, so staff see a warning."
  );
  await button("Close details").click();
  await button("Clear all").click();
  await button(/^At risk/).click();
  await expect(page.locator("tbody tr")).toHaveCount(4);
  await caption(
    "At risk includes today through Wednesday. The two Priya Nair records have separate references, so both are retained."
  );
  await button(/Today’s Focus/).click();
  await expect(page.locator("tbody tr")).toHaveCount(10);
  await caption(
    "Today’s Focus ranks all open work, even when a filter was active. Each row suggests an action."
  );
  await caption(
    "An earlier customer need can raise priority. PT-1011 is needed on 14 January although its service target is 22 January."
  );
  await caption(
    "An old blocked case might consume a slot every day. How much time should the team reserve for follow-ups?"
  );
  await button("All orders").click();
  await button("Clear all").click();
  await open("PT-1002");
  await page.getByLabel("Your name (recorded for audit)").fill("Demo operator");
  await button("Put on hold").click();
  await expect(button("Confirm hold")).toBeDisabled();
  await caption(
    "A new hold requires a name and a reason. The server checks both and remembers the stage being paused."
  );
  await page.getByLabel("Internal hold reason").fill("Waiting for a clearer scan");
  await button("Confirm hold").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await open("PT-1002");
  await expect(button(/Resume at Documents checked/)).toBeVisible();
  await caption(
    "Resuming returns to Documents checked. Staff cannot pick an arbitrary destination."
  );
  await button(/Resume at/).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await open("PT-1002");
  await button(/Mark as Submitted/).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await open("PT-1002");
  await expect(page.locator(".timeline li")).toHaveCount(3);
  await page.locator(".timeline").scrollIntoViewIfNeeded();
  await caption(
    "All three changes are visible. The audit trail includes the operator, old and new stages, time, and reason for the hold."
  );
  await button("Close details").click();
  await page.goto(origin + "/track");
  await page.getByLabel("Order reference").fill("PT-1004");
  await page.getByLabel("Email address").fill("incorrect@example.com");
  await button("Check order status").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await caption(
    "A wrong email gives the same message as an unknown reference. The lookup sends both values in a POST body."
  );
  await page.getByLabel("Email address").fill("lucas.pereira@example.com");
  await button("Check order status").click();
  await expect(page.getByText("Temporarily paused")).toBeVisible();
  await caption(
    "The customer sees a plain-language next step. The private passport note and staff history stay on the server."
  );
  await button("Track another order").click();
  await page.getByLabel("Order reference").fill("PT-1003");
  await page.getByLabel("Email address").fill("mei.tanaka@example.com");
  await button("Check order status").click();
  await expect(page.getByText("Order received", { exact: true })).toBeVisible();
  await caption(
    "The fixture for Mei has mixed case and a trailing space. Import and lookup apply the same email normalization."
  );

  const source = readFileSync("server/orders.ts", "utf8");
  const start = source.indexOf("export async function executeOrderAction");
  if (start < 0)
    throw new Error("Could not locate executeOrderAction in server/orders.ts");
  await page.setContent(
    '<main style="padding:56px 100px;background:#132235;color:#f2f5f8;min-height:100vh"><h1 style="font:600 25px Arial;color:#ffab79">server/orders.ts · executeOrderAction</h1><pre style="font:20px/1.46 monospace"></pre></main>'
  );
  await page.locator("pre").evaluate((el, text) => {
    el.textContent = text;
  }, source.slice(start));
  await caption(
    "The key function reads the current stage inside a Prisma transaction. It derives the destination from the allowed action."
  );
  await caption(
    "The version check catches stale tabs, even after a hold and resume return the order to its original stage."
  );
  await caption(
    "The update and audit insert commit together. The integration test deliberately fails an insert to check rollback."
  );
  await page.goto(origin);
  await button(/Today’s Focus/).click();
  await caption(
    "The next step is to compare these ten picks with a real morning shift and learn which blocked cases are actionable."
  );
  await page.close();
  await context.close();
  await video.saveAs("papertrail-walkthrough.webm");
  console.log("Saved papertrail-walkthrough.webm");
} finally {
  await browser.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.$disconnect();
  rmSync(dir, { recursive: true, force: true });
}
