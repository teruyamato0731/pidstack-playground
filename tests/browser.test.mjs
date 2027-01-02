import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { chromium } from "playwright-core";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const types = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml",
};

test("browser loads the Wasm, updates charts, validates values, and resets", async () => {
  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, "http://localhost").pathname;
      const name = pathname.startsWith("/pidstack-playground/") ? pathname.slice("/pidstack-playground".length) : pathname;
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
    await page.locator("#status[data-ready=true]").waitFor({ state: "attached" });
    assert.ok(!(await page.locator(".runtime").isVisible()));
    for (const name of ["controller", "reference", "plant", "feedforward", "limits"]) {
      assert.ok(await page.locator("#pane-" + name).isVisible());
    }
    const icon = page.locator('link[rel="icon"]');
    assert.equal(await icon.getAttribute("href"), "./favicon.svg");
    const iconResponse = await page.request.get(new URL("./favicon.svg", page.url()).href);
    assert.ok(iconResponse.ok());
    assert.match(await iconResponse.text(), /<svg[\s>]/);
    const response = page.locator("#response-plot .series-response");
    async function assertDesktopFits(allowSidebarScroll = false) {
      const fit = await page.evaluate(allowSidebarScroll => {
        const sidebar = document.querySelector(".sidebar");
        const results = document.querySelector(".results");
        const activeGroups = [...document.querySelectorAll(".chart-stage > *")].filter(node => !node.hidden);
        const minHeight = activeGroups.length === 3 ? (innerHeight < 820 ? 90 : 140) : 140;
        return {
          page: document.documentElement.scrollHeight <= innerHeight + 1,
          sidebar: allowSidebarScroll || sidebar.scrollHeight <= sidebar.clientHeight + 1,
          charts: results.getBoundingClientRect().bottom <= innerHeight,
          footer: document.querySelector("footer").getBoundingClientRect().bottom <= innerHeight,
          readablePlots: [...document.querySelectorAll(".chart-stage svg")]
            .filter(svg => svg.getBoundingClientRect().width > 0)
            .every(svg => svg.getBoundingClientRect().height >= minHeight),
        };
      }, allowSidebarScroll);
      if (!Object.values(fit).every(Boolean)) {
        const heights = await page.evaluate(() => [...document.querySelectorAll(".sidebar, .sidebar fieldset, .sidebar .control, .results, .results > *, .chart-stage svg")]
          .filter(node => node.getBoundingClientRect().width > 0)
          .map(node => [node.id || node.className, Math.round(node.getBoundingClientRect().height), node.scrollHeight, node.clientHeight]));
        if (process.env.PLAYGROUND_SCREENSHOTS) {
          await page.screenshot({ path: path.join(process.env.PLAYGROUND_SCREENSHOTS, "layout-failure.png") });
        }
        assert.fail(JSON.stringify({ fit, heights }));
      }
    }
    async function assertReadableParameters(minLabelSize) {
      const sizes = await page.evaluate(() => ({
        label: parseFloat(getComputedStyle(document.querySelector('label[for="kp"]')).fontSize),
        input: parseFloat(getComputedStyle(document.querySelector("#kp")).fontSize),
        select: parseFloat(getComputedStyle(document.querySelector("#plant_model")).fontSize),
        check: parseFloat(getComputedStyle(document.querySelector("#pane-feedforward .check")).fontSize),
        legend: parseFloat(getComputedStyle(document.querySelector("#pane-controller legend")).fontSize),
      }));
      assert.ok(Object.values(sizes).every(size => size >= minLabelSize), JSON.stringify(sizes));
    }
    await assertDesktopFits();
    await assertReadableParameters(14);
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
    // The form changes only the setpoint weights, not feedback gains or the scenario.
    assert.equal(await page.locator("#pid_form").inputValue(), "pi-d");
    assert.equal(await page.locator("#beta").inputValue(), "1");
    assert.equal(await page.locator("#gamma").inputValue(), "0");
    await page.locator("#output_limit").fill("4");
    await page.locator("#show-terms").check();
    await page.locator("#sample-time").press("Home");
    await page.locator("#pid_form").selectOption("pid");
    assert.equal(await page.locator("#sample-p").textContent(), "2.000");
    assert.ok(Number(await page.locator("#sample-d").textContent()) > 1);
    await page.locator("#pin-run").click();
    await page.locator("#pid_form").selectOption("pi-d");
    assert.equal(await page.locator("#sample-p").textContent(), "2.000");
    assert.equal(await page.locator("#sample-d").textContent(), "0.000");
    await page.locator("#split-run").click();
    assert.match(await page.locator("#pinned-metrics").textContent(), /Form: PID → PI-D/);
    assert.equal(await page.locator(".response-panel .pinned-run .run-label").textContent(), "Pinned · PID");
    assert.equal(await page.locator(".response-panel .current-run .run-label").textContent(), "Current · PI-D");
    assert.ok(!(await page.locator("#comparison-warning").isVisible()));
    await assertDesktopFits();
    if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "setpoint-weights.png") });
    await page.locator("#pid_form").selectOption("i-pd");
    assert.equal(await page.locator("#sample-p").textContent(), "0.000");
    assert.equal(await page.locator("#sample-d").textContent(), "0.000");
    assert.equal(await page.locator("#sample-i").textContent(), "0.020");
    await page.locator("#pid_form").selectOption("id-p");
    assert.equal(await page.locator("#beta").inputValue(), "0");
    assert.equal(await page.locator("#gamma").inputValue(), "1");
    await page.locator("#beta").fill("0.4");
    await page.locator("#gamma").fill("0.6");
    assert.equal(await page.locator("#pid_form").inputValue(), "custom");
    assert.equal(await page.locator("#sample-p").textContent(), "0.800");
    assert.equal(await page.locator("#kp").inputValue(), "2");
    assert.equal(await page.locator("#ki").inputValue(), "1");
    assert.equal(await page.locator("#kd").inputValue(), "0.1");
    await page.locator("#gamma").fill("1.1");
    assert.ok(await page.locator("#error").isVisible());
    await page.locator("#pid_form").selectOption("pi-d");
    assert.ok(!(await page.locator("#error").isVisible()));
    await page.locator("#show-terms").uncheck();
    await page.locator("#reset").click();
    assert.equal(await response.getAttribute("d"), initial);
    assert.equal(await page.locator("#pid_form").inputValue(), "pi-d");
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
    await assertDesktopFits();
    await assertReadableParameters(13.5);
    if (screenshotDir) {
      await page.locator("#theme").selectOption("light");
      await page.screenshot({ path: path.join(screenshotDir, "laptop-light.png") });
      await page.locator("#theme").selectOption("system");
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator("#windup-demo").click();
    assert.equal(await page.locator("#reference_mode").inputValue(), "return");
    assert.equal(await page.locator("#anti_windup").inputValue(), "partial");
    assert.equal(await page.locator("#sample-label").textContent(), "5.00 s");
    assert.equal(await page.locator("#sample-reference").textContent(), "0.000");
    assert.equal(await page.locator("#sample-pinned-command").textContent(), "1.000");
    assert.ok(Number(await page.locator("#sample-command").textContent()) < 0);
    assert.equal(await page.locator("#overshoot").textContent(), "—");
    assert.ok(!(await page.locator("#comparison-warning").isVisible()));
    assert.match(await page.locator("#pinned-metrics").textContent(), /AW: off → partial integration/);
    await page.locator("#sample-time").press("End");
    assert.ok(Math.abs(Number(await page.locator("#sample-output").textContent())) < 0.05);
    assert.ok(Math.abs(Number(await page.locator("#sample-pinned-output").textContent())) > 0.2);
    assert.equal(Number(await page.locator("#final-error").textContent()), -Number(await page.locator("#sample-output").textContent()));
    await assertDesktopFits();
    await page.setViewportSize({ width: 1280, height: 720 });
    await assertDesktopFits();
    if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "windup-demo.png") });
    const split = page.locator("#split-run");
    assert.ok(await split.isVisible());
    await split.click();
    assert.equal(await split.getAttribute("aria-pressed"), "true");
    const pinnedResponse = page.locator("#pinned-response-plot");
    const pinnedCommand = page.locator("#pinned-command-plot");
    assert.ok(await pinnedResponse.isVisible());
    assert.ok(await pinnedCommand.isVisible());
    assert.equal(await page.locator("#response-plot .series-pinned").count(), 0);
    assert.equal(await page.locator("#command-plot .series-pinned").count(), 0);
    for (const name of ["response", "command"]) {
      const a = page.locator("#pinned-" + name + "-plot");
      const b = page.locator("#" + name + "-plot");
      assert.deepEqual(await a.locator('text[text-anchor="end"]').allTextContents(),
        await b.locator('text[text-anchor="end"]').allTextContents());
      const [left, right] = await Promise.all([a.boundingBox(), b.boundingBox()]);
      assert.ok(left.x + left.width <= right.x && Math.abs(left.y - right.y) < 1);
    }
    await page.locator("#sample-time").press("End");
    assert.ok(Math.abs(Number(await page.locator("#sample-output").textContent())) < 0.05);
    assert.ok(Math.abs(Number(await page.locator("#sample-pinned-output").textContent())) > 0.2);
    assert.notEqual(await pinnedResponse.locator(".point-response").getAttribute("cy"),
      await page.locator("#response-plot .point-response").getAttribute("cy"));
    await assertDesktopFits();
    if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "windup-split.png") });
    await page.locator("#show-terms").check();
    for (const chart of [pinnedCommand, page.locator("#command-plot")]) {
      for (const term of ["proportional", "integral", "derivative", "unclamped"]) {
        assert.equal(await chart.locator(".series-" + term).count(), 1);
      }
    }
    assert.ok(await page.locator("#sample-i").isVisible());
    assert.notEqual(await pinnedCommand.locator(".series-integral").getAttribute("d"),
      await page.locator("#command-plot .series-integral").getAttribute("d"));
    await assertDesktopFits();
    if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "windup-contributions.png") });
    await page.locator("#show-terms").uncheck();
    await page.setViewportSize({ width: 390, height: 844 });
    const left = await pinnedResponse.boundingBox();
    const right = await page.locator("#response-plot").boundingBox();
    assert.ok(left.y + left.height <= right.y, "paired charts stack on small screens");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.setViewportSize({ width: 1280, height: 900 });
    // The pinned run keeps its own output bounds, reference and disturbance.
    await page.locator("#output_limit").fill("2");
    await page.locator("#disturbance").fill("1");
    await page.locator("#feedforward_enabled").check();
    assert.equal(await pinnedCommand.locator(".series-feedforward").count(), 0);
    assert.equal(await page.locator("#command-plot .series-feedforward").count(), 1);
    assert.equal(await pinnedCommand.locator(".disturbance").count(), 0);
    assert.equal(await page.locator("#command-plot .disturbance").count(), 1);
    assert.deepEqual(await pinnedCommand.locator('text[text-anchor="end"]').allTextContents(),
      await page.locator('#command-plot text[text-anchor="end"]').allTextContents());
    assert.notEqual(await pinnedCommand.locator(".series-bound").first().getAttribute("y1"),
      await page.locator("#command-plot .series-bound").first().getAttribute("y1"));
    await split.click();
    assert.equal(await split.getAttribute("aria-pressed"), "false");
    assert.ok(!(await pinnedResponse.isVisible()));
    assert.equal(await page.locator("#response-plot .series-pinned").count(), 1);
    await page.locator("#reset").click();
    assert.equal(await page.locator("#reference_mode").inputValue(), "step");
    assert.ok(!(await page.locator("#pinned-details").isVisible()));
    assert.ok(!(await split.isVisible()));
    assert.equal(await page.locator("#tracking-rmse").textContent(), initialRmse);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator("#pin-run").click();
    assert.ok(await page.locator("#pinned-details").isVisible());
    assert.equal(await page.locator("#response-plot .series-pinned").count(), 1);
    assert.equal(await page.locator("#command-plot .series-pinned").count(), 1);
    assert.ok((await page.locator("#pinned-metrics").textContent()).includes("Pinned RMSE " + initialRmse));
    await page.locator("#sample-time").press("End");
    const pinnedOutput = await page.locator("#sample-pinned-output").textContent();
    assert.equal(pinnedOutput, await page.locator("#sample-output").textContent());

    await page.locator("#kp").fill("0");

    await page.locator("#ki").fill("0");

    await page.locator("#kd").fill("0");
    assert.equal(await page.locator("#sample-output").textContent(), "0.000");
    assert.equal(await page.locator("#sample-pinned-output").textContent(), pinnedOutput);
    assert.equal(await page.locator("#tracking-rmse").textContent(), "1.000");
    assert.ok((await page.locator("#pinned-metrics").textContent()).includes("RMSE Δ"));
    assert.equal(await page.locator("#comparison-warning").isVisible(), false);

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

    await page.locator("#plant_gain").fill("0");
    assert.ok(await page.locator("#pin-run").isDisabled());

    await page.locator("#plant_gain").fill("1");
    await page.locator("#clear-run").click();
    assert.ok(!(await page.locator("#pinned-details").isVisible()));
    assert.equal(await page.locator("#response-plot .series-pinned").count(), 0);
    await page.locator("#pin-run").click();
    await page.locator("#reset").click();
    assert.ok(!(await page.locator("#pinned-details").isVisible()));
    assert.equal(await response.getAttribute("d"), initial);

    await page.locator("#kp").fill("0");

    await page.locator("#ki").fill("0");

    await page.locator("#kd").fill("0");
    assert.equal(await page.locator("#final-error").textContent(), "1.000");
    assert.notEqual(await response.getAttribute("d"), initial);

    await page.locator("#plant_tau").fill("0");
    assert.ok(await page.locator("#error").isVisible());
    await page.locator("#reset").click();
    assert.equal(await response.getAttribute("d"), initial);
    assert.equal(await page.locator("#error").isVisible(), false);

    assert.ok(await page.locator("#plant_tau").isVisible());

    assert.ok(!(await page.locator("#plant_omega").isVisible()));

    await page.locator("#plant_model").selectOption("second-order");

    assert.ok(!(await page.locator("#plant_tau").isVisible()));

    assert.ok(await page.locator("#plant_omega").isVisible());

    assert.ok(await page.locator("#plant_damping").isVisible());
    assert.ok((await page.locator("#model-equation").textContent()).includes("ζ"));
    const second = await response.getAttribute("d");
    assert.notEqual(second, initial);

    await page.locator("#plant_damping").fill("1");
    assert.notEqual(await response.getAttribute("d"), second);

    await page.locator("#plant_damping").fill("-0.1");
    assert.ok(await page.locator("#error").isVisible());

    await page.locator("#plant_model").selectOption("first-order");
    assert.equal(await page.locator("#error").isVisible(), false);
    assert.equal(await response.getAttribute("d"), initial);
    await page.locator("#reset").click();
    assert.equal(await page.locator("#plant_model").inputValue(), "first-order");
    assert.equal(await page.locator("#plant_damping").inputValue(), "0.3");
    assert.equal(await page.locator('[data-preset="pid"]').getAttribute("aria-pressed"), "true");

    assert.ok(!(await page.locator("#max_velocity").isVisible()));
    assert.ok(!(await page.locator("#motion-plots").isVisible()));

    await page.locator("#reference_mode").selectOption("profile");

    assert.ok(await page.locator("#max_velocity").isVisible());

    assert.ok(await page.locator("#max_acceleration").isVisible());
    assert.ok(await page.locator("#motion-plots").isVisible());
    assert.ok(await page.locator("#velocity-plot").isVisible());
    await assertDesktopFits();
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

    await page.locator("#feedforward_enabled").check();
    assert.ok(await page.locator("#ff-legend").isVisible());
    assert.equal(await page.locator("#command-plot .series-feedforward").count(), 1);
    assert.ok(await page.locator("#ff-sample").isVisible());
    assert.ok(Number(await page.locator("#sample-ff").textContent()) > 0);
    assert.notEqual(await response.getAttribute("d"), noFF);
    assert.ok(Number(await page.locator("#tracking-rmse").textContent()) < noFFError);

    await page.locator("#plant_model").selectOption("second-order");
    assert.ok((await page.locator("#ff-equation").textContent()).includes("ω̂ₙ"));

    await page.locator("#plant_model").selectOption("first-order");

    await page.locator("#feedforward_enabled").uncheck();
    assert.equal(await response.getAttribute("d"), noFF);
    assert.equal(await page.locator("#command-plot .series-feedforward").count(), 0);

    await page.locator("#max_velocity").fill("0");
    assert.ok(await page.locator("#error").isVisible());

    await page.locator("#reference_mode").selectOption("step");
    assert.equal(await page.locator("#error").isVisible(), false);
    assert.equal(await response.getAttribute("d"), initial);
    assert.ok(!(await page.locator("#motion-plots").isVisible()));
    assert.ok(!(await page.locator("#slew-plot-panel").isVisible()));

    await page.locator("#output_slew_enabled").check();
    assert.ok(await page.locator("#slew-plot-panel").isVisible());
    await assertDesktopFits();

    assert.ok(await page.locator("#rise_rate").isVisible());

    assert.ok(await page.locator("#fall_rate").isVisible());
    assert.equal(await page.locator("#slew-plot .series-bound").count(), 2);
    await page.locator("#sample-time").press("Home");
    assert.equal(await page.locator("#sample-slew").textContent(), "1.000");
    assert.equal(await page.locator("#sample-command").textContent(), "0.020");

    await page.locator("#rise_rate").fill("0.5");
    assert.equal(await page.locator("#sample-slew").textContent(), "0.500");

    await page.locator("#target").fill("-1");
    assert.equal(await page.locator("#sample-slew").textContent(), "-2.000");

    await page.locator("#fall_rate").fill("-1");
    assert.ok(await page.locator("#error").isVisible());

    await page.locator("#output_slew_enabled").uncheck();
    assert.equal(await page.locator("#error").isVisible(), false);
    assert.ok(!(await page.locator("#slew-plot-panel").isVisible()));
    assert.ok(!(await page.locator("#slew-sample").isVisible()));
    await page.locator("#reset").click();

    await page.locator("#plant_gain").fill("0.5");

    await page.locator("#kp").fill("0");

    await page.locator("#ki").fill("0");

    await page.locator("#kd").fill("0");

    assert.ok(!(await page.locator("#separate_ff_model").isVisible()));

    await page.locator("#feedforward_enabled").check();

    assert.ok(await page.locator("#separate_ff_model").isVisible());
    assert.equal(await page.locator("#final-error").textContent(), "0.000");

    await page.locator("#separate_ff_model").check();

    assert.ok(await page.locator("#ff_gain").isVisible());

    assert.ok(!(await page.locator("#ff_tau").isVisible()));
    assert.equal(await page.locator("#final-error").textContent(), "0.500");

    await page.locator("#ff_gain").fill("0.5");
    assert.equal(await page.locator("#final-error").textContent(), "0.000");

    await page.locator("#ff_gain").fill("0");
    assert.ok(await page.locator("#error").isVisible());

    await page.locator("#separate_ff_model").uncheck();
    assert.equal(await page.locator("#error").isVisible(), false);
    await page.locator("#reset").click();

    await page.locator("#reference_mode").selectOption("profile");

    await page.locator("#feedforward_enabled").check();

    await page.locator("#separate_ff_model").check();

    assert.ok(await page.locator("#ff_tau").isVisible());

    assert.ok(!(await page.locator("#ff_omega").isVisible()));

    await page.locator("#plant_model").selectOption("second-order");

    assert.ok(!(await page.locator("#ff_tau").isVisible()));

    assert.ok(await page.locator("#ff_omega").isVisible());

    assert.ok(await page.locator("#ff_damping").isVisible());

    await page.locator("#ff_omega").fill("0");
    assert.ok(await page.locator("#error").isVisible());

    await page.locator("#feedforward_enabled").uncheck();
    assert.equal(await page.locator("#error").isVisible(), false);

    assert.ok(!(await page.locator("#ff-model-settings").isVisible()));
    await page.locator("#reset").click();
    assert.equal(await page.locator("#plant_gain").inputValue(), "1");
    assert.equal(await page.locator("#ff_gain").inputValue(), "1");
    assert.equal(await page.locator("#rise_rate").inputValue(), "1");
    assert.equal(await page.locator("#fall_rate").inputValue(), "2");
    assert.equal(await page.locator("#max_velocity").inputValue(), "1");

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
    await page.locator("#status[data-ready=true]").waitFor({ state: "attached" });
    assert.equal(await page.locator("#theme").inputValue(), "dark");
    await page.locator("#theme").selectOption("light");
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    await page.locator("#theme").selectOption("system");
    assert.equal(await page.locator("html").getAttribute("data-theme"), null);

    await page.locator("#plant_model").selectOption("second-order");

    await page.locator("#reference_mode").selectOption("profile");

    await page.locator("#feedforward_enabled").check();

    await page.locator("#output_slew_enabled").check();

    await page.locator("#separate_ff_model").check();
    await page.locator("#pin-run").click();
    await page.locator("#pinned-details summary").click();
    assert.ok(await page.locator("#pinned-settings").isVisible());
    await page.locator("#pinned-details summary").click();
    await page.setViewportSize({ width: 1280, height: 720 });
    await assertDesktopFits(true);
    const allGraphs = ["#response-plot", "#command-plot", "#velocity-plot", "#acceleration-plot", "#slew-plot"];
    for (const selector of allGraphs) assert.ok(await page.locator(selector).isVisible(), selector);
    const responseBox = await page.locator("#primary-plots").boundingBox();
    const profileBox = await page.locator("#motion-plots").boundingBox();
    const rateBox = await page.locator("#slew-plot-panel").boundingBox();
    assert.ok(profileBox.y >= responseBox.y + responseBox.height - 1);
    assert.ok(rateBox.y >= profileBox.y + profileBox.height - 1);
    if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "desktop-profile.png") });

    await page.setViewportSize({ width: 1280, height: 900 });
    await assertDesktopFits(true);
    await split.click();
    assert.ok(await pinnedResponse.isVisible());
    assert.equal(await page.locator(".current-only:visible").count(), 3);
    assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1));
    await split.click();
    assert.ok(!(await pinnedResponse.isVisible()));
    assert.equal(await page.locator(".current-only:visible").count(), 0);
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
    await page.locator("#status[data-ready=true]").waitFor({ state: "attached" });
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

    await page.locator("#kp").fill("0");

    assert.ok(await page.locator("#kp").isVisible());
    assert.ok(await page.locator("#settings").isVisible());
    await assertReadableParameters(14);
    await toggle.click();
    assert.ok(!(await page.locator("#settings").isVisible()));
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    await page.locator("#reset").click();

    // Compare the same viewport as the original root URL run.
    await page.setViewportSize({ width: 1280, height: 900 });
    // GitHub Pages project sites are served under a repository-name prefix.
    await page.goto(`http://127.0.0.1:${server.address().port}/pidstack-playground/`);
    await page.locator("#status[data-ready=true]").waitFor({ state: "attached" });
    assert.ok(!(await page.locator(".runtime").isVisible()));
    await assertDesktopFits();
    await assertReadableParameters(14);
    assert.equal(await response.getAttribute("d"), initial);
    const prefixIcon = await page.request.get(new URL("./favicon.svg", page.url()).href);
    assert.ok(prefixIcon.ok());
    assert.deepEqual(await prefixIcon.body(), await readFile(new URL("../web/favicon.svg", import.meta.url)));
    for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.txt", "COPYRIGHT-library.html"]) {
      const link = page.locator(`footer a[href="./licenses/${name}"]`);
      assert.ok(await link.isVisible());
      const href = await link.getAttribute("href");
      const result = await page.request.get(new URL(href, page.url()).href);
      assert.ok(result.ok());
      const source = name === "LICENSE" ? new URL("../LICENSE", import.meta.url) : new URL(`../licenses/${name}`, import.meta.url);
      assert.deepEqual(await result.body(), await readFile(source));
    }
    // Direct lesson links must initialize a fresh page and both real Wasm runs.
    const prefix = `http://127.0.0.1:${server.address().port}/pidstack-playground/`;
    await page.goto(prefix + "#demo=windup");
    await page.waitForFunction(() => document.querySelector("#sample-label").textContent === "5.00 s");
    assert.equal(await page.locator("#anti_windup").inputValue(), "partial");
    assert.equal(await page.locator("#sample-pinned-command").textContent(), "1.000");
    assert.ok(Number(await page.locator("#sample-command").textContent()) < 0);
    assert.equal(await page.locator("#split-run").getAttribute("aria-pressed"), "true");
    assert.ok(await page.locator("#show-terms").isChecked());

    await page.goto(prefix + "#demo=setpoint-weights");
    await page.waitForFunction(() => document.querySelector("#sample-label").textContent === "0.00 s");
    assert.equal(await page.locator("#pid_form").inputValue(), "pi-d");
    assert.match(await page.locator("#pinned-metrics").textContent(), /Form: PID → PI-D/);
    assert.equal(await page.locator("#sample-d").textContent(), "0.000");
    // A custom experiment retains distinct actual/nominal plants, weights,
    // profile, limits, disturbance, pinned data and the selected sample.
    await page.locator("#plant_model").selectOption("second-order");
    await page.locator("#reference_mode").selectOption("profile");
    await page.locator("#beta").fill("0.4");
    await page.locator("#gamma").fill("0.6");
    await page.locator("#feedforward_enabled").check();
    await page.locator("#separate_ff_model").check();
    await page.locator("#ff_omega").fill("3");
    await page.locator("#output_slew_enabled").check();
    await page.locator("#rise_rate").fill("3.5");
    await page.locator("#sample-time").press("End");
    const state = async p => p.evaluate(() => ({
      values: [...document.querySelectorAll("#settings input[type=number]:enabled, #settings select:enabled")]
        .map(el => [el.id, el.value]),
      flags: [...document.querySelectorAll("#settings input[type=checkbox], #show-terms")].map(el => [el.id, el.checked]),
      labels: ["#sample-label", "#pinned-settings", "#pinned-metrics", "#tracking-rmse", "#sample-command", "#sample-pinned-command"]
        .map(id => document.querySelector(id).textContent),
      curves: [...document.querySelectorAll(".chart-stage path[class^=series-]")].map(el => el.getAttribute("d")),
    }));
    const originalState = await state(page);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(prefix).origin });
    await page.locator("#share").click();
    await page.waitForFunction(() => document.querySelector("#share").textContent === "Copied!");
    const sharedURL = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(sharedURL.startsWith(prefix + "#experiment="));
    const fresh = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    fresh.on("pageerror", error => errors.push(error.message));
    await fresh.goto(sharedURL);
    await fresh.locator("#status[data-ready=true]").waitFor({ state: "attached" });
    assert.deepEqual(await state(fresh), originalState);
    assert.equal(await fresh.locator("#split-run").getAttribute("aria-pressed"), "true");
    assert.ok(!(await fresh.locator("#link-error").isVisible()));
    await fresh.goto(prefix + "#experiment=%");
    await fresh.locator("#link-error").waitFor({ state: "visible" });
    assert.deepEqual(await state(fresh), originalState);
    await fresh.locator("#kp").fill("99");
    assert.ok(await fresh.locator("#share").isDisabled());
    await fresh.close();
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
