import { useRef, useState } from 'react';
import type { RepaymentError } from './repaymentService';

interface Callbacks {
  onSuccess: () => void;
  onError: (e: RepaymentError) => void;
}

/**
 * Runs ONE repayment action at a time and decides how a failure is shown.
 *  - A second tap while the first is running does nothing (a ref changes at once; a render does not).
 *  - A connection problem or unknown failure (`outcomeUnknown`) may have been saved: the dialog stays open with the message so the SAME
 *    action can be tried again (the ids and versions are unchanged, so a repeat is safe).
 *  - Any other refusal (someone answered first, your rights changed, the trip was archived) closes the dialog and shows the database's
 *    refusal on the page; the lists are re-read automatically so the screen then shows the truth.
 */
export function useGuardedAction(onDone?: (message: string) => void) {
  const submitting = useRef(false);
  const [pageError, setPageError] = useState<RepaymentError | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);

  function run(start: (cb: Callbacks) => void, message: string, close: () => void) {
    if (submitting.current) return;
    submitting.current = true;
    setPageError(null);
    setDialogError(null);
    start({
      onSuccess: () => {
        submitting.current = false;
        close();
        onDone?.(message);
      },
      onError: (e) => {
        submitting.current = false;
        if (e.outcomeUnknown) setDialogError(e.message);
        else {
          close();
          setPageError(e);
        }
      },
    });
  }

  return { run, pageError, dialogError, clearErrors: () => (setPageError(null), setDialogError(null)), setPageError };
}
