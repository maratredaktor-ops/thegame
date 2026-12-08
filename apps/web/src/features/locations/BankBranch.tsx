import type { AtmAction, AtmPanel, AtmStatus, EquipmentFeedback, WorldSnapshot } from "@sbs/contracts";
import type { PlayerAction } from "../../transport/world";
import { AtmStatusEffect } from "../atm/AtmStatusEffect";
import type { AtmEffect } from "../atm/AtmStatusEffect";

const actions: { id: AtmAction; label: string }[] = [
  { id: "checkPower", label: "Проверить питание" },
  { id: "checkAntenna", label: "Проверить антенну" },
  { id: "restorePower", label: "Включить питание" },
  { id: "replaceLinkModule", label: "Заменить модуль связи" },
  { id: "runSelfTest", label: "Запустить контрольную проверку" },
];

export function atmStatusText(status: AtmStatus) {
  return status === "working" ? "Банкомат в работе" : "Банкомат неисправен";
}

interface Props {
  bank: NonNullable<WorldSnapshot["bank"]>;
  atm: AtmPanel;
  atmEffect?: AtmEffect;
  connected: boolean;
  feedback?: EquipmentFeedback;
  onCommand: (command: PlayerAction) => void;
  onClose: () => void;
}

export function BankBranch({ bank, atm, atmEffect, connected, feedback, onCommand, onClose }: Props) {
  return (
    <section className="phone" aria-label="Отделение банка">
      <h2>{bank.label}</h2>
      <p>{bank.address}</p>
      <section className="phone-section" aria-label="Панель банкомата">
        <h3>Банкомат</h3>
        <output className="atm-panel-status" data-status={bank.atmStatus} aria-label="Статус банкомата">
          {atmStatusText(bank.atmStatus)}
          <AtmStatusEffect effect={atmEffect} status={bank.atmStatus} />
        </output>
        {bank.atmStatus === "out_of_service" && <p>{atm.symptom}</p>}
        <p>Запасные модули связи <output aria-label="Остаток модулей">{atm.spareModules}</output></p>
        {actions.map(({ id, label }) => (
          <button key={id} type="button" className="phone-button" disabled={!connected}
            onClick={() => onCommand({ type: "action.request", equipmentId: atm.id, action: id, version: atm.version })}>
            {label}
          </button>
        ))}
        <output aria-label="Результат действия">{feedback?.version === atm.version ? feedback.message : ""}</output>
      </section>
      <button type="button" className="phone-button" onClick={onClose}>Вернуться на карту</button>
    </section>
  );
}
