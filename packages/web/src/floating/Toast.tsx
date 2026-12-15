/**
 * Toast (`#toast`, `role=status`): imperative notifications, e.g.
 * `toast("Saved")`. A new toast replaces the current one and restarts the
 * 2.6 s auto-dismiss timer (prototype behaviour). A sticky toast
 * (`toast(msg, { sticky: true })`, issue #472: the version switch wait)
 * stays up until it is replaced or the page goes away.
 */
import { useEffect, useRef, useState } from "react";

let notify: ((msg: string, opts?: { sticky?: boolean }) => void) | null = null;

/**
 * Imperative toast used across the app: `toast("Saved")`. Pass
 * `{ sticky: true }` for a toast that stays up until it is replaced
 * (an error toast replaces it with the normal auto-dismiss); the page
 * going away clears it.
 */
export function toast(msg: string, opts?: { sticky?: boolean }): void {
  notify?.(msg, opts);
}

export function Toast(): React.JSX.Element {
  const [msg, setMsg] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    notify = (m, opts) => {
      setMsg(m);
      window.clearTimeout(timer.current);
      timer.current = opts?.sticky ? undefined : window.setTimeout(() => setMsg(null), 2600);
    };
    return () => {
      notify = null;
      window.clearTimeout(timer.current);
    };
  }, []);

  return (
    <div id="toast" role="status" hidden={msg === null}>
      {msg}
    </div>
  );
}
