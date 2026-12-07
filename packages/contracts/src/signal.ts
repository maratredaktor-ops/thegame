import type { PedestrianSignal } from "./world";

export function signalPhaseAt(signal: Pick<PedestrianSignal, "startsAt" | "phases">, now: number) {
  const cycleDuration = signal.phases.reduce((total, phase) => total + phase.durationSeconds * 1000, 0);
  const elapsed = now - signal.startsAt;
  let position = ((elapsed % cycleDuration) + cycleDuration) % cycleDuration;

  for (const phase of signal.phases) {
    const duration = phase.durationSeconds * 1000;
    if (position < duration) {
      return { allowPedestrians: phase.allowPedestrians, endsAt: now + duration - position };
    }
    position -= duration;
  }
  throw new Error("Нет фазы пешеходного светофора для указанного времени");
}
