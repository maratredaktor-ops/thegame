import { useEffect, useRef, useState } from "react";
import type Phaser from "phaser";
import type { WorldSnapshot } from "@sbs/contracts";
import { atmStatusText } from "../locations/BankBranch";
import type { QuarterScene } from "./quarter-scene";

interface Props {
  quarter: WorldSnapshot;
  serverTimeOffset: number;
  selectedId: string;
  onSelect: (id: string) => void;
}

export function QuarterMap(props: Props) {
  const parent = useRef<HTMLDivElement>(null);
  const scene = useRef<QuarterScene | null>(null);
  const latest = useRef(props);
  const [unavailable, setUnavailable] = useState(false);
  latest.current = props;

  useEffect(() => {
    let game: Phaser.Game | undefined;
    let disposed = false;

    async function mountGame() {
      const [phaser, { QuarterScene }] = await Promise.all([
        import("phaser"), import("./quarter-scene"),
      ]);
      if (!parent.current || disposed) return;

      const engine = phaser.default;
      const { quarter, serverTimeOffset, selectedId } = latest.current;
      scene.current = new QuarterScene(quarter, serverTimeOffset, selectedId, (id) => latest.current.onSelect(id));
      game = new engine.Game({
        type: engine.CANVAS,
        parent: parent.current,
        width: parent.current.clientWidth,
        height: parent.current.clientHeight,
        backgroundColor: "#213449",
        banner: false,
        audio: { noAudio: true },
        scale: { mode: engine.Scale.RESIZE },
        scene: scene.current,
      });
    }

    void mountGame().catch(() => { if (!disposed) setUnavailable(true); });
    return () => {
      disposed = true;
      scene.current = null;
      game?.destroy(true);
    };
  }, []);

  useEffect(() => {
    scene.current?.renderQuarter(props.quarter, props.serverTimeOffset, props.selectedId);
  }, [props.quarter, props.serverTimeOffset, props.selectedId]);

  return (
    <div className="map">
      <div className="map-stage" ref={parent} />
      {unavailable && <p className="map-error" role="alert">Карта недоступна.</p>}
      <div className="map-tools" aria-label="Управление камерой">
        <button type="button" aria-label="Отдалить" onClick={() => scene.current?.zoom(1 / 1.2)}>−</button>
        <button type="button" aria-label="Приблизить" onClick={() => scene.current?.zoom(1.2)}>+</button>
        <button type="button" aria-label="Показать весь квартал" onClick={() => scene.current?.resetView()}>⌂</button>
      </div>
      {props.quarter.bank && (
        <output className="map-bank-status" aria-label="Банкомат на карте">
          {atmStatusText(props.quarter.bank.atmStatus)}
        </output>
      )}
      <p className="map-hint">Перетащите карту · Колесо меняет масштаб</p>
    </div>
  );
}
