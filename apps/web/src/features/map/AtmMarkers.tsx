import { useEffect, useId } from "react";
import type { CSSProperties } from "react";
import type { AtmReport, WorldSnapshot } from "@sbs/contracts";
import { AtmStatusEffect } from "../atm/AtmStatusEffect";
import type { AtmEffect } from "../atm/AtmStatusEffect";
import { atmStatusText } from "../locations/BankBranch";
import type { Point } from "./map-geometry";

const reportText: Record<AtmReport, string> = {
  cash_empty: "Закончились купюры",
  receipts_empty: "Закончились чеки",
  offline: "Офлайн. Возможна проблема с питанием или связью.",
};

interface Props {
  quarter: WorldSnapshot;
  positions: ReadonlyMap<string, Point>;
  atmEffects: ReadonlyMap<string, AtmEffect>;
  selectedId: string | undefined;
  onSelect: (id: string | undefined) => void;
  onWheel: (deltaY: number) => void;
}

export function AtmMarkers({ quarter, positions, atmEffects, selectedId, onSelect, onWheel }: Props) {
  const popupId = useId();
  const banks = quarter.locations?.filter((location) => location.kind === "bank") ?? (quarter.bank ? [quarter.bank] : []);
  const selected = banks.find(({ id }) => id === selectedId);
  const position = selected && positions.get(selected.mapEntityId);
  const open = selected?.atmStatus === "out_of_service";

  useEffect(() => {
    if (selectedId && !open) onSelect(undefined);
  }, [selectedId, open, onSelect]);

  return (
    <div className="map-atms" onWheel={(event) => onWheel(event.deltaY)} onKeyDown={(event) => {
      if (event.key === "Escape") onSelect(undefined);
    }}>
      {banks.map((bank) => {
        const point = positions.get(bank.mapEntityId);
        if (!point) return null;
        const working = bank.atmStatus === "working";
        const label = `${bank.label}: ${atmStatusText(bank.atmStatus)}`;
        const style = { left: point.x, top: point.y };
        const shape = <span className="map-atm-pin__shape" aria-hidden="true"><span>{working ? "✓" : "!"}</span></span>;
        const effect = <AtmStatusEffect effect={atmEffects.get(bank.id)} status={bank.atmStatus} />;
        if (working) {
          return <span key={bank.id} className="map-atm-pin map-atm-pin--working" role="img" aria-label={label}
            style={style}>{shape}{effect}</span>;
        }
        const expanded = bank.id === selectedId;
        return (
          <button key={bank.id} type="button" className="map-atm-pin" style={style} aria-label={label}
            aria-expanded={expanded} aria-controls={expanded ? popupId : undefined}
            onClick={() => onSelect(expanded ? undefined : bank.id)}>
            {shape}{effect}
          </button>
        );
      })}
      {open && position && (
        <div id={popupId} role="status" className="map-atm-popup" data-below={position.y < 152}
          style={{ "--atm-x": `${position.x}px`, "--atm-y": `${position.y}px` } as CSSProperties}>
          <strong>{selected.label}</strong>
          <p>{selected.atmReport ? reportText[selected.atmReport] : "ПО не передало сведения о состоянии."}</p>
        </div>
      )}
    </div>
  );
}
