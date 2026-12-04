import type { AtmPanel, AtmStatus, EquipmentAction, EquipmentFeedback } from "@sbs/contracts";
import type { AtmFault, EngineerPilot } from "../../content/engineer-trip";

type Stage = "fault" | "readyForTest" | "working";
type Result = { error: string } | { equipmentFeedback: EquipmentFeedback; changed: boolean };

export function createAtm(pilot: EngineerPilot, isAt: (playerId: string, branchId: string) => boolean | undefined) {
  const { atm } = pilot;
  const spares = new Map(pilot.engineers.map((engineer) => [engineer.id, engineer.spareLinkModules]));
  let fault = atm.initialFault;
  let stage: Stage = "fault";
  let version = 0;

  function feedback(message: string, changed = false): Result {
    return { equipmentFeedback: { version, message }, changed };
  }

  function transition(next: Stage, message: string): Result {
    stage = next;
    version += 1;
    return feedback(message, true);
  }

  return {
    id: atm.id,

    status(): AtmStatus {
      return stage === "working" ? "working" : "out_of_service";
    },

    panel(playerId: string): AtmPanel | undefined {
      if (!isAt(playerId, atm.branchId)) return;
      return { id: atm.id, version, symptom: atm.symptom, spareModules: spares.get(playerId) ?? 0 };
    },

    reset(next: AtmFault) {
      fault = next;
      stage = "fault";
      version += 1;
    },

    execute(playerId: string, command: EquipmentAction): Result {
      if (!isAt(playerId, atm.branchId)) return { error: "arrival_required" };
      if (command.equipmentId !== atm.id) return { error: "equipment_not_found" };
      const powerOff = stage === "fault" && fault === "fault-power-off";
      const linkDown = stage === "fault" && fault === "fault-link-module";

      if (command.action === "checkPower") {
        return feedback(powerOff ? "Питание отключено" : "Питание в норме");
      }
      if (command.action === "checkAntenna") {
        if (powerOff) return feedback("Проверка антенны недоступна без питания");
        return feedback(linkDown ? "Модуль связи не отвечает" : "Модуль связи отвечает");
      }

      if (command.version !== version) return { error: "equipment_changed" };
      if (stage === "working") return { error: "equipment_working" };

      switch (command.action) {
        case "restorePower":
          return powerOff
            ? transition("readyForTest", "Питание включено. Запустите контрольную проверку.")
            : { error: "power_already_on" };
        case "replaceLinkModule": {
          if (powerOff) return { error: "link_repair_needs_power" };
          if (!linkDown) return { error: "link_module_ready" };
          const remaining = spares.get(playerId) ?? 0;
          if (!remaining) return { error: "spare_module_missing" };
          spares.set(playerId, remaining - 1);
          return transition("readyForTest", "Модуль заменён. Запустите контрольную проверку.");
        }
        case "runSelfTest":
          return stage === "readyForTest"
            ? transition("working", "Контрольная проверка пройдена.")
            : { error: "self_test_failed" };
      }
    },
  };
}
