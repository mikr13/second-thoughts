# Shipping, returns and refunds

This workspace covers US purchases in USD. It runs independently of the original Box gift demo. The sample ledger uses December 31, 2026. Personal purchases use the current calendar date in `STORE_TIMEZONE`, which defaults to `America/Los_Angeles`. Choose the timezone that applies to your deliveries.

## Check a shipment

1. Import a receipt or add a purchase. Include the tracking number and carrier when available.
2. Open the item. A merchant notice can update its estimated arrival or confirm delivery. A missing delivery date leaves a delivery-based return window in review. You can also record an observed delivery yourself.
3. For optional carrier checks, configure `EASYPOST_API_KEY` in the private server environment before startup. Use a production key only when you intend to register real shipments. Keep credentials out of shared files and the client. EasyPost distinguishes test and production credentials in its [authentication guide](https://docs.easypost.com/docs/authentication). A live tracking request may incur a charge under your plan.
4. Choose **Check tracking** and confirm the specific shipment. The first request sends the tracking code and optional carrier to EasyPost over HTTPS. Subsequent checks use the stored tracker ID. The app never sends order history, prices, email, addresses or receipt text to this endpoint. Removing a purchase locally does not delete a tracker previously registered with the provider.

The adapter calls `POST /v2/trackers` and `GET /v2/trackers/:id`. It checks the returned code, carrier when known, tracker ID and environment. The carrier can report an unknown status while waiting for a first scan. The ID is retained for a future check. Amazon Logistics and TBA codes stay on the merchant notice or manual path. Carrier availability varies. The implementation follows [EasyPost’s Tracker API](https://docs.easypost.com/docs/trackers).

An estimate remains an estimate even after the expected day passes. A delivery requires a delivered status and a single distinct delivery scan timestamp. We retain the timestamp and derive a calendar date from its local offset. For UTC scans, we use the configured timezone. Conflicting, future or pre-purchase deliveries fail verification. A failed check preserves the previous evidence. EasyPost may recycle tracking codes over time, so verify the order match when entering an older shipment. The service uses explicit refreshes and optional local sync. It has no public webhook or permanent polling process.

## How an item is matched

The identity consists of the merchant, order number and normalized item name. Case, whitespace and Unicode composition differences have no effect. Two identical units under a single name share one record. Distinct items in the same order can have separate tracking codes, delivery dates, deadlines and refund progress.

A notice without an item can match a single-item order or a known tracking code within that order. Carrier scans require a matching tracking code. One shared parcel may confirm delivery for several items. An ambiguous refund or item-specific deadline stays unmatched. Different merchants with the same order number never share evidence.

## Which date matters

An explicit item deadline takes precedence over a generic duration. A stated duration counts calendar days after its stated event, which is day zero. A missing anchor, contradictory dates or several shipment codes for one line require review. Owner-entered corrections take priority. A final-sale mark alone excludes an ordinary change-of-mind return. Defect claims and platform protection programs require separate review.

The app avoids guessing eligibility from the merchant name. Review the order or seller terms when a date is missing.

| US storefront | Evidence to check                                                                                                                                                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Amazon        | [Holiday guidance for 2026](https://www.aboutamazon.com/news/retail/amazon-holiday-return-policy) includes an Apple exception. Check the item in Your Orders.                                                                      |
| Walmart       | [Purchase History](https://www.walmart.com/help/article/cancel-items-or-orders/adc0dfb692954e67a4de206fb8d9e03a) lists the eligible date. Marketplace participation and category windows vary.                                     |
| eBay          | [Return guidance](https://www.ebay.com/help/buying/returns-refunds/return-item-refund?id=4041) distinguishes seller-specific change-of-mind terms from other claims.                                                               |
| Temu          | [US return policy](https://www.temu.com/return-and-refund-policy.html) uses purchase-based terms with exclusions and seller-specific electronics windows. Log the request on the day you make it or enter the actual ship-by date. |

## What reminders mean

- An open return has one reminder for its last day. The dashboard flags it during the final three days and on the day itself. Expired, excluded and uncertain windows have no active return reminder.
- Recording a request replaces the return reminder with a shipping reminder if a ship-by date exists. For Temu, an owner-logged request without an explicit date uses the earlier of 14 days after the logged request or the known item deadline. A pasted message’s import date never establishes the request date. A missed ship-by date stays visible.
- Marking a package sent changes the next check to the expected refund date. Without a date, a personal check-in falls seven days after the recorded event. A merchant’s issued refund still needs confirmation from the owner. Enter the cumulative credited amount if there are multiple deposits. A smaller credit than the known item price keeps a balance check open. Fees and differences between prices and actual credits need manual review.
- Early credit can arrive while a dated shipping obligation is still pending. In that case shipping remains the next reminder until you record the package as sent. Recording receipt of the full credit clears the refund follow-up.
- Changes apply on the next workspace refresh. A downloaded calendar event is a snapshot. Replace or remove it in your calendar when the obligation changes.

These are local records. No return request, shipping label, payment lookup or refund is initiated by changing a status.

## Reproduce without credentials

Run `node --test test/lifecycle.test.ts test/tracking.test.ts`. The tests use fixed dates and injected fetch responses. They never call a carrier or EasyPost. The sample USB-C hub also simulates a delivery locally.
