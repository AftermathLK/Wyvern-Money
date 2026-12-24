/**
 * Sets a new password for someone who can't sign in any more. Only for whoever runs the server: it works on the database
 * directly and asks for no password of the app. It signs the person out everywhere, revokes their AI tokens and sends them a
 * notice. The new password is typed here (never given on the command line, where the shell would remember it).
 *   npm run password:reset            asks whose; or add their email: -- someone@example.com
 * Docker: docker exec -it wyvern-money node dist/scripts/reset-password.mjs
 */
import { existsSync } from "node:fs";
import type { ResetPerson } from "../src/lib/auth/password-reset";

if (existsSync(".env")) process.loadEnvFile(".env");

const HELP = `Sets a new password for someone who can't sign in any more.

  node dist/scripts/reset-password.mjs            asks whose
  node dist/scripts/reset-password.mjs <email>    that person's

It asks for the new password; don't put it on the command line.`;

const things = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return 0;
  }
  if (args.length > 1 || args[0]?.startsWith("-")) {
    console.error(HELP);
    return 2;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error("This needs a terminal to type in. With Docker, add -it: docker exec -it wyvern-money node dist/scripts/reset-password.mjs (with Compose: docker compose exec app node dist/scripts/reset-password.mjs)");
    return 2;
  }

  const { closeDb, db } = await import("../src/lib/db");
  const { peopleToReset, pickPerson, setForgottenPassword } = await import("../src/lib/auth/password-reset");
  const { validatePasswordStrength } = await import("../src/lib/auth/password");
  const { ask, PromptCancelled } = await import("../src/lib/auth/terminal-prompt");
  try {
    const people = await peopleToReset(db);
    if (!people.length) {
      console.log("Nobody has an account here yet. Open the app in a browser to set it up.");
      return 1;
    }

    let person: ResetPerson | null = args[0] ? pickPerson(people, args[0]) : null;
    if (args[0] && !person) console.log("Nobody here signs in with that email.");
    if (!person) {
      const several = new Set(people.map((p) => p.householdId)).size > 1;
      console.log("\nWho needs a new password?\n");
      people.forEach((p, i) => console.log(`  ${i + 1}. ${p.name}, ${p.email} (${p.role}${several ? `, ${p.household}` : ""}${p.isActive ? "" : ", deactivated"})`));
      console.log("");
      while (!person) {
        person = pickPerson(people, await ask("Their number or email (Ctrl+C to stop): "));
        if (!person) console.log("That's not on the list.");
      }
    }

    console.log(`\nA new password for ${person.name} (${person.email}). What you type isn't shown.\n`);
    let password = "";
    while (!password) {
      const typed = await ask("New password: ", { hidden: true });
      const problems = validatePasswordStrength(typed, person);
      if (problems.length) console.log(`${problems.join(" ")}\n`);
      else if ((await ask("The same again: ", { hidden: true })) !== typed) console.log("Those two were different.\n");
      else password = typed;
    }

    let turnOffTwoFactor = false;
    if (person.twoFactor) {
      console.log("\nTwo-factor sign-in is on: a code from their authenticator app, or one of their recovery codes, is still needed.");
      turnOffTwoFactor = /^y(es)?$/i.test((await ask("Have they lost both, so it should be turned off? [y/N] ")).trim());
    }

    const done = await setForgottenPassword(db, person.id, password, { turnOffTwoFactor });

    console.log(`\nDone. ${person.name} signs in with the new password from now on.`);
    console.log(`Ended: ${things(done.sessions, "sign-in", "sign-ins")}, ${things(done.aiTokens, "AI token", "AI tokens")}.`);
    if (done.twoFactorOff) console.log("Two-factor sign-in is off. Turn it on again under Settings → Account.");
    if (person.passkeys) console.log(`Their ${things(person.passkeys, "passkey still works", "passkeys still work")}. Remove any that is lost under Settings → Account.`);
    if (!person.isActive) console.log("The account is deactivated: an owner or admin has to activate it before they can sign in.");

    try {
      const { notify } = await import("../src/lib/notify/engine");
      await notify({
        householdId: person.householdId,
        userIds: [person.id],
        type: "security",
        severity: "warning",
        title: "Your password was reset on the server",
        body: `Someone with access to the server set a new password for you${done.twoFactorOff ? " and turned two-factor sign-in off" : ""}. Your devices were signed out. If you didn't ask for this, talk to whoever runs the server.`,
        url: "/settings",
        bypassQuietHours: true,
      });
    } catch {
      console.log("The notice telling them about it couldn't be sent, so tell them yourself.");
    }
    return 0;
  } catch (err) {
    if (!(err instanceof PromptCancelled)) throw err;
    console.log("Stopped. Nothing was changed.");
    return 130;
  } finally {
    await closeDb();
  }
}

main().then(
  (code) => process.exit(code),
  async (err) => {
    // Never the error itself: a failed query's message carries its values, the password's hash among them.
    const { loggableError } = await import("../src/lib/log-error");
    console.error("[reset-password] could not finish:", loggableError(err));
    process.exit(1);
  },
);
