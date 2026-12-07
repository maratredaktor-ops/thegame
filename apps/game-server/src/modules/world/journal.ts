import type { JournalEntry } from "@sbs/contracts";

export function createJournal() {
  const events: JournalEntry[] = [];

  return {
    record(event: Omit<JournalEntry, "id">) {
      events.push({ id: events.length + 1, ...event });
    },

    read(sessionId?: string) {
      return sessionId ? events.filter((event) => event.sessionId === sessionId) : events;
    },
  };
}
