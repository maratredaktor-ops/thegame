import type { EngineerView, Location, LocationAction } from "@sbs/contracts";
import type { PlayerAction } from "../../transport/world";

interface Props {
  location: Extract<Location, { kind: "parking" | "fuel" | "wash" }>;
  vehicle: NonNullable<EngineerView["vehicle"]>;
  connected: boolean;
  onCommand: (command: PlayerAction) => void;
  onClose: () => void;
}

const actions = {
  parking: { action: "openGate", label: "Поднять шлагбаум" },
  fuel: { action: "refuel", label: "Заправить фургон" },
  wash: { action: "wash", label: "Вымыть фургон" },
} satisfies Record<Props["location"]["kind"], { action: LocationAction["action"]; label: string }>;

export function gateStatusText(open: boolean) {
  return open ? "Шлагбаум открыт" : "Шлагбаум закрыт";
}

export function VehicleLocation({ location, vehicle, connected, onCommand, onClose }: Props) {
  const { action, label } = actions[location.kind];
  const completed = location.kind === "parking" ? location.gateOpen
    : location.kind === "fuel" ? vehicle.fuel === 100 : !vehicle.dirty;

  return (
    <section className="phone" aria-label={location.label}>
      <h2>{location.label}</h2>
      <section className="phone-section">
        {location.kind === "parking" && <output aria-label="Состояние шлагбаума">{gateStatusText(location.gateOpen)}</output>}
        {location.kind === "fuel" && <p>Топливо <output aria-label="Топливо">{vehicle.fuel}%</output></p>}
        {location.kind === "wash" && <output aria-label="Чистота фургона">{vehicle.dirty ? "Грязный" : "Чистый"}</output>}
        <button type="button" className="phone-button" disabled={!connected || completed}
          onClick={() => onCommand({ type: "location.action", locationId: location.id, action })}>
          {label}
        </button>
      </section>
      <button type="button" className="phone-button" onClick={onClose}>Вернуться на карту</button>
    </section>
  );
}
