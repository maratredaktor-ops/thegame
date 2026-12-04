import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { voiceGrantPath, voiceGrantSchema } from "@sbs/contracts";
import type { CommunicationsState } from "@sbs/contracts";
import type { Room, Track } from "livekit-client";
import type { CommunicationAction } from "../../transport/world";

interface MediaSession {
  room: Room;
  microphoneSource: Track.Source;
  input?: MediaStreamTrack;
  acquiring?: Promise<void>;
  audio: Map<HTMLMediaElement, string>;
}

export function useVoice(
  voice: CommunicationsState["voice"],
  muted: string[],
  audioHost: RefObject<HTMLDivElement | null>,
  send: (action: CommunicationAction) => void,
) {
  const [available, setAvailable] = useState(false);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const [error, setError] = useState("");
  const session = useRef<MediaSession>(undefined);
  const desired = useRef(false);
  const mutedLatest = useRef(muted);
  mutedLatest.current = muted;
  const sendLatest = useRef(send);
  sendLatest.current = send;
  const roomId = voice?.room;
  const mode = voice?.mode;

  useEffect(() => {
    setAvailable(false);
    setPlaybackBlocked(false);
    setError("");
    if (!roomId || !mode) return;
    const abort = new AbortController();
    let joined: MediaSession | undefined;
    let published = false;
    let heardPeer = false;
    let toldServer = false;

    function fail(reason: "audio" | "microphone") {
      if (abort.signal.aborted) return;
      setAvailable(false);
      setError(reason === "microphone" ? "Микрофон недоступен. Проверьте разрешение браузера." : "Голосовое соединение недоступно.");
      if (mode === "direct") sendLatest.current({ type: "call.failed", callId: roomId!, reason });
    }

    function readyForCall() {
      if (mode !== "direct" || !published || !heardPeer || toldServer || abort.signal.aborted) return;
      toldServer = true;
      sendLatest.current({ type: "call.ready", callId: roomId! });
    }

    async function connect() {
      try {
        const [response, sdk] = await Promise.all([
          fetch(voiceGrantPath, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ room: roomId }), signal: abort.signal,
          }),
          import("livekit-client"),
        ]);
        if (!response.ok) throw new Error("Голосовая комната недоступна");
        const grant = voiceGrantSchema.parse(await response.json());
        if (abort.signal.aborted) return;
        const room = new sdk.Room();
        const active: MediaSession = { room, microphoneSource: sdk.Track.Source.Microphone, audio: new Map() };
        joined = active;
        session.current = active;

        room.on(sdk.RoomEvent.TrackSubscribed, (track, _publication, participant) => {
          if (abort.signal.aborted || track.kind !== sdk.Track.Kind.Audio) return;
          const element = track.attach();
          element.dataset.voicePeer = participant.identity;
          element.muted = mutedLatest.current.includes(participant.identity);
          active.audio.set(element, participant.identity);
          audioHost.current?.append(element);
          heardPeer = true;
          readyForCall();
        });
        room.on(sdk.RoomEvent.TrackUnsubscribed, (track) => {
          for (const element of track.detach()) {
            active.audio.delete(element);
            element.remove();
          }
        });
        room.on(sdk.RoomEvent.AudioPlaybackStatusChanged, () => {
          if (!abort.signal.aborted) setPlaybackBlocked(!room.canPlaybackAudio);
        });
        room.on(sdk.RoomEvent.Reconnecting, () => {
          if (abort.signal.aborted) return;
          if (active.input) active.input.enabled = false;
          desired.current = false;
          setAvailable(false);
        });
        room.on(sdk.RoomEvent.Reconnected, () => {
          if (abort.signal.aborted) return;
          if (mode === "direct" && active.input) active.input.enabled = true;
          setAvailable(true);
        });
        room.on(sdk.RoomEvent.Disconnected, () => fail("audio"));

        await room.connect(grant.url, grant.token);
        if (abort.signal.aborted) {
          await room.disconnect();
          return;
        }
        setPlaybackBlocked(!room.canPlaybackAudio);
        if (mode === "direct") {
          try {
            await openMicrophone(active, () => !abort.signal.aborted && session.current === active, true);
            published = true;
            readyForCall();
          } catch {
            fail("microphone");
            return;
          }
        }
        if (!abort.signal.aborted) setAvailable(true);
      } catch {
        fail("audio");
      }
    }

    void connect();
    return () => {
      abort.abort();
      desired.current = false;
      if (session.current === joined) session.current = undefined;
      joined?.input?.stop();
      joined?.audio.forEach((_participant, element) => element.remove());
      void joined?.room.disconnect();
    };
  }, [audioHost, mode, roomId]);

  function stopTalking() {
    desired.current = false;
    const active = session.current;
    if (mode === "local" && active?.input) active.input.enabled = false;
  }

  useEffect(() => {
    if (mode !== "local") return;
    function release() {
      desired.current = false;
      const input = session.current?.input;
      if (input) input.enabled = false;
    }
    const checkVisibility = () => { if (document.hidden) release(); };
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", checkVisibility);
    return () => {
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", checkVisibility);
    };
  }, [mode]);

  useEffect(() => {
    session.current?.audio.forEach((peerId, element) => { element.muted = muted.includes(peerId); });
  }, [muted]);

  function startTalking() {
    const active = session.current;
    if (mode !== "local" || !available || !active) return;
    desired.current = true;
    if (active.input) {
      active.input.enabled = true;
      return;
    }
    active.acquiring ??= openMicrophone(active, () => session.current === active, false)
      .then(() => { if (active.input) active.input.enabled = desired.current && session.current === active; })
      .catch(() => { if (session.current === active) setError("Микрофон недоступен. Проверьте разрешение браузера."); })
      .finally(() => { active.acquiring = undefined; });
  }

  return {
    available, error, playbackBlocked, startTalking, stopTalking,
    unblock: () => { void session.current?.room.startAudio().catch(() => setPlaybackBlocked(true)); },
    setMute(peerId: string, muted: boolean) {
      session.current?.audio.forEach((peer, element) => { if (peer === peerId) element.muted = muted; });
    },
  };
}

async function openMicrophone(session: MediaSession, active: () => boolean, enabled: boolean) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const track = stream.getAudioTracks()[0];
  if (!track) throw new Error("Микрофон не найден");
  track.enabled = false;
  if (!active()) {
    track.stop();
    return;
  }
  // Store the track before publishing so cleanup also covers in-flight publication.
  session.input = track;
  try {
    await session.room.localParticipant.publishTrack(track, { source: session.microphoneSource });
    track.enabled = enabled && active();
  } catch (error) {
    track.stop();
    session.input = undefined;
    throw error;
  }
}
