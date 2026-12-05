import type { EngineerView, PlayerCommandResult, SupplyLocation } from "@sbs/contracts";
import type { PlayerAction } from "../../transport/world";

interface Props {
  location: SupplyLocation;
  cargo: NonNullable<EngineerView["cargo"]>;
  connected: boolean;
  feedback?: PlayerCommandResult["inventoryFeedback"];
  onCommand: (command: PlayerAction) => void;
  onClose: () => void;
}

export function SupplyRoom({ location, cargo, connected, feedback, onCommand, onClose }: Props) {
  const collecting = location.kind === "warehouse";
  const quantityLabel = collecting ? "Комплектов на складе" : "Комплектов принято в офисе";

  return (
    <section className="phone" aria-label={location.label}>
      <h2>{location.label}</h2>
      <p>{quantityLabel} <output aria-label={quantityLabel}>{location.quantity}</output></p>
      <p>Комплектов с собой <output aria-label="Комплектов с собой">{cargo.quantity}</output></p>
      <button type="button" className="phone-button" disabled={!connected} onClick={() => onCommand({
        type: collecting ? "inventory.collect" : "inventory.deliver", locationId: location.id, itemId: cargo.id,
      })}>
        {collecting ? "Получить комплект" : "Сдать комплект"}
      </button>
      {feedback === (collecting ? "collected" : "delivered") && (
        <output aria-label="Результат операции">{collecting ? "Комплект получен" : "Комплект принят"}</output>
      )}
      <button type="button" className="phone-button" onClick={onClose}>Вернуться на карту</button>
    </section>
  );
}
