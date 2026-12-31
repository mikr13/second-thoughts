# Purchase imports

## Try an order offline

Open **Purchases**, select **Add a receipt** and import [amazon.txt](../fixtures/orders/amazon.txt). This synthetic order has two items. The throw carries a fixed return date. The lamp has an estimated delivery and a return period that starts on delivery. Then paste this example as another receipt.

```text
Amazon
Order #114-0027000-0062000
Tracking number: 1Z999AA10123456784
Delivered: 2026-12-23T13:30:00-08:00
```

The matching UPS code identifies just the lamp. Its last day becomes January 22, 2027. A second import of the same notice should leave the evidence unchanged. Additional fixtures cover [eBay](../fixtures/orders/ebay.txt), [Walmart](../fixtures/orders/walmart.txt) and [Temu](../fixtures/orders/temu.txt). All terms in these examples are fictional.

## Connect one Gmail account locally

Google's [Gmail scope guide](https://developers.google.com/workspace/gmail/api/auth/scopes) classifies `gmail.readonly` as restricted. The grant can read the entire mailbox. This application's search filters limit what it requests. Use an isolated personal instance and keep the database and grant private.

1. Follow the [Google setup guide](https://developers.google.com/workspace/gmail/api/quickstart/nodejs) to enable Gmail API, set the consent audience, add your test account if required, and download an OAuth **Desktop app** client JSON file. Keep it outside the project.
2. On the computer running the browser, run `npm run gmail:connect -- /path/to/desktop-client.json`. Open the printed Google URL on that computer within three minutes. Accept only read access for the intended account.
3. Restart the local server and select **Sync Gmail** → **Sync now** in the personal purchases view. To run one update from the same directory without the web server, use `npm run sync`. This command also refreshes previously registered shipments when configured. There is no background subscription by default.

The [Google desktop flow](https://developers.google.com/identity/protocols/oauth2/native-app) uses an ephemeral loopback port, state and S256 PKCE. The CLI creates `.data/gmail-grant.json` with mode `0600` and refuses to overwrite it. That file contains a refresh token in plaintext. Restrict access to the owner and keep it out of version control, recordings, bundles and logs. Access tokens are requested as needed. An existing grant can be located via `GMAIL_GRANT_FILE`. A short-lived `GMAIL_ACCESS_TOKEN` takes precedence if set and **must** be scoped to `gmail.readonly` by its issuer. The application cannot check that override's grant.

To disconnect, revoke the Google grant, remove the local grant file and unset the token override, then restart. Imported purchases stay in the ledger until removed. Keep one account per ledger. [Google's token expiration guidance](https://developers.google.com/identity/protocols/oauth2) explains why an external app in Testing may require authorizing again after seven days.

## What sync reads

- The [Gmail search query](https://developers.google.com/workspace/gmail/api/guides/filtering) narrows results to sender domains for these four merchants and transactional subject terms. It excludes sent mail, drafts, spam and trash. Search covers 90 days initially and includes an hour of overlap after the previous successful sync.
- Each run checks up to 50 distinct candidates across at most five [message list pages](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list). For more results, choose **Continue Gmail sync**. The server retains the next page token privately and advances the last complete sync only after the final page. The command-line summary reports `moreMail: true` while another batch remains. [Message reads](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get) use `format=full` and up to three concurrent GETs. The scan has a 45-second deadline and a 1 MiB response limit per request. A failed request leaves the previous ledger intact.
- Matching requires one allowed From address and a passing DMARC result for its exact domain in the first Gmail authentication summary. Missing authentication, unsupported senders and unrecognized message templates count as skipped. This check depends on Gmail's headers and cannot guarantee the accuracy of an order or seller's statement.
- The reader uses inline UTF-8 plain text or HTML from the [message payload](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages). It never follows links, runs scripts, fetches separate attachments or changes messages. It saves normalized fields and short excerpts. Gmail's receipt timestamp orders events. A separate explicit date is required for delivery.

## What the parser recognizes

**US, USD, English, one order per message.** Pasted or extracted text should include the merchant name and order number. The parser checks the expected number formats, including [eBay's 12 digits](https://www.ebay.com/help/selling/listing-your-items/listing-services-types?id=4058) and [Temu's PO prefix](https://www.temu.com/support/c3/support-f-66-s-169.html). It uses sender domains for direct mail, including [Temu's alternate domains](https://www.temu.com/support/c3/como-reconhecer-e-mails-fraudulentos-f-208-s-2039.html).

Use one field per line. Put the purchase date above the items and each item's price, dates, tracking and return terms below its name. Enter complete dates with a year. An ISO delivery timestamp with a UTC offset preserves the time. A line like `Delivered on December 19, 2026 at 2:03 PM` preserves the quoted time and a confirmed date without inferring a time zone. An estimate never confirms arrival.

The parser also understands selected [Order](https://developers.google.com/workspace/gmail/markup/reference/order) and [ParcelDelivery](https://developers.google.com/workspace/gmail/markup/reference/parcel-delivery) JSON-LD fields embedded in email. Coverage depends on the merchant's template. Missing details, duplicated item names, date ranges, fees, partial orders, quantities, international stores and shipping updates without an order number may require manual entry or correction. An issued refund remains pending until the owner confirms receipt.

## Mock verification

Run `node --test test/merchants.test.ts test/gmail.test.ts test/oauth.test.ts`. Tests use local fixtures, injected fetch responses and temporary dummy grants. They exercise the parser, Gmail pagination and limits, message authentication checks, order reconciliation, OAuth callback and token exchange, and file permissions. Live Gmail authorization and current merchant templates require a separate owner-approved trial.
