# Second Thoughts · Architecture and release plan

**Which package is arriving next, what do I need to decide today, and did my refund land?**

Second Thoughts is a private post-purchase agent. It follows an item from the first order confirmation through delivery, a return decision, shipping it back and confirming the credit. Each step keeps the evidence behind it. It never buys, submits a return, contacts a seller or signs into a marketplace.

[Run locally](README.md) · [Receipt and Gmail setup](docs/mail.md) · [Shipment and refund rules](docs/lifecycle.md) · [Box](docs/box.md) · [Verification](docs/verification.md)

## Release scope · December 31, 2026

| Priority | Capability | Acceptance condition |
| --- | --- | --- |
| P0 | Read-only Gmail | One opt-in scan of recent transactional mail. Check sender authentication, bound reads, skip unknown formats, avoid saving raw messages, deduplicate repeat imports. |
| P0 | Amazon, Walmart, eBay and Temu | Recognize US English receipts and updates in USD. Match merchant, order and item. Accept manual entry and corrections when information is missing. |
| P0 | Shipment tracking | Split a single order across parcels. Show ETA, carrier state and confirmed delivery time separately. Register an EasyPost tracker only after the owner selects the parcel and confirms sharing. |
| P0 | Return deadlines | Prefer the seller’s explicit per-item date. Otherwise require a documented window and purchase or delivery anchor. Mark conflicts for review and explain the next step. |
| P1 | PDF and screenshot imports | Read selectable PDF text locally. OCR scanned pages and PNG/JPEG images. Let the owner review the text before importing. |
| P1 | Reminders | Surface the next action, flag upcoming deadlines, allow opt-in desktop alerts and export an individual calendar event. Recompute on new evidence and day changes. |
| P1 | Returns and refunds | Track requests, ship-back dates, shipment, merchant-issued credits, partial credits and owner-confirmed receipt. Preserve a pending ship-back obligation after advance credit. |
| P2 | Later | Optional browser extension for order-specific terms, price changes and warranty dates. Add further markets only with currency, locale and policy tests. |

## Runtime and trust boundaries

```mermaid
flowchart TD
    UI[Private TanStack Start dashboard] --> |Review text or edit| API[Node HTTP service]
    PDF[PDF.js and Tesseract.js in browser] --> |Editable text| UI
    UI --> |Explicit Gmail sync| API
    API --> L[Purchase ledger]
    Job[Optional local sync command] --> L
    L --> |Read-only token| G[Gmail list and get]
    G --> M[Merchant parsers]
    L --> |Reviewed receipt| M
    M --> E[Normalized evidence]
    L --> |Owner-approved shipments| C[EasyPost tracker]
    C --> E
    E --> R[Match orders and parcels]
    R --> D[Per-item deadlines and refund stages]
    L <--> S[(SQLite)]
    D --> UI
    D --> I[Calendar export and local reminders]
    API --> B[Original gift investigation]
    B --> |Read one folder| F[Fly Box gateway]
    B --> T[(Separate scan snapshots)]
```

The private Sprite runs the same built client and Node service as the local app. Restrict its URL to admins. Local development binds to loopback. The service assumes one trusted owner and has no additional login. Keep tokens in private server configuration. The built client, static replay, test fixtures and release archive contain no live credentials. There are no runtime model calls.

### Four views, three independent clocks

| View | Source and persistence | Clock |
| --- | --- | --- |
| Purchases | Real imports and edits in the owner ledger in `.data/purchases.sqlite` | Actual date in `STORE_TIMEZONE`, default America/Los_Angeles |
| Sample orders | Separate resettable ledger. Five synthetic items exercise all four parsers. Gmail disabled and delivery simulated. | December 31, 2026 |
| Demo | Reversible local gift fixtures. SQLite retains the last two scans. | December 31, 2026 |
| Box | Fly connector to one dedicated folder, stored separately from Purchases. | Configured timezone or explicit `BOX_DEMO_DATE` for the hackathon |

A change to a sample never touches the owner's purchases or Box. The original offline HTML replay only bundles the synthetic gift scenario. No remote credential or personal record is needed to try the new sample flow on the running app.

## Data path

