import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { chromium } from "playwright-core";
import AxeBuilder from "@axe-core/playwright";
import { ru } from "../frontend/src/app/core/i18n/ru-catalog.ts";
import { sr } from "../frontend/src/app/core/i18n/sr-catalog.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const artifacts =
  process.env.FINANCE_LOCALIZATION_ARTIFACT_DIR ??
  join(root, ".cloudflare/localization-verification");
await mkdir(artifacts, { recursive: true });
// This existing fixture serves the production app against disposable local D1.
const fixture = spawn(
  process.execPath,
  ["scripts/verify-access.mjs", "--serve"],
  {
    cwd: root,
    env: process.env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let logs = "",
  browser;
for (const stream of [fixture.stdout, fixture.stderr]) {
  stream.on("data", (data) => {
    logs = (logs + data).slice(-60000);
  });
}
const checks = [],
  errors = [];
const languageKey = "family-finance-language";
const copy = {
  en: {
    accounts: "Accounts",
    settings: "Household settings",
    amount: "90,071,992,547,409.91 RSD",
  },
  ru: {
    accounts: "Счета",
    settings: "Настройки семьи",
    amount: "90 071 992 547 409,91 RSD",
  },
  sr: {
    accounts: "Računi",
    settings: "Podešavanja domaćinstva",
    amount: "90.071.992.547.409,91 RSD",
  },
};
const normalized = (value) => value.replace(/[\u00a0\u202f]/g, " ");
const locales = ["en", "ru", "sr"];
const sizes = [
  { width: 1440, height: 1000 },
  { width: 320, height: 812 },
];
const translate = (language, message) =>
  ({ ru, sr })[language]?.[message] ?? message;
const exact = (name) => ({ name, exact: true });
async function check(name, run) {
  await run();
  checks.push(name);
  console.log(`PASS ${name}`);
}
async function change(page, language) {
  await page.locator("#app-language").selectOption(language);
  await page.waitForFunction(
    (expected) => document.documentElement.lang.split("-")[0] === expected,
    language,
  );
}
async function axe(page, label) {
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.playState === "running" &&
            Number.isFinite(animation.effect?.getComputedTiming().endTime),
        )
        .map((animation) => animation.finished),
    );
  });
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  assert.deepEqual(
    result.violations.map((v) => ({
      id: v.id,
      targets: v.nodes.map((n) => n.target),
      details: v.nodes.map((n) => n.failureSummary),
    })),
    [],
    label,
  );
}
async function fits(page, label) {
  assert.ok(
    await page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll("main, [role='dialog']"),
      ].every((element) => element.scrollWidth <= element.clientWidth + 1),
    ),
    `${label} has horizontal overflow`,
  );
}
async function expectFocus(page, locator, label) {
  await page
    .waitForFunction(
      (element) => document.activeElement === element,
      await locator.elementHandle(),
      { timeout: 3000 },
    )
    .catch(() => assert.fail(`${label} did not receive focus`));
}
async function tabToAuthButton(page, label) {
  await page.keyboard.press("Tab");
  const button = page.getByRole("button", exact(label));
  await expectFocus(page, button, label);
  const { outlineStyle, outlineWidth } = await button.evaluate((element) => {
    const { outlineStyle, outlineWidth } = getComputedStyle(element);
    return { outlineStyle, outlineWidth };
  });
  assert.ok(
    outlineStyle === "solid" && Number.parseFloat(outlineWidth) >= 2,
    `${label} has no visible keyboard focus outline (${outlineStyle}, ${outlineWidth})`,
  );
}
async function smokeDialog(
  page,
  opener,
  name,
  initial,
  label,
  restoredFocus = opener,
) {
  await page.waitForFunction(
    (element) => !element.disabled,
    await opener.elementHandle(),
  );
  await opener.press("Enter");
  const dialog = page.getByRole("dialog", exact(name));
  await dialog.waitFor();
  await expectFocus(
    page,
    dialog.locator(initial),
    `${label} initial dialog focus`,
  );
  await fits(page, label);
  await axe(page, label);
  const controls = dialog
    .locator(
      ":is(a[href], button, input, select, textarea):not(:disabled, [tabindex='-1'])",
    )
    .filter({ visible: true });
  const first = controls.first();
  const last = controls.last();
  await first.press("Shift+Tab");
  await expectFocus(page, last, `${label} reverse Tab boundary`);
  await page.keyboard.press("Tab");
  await expectFocus(page, first, `${label} forward Tab boundary`);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await expectFocus(page, restoredFocus, `${label} focus restoration`);
}

