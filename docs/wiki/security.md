# Security

How Wyvern Money protects what's in it, what it doesn't protect, and what is up to you. Who in the household sees what is on its own page:
[Privacy model](privacy-model.md). To report a problem, see [SECURITY.md](../../SECURITY.md).

- [In short](#in-short)
- [Your part](#your-part)
- [Signing in](#signing-in)
- [What is encrypted, and what isn't](#what-is-encrypted-and-what-isnt)
- [What goes out, and what comes in](#what-goes-out-and-what-comes-in)
- [On the pages](#on-the-pages)
- [What it can't protect you from](#what-it-cant-protect-you-from)

## In short

- It runs on **your machine**. There is no company server behind it, no account with us, no ads and no usage statistics.
- It **can't move money**. Bank and brokerage connections only read.
- **Bank passwords never reach it.** You type them at Plaid, SimpleFIN or SnapTrade, which give the app a key to read with.
- Each person's accounts are **private until shared**, also from the owner and admins.
- Saved keys are encrypted, backups are encrypted, and passwords can't be read back by anyone.
- It has been checked many times, by its tests and by AI tools in several rounds of review, but **never by a professional security firm**. An AI also
  [wrote the code](../architecture.md#built-with-ai). Treat it
  accordingly: keep it at home.

## Your part

The most important things, in order:

1. **Keep it off the open internet.** From outside, use a VPN such as Tailscale or WireGuard
   ([how](installing.md#a-secure-address-https)). A finance app that strangers can't reach is one they can't attack.
2. **Finish `/setup` at once** after installing: whoever opens it first becomes the owner.
3. **Two-factor sign-in or a passkey for everyone**, under Settings → Account.
4. **Keep the secrets in a password manager**: `APP_ENCRYPTION_KEY`, the database password, and the backup passphrase. Never keep them
   beside the backups they open.
5. **Turn on nightly backups**, and copy them off the machine now and then ([Backups](backups.md)).
6. **Update now and then.** Only the newest version gets fixes, and an update also brings those of the libraries inside.
7. **Protect the server itself**: its administrator password, its updates, and who can open its shares. Whoever controls the server can
   read everything on it.

**If you must open it to the internet anyway:** HTTPS only, two-factor for everyone, a sign-in proxy (Authelia, Authentik or similar) in
front of the whole app, and automatic updates of that proxy.

## Signing in

| | |
| --- | --- |
| **Passwords** | At least 12 characters of three kinds. Stored only as a salted scrypt hash, which can't be turned back into the password. |
| **Guessing** | Five wrong tries in a row lock that email and that address for 15 minutes, across passwords, codes and passkeys. Thirty over one connection lock the connection, so made-up addresses don't help. |
| **Two-factor codes** | Any authenticator app. Each code works once; ten recovery codes, each works once too. |
| **Passkeys** | Fingerprint, face or device PIN, on an `https://` address. They count as both factors and can't be used on a look-alike site. |
| **Sessions** | End 30 days after signing in, whatever you do in between. Settings → Account lists yours and signs out other devices. The database holds only a fingerprint of each session, so a stolen copy can't sign in with it. |
| **Changes that matter** | Backups, restores, new passkeys, AI access and turning two-factor on or off ask for the password again, and the code when two-factor is on. |
| **You hear about it** | A new or removed passkey, an AI token, a downloaded backup, nightly backups switched on or off, a restore, and a password set on the server send a notice. |

**There is no "forgot password" on the sign-in page.** The app sends no email, and nobody in the household can read somebody's password or change it
for them, the owner included. Only whoever runs the server can set a new one, with
[a command there](troubleshooting.md#a-forgotten-password): it signs that person out everywhere and sends them a notice. Better not to need it: keep the
password in a password manager, and add a passkey as a second way in.

## What is encrypted, and what isn't

| What | How it's kept |
| --- | --- |
| Bank connection keys, provider keys, AI and other service keys, mailbox and Paperless passwords, two-factor secrets | Encrypted in the database (AES-256-GCM) with `APP_ENCRYPTION_KEY`, which is not in the database. The app never shows one again after saving. |
| Passwords, sessions, recovery codes, AI access tokens | Only a hash. |
| Household backups (`.wmbackup`) | The whole file is encrypted (AES-256-GCM) with a key made from your passphrase (scrypt). Without the passphrase nobody can open it, including you. |
| **Transactions, balances, names, notes** | **Not encrypted in the database.** The app has to add, sort and search them. |
| **Receipts and photos** | **Not encrypted** in their folder. |
| **Database dumps** you make for an update | **Not encrypted.** Keep them private and delete them when they've done their job. |

If someone might get at the disks, encrypt the disks (LUKS, an encrypted Unraid pool, BitLocker, FileVault).

## What goes out, and what comes in

Out go only the things you set up, each with as little as it needs: bank syncs, ticker symbols, a home's address for an estimate, a trading card's
name, push messages, and an AI if you connect one. The [full list](privacy-model.md#what-leaves-the-server) names each service and what
it is told.

- Bank, price and card services are reached over `https://` at their own fixed addresses, with the certificate checked.
- Addresses a person types (a mail server, Paperless) can't be used to look around your home network: only an owner or admin may allow one there.
- **Files are read in your browser.** CSV files, bank statements, paystubs and card photos are read on your device. Your server gets the rows
  or figures to compare them with what it has, and saves them once you confirm. Statements themselves aren't kept.
- **The AI is optional and only suggests.** It gets the bank's wording without its longer numbers, amounts and category names, never account names,
  balances, statements, paystubs or receipts, and a card's photo only when you press **Ask the AI**. A model on your own machine works too, and then none of it leaves the house.
- **An AI assistant you let in** ([AI access](ai-access.md)) can only read, only what you can see, and only until its token ends.
- **Alert emails** count only when the bank's signature on them checks out, so nobody can invent a purchase by writing to your mailbox.

## On the pages

- Pages load nothing from other sites, and the browser is told to refuse any script that isn't the app's own (a Content Security Policy with
  a new key for each page). The exception is Plaid's window while you link a bank.
- Other sites can't put the app in a frame, or have your browser change something in it behind your back.
- Uploaded files are recognized by their contents, photos lose their place and camera details, and none is shown in a way that could run something.
- Every request is checked on the server against what that person may see. Asking for something of somebody else's answers "unknown", the
  same as for something that doesn't exist.

## What it can't protect you from

- **Whoever runs the server.** Its administrator can read the database, give anyone a new password and change the app. In a household that's usually one trusted person; if
  that's not acceptable for someone's personal accounts, they shouldn't put them here.
- **The owner's backup** holds every member's data, personal accounts included. Members are told when one is
  downloaded and when nightly ones are switched on, not every night.
- **A device that's signed in and unlocked**, or one with malware on it.
- **The services you link.** Plaid, SimpleFIN, SnapTrade and the others have their own terms and their own security.
- **Losing the keys.** Nobody can recover a forgotten backup passphrase or `APP_ENCRYPTION_KEY`.

---

## Under the hood

- Rules for anyone changing the code: sections 4 and 8 of [CLAUDE.md](../../CLAUDE.md).
- Sign-in: `src/lib/auth/` (`password.ts`, `session.ts`, `rate-limit.ts`, `totp.ts`, `passkeys.ts`, `reauth.ts`, `password-reset.ts`). Who may see what: `src/lib/auth/access.ts`.
- Encryption of saved keys: `src/lib/crypto.ts`. Backups: `src/lib/backup/format.ts`.
- Page policy: `src/lib/http/csp.ts`, sent by `src/proxy.ts`. Addresses the server may call: `src/lib/http/destination.ts`.
- Tests of the privacy rules: `src/lib/db/actions.db.test.ts`, and the books check (`src/lib/books/check.ts`), which looks at every page as each member.
- The image runs as an ordinary user (uid 1001), and the database isn't published outside Docker's own network.
