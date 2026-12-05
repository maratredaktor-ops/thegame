import { useEffect, useState } from "react";
import type { EngineerView, SupplyLocation, WorldSnapshot } from "@sbs/contracts";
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
      {eta !== undefined && (
        <output aria-label="Осталось до прибытия">
          {etaText(Math.max(0, Math.ceil((eta - now - serverTimeOffset) / 1000)))}
        </output>
      )}
    </div>
  );
}

interface PhoneProps {
  snapshot: WorldSnapshot;
  self: EngineerView;
  serverTimeOffset: number;
  connected: boolean;
  onCommand: (command: PlayerAction) => void;
  onOpenBranch: () => void;
  supplyAt?: SupplyLocation;
  onOpenSupply: () => void;
}

export function EngineerPhone({
  snapshot, self, serverTimeOffset, connected, onCommand, onOpenBranch, supplyAt, onOpenSupply,
}: PhoneProps) {
  const { travel, mission } = self;
  const bank = snapshot.bank;
  const offer = travel.offer;
  const canChooseDestination = travel.status !== "moving" && travel.status !== "waiting";
  const nextSupplyLocations = snapshot.supplyLocations?.filter((location) => location.id !== supplyAt?.id) ?? [];

  return (
    <section className="phone" aria-label="Смартфон инженера">
      <h2>Смартфон</h2>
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
            <h4>Комплект</h4>
            <ul>{mission.kit.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
        )}
      </section>
      {self.cargo && (
        <section className="phone-section">
          <h3>Предметы</h3>
          <p>{self.cargo.label} <output aria-label="Комплектов с собой">{self.cargo.quantity}</output></p>
        </section>
      )}
      <section className="phone-section">
        <h3>Поездка</h3>
        <TripStatus travel={travel} serverTimeOffset={serverTimeOffset} />
        {travel.reason && <p className="road-reason" role="status">{travel.reason}</p>}
        {travel.status === "waiting" && !offer && <p>Проезда пока нет.</p>}
        {canChooseDestination && bank && !self.atm && (
          <button type="button" className="phone-button" disabled={!connected}
            onClick={() => onCommand({ type: "destination.select", destinationId: bank.id })}>
            Построить маршрут к банку
          </button>
        )}
        {canChooseDestination && nextSupplyLocations.map((location) => (
          <button key={location.id} type="button" className="phone-button" disabled={!connected}
            onClick={() => onCommand({ type: "destination.select", destinationId: location.id })}>
            {location.kind === "warehouse" ? "Построить маршрут к складу" : "Построить маршрут к офису"}
          </button>
        ))}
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
        <button type="button" className="phone-button" disabled={!self.atm} onClick={onOpenBranch}>
          Открыть отделение
        </button>
        {supplyAt && (
          <button type="button" className="phone-button" onClick={onOpenSupply}>
            {supplyAt.kind === "warehouse" ? "Открыть склад" : "Открыть офис"}
          </button>
        )}
      </section>
    </section>
  );
}
