import { useEffect, useState } from "react";
import type { EngineerView, Location } from "@sbs/contracts";
import type { PlayerAction } from "../../transport/world";

type Travel = EngineerView["travel"];

const tripStatus: Record<Travel["status"], string> = {
  idle: "На стоянке",
  ready: "Готов к выезду",
  moving: "В пути",
  waiting: "Ожидает проезда",
  arrived: "Прибыл",
};

function etaText(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return minutes ? minutes + " мин " + seconds % 60 + " с" : seconds + " с";
}

export function TripStatus({ travel, serverTimeOffset }: { travel: Travel; serverTimeOffset: number }) {
  const [now, setNow] = useState(() => performance.now());
  const eta = travel.arrivesAt;

  useEffect(() => {
    if (eta === undefined) return;
    setNow(performance.now());
    const timer = window.setInterval(() => setNow(performance.now()), 250);
    return () => window.clearInterval(timer);
  }, [eta]);

  return (
    <div className="engineer-status">
      <output aria-label="Состояние поездки">{tripStatus[travel.status]}</output>
      {travel.delay && <span className="road-reason" aria-label="Причина замедления">{travel.delay}</span>}
      {eta !== undefined && (
        <output aria-label="Осталось до прибытия">
          {etaText(Math.max(0, Math.ceil((eta - now - serverTimeOffset) / 1000)))}
        </output>
      )}
    </div>
  );
}

const destinationLabels: Record<Location["kind"], string> = {
  bank: "к банку",
  warehouse: "к складу",
  office: "к офису",
  parking: "к парковке",
  fuel: "к АЗС",
  wash: "к автомойке",
};

const entranceLabels: Record<Location["kind"], string> = {
  bank: "Открыть отделение",
  warehouse: "Открыть склад",
  office: "Открыть офис",
  parking: "Открыть парковку",
  fuel: "Открыть АЗС",
  wash: "Открыть автомойку",
};

interface PhoneProps {
  locations: Location[];
  self: EngineerView;
  serverTimeOffset: number;
  connected: boolean;
  onCommand: (command: PlayerAction) => void;
  onOpenLocation: () => void;
  logoutPending: boolean;
  onLogout: () => void;
  here?: Location;
}

export function EngineerPhone({
  locations, self, serverTimeOffset, connected, onCommand, onOpenLocation, logoutPending, onLogout, here,
}: PhoneProps) {
  const { travel, mission, cargo, vehicle, tools, selectedItem } = self;
  const bank = locations.find((location) => location.kind === "bank");
  const office = locations.find((location) => location.kind === "office");
  const offer = travel.offer;
  const canChooseDestination = travel.status !== "moving" && travel.status !== "waiting";
  const items = [...tools ?? [], ...(cargo?.quantity ? [cargo] : [])];

  return (
    <section className="phone" aria-label="Смартфон инженера">
      <header className="phone-header">
        <h2>Смартфон</h2>
        <button type="button" className="phone-button" disabled={logoutPending} onClick={onLogout}>
          {logoutPending ? "Выход…" : "Выйти"}
        </button>
      </header>
      <section className="phone-section">
        <h3>Миссии</h3>
        {self.missions.length === 0 && <p>Доступных миссий пока нет.</p>}
        {self.missions.map(({ id, title }) => (
          <button key={id} type="button" className="phone-button" aria-pressed={mission?.id === id}
            disabled={!connected} onClick={() => onCommand({ type: "mission.select", missionId: id })}>
            {title}
          </button>
        ))}
        {mission && (
          <div className="mission-card" aria-label="Карточка миссии">
            <p>{bank?.address}</p>
            <p>{mission.symptom}</p>
            {!tools && <ul>{mission.kit.map((item) => <li key={item}>{item}</li>)}</ul>}
          </div>
        )}
      </section>
      {(cargo || items.length > 0) && (
        <section className="phone-section">
          <h3>Предметы</h3>
          {cargo && <p>{cargo.label} <output aria-label="Комплектов с собой">{cargo.quantity}</output></p>}
          {items.map(({ id, label }) => (
            <button key={id} type="button" className="phone-button" aria-pressed={selectedItem?.id === id}
              disabled={!connected} onClick={() => onCommand({ type: "item.select", itemId: id })}>
              {label}
            </button>
          ))}
          {items.length > 0 && <output aria-label="Выбранный предмет">{selectedItem?.label ?? "Не выбран"}</output>}
        </section>
      )}
      {vehicle && (
        <section className="phone-section">
          <h3>Фургон</h3>
          <p>Топливо <output aria-label="Топливо">{vehicle.fuel}%</output></p>
          <output aria-label="Чистота фургона">{vehicle.dirty ? "Грязный" : "Чистый"}</output>
        </section>
      )}
      <section className="phone-section">
        <h3>Поездка</h3>
        <TripStatus travel={travel} serverTimeOffset={serverTimeOffset} />
        {travel.reason && <p className="road-reason" role="status">{travel.reason}</p>}
        {travel.status === "waiting" && !offer && <p>Проезда пока нет.</p>}
        {canChooseDestination && (
          <div className="destination-list">
            {locations.filter(({ id }) => id !== here?.id).map((location) => {
              const named = (location.kind === "bank" && location.id !== bank?.id) ||
                (location.kind === "office" && location.id !== office?.id);
              return (
                <button key={location.id} type="button" className="phone-button" disabled={!connected}
                  onClick={() => onCommand({ type: "destination.select", destinationId: location.id })}>
                  {named ? "Построить маршрут: " + location.label : "Построить маршрут " + destinationLabels[location.kind]}
                </button>
              );
            })}
          </div>
        )}
        {offer && (
          <>
            <p>Прибытие по предложенному маршруту</p>
            <output className="offer-eta" aria-label="Время прибытия по предложению">
              {new Date(offer.arrivesAt).toLocaleTimeString("ru-RU")}
            </output>
            <button type="button" className="phone-button primary" disabled={!connected}
              onClick={() => onCommand(travel.status === "ready"
                ? { type: "route.confirm", routeId: offer.id }
                : { type: "route.detour.confirm", routeId: offer.id })}>
              {travel.status === "ready" ? "Подтвердить выезд" : travel.status === "waiting" ? "Продолжить поездку" : "Подтвердить объезд"}
            </button>
          </>
        )}
        {(here || bank) && (
          <button type="button" className="phone-button" disabled={!here || (here.kind === "bank" && !self.atm)}
            onClick={onOpenLocation}>
            {entranceLabels[here?.kind ?? "bank"]}
          </button>
        )}
      </section>
    </section>
  );
}