1. **Collect.** A desktop [Google OAuth consent flow](https://developers.google.com/identity/protocols/oauth2/native-app) requests only `gmail.readonly`. This grant permits reading the mailbox. The application issues a filtered [message search](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list) for the four merchants and transactional subjects, initially over 90 days. Each run checks up to 50 messages. Later scans overlap the previous successful scan by one hour. A partial scan saves the continuation privately and offers another batch. The next incremental range starts only when that scan finishes. No messages are modified. Separately, owners can paste text or review local [PDF.js](https://mozilla.github.io/pdf.js/examples/) and [Tesseract.js](https://github.com/naptha/tesseract.js/blob/master/docs/local-installation.md) output before import.
2. **Normalize.** `src/merchants.ts` understands selected plain text, HTML and Order or ParcelDelivery JSON-LD. It validates merchant-specific order IDs and explicit fields. The Gmail adapter also checks the sender domain and Gmail authentication summary. Unknown formats are skipped. A fact has provenance, an excerpt, identifiers and only the fields the evidence supports. Keep amounts in integer USD cents and calendar days in ISO format.
3. **Match.** Identity uses merchant, order and normalized item name. Distinct items can travel separately. One shared tracking code may deliver several items. A general order notice needs a unique target before it can set an item-specific deadline or refund. Keep unassigned notices for later reconciliation. Identical units with the same name share a line. Multiple tracking numbers for one line require owner review.
4. **Track.** On first confirmation, send only tracking code and optional carrier to [EasyPost](https://docs.easypost.com/docs/trackers). The operation can incur a fee. Save its tracker ID server-side for later reads. Match the response to the shipment. Show estimates as estimates. Delivery requires a dated merchant notice, a verified delivery scan, or an owner entry. Amazon Logistics and unsupported carriers use the merchant or manual path.
5. **Decide.** Apply the [item rules](docs/lifecycle.md). Fixed seller deadlines outrank generic durations. Day zero is the confirmed anchor. Missing, incompatible or contradictory evidence stays in review. A store name alone cannot determine holiday eligibility, seller exceptions or a return window. The last day is inclusive. Use the original timestamp where available and calendar arithmetic for the date. Never infer delivery from an ETA or a shipping notice.
6. **Follow up.** A request replaces the return deadline with a shipping obligation. The next check after shipping is the promised refund date or a personal seven-day follow-up. An issued refund still needs owner confirmation. A partial credit leaves the difference open. Only the owner can confirm money received. The app has no bank integration.
7. **Remind.** On each view, derive the next action from current evidence. The dashboard highlights a return or ship-back deadline within three days. Overdue refund checks remain visible. Opt-in browser notifications run in the open Purchases tab. Downloadable [iCalendar](https://www.rfc-editor.org/rfc/rfc5545.html) events have a stable item and action identifier, with alerts up to three days ahead. Calendar files are snapshots. Replace an imported event manually when a date changes.

### Persistence, failure handling and cost

- `src/ledger.ts` maintains bounded SQLite state per workspace. Network work happens outside the write transaction. Every mutation must match the displayed revision and writes with a compare-and-swap. Failed syncs preserve the previous state. The client must refresh after a concurrent change. Removed item IDs are retained as hashes to suppress accidental Gmail reimports.
- Store structured facts, short evidence excerpts, tracker references and a sync cursor. Discard raw mail, attachments and original receipt files. The database and any local OAuth grant are private plaintext files. Treat backups accordingly. No cross-account sharing.
- On-demand sync avoids scheduled Sprite wakes. For unattended updates, an owner can schedule `npm run sync` on a local machine with the same ledger. It reads configured Gmail and refreshes previously registered open shipments. It never enrolls a shipment or turns on a scheduler. A separate local database does not mirror the Sprite. Public webhooks and Gmail push infrastructure are deferred.
- Enforce bounded receipts, same-origin JSON mutations, restrictive resource loading and sanitized provider errors. No user-supplied connector URLs, credentials or clocks. Personal imports do not change the Box adapter’s text-only contract.

### API

| Route | Contract |
| --- | --- |
| `GET /api/purchases?sample=0` | Current items, attached and unmatched evidence, reminders, connection availability, timezone and revision. Use `sample=1` for synthetic orders. |
| `POST /api/purchases` | Require `sample`, `revision` and one action. Import text, add or edit an item, remove it, dismiss an unmatched notice, sync Gmail, check tracking or reset samples. |
| `GET /api/purchases/:id/reminder.ics` | Require the current workspace flag and revision. Reject obsolete reminders. |
| `POST /api/scans`, `GET /api/returns`, `GET /api/returns/:id` | Original Demo and Box investigations. Show changes and quoted source lines. |
| `POST /api/returns/:id/draft` | Recheck the scan, freshness and Box inventory before preparing a copyable request. |

## Verification and rollout

Run the Node tests and Chromium against local provider doubles first. Include an order split across two parcels, repeated syncs, invalid sender and OAuth state, conflicting proof, exceptions, late credits, imported PDFs and real screenshot OCR. Exercise the production interface at 1360, 390 and 320 CSS pixels. Check keyboard and clipboard behavior, calendar download, reduced motion, accessibility, persistence and failure recovery.

Build a release from an explicit allowlist. Rehearse the extracted archive without installed runtime dependencies. Then use one short private Sprite session to deploy, run the packaged Node tests, confirm the sample lifecycle and recheck the real Box folder. Stop the proxy and verify suspension. Keep Gmail, carrier, bank and seller activity synthetic until the owner enables the relevant integration. See [recorded results](docs/verification.md).

## Original Hack-mas demonstration

Use fictional stores, plain text files and a visible simulation date of December 31, 2026. Start with three purchases in one Box folder. The owner wants to return all three.

| Gift | Evidence | Expected action |
| --- | --- | --- |
| Headphones, $129 | Receipt dated Dec 1. Standard terms allow 14 days. A holiday exception for December purchases allows requests through Jan 5, including headphones. | Show Jan 5 and cite the exception alongside the standard rule. |
| Scarf, $35 | Receipt explicitly says final sale. The same store policy excludes final sale even during holidays. | Explain the exclusion. Omit from the actionable total. |
| Camera, $240 | Different store. Requests due within 14 calendar days after delivery, delivery day zero. Only the order date is available. | Ask for proof of delivery. Never substitute the order date. |

Now add a delivery confirmation for the camera dated December 17 with a matching order ID. Refresh. The camera moves to the top with **$240 due today**. The total purchase value still eligible for a request rises from $129 to $369. Show the source lines and a copyable draft with order ID, item, delivery date and request. Never promise a refund.

This one change demonstrates why the agent needs persistent state and access to new documents. The useful result is catching a deadline the owner could have missed.

### Box investigation

The [Box adapter](docs/box.md) lists the configured folder, reads version-pinned files and checks the inventory again before publishing. It accepts up to 25 direct UTF-8 text files, each at most 64 KiB. An incomplete inventory keeps the previous scan visible, suppresses its total and blocks drafts. A pending refresh or a scan over 15 minutes old also blocks Box drafts.

The rules in `src/returns.ts` check the receipt, policy scope, exclusions and any holiday override. A delivery-based decision can trigger a second pass for matching proof. A local ChatGPT-authenticated Codex run produced one cached prose claim for a specific synthetic file. The service verifies the file digest and literal supporting lines. No ChatGPT credential is deployed.
