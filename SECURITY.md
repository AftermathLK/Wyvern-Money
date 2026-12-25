# Security

Wyvern Money holds a household's finances, so please report a security problem **privately**, not in a public issue.

**How:** on this repository's page, open **Security → Report a vulnerability**. Say what you found, how to repeat it, and which
version you used (**Settings → System** shows it; the commit, if you built it yourself). Never send real financial data, keys, tokens or backups; the demo household is made for this.

This is a personal project kept up in spare time: there's no bounty and no promised response time, but security reports
come first. Fixes go into the newest version only, so keep your copy up to date.

## Running it safely

The short list; [Security](docs/wiki/security.md) explains how the app protects what's in it, and what it can't.

- Finish **/setup** before anyone else can reach the app: the first visitor to a new installation becomes its owner.
- Keep it off the public internet. Reach it through a VPN (WireGuard, Tailscale) or an HTTPS proxy limited to your network.
- Turn on two-factor sign-in or a passkey for every member.
- Keep `APP_ENCRYPTION_KEY` and the backup passphrase in a password manager, never beside the backups.
- Database dumps and the receipts folder aren't encrypted. Protect them like the finances they hold.
