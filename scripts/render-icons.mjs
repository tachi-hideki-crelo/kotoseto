import { copyFile, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const svg = await readFile(
    new URL("../apps/web/public/kotoseto-icon.svg", import.meta.url),
    "utf8",
  );
  const page = await browser.newPage();
  for (const size of [180, 192, 512]) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<style>html,body{margin:0;padding:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
    );
    await page.screenshot({
      path: fileURLToPath(
        new URL(
          `../apps/web/public/kotoseto-icon-${size}.png`,
          import.meta.url,
        ),
      ),
      omitBackground: true,
    });
  }
  await page.setContent(
    `<style>html,body{margin:0;padding:0;background:#30473d}svg{display:block;width:512px;height:512px}</style>${svg}`,
  );
  await page.screenshot({
    path: fileURLToPath(
      new URL(
        "../apps/web/public/kotoseto-icon-maskable-512.png",
        import.meta.url,
      ),
    ),
  });
  // Keep the previous asset URLs working for already installed PWA shortcuts.
  await writeFile(new URL("../apps/web/public/icon.svg", import.meta.url), svg);
  for (const size of [180, 192, 512]) {
    await copyFile(
      new URL(`../apps/web/public/kotoseto-icon-${size}.png`, import.meta.url),
      new URL(`../apps/web/public/icon-${size}.png`, import.meta.url),
    );
  }
  await copyFile(
    new URL("../apps/web/public/kotoseto-icon-512.png", import.meta.url),
    new URL("../apps/web/public/logo.png", import.meta.url),
  );

  await page.setViewportSize({ width: 1024, height: 1024 });
  await page.setContent(
    `<style>html,body{margin:0;padding:0}svg{display:block;width:1024px;height:1024px}</style>${svg}`,
  );
  await page
    .locator("svg > rect")
    .first()
    .evaluate((background) => {
      background.removeAttribute("rx");
    });
  await page.screenshot({
    path: fileURLToPath(
      new URL("../apps/native/assets/icon.png", import.meta.url),
    ),
    omitBackground: true,
  });
  await page
    .locator("svg > rect")
    .first()
    .evaluate((background) => {
      background.remove();
    });
  await page.screenshot({
    path: fileURLToPath(
      new URL(
        "../apps/native/assets/android-icon-foreground.png",
        import.meta.url,
      ),
    ),
    omitBackground: true,
  });
  await page.setContent(
    `<style>html,body{margin:0;padding:0}svg{display:block;width:1024px;height:1024px}</style>${svg}`,
  );
  await page.screenshot({
    path: fileURLToPath(
      new URL("../apps/native/assets/splash-icon.png", import.meta.url),
    ),
    omitBackground: true,
  });
} finally {
  await browser.close();
}
