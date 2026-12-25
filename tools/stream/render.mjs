// Records one station day of a show as 16-bit mono PCM, using the page's own music code
// in headless Chrome. Usage: node render.mjs <show> <YYYY-MM-DD> [fromSec] [toSec] > day.pcm
// Pipe into ffmpeg to encode (see encode.sh). Progress goes to stderr.
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import path from "node:path";

const [show = "pop", day, from = "0", to = "86400"] = process.argv.slice(2);
if (!/^\d{4}-\d{2}-\d{2}$/.test(day || "")) { console.error("usage: render.mjs <show> <YYYY-MM-DD> [from] [to]"); process.exit(2); }
const RATE = 32000, CHUNK = 300, WARM = 24; // Hz (FM-radio quality, 1.5x faster than 48 kHz to record); seconds; WARM covers the longest note (a riser)
const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../site/index.html");

const browser = await chromium.launch({ channel: process.env.MF_CHROME || undefined, args: ["--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage();
page.on("pageerror", (e) => console.error("page error:", e.message));
await page.addInitScript(() => { window.MF_RENDER = {}; window.requestAnimationFrame = () => 0; }); // no dancers while recording
await page.goto("file://" + site);
await page.evaluate(([s, d]) => window.MF_RENDER.day(s, d), [show, day]);

const t0 = Date.now();
let peak = 0;
for (let f = +from; f < +to; f += CHUNK) {
  const len = Math.min(CHUNK, +to - f);
  const r = await page.evaluate(([f, len, w, rate]) => window.MF_RENDER.chunk(f, len, w, rate), [f, len, WARM, RATE]);
  peak = Math.max(peak, r.peak);
  const buf = Buffer.from(r.pcm, "base64");
  if (!process.stdout.write(buf)) await new Promise((ok) => process.stdout.once("drain", ok));
  const done = f + len - +from, secs = (Date.now() - t0) / 1000;
  console.error(`${show} ${day} ${(f + len) / 3600 < 10 ? "0" : ""}${((f + len) / 3600).toFixed(2)} h · ${(done / secs).toFixed(1)}× real time · peak ${peak.toFixed(2)}`);
}
console.error("drift", await page.evaluate(() => window.MF_RENDER.drift.toFixed(4)), "s");
await browser.close();
