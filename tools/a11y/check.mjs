// Accessibility check: axe-core against the site at phone and desktop widths,
// with reduced motion off and on, and every <details> opened first.
// Fails on serious or critical findings. Usage: node check.mjs http://127.0.0.1:8765/
import { chromium } from "playwright";
import { AxeBuilder } from "@axe-core/playwright";

const url = process.argv[2] || "http://127.0.0.1:8765/";
const browser = await chromium.launch(process.env.A11Y_CHANNEL ? { channel: process.env.A11Y_CHANNEL } : {});
let failed = 0;
for (const width of [390, 1280]) {
  for (const reducedMotion of ["no-preference", "reduce"]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 500, hasTouch: width < 500 });
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion });
    await page.goto(url, { waitUntil: "load" });
    await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
    await page.waitForTimeout(500);
    const r = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
      .analyze();
    const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    console.log(`\n== ${width}px, reduced motion ${reducedMotion}: ${r.violations.length} findings, ${bad.length} serious/critical`);
    for (const v of r.violations) {
      console.log(`  [${v.impact}] ${v.id}: ${v.help}`);
      for (const n of v.nodes.slice(0, 4)) console.log(`      ${n.target.join(" ")}`);
    }
    failed += bad.length;
    await context.close();
  }
}
await browser.close();
if (failed) { console.error(`\n${failed} serious/critical accessibility findings`); process.exit(1); }
console.log("\nNo serious or critical accessibility findings.");
