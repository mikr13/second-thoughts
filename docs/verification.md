# Verification · December 31, 2026

## Purchases release

All provider data in the new tests was synthetic. Box was the only live data connector used. No private mailbox, live EasyPost registration, payment account, return action or outgoing message was involved.

| Check | Result |
| --- | --- |
| Local build | Production TanStack Start build and TypeScript passed. |
| Node tests | 77 passed in the checkout, 77 from the extracted archive on disk and 77 in a clean staging directory on the Sprite. |
| Local browser | 12 Chromium scenarios passed. Includes keyboard, clipboard, order filters, reminders, updates and removal at desktop and emulated mobile sizes. The tested accessibility checkpoints had no critical or serious Axe findings. |
| File imports | Real PDF.js text extraction and Tesseract.js OCR on a screenshot and an image-only PDF. No outbound browser requests before submitting reviewed text. Invalid files stayed local. |
| OAuth and Gmail | Mocked desktop authorization, state, PKCE, scope checks, token refresh, private grant permissions, sender checks, pagination and incremental import. No Google consent or real inbox rules tested. |
| Shipment tracking | Mocked tracker registration, saved tracker reuse, ETA changes, carrier failures and delivery confirmation. Regression tests cover timezones near midnight, parcel conflicts and overlapping requests. |
| Return progress | Tested calendar download, browser alert permission and deduplication with a simulated Notification API, requests, returns in transit, advance credits, partial and full refunds. No OS-level delivery of notifications or calendar app import was tested. |
| Offline gift replay | Chromium verified the $129 to $369 transition, no private Purchases tab and no outbound requests. |
| Private deployment | SHA-256 matched before extraction. Restarted the HTTP service. Two desktop browser scenarios passed through a temporary local Fly proxy. Anonymous access to the purchases API returned HTTP 302. After proxy shutdown, Fly reported the Sprite suspended. |
| Private browser scenarios | Sample USB-C hub confirmed delivery on Dec 31, showed a Jan 30 deadline and exported the reminder. Confirmed the sample apron refund, reloaded and restored the original samples. The live Box test re-read the six synthetic files, verified the camera proof and prepared a draft. |

The 5 MiB release archive digest was `275c2cc6e5b9b5ea36b1b34849fe49c14848c6b31cb0dca285a0caef17c85663`. The release contains built browser assets, Node source, public dependencies’ licenses and synthetic fixtures. The deployment leaves the private data directory and service access settings intact.

Reproduce locally with `npm run verify`, then `npm run bundle`. For the private smoke run, use the temporary proxy from [Box setup](box.md) and `REVIEW_URL=http://127.0.0.1:3197 npm run e2e -- --grep 1360`. Use a fresh sample set. The remote checks only mutate the synthetic sample and Demo workspaces. Other scenarios run locally.

## Original Box release · December 30, 2026


| Check | Observed result |
| --- | --- |
| Local production build | TanStack Start prerender and TypeScript checks passed. |
| Automated Node tests | 32 passed locally and 32 on the Sprite. Includes in-memory Box staging, pagination, malformed inputs, deadline boundaries, changes, stale drafts and SQLite restart. |
| Local browser tests | Four Playwright scenarios passed against the production bundle, including 1360, 390 and 320 CSS pixels, reduced motion, keyboard dismissal, clipboard, stale state and recovery. No serious or critical Axe violations in tested states. |
| Live connector, first scan | Five files in a newly created synthetic folder. The camera needed delivery evidence. Eligible purchase value was $129. |
| Live connector, second scan | One new delivery confirmation. The original quote was shown, camera was due on the simulated date, and eligible purchase value was $369. |
| Restart | The service returned the same six-document snapshot and timestamp without a new scan. |
| Private browser test | Chromium through a Fly proxy exercised the deployed UI, the reversible demo, a real Box scan, the original delivery quote and draft generation. One scenario passed. |
| Access and lifecycle | Signed-out API request returned HTTP 302. Fly reported authenticated access and suspended status after the tunnel closed. The service remains private. |
| Offline handoff | Chromium verified both desktop and mobile replay with no network requests. The captioned video shows the local demo using synthetic purchases. |

One discrepancy surfaced only on the real gateway. A short terminal listing contained entries and limit but omitted next_marker. A regression test failed on the first adapter. The fixed reader accepts a missing marker only on a demonstrably short page with a valid limit. It also checks decoded byte counts on compressed responses.

The browser checks used headless Chromium. Mobile coverage is viewport emulation. No real merchant, private purchase, refund, email or other person's account was involved.
