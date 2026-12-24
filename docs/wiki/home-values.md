# Home values

A house is a **manual real-estate account**. Its balance is what you think it's worth, and the app can
keep that number up to date.

## Set up a house

1. **Accounts → Add account**, choose **Manual**, and pick the type **Real estate**. Enter the name and the
   current value.
2. Open the account's **⋯** menu and choose **Settings…** or the balance dialog, and fill in the **property
   address**.
3. Use the **Zillow** or **Redfin** links in the dialog to look up the home yourself. Redfin's opens a DuckDuckGo search of redfin.com, since
   Redfin has no address to link to.

## Why the app doesn't read Zillow or Redfin

Zillow and Redfin don't offer an API for individuals, and their terms forbid automated reading. So the app
never scrapes them. It only links to them, and you copy the number in if you want it.

## Automatic estimates (RentCast, optional)

[RentCast](https://www.rentcast.io) offers an automated valuation for an address. To use it:

1. An owner or admin pastes a RentCast API key under **Settings → Household → Home values**.
   The key is stored encrypted and never shown again.
2. Set the **monthly cap** for lookups. The default is **40**. RentCast bills lookups past its plan instead of
   refusing them, so the app stops at your cap. Check RentCast's site for its current plan and allowance.
3. In the property dialog, press **Get an estimate now**, or switch on **Update every month from RentCast**. Monthly
   updates run each day for houses that are due, 30 days after the last estimate. A failed lookup waits a week.

The estimate sets the account's balance and is saved as an estimate, so history shows it.

**What leaves your server:** only the address. Property details and balances stay in the app.

## Tips

- Keep the mortgage as its own loan account. The house is an asset and the mortgage a liability, so net worth
  is right.
- The estimate is a model, not an appraisal. Update the number by hand when you have a real one (an appraisal,
  a sale).
- If the cap is reached, the estimate is refused until next month; nothing is charged.

---

## Under the hood

- Property details: `accounts.metadata.property` (written with `jsonb_set`). Logic: `src/lib/property/info.ts`
  (plain) and `src/lib/property/valuation.ts` (RentCast AVM, the monthly cap as an atomic counter, a non-200 answer
  gives the lookup back, the daily job).
- Key: `valuation_settings` (AES-GCM, AAD `valuation-api-key:<householdId>`; in backup `SECRETS`). Job:
  `property-values` at `40 6 * * *`.
