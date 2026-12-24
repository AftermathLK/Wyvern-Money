# Notifications and push

The bell in the top bar opens the **notification drawer**. The app writes a notification when something needs
your attention: a large transaction, a budget at 80% or over, a bill due, a low balance ahead, a subscription
that went up or renews soon, a sync that failed,
a backup that failed, a security change.

## In the drawer

- Filter by type, **load older**, delete one, or **clear read**. New items appear live.
- Each notification links to the page it's about. Security notices can't be turned off.
- `#notifications` in the address opens the drawer directly.

## Choose what you get

**Settings → Notifications** holds your preferences for each type, plus:

- **Quiet hours**: pushes wait until quiet hours end, then arrive together as one summary. Security notices still
  come through right away.
- **Low balance ahead**: the line and the **Days ahead** window (see [Budget, bills and forecast](budget-bills-and-forecast.md#low-balance-warnings)).
- **Subscriptions**: when a subscription's charge goes up (within two weeks of the first higher charge), and a
  week before a yearly or half-yearly one renews (see [Subscriptions](budget-bills-and-forecast.md#subscriptions)).
- **Fees and interest**: when a new fee or interest charge posts, such as an overdraft, late or ATM fee (once per charge;
  not for a fee given back or a home loan's interest). See [Reports → Fees](reports.md#fees).
- **Refunds**: when a deposit that may be a refund you're expecting arrives, and when one is past its date with nothing
  back yet (once per due date). Only the person who marked the charge gets these. See [Refunds and cards](refunds-and-cards.md).
- **Collection prices**: when a collection item's daily market price crosses the price you set (at or above, or
  below), once per crossing. Only the person who set it gets these. See [Investments → Collections](investments.md#collections).
- The **large transaction** threshold, and the budget and bill alerts.

Shared accounts notify every member who can see them; personal account notifications go only to their owner.

## Push to a phone

Push notifications (and installing the app) need **HTTPS**. Plain `http://` on your home network doesn't
register the background service that delivers them.

1. Open the app at its HTTPS address (see [Running on Unraid](running-on-unraid.md#https)).
2. In **Settings → Notifications**, use the push devices card to turn on push for this device, and allow
   notifications when your browser asks.
3. Press **Send test to all** to confirm.

Each phone or browser is a separate device. Use **Remove device** on the same card when you replace a phone. Apple and
Google's push services sometimes drop old subscriptions; the app then removes that device and tells you, in the app and on your
other devices, so you can turn push on again there. An internet outage at home never removes one: alerts start arriving again by
themselves, and what came up meanwhile is waiting in the app's notification list.

## How often

- Alerts are checked every 10 minutes by default (`NOTIFY_CRON`).
- The **digest** job runs every hour and sends a summary when there's a digest to send. If the server was off on Monday
  (weekly) or the 1st (monthly), it comes on the first day the server is back.
- The same alert isn't sent twice for the same thing (the app remembers what it sent). A pending charge that posts is the same
  charge. A second large charge or fee of the same amount is not: you're told, and the alert says which day the other one was.
- If one kind of alert can't be worked out, the others still go out. That one is tried again every hour for the rest of the day,
  and **Settings → System** shows the job as failed with the kind's name.

## Tips

- Turn on push for the owner and the people who pay bills; leave the rest off to avoid noise.
- If nothing arrives, check quiet hours, then the device list, then whether you're on plain `http://`.

---

## Under the hood

- Engine: `src/lib/notify/` (`notify()` checks preferences, quiet hours and dedupe; `push.ts` uses `web-push` and
  prunes 404 and 410 endpoints, and ones refused 10 times in a row with nothing delivered for a week; `vapid.ts` makes or reuses VAPID keys; `jobs.ts` runs the alerts and digests).
- Jobs: `notifications` (`NOTIFY_CRON`, default `*/10 * * * *`) and `digests` (hourly). Both are in the System page.
  Fee alerts ride on the new-transaction scan (type `fee`, dedupe `fee:<transaction>:<cents>`); refund alerts on each person's
  daily routine (type `refund`, dedupe `refund-back:<refund>:<deposit>` and `refund-late:<refund>:<date>`); collection
  price alerts too (type `collectible`, pref `notify_collectibles`, dedupe `collectible:<item>:<above|below>:<price day>`).
- Service worker: `public/sw.js` (`pushsubscriptionchange`, `/api/push/resubscribe`). Bump `VERSION` in `sw.js` when
  the worker changes.
- VAPID keys: from `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` if set, otherwise generated and encrypted in
  `system_settings`. Changing them drops every device subscription.
