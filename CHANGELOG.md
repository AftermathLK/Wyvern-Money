# Changes

What's new in each version, newest first. The middle number goes up when there is something new, the last one when it is only fixes.

A version that **changes the database** says so. Going back from one also needs the copy you took before the update:
[Updating](docs/wiki/installing.md#updating).

## 0.1.0 (2026-12-25)

The first version, with an image that is ready to download, for Intel, AMD and ARM.

One household uses Wyvern Money every day, but it is young and bugs may exist: check its figures against your bank, and keep backups.

- **What it does:** [the README](https://github.com/AftermathLK/Wyvern-Money#what-it-does) has the list, and pictures.
- **Installing:** [step by step](https://github.com/AftermathLK/Wyvern-Money/blob/main/docs/wiki/installing.md), or on
  [Unraid](https://github.com/AftermathLK/Wyvern-Money/blob/main/deploy/unraid/README.md). The two files below are all that Docker Compose needs.
- **The image:** `ghcr.io/aftermathlk/wyvern-money:0.1.0`. With GitHub's command line tool you can check that it was made from this code:
  `gh attestation verify oci://ghcr.io/aftermathlk/wyvern-money:0.1.0 --repo AftermathLK/Wyvern-Money`
