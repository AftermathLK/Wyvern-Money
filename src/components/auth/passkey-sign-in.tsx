"use client";

import { browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
import { AlertCircle, Fingerprint } from "lucide-react";
import { useState, useSyncExternalStore, useTransition } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { beginPasskeySignInAction, finishPasskeySignInAction } from "@/lib/actions/passkeys";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import { noSubscription, passkeyPromptError } from "./passkey-messages";

const canUsePasskeys = () => window.isSecureContext && browserSupportsWebAuthn();

/** "Sign in with a passkey", under the password form. Only offered where browsers allow passkeys. */
export function PasskeySignIn({ next }: { next?: string }) {
  const supported = useSyncExternalStore(noSubscription, canUsePasskeys, () => null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (supported === null) return null;
  if (!supported) {
    return <p className="text-center text-xs text-muted-foreground">Passkey sign-in works on the secure (https) address.</p>;
  }

  function signIn() {
    setError(null);
    startTransition(async () => {
      const begin = await callAction(() => beginPasskeySignInAction(), NO_ANSWER_READ);
      if (!begin.ok) return void setError(begin.error);
      let response: unknown;
      try {
        response = await startAuthentication({ optionsJSON: begin.data });
      } catch (err) {
        return void setError(passkeyPromptError(err, false));
      }
      // Signed in, the action redirects; only a refusal comes back.
      const done = await callAction(() => finishPasskeySignInAction({ response, next }), NO_ANSWER_READ);
      if (done && !done.ok) setError(done.error);
    });
  }

  return (
    <div className="grid gap-3">
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-hairline" /> or <span className="h-px flex-1 bg-hairline" />
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Button type="button" variant="outline" className="h-9" onClick={signIn} disabled={pending}>
        {pending ? <Spinner /> : <Fingerprint />} Sign in with a passkey
      </Button>
    </div>
  );
}
