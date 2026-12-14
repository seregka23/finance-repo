import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import AxeBuilder from "@axe-core/playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
const artifacts =
  process.env.FINANCE_NAVIGATION_ARTIFACT_DIR ??
  join(root, ".cloudflare/navigation-verification");
await mkdir(artifacts, { recursive: true });
const fixture = spawn(
  process.execPath,
  [join(root, "scripts/verify-access.mjs"), "--serve"],
  {
    cwd: root,
    env: process.env,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let logs = "";
fixture.stdout.on("data", (value) => {
  logs = (logs + value).slice(-60000);
});
fixture.stderr.on("data", (value) => {
  logs = (logs + value).slice(-60000);
});
let browser;
const pageErrors = [];
const checks = [];
const names = [
  "Dashboard",
  "Accounts",
  "Transactions",
  "Budgets",
  "Reserves",
  "Reports",
];
const selectedNavColor = "rgb(48, 62, 105)";

function navigationStates(links, selectedColor) {
  return links.map((link) => {
    const iconFrame = link.querySelector(".nav-icon-frame");
    return {
      current: link.getAttribute("aria-current") === "page",
      highlighted: [link, iconFrame].some(
        (element) =>
          element &&
          getComputedStyle(element).backgroundColor === selectedColor,
      ),
    };
  });
}

async function check(name, fn) {
  await fn();
  checks.push(name);
  console.log(`PASS ${name}`);
}
async function axe(page, label) {
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    const animations = document
      .getAnimations()
      .filter((animation) =>
        animation.playState === "running" &&
        Number.isFinite(animation.effect?.getComputedTiming().endTime),
      );
    await Promise.allSettled(animations.map((animation) => animation.finished));
  });
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  assert.deepEqual(
    results.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      targets: v.nodes.map((n) => n.target),
      details: v.nodes.map((n) => n.failureSummary),
    })),
    [],
    `${label} accessibility`,
  );
}
async function screenshot(page, name) {
  await page.screenshot({
    path: join(artifacts, name + ".png"),
    fullPage: true,
  });
}
function signal(name) {
  if (fixture.exitCode === null && fixture.signalCode === null) {
    try {
      process.kill(
        process.platform === "win32" ? fixture.pid : -fixture.pid,
        name,
      );
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
  }
}
async function stop() {
  if (browser) await browser.close();
  if (fixture.exitCode !== null || fixture.signalCode !== null) return;
  const done = new Promise((resolve) => fixture.once("close", resolve));
  signal("SIGTERM");
  const timer = setTimeout(() => signal("SIGKILL"), 5000);
  await done;
  clearTimeout(timer);
}
async function executable() {
  if (process.env.CHROMIUM_EXECUTABLE_PATH)
    return process.env.CHROMIUM_EXECUTABLE_PATH;
  for (const path of [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ]) {
    try {
      await access(path);
      return path;
    } catch {}
  }
  return undefined; // Playwright's installed Chromium, when present.
}
async function run() {
  const deadline = Date.now() + 180000;
  let base;
  while (Date.now() < deadline) {
    const match = logs.match(
      /Browser verification fixture ready: (http:\/\/127\.0\.0\.1:\d+)\//,
    );
    if (match) {
      base = match[1];
      break;
    }
    if (fixture.exitCode !== null)
      throw new Error(`Signed fixture failed:\n${logs}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(base, `Timed out waiting for native fixture:\n${logs}`);
  console.log("Native Worker/D1 fixture passed its access checks.");
  browser = await chromium.launch({
    executablePath: await executable(),
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const context = await browser.newContext({
    locale: "en-US",
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await check("monthly recurring transactions can be created and stopped at 320px", async () => {
    const recurringContext = await browser.newContext({
      locale: "en-US",
      viewport: { width: 320, height: 740 },
    });
    try {
      const recurringPage = await recurringContext.newPage();
      recurringPage.on("pageerror", (error) => pageErrors.push(error.message));
      await recurringPage.route("**/api/v1/households/*/members", (route) =>
        route.fulfill({
          status: 503,
          json: { error: { code: "UNAVAILABLE", message: "Fixture membership list unavailable" } },
        }),
      );
      await recurringPage.goto(`${base}/_verification/sign-in/stranger`);
      await recurringPage
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: "Transactions", exact: true })
        .click();
      await recurringPage.getByRole("button", { name: "Recurring transactions", exact: true }).click();
      const recurring = recurringPage.getByRole("region", { name: "Recurring transactions" });
      await recurring.getByRole("button", { name: "Add recurring transaction", exact: true }).click();
      const editor = recurringPage.getByRole("dialog");
      await editor.getByLabel(/^Name/).fill("Browser video subscription");
      await editor.getByLabel(/^Account/).selectOption({ label: "Planning cash RSD (RSD)" });
      await editor.getByLabel(/^Category/).selectOption({ label: "Subscriptions" });
      await editor.getByLabel(/^Amount/).fill("85.00");
      await editor.getByLabel(/^Day of month/).fill("8");
      await axe(recurringPage, "320px recurring transaction editor");
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      await editor.waitFor({ state: "hidden" });
      const title = recurring.getByText("Browser video subscription", { exact: true });
      await title.waitFor();
      await axe(recurringPage, "320px recurring transactions list");
      await screenshot(recurringPage, "recurring-list-320");
      const ruleRow = recurring.locator('li.rule').filter({hasText: 'Browser video subscription'});
      await ruleRow.getByRole('button', {name: 'Edit', exact: true}).click();
      await editor.getByLabel(/^Name/).fill('Browser income subscription');
      await editor.getByLabel(/^Amount/).fill('110.00');
      await editor.getByLabel(/^Type/).selectOption('income');
      assert.equal(await editor.getByLabel(/^Category/).inputValue(), '');
      assert.equal(await editor.getByLabel(/^Category/).locator('option').filter({hasText: 'Subscriptions'}).count(), 0);
      await editor.getByLabel(/^Category/).selectOption({label: 'Recurring salary'});
      await editor.getByRole('button', {name: 'Save', exact: true}).click();
      await editor.waitFor({state: 'hidden'});
      const editedTitle = recurring.getByRole('heading', {name: 'Browser income subscription', exact: true});
      await editedTitle.waitFor();
      const editedRow = recurring.locator('li.rule').filter({hasText: 'Browser income subscription'});
      assert.match(await editedRow.innerText(), /income/);
      assert.match(await editedRow.innerText(), /110/);
      await editedRow.getByRole('button', {name: 'Edit', exact: true}).click();
      assert.equal(await editor.getByLabel(/^Amount/).inputValue(), '110.00');
      assert.equal(await editor.getByLabel(/^Type/).inputValue(), 'income');
      await editor.getByRole('button', {name:'Cancel',exact:true}).click();
      await editedRow.getByRole('button', {name:'History',exact:true}).click();
      await recurring.getByRole('heading', {name:'Browser income subscription · History'}).waitFor();
      await recurring.getByText('No generated transactions yet.', {exact:true}).waitFor();

      await recurring
        .getByRole("button", {
          name: "Stop recurring transaction: Browser income subscription",
          exact: true,
        })
        .click();
      const confirm = recurringPage.getByRole("alertdialog");
      await confirm.getByRole("button", { name: "Stop", exact: true }).click();
      await confirm.waitFor({ state: "hidden" });
      await editedRow.waitFor({ state: "hidden" });
      await recurringPage.unroute("**/api/v1/households/*/members");
      await recurringPage.reload();
      await recurringPage.getByText("YouTube subscription", { exact: true }).first().click();
      const source = recurringPage.locator('.detail').getByRole('button', {name:'Edited recurring salary',exact:true});
      await source.waitFor();
      await source.click();
      await recurringPage.getByRole('heading', {name:'Edited recurring salary · History'}).waitFor();
      assert.match(await recurringPage.locator('section[aria-labelledby="rule-history-heading"]').innerText(), /Stopped/);
      const historySection = recurringPage.locator('section[aria-labelledby="rule-history-heading"]');
      await historySection.getByRole('button').filter({hasText:'expense'}).first().click();
      await recurringPage.getByRole('heading', {name:'Transaction details',exact:true}).waitFor();
      await recurringPage.route('**/categories/options?usage=expense', route => route.fulfill({json:{usage:'expense',categories:[]}}));
      await recurringPage.reload();
      await recurringPage.getByRole('button', {name:'Recurring transactions',exact:true}).click();
      await recurring.getByRole('button', {name:'Add recurring transaction',exact:true}).click();
      await editor.waitFor();
      assert.equal(await editor.getByLabel(/^Type/).inputValue(), 'income');
      await editor.getByLabel(/^Category/).selectOption({label:'Recurring salary'});
      await editor.getByRole('button', {name:'Cancel',exact:true}).click();

    } finally {
      await recurringContext.close();
    }
  });
  async function api(path, method, body, status, headers = {}) {
    const response = await page.request.fetch(`${base}/api/v1${path}`, {
      method,
      headers: { Origin: base, ...headers },
      ...(body === undefined ? {} : { data: body }),
    });
    const result = await response.text();
    assert.equal(response.status(), status, `${method} ${path}: ${result}`);
    return JSON.parse(result);
  }
  const nav = () => page.getByRole("navigation", { name: "Main navigation" });
  async function navigate(name) {
    const changed = new URL(page.url()).pathname !== "/" + name.toLowerCase();
    await nav().getByRole("link", { name, exact: true }).click();
    await page.getByRole("heading", { name, exact: true, level: 1 }).waitFor();
    if (changed)
      await page.waitForFunction(
        () => document.activeElement?.tagName === "H1",
      );
    assert.equal(
      await nav().locator('[aria-current="page"]').innerText(),
      name,
    );
    assert.equal(new URL(page.url()).pathname, "/" + name.toLowerCase());
    assert.equal(await page.title(), `${name} | Family Finance`);
  }
  async function verifyAccountsAndReserves() {
    const button = (name, area = page) =>
      area.getByRole("button", { name, exact: true });
    const field = (name, area = page) => area.getByLabel(name, { exact: true });

    async function openDialog(action, title) {
      await action.click({ trial: true });
      await action.focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: title, exact: true });
      const heading = await dialog
        .getByRole("heading", { name: title })
        .elementHandle();
      await page.waitForFunction(
        (element) => document.activeElement === element,
        heading,
      );
      return dialog;
    }
    for (const [size, width, height, currency] of [
      ["desktop", 1440, 1000, "EUR"],
      ["mobile", 320, 740, "USD"],
    ]) {
      await check(
        `${size}: account lifecycle, reconciliation and reserve movements`,
        async () => {
          await page.setViewportSize({ width, height });
          await page.goto(base + "/_verification/sign-in/owner");
          await page.locator("#app-language").selectOption("en");
          await nav().waitFor();
          if (size === "mobile") {
            await page.goto(base + "/accounts?create=1");
            const quickAdd = page.getByRole("dialog", { name: "Add account" });
            await quickAdd.waitFor();
            await page.waitForFunction(() => !location.search);
            await button("Cancel", quickAdd).click();
            await quickAdd.waitFor({ state: "hidden" });
          }
          const { id: householdId } = await api(
            "/households",
            "POST",
            {
              name: `Verification ${size} balances`,
              timeZone: "Europe/Belgrade",
            },
            201,
          );
          await page.reload();
          await field("Household").selectOption(householdId);
          const path = `/households/${householdId}`;
          const accountName = `Verification ${size} account`;
          const renamed = `${accountName} edited`;
          const reserveName = `Verification ${size} reserve`;

          await navigate("Accounts");
          const add = button("Add account");
          let editor = await openDialog(add, "Add account");
          const submitBounds = await button("Create account", editor).boundingBox();
          assert.ok(submitBounds && submitBounds.y + submitBounds.height <= height);
          await axe(page, `${size} account creation`);
          await screenshot(page, `${size}-material-account-create`);
          await page.keyboard.press("Escape");
          await editor.waitFor({ state: "hidden" });
          const addElement = await add.elementHandle();
          await page.waitForFunction(
            (element) => document.activeElement === element,
            addElement,
          );
          editor = await openDialog(add, "Add account");
          await field("Name", editor).fill(accountName);
          await field("Currency", editor).selectOption(currency);
          await field("Opening balance", editor).fill("1234.56");
          await field("As of date", editor).fill("2025-04-03");
          await button("Create account", editor).click();
          await editor.waitFor({ state: "hidden" });
          await page.getByText("Account created.", { exact: true }).waitFor();
          const {
            accounts: [account],
          } = await api(`${path}/accounts`, "GET", undefined, 200);
          const accountPath = `${path}/accounts/${account.id}`;
          assert.deepEqual(
            [account.currency, account.balanceMinor, account.availableMinor],
            [currency, "123456", "123456"],
          );

          const edit = button("Edit account");
          editor = await openDialog(edit, "Edit account");
          assert.equal(await field("Currency", editor).inputValue(), currency);
          assert.equal(await field("Opening balance", editor).count(), 0);
          await field("Name", editor).fill(renamed);
          await button("Save changes", editor).click();
          await editor.waitFor({ state: "hidden" });
          await page.getByText("Account updated.", { exact: true }).waitFor();
          const updated = await api(accountPath, "GET", undefined, 200);
          assert.deepEqual(
            [updated.name, updated.currency, updated.balanceMinor],
            [renamed, currency, "123456"],
          );

          await button("Archive account").click();
          const restore = button("Restore account");
          await restore.waitFor();
          const archived = await api(accountPath, "GET", undefined, 200);
          assert.deepEqual(
            [archived.status, archived.currency, archived.balanceMinor],
            ["archived", currency, "123456"],
          );
          await restore.click();
          await page.getByText("Account restored.", { exact: true }).waitFor();

          await field(`Signed change (${currency})`).fill("+1.23");
          await field("Date").fill("2025-04-09");
          await button("Review change").click();
          await page.getByText(/Review: change/).waitFor();
          await button("Confirm balance change").click();
          await page
            .getByText("Balance change recorded.", { exact: true })
            .waitFor();
          await page.getByText("Apr 9, 2025", { exact: false }).waitFor();
          const { movements } = await api(
            `${accountPath}/movements`,
            "GET",
            undefined,
            200,
          );
          assert.deepEqual(
            movements.map((item) => [
              item.movementDate,
              item.amountMinor,
              item.currency,
            ]),
            [
              ["2025-04-09", "123", currency],
              ["2025-04-03", "123456", currency],
            ],
          );
          await axe(page, `${size} account balances and movements`);

          await navigate("Reserves");
          const create = button("Create reserve");
          const reserve = await openDialog(create, "Create reserve");
          await field("Name", reserve).fill(reserveName);
          await field("Account", reserve).selectOption(account.id);
          await button("Save", reserve).click();
          await reserve.waitFor({ state: "hidden" });
          await page.getByText("Reserve created.", { exact: true }).waitFor();
          const {
            reserves: [created],
          } = await api(`${path}/reserves`, "GET", undefined, 200);
          const reservePath = `${path}/reserves/${created.id}`;
          assert.deepEqual(
            [created.accountId, created.currency, created.balanceMinor],
            [account.id, currency, "0"],
          );
          for (const [title, amount] of [
            ["Allocate funds", "22.34"],
            ["Release funds", "12.34"],
          ]) {
            const action = button(title);
            const movement = await openDialog(action, title);
            await field("Amount", movement).fill(amount);
            if (title === "Release funds") {
              await axe(page, `${size} reserve release`);
              await screenshot(page, `${size}-material-reserve-release`);
            }
            await button("Save", movement).click();
            await movement.waitFor({ state: "hidden" });
            await page.getByText("Reserve updated.", { exact: true }).waitFor();
          }
          const accountAfter = await api(accountPath, "GET", undefined, 200);
          const reserveAfter = await api(reservePath, "GET", undefined, 200);
          assert.deepEqual(
            [
              accountAfter.balanceMinor,
              accountAfter.reservedMinor,
              accountAfter.availableMinor,
              reserveAfter.balanceMinor,
            ],
            ["123579", "1000", "122579", "1000"],
          );
          const { movements: reserveMovements } = await api(
            `${reservePath}/movements`,
            "GET",
            undefined,
            200,
          );
          const allocation = reserveMovements.find(
            (item) => item.type === "allocation",
          );
          const release = reserveMovements.find(
            (item) => item.type === "release",
          );
          assert.deepEqual(
            [allocation.amountMinor, release.amountMinor],
            ["2234", "-1234"],
          );
          await page.getByText(`+22.34 ${currency}`, { exact: true }).waitFor();
          await page.getByText(`−12.34 ${currency}`, { exact: true }).waitFor();
          assert.match(release.movementDate, /^\d{4}-\d{2}-\d{2}$/);
          await page
            .getByText(new RegExp(`^${release.movementDate} ·`))
            .first()
            .waitFor();
          assert.ok(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          );
          await axe(page, `${size} reserve movements`);

          const editReserve = button("Edit reserve");
          const reserveEditor = await openDialog(editReserve, "Edit reserve");
          assert.equal(await field("Name", reserveEditor).inputValue(), reserveName);
          await axe(page, `${size} reserve editor`);
          await button("Cancel", reserveEditor).click();
          await reserveEditor.waitFor({ state: "hidden" });
          const editReserveElement = await editReserve.elementHandle();
          await page.waitForFunction(
            (element) => document.activeElement === element,
            editReserveElement,
          );

          const deleteReserve = button("Delete reserve");
          await deleteReserve.click();
          const confirmation = page.getByRole("alertdialog", {
            name: "Delete reserve?",
            exact: true,
          });
          await confirmation.waitFor();
          await axe(page, `${size} reserve deletion confirmation`);
          await button("Cancel", confirmation).click();
          await confirmation.waitFor({ state: "hidden" });

          await navigate("Accounts");
          const balances = page.locator(".accountrow").filter({
            has: button(`View ${renamed}`),
          });
          for (const amount of ["1,235.79", "10.00", "1,225.79"]) {
            await balances
              .getByText(`${amount} ${currency}`, { exact: true })
              .waitFor();
          }
        },
      );
    }
  }
  if (process.argv.includes("--accounts-reserves")) {
    await verifyAccountsAndReserves();
    assert.deepEqual(pageErrors, [], "browser page errors");
    console.log(
      "Accounts and Reserves verification passed on desktop and mobile.",
    );
    return;
  }
  await check(
    "signed-out page reload preserves the route and query",
    async () => {
      const phoneContext = await browser.newContext({
        locale: "en-US",
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });
      try {
        const phone = await phoneContext.newPage();
        phone.on("pageerror", (error) => pageErrors.push(error.message));
        const reports = base + "/reports?month=2026-01&owner=household";
        await phone.route(
          "**/api/v1/auth/config",
          (route) =>
            route.fulfill({
              status: 503,
              json: { error: { code: "DATABASE_UNAVAILABLE" } },
            }),
          { times: 1 },
        );
        await phone.goto(reports);
        const reload = phone
          .getByRole("alert")
          .getByRole("button", { name: "Reload page", exact: true });
        await reload.waitFor();
        const [navigation] = await Promise.all([
          phone.waitForRequest((request) => request.isNavigationRequest()),
          reload.press("Enter"),
        ]);
        assert.equal(navigation.url(), reports);
        await phone
          .getByRole("button", { name: "Sign in", exact: true })
          .waitFor();
        assert.equal(phone.url(), reports);
        assert.equal(
          await phone.evaluate(() => performance.getEntriesByType("navigation")[0]?.type),
          "reload",
        );
        assert.equal(await phone.getByRole("alert").count(), 0);
      } finally {
        await phoneContext.close();
      }
    },
  );
  await check(
    "no-household guidance leads to real household creation",
    async () => {
      await page.goto(base + "/_verification/sign-in/newcomer");
      await page
        .getByRole("heading", { name: "Create your household", exact: true })
        .waitFor();
      await page
        .getByRole("link", { name: "Create household", exact: true })
        .click();
      await page
        .getByLabel("Household name")
        .fill("Navigation verification household");
      await page
        .getByRole("button", { name: "Create household", exact: true })
        .click();
      await page.getByText("Household created.", { exact: true }).waitFor();
      await navigate("Dashboard");
      await page.getByText("No transactions yet.", { exact: true }).waitFor();
      assert.ok(
        await page
          .getByText(/0\.00\s+RSD/)
          .first()
          .isVisible(),
      );
    },
  );
  await check(
    "monthly planned expenses can be created, edited and removed at 320px",
    async () => {
      await page.setViewportSize({ width: 320, height: 740 });
      await navigate("Budgets");
      const section = page.getByRole("region", { name: "Planned expenses" });
      const picker = page.getByLabel("Month", { exact: true });
      const add = section.getByRole("button", {
        name: "Add planned expense",
        exact: true,
      });
      await add.click();
      const month = await picker.inputValue();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel(/^Name/).fill("Crib for the nursery");
      await dialog.getByLabel(/^Amount/).fill("50000.00");
      await axe(page, "320px planned expense dialog");
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      const name = section.getByText("Crib for the nursery", { exact: true });
      await name.waitFor();
      await section.getByText(/50,000\.00\s+RSD/).first().waitFor();
      await section
        .locator("dt")
        .filter({ hasText: /Estimated (balance|shortfall) after planned expenses/ })
        .waitFor();
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await axe(page, "320px planned expense and forecast");
      await screenshot(page, "mobile-planned-expenses");

      await picker.fill("2025-01");
      await name.waitFor({ state: "hidden" });
      await section
        .getByText("Balance estimates are available for the current month.", {
          exact: true,
        })
        .waitFor();
      await picker.fill(month);
      await name.waitFor();
      await section.getByRole("button", { name: /^Edit/ }).click();
      await dialog.getByLabel(/^Amount/).fill("52000.00");
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await section.getByText(/52,000\.00\s+RSD/).first().waitFor();
      await section.getByRole("button", { name: /^Delete/ }).click();
      const confirmation = page.getByRole("alertdialog");
      await confirmation.getByRole("button", { name: "Delete", exact: true }).click();
      await confirmation.waitFor({ state: "hidden" });
      await name.waitFor({ state: "hidden" });
      await page.setViewportSize({ width: 1440, height: 1000 });
      await navigate("Dashboard");
      await page.evaluate(() => window.scrollTo(0, 0));
    },
  );
  await check(
    "profile feedback is accessible, preserves drafts and sends an issue on mobile",
    async () => {
      const profile = page.locator(".profile-menu summary");
      const feedback = page.getByRole("button", {
        name: "Feedback",
        exact: true,
      });
      const dialog = page.getByRole("dialog", {
        name: "Send feedback",
        exact: true,
      });
      const title = dialog.getByRole("textbox", { name: "Title", exact: true });
      const message = dialog.getByRole("textbox", {
        name: "Message",
        exact: true,
      });
      const screenshotInput = dialog.locator('input[type="file"]');
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8//8/AwMDEwMDAwMDAwAkBgMB/DXemwAAAABJRU5ErkJggg==",
        "base64",
      );
      for (const [width, height] of [
        [1440, 1000],
        [320, 740],
      ]) {
        await page.setViewportSize({ width, height });
        await profile.click();
        await feedback.click();
        await dialog.waitFor();
        assert.ok(
          await dialog.getByText(/will be public on GitHub/).isVisible(),
        );
        await page.waitForFunction(
          () => document.activeElement?.id === "feedback-title",
        );
        const bounds = await dialog.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
        await axe(page, `${width}px feedback dialog`);
        await screenshot(page, `feedback-${width}px`);
        if (width === 1440) {
          await title.fill("Feedback fixture browser");
          await message.fill("Synthetic feedback message");
          await screenshotInput.setInputFiles(
            ["feedback-screenshot.png", "discard-screenshot.png"].map((name) => ({
              name,
              mimeType: "image/png",
              buffer: png,
            })),
          );
          await dialog
            .getByRole("button", { name: "Remove discard-screenshot.png" })
            .click();
          await dialog
            .getByText("discard-screenshot.png", { exact: true })
            .waitFor({ state: "hidden" });
          await dialog
            .getByText("feedback-screenshot.png", { exact: true })
            .waitFor();
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await page.waitForFunction(() =>
            Boolean(document.activeElement?.closest(".profile-menu")),
          );
          if (await profile.evaluate((summary) => summary.parentElement.open))
            await profile.click();
        }
      }
      assert.equal(await title.inputValue(), "Feedback fixture browser");
      assert.equal(await message.inputValue(), "Synthetic feedback message");
      await dialog.getByText("feedback-screenshot.png", { exact: true }).waitFor();
      await dialog
        .getByRole("button", { name: "Send feedback", exact: true })
        .click();
      const issue = dialog.getByRole("link", { name: /issue.*42/i });
      await issue.waitFor();
      await page.waitForFunction(
        () => document.activeElement?.id === "feedback-issue-link",
      );
      assert.equal(
        await issue.getAttribute("href"),
        "https://github.com/seregka23/finance-repo/issues/42",
      );
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      if (await profile.evaluate((summary) => summary.parentElement.open))
        await profile.click();
    },
  );
  for (const [size, width, height] of [
    ["desktop", 1440, 1000],
    ["mobile", 390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await check(
      `${size}: all six routes, first-use states, titles and current links`,
      async () => {
        assert.deepEqual(
          await nav()
            .getByRole("link")
            .evaluateAll((links) =>
              links.map((link) => link.getAttribute("aria-label")),
            ),
          names,
        );
        for (const name of names) {
          await navigate(name);
          assert.ok(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
            `${size} ${name} overflow`,
          );
          for (const link of await nav().getByRole("link").all()) {
            const bounds = await link.boundingBox();
            assert.ok(
              bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1,
              `${size} navigation clipping`,
            );
          }
          if (name === "Accounts")
            assert.ok(
              await page
                .locator(".pagehead")
                .getByRole("button", { name: "Add account", exact: true })
                .isEnabled(),
            );
          if (name === "Budgets")
            assert.ok(
              await page
                .getByRole("button", { name: "Add budget", exact: true })
                .isVisible(),
            );
          if (name === "Reserves")
            assert.ok(
              await page
                .getByRole("button", { name: "Create reserve", exact: true })
                .isDisabled(),
            );
          const colors = await nav()
            .getByRole("link")
            .evaluateAll(navigationStates, selectedNavColor);
          assert.equal(
            colors.filter((link) => link.highlighted).length,
            1,
            "Only the current destination is visually selected",
          );
          assert.ok(colors.find((link) => link.current)?.highlighted);
          if (name === "Dashboard") await screenshot(page, `${size}-dashboard`);
          if (size === "mobile" && name === "Reports")
            await screenshot(page, "mobile-reports");
          await axe(page, `${size} ${name}`);
        }
        const dashboard = nav().getByRole("link", {
          name: "Dashboard",
          exact: true,
        });
        await dashboard.focus();
        await page.keyboard.press("Enter");
        await page.waitForFunction(
          () =>
            location.pathname === "/dashboard" &&
            document.activeElement?.tagName === "H1",
        );
      },
    );
    await check(
      `${size}: transaction chooser keyboard containment, Escape and focus restoration`,
      async () => {
        await navigate("Dashboard");
        const opener = page.getByRole("button", {
          name: "Add transaction",
          exact: true,
        });
        await opener.focus();
        await page.keyboard.press("Enter");
        const dialog = page.getByRole("dialog", {
          name: "Add transaction",
          exact: true,
        });
        await dialog.waitFor();
        await page.waitForFunction(
          () => document.activeElement?.id === "chooser-title",
        );
        assert.ok(
          await dialog
            .getByRole("button", { name: "Enter manually", exact: true })
            .isDisabled(),
        );
        await dialog
          .getByRole("link", { name: "Go to accounts", exact: true })
          .waitFor();
        for (let i = 0; i < 6; i++) {
          await page.keyboard.press("Tab");
          assert.ok(
            await page.evaluate(
              () => Boolean(document.activeElement?.closest('[role="dialog"]')),
            ),
          );
        }
        for (let i = 0; i < 6; i++) {
          await page.keyboard.press("Shift+Tab");
          assert.ok(
            await page.evaluate(
              () => Boolean(document.activeElement?.closest('[role="dialog"]')),
            ),
          );
        }
        await axe(page, `${size} chooser`);
        if (size === "mobile") await screenshot(page, "mobile-chooser");
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        const openerElement = await opener.elementHandle();
        await page.waitForFunction(
          (element) => element === document.activeElement,
          openerElement,
        );
        await opener.click();
        await dialog
          .getByRole("button", { name: "Close", exact: true })
          .click();
        await dialog.waitFor({ state: "hidden" });
        await page.waitForFunction(
          (element) => element === document.activeElement,
          openerElement,
        );
        for (const [name, source] of [
          ["Paste SMS", "sms"],
          ["Upload image", "screenshot"],
        ]) {
          await opener.click();
          await dialog.getByRole("link", { name, exact: true }).click();
          await page.waitForFunction(
            (expected) =>
              document.querySelector('select[formcontrolname="sourceType"]')
                ?.value === expected,
            source,
          );
          await navigate("Dashboard");
        }
      },
    );
  }
  await check(
    "profile settings entry, rename, invitation, refresh and browser history",
    async () => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      const profile = page.locator(".profile-menu summary");
      await profile.focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Escape");
      assert.equal(
        await page.locator(".profile-menu").getAttribute("open"),
        null,
      );
      assert.ok(await profile.evaluate((el) => el === document.activeElement));
      await page.keyboard.press("Enter");
      await page
        .locator(".profile-links")
        .getByRole("link", { name: "Household settings", exact: true })
        .click();
      await page
        .getByRole("heading", {
          name: "Household settings",
          exact: true,
          level: 1,
        })
        .waitFor();
      assert.equal(
        await page.locator(".profile-menu").getAttribute("open"),
        null,
      );
      assert.equal(await nav().locator('[aria-current="page"]').count(), 0);
      assert.ok(
        (
          await nav()
            .getByRole("link")
            .evaluateAll(navigationStates, selectedNavColor)
        ).every((link) => !link.highlighted),
      );
      await screenshot(page, "desktop-settings");
      await axe(page, "settings");
      const householdName = page.getByLabel("Household name", { exact: true });
      await householdName.fill("Renamed navigation household");
      await page
        .getByLabel("Time zone", { exact: true })
        .fill("Europe/Belgrade");
      await page
        .getByRole("button", { name: "Save changes", exact: true })
        .click();
      await page
        .getByText("Household settings saved.", { exact: true })
        .waitFor();
      await page
        .getByLabel("Email address", { exact: true })
        .fill("invitee@example.invalid");
      await page
        .getByRole("button", { name: "Create invitation", exact: true })
        .click();
      const link = page.getByLabel("Invitation link", { exact: true });
      await link.waitFor();
      assert.match(await link.inputValue(), /\/#invite=[A-Za-z0-9_-]{43}$/);
      await page
        .getByRole("button", { name: "Cancel invitation", exact: true })
        .click();
      await page.getByText("Invitation cancelled.", { exact: true }).waitFor();
      await navigate("Accounts");
      await navigate("Reports");
      await page.goBack();
      await page
        .getByRole("heading", { name: "Accounts", level: 1, exact: true })
        .waitFor();
      await page.goForward();
      await page
        .getByRole("heading", { name: "Reports", level: 1, exact: true })
        .waitFor();
      await page.reload();
      await page
        .getByRole("heading", { name: "Reports", level: 1, exact: true })
        .waitFor();
    },
  );
  await check(
    "dashboard and reports distinguish loading, failure, retry and empty data",
    async () => {
      for (const [name, path, emptyMessage] of [
        ["Dashboard", "dashboard", "No transactions yet."],
        ["Reports", "reports/monthly*", "No transactions in this month."],
      ]) {
        await navigate(name);
        const endpoint = `**/api/v1/households/*/${path}`;
        const empty = page.getByText(emptyMessage, { exact: true });
        let release;
        const held = new Promise((resolve) => {
          release = resolve;
        });
        await page.route(endpoint, async (route) => {
          await held;
          await route.continue();
        });
        const reload = page.reload();
        await page.getByText(`Loading ${name}…`, { exact: true }).waitFor();
        assert.equal(await empty.count(), 0);
        release();
        await reload;
        await empty.waitFor();
        await page.unroute(endpoint);
        await page.route(
          endpoint,
          (route) =>
            route.fulfill({
              status: 503,
              json: { error: { code: "DATABASE_UNAVAILABLE" } },
            }),
          { times: 1 },
        );
        await page.reload();
        await page
          .getByRole("alert")
          .filter({
            hasText: "The service is temporarily unavailable.",
          })
          .waitFor();
        assert.equal(await empty.count(), 0);
        await page.getByRole("button", { name: "Retry", exact: true }).click();
        await empty.waitFor();
      }
    },
  );
  await check(
    "320px reflow and changing households closes the dialog",
    async () => {
      const created = await page.evaluate(async () => {
        const response = await fetch("/api/v1/households", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Another household with a deliberately long visible name",
          }),
        });
        if (response.status !== 201)
          throw new Error("Fixture household creation failed");
        return response.json();
      });
      await page.reload();
      await page
        .getByRole("heading", { name: "Reports", level: 1, exact: true })
        .waitFor();
      await page.setViewportSize({ width: 320, height: 740 });
      await navigate("Dashboard");
      await page
        .getByRole("button", { name: "Add transaction", exact: true })
        .click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      // A membership change from another tab can occur while a modal is open.
      // Exercise the actual select event to verify stale modal state is closed.
      await page.locator("#household-selector").evaluate((select, id) => {
        select.value = id;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }, created.id);
      await dialog.waitFor({ state: "hidden" });
      await navigate("Transactions");
      await page
        .getByText(
          "Start by adding an account before recording transactions.",
          { exact: true },
        )
        .waitFor();
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        "320px layout overflow",
      );
      await screenshot(page, "narrow-transactions");
      await axe(page, "320px transactions with household selector");
    },
  );
  await check(
    "manual expense, insufficient funds, stale edit and void on mobile",
    async () => {
      const selected = await page
        .getByLabel("Household", { exact: true })
        .inputValue();
      const path = `/households/${selected}`;
      const account = await api(
        `${path}/accounts`,
        "POST",
        {
          name: "Browser transaction cash",
          type: "cash",
          currency: "RSD",
          ownerMemberId: null,
          designation: "personal",
          openingBalanceMinor: "100000",
          openingDate: "2026-01-01",
        },
        201,
      );
      const category = await api(
        `${path}/categories`,
        "POST",
        { name: "Browser groceries", type: "expense" },
        201,
      );
      await page.reload();
      await page
        .getByLabel("Household", { exact: true })
        .selectOption(selected);
      await navigate("Dashboard");
      await page
        .getByRole("button", { name: "Add transaction", exact: true })
        .click();
      await page
        .getByRole("dialog")
        .getByRole("link", { name: "Enter manually", exact: true })
        .click();
      await page.waitForURL("**/transactions**");
      const balance = async () =>
        (await api(`${path}/accounts/${account.id}`, "GET", undefined, 200))
          .balanceMinor;
      const editor = page.locator(".entry-form");
      const field = (name) => editor.getByLabel(name);
      const save = page.getByRole("button", { name: "Save", exact: true });
      const transactionUrl = `${base}/api/v1${path}/transactions`;
      const mutation = (method, url = transactionUrl) =>
        page.waitForResponse(
          (response) =>
            response.url() === url && response.request().method() === method,
        );
      const submit = async (method, status, url) => {
        const pending = mutation(method, url);
        await save.click();
        const response = await pending;
        assert.equal(response.status(), status);
        return response.json();
      };
      const merchant = "Browser market 100%_";
      const creation = page.getByRole("dialog").filter({ has: editor });
      await creation.waitFor();
      assert.notEqual(
        await creation
          .locator(".mat-mdc-dialog-surface")
          .evaluate((el) => getComputedStyle(el).backgroundColor),
        "rgba(0, 0, 0, 0)",
      );
      await page.waitForFunction(
        (element) => element.contains(document.activeElement),
        await creation.elementHandle(),
      );
      const saveBounds = await save.boundingBox();
      assert.ok(saveBounds && saveBounds.y + saveBounds.height <= 740);
      await editor.waitFor();
      assert.equal(await field("Account").inputValue(), account.id);
      const today = Intl.DateTimeFormat("en-CA", {
        timeZone: "Europe/Belgrade",
        dateStyle: "short",
      }).format(new Date());
      assert.equal(await field("Date").inputValue(), today);
      await field("Category").selectOption(category.id);
      await creation.getByText("Optional details", { exact: true }).click();
      await field("Merchant").fill(merchant);
      await field("Amount").fill("1001.00");
      await submit("POST", 409);
      await creation
        .getByRole("alert")
        .filter({ hasText: "Insufficient funds" })
        .waitFor();
      assert.equal(await field("Amount").inputValue(), "1001.00");
      assert.equal(await balance(), "100000");
      await field("Amount").fill("12.34");
      await field("Amount").press("Tab");
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await axe(page, "320px expense form");
      await screenshot(page, "mobile-transaction-editor");
      const created = await submit("POST", 201);
      assert.equal(created.amountMinor, "1234");
      await creation.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: merchant, exact: true }).waitFor();
      assert.equal(await balance(), "98766");

      await check(
        "saved transaction is visible in an independent signed-in browser session",
        async () => {
          const secondContext = await browser.newContext({
            locale: "en-US",
            viewport: { width: 390, height: 844 },
          });
          try {
            const secondPage = await secondContext.newPage();
            secondPage.on("pageerror", (error) =>
              pageErrors.push(error.message),
            );
            const primarySession = (await context.cookies(base)).find(
              (cookie) => cookie.name === "finance_session",
            )?.value;
            assert.ok(
              primarySession,
              "primary context has an authenticated session",
            );
            const login = await secondContext.request.post(
              `${base}/api/v1/auth/login`,
              {
                headers: { Origin: base },
                data: {
                  email: "newcomer@example.invalid",
                  password: "Fixture-password-2026!",
                },
              },
            );
            assert.equal(login.status(), 200, await login.text());
            const secondSession = (await secondContext.cookies(base)).find(
              (cookie) => cookie.name === "finance_session",
            )?.value;
            assert.ok(
              secondSession,
              "second context has an authenticated session",
            );
            assert.ok(
              secondSession !== primarySession,
              "second context logs in and receives its own session token",
            );
            await secondPage.goto(`${base}/transactions`);
            await secondPage
              .getByLabel("Household", { exact: true })
              .selectOption(selected);
            await secondPage
              .getByRole("button", { name: merchant, exact: true })
              .waitFor();
            assert.ok(
              await secondPage.getByText(/12\.34\s+RSD/).isVisible(),
              "independent session shows the saved exact amount",
            );
          } finally {
            await secondContext.close();
          }
        },
      );

      const rowPath = `${path}/transactions/${created.id}`;
      const rowUrl = `${transactionUrl}/${created.id}`;
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await field("Amount").fill("20.00");
      await api(
        rowPath,
        "PATCH",
        {
          type: "expense",
          accountId: account.id,
          categoryId: category.id,
          currency: "RSD",
          exchangeRate: null,
          exchangeRateSource: null,
          transactionDate: created.transactionDate,
          merchant,
          note: "Changed elsewhere",
          version: created.version,
          amountMinor: "1300",
        },
        200,
      );
      await submit("PATCH", 409, rowUrl);
      const review = page.getByRole("button", {
        name: "I reviewed the current version",
      });
      await review.waitFor();
      assert.equal(await field("Amount").inputValue(), "20.00");
      assert.equal(await save.isDisabled(), true);
      await review.click();
      const edited = await submit("PATCH", 200, rowUrl);
      assert.equal(edited.amountMinor, "2000");
      assert.equal(await balance(), "98000");
      await page.getByRole("button", { name: "Void", exact: true }).waitFor();
      page.once("dialog", (dialog) => dialog.accept());
      const pendingVoid = mutation("POST", `${rowUrl}/void`);
      await page.getByRole("button", { name: "Void", exact: true }).click();
      assert.equal((await pendingVoid).status(), 200);
      assert.equal(await balance(), "100000");
      const moreFilters = page.getByRole("button", {
        name: "More filters",
        exact: true,
      });
      await moreFilters.press("Enter");
      const advanced = page.locator("#advanced-transaction-filters");
      await advanced.waitFor();
      assert.equal(await moreFilters.getAttribute("aria-expanded"), "true");
      await advanced
        .getByLabel("From date", { exact: true })
        .fill(created.transactionDate);
      await advanced.getByLabel(/^Status/).selectOption("void");
      const search = page.getByLabel("Search transactions", { exact: true });
      await search.fill("100%_");
      await page
        .getByRole("button", { name: "Apply filters", exact: true })
        .click();
      await page.getByRole("button", { name: merchant, exact: true }).waitFor();
      await search.fill("unapplied draft search");
      assert.ok(
        await page
          .locator("#transaction-filter-status")
          .getByText("100%_", {
            exact: true,
          })
          .isVisible(),
      );
      const pendingExport = page.waitForRequest((request) =>
        new URL(request.url()).pathname.endsWith("/transactions/export"),
      );
      const pendingDownload = page.waitForEvent("download");
      await page
        .getByRole("button", { name: "Export CSV", exact: true })
        .click();
      const exportRequest = await pendingExport;
      const exportParams = new URL(exportRequest.url()).searchParams;
      assert.equal(exportParams.get("search"), "100%_");
      assert.equal(exportParams.get("dateFrom"), created.transactionDate);
      assert.equal(exportParams.get("status"), "void");
      assert.equal(exportParams.has("cursor"), false);
      assert.equal(exportParams.has("limit"), false);
      const downloaded = await pendingDownload;
      assert.equal(downloaded.suggestedFilename(), "transactions.csv");
      const csv = await readFile(await downloaded.path(), "utf8");
      assert.equal(csv[0], "\uFEFF");
      assert.ok(csv.includes(merchant));
      assert.equal(csv.trimEnd().split("\r\n").length, 2);
      await search.fill("100%_");
      const exportRoute = "**/transactions/export*";
      await page.route(exportRoute, (route) =>
        route.fulfill({
          status: 413,
          json: {
            error: { code: "EXPORT_TOO_LARGE", message: "Export is too large" },
          },
        }),
      );
      await page
        .getByRole("button", { name: "Export CSV", exact: true })
        .click();
      await page
        .getByRole("alert")
        .filter({ hasText: /narrow the filters/i })
        .waitFor();
      await page.unroute(exportRoute);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await axe(page, "320px transaction list and detail");
      await screenshot(page, "mobile-manual-transaction");
      await moreFilters.press("Enter");
      await advanced.waitFor({ state: "hidden" });
    },
  );
  await check(
    "desktop drafts and create, edit, and void for income, transfers, and refunds",
    async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const selected = await page
        .getByLabel("Household", { exact: true })
        .inputValue();
      const path = `/households/${selected}`;
      const { accounts } = await api(`${path}/accounts`, "GET", undefined, 200);
      const cash = accounts.find(
        (account) => account.name === "Browser transaction cash",
      );
      assert(cash);
      const eur = await api(
        `${path}/accounts`,
        "POST",
        {
          name: "Browser euro account",
          type: "bank",
          currency: "EUR",
          ownerMemberId: null,
          designation: "personal",
          openingBalanceMinor: "0",
          openingDate: "2026-01-01",
        },
        201,
      );
      const income = await api(
        `${path}/categories`,
        "POST",
        { name: "Browser salary", type: "income" },
        201,
      );
      const { categories } = await api(
        `${path}/categories`,
        "GET",
        undefined,
        200,
      );
      const expense = categories.find(
        (category) => category.name === "Browser groceries",
      );
      assert(expense);
      const purchase = await api(
        `${path}/transactions`,
        "POST",
        {
          type: "expense",
          accountId: cash.id,
          categoryId: expense.id,
          currency: "RSD",
          amountMinor: "800",
          merchant: "Browser purchase",
          transactionDate: "2026-01-02",
        },
        201,
        { "Idempotency-Key": "browser-refund-purchase" },
      );
      await page.goto(`${base}/transactions`);
      await page
        .getByLabel("Household", { exact: true })
        .selectOption(selected);
      const editor = page.locator(".entry-form");
      const field = (name) => editor.getByLabel(name);
      const opener = page.getByRole("button", {
        name: "Add transaction",
        exact: true,
      });
      const dialog = page.getByRole("dialog");
      const waitForEditorFocus = () =>
        page.waitForFunction(
          () => document.activeElement?.id === "create-transaction-heading",
        );
      await opener.focus();
      await page.keyboard.press("Enter");
      await dialog.waitFor();
      await waitForEditorFocus();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      const openerElement = await opener.elementHandle();
      await page.waitForFunction(
        (el) => el === document.activeElement,
        openerElement,
      );
      async function start(type) {
        await opener.click();
        await dialog.waitFor();
        await waitForEditorFocus();
        await field("Type").selectOption(type);
      }
      async function save(merchant) {
        if (!(await field("Merchant").isVisible())) {
          await dialog.getByText("Optional details", { exact: true }).click();
        }
        await field("Merchant").fill(merchant);
        const pending = page.waitForResponse(
          (response) =>
            response.url() === `${base}/api/v1${path}/transactions` &&
            response.request().method() === "POST",
        );
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        const response = await pending;
        assert.equal(response.status(), 201, await response.text());
        await editor.waitFor({ state: "hidden" });
        return response.json();
      }
      await start("expense");
      const draft = field("Amount");
      await draft.fill("17.50");
      await draft.focus();
      await page.keyboard.press("Escape");
      const discardHeading = page.getByRole("heading", {
        name: "Discard this transaction draft?",
      });
      await discardHeading.waitFor();
      await page.waitForFunction(
        () => document.activeElement?.id === "keep-transaction-draft",
      );
      await page
        .getByRole("button", { name: "Keep editing", exact: true })
        .click();
      assert.equal(await draft.inputValue(), "17.50");
      await page.waitForFunction(
        (el) => el === document.activeElement,
        await draft.elementHandle(),
      );
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await discardHeading.waitFor();
      await page
        .getByRole("button", { name: "Discard draft", exact: true })
        .click();
      await dialog.waitFor({ state: "hidden" });
      await page.waitForFunction(
        (el) => el === document.activeElement,
        openerElement,
      );

      await start("income");
      assert.equal(await field("Amount").inputValue(), "");
      await field("Account").selectOption(eur.id);
      await field("Amount").fill("5.00");
      await field("Category").selectOption(income.id);
      await dialog.getByText("Optional details", { exact: true }).click();
      await field("Exchange rate").fill("120");
      await field("Rate source").fill("Manual");
      const postedIncome = await save("Browser income");
      assert.equal(postedIncome.rsdEquivalentMinor, "60000");

      await start("transfer");
      await field("From account").selectOption(cash.id);
      await field("To account").selectOption(eur.id);
      await field("Debit amount").fill("600");
      await field("Credit amount").fill("5");
      await field("Fee amount (optional)").fill("1");
      await field("Fee category").selectOption(expense.id);
      for (const [part, currency] of [
        ["debit", "RSD"],
        ["credit", "EUR"],
        ["fee", "RSD"],
      ]) {
        assert.equal(
          await editor.locator(`#transaction-${part}-currency`).textContent(),
          currency,
        );
      }
      await axe(page, "desktop transfer form");
      await screenshot(page, "desktop-transfer-editor");
      const transfer = await save("Browser transfer");
      assert.deepEqual(
        [
          transfer.debitAmountMinor,
          transfer.creditAmountMinor,
          transfer.fee.amountMinor,
        ],
        ["60000", "500", "100"],
      );

      await start("refund");
      await field("Purchase").selectOption(purchase.id);
      await field("Account").selectOption(cash.id);
      await field("Amount").fill("2.00");
      const refund = await save("Browser refund");
      assert.equal(refund.purchaseTransactionId, purchase.id);
      assert.equal(refund.categoryId, expense.id);
      assert.equal(refund.amountMinor, "200");
      assert.equal(
        (await api(`${path}/accounts/${cash.id}`, "GET", undefined, 200))
          .balanceMinor,
        "39300",
      );
      assert.equal(
        (await api(`${path}/accounts/${eur.id}`, "GET", undefined, 200))
          .balanceMinor,
        "1000",
      );
      await axe(page, "desktop transaction details");
      await screenshot(page, "desktop-manual-transactions");

      async function change(row, fields) {
        await page
          .getByRole("button", { name: row.merchant, exact: true })
          .click();
        await page.getByRole("button", { name: "Edit", exact: true }).click();
        for (const [name, value] of Object.entries(fields)) {
          await editor.getByLabel(name, { exact: true }).fill(value);
        }
        const pending = page.waitForResponse(
          (response) =>
            response.url() === `${base}/api/v1${path}/transactions/${row.id}` &&
            response.request().method() === "PATCH",
        );
        await editor.getByRole("button", { name: "Save", exact: true }).click();
        const response = await pending;
        assert.equal(response.status(), 200, await response.text());
        const updated = await response.json();
        assert.equal(updated.version, row.version + 1);
        await editor.waitFor({ state: "hidden" });
        return updated;
      }
      const editedIncome = await change(postedIncome, { Amount: "5.50" });
      assert.deepEqual(
        [
          editedIncome.amountMinor,
          editedIncome.currency,
          editedIncome.rsdEquivalentMinor,
        ],
        ["550", "EUR", "66000"],
      );
      const editedTransfer = await change(transfer, {
        "Credit amount": "5.25",
        "Fee amount (optional)": "1.23",
      });
      assert.deepEqual(
        [
          editedTransfer.debitAmountMinor,
          editedTransfer.creditAmountMinor,
          editedTransfer.fee.amountMinor,
        ],
        ["60000", "525", "123"],
      );
      const editedRefund = await change(refund, { Amount: "2.25" });
      assert.deepEqual(
        [editedRefund.amountMinor, editedRefund.purchaseTransactionId],
        ["225", purchase.id],
      );
      assert.equal(
        (await api(`${path}/accounts/${cash.id}`, "GET", undefined, 200))
          .balanceMinor,
        "39302",
      );
      assert.equal(
        (await api(`${path}/accounts/${eur.id}`, "GET", undefined, 200))
          .balanceMinor,
        "1075",
      );

      for (const row of [editedRefund, editedTransfer, editedIncome]) {
        await page
          .getByRole("button", { name: row.merchant, exact: true })
          .click();
        const pending = page.waitForResponse(
          (response) =>
            response.url() ===
              `${base}/api/v1${path}/transactions/${row.id}/void` &&
            response.request().method() === "POST",
        );
        page.once("dialog", (confirmation) => confirmation.accept());
        await page.getByRole("button", { name: "Void", exact: true }).click();
        const response = await pending;
        assert.equal(response.status(), 200, await response.text());
        const voided = await response.json();
        assert.deepEqual(
          [voided.status, voided.version],
          ["void", row.version + 1],
        );
      }
      assert.equal(
        (await api(`${path}/accounts/${cash.id}`, "GET", undefined, 200))
          .balanceMinor,
        "99200",
      );
      assert.equal(
        (await api(`${path}/accounts/${eur.id}`, "GET", undefined, 200))
          .balanceMinor,
        "0",
      );
    },
  );
  await check(
    "mobile reserve management and explicit revised expense funding",
    async () => {
      const id = await page
        .getByLabel("Household", { exact: true })
        .inputValue();
      const path = `/households/${id}`;
      const { accounts } = await api(`${path}/accounts`, "GET", undefined, 200);
      const account = accounts.find(
        (a) => a.name === "Browser transaction cash",
      );
      const { categories } = await api(
        `${path}/categories`,
        "GET",
        undefined,
        200,
      );
      const category = categories.find((c) => c.name === "Browser groceries");
      assert(account && category);
      await page.setViewportSize({ width: 320, height: 740 });
      await navigate("Reserves");
      await page
        .getByRole("button", { name: "Create reserve", exact: true })
        .click();
      const create = page.getByRole("dialog");
      await create
        .getByLabel("Name", { exact: true })
        .fill("Browser utilities");
      await create
        .getByLabel("Account", { exact: true })
        .selectOption(account.id);
      await create.getByRole("button", { name: "Save", exact: true }).click();
      await create.waitFor({ state: "hidden" });
      const { reserves } = await api(`${path}/reserves`, "GET", undefined, 200);
      const reserve = reserves.find((r) => r.name === "Browser utilities");
      assert(reserve);
      await page
        .getByRole("button", { name: "Allocate funds", exact: true })
        .click();
      const allocation = page.getByRole("dialog");
      await allocation.getByLabel("Amount", { exact: true }).fill("12.00");
      await allocation
        .getByRole("button", { name: "Save", exact: true })
        .click();
      await allocation.waitFor({ state: "hidden" });
      await page
        .getByRole("button", { name: "Release funds", exact: true })
        .click();
      const release = page.getByRole("dialog");
      await release.getByLabel("Amount", { exact: true }).fill("2.00");
      await release.getByRole("button", { name: "Save", exact: true }).click();
      await release.waitFor({ state: "hidden" });
      const funded = await api(
        `${path}/reserves/${reserve.id}`,
        "GET",
        undefined,
        200,
      );
      assert.equal(funded.balanceMinor, "1000");
      await axe(page, "320px reserves management");
      await navigate("Transactions");
      await page
        .getByRole("button", { name: "Add transaction", exact: true })
        .click();
      const expense = page.getByRole("dialog");
      await expense.getByLabel(/^Account/).selectOption(account.id);
      await expense.getByLabel(/^Category/).selectOption(category.id);
      await expense.getByLabel("Amount", { exact: true }).fill("15.00");
      await expense.getByText("Optional details", { exact: true }).click();
      await expense
        .getByLabel("Merchant", { exact: true })
        .fill("Browser reserve purchase");
      await expense
        .getByLabel(/^Reserve \(optional\)/)
        .selectOption(reserve.id);
      const reserveAmount = expense.getByLabel(/^Amount from reserve/);
      await reserveAmount.fill("8.00");
      await api(
        `${path}/reserves/${reserve.id}/movements`,
        "POST",
        { type: "release", amountMinor: "600" },
        201,
      );
      const save = expense.getByRole("button", { name: "Save", exact: true });
      async function submitFunded(expected) {
        const pending = page.waitForResponse(
          (response) =>
            response.url() === `${base}/api/v1${path}/transactions` &&
            response.request().method() === "POST",
        );
        await save.click();
        const response = await pending;
        assert.equal(response.status(), expected, await response.text());
        return response.json();
      }
      await submitFunded(409);
      assert.equal(await reserveAmount.inputValue(), "8.00");
      await expense
        .getByRole("button", { name: "Use revised allocation", exact: true })
        .click();
      assert.equal(Number(await reserveAmount.inputValue()), 4);
      await axe(page, "320px revised reserve funding");
      const posted = await submitFunded(201);
      assert.deepEqual(posted.reserveFunding, {
        reserveId: reserve.id,
        amountMinor: "400",
      });
      await expense.waitFor({ state: "hidden" });
      await navigate("Reserves");
      const refreshed = await api(
        `${path}/reserves/${reserve.id}`,
        "GET",
        undefined,
        200,
      );
      assert.equal(refreshed.balanceMinor, "0");
      await page
        .getByRole("button", { name: "Manage Browser utilities", exact: true })
        .click();
      await page
        .getByRole("heading", { name: "Movement history", exact: true })
        .waitFor();
      await page
        .locator(".detail")
        .getByText(/−4\.00\s+RSD/)
        .waitFor();
      await axe(page, "320px reserve movements");
      await screenshot(page, "mobile-reserves");
    },
  );
  await check(
    "monthly budget dialogs and recorded spending at 320px",
    async () => {
      const id = await page
        .getByLabel("Household", { exact: true })
        .inputValue();
      const path = `/households/${id}`;
      const month = "2025-10";
      const account = await api(
        `${path}/accounts`,
        "POST",
        {
          name: "Budget browser cash",
          type: "cash",
          currency: "RSD",
          ownerMemberId: null,
          designation: "personal",
          openingBalanceMinor: "500000",
          openingDate: `${month}-01`,
        },
        201,
      );
      const category = await api(
        `${path}/categories`,
        "POST",
        { name: "Budget browser groceries", type: "expense" },
        201,
      );
      await api(
        `${path}/transactions`,
        "POST",
        {
          type: "expense",
          transactionDate: `${month}-02`,
          accountId: account.id,
          categoryId: category.id,
          currency: "RSD",
          amountMinor: "200000",
        },
        201,
        { "Idempotency-Key": "browser-budget-expense" },
      );
      const fundedAccount = await api(
        `${path}/accounts/${account.id}`,
        "GET",
        undefined,
        200,
      );
      assert.equal(
        BigInt(account.balanceMinor) - BigInt(fundedAccount.balanceMinor),
        200000n,
      );
      await page.setViewportSize({ width: 320, height: 740 });
      await navigate("Budgets");
      const picker = page.getByLabel("Month", { exact: true });
      await page.waitForFunction(() =>
        Boolean(document.querySelector('input[type="month"]')?.value),
      );
      assert.match(await picker.inputValue(), /^\d{4}-\d{2}$/);
      await picker.fill(month);
      const opener = page.getByRole("button", {
        name: "Add budget",
        exact: true,
      });
      await opener.click({ trial: true });
      await opener.focus();
      await opener.press("Enter");
      const dialog = page.getByRole("dialog");
      await page.waitForFunction(
        () => document.activeElement?.matches('[role="dialog"] h2'),
      );
      await dialog.getByLabel(/^Category/).selectOption(category.id);
      await dialog.getByLabel(/^Monthly limit/).fill("10000.00");
      await axe(page, "320px monthly budget dialog");
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await page.getByText(/2,000\.00\s+RSD/).waitFor();
      await page.getByText(/8,000\.00\s+RSD/).waitFor();
      await page
        .getByText(/20(?:\.00)?%/)
        .first()
        .waitFor();
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await axe(page, "320px monthly budget results");
      await screenshot(page, "mobile-budgets");
      await picker.fill("2025-11");
      await page
        .getByText(category.name, { exact: true })
        .waitFor({ state: "hidden" });
      await picker.fill(month);
      await page.getByText(category.name, { exact: true }).waitFor();
      await page.getByRole("button", { name: /^Edit budget/ }).click();
      await dialog.getByLabel(/^Monthly limit/).fill("1000.00");
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await page
        .getByText(/200(?:\.00)?%/)
        .first()
        .waitFor();
      const foreign = await api(
        `${path}/accounts`,
        "POST",
        {
          name: "Historical browser EUR",
          type: "cash",
          currency: "EUR",
          ownerMemberId: null,
          designation: "personal",
          openingBalanceMinor: "10000",
          openingDate: `${month}-01`,
        },
        201,
      );
      const { members } = await api(`${path}/members`, "GET", undefined, 200);
      const actor = members.find((member) => member.role === "owner");
      assert(actor);
      const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
      const legacyId = "verification-browser-budget-missing-fx";
      for (const sql of [
        `INSERT INTO transactions(id,household_id,type,transaction_date,category_id,author_member_id,status,created_at,updated_at) VALUES (${quote(legacyId)},${quote(id)},'expense','${month}-03',${quote(category.id)},${quote(actor.id)},'posted','${month}-03','${month}-03')`,
        `INSERT INTO account_movements(id,household_id,account_id,transaction_id,type,movement_date,amount_minor,currency,created_at) VALUES ('verification-browser-budget-movement',${quote(id)},${quote(foreign.id)},${quote(legacyId)},'transaction','${month}-03',-100,'EUR','${month}-03')`,
      ]) {
        const seeded = await page.request.post(`${base}/_verification/sql`, {
          data: { sql },
        });
        assert.equal(seeded.status(), 200, await seeded.text());
      }
      await picker.fill("2025-11");
      await page.getByRole("progressbar").waitFor({ state: "hidden" });
      await picker.fill(month);
      await page.getByText(/Known spending subtotal/).waitFor();
      assert.equal(await page.getByRole("progressbar").count(), 0);
      await axe(page, "320px incomplete budget");
      await page.getByRole("button", { name: /^Delete budget/ }).click();
      await page
        .getByRole("alertdialog", { name: "Delete this budget?" })
        .getByRole("button", { name: "Delete", exact: true })
        .click();
      await page
        .getByRole("heading", { name: category.name, exact: true, level: 3 })
        .waitFor({ state: "hidden" });
    },
  );
  await check(
    "dashboard and monthly report fixture values, dates and filters",
    async () => {
      const householdId = await page
        .getByLabel("Household", { exact: true })
        .inputValue();
      const path = `/households/${householdId}`;
      const { month } = await api(
        `${path}/reports/monthly`,
        "GET",
        undefined,
        200,
      );
      const account = await api(
        `${path}/accounts`,
        "POST",
        {
          name: "Report browser cash",
          type: "cash",
          currency: "RSD",
          ownerMemberId: null,
          designation: "personal",
          openingBalanceMinor: "90000",
          openingDate: `${month}-01`,
        },
        201,
      );
      const category = await api(
        `${path}/categories`,
        "POST",
        { name: "Report browser category", type: "expense" },
        201,
      );
      const merchant = "Monthly report café";
      await api(
        `${path}/transactions`,
        "POST",
        {
          type: "expense",
          transactionDate: `${month}-02`,
          accountId: account.id,
          categoryId: category.id,
          currency: "RSD",
          amountMinor: "1199",
          merchant,
        },
        201,
        { "Idempotency-Key": "browser-report-expense" },
      );
      const destination = await api(
        `${path}/accounts`,
        "POST",
        {
          name: "Report browser euros",
          type: "cash",
          currency: "EUR",
          ownerMemberId: null,
          designation: "personal",
          openingBalanceMinor: "0",
          openingDate: `${month}-01`,
        },
        201,
      );
      await api(
        `${path}/transactions`,
        "POST",
        {
          type: "transfer",
          transactionDate: `${month}-02`,
          fromAccountId: account.id,
          toAccountId: destination.id,
          debitCurrency: "RSD",
          creditCurrency: "EUR",
          debitAmountMinor: "12000",
          creditAmountMinor: "100",
        },
        201,
        { "Idempotency-Key": "browser-report-transfer" },
      );
      await page.setViewportSize({ width: 320, height: 740 });
      await navigate("Dashboard");
      await page.getByText(merchant, { exact: true }).waitFor();
      const numbers = new Intl.NumberFormat("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
      const money = (minor, currency) =>
        `${BigInt(minor) < 0n ? "−" : ""}${numbers.format(Math.abs(Number(minor)) / 100)} ${currency}`;
      async function assertCashFlow(totals) {
        await page.locator(".flow-grid").waitFor();
        assert.deepEqual(
          await page.locator(".flow-grid strong").allTextContents(),
          [totals.incomeMinor, totals.expenseMinor, totals.netMinor].map(
            (minor) => money(minor, "RSD"),
          ),
        );
      }
      const dashboard = await api(`${path}/dashboard`, "GET", undefined, 200);
      assert.equal(dashboard.month, month);
      await assertCashFlow(dashboard.totals);
      const balances = page.locator(".balance-grid");
      for (const balance of dashboard.balances) {
        const card = balances.locator(":scope > div").filter({
          has: page.getByRole("heading", {
            name: balance.currency,
            exact: true,
          }),
        });
        for (const [label, minor] of [
          ["Available", balance.availableMinor],
          ["Reserved", balance.reservedMinor],
        ]) {
          await card
            .getByText(`${label}: ${money(minor, balance.currency)}`, {
              exact: true,
            })
            .waitFor();
        }
        await card
          .getByText(money(balance.balanceMinor, balance.currency), {
            exact: true,
          })
          .waitFor();
      }
      const activity = page
        .locator(".activity-row")
        .filter({ hasText: merchant });
      await activity.getByText("11.99 RSD", { exact: true }).waitFor();
      for (const [language, locale] of [
        ["en", "en-US"],
        ["ru", "ru-RU"],
        ["sr", "sr-Latn-RS"],
      ]) {
        await page.locator("#app-language").selectOption(language);
        const date = new Intl.DateTimeFormat(locale, {
          dateStyle: "medium",
          timeZone: "UTC",
        }).format(new Date(`${month}-02T00:00:00Z`));
        await activity.getByText(date, { exact: false }).waitFor();
      }
      await page.locator("#app-language").selectOption("en");
      await page
        .getByText(/Report browser cash\s*→\s*Report browser euros/)
        .waitFor();
      await axe(page, "320px populated dashboard");
      await screenshot(page, "dashboard-activity");
      await page.getByRole("link", { name: /view.*transactions/i }).click();
      await page.waitForURL("**/transactions");
      await navigate("Reports");
      const picker = page.getByLabel("Month", { exact: true });
      await page.waitForFunction(() =>
        Boolean(document.querySelector('input[type="month"]')?.value),
      );
      assert.equal(await picker.inputValue(), month);
      const report = await api(
        `${path}/reports/monthly?month=${month}`,
        "GET",
        undefined,
        200,
      );
      await assertCashFlow(report.totals);
      const flow = page.locator(".panel").filter({
        has: page.getByRole("heading", {
          name: "Cash flow by original currency",
          exact: true,
        }),
      });
      for (const item of report.totals.originalCurrencies) {
        const row = flow
          .locator(".summary-row")
          .filter({ hasText: item.currency });
        for (const [label, minor] of [
          ["Income", item.incomeMinor],
          ["Expenses", item.expenseMinor],
          ["Net cash flow", item.netMinor],
        ]) {
          await row
            .getByText(`${label}: ${money(minor, item.currency)}`, {
              exact: true,
            })
            .waitFor();
        }
      }
      const monthEndBalances = page.locator(".panel").filter({
        has: page.getByRole("heading", {
          name: "Balances at month end",
          exact: true,
        }),
      });
      const monthEndText = await monthEndBalances.innerText();
      for (const balance of report.balances) {
        assert.ok(
          monthEndText.includes(
            `Balance: ${money(balance.balanceMinor, balance.currency)}`,
          ),
        );
      }
      const categoryFilter = page.getByLabel("Category", { exact: true });
      await categoryFilter.selectOption(category.id);
      await page.getByRole("button", { name: /apply filters/i }).click();
      const filteredReport = await api(
        `${path}/reports/monthly?month=${month}&categoryId=${category.id}`,
        "GET",
        undefined,
        200,
      );
      assert.equal(filteredReport.matchedTransactionCount, 1);
      await page
        .locator(".breakdown-row")
        .filter({ hasText: category.name })
        .getByText("11.99 RSD", { exact: true })
        .waitFor();
      await assertCashFlow(filteredReport.totals);
      assert.equal(await monthEndBalances.innerText(), monthEndText);
      await page.getByRole("button", { name: /reset filters/i }).click();
      await page.getByText(merchant, { exact: true }).waitFor();
      const filter = page.getByLabel(/^Merchant/);
      await filter.fill("missing merchant 100%_");
      await page.getByRole("button", { name: /apply filters/i }).click();
      await page.getByText(/No transactions match/).waitFor();
      await page.getByRole("button", { name: /reset filters/i }).click();
      await page.getByText(merchant, { exact: true }).waitFor();
      await picker.fill("2000-01");
      await page.getByRole("button", { name: /apply filters/i }).click();
      await page
        .getByText("No transactions in this month.", { exact: true })
        .waitFor();
      await page
        .getByRole("heading", { name: "Cash flow · January 2000", exact: true })
        .waitFor();
      assert.equal(await picker.inputValue(), "2000-01");
      await picker.fill("2025-10");
      await page.getByRole("button", { name: /apply filters/i }).click();
      await page
        .getByText(/incomplete/i)
        .first()
        .waitFor();
      const amountsRemainOnOneLine = await page
        .locator(".breakdown-row > strong")
        .evaluateAll(
          (amounts) =>
            amounts.length > 0 &&
            amounts.every((amount) => {
              const range = document.createRange();
              range.selectNodeContents(amount);
              return (
                new Set(Array.from(range.getClientRects(), ({ top }) => top))
                  .size === 1
              );
            }),
        );
      assert.ok(
        amountsRemainOnOneLine,
        "breakdown amounts should stay legible on one line",
      );
      await axe(page, "320px incomplete monthly report");
      await screenshot(page, "monthly-report-incomplete");
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    },
  );
  await check(
    "mobile import correction, photo retry and saved receipt attachment",
    async () => {
      await page.setViewportSize({ width: 320, height: 740 });
      const householdId = await page
        .getByLabel("Household", { exact: true })
        .inputValue();
      const path = `/households/${householdId}`;
      const account = await api(
        `${path}/accounts`,
        "POST",
        {
          name: "Browser import card",
          type: "card",
          currency: "RSD",
          ownerMemberId: null,
          designation: "personal",
          openingBalanceMinor: "50000",
          openingDate: "2026-01-01",
          bankName: "Fixture Bank",
          cardLastFour: "4321",
        },
        201,
      );
      const category = await api(
        `${path}/categories`,
        "POST",
        {
          name: "Browser import category",
          type: "expense",
        },
        201,
      );
      await page.goto(`${base}/transactions`);
      await page.locator("#household-selector").selectOption(householdId);
      await page
        .getByRole("link", { name: "Import transaction", exact: true })
        .click();
      await page
        .getByRole("heading", { name: "Import transactions", level: 1 })
        .waitFor();
      await page.waitForFunction(
        () => document.title === "Import transactions | Family Finance",
      );
      const preview = page.getByRole("button", {
        name: "Preview and save",
        exact: true,
      });
      const sms = page.getByLabel("Bank SMS", { exact: true });
      await sms.fill("fixture-provider-failure browser");
      await preview.click();
      await page
        .getByRole("alert")
        .filter({ hasText: /recognition|try again/i })
        .waitFor();
      await page
        .getByRole("link", { name: "Enter manually", exact: true })
        .waitFor();
      const retried = page.waitForResponse((response) =>
        response.url().endsWith(`${path}/imports/preview`),
      );
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      assert.equal((await retried).status(), 502);
      await sms.fill(
        "fixture-import-bank fixture-unknown-currency browser SMS",
      );
      await preview.click();
      await page
        .getByRole("heading", { name: "Review draft", exact: true })
        .waitFor();
      const review = page.locator(".review");
      await review.getByText("Some essential details are missing").waitFor();
      await review
        .locator('select[formcontrolname="accountId"]')
        .selectOption(account.id);
      await review
        .locator('select[formcontrolname="categoryId"]')
        .selectOption(category.id);
      const keepSeparate = review.getByRole("radio", {
        name: /^(Keep separate|Post a new transaction)$/,
      });
      const possibleDuplicate = await keepSeparate.isVisible();
      if (possibleDuplicate) await keepSeparate.check();
      await axe(page, "320px import review");
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      const confirmed = page.waitForResponse(
        (response) =>
          response.url().includes(`${path}/imports/`) &&
          response.url().endsWith("/confirm"),
      );
      await review
        .getByRole("button", {
          name: possibleDuplicate
            ? "Post as separate transaction"
            : "Confirm transaction",
          exact: true,
        })
        .click();
      assert.equal((await confirmed).status(), 200);
      const { transactionId } = await (await confirmed).json();
      assert.ok(transactionId);
      const afterPost = await api(
        `${path}/accounts/${account.id}`,
        "GET",
        undefined,
        200,
      );
      assert.equal(afterPost.balanceMinor, "37500");
      await review
        .getByText("This import has already been confirmed.", { exact: true })
        .waitFor();

      await page
        .locator('select[formcontrolname="sourceType"]')
        .selectOption("receipt");
      const cameraInput = page.locator('input[type="file"][capture]');
      assert.equal(await cameraInput.getAttribute("capture"), "environment");
      const fileInput = page.locator('input[type="file"]:not([capture])');
      const receiptFile = {
        name: "receipt.webp",
        mimeType: "image/webp",
        buffer: Buffer.from(
          "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoCAAIAAUAmJaQAA3AA/vz0AAA=",
          "base64",
        ),
      };
      await cameraInput.setInputFiles(receiptFile);
      const previewEndpoint = `${base}/api/v1${path}/imports/preview`;
      await page.route(
        previewEndpoint,
        (route) =>
          route.fulfill({
            status: 422,
            json: { error: { code: "EXTRACTION_UNREADABLE" } },
          }),
        { times: 1 },
      );
      const unreadable = page.waitForResponse(
        (response) => response.url() === previewEndpoint,
      );
      await preview.click();
      assert.equal((await unreadable).status(), 422);
      await page
        .getByRole("alert")
        .filter({ hasText: "The source could not be read" })
        .waitFor();
      await page
        .getByRole("link", { name: "Enter manually", exact: true })
        .waitFor();
      await page.getByRole("button", { name: "Retry", exact: true }).waitFor();
      await fileInput.setInputFiles({
        ...receiptFile,
        name: "replacement.webp",
      });
      const receiptPreview = page.waitForResponse((response) =>
        response.url().endsWith(`${path}/imports/preview`),
      );
      await preview.click();
      assert.equal((await receiptPreview).status(), 200);
      const receipt = await (await receiptPreview).json();
      assert.ok(
        receipt.possibleDuplicates.some((match) => match.id === transactionId),
      );
      await page
        .getByRole("heading", { name: "Review draft", exact: true })
        .waitFor();
      await review.getByText("Possible duplicates", { exact: true }).waitFor();
      await page.reload();
      await page.locator("#household-selector").selectOption(householdId);
      const reopened = page.waitForResponse((response) =>
        response.url().endsWith(`${path}/imports/${receipt.id}`),
      );
      await page
        .locator(".draft-row")
        .filter({ hasText: receipt.createdAt })
        .getByRole("button", { name: "Review", exact: true })
        .click();
      assert.equal((await reopened).status(), 200);
      await review.getByText("Possible duplicates", { exact: true }).waitFor();
      await review
        .getByRole("radio", { name: "Attach to an existing expense" })
        .check();
      await review
        .locator('select[formcontrolname="existingExpenseId"]')
        .selectOption(transactionId);
      const firstLine = review.getByRole("group", { name: "Item 1", exact: true });
      const firstName = firstLine.getByRole("textbox", { name: "Name", exact: true });
      assert.equal(await firstName.inputValue(), "Synthetic receipt item");
      const editedLines = [
        {
          name: "Edited receipt item",
          quantity: "1.25",
          unitPriceMinor: "9600",
          amountMinor: "12000",
        },
        {
          name: "Additional receipt item",
          quantity: "1",
          unitPriceMinor: "500",
          amountMinor: "500",
        },
      ];
      await firstName.fill(editedLines[0].name);
      await firstLine
        .getByRole("textbox", { name: "Quantity", exact: true })
        .fill("1.25");
      await firstLine
        .getByRole("textbox", { name: "Unit price", exact: true })
        .fill("96.00");
      await firstLine
        .getByRole("textbox", { name: "Line total", exact: true })
        .fill("120.00");
      await review.getByRole("button", { name: "Add item", exact: true }).click();
      const secondLine = review.getByRole("group", { name: "Item 2", exact: true });
      await secondLine
        .getByRole("textbox", { name: "Name", exact: true })
        .fill(editedLines[1].name);
      await secondLine
        .getByRole("textbox", { name: "Quantity", exact: true })
        .fill("1");
      await secondLine
        .getByRole("textbox", { name: "Unit price", exact: true })
        .fill("5.00");
      await secondLine
        .getByRole("textbox", { name: "Line total", exact: true })
        .fill("5.00");
      await axe(page, "320px receipt attachment and line editor");
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await screenshot(page, "import-receipt-320");
      await page.setViewportSize({ width: 1440, height: 900 });
      await screenshot(page, "import-receipt-desktop");
      await page.setViewportSize({ width: 320, height: 740 });
      const attached = page.waitForResponse(
        (response) =>
          response.url().includes(`${path}/imports/`) &&
          response.url().endsWith("/confirm"),
      );
      await page
        .getByRole("button", { name: "Attach receipt", exact: true })
        .click();
      const attachment = await attached;
      assert.equal(attachment.status(), 200);
      assert.deepEqual(attachment.request().postDataJSON().items, editedLines);
      assert.equal((await attachment.json()).transactionId, transactionId);
      const attachedLines = await page.request.post(`${base}/_verification/sql`, {
        data: {
          sql: `SELECT name, quantity, CAST(unit_price_minor AS TEXT) AS unitPriceMinor,
                  CAST(line_total_minor AS TEXT) AS amountMinor FROM receipt_items
                WHERE transaction_id = '${transactionId.replaceAll("'", "''")}' ORDER BY name DESC`,
        },
      });
      assert.equal(attachedLines.status(), 200);
      assert.deepEqual((await attachedLines.json()).results, editedLines);
      const afterAttach = await api(
        `${path}/accounts/${account.id}`,
        "GET",
        undefined,
        200,
      );
      assert.equal(afterAttach.balanceMinor, afterPost.balanceMinor);
      await page.locator("#app-language").selectOption("ru");
      await page
        .getByRole("heading", { name: "Импорт операций", level: 1 })
        .waitFor();
      await page.locator("#app-language").selectOption("sr");
      await page
        .getByRole("heading", { name: "Uvoz transakcija", level: 1 })
        .waitFor();
    },
  );
  await verifyAccountsAndReserves();
  assert.deepEqual(pageErrors, [], "browser page errors");
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify(
      {
        checks,
        axe: "Zero WCAG A/AA violations in the scanned route, chooser, form and detail states",
        pageErrors,
        fixture: "actual local Worker/D1 with native synthetic accounts",
        sessions:
          "independent authenticated Chromium contexts saw one saved transaction",
      },
      null,
      2,
    ),
  );
  console.log(
    `Navigation verification passed (${checks.length} groups).`,
    "Verified two isolated authenticated Chromium contexts.",
    `Artifacts: ${artifacts}`,
  );
}
for (const [name, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
])
  process.once(name, () => {
    void stop().finally(() => process.exit(code));
  });
try {
  await run();
} catch (error) {
  console.error(error.stack ?? error);
  console.error(logs);
  process.exitCode = 1;
} finally {
  await stop();
}
