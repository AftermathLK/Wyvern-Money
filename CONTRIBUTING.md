# Contributing

Bug reports and small, focused changes are welcome. For anything bigger, open an issue first so we can agree on it.

**Never put real financial data in an issue, a test or a screenshot.** Use the demo household (`npm run db:seed`) or made-up
figures, and remove names, account numbers, addresses and tokens from logs. Security problems go the private way:
see [SECURITY.md](SECURITY.md).

## A bug report that helps

- What you did, what you expected, and what happened instead.
- The version (**Settings → System** shows it; the commit, if you built it yourself), and how you run it (Docker Compose, Unraid, from source).
- Whether the demo household shows it too.
- A lead worth adding: the output of `npm run books:check` and `npm run ledger:check` (they print counts, never amounts).

## Sending a change

1. Set it up as in the README's [Develop](README.md#develop) section.
2. Read [How it's built](docs/architecture.md) for the overview, then [CLAUDE.md](CLAUDE.md): the rules on money (whole cents, never floats), privacy between members, and section 8's
   checklist for new features.
3. Add a test beside the logic you change. Test data is always made up.
4. `npm run typecheck`, `npm run lint`, `npm test` and `npm run build` pass, and the pages you touched open without console errors.
   GitHub runs these on every change too, with the database tests and an installation with Docker Compose from scratch
   ([checks.yml](.github/workflows/checks.yml)).

By sending a change you agree that it is shared under the project's license, the [AGPL-3.0](LICENSE).
