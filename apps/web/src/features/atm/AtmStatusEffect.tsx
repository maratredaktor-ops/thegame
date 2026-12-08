import { useCallback, useEffect, useRef, useState } from "react";
import type { AtmStatus } from "@sbs/contracts";
import type { AtmStatusChange } from "../../transport/world";
import { playAtmSound } from "./atm-sound";
import "./atm-status-effect.css";

export interface AtmEffect {
  revision: number;
  status: AtmStatus;
}

export function useAtmEffects() {
  const [effects, setEffects] = useState<ReadonlyMap<string, AtmEffect>>(new Map());
  const timers = useRef(new Set<number>());

  useEffect(() => {
    const activeTimers = timers.current;
    return () => activeTimers.forEach((timer) => window.clearTimeout(timer));
  }, []);

  const showAtmChanges = useCallback((changes: AtmStatusChange[], revision: number) => {
    setEffects((current) => new Map([
      ...current,
      ...changes.map(({ bankId, status }) => [bankId, { revision, status }] as const),
    ]));
    for (const status of new Set(changes.map((change) => change.status))) playAtmSound(status);

    // Keep the cue available for both views while their CSS animations run.
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      setEffects((current) => new Map([...current].filter(([, effect]) => effect.revision !== revision)));
    }, 1000);
    timers.current.add(timer);
  }, []);

  return { effects, showAtmChanges };
}

export function AtmStatusEffect({ effect, status }: { effect?: AtmEffect; status: AtmStatus }) {
  if (effect?.status !== status) return null;
  return <span key={effect.revision} className="atm-status-effect" data-atm-effect={status} aria-hidden="true" />;
}
