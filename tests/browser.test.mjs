import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { chromium } from "playwright-core";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const types = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm",
};

test("browser loads the Wasm, updates charts, validates values, and resets", async () => {
  const server = createServer(async (req, res) => {
    try {
      const name = new URL(req.url, "http://localhost").pathname;
      const file = path.resolve(dist, "." + (name === "/" ? "/index.html" : name));
      if (!file.startsWith(dist)) { res.writeHead(403).end(); return; }
      const body = await readFile(file);
      res.writeHead(200, { "Content-Type": types[path.extname(file)] ?? "application/octet-stream" }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.locator("#status[data-ready=true]").waitFor();
    const response = page.locator("#response-plot .series-response");
    async function showParameters(group) {
      const button = page.locator(`[data-parameter-tab="${group}"]`);
      if (await button.getAttribute("aria-pressed") !== "true") await button.click();
    }
    async function assertDesktopFits() {
      const fit = await page.evaluate(() => {
        const sidebar = document.querySelector(".sidebar");
        const results = document.querySelector(".results");
        return {
          page: document.documentElement.scrollHeight <= innerHeight + 1,
          sidebar: sidebar.scrollHeight <= sidebar.clientHeight + 1,
          charts: results.getBoundingClientRect().bottom <= innerHeight,
          footer: document.querySelector("footer").getBoundingClientRect().bottom <= innerHeight,
          readablePlots: [...document.querySelectorAll(".chart-stage svg")]
            .filter(svg => svg.getBoundingClientRect().width > 0)
            .every(svg => svg.getBoundingClientRect().height >= 140),
        };
      });
      if (!Object.values(fit).every(Boolean)) {
        const heights = await page.evaluate(() => [...document.querySelectorAll(".results, .results > *, .chart-stage svg")]
          .filter(node => node.getBoundingClientRect().width > 0)
          .map(node => [node.id || node.className, Math.round(node.getBoundingClientRect().height)]));
        if (process.env.PLAYGROUND_SCREENSHOTS) {
          await page.screenshot({ path: path.join(process.env.PLAYGROUND_SCREENSHOTS, "layout-failure.png") });
        }
        assert.fail(JSON.stringify({ fit, heights }));
      }
    }
    await assertDesktopFits();
    const initial = await response.getAttribute("d");
    assert.ok(initial && initial.length > 100);
    const initialRmse = await page.locator("#tracking-rmse").textContent();
    const screenshotDir = process.env.PLAYGROUND_SCREENSHOTS;
    if (screenshotDir) {
      await mkdir(screenshotDir, { recursive: true });
      await page.locator("#theme").selectOption("light");
      await page.screenshot({ path: path.join(screenshotDir, "desktop-light.png"), fullPage: true });
      await page.locator("#theme").selectOption("system");
    }
    assert.ok(!(await page.locator("#parameters-toggle").isVisible()));
    assert.ok((await page.locator("#kp").locator("..").locator("input[type=range]").getAttribute("style")).includes("--range-progress"));
    await page.setViewportSize({ width: 1600, height: 900 });
    const wideResponse = await page.locator("#response-plot").boundingBox();
    const wideCommand = await page.locator("#command-plot").boundingBox();
    if (screenshotDir) {
      await page.locator("#theme").selectOption("light");
      await page.screenshot({ path: path.join(screenshotDir, "wide-light.png"), fullPage: true });
      await page.locator("#theme").selectOption("system");
    }
    assert.ok(wideCommand.x > wideResponse.x, "wide charts should be side-by-side");
    await assertDesktopFits();
    await page.setViewportSize({ width: 1280, height: 720 });
    for (const pane of ["controller", "reference", "plant", "feedforward", "limits"]) {
      await showParameters(pane);
      await assertDesktopFits();
    }
    await showParameters("controller");
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator("#pin-run").click();
    assert.ok(await page.locator("#pinned-details").isVisible());
    assert.equal(await page.locator("#response-plot .series-pinned").count(), 1);
    assert.equal(await page.locator("#command-plot .series-pinned").count(), 1);
    assert.ok((await page.locator("#pinned-metrics").textContent()).includes("Pinned RMSE " + initialRmse));
    await page.locator("#sample-time").press("End");
    const pinnedOutput = await page.locator("#sample-pinned-output").textContent();
    assert.equal(pinnedOutput, await page.locator("#sample-output").textContent());
    await showParameters("controller");
    await page.locator("#kp").fill("0");
    await showParameters("controller");
    await page.locator("#ki").fill("0");
    await showParameters("controller");
    await page.locator("#kd").fill("0");
    assert.equal(await page.locator("#sample-output").textContent(), "0.000");
    assert.equal(await page.locator("#sample-pinned-output").textContent(), pinnedOutput);
    assert.equal(await page.locator("#tracking-rmse").textContent(), "1.000");
    assert.ok((await page.locator("#pinned-metrics").textContent()).includes("RMSE Δ"));
    assert.equal(await page.locator("#comparison-warning").isVisible(), false);
    await showParameters("reference");
    await page.locator("#target").fill("2");
    assert.ok(await page.locator("#comparison-warning").isVisible());
    assert.ok(!(await page.locator("#pinned-metrics").textContent()).includes("RMSE Δ"));
    assert.ok(await page.locator("#pinned-reference-legend").isVisible());
    assert.equal(await page.locator("#response-plot .series-pinned-reference").count(), 1);
    assert.equal(await page.locator("#response-plot .point-pinned").getAttribute("cx"),
      await page.locator("#response-plot .point-response").getAttribute("cx"));
    await page.locator("#pin-run").click();
    assert.equal(await page.locator("#sample-pinned-output").textContent(), "0.000");
    assert.equal(await page.locator("#comparison-warning").isVisible(), false);
    await showParameters("plant");
    await page.locator("#plant_gain").fill("0");
    assert.ok(await page.locator("#pin-run").isDisabled());
    await showParameters("plant");
    await page.locator("#plant_gain").fill("1");
    await page.locator("#clear-run").click();
    assert.ok(!(await page.locator("#pinned-details").isVisible()));
    assert.equal(await page.locator("#response-plot .series-pinned").count(), 0);
    await page.locator("#pin-run").click();
    await page.locator("#reset").click();
    assert.ok(!(await page.locator("#pinned-details").isVisible()));
    assert.equal(await response.getAttribute("d"), initial);

    await showParameters("controller");
    await page.locator("#kp").fill("0");
    await showParameters("controller");
    await page.locator("#ki").fill("0");
    await showParameters("controller");
    await page.locator("#kd").fill("0");
    assert.equal(await page.locator("#final-error").textContent(), "1.000");
    assert.notEqual(await response.getAttribute("d"), initial);
    await showParameters("plant");
    await page.locator("#plant_tau").fill("0");
    assert.ok(await page.locator("#error").isVisible());
    await page.locator("#reset").click();
    assert.equal(await response.getAttribute("d"), initial);
    assert.equal(await page.locator("#error").isVisible(), false);
    await showParameters("plant");
    assert.ok(await page.locator("#plant_tau").isVisible());
    await showParameters("plant");
    assert.ok(!(await page.locator("#plant_omega").isVisible()));
    await showParameters("plant");
    await page.locator("#plant_model").selectOption("second-order");
    await showParameters("plant");
    assert.ok(!(await page.locator("#plant_tau").isVisible()));
    await showParameters("plant");
    assert.ok(await page.locator("#plant_omega").isVisible());
    await showParameters("plant");
    assert.ok(await page.locator("#plant_damping").isVisible());
    assert.ok((await page.locator("#model-equation").textContent()).includes("ζ"));
    const second = await response.getAttribute("d");
    assert.notEqual(second, initial);
    await showParameters("plant");
    await page.locator("#plant_damping").fill("1");
    assert.notEqual(await response.getAttribute("d"), second);
    await showParameters("plant");
    await page.locator("#plant_damping").fill("-0.1");
    assert.ok(await page.locator("#error").isVisible());
    await showParameters("plant");
    await page.locator("#plant_model").selectOption("first-order");
    assert.equal(await page.locator("#error").isVisible(), false);
    assert.equal(await response.getAttribute("d"), initial);
    await page.locator("#reset").click();
    assert.equal(await page.locator("#plant_model").inputValue(), "first-order");
    assert.equal(await page.locator("#plant_damping").inputValue(), "0.3");
    assert.equal(await page.locator('[data-preset="pid"]').getAttribute("aria-pressed"), "true");
    await showParameters("reference");
    assert.ok(!(await page.locator("#max_velocity").isVisible()));
    assert.ok(!(await page.locator("#motion-plots").isVisible()));
    await showParameters("reference");
    await page.locator("#reference_mode").selectOption("profile");
    await showParameters("reference");
    assert.ok(await page.locator("#max_velocity").isVisible());
    await showParameters("reference");
    assert.ok(await page.locator("#max_acceleration").isVisible());
    await page.locator('[data-chart-tab="profile"]').click();
    assert.ok(await page.locator("#motion-plots").isVisible());
    assert.ok(await page.locator("#velocity-plot").isVisible());
    await assertDesktopFits();
    await page.locator('[data-chart-tab="response"]').click();
    assert.equal(await page.locator("#response-title").textContent(), "Profile tracking");
    assert.equal(await page.locator("#response-plot .series-goal").count(), 1);
    assert.equal(await page.locator("#velocity-plot .series-velocity").count(), 1);
    assert.equal(await page.locator("#acceleration-plot .series-acceleration").count(), 1);
    assert.notEqual(await response.getAttribute("d"), initial);
    await page.locator("#sample-time").press("Home");
    assert.ok(Number(await page.locator("#sample-reference").textContent()) < 1);
    assert.ok(Number(await page.locator("#sample-velocity").textContent()) > 0);
    const noFF = await response.getAttribute("d");
    const noFFError = Number(await page.locator("#tracking-rmse").textContent());
    assert.ok(!(await page.locator("#ff-legend").isVisible()));
    await showParameters("feedforward");
    await page.locator("#feedforward_enabled").check();
    assert.ok(await page.locator("#ff-legend").isVisible());
    assert.equal(await page.locator("#command-plot .series-feedforward").count(), 1);
    assert.ok(await page.locator("#ff-sample").isVisible());
    assert.ok(Number(await page.locator("#sample-ff").textContent()) > 0);
    assert.notEqual(await response.getAttribute("d"), noFF);
    assert.ok(Number(await page.locator("#tracking-rmse").textContent()) < noFFError);
    await showParameters("plant");
    await page.locator("#plant_model").selectOption("second-order");
    assert.ok((await page.locator("#ff-equation").textContent()).includes("ω̂ₙ"));
    await showParameters("plant");
    await page.locator("#plant_model").selectOption("first-order");
    await showParameters("feedforward");
    await page.locator("#feedforward_enabled").uncheck();
    assert.equal(await response.getAttribute("d"), noFF);
    assert.equal(await page.locator("#command-plot .series-feedforward").count(), 0);
    await showParameters("reference");
    await page.locator("#max_velocity").fill("0");
    assert.ok(await page.locator("#error").isVisible());
    await showParameters("reference");
    await page.locator("#reference_mode").selectOption("step");
    assert.equal(await page.locator("#error").isVisible(), false);
    assert.equal(await response.getAttribute("d"), initial);
    assert.ok(!(await page.locator("#motion-plots").isVisible()));
    assert.ok(!(await page.locator("#slew-plot-panel").isVisible()));
    await showParameters("limits");
    await page.locator("#output_slew_enabled").check();
    await page.locator('[data-chart-tab="rate"]').click();
    assert.ok(await page.locator("#slew-plot-panel").isVisible());
    await assertDesktopFits();
    await showParameters("limits");
    assert.ok(await page.locator("#rise_rate").isVisible());
    await showParameters("limits");
    assert.ok(await page.locator("#fall_rate").isVisible());
    assert.equal(await page.locator("#slew-plot .series-bound").count(), 2);
    await page.locator("#sample-time").press("Home");
    assert.equal(await page.locator("#sample-slew").textContent(), "1.000");
    assert.equal(await page.locator("#sample-command").textContent(), "0.020");
    await showParameters("limits");
    await page.locator("#rise_rate").fill("0.5");
    assert.equal(await page.locator("#sample-slew").textContent(), "0.500");
    await showParameters("reference");
    await page.locator("#target").fill("-1");
    assert.equal(await page.locator("#sample-slew").textContent(), "-2.000");
    await showParameters("limits");
    await page.locator("#fall_rate").fill("-1");
    assert.ok(await page.locator("#error").isVisible());
    await showParameters("limits");
    await page.locator("#output_slew_enabled").uncheck();
    assert.equal(await page.locator("#error").isVisible(), false);
    assert.ok(!(await page.locator("#slew-plot-panel").isVisible()));
    assert.ok(!(await page.locator("#slew-sample").isVisible()));
    await page.locator("#reset").click();
    await showParameters("plant");
    await page.locator("#plant_gain").fill("0.5");
    await showParameters("controller");
    await page.locator("#kp").fill("0");
    await showParameters("controller");
    await page.locator("#ki").fill("0");
    await showParameters("controller");
    await page.locator("#kd").fill("0");
    await showParameters("feedforward");
    assert.ok(!(await page.locator("#separate_ff_model").isVisible()));
    await showParameters("feedforward");
    await page.locator("#feedforward_enabled").check();
    await showParameters("feedforward");
    assert.ok(await page.locator("#separate_ff_model").isVisible());
    assert.equal(await page.locator("#final-error").textContent(), "0.000");
    await showParameters("feedforward");
    await page.locator("#separate_ff_model").check();
    await showParameters("feedforward");
    assert.ok(await page.locator("#ff_gain").isVisible());
    await showParameters("feedforward");
    assert.ok(!(await page.locator("#ff_tau").isVisible()));
    assert.equal(await page.locator("#final-error").textContent(), "0.500");
    await showParameters("feedforward");
    await page.locator("#ff_gain").fill("0.5");
    assert.equal(await page.locator("#final-error").textContent(), "0.000");
    await showParameters("feedforward");
    await page.locator("#ff_gain").fill("0");
    assert.ok(await page.locator("#error").isVisible());
    await showParameters("feedforward");
    await page.locator("#separate_ff_model").uncheck();
    assert.equal(await page.locator("#error").isVisible(), false);
    await page.locator("#reset").click();
    await showParameters("reference");
    await page.locator("#reference_mode").selectOption("profile");
    await showParameters("feedforward");
    await page.locator("#feedforward_enabled").check();
    await showParameters("feedforward");
    await page.locator("#separate_ff_model").check();
    await showParameters("feedforward");
    assert.ok(await page.locator("#ff_tau").isVisible());
    await showParameters("feedforward");
    assert.ok(!(await page.locator("#ff_omega").isVisible()));
    await showParameters("plant");
    await page.locator("#plant_model").selectOption("second-order");
    await showParameters("feedforward");
    assert.ok(!(await page.locator("#ff_tau").isVisible()));
    await showParameters("feedforward");
    assert.ok(await page.locator("#ff_omega").isVisible());
    await showParameters("feedforward");
    assert.ok(await page.locator("#ff_damping").isVisible());
    await showParameters("feedforward");
    await page.locator("#ff_omega").fill("0");
    assert.ok(await page.locator("#error").isVisible());
    await showParameters("feedforward");
    await page.locator("#feedforward_enabled").uncheck();
    assert.equal(await page.locator("#error").isVisible(), false);
    await showParameters("feedforward");
    assert.ok(!(await page.locator("#ff-model-settings").isVisible()));
    await page.locator("#reset").click();
    assert.equal(await page.locator("#plant_gain").inputValue(), "1");
    assert.equal(await page.locator("#ff_gain").inputValue(), "1");
    assert.equal(await page.locator("#rise_rate").inputValue(), "1");
    assert.equal(await page.locator("#fall_rate").inputValue(), "2");
    assert.equal(await page.locator("#max_velocity").inputValue(), "1");
    await showParameters("controller");
    await page.locator('[data-preset="p"]').click();
    assert.equal(await page.locator("#ki").inputValue(), "0");
    assert.equal(await page.locator("#kd").inputValue(), "0");
    assert.equal(await page.locator('[data-preset="p"]').getAttribute("aria-pressed"), "true");
    await page.locator("#sample-time").press("End");
    assert.equal(await page.locator("#sample-label").textContent(), "10.00 s");
    await page.locator("#sample-time").press("Home");
    await page.locator("#sample-time").press("ArrowRight");
    assert.equal(await page.locator("#sample-label").textContent(), "0.02 s");
    assert.equal(await page.locator("#sample-reference").textContent(), "1.000");
    assert.equal(await page.locator("#response-plot .cursor-line").count(), 1);
    assert.equal(await page.locator("#command-plot .cursor-line").count(), 1);
    await page.locator("#response-plot").hover({ position: { x: 70, y: 80 } });
    assert.notEqual(await page.locator("#sample-label").textContent(), "0.02 s");
    await page.locator("#theme").selectOption("dark");
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
    await page.reload();
    await page.locator("#status[data-ready=true]").waitFor();
    assert.equal(await page.locator("#theme").inputValue(), "dark");
    await page.locator("#theme").selectOption("light");
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    await page.locator("#theme").selectOption("system");
    assert.equal(await page.locator("html").getAttribute("data-theme"), null);
    await showParameters("plant");
    await page.locator("#plant_model").selectOption("second-order");
    await showParameters("reference");
    await page.locator("#reference_mode").selectOption("profile");
    await showParameters("feedforward");
    await page.locator("#feedforward_enabled").check();
    await showParameters("limits");
    await page.locator("#output_slew_enabled").check();
    await showParameters("feedforward");
    await page.locator("#separate_ff_model").check();
    await page.locator("#pin-run").click();
    await page.locator("#pinned-details summary").click();
    assert.ok(await page.locator("#pinned-settings").isVisible());
    await page.locator("#pinned-details summary").click();
    await page.setViewportSize({ width: 1280, height: 720 });
    for (const pane of ["controller", "reference", "plant", "feedforward", "limits"]) {
      await showParameters(pane);
      await assertDesktopFits();
    }
    for (const view of ["profile", "rate", "response"]) {
      await page.locator(`[data-chart-tab="${view}"]`).click();
      await assertDesktopFits();
      if (screenshotDir && view === "profile") {
        await page.screenshot({ path: path.join(screenshotDir, "desktop-profile.png") });
      }
    }
    await showParameters("controller");
    await page.setViewportSize({ width: 1280, height: 900 });
    if (screenshotDir) {
      await page.locator("#theme").selectOption("dark");
      await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector(".sidebar").scrollTop = 0; });
      await page.screenshot({ path: path.join(screenshotDir, "desktop-dark-comparison.png"), fullPage: true });
      await page.locator("#theme").selectOption("system");
    }
    for (const width of [1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "overflow at " + width);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.locator("#status[data-ready=true]").waitFor();
    const toggle = page.locator("#parameters-toggle");
    assert.ok(await toggle.isVisible());
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    assert.ok(!(await page.locator("#settings").isVisible()));
    const chartBox = await page.locator("#response-plot").boundingBox();
    assert.ok(chartBox.y < 844, "response graph should appear in the first mobile viewport");
    if (screenshotDir) {
      await page.locator("#theme").selectOption("light");
      await page.screenshot({ path: path.join(screenshotDir, "mobile-light.png"), fullPage: true });
      await page.locator("#theme").selectOption("system");
    }
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    await showParameters("controller");
    await page.locator("#kp").fill("0");
    await showParameters("controller");
    assert.ok(await page.locator("#kp").isVisible());
    assert.ok(await page.locator("#settings").isVisible());
    await toggle.click();
    assert.ok(!(await page.locator("#settings").isVisible()));
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    await page.locator("#reset").click();
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
