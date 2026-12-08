import type { AtmStatus } from "@sbs/contracts";

let audio: AudioContext | undefined;

export function unlockAtmAudio(event: Event) {
  if (!event.isTrusted || !window.AudioContext) return;
  audio ??= new AudioContext();
  if (audio.state !== "running") void audio.resume().catch(() => undefined);
}

function tone(
  context: AudioContext, start: number, duration: number,
  frequency: number, endFrequency: number, volume: number, type: OscillatorType,
) {
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, start);
  oscillator.frequency.exponentialRampToValueAtTime(endFrequency, start + duration);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(volume, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  oscillator.connect(gain).connect(context.destination);
  oscillator.start(start);
  oscillator.stop(start + duration);
}

export function playAtmSound(status: AtmStatus) {
  if (audio?.state !== "running") return;
  const start = audio.currentTime + 0.015;
  if (status === "out_of_service") {
    tone(audio, start, 0.18, 245, 105, 0.16, "triangle");
    tone(audio, start, 0.08, 792, 610, 0.045, "sine");
    return;
  }

  // C major arpeggio with a soft major chord under the final note.
  tone(audio, start, 0.16, 523.25, 523.25, 0.09, "triangle");
  tone(audio, start + 0.08, 0.16, 659.25, 659.25, 0.09, "triangle");
  tone(audio, start + 0.16, 0.18, 783.99, 783.99, 0.09, "triangle");
  tone(audio, start + 0.25, 0.32, 1046.50, 1046.50, 0.10, "triangle");
  tone(audio, start + 0.25, 0.27, 659.25, 659.25, 0.05, "sine");
  tone(audio, start + 0.25, 0.27, 783.99, 783.99, 0.045, "sine");
}
