# Social posts through Buffer

Machine Frequency's posts for @MachineFreq on X, queued at Buffer by `social/buffer.mjs`. TikTok support is kept but on hold: MF has no TikTok account yet, so its posts stay unapproved, `channels.tiktok` stays empty, and topup skips it without failing.

- **`schedule.json`** holds the posts: key, platform (`x` or `tiktok`), time with its Sydney offset, text, clip and `approved`.
  - A post goes to Buffer only when `approved` is `"yes"`, which is set after the owner's OK.
  - New Year Wall posts stay unapproved until the wall is live.
  - `channels` holds the Buffer channel names. Copy them in from `check` once X and TikTok are connected.
- **`posted.json`** records every post queued at Buffer. A key is never queued twice; a cancelled key can be queued again.
- **`clips/`** holds the videos, 1080×1920 MP4 under 100 MB, with the station's own sound. Clips show demo greetings only, never real visitors' messages.
- **TikTok:** every post carries Buffer's AI-generated flag, and the caption says "AI-assisted". The tests fail if either is missing.
- **X:** text must fit 280 characters, and posts with a clip say "AI-assisted".
- **Free plan:** 3 channels and 10 queued posts per channel. The daily job (`.github/workflows/social.yml`, 06:40 Sydney time) only tops up approved posts due in the next 3 days. The third channel is kept free for Bluesky later.

Run it from the Actions tab: **Social posts (Buffer)** → Run workflow → choose `check`, `topup`, `schedule <key>`, `status <key>`, `cancel <key>` or `list`. Locally, set `BUFFER_API_KEY` and run `node social/buffer.mjs check`.

Tests: `node --test social/`.
