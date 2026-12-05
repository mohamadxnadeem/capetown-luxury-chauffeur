import { api } from "./client";
import type {
  Booking,
  BookingDay,
  BookingFromQuotePayload,
  BookingFromTextPayload,
  BookingFromTextResponse,
  BookingFormOptions,
  CreateBookingPayload,
  DriverScheduleEvent,
  SplitDayPayload,
  SplitDayResponse,
  UpdateBookingDayPayload,
  VehiclesAvailableResponse,
} from "./types";

// ---- Admin: bookings ----------------------------------------------------

export async function fetchAdminBookings(params?: {
  status?: string;
  driver?: number;
  car?: number;
  start_date?: string;
  end_date?: string;
  customer?: string;
  booking_reference?: string;
  is_multi_day?: boolean;
}): Promise<Booking[]> {
  // The backend returns at most `limit` bookings (default 100, newest
  // created first), so page with offset until a short page comes back.
  // Without this, older-created bookings for future dates vanished from
  // the calendar and lists.
  const PAGE = 200;
  const MAX_PAGES = 25;
  const all: Booking[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const resp = await api.get<Booking[] | { results: Booking[] }>(
      "/api/admin/bookings/",
      { params: { ...params, limit: PAGE, offset: page * PAGE } }
    );
    // Handle both paginated and bare-list responses.
    const data = resp.data;
    const rows = Array.isArray(data) ? data : data.results ?? [];
    all.push(...rows);
    if (rows.length < PAGE) break;
  }
  // A booking created mid-paging shifts offsets by one; drop repeats.
  const seen = new Set<number>();
  return all.filter((b) => !seen.has(b.id) && (seen.add(b.id), true));
}

export async function fetchAdminBooking(id: number | string): Promise<Booking> {
  const resp = await api.get<Booking>(`/api/admin/bookings/${id}/`);
  return resp.data;
}

export async function createBooking(
  payload: CreateBookingPayload
): Promise<Booking> {
  const resp = await api.post<Booking>("/api/admin/bookings/create/", payload);
  return resp.data;
}

// Claude reads the pasted job and creates a pending booking. Can take up to
// ~45s on the server, so this call has its own long timeout.
export async function createBookingFromText(
  payload: BookingFromTextPayload
): Promise<BookingFromTextResponse> {
  const resp = await api.post<BookingFromTextResponse>(
    "/api/admin/bookings/from-text/",
    payload,
    { timeout: 60_000 }
  );
  return resp.data;
}

