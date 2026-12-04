import { useRef, useState } from "react";
import type { FormEvent } from "react";
import type { CommunicationsState, EngineerMarker, ReportReason } from "@sbs/contracts";
import type { CommunicationAction } from "../../transport/world";
import { useVoice } from "./useVoice";

const reasons: Record<ReportReason, string> = {
  abuse: "Оскорбления", disruption: "Помехи в связи", other: "Другое",
};
const callStatus = {
  incoming: "Входящий звонок", outgoing: "Ожидание ответа", connecting: "Подключение",
  active: "На связи", ended: "Звонок завершён",
};
const callEnd = {
  declined: "Звонок отклонён", cancelled: "Звонок отменён", timeout: "Время ожидания истекло",
  ended: "Звонок завершён", disconnected: "Связь с игроком потеряна",
  microphone: "Микрофон недоступен", audio: "Голосовое соединение недоступно",
};

interface Props {
  state?: CommunicationsState;
  connected: boolean;
  peers: EngineerMarker[];
  playerId: string;
  open: boolean;
  peerId: string;
  notice: string;
  onToggle: () => void;
  onPeer: (peerId: string) => void;
  send: (action: CommunicationAction) => void;
}

export function Communications({ state, connected, peers, playerId, open, peerId, notice, onToggle, onPeer, send }: Props) {
  const [channel, setChannel] = useState<"local" | "direct">("direct");
  const [message, setMessage] = useState("");
  const [report, setReport] = useState(false);
  const [reason, setReason] = useState<ReportReason>("abuse");
  const audioHost = useRef<HTMLDivElement>(null);
  const voice = useVoice(connected ? state?.voice : undefined, state?.muted ?? [], audioHost, send);
  const call = state?.call;
  const peer = peers.find((item) => item.id === peerId);
  const name = (id: string) => id === playerId ? "Вы" : (peers.find((item) => item.id === id)?.label ?? id);
  const callable = !call || call.status === "ended";
  const ready = connected && !!state;
  const rows = state?.messages.filter((item) => channel === "local" ? !item.peerId :
    item.peerId === (item.from === playerId ? peerId : playerId) &&
      (item.from === playerId || item.from === peerId)) ?? [];

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = message.trim();
    if (!text || !ready || (channel === "direct" && !peer) || (channel === "local" && !state?.zone)) return;
    send(channel === "local" ? { type: "chat.local", text } : { type: "chat.direct", peerId, text });
    setMessage("");
  }

  return (
    <section className="communications" aria-label="Связь">
      <div ref={audioHost} hidden />
      {call && (
        <div className="comms-call" aria-label="Прямой звонок">
          <strong>{name(call.peerId)}</strong>
          <output aria-label="Состояние звонка">{call.reason ? callEnd[call.reason] : callStatus[call.status]}</output>
          {call.status === "incoming" && (
            <div className="comms-controls">
              <button type="button" disabled={!ready} onClick={() => send({ type: "call.accept", callId: call.id })}>Принять</button>
              <button type="button" disabled={!ready} onClick={() => send({ type: "call.decline", callId: call.id })}>Отклонить</button>
            </div>
          )}
          {["outgoing", "connecting", "active"].includes(call.status) && (
            <button type="button" disabled={!ready} onClick={() => send({ type: "call.end", callId: call.id })}>Завершить звонок</button>
          )}
        </div>
      )}
      <button type="button" className="phone-button" aria-expanded={open} onClick={() => { voice.stopTalking(); onToggle(); }}>
        {open ? "Скрыть связь" : "Связь"}
      </button>
      {voice.playbackBlocked && <button type="button" onClick={voice.unblock}>Разрешить воспроизведение звука</button>}
      {voice.error && <p role="status">{voice.error}</p>}
      {notice && <p role="status">{notice}</p>}
      {open && (
        <>
          <div className="comms-controls">
            <button type="button" aria-pressed={channel === "direct"} onClick={() => setChannel("direct")}>Личный чат</button>
            <button type="button" aria-pressed={channel === "local"} onClick={() => setChannel("local")}>Локальный чат</button>
          </div>
          <label>
            Коллега
            <select value={peerId} onChange={(event) => onPeer(event.target.value)}>
              <option value="">Выберите коллегу</option>
              {peers.filter((item) => item.id !== playerId).map((item) =>
                <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          {peer && (
            <div className="comms-controls">
              <button type="button" disabled={!ready || !callable || !state?.audioConfigured}
                onClick={() => send({ type: "call.start", peerId })}>Позвонить</button>
              <button type="button" aria-pressed={state?.muted.includes(peerId) ?? false} disabled={!ready}
                onClick={() => {
                  const muted = !state?.muted.includes(peerId);
                  voice.setMute(peerId, muted);
                  send({ type: "voice.mute", peerId, muted });
                }}>{state?.muted.includes(peerId) ? "Вернуть звук" : "Отключить звук"}</button>
              <button type="button" disabled={!ready} aria-expanded={report} onClick={() => setReport(!report)}>Пожаловаться</button>
            </div>
          )}
          {peer && report && (
            <div className="comms-controls">
              <label>
                Причина жалобы
                <select value={reason} onChange={(event) => setReason(event.target.value as ReportReason)}>
                  {Object.entries(reasons).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
                </select>
              </label>
              <button type="button" disabled={!ready} onClick={() => {
                send({ type: "comms.report", peerId, reason });
                setReport(false);
              }}>Отправить жалобу</button>
            </div>
          )}
          <output aria-label="Зона связи">{state?.zone ?? "Вне зоны"}</output>
          {!state?.audioConfigured && <p>Голосовая связь недоступна.</p>}
          {state?.audioConfigured && state.voice?.mode !== "direct" && (
            <div className="comms-controls">
              <button type="button" disabled={!ready} onClick={() => {
                voice.stopTalking();
                send({ type: "voice.listen", enabled: !state.listening });
              }}>{state.listening ? "Выключить локальный голос" : "Включить локальный голос"}</button>
              <button type="button" disabled={!voice.available || state.voice?.mode !== "local"}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  voice.startTalking();
                }}
                onPointerUp={voice.stopTalking} onPointerCancel={voice.stopTalking}
                onLostPointerCapture={voice.stopTalking} onBlur={voice.stopTalking}
                onKeyDown={(event) => {
                  if (event.key !== " " && event.key !== "Enter") return;
                  event.preventDefault();
                  if (!event.repeat) voice.startTalking();
                }}
                onKeyUp={(event) => {
                  if (event.key !== " " && event.key !== "Enter") return;
                  event.preventDefault();
                  voice.stopTalking();
                }}>Удерживайте, чтобы говорить</button>
            </div>
          )}
          <ul className="comms-messages" role="log" aria-label="Сообщения">
            {rows.map((item) => <li key={item.from + ":" + item.id}><strong>{name(item.from)}</strong> {item.text}</li>)}
          </ul>
          <form className="comms-compose" onSubmit={submit}>
            <label htmlFor="chat-message">Сообщение</label>
            <input id="chat-message" value={message} maxLength={500} onChange={(event) => setMessage(event.target.value)} />
            <button type="submit" disabled={!ready || !message.trim() ||
              (channel === "direct" ? !peer : !state?.zone)}>Отправить сообщение</button>
          </form>
        </>
      )}
    </section>
  );
}

export const communicationErrors: Record<string, string> = {
  peer_unavailable: "Коллега недоступен.",
  zone_unavailable: "В этой точке нет локальной зоны связи.",
  audio_unavailable: "Голосовая связь недоступна.",
  arrival_required: "Войти в отделение можно после прибытия.",
  caller_busy: "Один из участников уже занят звонком.",
  call_unavailable: "Этот звонок уже недоступен.",
  comms_not_connected: "Связь открыта в другой вкладке.",
};
