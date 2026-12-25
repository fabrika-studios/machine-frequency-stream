# Machine Frequency: stream recorder

Machine Frequency is an internet radio station at [machinefrequency.com](https://machinefrequency.com).
Its music is composed live in the listener's browser (`site/app.js`, `site/station.js`).

A locked iPhone only keeps playing real audio, so this project also records the Pop show ahead
of time and serves it as an HLS stream. Each night a GitHub Actions job:

1. opens the station page in headless Chrome in recording mode and renders a whole station day
   (Sydney time) with the page's own music code (`tools/stream/render.mjs`);
2. encodes it into 13,500 segments of exactly 6.4 seconds (`tools/stream/encode.sh`);
3. uploads them to Cloudflare R2, where they are deleted after 3 days.

`site/` is a copy of the public website, kept here so the recorder and the site checks
(HTML validation, WCAG 2.2 AA with axe) use exactly what visitors get. The website itself is
deployed from elsewhere.

No licence has been chosen, so all rights are reserved. Issues and pull requests are not
monitored. Contact: hello@machinefrequency.com