// Uploads a photo or screenshot of a quote; Claude reads it on the server and
// creates a pending booking. Same 60s timeout as from-text.
export async function createBookingFromQuote(
  payload: BookingFromQuotePayload
): Promise<BookingFromTextResponse> {
  const form = new FormData();
  form.append("file", {
    uri: payload.fileUri,
    name: payload.filename,
    type: payload.mimeType,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  if (payload.car_id != null) form.append("car_id", String(payload.car_id));
  const resp = await api.post<BookingFromTextResponse>(
    "/api/admin/bookings/from-quote/",
    form,
    {
      timeout: 60_000,
      headers: { "Content-Type": "multipart/form-data" },
    }
  );
  return resp.data;
}

export async function updateBooking(
  id: number | string,
  patch: Partial<CreateBookingPayload> & { status?: string; driver?: number | null }
): Promise<Booking> {
  const resp = await api.patch<Booking>(`/api/admin/bookings/${id}/update/`, patch);
  return resp.data;
}

export async function deleteBooking(id: number | string): Promise<void> {
  await api.delete(`/api/admin/bookings/${id}/delete/`);
}

// ---- Admin: form options + availability ---------------------------------

export async function fetchBookingFormOptions(): Promise<BookingFormOptions> {
  const resp = await api.get<BookingFormOptions>(
    "/api/admin/booking-form-options/"
  );
  return resp.data;
}

export async function fetchVehiclesAvailable(
  start_date: string,
  end_date?: string
): Promise<VehiclesAvailableResponse> {
  const resp = await api.get<VehiclesAvailableResponse>(
    "/api/admin/vehicles-available/",
    { params: { start_date, end_date } }
  );
  return resp.data;
}

// Per-vehicle availability summary. `unavailable` = fully-booked days (grey
// out, not selectable). `partiallyBooked` = days with bookings but free time
// left (selectable, shown with a hint). `booked` = any day with >=1 booking.
export interface VehicleUnavailability {
  unavailable: string[];
  partiallyBooked: string[];
  booked: string[];
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((d): d is string => typeof d === "string") : [];
}

export async function fetchVehicleUnavailableDates(
  vehicleId: number,
  start_date?: string,
  end_date?: string
): Promise<VehicleUnavailability> {
  const resp = await api.get<unknown>(
    `/api/admin/vehicles/${vehicleId}/unavailable-dates/`,
    { params: { start_date, end_date } }
  );
  const data = resp.data;
  // Current backend shape: { unavailable_dates, partially_booked_dates,
  // booked_dates, ... }.
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const o = data as Record<string, unknown>;
    return {
      unavailable: asStringArray(o.unavailable_dates),
      partiallyBooked: asStringArray(o.partially_booked_dates),
      booked: asStringArray(o.booked_dates),
    };
  }
  // Back-compat: an older deploy returned a bare array of fully-booked dates.
  if (Array.isArray(data)) {
    const flat = data
      .map((it) =>
        typeof it === "string" ? it : (it as { date?: string })?.date ?? null
      )
      .filter((d): d is string => typeof d === "string");
    return { unavailable: flat, partiallyBooked: [], booked: flat };
  }
  return { unavailable: [], partiallyBooked: [], booked: [] };
}

// A vehicle's booked time windows — used to show occupied slots when the
// operator is picking times so they can find a free gap. The backend
// includes "tail" slots for overnight shifts: when a booking on 2026-10-07
// runs 21:00 → 02:00 (end_next_day), the response for 2026-10-08 contains
// a slot {start_time: "00:00:00", end_time: "02:00:00",
// from_previous_day_overnight: true} so the mobile knows that morning is
// still occupied by the previous day's trip.
export interface BookedSlot {
  date: string;
  start_time: string | null;
  end_time: string | null;
  booking_reference: string;
  status: string;
  from_previous_day_overnight?: boolean;
}

export async function fetchVehicleBookedSlots(
  vehicleId: number,
  start_date?: string,
  end_date?: string
): Promise<BookedSlot[]> {
  const resp = await api.get<BookedSlot[] | { results: BookedSlot[] }>(
    `/api/admin/vehicles/${vehicleId}/booked-slots/`,
    { params: { start_date, end_date } }
  );
  const data = resp.data;
  if (Array.isArray(data)) return data;
  return data?.results ?? [];
}

// ---- Driver -------------------------------------------------------------

export async function fetchDriverSchedule(): Promise<DriverScheduleEvent[]> {
  const resp = await api.get<DriverScheduleEvent[] | { results: DriverScheduleEvent[] }>(
    "/api/driver/schedule/"
  );
  const data = resp.data;
  if (Array.isArray(data)) return data;
  return data.results ?? [];
}

export async function fetchDriverTrip(bookingRef: string): Promise<Booking> {
  const resp = await api.get<Booking>(`/api/driver/trips/${bookingRef}/`);
  return resp.data;
}

// ---- Admin: booking days (per-day driver, split shifts) ------------------

export async function updateBookingDay(
  id: number | string,
  patch: UpdateBookingDayPayload
): Promise<BookingDay> {
  const resp = await api.patch<BookingDay>(
    `/api/admin/booking-days/${id}/update/`,
    patch
  );
  return resp.data;
}

export async function deleteBookingDay(id: number | string): Promise<void> {
  await api.delete(`/api/admin/booking-days/${id}/delete/`);
}

export async function splitBookingDay(
  id: number | string,
  payload: SplitDayPayload
): Promise<SplitDayResponse> {
  const resp = await api.post<SplitDayResponse>(
    `/api/admin/booking-days/${id}/split/`,
    payload
  );
  return resp.data;
}
