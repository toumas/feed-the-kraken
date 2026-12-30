import { expect, test } from "./test";

// A camera that sees a green wall, in any browser.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const getUserMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 480;
      canvas.height = 640;
      const context = canvas.getContext("2d");
      setInterval(() => {
        if (!context) return;
        context.fillStyle = "#00ff00";
        context.fillRect(0, 0, 480, 640);
      }, 30);
      return canvas.captureStream(30);
    };
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
  });
});

for (const { name, file } of [
  { name: "Captain's hat", file: "captain" },
  { name: "Sailor's cap", file: "sailor" },
  { name: "Bandana", file: "bandana" },
  { name: "Cult hood", file: "cult" },
  { name: "Kraken", file: "kraken" },
])
  test(`${name} is in the photo where the preview shows it`, async ({
    page,
  }) => {
    await page.goto("/en/identify?next=create");
    await page.getByTitle("Open Camera").click();
    await page.waitForFunction(
      () => (document.querySelector("video")?.videoWidth ?? 0) > 0,
    );
    await page.getByRole("button", { name, exact: true }).click();
    const shutter = page.getByLabel("Take Photo");
    const preview = page.locator("div:has(> video) > img");
    await expect(preview).toHaveAttribute(
      "src",
      new RegExp(`/hats/${file}\\.svg$`),
    );
    await expect
      .poll(() => preview.evaluate((e: HTMLImageElement) => e.naturalWidth))
      .toBeGreaterThan(0);

    // The preview without its buttons and corners, as the player sees it.
    const box = page.locator("div:has(> video)");
    await page.addStyleTag({
      content:
        "div:has(> div > video) { border-radius: 0 !important } div:has(> video) ~ button { opacity: 0 }",
    });
    const seen = (await box.screenshot()).toString("base64");
    await shutter.click();
    const photo = page.locator('img[src^="data:image/jpeg"]');
    const saved = (await photo.getAttribute("src")) ?? "";

    // The photo, turned back into a mirror, is the preview.
    const { covered, apart } = await page.evaluate(
      async ([mirror, taken]) => {
        const pixels = async (src: string, isTurned: boolean) => {
          const image = new Image();
          image.src = src;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 118;
          const context = canvas.getContext("2d") as CanvasRenderingContext2D;
          if (isTurned) {
            context.translate(118, 0);
            context.scale(-1, 1);
          }
          context.drawImage(image, 0, 0, 118, 118);
          const { data } = context.getImageData(0, 0, 118, 118);
          // Where the hat hides the green wall.
          return Array.from({ length: 118 * 118 }, (_, i) => {
            const [r, g, b] = data.slice(i * 4, i * 4 + 3);
            return r > 90 || g < 165 || b > 90;
          });
        };
        const a = await pixels(mirror, false);
        const b = await pixels(taken, true);
        return {
          covered: a.filter(Boolean).length / a.length,
          apart: a.filter((hat, i) => hat !== b[i]).length / a.length,
        };
      },
      [`data:image/png;base64,${seen}`, saved],
    );
    expect(covered).toBeGreaterThan(0.05);
    expect(covered).toBeLessThan(0.6);
    expect(apart).toBeLessThan(0.02);
  });

// The page's own widths, not what is inside, size the camera: while the
// drawings load there is nothing inside, and in Firefox they never count.
for (const [width, side, button] of [
  [411, 240, 48],
  [320, 240, 40],
])
  test(`the preview and the hats have their full size on a phone ${width} pixels wide`, async ({
    page,
  }) => {
    await page.route("**/hats/*.svg", () => {});
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/fi/identify?next=create");
    await page.getByTitle("Avaa kamera").click();
    const preview = page.locator("div:has(> div > video)");
    const size = { width: side, height: side };
    await expect.poll(() => preview.boundingBox()).toMatchObject(size);
    for (const hat of await page.locator("button[aria-pressed]").all()) {
      const box = await hat.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(button);
      expect(box?.height).toBeCloseTo(box?.width ?? 0, 0);
    }
  });
