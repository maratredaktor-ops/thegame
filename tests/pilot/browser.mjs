export function instrumentPilot({ phrases, forceRelay }) {
  const clock = () => performance.timeOrigin + performance.now();
  const sockets = window.WebSocket;
  const peerConnections = new Set();
  const nativePeerConnection = window.RTCPeerConnection;
  const acknowledgements = new Map();
  const rendered = new Map();
  const transmitted = new Set();
  const silence = 0.006;
  let world;
  let comms;
  let lastActionId;
  let actionResult;
  let microphone;
  let context;

  window.WebSocket = class extends sockets {
    constructor(url, protocols) {
      super(url, protocols);
      if (new URL(url, location.href).pathname !== "/api/v1/worlds/winter-pilot/stream") return;
      this.addEventListener("message", ({ data }) => {
        if (typeof data !== "string") return;
        const message = JSON.parse(data);
        if (message.type === "snapshot" || message.type === "engineersChanged") world = message;
        if (message.type === "comms.state") comms = message;
        if (message.type === "commandResult" && transmitted.delete(message.commandId) && message.ok) {
          const at = clock();
          acknowledgements.set(message.revision, at);
          lastActionId = message.commandId;
        }
      });
    }
    send(data) {
      if (typeof data === "string" && new URL(this.url).pathname === "/api/v1/worlds/winter-pilot/stream") {
        const { type, commandId } = JSON.parse(data);
        if (["location.action", "inventory.collect", "inventory.deliver"].includes(type)) {
          transmitted.add(commandId);
          if (actionResult && !actionResult.commandId) {
            actionResult.commandId = commandId;
            actionResult.sentAt = clock();
          }
        }
      }
      return super.send(data);
    }
  };

  window.RTCPeerConnection = class extends nativePeerConnection {
    constructor(config) {
      super(forceRelay ? { ...config, iceTransportPolicy: "relay" } : config);
      peerConnections.add(this);
    }
    setConfiguration(config) {
      super.setConfiguration(forceRelay ? { ...config, iceTransportPolicy: "relay" } : config);
    }
    close() {
      peerConnections.delete(this);
      super.close();
    }
  };

  function audioContext() {
    context ??= new AudioContext();
    return context;
  }

  navigator.mediaDevices.getUserMedia = async () => {
    const audio = audioContext();
    await audio.resume();
    microphone ??= audio.createMediaStreamDestination();
    return new MediaStream([microphone.stream.getAudioTracks()[0].clone()]);
  };

  let lastRevision;
  new MutationObserver(() => {
    const revision = document.querySelector('output[aria-label="Ревизия"]')?.textContent;
    if (revision !== undefined && revision !== lastRevision) {
      lastRevision = revision;
      requestAnimationFrame(() => rendered.set(Number(revision), clock()));
    }
    if (actionResult?.commandId && actionResult.shownAt === undefined) {
      const output = document.querySelector(`output[aria-label="${CSS.escape(actionResult.label)}"]`);
      if (output?.textContent?.trim() === actionResult.text) actionResult.shownAt = clock();
    }
  }).observe(document, { subtree: true, childList: true, characterData: true });

  window.pilotProbe = {
    state: () => ({
      self: world?.self && { playerId: world.self.playerId, travel: world.self.travel },
      count: world?.engineers.length,
      comms: comms && { call: comms.call, voice: comms.voice },
      lastActionId,
      actionResult,
    }),
    watchResult: ({ label, text }) => { actionResult = { label, text }; },
    metrics: () => ({ acknowledgements: [...acknowledgements], rendered: [...rendered] }),
    async rtc() {
      const pairs = [];
      for (const connection of peerConnections) {
        const stats = await connection.getStats();
        const relayPolicy = connection.getConfiguration().iceTransportPolicy === "relay";
        const candidates = [...stats.values()];
        const gatheredRelays = candidates.filter((candidate) =>
          candidate.type === "local-candidate" && candidate.candidateType === "relay");
        for (const report of candidates) {
          if (report.type !== "transport" || !report.selectedCandidatePairId) continue;
          const pair = stats.get(report.selectedCandidatePairId);
          const local = pair && stats.get(pair.localCandidateId);
          if (!local) continue;
          // NAT can change the selected candidate address while retaining its TURN allocation.
          const mappedRelay = local.candidateType === "prflx" && local.relayProtocol &&
            Number.isInteger(local.port) && gatheredRelays.some((relay) =>
              relay.port === local.port && relay.protocol === local.protocol &&
              relay.relayProtocol === local.relayProtocol);
          pairs.push({
            local: local.candidateType,
            remote: stats.get(pair.remoteCandidateId)?.candidateType,
            protocol: local.relayProtocol,
            relayed: relayPolicy && (local.candidateType === "relay" || Boolean(mappedRelay)),
          });
        }
      }
      return pairs;
    },
    async speak(mode) {
      const audio = audioContext();
      await audio.resume();
      microphone ??= audio.createMediaStreamDestination();
      const bytes = Uint8Array.from(atob(phrases[mode]), (character) => character.charCodeAt(0));
      const buffer = await audio.decodeAudioData(bytes.buffer);
      const samples = buffer.getChannelData(0);
      const firstSample = samples.findIndex((sample) => Math.abs(sample) >= silence);
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.connect(microphone);
      const delay = 0.12;
      const at = clock() + (delay + Math.max(0, firstSample) / buffer.sampleRate) * 1000;
      source.start(audio.currentTime + delay);
      return { at, durationMs: (delay + buffer.duration) * 1000 };
    },
    async listen(peerId) {
      const element = [...document.querySelectorAll("audio[data-voice-peer]")]
        .find((audio) => audio.dataset.voicePeer === peerId);
      if (!(element?.srcObject instanceof MediaStream)) return;
      const audio = audioContext();
      await audio.resume();
      const source = audio.createMediaStreamSource(element.srcObject);
      const analyser = audio.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const deadline = performance.now() + 7000;
      try {
        while (performance.now() < deadline) {
          analyser.getFloatTimeDomainData(samples);
          if (samples.some((sample) => Math.abs(sample) >= silence)) return clock();
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      } finally {
        source.disconnect();
      }
    },
  };
}
