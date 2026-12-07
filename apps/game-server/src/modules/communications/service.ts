import { randomUUID } from "node:crypto";
import type {
  ChatMessage, CommunicationCommand, CommunicationResult, CommunicationsState, ReportReason,
} from "@sbs/contracts";

type Call = {
  id: string;
  members: [string, string];
  stage: "ringing" | "connecting" | "active";
  deadline: number;
  ready: Set<string>;
};
type EndReason = NonNullable<NonNullable<CommunicationsState["call"]>["reason"]>;
type State = {
  playerId: string;
  sessionId: string;
  link?: string;
  inside: boolean;
  listening: boolean;
  muted: Set<string>;
  messages: ChatMessage[];
  results: Map<string, CommunicationResult>;
  zone?: string;
  localZone?: string;
  finished?: CommunicationsState["call"];
};
interface CallActivity {
  type: "call.connected" | "call.finished";
  at: number;
  playerId: string;
  sessionId: string;
  objectId: string;
  result: string;
}
type Report = { id: string; reporterId: string; peerId: string; reason: ReportReason; sentAt: number };

export function createCommunications(options: {
  audioConfigured: boolean;
  canEnter(playerId: string, at: number): boolean;
  locate(playerId: string, at: number, inside: boolean): string | undefined;
  publish(playerId: string, link: string, snapshot: CommunicationsState): void;
  retire(room: string): void;
  onCallActivity?(activity: CallActivity): void;
}) {
  const people = new Map<string, State>();
  const calls = new Map<string, Call>();
  const localRooms = new Map<string, string>();
  const reports: Report[] = [];
  let sequence = 0;

  function voice(state: State): CommunicationsState["voice"] {
    const call = calls.get(state.playerId);
    if (call && call.stage !== "ringing") return { room: call.id, mode: "direct" };
    const room = state.localZone && localRooms.get(state.localZone);
    if (room) return { room, mode: "local" };
  }

  function publish(state: State) {
    if (!state.link) return;
    const call = calls.get(state.playerId);
    options.publish(state.playerId, state.link, {
      type: "comms.state", sequence: ++sequence, messages: state.messages, muted: [...state.muted],
      zone: state.zone, listening: state.listening, audioConfigured: options.audioConfigured,
      call: call ? {
        id: call.id, peerId: call.members.find((id) => id !== state.playerId)!,
        status: call.stage === "ringing" ? (call.members[0] === state.playerId ? "outgoing" : "incoming") : call.stage,
      } : state.finished,
      voice: voice(state),
    });
  }

  function reconcile(at: number, changed = new Set<State>()) {
    const rotated = new Set<string>();
    for (const state of people.values()) {
      const zone = state.link ? options.locate(state.playerId, at, state.inside) : undefined;
      const call = calls.get(state.playerId);
      const local = options.audioConfigured && state.listening && (!call || call.stage === "ringing") ? zone : undefined;
      if (state.zone !== zone || state.localZone !== local) changed.add(state);
      if (state.localZone && state.localZone !== local) rotated.add(state.localZone);
      state.zone = zone;
      state.localZone = local;
    }

    for (const zone of rotated) {
      const room = localRooms.get(zone);
      if (room) options.retire(room);
      localRooms.delete(zone);
    }
    for (const state of people.values()) {
      if (!state.localZone) continue;
      if (!localRooms.has(state.localZone)) localRooms.set(state.localZone, randomUUID());
      if (rotated.has(state.localZone)) changed.add(state);
    }
    for (const state of changed) publish(state);
  }

  function recordCall(call: Call, state: State, type: CallActivity["type"], at: number, result: string) {
    options.onCallActivity?.({
      type, at, playerId: state.playerId, sessionId: state.sessionId, objectId: call.id, result,
    });
  }

  function finish(call: Call, reason: EndReason, changed: Set<State>, at: number) {
    if (call.stage !== "ringing") options.retire(call.id);
    for (const id of call.members) {
      calls.delete(id);
      const state = people.get(id)!;
      state.finished = { id: call.id, peerId: call.members.find((member) => member !== id)!, status: "ended", reason };
      changed.add(state);
      recordCall(call, state, "call.finished", at, reason);
    }
  }

  function apply(state: State, command: CommunicationCommand, at: number, changed: Set<State>): string | undefined {
    const id = state.playerId;
    switch (command.type) {
      case "chat.local":
      case "chat.direct": {
        const peer = command.type === "chat.direct" ? people.get(command.peerId) : undefined;
        if (command.type === "chat.direct" && (!peer || peer === state)) return "peer_unavailable";
        if (command.type === "chat.local" && !state.zone) return "zone_unavailable";
        const message = {
          id: command.commandId, from: id, peerId: peer?.playerId, zone: peer ? undefined : state.zone,
          text: command.text, sentAt: at,
        };
        const recipients = peer ? [state, peer] : [...people.values()].filter((p) => p.link && p.zone === state.zone);
        for (const recipient of recipients) {
          recipient.messages = [...recipient.messages.slice(-49), message];
          changed.add(recipient);
        }
        return;
      }
      case "voice.listen":
        if (command.enabled && !options.audioConfigured) return "audio_unavailable";
        state.listening = command.enabled;
        changed.add(state);
        return;
      case "voice.location":
        if (command.inside && !options.canEnter(id, at)) return "arrival_required";
        state.inside = command.inside;
        changed.add(state);
        return;
      case "voice.mute":
        if (!people.has(command.peerId) || command.peerId === id) return "peer_unavailable";
        if (command.muted) state.muted.add(command.peerId);
        else state.muted.delete(command.peerId);
        changed.add(state);
        return;
      case "comms.report":
        if (!people.has(command.peerId) || command.peerId === id) return "peer_unavailable";
        reports.push({ id: randomUUID(), reporterId: id, peerId: command.peerId, reason: command.reason, sentAt: at });
        if (reports.length > 100) reports.shift();
        return;
      case "call.start": {
        if (!options.audioConfigured) return "audio_unavailable";
        const peer = people.get(command.peerId);
        if (!peer?.link || peer === state) return "peer_unavailable";
        if (calls.has(id) || calls.has(peer.playerId)) return "caller_busy";
        const call: Call = {
          id: randomUUID(), members: [id, peer.playerId], stage: "ringing", deadline: at + 30_000, ready: new Set(),
        };
        calls.set(id, call);
        calls.set(peer.playerId, call);
        changed.add(state).add(peer);
        return;
      }
    }

    const call = calls.get(id);
    if (!call || call.id !== command.callId) return "call_unavailable";
    if (command.type === "call.decline" || command.type === "call.accept") {
      if (call.stage !== "ringing" || call.members[1] !== id) return "call_unavailable";
      if (command.type === "call.decline") {
        finish(call, "declined", changed, at);
      } else {
        call.stage = "connecting";
        call.deadline = at + 20_000;
        for (const member of call.members) changed.add(people.get(member)!);
      }
    } else if (command.type === "call.end") {
      finish(call, call.stage === "ringing" ? "cancelled" : "ended", changed, at);
    } else if (command.type === "call.failed" && call.stage !== "ringing") {
      finish(call, command.reason, changed, at);
    } else if (command.type === "call.ready" && call.stage === "connecting") {
      call.ready.add(id);
      if (call.ready.size === 2) {
        call.stage = "active";
        call.deadline = Infinity;
        for (const member of call.members) {
          const participant = people.get(member)!;
          changed.add(participant);
          recordCall(call, participant, "call.connected", at, "ok");
        }
      }
    } else {
      return "call_unavailable";
    }
  }

  function disconnect(playerId: string, link: string, at: number) {
    const state = people.get(playerId);
    if (!state || state.link !== link) return;
    state.link = undefined;
    state.listening = false;
    state.inside = false;
    const changed = new Set<State>();
    const call = calls.get(playerId);
    if (call) finish(call, "disconnected", changed, at);
    reconcile(at, changed);
  }

  return {
    connect(playerId: string, sessionId: string, link: string, at: number) {
      let state = people.get(playerId);
      if (state?.link && state.link !== link) disconnect(playerId, state.link, at);
      if (!state || state.sessionId !== sessionId) {
        state = { playerId, sessionId, inside: false, listening: false, muted: new Set(), messages: [], results: new Map() };
        people.set(playerId, state);
      }
      state.link = link;
      reconcile(at, new Set([state]));
    },

    disconnect,

    expire(playerId: string, sessionId: string, at: number) {
      const state = people.get(playerId);
      if (state?.sessionId !== sessionId) return;
      if (state.link) disconnect(playerId, state.link, at);
      people.delete(playerId);
    },

    advance(at: number) {
      const changed = new Set<State>();
      for (const call of new Set(calls.values())) {
        if (call.deadline <= at) finish(call, "timeout", changed, at);
      }
      reconcile(at, changed);
    },

    needsUpdates() { return [...people.values()].some((state) => state.link); },

    execute(playerId: string, link: string, command: CommunicationCommand, at: number): CommunicationResult {
      const state = people.get(playerId);
      if (!state || state.link !== link) {
        return { type: "comms.result", commandId: command.commandId, ok: false, error: "comms_not_connected" };
      }
      const cached = state.results.get(command.commandId);
      if (cached) return cached;
      const changed = new Set<State>();
      const error = apply(state, command, at, changed);
      const result: CommunicationResult = { type: "comms.result", commandId: command.commandId, ok: !error, error };
      state.results.set(command.commandId, result);
      reconcile(at, changed);
      return result;
    },

    allowsRoom(playerId: string, sessionId: string, room: string) {
      const state = people.get(playerId);
      return !!state?.link && state.sessionId === sessionId && voice(state)?.room === room;
    },

    reports() { return reports; },
  };
}
