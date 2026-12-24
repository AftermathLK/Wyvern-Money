# AI access

Let an AI assistant read your finances so you can ask it questions in plain words: "What did we spend on eating
out this year?", "Which subscriptions went up?", "How far are we under budget this month?". It works with any
assistant that speaks **MCP** (the Model Context Protocol), such as Claude Code, Claude Desktop and others.

- It **only reads**. Nothing can be changed through it: no categories, no budgets, no transactions.
- It reads **what you see** in the app, never more: another member's personal accounts are never included, whatever
  your role.
- Your **personal accounts stay out** unless you tick the box when you make the token.
- **Whatever it reads goes to the AI service you connect.** That company's privacy terms apply to it. It's off
  until you make a token.

## Making a token

1. Open Wyvern Money at its **secure (https) address** (with Tailscale, the `https://….ts.net` one).
2. Go to **Settings → Data & backup → AI access → Make a token**.
3. Name it after where it will live ("Claude on my laptop"), choose how long it lasts (30 days, 90 days or a year),
   and tick **Include my personal accounts** only if you want them read too.
4. Confirm with your password (and your current 2FA code, if 2FA is on).
5. **Copy the token now.** It's shown once and never again: Wyvern Money keeps only a fingerprint of it.

The card then shows the address to give the assistant, the token, and a ready line for Claude Code:

```
claude mcp add --transport http wyvern-money https://….ts.net/api/mcp --header "Authorization: Bearer dm_…"
```

Other apps: add a remote MCP server (it may be called "Streamable HTTP" or a "custom connector") with the address
`https://<your address>/api/mcp` and the header `Authorization: Bearer <the token>`.

The assistant must connect from a device that can reach Wyvern Money, such as a computer on your Tailscale network:

- **Works:** Claude Code, and Claude Desktop through its local setup file (`claude_desktop_config.json`, with a
  local bridge to the address), or any other app that connects from your own computer.
- **Doesn't work:** the Claude phone app, claude.ai and Claude Desktop's **Connectors**. They connect from Anthropic's
  servers, which can't reach your private address (nor any port but 443). The same goes for other web-only assistants.
  Don't put Wyvern Money on the public internet to make them work.

## What it can read

| Tool | What it gives |
| --- | --- |
| Accounts and balances | Each account you can see, its balance, and assets, liabilities and net worth |
| Net worth over time | Net worth at each month's end |
| Search transactions | Transactions by dates or month, words, account, category or direction (up to 200 at a time) |
| Income and spending by month | The Cash flow report's figures |
| Spending by category | The Categories report's figures, per category and group |
| Where the money went | Spending per merchant |
| The month's budget | Budgeted, used and available per category, and safe-to-spend |
| Investments | Holdings, value, gains and the mix by asset class |
| Bills coming up | Tracked bills and subscriptions due soon |

The figures are the same as the app's pages show: transfers between your own accounts and excluded transactions are
left out of income and spending, and another member's personal category shows as "<Name>'s personal".

It doesn't read paystubs, taxes, goals, bonuses, retirement plans, alert emails, receipts or settings.

## Stopping a token

A token stops working at once when:

- you press **Revoke** on it (Settings → Data & backup → AI access),
- it reaches its end date,
- you change your password,
- an admin uses **Sign out everywhere** for you, or deactivates you,
- the household is restored from a backup.

Making or revoking one sends you a notice. If you didn't make it, revoke it and change your password.

## Tips

- One token per app or device, so you can revoke one without touching the others. Up to 5 per person.
- Prefer the shorter lifetimes, and the `https://` address: over `http://` the token and what it reads cross your
  network unencrypted.
- Ask the assistant to "list my accounts" first: it then knows the account names and ids to search with.

## Keeping the token private

- The `claude mcp add` line saves the token in Claude Code's own settings in your home folder (`~/.claude.json`, its
  default "local" scope), not in any project. **Never add `--scope project`**: that writes the token into a `.mcp.json`
  file in the folder you're in, where it gets synced, committed, or shared along with the folder.
- Add it from a folder kept only for money questions (say `money-questions` in your home folder), not from a code
  project. The tools then exist only when Claude Code runs in that folder.
- Your shell may keep the command, token included, in its history. In PowerShell,
  `(Get-PSReadLineOption).HistorySavePath` shows the file: delete that line from it.
- Claude Code writes each conversation to its logs (`~/.claude/projects/`), what it read included. Sharing a
  conversation shares those figures. Never paste the token into a chat.
- If a token may have leaked, revoke it at once. It works from wherever the app can be reached: your home network, your VPN, and the whole
  internet if you have opened the app to it.

## Under the hood

- Endpoint: `POST /api/mcp` (`src/app/api/mcp/route.ts`), MCP over Streamable HTTP, stateless, answers as plain JSON
  (no event stream, no sessions; GET and DELETE answer 405). Protocol versions 2024-11-05 to 2025-11-25
  (`src/lib/mcp/protocol.ts`, plain): `initialize`, `ping`, `tools/list`, `tools/call`; older clients' batches too.
- Only `Authorization: Bearer dm_…` signs in: cookies are never read, so a web page can't borrow someone's session.
  A request with another site's `Origin` is refused (DNS rebinding). The route is outside the proxy matcher.
- Tokens: `ai_access_tokens` (migration 0027), SHA-256 of the token only, plus a short hint. 32 random bytes, so they
  can't be guessed. 120 requests a minute per token; wrong tokens from one address are refused for a minute after 10
  (a right token still gets in, so nobody can lock the others out). Not in household backups; a restore deletes them
  with the household's users.
- A token reads as its person (`AuthContext.via = "token"`); without personal accounts it carries `sharedOnly`,
  which `accessConditions` in `src/lib/auth/access.ts` turns into "shared accounts only" for every read.
- The tools (`src/lib/mcp/tools.ts`) call the same reads as the pages: `listAccessibleAccounts`, the Reports reads,
  `getBudgetMonth`, `getInvestmentsPageData`, `getUpcomingBills`, and `searchTransactionsForAi`
  (`src/lib/data/ai-access.ts`). Only the person's own and family categories can be searched for by name.
- Books check: each person's token, with and without personal accounts, reads exactly the accounts the access rule
  (written out in SQL) allows, and every transaction it lists is in one of them.
