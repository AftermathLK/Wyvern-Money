# Getting started

## The first owner (`/setup`)

On a new install the database has no users, so the app opens **/setup**.

1. Enter the household name, your name, your email, and a password of **at least 12 characters** that
   mixes at least three of: lowercase, uppercase, digits, symbols.
2. Submit. You are signed in as the **owner**, and `/setup` locks for good.

Only one owner exists. Keep the password in a password manager: the owner's password is also required for
household backups and restores (see [Backups and restore](backups.md)).

## Adding members

Members join with an **invite link**. Only the owner and admins can create one.

1. Go to **Settings → Household → Invite links**.
2. Enter the person's email, pick a role, and pick how long the link lasts (24 hours, 3 days or 7 days).
3. Copy the link and send it yourself. The app does not send email.
4. The person opens `/invite/…`, sets a password (at least 12 characters), and is signed in.

You can revoke an unused link from the same card. Pending invites are not part of backups.

## Roles

| Role | What it allows |
| --- | --- |
| **Owner** | Everything an admin can, and alone: inviting admins, backups and restores, and signing in through a reverse proxy. There is exactly one. |
| **Admin** | Household administration: bank provider setup, members, invites, the AI, and the keys for home values and graded cards. |
| **Member** | Their own accounts and whatever is shared with them. |

Roles are about running the household, not about accounts. Each account belongs to the person who added it, whatever their role: only
they can share it, archive it or delete it. A role never grants access to someone's personal accounts, not even the owner's. See [Privacy model](privacy-model.md).

## Two-factor sign-in

Turn on 2FA for every person, especially if the app is reachable from outside your home.

1. Go to **Settings → Account → Two-factor**, press **Set up 2FA** and confirm with your password.
2. Scan the QR code with an authenticator app (any TOTP app works).
3. Enter the 6-digit code to confirm, within 15 minutes.
4. **Save the 10 recovery codes** somewhere safe. Each works once, and they are the only way in if you lose
   the phone.

At sign-in, after your password you enter the current code (or a recovery code).

Turning 2FA on or off signs your other devices out. While it's on, changing your password and every backup step
(download, restore, nightly backups) ask for a current code too.

Too many wrong passwords for one email or one network address (5 in a row) locks sign-in there for 15 minutes. So do 30
wrong tries within 15 minutes over one connection, whatever addresses they claim to come from.

Forgot a password, or lost both the phone and the recovery codes? Whoever runs the server can
[set a new password](troubleshooting.md#a-forgotten-password).

## Passkeys

A passkey signs you in with your fingerprint, face or the device's PIN instead of your password and code.

1. Open Wyvern Money at its **secure (https) address** (with Tailscale, the `https://….ts.net` one), not
   `http://192.168…`. Browsers don't allow passkeys on a plain http or IP address.
2. Go to **Settings → Account → Passkeys → Add a passkey**, name it, and confirm with your password (and your
   current 2FA code, if 2FA is on).
3. The device asks for your fingerprint, face or PIN. Done.

Next time, choose **Sign in with a passkey** on the sign-in page. A passkey counts as both your password and your
code, because the device itself checked it's you.

- A passkey works only on the address it was added on. Settings shows each one's address.
- Passkeys saved to iCloud Keychain or Google Password Manager show **Synced** and work on your other devices
  signed in to the same account.
- Your password keeps working; it's the way back in if you lose the device.
- Up to 10 per person. Nobody else sees yours, whatever their role. Adding or removing one sends you a notice;
  if you didn't do it, remove the passkey and change your password.
- Removing one in Settings stops it from working here. The device may still list it: delete it there too.

## Signing in from a phone

![Overview, Transactions, Forecast and Goals on a phone](../images/phones.webp)

- Open the app's address in the phone's browser and sign in.
- **Installing the app** (adding it to the home screen) and **push notifications** need **HTTPS**. Plain
  `http://` on your home network works for everything else, but without the install and push features.
  See [Running on Unraid](running-on-unraid.md#https) for the options.
- A session ends **30 days** after you sign in. **Settings → Account** lists your sessions and has **Sign out other
  devices** (your AI access tokens stay; revoke them under Data & backup, and a password change revokes them all).

## First steps after sign-in

1. **Settings → Household**: check the currency everything is added up in (see
   [Accounts in another currency](connecting-accounts.md#accounts-in-another-currency)) and the default split for shared costs.
2. **Accounts**: link a bank (see [Connecting accounts](connecting-accounts.md)) or add a manual account.
3. **Import** older history if you have statements (see [Importing](importing.md)).
4. **Review one by one** (Overview's Needs review card): go through the first transactions that need a category
   (see [Overview and transactions](overview-and-transactions.md)).
   A charge you always share can get a split rule (see [Categories, rules and AI](categories-rules-and-ai.md)).
5. **Settings → Data & backup**: turn on nightly backups (see [Backups and restore](backups.md)).

---

## Under the hood

- Setup and sign-in: `src/app/(auth)/setup`, `src/app/(auth)/login`, `src/lib/auth/` (scrypt passwords,
  DB sessions stored as SHA-256 of the cookie token, TOTP with replay protection, lockout after 5 failures in
  15 minutes). A 2FA setup under way is kept in memory for the session that gave the password (`totp-setup.ts`).
- A visitor's address: `src/lib/http/client-address.ts` (the last `X-Forwarded-For` entry) and `peer-address.ts` (the
  connection's own address, which can't be made up).
- Invites: `src/lib/actions/invites.ts`, `src/components/settings/invites-card.tsx`, page
  `src/app/(auth)/invite/[token]/`.
- Roles live in `households` members; authorization is in `src/lib/auth/dal.ts`. Account isolation is in
  `src/lib/auth/access.ts`.
