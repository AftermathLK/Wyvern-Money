import { config } from "zod/v4/core";

// Runs in the browser before anything else of the app. Zod tries once whether it may build faster checks from text (`new Function`);
// the page's policy (`src/lib/http/csp.ts`) refuses that, and Zod then does without. Not asking keeps the browser's list of refused
// things empty, so one that matters stands out.
config({ jitless: true });
