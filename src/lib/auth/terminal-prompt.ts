import { createInterface } from "node:readline";
import { Writable } from "node:stream";

/** Ctrl+C or Ctrl+D at a question. */
export class PromptCancelled extends Error {
  constructor() {
    super("Cancelled.");
  }
}

/** One question in a terminal. With `hidden` nothing typed or pasted is shown, not even how long it is. */
export function ask(
  question: string,
  { hidden = false, input = process.stdin, output = process.stdout }: { hidden?: boolean; input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    let muted = false;
    let answered = false;
    const shown = new Writable({
      write(chunk, _encoding, done) {
        if (!muted) output.write(chunk);
        done();
      },
    });
    const rl = createInterface({ input, output: shown, terminal: true, historySize: 0 });
    rl.on("close", () => {
      if (answered) return;
      output.write("\n");
      reject(new PromptCancelled());
    });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      if (hidden) output.write("\n");
      resolve(answer);
    });
    muted = hidden;
  });
}
