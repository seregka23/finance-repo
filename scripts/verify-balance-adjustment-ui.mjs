// Synthetic API audit: run against a built frontend served at BALANCE_AUDIT_URL.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import AxeBuilder from "@axe-core/playwright";
const base = process.env.BALANCE_AUDIT_URL || "http://127.0.0.1:4200";
const output = ".cloudflare/balance-adjustment-audit";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const results = [];
try {
  for (const language of ["en", "ru", "sr"])
    for (const width of [1440, 320, 390, 430]) {
      const context = await browser.newContext({
        viewport: { width, height: 1000 },
      });
      await context.addInitScript(
        (lang) => localStorage.setItem("family-finance-language", lang),
        language,
      );
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      let version = 7;
      const account = (id) => ({
        id,
        name: `Audit ${id}`,
        type: "cash",
        currency: id === "A" ? "EUR" : "RSD",
        ownerMemberId: null,
        designation: "personal",
        status: "active",
        version,
        currencyLocked: false,
        balanceMinor: "100000",
        reservedMinor: "0",
        availableMinor: "100000",
        createdAt: "2026-01-01",
        updatedAt: "2026-01-01",
      });
      const requests = [];
      let release;
      await page.route("**/api/v1/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        let body;
        if (path.endsWith("/session"))
          body = {
            user: { email: "audit@example.test" },
            households: [
              {
                id: "audit",
                name: "Synthetic audit",
                baseCurrency: "EUR",
                timeZone: "Europe/Belgrade",
                role: "owner",
                memberId: "owner",
              },
            ],
          };
        else if (path.endsWith("/auth/config"))
          body = { configured: true, signInUrl: null, signOutUrl: null };
        else if (path.endsWith("/workspace"))
          body = {
            counts: {
              accounts: 2,
              transactions: 0,
              plans: 0,
              reserves: 0,
              accountMovements: 0,
            },
            capabilities: {
              accounts: true,
              transactions: true,
              imports: true,
              budgets: true,
              reserves: true,
              reports: true,
            },
          };
        else if (path.endsWith("/members"))
          body = { members: [], invitations: [] };
        else if (path.endsWith("/movements"))
          body = { movements: [], nextCursor: null };
        else if (path.endsWith("/adjustments")) {
          requests.push(route.request().postDataJSON());
          await new Promise((resolve) => {
            release = resolve;
          });
          version++;
          body = account("A");
        } else if (path.endsWith("/accounts"))
          body = { accounts: [account("A"), account("B")] };
        else if (/\/accounts\/[AB]$/.test(path)) body = account(path.slice(-1));
        else throw new Error(`Unexpected audit request: ${path}`);
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(body),
        });
      });
      await page.goto(base + "/accounts");
      await page.getByRole("button", { name: /Audit A/, exact: false }).click();
      const amount = page.locator('input[formcontrolname="amount"]');
      const form = page.locator("form").filter({ has: amount });
      const date = form.locator('input[type="date"]');
      const submit = form.locator('button[type="submit"]');
      await amount.fill("0");
      await submit.click();
      assert.ok(await amount.evaluate((el) => el === document.activeElement));
      assert.equal(await amount.getAttribute("aria-invalid"), "true");
      assert.equal(requests.length, 0);
      const error = await form.locator("mat-error").innerText();
      await amount.fill(language === "en" ? "+1234.56" : "+1234,56");
      await date.fill("2026-11-24");
      await submit.click();
      assert.equal(requests.length, 0);
      await form.locator('[role="status"]').waitFor();
      assert.equal(await form.locator("mat-error").count(), 0);
      const review = await form.locator('[role="status"]').innerText();
      assert.ok(
        review.includes(
          language === "en"
            ? "+1,234.56 EUR"
            : language === "ru"
              ? "+1\u00a0234,56 EUR"
              : "+1.234,56 EUR",
        ),
      );
      assert.ok(
        review.includes(
          language === "en"
            ? "Nov 24, 2026. Confirm"
            : language === "ru"
              ? "24 нояб. 2026 г. Подтвердите"
              : "24. 11. 2026. Potvrdite",
        ),
      );
      await form.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `${output}/${language}-${width}-review.png`,
        fullPage: true,
      });
      await amount.fill("20.25");
      assert.equal(await form.locator('[role="status"]').count(), 0);
      await submit.click();
      await form.locator('[role="status"]').waitFor();
      assert.equal(requests.length, 0);
      await date.fill("2026-11-23");
      assert.equal(await form.locator('[role="status"]').count(), 0);
      await amount.fill("−83.03");
      await submit.click();
      await form.locator('[role="status"]').waitFor();
      assert.equal(requests.length, 0);
      const violations = (
        await new AxeBuilder({ page })
          .include("form")
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze()
      ).violations;
      assert.deepEqual(
        violations.map((v) => v.id),
        [],
      );
      await submit.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        () => document.querySelector('form button[type="submit"]')?.disabled,
      );
      await form.evaluate((el) =>
        el.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
      );
      await page.waitForTimeout(100);
      assert.equal(requests.length, 1);
      assert.deepEqual(requests[0], {
        amountMinor: "-8303",
        movementDate: "2026-11-23",
        version: 7,
      });
      release();
      await amount.waitFor();
      await page.waitForFunction(
        () =>
          document.activeElement?.getAttribute("formcontrolname") === "amount",
      );
      assert.equal(await amount.inputValue(), "");
      await amount.fill(language === "en" ? "+1234.56" : "+1234,56");
      await date.fill("2026-11-24");
      await submit.click();
      await submit.click();
      await page.waitForFunction(
        () => document.querySelector('form button[type="submit"]')?.disabled,
      );
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[1], {
        amountMinor: "123456",
        movementDate: "2026-11-24",
        version: 8,
      });
      release();
      await page.waitForFunction(
        () =>
          document.activeElement?.getAttribute("formcontrolname") ===
            "amount" && document.activeElement.value === "",
      );
      await amount.fill("19.25");
      await page.getByRole("button", { name: /Audit B/, exact: false }).click();
      assert.equal(await amount.inputValue(), "");
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await amount.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `${output}/${language}-${width}.png`,
        fullPage: true,
      });
      assert.deepEqual(errors, []);
      results.push({
        language,
        width,
        error,
        review,
        requests,
        axeViolations: violations.length,
        focusRestored: true,
        overflow: false,
      });
      console.log(`PASS ${language} ${width}`);
      await context.close();
    }
  await writeFile(
    `${output}/results.json`,
    JSON.stringify({ browser: browser.version(), results }, null, 2),
  );
} finally {
  await browser.close();
}
