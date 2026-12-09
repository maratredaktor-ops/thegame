import { useState } from "react";
import type { FormEvent } from "react";
import { enterGame } from "../../transport/world";
import "./engineer-entry.css";

const backdrop = new URL("./winter-entry.webp", import.meta.url).href;

export function EngineerEntry({ onSuccess }: { onSuccess: () => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") ?? "");
    const city = String(data.get("city") ?? "");
    if (!name.trim()) {
      setError("Укажи имя, чтобы войти.");
      return;
    }

    setPending(true);
    setError("");
    try {
      const response = await enterGame(name, city);
      if (response.status === 204) onSuccess();
      else setError("Не удалось войти. Попробуй ещё раз.");
    } catch {
      setError("Сервер недоступен. Попробуй ещё раз.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="engineer-entry">
      <div className="engineer-entry__scene">
        <img className="engineer-entry__backdrop" src={backdrop} width={1670} height={941} alt="" />
        <div className="engineer-entry__screen">
          <form className="engineer-entry__form" onSubmit={submit}>
            <h1>Присоединяйтесь к команде Сбер-сервис!</h1>
            <label htmlFor="engineer-name">Имя</label>
            <input id="engineer-name" name="name" autoComplete="given-name" maxLength={128} required />
            <label htmlFor="engineer-city">Город</label>
            <input id="engineer-city" name="city" autoComplete="address-level2" maxLength={128} />
            <button type="submit" disabled={pending}>{pending ? "Вход…" : "Войти"}</button>
            {error && <p className="engineer-entry__error" role="alert">{error}</p>}
          </form>
        </div>
      </div>
    </main>
  );
}
