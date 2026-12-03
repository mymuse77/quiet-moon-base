const { test, expect } = require("@playwright/test");
const { resolve } = require("node:path");
const { pathToFileURL } = require("node:url");

const gameUrl = pathToFileURL(resolve(__dirname, "../quiet_moon_base.html")).href;
test.use({ channel: "chrome", locale: "en-US" });

async function openGame(page) {
  await page.goto(gameUrl);
  await expect(page.locator("#startup")).toBeHidden();
}

test("PC saves the last orbital repair before the return transition", async ({ page }) => {
  test.setTimeout(60000);
  await openGame(page);
  await page.evaluate(() => {
    localStorage.setItem("qmb-q", "2");
    localStorage.setItem("qmb-save", JSON.stringify({
      x: -40, z: 156, o2: 95, hg: 85,
      inv: { pot: 5, part: 0, ruin: 1, ev: [1, 1, 0] },
      done: [...Array(10).fill(true), false]
    }));
  });
  await openGame(page);
  await expect(page.locator("#prompt")).toContainText("Launch to station");
  await page.mouse.move(650, 350);
  await page.mouse.down();
  await page.mouse.move(617, 254, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.press("e", { delay: 150 });
  await expect(page.locator("#hint")).toContainText("WASD thrust", { timeout: 15000 });
  await expect(page.locator("#fade")).not.toHaveClass("on");

  await page.keyboard.down("w");
  try {
    await expect(page.locator("#prompt")).toContainText("Realign antenna", { timeout: 20000 });
  } finally {
    await page.keyboard.up("w");
  }
  await page.keyboard.press("e", { delay: 150 });
  await expect(page.locator("#taskCount")).toHaveText("Tasks 11/11", { timeout: 15000 });
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("qmb-save")));
  expect(saved.inv.ev).toEqual([1, 1, 1]);
  expect(saved.done[10]).toBe(true);
  await openGame(page);
  await expect(page.locator("#taskCount")).toHaveText("Tasks 11/11");

  // A save written between the old repair and completion updates still contains all three repairs.
  await page.evaluate(() => {
    const inconsistent = JSON.parse(localStorage.getItem("qmb-save"));
    inconsistent.done[10] = false;
    localStorage.setItem("qmb-save", JSON.stringify(inconsistent));
  });
  await openGame(page);
  await expect(page.locator("#taskCount")).toHaveText("Tasks 11/11");
});

test("PC pause preserves keyboard controls and redraws only for a resize", async ({ page }) => {
  await page.addInitScript(() => {
    window.renderedFrames = 0;
    document.addEventListener("DOMContentLoaded", () => {
      const Renderer = window.THREE.WebGLRenderer;
      window.THREE.WebGLRenderer = function (options) {
        const renderer = new Renderer(options);
        const render = renderer.render.bind(renderer);
        renderer.render = (scene, camera) => {
          render(scene, camera);
          window.renderedFrames++;
        };
        return renderer;
      };
    }, { once: true });
  });
  await openGame(page);
  await expect(page.locator("#compass")).toBeVisible();
  await page.getByRole("button", { name: "Pause (Esc)" }).click();
  await expect(page.locator("#pR")).toBeFocused();
  await page.locator("#rv").press("ArrowLeft");
  await expect(page.locator("#rv")).toHaveValue("0.95");

  const renderedFrames = () => page.evaluate(() => window.renderedFrames);
  const beforeResize = await renderedFrames();
  expect(beforeResize).toBeGreaterThan(0);
  await page.setViewportSize({ width: 1152, height: 710 });
  await expect.poll(renderedFrames).toBe(beforeResize + 1);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await renderedFrames()).toBe(beforeResize + 1);

  await page.locator("#pR").press("Space");
  await expect(page.locator("#pause")).toBeHidden();
  await expect(page.locator("#waypoint")).toBeVisible();
  await expect.poll(renderedFrames).toBeGreaterThan(beforeResize + 1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Paused" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#pause")).toBeHidden();
});

test("PC opens the standalone file offline and captures a PNG", async ({ page, context }) => {
  const httpRequests = [];
  page.on("request", request => {
    if (/^https?:/i.test(request.url())) httpRequests.push(request.url());
  });
  await context.setOffline(true);
  await openGame(page);
  await expect(page.locator("#taskCount")).toHaveText("Tasks 0/11");
  await page.getByRole("button", { name: "Photo mode (P)" }).click();
  await page.locator("#phoCap").click();
  await expect(page.locator("#shot[open]")).toBeVisible();
  const image = page.locator("#shotImg");
  await expect(image).toHaveAttribute("src", /^data:image\/png/);
  await expect.poll(() => image.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  expect(httpRequests).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.locator("#shot")).toBeHidden();
  await expect(page.locator("#pho")).toBeVisible();
});

test.describe("PAD", () => {
  test.use({ viewport: { width: 768, height: 1024 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

  test("shows a compact waypoint and activates the dynamic joystick in portrait", async ({ page }) => {
    await openGame(page);
    await expect(page.locator("#touchUI")).toBeVisible();
    await expect(page.getByRole("button", { name: "Graphics quality" })).toContainText("MD");
    await expect(page.locator("#waypoint")).toBeVisible();
    await expect(page.locator("#waypointTask")).toHaveText("Plant a potato");
    await expect(page.locator("#waypointDistance")).toHaveText("65 m");

    const zone = await page.locator("#joyZone").boundingBox();
    const x = Math.round(zone.x + zone.width / 2);
    const y = Math.round(zone.y + zone.height / 2);
    const touch = await page.context().newCDPSession(page);
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - 40 }] });
    await expect(page.locator("#joyBase")).toHaveClass("active");
    await expect(page.locator("#joyKnob")).toHaveAttribute("style", /calc/);
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.locator("#joyBase")).not.toHaveClass("active");

    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(page.locator("#waypoint")).toBeVisible();
    await page.evaluate(() => localStorage.setItem("qmb-save", JSON.stringify({ done: [true] })));
    await openGame(page);
    await expect(page.locator("#waypointTask")).toHaveText("Clean a solar row");
  });
});
