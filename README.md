# Second Thoughts

**What’s arriving, what can I still return, and where’s my refund?** Second Thoughts follows purchases from a receipt through delivery, the decision to return an item and confirmation that the credit arrived. It can also investigate a folder of gift receipts and store policies with the Fly Box connector. It never sends a message or initiates a return.

## Watch the demos

- [Receipt to refund · 2 min](https://mikr13.github.io/second-thoughts/) follows a $129 pair of headphones from a screenshot to a credit on the card. The orders are fictional. Gmail, tracking and payment updates are simulated.
- [Box on a Fly.io Sprite · 1 min](https://mikr13.github.io/second-thoughts/box/) shows how a delivery confirmation changes the return deadline for a $240 camera. [Jump to the connector scan](https://mikr13.github.io/second-thoughts/box/#chapter-7) to see the private Sprite read the six synthetic documents through the Box connector.

Both recordings are public. The Sprite stays private. If your network blocks GitHub Pages, download the MP4s directly from GitHub — [receipt to refund](https://raw.githubusercontent.com/mikr13/second-thoughts/gh-pages/demo.mp4) or [the Box scan](https://raw.githubusercontent.com/mikr13/second-thoughts/gh-pages/box/demo.mp4). [Run the sample orders locally](#local-development) to try the app without any accounts.

## Try the purchase tracker

Start the app using the commands below. Select **Purchases → Sample orders**, or open [the local sample dashboard](http://127.0.0.1:3190/#samples). It uses fictional US orders with a December 31, 2026 clock. No credentials are needed.

1. **On the way** shows a USB-C hub. Its estimated arrival leaves the 30-day window undecided. The headphones from the same Amazon order already have their own deadline.
2. Open the hub and select **Simulate delivery → Apply update**. The December 31 delivery at 11:24 AM PST starts its clock. The last day is now January 30. Inspect the proof, copy a return request or download a calendar reminder.
3. Under **Refunds**, open the Temu apron. Copy a follow-up or record a partial credit in **Update purchase**. Confirm the full $28 when received. Check that its reminder disappears. Reset the samples when done.

For personal orders, open [My purchases](http://127.0.0.1:3190/#purchases). This view uses the actual date. Try **Add receipt** with [a synthetic two-item Amazon order](fixtures/orders/amazon.txt) or use a PDF, screenshot, text email or manual entry. Review dates and amounts before import. Unknown formats need a correction or manual entry. See [supported formats and Gmail setup](docs/mail.md) and [tracking, reminders and refunds](docs/lifecycle.md).

### What runs where

- PDF and image readers run in your browser using locally served assets. Maximum input is 8 MiB, five PDF pages or 16 megapixels. The server receives up to 64 KiB of reviewed text after you import. Use English receipts for one US order at a time. Full templates, currencies and countries vary.
- Optional Gmail sync uses an owner-authorized desktop OAuth client. Optional carrier refresh uses EasyPost with per-shipment confirmation and may incur fees. Amazon Logistics uses merchant updates or manual delivery entry. No scheduled job, third-party account or live tracker is required.
- Reminders appear on the dashboard. Browser alerts are opt-in while the tab is open. Calendar downloads work while the app sleeps. They need replacing when a date changes. Return and credit progress can come from merchant updates or your edits. You confirm receipt of the credit yourself.
- The owner ledger and sample data are separate from the Box folder and gift demo. Each installation has its own private SQLite files. Run on loopback or behind authenticated Sprite access. Do not expose this single-owner server publicly.

## Try the December 31 scenario

1. Start in **Demo**. The headphones qualify under an extended holiday rule. The scarf is final sale. Open any purchase to inspect the exact source lines.
2. Select **Add delivery proof**. The camera moves to first place. The $240 purchase is on its last day and the eligible purchase value rises from $129 to $369.
3. Open the camera, check the dates, then **Create draft**. Edit or copy the request. **Remove delivery proof** resets the demo.
4. On a configured private Sprite, choose **Box** to scan the [demo folder you set up](docs/box.md). Demo controls never edit Box. The deployed scenario uses December 31, 2026 as a clearly labelled simulated date.

## Local development

Use Node 26 or Node 24.12+ with npm. All dependencies for the dashboard are local. Box access is optional.

```sh
npm ci
npm run build
npm start
# Open http://127.0.0.1:3190
```

For hot reload, leave the API running and use `npm run dev` in another terminal. The Vite development server forwards API calls to port 3190. The production service runs Node directly with built-in SQLite and no runtime package installation. Local databases, caches and review artifacts are ignored by Git.

| Command | Purpose |
| --- | --- |
| `npm run demo` | Exercise both fixture states in the terminal |
| `npm test` | Run provider mocks, return rules, ledger and HTTP integration tests |
| `npx playwright install chromium` | Install Chromium once if needed, or export CHROMIUM_PATH for an existing compatible headless shell |
| `npm run verify` | Build, type-check, run unit and integration tests, then test the production client with mocked providers, real browser OCR and three viewport widths |
| `npm run replay` | Write review/Second-Thoughts.html, a self-contained synthetic replay with networking disabled |
| `npm run gmail:connect -- /path/to/desktop-client.json` | Optional interactive read-only Gmail setup on the local computer |
| `npm run sync` | One local refresh of configured Gmail and already registered open shipments. No new trackers. |
| `npm run bundle` | After verification, package the built client and selected source, tests and fixtures in .data/release.tar.gz |

## Architecture

- **Purchase records** — `src/ledger.ts` commits validated imports and changes to SQLite. Each action checks the displayed revision. The ledger is bounded to 3,000 facts and 3 MB per workspace. The local grant, if configured, and purchase data are plaintext on disk. Keep `.data/` private. One mailbox per ledger.
- **Order evidence** — `src/merchants.ts` recognizes selected US English templates for Amazon, eBay, Walmart and Temu. `src/lifecycle.ts` matches items and parcels, calculates deadlines and derives return, shipping and refund reminders. `src/tracking.ts` validates carrier responses. Unsupported return terms and ambiguous matches need review.
- **Dashboard** — [TanStack Start SPA mode](https://tanstack.com/start/latest/docs/framework/react/guide/spa-mode), React, Motion, and [Animate UI primitives](https://animate-ui.com/docs/primitives) for accessible tooltips and the animated total. The responsive interface uses original SVG illustrations. See [upstream component license](docs/Animate-UI-LICENSE).
- **HTTP service** — `src/http.ts` serves the prerendered shell and static assets, validates same-origin requests and exposes scan, decision and draft endpoints. The managed Sprite URL must stay private. There is no separate application login.
- **Agent** — `src/agent.ts` separates receipt and policy evaluation from the targeted search for missing delivery confirmations. It rechecks the complete inventory before making a Box draft. Failed, interrupted, superseded and expired scans block drafts. Successful decisions and quoted evidence are kept in the last two SQLite snapshots per mode. A fresh scan recomputes the decisions.
- **Connector** — `src/box.ts` uses Fly's Box gateway to read a single configured folder. Fly handles the Box OAuth credential. It checks two inventories around version-pinned downloads, retries one concurrent change and rejects ambiguous pagination. The [setup guide](docs/box.md) covers permissions, the separate one-time fixture uploader and reproducible deployment.
- **Decision rules** — `src/returns.ts` validates dates, applies exclusions and holiday overrides, and calculates the final inclusive date using calendar days. Conflicts stay in review. Values use USD cents. Drafts use a template so no model can invent an order number.

### Model boundary

The live service makes **zero model calls**. The included prose delivery confirmation was processed once with a ChatGPT-authenticated local [Codex CLI](https://developers.openai.com/codex/noninteractive/). The resulting structured claim in fixtures/prose/verified.json is keyed to that exact file. The service verifies both original lines and their meaning against a narrow set of delivery phrases, then displays the original evidence. Edited prose cannot reuse a previous result.

To try another short fictional delivery notice with your own ChatGPT login, start from fixtures/prose/delivery.txt. Keep the supported phrasing in src/proof.ts. This explicit command sends that text to Codex and consumes subscription usage. It does not upload login credentials to Fly.

```sh
mkdir -p .data
node scripts/extract.ts path/to/fictional-delivery.txt > .data/extra-proof.json
# Check the returned fields, then set PROOF_CACHE to this extra file at startup.
```

The original Demo and Box scans still require the text format in fixtures/initial and fixtures/added. These two modes use one item per store/order and one policy per store. Unsupported content stops the scan. Remove BOX_DEMO_DATE to use the actual store date at the next Box scan. The personal Purchases view handles multi-item orders, PDFs and images independently.

See [verification notes](docs/verification.md) and the [architecture and example return decisions](PLAN.md).