async function smokeAuth(page, base) {
  for (const size of sizes) {
    await page.setViewportSize(size);
    for (const language of locales) {
      const t = (key) => translate(language, key);
      await check(
        `${language} ${size.width}px: sign-in and registration`,
        async () => {
          await page.goto(base);
          await change(page, language);
          await page.getByRole("button", exact(t("Sign in"))).press("Enter");
          const email = page.getByRole("textbox", exact(t("Email address")));
          await expectFocus(page, email, t("Sign in"));
          await fits(page, t("Sign in"));
          await axe(page, t("Sign in"));
          await page.keyboard.press("Tab");
          await tabToAuthButton(page, t("Sign in"));
          await tabToAuthButton(page, t("Forgot password?"));
          await tabToAuthButton(page, t("Need an account? Create account"));
          await page.keyboard.press("Enter");
          await page
            .getByLabel(t("Confirm password"), { exact: true })
            .waitFor();
          await expectFocus(page, email, t("Create account"));
          await fits(page, t("Create account"));
          await axe(page, t("Create account"));
          await page.keyboard.press("Tab");
          await page.keyboard.press("Tab");
          await tabToAuthButton(page, t("Send code"));
          await page.keyboard.press("Tab");
          await expectFocus(page, page.locator("#auth-code"), t("Email code"));
          await tabToAuthButton(page, t("Create account"));
          await tabToAuthButton(page, t("Already have an account? Sign in"));
        },
      );
    }
  }
}

