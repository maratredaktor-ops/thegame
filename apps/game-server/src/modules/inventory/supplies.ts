import type { InventoryCommand, SupplyLocation } from "@sbs/contracts";
import type { EngineerPilot } from "../../content/engineer-trip";

export function createSupplies(pilot: EngineerPilot, isAt: (playerId: string, locationId: string) => boolean | undefined) {
  const { item, initialStock } = pilot.supplies;
  const warehouse = pilot.locations.find(({ kind }) => kind === "warehouse")!;
  const office = pilot.locations.find(({ kind }) => kind === "office")!;
  const cargo = new Map<string, number>();
  let stock = initialStock;
  let received = 0;

  return {
    locations(): SupplyLocation[] {
      return [
        { ...warehouse, kind: "warehouse", quantity: stock },
        { ...office, kind: "office", quantity: received },
      ];
    },

    view(playerId: string) {
      return { ...item, quantity: cargo.get(playerId) ?? 0 };
    },

    execute(playerId: string, command: InventoryCommand) {
      const collecting = command.type === "inventory.collect";
      const location = collecting ? warehouse : office;
      if (command.locationId !== location.id || command.itemId !== item.id) return "supply_action_unavailable";
      if (!isAt(playerId, location.id)) return "supply_arrival_required";

      const carried = cargo.get(playerId) ?? 0;
      if (collecting) {
        if (!stock) return "stock_empty";
        stock -= 1;
        cargo.set(playerId, carried + 1);
      } else {
        if (!carried) return "cargo_missing";
        received += 1;
        if (carried === 1) cargo.delete(playerId);
        else cargo.set(playerId, carried - 1);
      }
    },
  };
}
