import { librettoAuthenticate, workflow, type LibrettoWorkflowContext } from "libretto";
import { z } from "zod";
import type { Page } from "playwright";

const BASE_URL = "https://canopy.satellitedeskworks.com";
const DEFAULT_CENTER_ID = 9;
const DEFAULT_TIME_ZONE = "America/Los_Angeles";
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const dateSchema = z.string().refine((value) => {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}, "Expected a valid date in YYYY-MM-DD format");

const timeSchema = z
  .string()
  .regex(TIME_RE, "Expected a valid 24-hour time in HH:mm format");

const inputSchema = z.object({
  centerId: z.number().int().positive().default(DEFAULT_CENTER_ID),
  timeZone: z.string().default(DEFAULT_TIME_ZONE),
  dryRun: z.boolean().default(false),
  meetings: z
    .array(
      z.object({
        date: dateSchema,
        time: timeSchema,
        durationMinutes: z.number().int().positive(),
        title: z.string().default(""),
        emailConfirmation: z.boolean().default(true),
        roomType: z.enum(["phone_booth", "conference_room"]).default("phone_booth"),
        preferredRooms: z.array(z.string()).optional(),
      }),
    )
    .min(1),
});

const resultSchema = z.object({
  date: z.string(),
  time: z.string(),
  durationMinutes: z.number(),
  roomType: z.string(),
  status: z.enum(["booked", "would_book", "unavailable"]),
  roomName: z.string().optional(),
  reservationUnitId: z.number().optional(),
  reservationId: z.number().optional(),
  accessCode: z.string().optional(),
  triedRooms: z.array(z.string()),
  errors: z.array(z.string()),
});

const outputSchema = z.object({
  dryRun: z.boolean(),
  results: z.array(resultSchema),
});

type Input = z.infer<typeof inputSchema>;
type Meeting = Input["meetings"][number];
type Result = z.infer<typeof resultSchema>;

type CredentialsInput = Input & {
  credentials: Record<string, string>;
};

type AuthResponse = {
  user: {
    id: number;
    centerId: number;
  };
};

type Reservation = {
  id: number;
  from: string;
  to: string;
};

type ReservationUnit = {
  id: number;
  name: string;
  reservations?: Reservation[];
};

type ReservationType = {
  id: number;
  name: string;
  reservationUnits?: ReservationUnit[];
};

type CreateReservationResponse = {
  id: number;
  accessCode?: string;
};

class CanopyApi {
  constructor(private readonly page: Page) {}

  private async fetchJson<T>(
    path: string,
    options: { method?: string; body?: unknown } = {},
  ): Promise<T> {
    return (await this.page.evaluate(
      async ({ path, method, body }) => {
        const response = await fetch(path, {
          method,
          headers: body === undefined ? undefined : { "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        const parsed = text ? JSON.parse(text) : null;
        if (!response.ok) {
          throw new Error(response.status + " " + response.statusText + " for " + path + ": " + text);
        }
        return parsed;
      },
      { path, method: options.method ?? "GET", body: options.body },
    )) as T;
  }

  async auth(): Promise<AuthResponse> {
    return await this.fetchJson<AuthResponse>("/api/v1/auth");
  }

  async reservations(
    centerId: number,
    fromDate: string,
    toDate: string,
  ): Promise<ReservationType[]> {
    return await this.fetchJson<ReservationType[]>(
      `/api/v1/centers/${centerId}/reservations?from=${fromDate}&to=${toDate}`,
    );
  }

  async createReservation(args: {
    centerId: number;
    userProfileId: number;
    from: string;
    to: string;
    title: string;
    reservationUnitId: number;
    emailConfirmation: boolean;
  }): Promise<CreateReservationResponse> {
    return await this.fetchJson<CreateReservationResponse>(
      `/api/v1/centers/${args.centerId}/user-profiles/${args.userProfileId}/reservations`,
      {
        method: "POST",
        body: {
          from: args.from,
          to: args.to,
          title: args.title,
          centerId: args.centerId,
          reservationUnitId: args.reservationUnitId,
          emailConfirmation: args.emailConfirmation,
          repeatDuration: "",
          fields: {},
        },
      },
    );
  }
}

function parseDateAndTime(date: string, time: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined
  ) {
    throw new Error(`Invalid date/time: ${date} ${time}`);
  }
  return { year, month, day, hour, minute };
}

function offsetMinutesFor(timeZone: string, instant: Date): number {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "shortOffset",
  });
  const offsetName =
    formatter.formatToParts(instant).find((part) => part.type === "timeZoneName")
      ?.value ?? "GMT";
  const match = offsetName.match(/^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/);
  if (!match) return 0;
  const sign = match[1] === "-" ? -1 : 1;
  const hours = Number(match[2]);
  const minutes = Number(match[3] ?? "0");
  return sign * (hours * 60 + minutes);
}