async function smokeRoutes(page, base) {
  async function post(path, data, headers = {}) {
    const response = await page.request.post(`${base}/api/v1${path}`, {
      headers: { Origin: base, ...headers },
      data,
    });
    assert.equal(response.status(), 201, await response.text());
    return response.json();
  }
  const { id: household } = await post("/households", {
    name: "Localized Material verification",
    timeZone: "Europe/Belgrade",
  });
  const path = `/households/${household}`;
  const { id: accountId } = await post(`${path}/accounts`, {
    name: "Localization cash",
    type: "cash",
    currency: "RSD",
    ownerMemberId: null,
    designation: "personal",
    openingBalanceMinor: "50000",
    openingDate: "2026-01-01",
  });
  const { id: categoryId } = await post(`${path}/categories`, {
    name: "Localization category",
    type: "expense",
  });
  await post(
    `${path}/transactions`,
    {
      type: "expense",
      accountId,
      categoryId,
      currency: "RSD",
      amountMinor: "12500",
      merchant: "Synthetic receipt shop",
      transactionDate: "2026-01-03",
    },
    { "Idempotency-Key": "localization-receipt-purchase" },
  );
  await page.reload();
  await page.locator("#household-selector").selectOption(household);

  const routes = [
    ["dashboard", "Dashboard", "Household balance", "Add transaction"],
    ["accounts", "Accounts", "Household accounts", "Add account"],
    ["budgets", "Budgets", "Month", "Add budget"],
    ["reserves", "Reserves", "Create reserve", "Create reserve"],
    ["reports", "Reports", "Month"],
    ["settings", "Household settings", "Household name"],
    ["categories", "Categories", "Search categories"],
    ["transactions", "Transactions", "Search transactions", "Add transaction"],
    ["transactions/import", "Import transactions", "Bank SMS"],
  ];
  for (const size of sizes) {
    await page.setViewportSize(size);
    for (const language of locales) {
      const t = (key) => translate(language, key);
      await change(page, language);
      if (size.width === 320) {
        const links = page
          .getByRole("navigation", exact(t("Main navigation")))
          .getByRole("link");
        for (const viewportWidth of [320, 390]) {
          await page.setViewportSize({ ...size, width: viewportWidth });
          const bounds = await links.evaluateAll((items) =>
            items.map((item) => item.getBoundingClientRect().toJSON()),
          );
          assert.equal(bounds.length, 6);
          assert.ok(
            bounds.every(
              ({ top, left, right, width, height }) =>
                top === bounds[0].top &&
                left >= 0 &&
                right <= viewportWidth &&
                width >= 44 &&
                height >= 44,
            ),
            `${language} ${viewportWidth}px bottom navigation fits in one row with 44px tap targets`,
          );
        }
        await page.setViewportSize(size);
      }
      for (const [path, title, ready, dialog] of routes) {
        const label = `${language} ${size.width}px ${path}`;
        await check(label, async () => {
          const navigates = new URL(page.url()).pathname !== `/${path}`;
          const nav = page.getByRole("navigation", exact(t("Main navigation")));
          if (navigates) {
            if (path === "settings" || path === "categories") {
              await page.locator(".profile-menu summary").press("Enter");
              await page.getByRole("link", exact(t(title))).press("Enter");
            } else if (path === "transactions/import") {
              await page
                .getByRole("link", exact(t("Import transaction")))
                .press("Enter");
            } else {
              await nav.getByRole("link", exact(t(title))).press("Enter");
            }
          }
          const heading = page.getByRole("heading", {
            ...exact(t(title)),
            level: 1,
          });
          await heading.waitFor();
          assert.equal(await page.title(), `${t(title)} | Family Finance`);
          if (navigates)
            await expectFocus(page, heading, `${label} route heading`);
          if (await nav.getByRole("link", exact(t(title))).count()) {
            assert.equal(
              await nav
                .getByRole("link", exact(t(title)))
                .getAttribute("aria-current"),
              "page",
            );
          }
          await page
            .getByLabel(t(ready), { exact: true })
            .or(page.getByRole("heading", exact(t(ready))))
            .or(page.getByRole("button", exact(t(ready))))
            .first()
            .waitFor();
          await fits(page, label);
          await axe(page, label);
          if (dialog) {
            await smokeDialog(
              page,
              page.getByRole("button", exact(t(dialog))),
              t(dialog),
              "h2",
              label,
            );
          }
          if (path === "dashboard") {
            await page
              .getByRole("link", exact(t("Add account")))
              .press("Enter");
            const editor = page.getByRole("dialog", exact(t("Add account")));
            await editor.waitFor();
            await page.waitForFunction(() => !location.search);
            await expectFocus(
              page,
              editor.locator("h2"),
              `${label} quick-add account`,
            );
            await page.keyboard.press("Escape");
            await editor.waitFor({ state: "hidden" });
            await expectFocus(
              page,
              page.getByRole("button", exact(t("Add account"))),
              `${label} quick-add account focus restoration`,
            );
          }
          if (path === "transactions/import") {
            await page
              .getByRole("combobox", exact(t("Import source")))
              .selectOption("receipt");
            const image = page.getByLabel(t("Choose image"), { exact: true });
            await image.waitFor();
            const camera = page.getByLabel(t("Take photo"), { exact: true });
            assert.equal(await camera.getAttribute("capture"), "environment");
            await fits(page, `${label} image source`);
            await axe(page, `${label} image source`);
            await image.setInputFiles({
              name: "receipt.webp",
              mimeType: "image/webp",
              buffer: Buffer.from(
                "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoCAAIAAUAmJaQAA3AA/vz0AAA=",
                "base64",
              ),
            });
            await page
              .getByRole("button", exact(t("Preview and save")))
              .press("Enter");
            const review = page.getByRole("heading", exact(t("Review draft")));
            await expectFocus(page, review, `${label} receipt review`);
            await page
              .getByText(t("Possible duplicates"), { exact: true })
              .waitFor();
            await page.getByRole("radio", exact(t("Keep separate"))).waitFor();
            await page
              .getByRole("radio", exact(t("Attach to an existing expense")))
              .check();
            const line = page.getByRole("group", exact(`${t("Item")} 1`));
            assert.equal(
              await line.getByRole("textbox", exact(t("Name"))).inputValue(),
              "Synthetic receipt item",
            );
            await fits(page, `${label} receipt review`);
            await axe(page, `${label} receipt review`);
          }
        });
      }
      await check(`${language} ${size.width}px feedback dialog`, async () => {
        const profileSummary = page.locator(".profile-menu summary");
        await profileSummary.press("Enter");
        await smokeDialog(
          page,
          page.getByRole("button", exact(t("Feedback"))),
          t("Send feedback"),
          "#feedback-title",
          t("Send feedback"),
          profileSummary,
        );
      });
    }
  }
}
async function observe(page) {
  page.on("pageerror", (error) => errors.push(error.message));
  await page.locator("#app-language").waitFor();
}
try {
  const deadline = Date.now() + 180000;
  let base;
  while (Date.now() < deadline) {
    base = logs.match(
      /Browser verification fixture ready: (http:\/\/127\.0\.0\.1:\d+)\//,
    )?.[1];
    if (base) break;
    if (fixture.exitCode !== null) throw new Error(logs);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(base, logs);
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || "/usr/bin/chromium",
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const context = await browser.newContext({
    locale: "en-US",
    timezoneId: "America/Los_Angeles",
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  await page.goto(base);
  await observe(page);
  await page.locator(".auth-choices").waitFor();
  await smokeAuth(page, base);
  await page.setViewportSize(sizes[0]);
  await page.goto(base);
  await change(page, "en");

  await check(
    "anonymous language switch updates registration validation and persists across reload",
    async () => {
      await page.locator(".auth-choices button").nth(1).click();
      await page.locator("#auth-email").fill("localization@example.invalid");
      await page.locator("#auth-password").fill("First-fixture-password-2026!");
      await page.locator("#auth-code").fill("a".repeat(32));
      await page
        .locator("#auth-confirmation")
        .fill("Second-fixture-password-2026!");
      await page.locator("app-auth-panel form button[type=submit]").click();
      const error = page.locator("app-auth-panel mat-error");
      await error.waitFor();
      const english = await error.innerText();
      assert.match(english, /Passwords do not match/);
      const confirmation = page.locator("#auth-confirmation");
      assert.equal(await confirmation.getAttribute("aria-invalid"), "true");
      assert.ok(
        (await confirmation.getAttribute("aria-describedby"))
          ?.split(" ")
          .includes(await error.getAttribute("id")),
      );
      for (const language of ["ru", "sr"]) {
        await change(page, language);
        await page.waitForFunction(
          (previous) =>
            document
              .querySelector("app-auth-panel mat-error")
              ?.textContent.trim() !== previous,
          english,
        );
        const translated = await error.innerText();
        assert.notEqual(translated, english);
        assert.ok(!translated.includes("Passwords do not match"));
        assert.equal(
          await page.locator("#auth-email").inputValue(),
          "localization@example.invalid",
        );
        await axe(page);
      }
      assert.equal(
        await page.evaluate((key) => localStorage.getItem(key), languageKey),
        "sr",
      );
      await page.reload();
      await page.locator(".auth-choices").waitFor();
      assert.equal(await page.locator("#app-language").inputValue(), "sr");
      assert.match(await page.locator("html").getAttribute("lang"), /^sr/);
      assert.equal(await page.title(), "Pregled | Family Finance");
    },
  );

  await check(
    "unknown API error uses localized fallback instead of raw server text",
    async () => {
      await change(page, "ru");
      await page.locator(".auth-choices button").first().click();
      await page.locator("#auth-email").fill("localization@example.invalid");
      await page.locator("#auth-password").fill("Fixture-password-2026!");
      await page.route("**/api/v1/auth/login", (route) =>
        route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "UNRECOGNIZED_PROVIDER_FAILURE",
              message: "Untranslated internal provider detail",
            },
          }),
        }),
      );
      await page.locator("app-auth-panel form button[type=submit]").click();
      const alert = page.locator("app-auth-panel [role=alert]");
      await alert.waitFor();
      const russian = await alert.innerText();
      assert.ok(
        russian.length > 0 &&
          !russian.includes("Untranslated internal provider detail"),
      );
      assert.match(russian, /[А-Яа-я]/);
      await change(page, "en");
      await page.waitForFunction(
        (previous) =>
          document
            .querySelector("app-auth-panel [role=alert]")
            ?.textContent.trim() !== previous,
        russian,
      );
      assert.ok(
        !(await alert.innerText()).includes(
          "Untranslated internal provider detail",
        ),
      );
      await page.unroute("**/api/v1/auth/login");
    },
  );

  await check(
    "invalid credentials show a specific localized error rather than session expiry",
    async () => {
      const responded = page.waitForResponse(
        (response) =>
          response.url().endsWith("/auth/login") &&
          response.request().method() === "POST",
      );
      await page.locator("app-auth-panel form button[type=submit]").click();
      assert.equal((await responded).status(), 401);
      const alert = page.locator("app-auth-panel [role=alert]");
      await page.waitForFunction(() =>
        document
          .querySelector("app-auth-panel [role=alert]")
          ?.textContent.includes("Invalid email or password."),
      );
      assert.equal(await alert.innerText(), "Invalid email or password.");
      for (const language of ["ru", "sr"]) {
        await change(page, language);
        assert.ok(
          !(await alert.innerText()).includes("Invalid email or password."),
        );
        assert.ok(
          !(await alert.innerText()).includes("Your session has ended"),
        );
      }
    },
  );
  await page.goto(base + "/_verification/sign-in/owner");
  await page.locator(".profile-menu").waitFor();
  const sessionResponse = await page.request.get(base + "/api/v1/session");
  assert.equal(sessionResponse.status(), 200);
  const session = await sessionResponse.json();
  const householdId = session.households[0].id;
  const selector = page.locator("#household-selector");
  if (await selector.count()) await selector.selectOption(householdId);
  const name = "Семейный Račun <cash>";
  const created = await page.request.post(
    `${base}/api/v1/households/${householdId}/accounts`,
    {
      headers: { Origin: base },
      data: {
        name,
        type: "cash",
        currency: "RSD",
        ownerMemberId: null,
        designation: "personal",
        openingBalanceMinor: "9007199254740991",
        openingDate: "2026-01-02",
      },
    },
  );
  const createdBody = await created.text();
  assert.equal(created.status(), 201, createdBody);
  const accountId = JSON.parse(createdBody).id;
  await page.locator('nav a[href="/accounts"]').click();
  await page.locator(".accountrow").filter({ hasText: name }).waitFor();
  for (const language of ["en", "ru", "sr"]) {
    await check(
      `${language}: account text, title, exact money and date-only history update without changing saved data`,
      async () => {
        await change(page, language);
        await page
          .getByRole("heading", { name: copy[language].accounts, exact: true })
          .waitFor();
        assert.match(await page.title(), new RegExp(copy[language].accounts));
        const row = page.locator(".accountrow").filter({ hasText: name });
        assert.ok(
          normalized(await row.innerText()).includes(copy[language].amount),
        );
        assert.equal(await row.locator(".account-link").innerText(), name);
        await row.locator(".account-link").click();
        const movement = page.locator(".movement").first();
        await movement.waitFor();
        const text = await movement.innerText();
        assert.ok(text.includes("2026"));
        assert.ok(
          !text.includes("2026-01-02"),
          "Date should be localized, not the raw ISO date",
        );
        if (language === "en")
          assert.match(text, /Jan(?:uary)? 2,? 2026|1\/2\/2026/);
        await axe(page);
        await page.screenshot({
          path: join(artifacts, language + "-accounts.png"),
          fullPage: true,
        });
      },
    );
  }
  await check(
    "Russian and Serbian decimal-comma input posts exact minor units",
    async () => {
      let expected = 9007199254740991n;
      for (const language of ["ru", "sr"]) {
        await change(page, language);
        const form = page
          .locator("form")
          .filter({ has: page.locator('input[formcontrolname="amount"]') });
        await form.locator('input[formcontrolname="amount"]').fill("-0,05");
        await form.locator('input[type="date"]').fill("2026-01-03");
        await form.locator('button[type="submit"]').click();
        await form.locator('[role="status"]').waitFor();
        const posted = page.waitForResponse(
          (response) =>
            response.url().endsWith("/adjustments") &&
            response.request().method() === "POST",
        );
        await form.locator('button[type="submit"]').click();
        const response = await posted;
        assert.equal(response.status(), 201);
        assert.equal(response.request().postDataJSON().amountMinor, "-5");
        expected -= 5n;
        const saved = await page.request.get(
          `${base}/api/v1/households/${householdId}/accounts/${accountId}`,
        );
        assert.equal(saved.status(), 200);
        assert.equal((await saved.json()).balanceMinor, expected.toString());
      }
    },
  );
  await check(
    "route title also changes when switching language on the same route",
    async () => {
      await page.goto(base + "/settings");
      await page
        .getByRole("heading", { name: copy.sr.settings, exact: true })
        .waitFor();
      await change(page, "ru");
      await page
        .getByRole("heading", { name: copy.ru.settings, exact: true })
        .waitFor();
      assert.equal(new URL(page.url()).pathname, "/settings");
      assert.match(await page.title(), /Настройки семьи/);
      await change(page, "en");
      assert.match(await page.title(), /Household settings/);
    },
  );
  await smokeRoutes(page, base);
  await context.close();
  for (const scenario of [
    { locale: "ru-RU", expected: "ru", storage: "invalid" },
    { locale: "sr-Latn-RS", expected: "sr", storage: "blocked" },
    { locale: "fr-FR", expected: "en", storage: "empty" },
  ]) {
    await check(
      `${scenario.locale}: initial browser-language fallback with ${scenario.storage} preference`,
      async () => {
        const other = await browser.newContext({ locale: scenario.locale });
        if (scenario.storage === "invalid")
          await other.addInitScript(
            (key) => localStorage.setItem(key, "not-supported"),
            languageKey,
          );
        if (scenario.storage === "blocked")
          await other.addInitScript(() => {
            Object.defineProperty(window, "localStorage", {
              get() {
                throw new DOMException(
                  "Fixture blocked storage",
                  "SecurityError",
                );
              },
            });
          });
        const tab = await other.newPage();
        tab.on("pageerror", (error) => errors.push(error.message));
        await tab.goto(base);
        await tab.locator(".auth-choices").waitFor();
        assert.equal(
          await tab.locator("#app-language").inputValue(),
          scenario.expected,
        );
        await change(tab, "ru");
        await other.close();
      },
    );
  }
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify({ checks, errors }, null, 2),
  );
  console.log(
    `Localization browser verification passed (${checks.length} groups; Chromium, axe, native Worker/local D1).`,
  );
} catch (error) {
  console.error(error.stack || error);
  console.error(logs);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (fixture.exitCode === null) {
    const done = new Promise((resolve) => fixture.once("close", resolve));
    try {
      process.kill(-fixture.pid, "SIGTERM");
    } catch {}
    const timer = setTimeout(() => {
      try {
        process.kill(-fixture.pid, "SIGKILL");
      } catch {}
    }, 5000);
    await done;
    clearTimeout(timer);
  }
}
