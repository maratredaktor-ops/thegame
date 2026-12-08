import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { CommunicationsState, EquipmentFeedback, Location, MobileEntity, PlayerCommandResult } from "@sbs/contracts";
import { useAtmEffects } from "../features/atm/AtmStatusEffect";
import { unlockAtmAudio } from "../features/atm/atm-sound";
import { Communications, communicationErrors } from "../features/communications/Communications";
import { atmStatusText, BankBranch } from "../features/locations/BankBranch";
import { SupplyRoom } from "../features/locations/SupplyRoom";
import { gateStatusText, VehicleLocation } from "../features/locations/VehicleLocation";
import { QuarterMap } from "../features/map/QuarterMap";
import { EngineerPhone, TripStatus } from "../features/phone/EngineerPhone";
import { checkSession, startSession, watchWorld } from "../transport/world";
import type { CommunicationAction, Connection, PlayerAction, SyncedQuarter } from "../transport/world";
import "./style.css";

const connectionText: Record<Connection, string> = {
  connecting: "Подключение",
  online: "Синхронизировано",
  recovering: "Обновление снимка",
  reconnecting: "Переподключение",
};

function SignIn({ onSuccess }: { onSuccess: () => void }) {
  const [isPlayer, setIsPlayer] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const key = new FormData(form).get("key");
    if (pending || typeof key !== "string" || !key) return;
    setPending(true);
    setError("");

    try {
      const response = await startSession(key, isPlayer);
      if (response.status === 204) {
        form.reset();
        onSuccess();
        return;
      }
      if (response.status === 401) {
        setError(isPlayer ? "Приглашение недействительно или истекло." : "Неверный ключ организатора.");
      } else {
        setError("Сессия недоступна.");
      }
    } catch {
      setError("Сервер недоступен. Попробуйте ещё раз.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="signin">
      <form className="signin-card" onSubmit={submit}>
        <h1>Зимний квартал</h1>
        <div className="role-switch" aria-label="Способ входа">
          <button type="button" aria-pressed={!isPlayer} onClick={() => { setIsPlayer(false); setError(""); }}>
            Организатор
          </button>
          <button type="button" aria-pressed={isPlayer} onClick={() => { setIsPlayer(true); setError(""); }}>
            Инженер
          </button>
        </div>
        <label htmlFor="organizer-key">{isPlayer ? "Код приглашения" : "Ключ организатора"}</label>
        <input key={String(isPlayer)} id="organizer-key" name="key" type="password" autoComplete="off" maxLength={1024} required />
        <button type="submit" disabled={pending}>{pending ? "Вход…" : "Войти"}</button>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </main>
  );
}

function TravelerDetails({ traveler }: { traveler: MobileEntity }) {
  const { travel } = traveler;
  const isVan = traveler.kind === "van";
  const statusText = {
    idle: isVan ? "На стоянке" : "Стоит",
    moving: "В пути",
    waiting: travel.status === "waiting" && travel.reason === "signal"
      ? "Ждёт зелёного сигнала"
      : "Дорога перекрыта",
    arrived: isVan ? "Прибыл" : "Дошёл до цели",
  };
  return (
    <>
      <output className="traffic-status" aria-label={isVan ? "Состояние фургона" : "Состояние пешехода"}>
        {statusText[travel.status]}
      </output>
      {travel.status !== "idle" && (
        <output aria-label={isVan ? "Цель фургона" : "Цель пешехода"}>
          {travel.targetLabel} · {travel.targetId}
        </output>
      )}
      {travel.status === "moving" && <output aria-label="Текущий участок">{travel.section.edgeId}</output>}
    </>
  );
}

function QuarterView({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [synced, setQuarter] = useState<SyncedQuarter>();
  const [connection, setConnection] = useState<Connection>("connecting");
  const [selectedId, setSelectedId] = useState("lamp-01");
  const [panel, setPanel] = useState<"objects" | "phone" | "location">("objects");
  const [commandError, setCommandError] = useState("");
  const [equipmentFeedback, setEquipmentFeedback] = useState<EquipmentFeedback>();
  const [inventoryFeedback, setInventoryFeedback] = useState<PlayerCommandResult["inventoryFeedback"]>();
  const [comms, setComms] = useState<CommunicationsState>();
  const [commsOpen, setCommsOpen] = useState(false);
  const [peerId, setPeerId] = useState("");
  const [commsNotice, setCommsNotice] = useState("");
  const reportId = useRef<string>(undefined);
  const controls = useRef<ReturnType<typeof watchWorld>>(null);
  const { effects: atmEffects, showAtmChanges } = useAtmEffects();

  useEffect(() => {
    const stream = watchWorld(setConnection, setQuarter, onSessionExpired, (reply) => {
      setCommandError(reply.ok ? "" : commandErrorText[reply.error ?? ""] ?? "Действие недоступно.");
      setEquipmentFeedback(reply.equipmentFeedback);
      setInventoryFeedback(reply.inventoryFeedback);
    }, setComms, (result) => {
      if (!result.ok) setCommsNotice(communicationErrors[result.error ?? ""] ?? "Действие связи недоступно.");
      else if (result.commandId === reportId.current) setCommsNotice("Жалоба отправлена.");
    }, showAtmChanges);
    controls.current = stream;
    return () => { stream.stop(); controls.current = null; };
  }, [onSessionExpired, showAtmChanges]);

  const quarter = synced?.snapshot;
  const self = quarter?.self;
  const selected = quarter?.entities.find((entity) => entity.id === selectedId);
  const chosenEngineer = quarter?.engineers.find((engineer) => engineer.id === selectedId);
  const locations: Location[] = quarter?.locations ?? [
    ...(quarter?.bank ? [{ ...quarter.bank, kind: "bank" as const }] : []),
    ...quarter?.supplyLocations ?? [],
  ];
  const selectedLocation = locations.find(({ mapEntityId }) => mapEntityId === selectedId);
  const here = self?.travel.status === "arrived"
    ? locations.find(({ id }) => id === self.travel.destinationId) : undefined;
  const connected = connection === "online";

  const hasComms = !!comms;
  const inside = panel === "location" && here?.kind === "bank" && !!self?.atm;
  useEffect(() => {
    if (connected && hasComms) controls.current?.communicate({ type: "voice.location", inside });
  }, [inside, connected, hasComms]);

  function communicate(command: CommunicationAction) {
    setCommsNotice("");
    const id = controls.current?.communicate(command);
    if (command.type === "comms.report") reportId.current = id;
  }

  function select(id: string) {
    setSelectedId(id);
    setPanel(self && id === quarter?.bank?.mapEntityId ? "phone" : "objects");
  }

  function send(command: PlayerAction) {
    setCommandError("");
    setEquipmentFeedback(undefined);
    setInventoryFeedback(undefined);
    controls.current?.send(command);
  }

  return (
    <main className="quarter">
      <header className="quarter-header">
        <h1>{quarter?.name ?? "Зимний квартал"}</h1>
        <div className="world-status">
          <span className={"connection " + connection} role="status">{connectionText[connection]}</span>
          {quarter && <span className="revision">Ревизия <output aria-label="Ревизия">{quarter.revision}</output></span>}
          {self && panel !== "phone" && synced && <TripStatus travel={self.travel} serverTimeOffset={synced.serverTimeOffset} />}
          {self && <button type="button" className="phone-toggle" onClick={() => setPanel(panel === "phone" ? "objects" : "phone")}>
            {panel === "phone" ? "Карта" : "Смартфон"}
          </button>}
        </div>
      </header>

      {commandError && <p className="command-error" role="alert">{commandError}</p>}
      {synced && quarter && (
        <div className="quarter-layout">
          <section className="map-panel" aria-label="Карта квартала">
            <QuarterMap quarter={quarter} atmEffects={atmEffects} serverTimeOffset={synced.serverTimeOffset}
              selectedId={selectedId} onSelect={select} />
          </section>
          <aside className="object-panel" aria-label={panel === "objects" ? "Объекты квартала" : "Инженер"}>
            {panel === "phone" && self ? (
              <EngineerPhone locations={locations} self={self} serverTimeOffset={synced.serverTimeOffset}
                connected={connected} onCommand={send} here={here} onOpenLocation={() => setPanel("location")} />
            ) : panel === "location" && here?.kind === "bank" && self?.atm ? (
              <BankBranch bank={here} atm={self.atm} atmEffect={atmEffects.get(here.id)} connected={connected} feedback={equipmentFeedback}
                onCommand={send} onClose={() => setPanel("objects")} />
            ) : panel === "location" && (here?.kind === "warehouse" || here?.kind === "office") && self?.cargo ? (
              <SupplyRoom location={here} cargo={self.cargo} connected={connected} feedback={inventoryFeedback}
                onCommand={send} onClose={() => setPanel("objects")} />
            ) : panel === "location" && (here?.kind === "parking" || here?.kind === "fuel" || here?.kind === "wash") && self?.vehicle ? (
              <VehicleLocation location={here} vehicle={self.vehicle} connected={connected}
                onCommand={send} onClose={() => setPanel("objects")} />
            ) : (
              <>
                <h2>Объекты квартала</h2>
                <ul className="entity-list">
                  {[...quarter.entities, ...quarter.engineers].map((entity) => (
                    <li key={entity.id}>
                      <button type="button" onClick={() => select(entity.id)} aria-pressed={entity.id === selectedId}>
                        {entity.label}{entity.id === self?.playerId ? " (вы)" : ""}
                      </button>
                    </li>
                  ))}
                </ul>
                {quarter.roadEvents.map((event) => (
                  <section key={event.id} className="selection" aria-label="Дорожное событие">
                    <h3>{event.reason}</h3>
                    <span>{event.effect === "blocked" ? "Проезд закрыт" : "Проезд замедлен"}</span>
                    <span className="entity-id">{event.edges.map(({ id }) => id).join(", ")}</span>
                  </section>
                ))}
                {selected && (
                  <section className="selection" aria-label="Выбранный объект">
                    <h3>{selected.label}</h3>
                    <span className="entity-id">{selected.id}</span>
                    {(selectedLocation?.kind === "warehouse" || selectedLocation?.kind === "office") && (
                      <p>
                        {selectedLocation.kind === "warehouse" ? "Комплектов на складе" : "Комплектов принято в офисе"}{" "}
                        <output aria-label="Количество комплектов">{selectedLocation.quantity}</output>
                      </p>
                    )}
                    {selectedLocation?.kind === "bank" && (
                      <output aria-label="Статус выбранного банкомата">{atmStatusText(selectedLocation.atmStatus)}</output>
                    )}
                    {selectedLocation?.kind === "parking" && (
                      <output aria-label="Состояние шлагбаума">{gateStatusText(selectedLocation.gateOpen)}</output>
                    )}
                    {selected.kind === "lamp" && (
                      <output className={selected.lit ? "lamp lit" : "lamp"} aria-label="Состояние фонаря">
                        {selected.lit ? "Включён" : "Выключен"}
                      </output>
                    )}
                    {self && selectedLocation && selectedLocation.id !== here?.id &&
                        self.travel.status !== "moving" && self.travel.status !== "waiting" && (
                      <button type="button" className="phone-button" disabled={!connected} onClick={() => {
                        send({ type: "destination.select", destinationId: selectedLocation.id });
                        setPanel("phone");
                      }}>Построить маршрут сюда</button>
                    )}
                    {(selected.kind === "van" || selected.kind === "pedestrian") && <TravelerDetails traveler={selected} />}
                    {selected.kind === "barrier" && (
                      <output className="traffic-status" aria-label="Перекрытые участки">
                        {selected.closesEdgeIds.join(", ")}
                      </output>
                    )}
                  </section>
                )}
                {chosenEngineer && (
                  <section className="selection" aria-label="Выбранный инженер">
                    <h3>{chosenEngineer.label}</h3>
                    {chosenEngineer.travel.status === "moving" && <span>В пути</span>}
                    {self && chosenEngineer.id !== self.playerId && (
                      <button type="button" className="phone-button" onClick={() => {
                        setPeerId(chosenEngineer.id);
                        setCommsOpen(true);
                      }}>Связаться</button>
                    )}
                  </section>
                )}
              </>
            )}
            {self && (
              <Communications state={comms} connected={connected} peers={quarter.engineers} playerId={self.playerId}
                open={commsOpen} peerId={peerId} notice={commsNotice} onPeer={setPeerId}
                onToggle={() => setCommsOpen(!commsOpen)} send={communicate} />
            )}
          </aside>
        </div>
      )}
    </main>
  );
}

const commandErrorText: Record<string, string> = {
  arrival_required: "Сначала прибудьте к месту действия.",
  gate_closed: "Поднимите шлагбаум, чтобы выехать с парковки.",
  location_action_unavailable: "Действие недоступно в этой локации.",
  item_unavailable: "Этого предмета у вас нет.",
  supply_action_unavailable: "Операция с этим предметом здесь недоступна.",
  supply_arrival_required: "Сначала прибудьте к месту выдачи или сдачи.",
  stock_empty: "На складе больше нет комплектов.",
  cargo_missing: "У вас нет комплекта для сдачи.",
  equipment_not_found: "Банкомат недоступен.",
  equipment_changed: "Состояние банкомата изменилось. Проверьте панель перед повтором.",
  equipment_working: "Банкомат уже в работе.",
  power_already_on: "Питание уже включено.",
  link_repair_needs_power: "Замена модуля не устранит сбой питания.",
  link_module_ready: "Модуль связи уже готов к контрольной проверке.",
  spare_module_missing: "В комплекте нет запасного модуля связи.",
  self_test_failed: "Контрольная проверка не пройдена. Сначала устраните неисправность.",
  player_not_present: "Сессия инженера завершилась.",
  mission_unavailable: "Эта миссия недоступна.",
  destination_unavailable: "Неизвестный пункт назначения.",
  route_unavailable: "Проезда к выбранной локации сейчас нет.",
  trip_in_progress: "Сначала завершите текущую поездку.",
  trip_not_ready: "Сначала постройте маршрут.",
  route_offer_expired: "Предложение изменилось. Выберите актуальный маршрут.",
};

function App() {
  const [session, setSession] = useState<"checking" | "active" | "signIn">("checking");
  const onSessionExpired = useCallback(() => setSession("signIn"), []);

  useEffect(() => {
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    window.addEventListener("click", unlockAtmAudio, options);
    window.addEventListener("keydown", unlockAtmAudio, options);
    return () => listeners.abort();
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    void checkSession(abort.signal)
      .then((response) => setSession(response.status === 204 ? "active" : "signIn"))
      .catch(() => {
        if (!abort.signal.aborted) setSession("signIn");
      });
    return () => abort.abort();
  }, []);

  return (
    <>
      <div className="app-bar">
        <span className="app-mark" aria-hidden="true" />
        <span>Выездная служба</span>
      </div>
      {session === "checking" && <p className="checking" role="status">Проверка сессии…</p>}
      {session === "signIn" && <SignIn onSuccess={() => setSession("active")} />}
      {session === "active" && <QuarterView onSessionExpired={onSessionExpired} />}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