function localInstant(date: string, time: string, timeZone: string): Date {
  const parts = parseDateAndTime(date, time);
  let utcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
  );

  for (let i = 0; i < 3; i += 1) {
    const offset = offsetMinutesFor(timeZone, new Date(utcMs));
    utcMs =
      Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) -
      offset * 60_000;
  }

  return new Date(utcMs);
}

function localParts(instant: Date, timeZone: string): {
  date: string;
  time: string;
  second: string;
} {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(instant).map((part) => [part.type, part.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    second: String(parts.second ?? "00"),
  };
}

function formatForCanopy(date: string, time: string, timeZone: string): string {
  const instant = localInstant(date, time, timeZone);
  const offset = offsetMinutesFor(timeZone, instant);
  const sign = offset < 0 ? "-" : "+";
  const absOffset = Math.abs(offset);
  const offsetHours = String(Math.floor(absOffset / 60)).padStart(2, "0");
  const offsetMinutes = String(absOffset % 60).padStart(2, "0");
  return `${date}T${time}:00${sign}${offsetHours}${offsetMinutes}`;
}

function endDateTime(meeting: Meeting, timeZone: string): { date: string; time: string } {
  const start = localInstant(meeting.date, meeting.time, timeZone);
  const end = new Date(start.getTime() + meeting.durationMinutes * 60_000);
  const parts = localParts(end, timeZone);
  return { date: parts.date, time: parts.time };
}

function overlaps(start: Date, end: Date, reservation: Reservation): boolean {
  const reservationStart = new Date(reservation.from);
  const reservationEnd = new Date(reservation.to);
  return start < reservationEnd && end > reservationStart;
}

function roomRank(unit: ReservationUnit, roomType: Meeting["roomType"]): number {
  if (roomType === "phone_booth") {
    const number = unit.name.match(/Phone Booth\s+(\d+)/i)?.[1];
    const preference = ["3", "4", "5", "1", "2"];
    const index = number ? preference.indexOf(number) : -1;
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  }
  return 0;
}

function matchesPreferredRoom(unit: ReservationUnit, preferred: string): boolean {
  const normalizedUnit = unit.name.toLowerCase();
  const normalizedPreferred = preferred.toLowerCase();
  if (normalizedUnit.includes(normalizedPreferred)) return true;
  return normalizedUnit.match(/\d+/)?.[0] === normalizedPreferred.match(/\d+/)?.[0];
}

function candidateUnits(
  reservationTypes: ReservationType[],
  meeting: Meeting,
): ReservationUnit[] {
  const matchingTypes = reservationTypes.filter((type) => {
    if (meeting.roomType === "phone_booth") {
      return type.name.toLowerCase() === "phone booth";
    }
    return type.name.toLowerCase().includes("conference room");
  });

  let units = matchingTypes.flatMap((type) => type.reservationUnits ?? []);

  if (meeting.preferredRooms?.length) {
    const preferred = meeting.preferredRooms.flatMap((name) =>
      units.filter((unit) => matchesPreferredRoom(unit, name)),
    );
    const preferredIds = new Set(preferred.map((unit) => unit.id));
    units = [
      ...preferred,
      ...units.filter((unit) => !preferredIds.has(unit.id)),
    ];
  } else {
    units = units.sort((a, b) => roomRank(a, meeting.roomType) - roomRank(b, meeting.roomType));
  }

  return units;
}

async function signIn(ctx: LibrettoWorkflowContext, credentials: Record<string, string>) {
  const { page } = ctx;
  const login = credentials.canopy_login;
  const password = credentials.canopy_password;
  if (!login || !password) {
    throw new Error("Missing CANOPY credentials: canopy_login and canopy_password are required");
  }

  await page.goto(`${BASE_URL}/sign-in?redirect=%2Fdashboard`);
  await page.locator('input[name="username"]').fill(login);
  await page.locator('input[name="password"]').fill(password);
  await page.locator('button[type="submit"], button:has-text("Sign In")').first().click();
  await page.waitForURL(/\/dashboard/, { timeout: 20_000 });
  await page.getByRole("heading", { name: /welcome/i }).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1_000);
}

