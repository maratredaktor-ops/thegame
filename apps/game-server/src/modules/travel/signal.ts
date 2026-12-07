import { signalPhaseAt } from "@sbs/contracts";
import type { PedestrianSignal } from "@sbs/contracts";

export function nextCrossingStart(signal: PedestrianSignal, arrival: number, traversalMs: number) {
  let time = arrival;
  for (let index = 0; index <= signal.phases.length; index += 1) {
    const phase = signalPhaseAt(signal, time);
    if (phase.allowPedestrians && time + traversalMs <= phase.endsAt) return time;
    time = phase.endsAt;
  }
  throw new Error("Светофор не разрешает закончить переход: " + signal.id);
}
