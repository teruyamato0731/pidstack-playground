import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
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
    const initial = await response.getAttribute("d");
    assert.ok(initial && initial.length > 100);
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
    assert.ok((await page.locator("#ff-equation").textContent()).includes("ωₙ"));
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
    await page.locator("#reset").click();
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
    await page.locator("#status[data-ready=true]").waitFor();
    assert.equal(await page.locator("#theme").inputValue(), "dark");
    await page.locator("#theme").selectOption("light");
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    await page.locator("#theme").selectOption("system");
    assert.equal(await page.locator("html").getAttribute("data-theme"), null);
    await page.locator("#plant_model").selectOption("second-order");
    await page.locator("#reference_mode").selectOption("profile");
    await page.locator("#feedforward_enabled").check();
    for (const width of [1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "overflow at " + width);
    }
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