export default workflow("book-canopy-rooms-autofix-demo", {
  credentials: ["canopy_login", "canopy_password"],
  input: inputSchema,
  output: outputSchema,
  handler: async (ctx, rawInput) => {
    const input = rawInput as CredentialsInput;
    const { page } = ctx;

    console.log("canopy-booking-start", {
      centerId: input.centerId,
      dryRun: input.dryRun,
      meetings: input.meetings.length,
    });

    await page.goto(`${BASE_URL}/dashboard`);
    await librettoAuthenticate(ctx, {
      credentials: input.credentials,
      isSignedIn: async () => {
        if (page.url().includes("/dashboard")) {
          const dashboardVisible = await page
            .getByRole("heading", { name: /welcome/i })
            .isVisible()
            .catch(() => false);
          if (dashboardVisible) return true;
        }
        const api = new CanopyApi(page);
        return await api
          .auth()
          .then((auth) => Boolean(auth.user?.id))
          .catch(() => false);
      },
      signIn,
    });

    const api = new CanopyApi(page);
    const auth = await api.auth();
    const userProfileId = auth.user.id;
    const centerId = input.centerId || auth.user.centerId || DEFAULT_CENTER_ID;
    const results: Result[] = [];

    for (const meeting of input.meetings) {
      const resultCountBeforeMeeting = results.length;
      const end = endDateTime(meeting, input.timeZone);
      const startIso = formatForCanopy(meeting.date, meeting.time, input.timeZone);
      const endIso = formatForCanopy(end.date, end.time, input.timeZone);
      const startInstant = localInstant(meeting.date, meeting.time, input.timeZone);
      const endInstant = localInstant(end.date, end.time, input.timeZone);
      const reservations = await api.reservations(centerId, meeting.date, end.date);
      const candidates = candidateUnits(reservations, meeting);
      const triedRooms: string[] = [];
      const errors: string[] = [];

      for (const unit of candidates) {
        triedRooms.push(unit.name);
        const isBooked = (unit.reservations ?? []).some((reservation) =>
          overlaps(startInstant, endInstant, reservation),
        );
        if (isBooked) continue;

        if (input.dryRun) {
          results.push({
            date: meeting.date,
            time: meeting.time,
            durationMinutes: meeting.durationMinutes,
            roomType: meeting.roomType,
            status: "would_book",
            roomName: unit.name,
            reservationUnitId: unit.id,
            triedRooms,
            errors,
          });
          break;
        }

        try {
          const created = await api.createReservation({
            centerId,
            userProfileId,
            from: startIso,
            to: endIso,
            title: meeting.title,
            reservationUnitId: unit.id,
            emailConfirmation: meeting.emailConfirmation,
          });
          results.push({
            date: meeting.date,
            time: meeting.time,
            durationMinutes: meeting.durationMinutes,
            roomType: meeting.roomType,
            status: "booked",
            roomName: unit.name,
            reservationUnitId: unit.id,
            reservationId: created.id,
            accessCode: created.accessCode,
            triedRooms,
            errors,
          });
          break;
        } catch (error) {
          errors.push(`${unit.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      if (results.length === resultCountBeforeMeeting) {
        results.push({
          date: meeting.date,
          time: meeting.time,
          durationMinutes: meeting.durationMinutes,
          roomType: meeting.roomType,
          status: "unavailable",
          triedRooms,
          errors,
        });
      }
    }

    const output = { dryRun: input.dryRun, results };
    console.log("canopy-booking-results", JSON.stringify(output));
    return output;
  },
});
