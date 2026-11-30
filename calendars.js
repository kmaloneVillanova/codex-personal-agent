const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const date = /^(?:19|20|21)\d{2}-\d{2}-\d{2}$/;
const eastern = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23"
});

export function nowEastern() {
  const p = Object.fromEntries(eastern.formatToParts().map(({ type, value }) => [type, value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

export function validDate(value) {
  if (typeof value !== "string" || !date.test(value)) return false;
  const parsed = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

export function validSlot(value) {
  return value && validDate(value.date) && typeof value.start_time === "string" &&
    typeof value.end_time === "string" && time.test(value.start_time) && time.test(value.end_time) &&
    value.start_time < value.end_time;
}

export const slotKey = slot => [slot.date, slot.start_time, slot.end_time].join("/");

function monthsInRange(from, to) {
  if (!validDate(from) || !validDate(to) || from > to || Date.parse(to) - Date.parse(from) > 62 * 86400000) {
    throw new Error("Use a date range of at most 63 days with YYYY-MM-DD dates.");
  }
  const months = [];
  const date = new Date(from.slice(0, 7) + "-01T00:00:00Z");
  while (date.toISOString().slice(0, 7) <= to.slice(0, 7)) {
    months.push(date.toISOString().slice(0, 7));
    date.setUTCMonth(date.getUTCMonth() + 1);
  }
  return months;
}

export function calendarClients(campusUrl, personalUrl) {
  async function request(base, label, path, signal, options) {
    try {
      return await fetch(new URL(path, base), {
        ...options, redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)])
      });
    } catch {
      throw new Error(`The ${label} calendar is unreachable. Check that its local server is running.`);
    }
  }

  async function events(base, label, months, signal) {
    const groups = await Promise.all(months.map(async month => {
      const response = await request(base, label, `/api/events?month=${month}`, signal);
      if (!response.ok) throw new Error(`The ${label} calendar returned HTTP ${response.status}.`);
      const data = await response.json();
      if (!Array.isArray(data.events) || !data.events.every(validSlot)) {
        throw new Error(`The ${label} calendar returned invalid event data.`);
      }
      return data.events;
    }));
    return groups.flat();
  }

  return {
    async campus(from, to, signal) {
      const records = await events(campusUrl, "Villanova", monthsInRange(from, to), signal);
      return records.filter(event => event.date >= from && event.date <= to);
    },
    async availability(slots, signal) {
      if (!Array.isArray(slots) || !slots.length || slots.length > 20 || !slots.every(validSlot)) {
        throw new Error("Send 1–20 candidate slots with a valid date and start/end time.");
      }
      const months = [...new Set(slots.map(slot => slot.date.slice(0, 7)))];
      if (months.length > 4) throw new Error("Check slots across at most four months at once.");
      const records = await events(personalUrl, "personal", months, signal);
      return slots.map(({ date, start_time, end_time }) => ({
        date, start_time, end_time,
        available: !records.some(event => event.date === date && event.start_time < end_time && event.end_time > start_time)
      }));
    },
    async add(option, signal) {
      const { title, date, start_time, end_time, location, source, sourceUrl } = option;
      const description = source === "campus" ? "Fictional sample from the Villanova calendar." : `Event source: ${sourceUrl}`;
      const response = await request(personalUrl, "personal", "/api/events/approved", signal, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": option.id },
        body: JSON.stringify({ title, date, start_time, end_time, location, category: "Personal", description })
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error ?? `The personal calendar returned HTTP ${response.status}.`);
      }
      const saved = await response.json();
      if (saved.id !== option.id) throw new Error("The personal calendar did not confirm the approved event.");
      return saved;
    }
  };
}
