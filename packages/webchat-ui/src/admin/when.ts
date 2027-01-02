// "When" of a routine (§27.4, FR-255): cron in the words of people and back. What people
// cannot pick from the list stays the cron string it was — a schedule is never rewritten
// into something similar.

export type When =
  | { readonly kind: "daily" | "weekdays"; readonly time: string }
  /** Days as cron counts them: Sunday is 0. */
  | { readonly kind: "days"; readonly days: readonly number[]; readonly time: string }
  | { readonly kind: "monthly"; readonly day: number; readonly time: string }
  | { readonly kind: "minutes" | "hours"; readonly every: number }
  /** `at` is local time in the routine's zone; "" — as soon as possible. */
  | { readonly kind: "once"; readonly at: string }
  | { readonly kind: "cron"; readonly cron: string };

/** Only what divides the hour or the day evenly: cron counts from its beginning. */
export const MINUTES = [5, 10, 15, 20, 30];
export const HOURS = [1, 2, 3, 4, 6, 8, 12];
/** Monday first. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0];

const two = (n: number): string => String(n).padStart(2, "0");

export function toSchedule(when: When): { schedule: string; at?: string } {
  const at = ("time" in when ? when.time : "").split(":").map(Number);
  const clock = `${at[1] ?? 0} ${at[0] ?? 0}`;
  switch (when.kind) {
    case "daily":
      return { schedule: `${clock} * * *` };
    case "weekdays":
      return { schedule: `${clock} * * 1-5` };
    case "days":
      return { schedule: `${clock} * * ${[...when.days].sort().join(",")}` };
    case "monthly":
      return { schedule: `${clock} ${when.day} * *` };
    case "minutes":
      return { schedule: `*/${when.every} * * * *` };
    case "hours":
      return { schedule: when.every === 1 ? "0 * * * *" : `0 */${when.every} * * *` };
    case "once":
      return { schedule: "once", ...(when.at === "" ? {} : { at: when.at }) };
    case "cron":
      return { schedule: when.cron };
  }
}

export function fromSchedule(schedule: string, at: string | undefined, tz: string): When {
  if (schedule === "once") return { kind: "once", at: at === undefined ? "" : wallTime(at, tz) };
  const [minute = "", hour = "", day = "", month, weekday = "", ...more] = schedule
    .trim()
    .split(/\s+/);
  const cron: When = { kind: "cron", cron: schedule };
  if (more.length > 0 || month !== "*") return cron;
  if (day === "*" && weekday === "*") {
    const minutes = MINUTES.find((every) => minute === `*/${every}` && hour === "*");
    if (minutes !== undefined) return { kind: "minutes", every: minutes };
    const hours = HOURS.find((every) => hour === (every === 1 ? "*" : `*/${every}`));
    if (hours !== undefined && minute === "0") return { kind: "hours", every: hours };
  }
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour) || +minute > 59 || +hour > 23) return cron;
  const time = `${two(+hour)}:${two(+minute)}`;
  if (day === "*") {
    if (weekday === "*") return { kind: "daily", time };
    if (weekday === "1-5") return { kind: "weekdays", time };
    if (/^[0-7](,[0-7])*$/.test(weekday)) {
      return { kind: "days", days: [...new Set(weekday.split(",").map((one) => +one % 7))], time };
    }
  } else if (weekday === "*" && /^\d+$/.test(day) && +day >= 1 && +day <= 31) {
    return { kind: "monthly", day: +day, time };
  }
  return cron;
}

/** `2027-01-05T09:00` — what a date-and-time field holds; an absolute time is moved to `tz`. */
function wallTime(at: string, tz: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(at)) return `${at}T00:00`;
  const absolute = /(Z|[+-]\d{2}:?\d{2})$/i.test(at);
  return absolute ? localTime(Date.parse(at), tz) : at.replace(" ", "T");
}

export function localTime(instant: number, tz: string): string {
  // Swedish writes dates the way the field wants them.
  const format = new Intl.DateTimeFormat("sv-SE", {
    timeZone: tz,
    dateStyle: "short",
    timeStyle: "medium",
  });
  return format.format(instant).replace(" ", "T").replace(/:00$/, "");
}

const unit = (locale: string, name: "minute" | "hour", n: number): string =>
  new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "long" }).format(n);

export const dayName = (day: number, locale: string): string =>
  // 2023-01-01 was a Sunday.
  new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(
    Date.UTC(2023, 0, 1 + day),
  );

/** "on weekdays at 09:00" */
export function describeWhen(when: When, locale: string, t: (text: string) => string): string {
  const time = "time" in when ? ` ${t("at")} ${when.time}` : "";
  switch (when.kind) {
    case "daily":
      return `${t("every day")}${time}`;
    case "weekdays":
      return `${t("on weekdays")}${time}`;
    case "days": {
      const days = WEEK.filter((day) => when.days.includes(day));
      return `${days.map((day) => dayName(day, locale)).join(", ")}${time}`;
    }
    case "monthly":
      return `${t("every month, on day")} ${when.day}${time}`;
    case "minutes":
      return `${t("every")} ${unit(locale, "minute", when.every)}`;
    case "hours":
      return when.every === 1
        ? t("every hour")
        : `${t("every")} ${unit(locale, "hour", when.every)}`;
    case "once":
      if (when.at === "") return `${t("once")}, ${t("as soon as possible")}`;
      return `${t("once")}, ${new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "UTC",
      }).format(Date.parse(`${when.at.length === 10 ? `${when.at}T00:00` : when.at}Z`))}`;
    case "cron":
      return when.cron;
  }
}

/** "Mon 4 Jan, 09:00", in the routine's zone. */
export const describeTime = (instant: number, locale: string, tz: string): string =>
  new Intl.DateTimeFormat(locale, {
    timeZone: tz,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(instant);

const LATIN: Readonly<Record<string, string>> = Object.fromEntries(
  "а:a б:b в:v г:g д:d е:e ё:e ж:zh з:z и:i й:y к:k л:l м:m н:n о:o п:p р:r с:s т:t у:u ф:f х:h ц:ts ч:ch ш:sh щ:sch ъ: ы:y ь: э:e ю:yu я:ya"
    .split(" ")
    .map((pair) => pair.split(":") as [string, string]),
);

/** A file name out of a title, other than the ones in `taken`. */
export function idFor(title: string, taken: ReadonlySet<string>): string {
  const plain = [...title.toLowerCase()]
    .map((letter) => LATIN[letter] ?? letter)
    .join("")
    .normalize("NFD")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 48)
    .replace(/^-+|-+$/g, "");
  const base = plain === "" ? "routine" : plain;
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!taken.has(id)) return id;
  }
}
