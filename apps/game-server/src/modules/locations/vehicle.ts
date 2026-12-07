import type { LocationAction } from "@sbs/contracts";
import type { EngineerPilot } from "../../content/engineer-trip";

const actionKind = { openGate: "parking", refuel: "fuel", wash: "wash" } as const;

export function createVehicleServices(pilot: EngineerPilot) {
  const locations = new Map(pilot.locations.map((location) => [location.id, location]));
  const closedGates = new Set(pilot.locations.flatMap((location) =>
    location.kind === "parking" ? [location.gateEdgeId] : []));
  const vehicles = new Map<string, EngineerPilot["vehicle"]>();
  const view = (playerId: string) => vehicles.get(playerId) ?? pilot.vehicle;

  return {
    closedGates,
    view,
    execute(playerId: string, command: LocationAction, isAt: (playerId: string, id: string) => boolean | undefined) {
      const location = locations.get(command.locationId);
      if (location?.kind !== actionKind[command.action]) return { error: "location_action_unavailable" };
      if (!isAt(playerId, location.id)) return { error: "arrival_required" };

      if (location.kind === "parking") return { changed: closedGates.delete(location.gateEdgeId) };

      const vehicle = view(playerId);
      if (command.action === "refuel") {
        if (vehicle.fuel === 100) return { changed: false };
        vehicles.set(playerId, { ...vehicle, fuel: 100 });
      } else {
        if (!vehicle.dirty) return { changed: false };
        vehicles.set(playerId, { ...vehicle, dirty: false });
      }
      return { changed: true };
    },
  };
}
