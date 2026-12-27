import Papa from 'papaparse';
import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { isRecord, routeEndpoint, type RouteRequest, type RouteResult } from '../shared.ts';

import type { Vehicle } from './manifest.ts';
export interface Trip extends RouteRequest {
  vehicle?: Vehicle;
  speed: number;
  efficiency: number;
  price: number;
  service: number;
  start: string;
}

export interface StopRow {
  name: string;
  lat: string;
  lng: string;
  weight_kg?: string;
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

export async function parseCSV(file: FormDataEntryValue | null, limit: number) {
  if (!(file instanceof File) || file.size > 1000000) throw Error('Choose a CSV file up to 1 MB.');
  const headers = ['name', 'lat', 'lng'];
  const result = Papa.parse<StopRow>(await file.text(), {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: (h) => h.trim().toLowerCase(),
    transform: (v) => v.trim(),
    delimiter: ',',
  });
  const missing = headers.filter((h) => !result.meta.fields?.includes(h));
  if (missing.length) throw Error('Missing columns in ' + file.name + ' — ' + missing.join(', '));
  if (result.errors.length) throw Error(file.name + ' — ' + result.errors[0].message);
  if (!result.data.length || result.data.length > limit)
    throw Error('Expected 1 to ' + limit + ' records.');
  return result.data;
}
export function download(name: string, content: string, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const csv = <T extends object>(name: string, rows: T[]) =>
  download(name, Papa.unparse(rows, { escapeFormulae: true }));

export function isTrip(value: unknown): value is Trip {
  return (
    isRecord(value) &&
    typeof value.loop === 'boolean' &&
    typeof value.start === 'string' &&
    typeof value.speed === 'number' &&
    typeof value.efficiency === 'number' &&
    typeof value.price === 'number' &&
    typeof value.service === 'number' &&
    Array.isArray(value.stops) &&
    value.stops.length > 0 &&
    value.stops.every(
      (stop: unknown) =>
        isRecord(stop) &&
        typeof stop.name === 'string' &&
        typeof stop.lat === 'number' &&
        typeof stop.lng === 'number',
    )
  );
}

export function useStore(key: string, defaults: Trip) {
  const [data, set] = useState<Trip>(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (!isTrip(stored)) return defaults;
      const sample =
        stored.stops.length === defaults.stops.length &&
        stored.stops.every(
          (s, i) =>
            s.weight_kg === undefined &&
            s.name === defaults.stops[i].name &&
            s.lat === defaults.stops[i].lat &&
            s.lng === defaults.stops[i].lng,
        );
      return {
        ...stored,
        stops: sample
          ? defaults.stops
          : stored.stops.map((s, i) => (i ? s : { ...s, weight_kg: 0 })),
      };
    } catch {
      return defaults;
    }
  });
  const [saved, setSaved] = useState(true);
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(data));
      setSaved(true);
    } catch {
      setSaved(false);
    }
  }, [key, data]);
  return [data, set, saved] as const;
}
export async function request(body: string, signal?: AbortSignal): Promise<RouteResult> {
  const res = await fetch(routeEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal,
  });
  if (!res.ok) {
    const failure: unknown = await res.json();
    throw Error(
      isRecord(failure) && typeof failure.error === 'string'
        ? failure.error
        : 'Calculation failed.',
    );
  }
  return res.json();
}
type Ready = { body: string; result: RouteResult };
interface RequestState {
  body?: string;
  result?: RouteResult;
  loading?: boolean;
  error?: string;
}

export function useResult(payload: RouteRequest) {
  const body = useMemo(() => JSON.stringify(payload), [payload]);
  const [state, set] = useState<RequestState>({ loading: true });
  // Validate an edit before replacing the last usable data. Retain that response
  // for the next render so a save only invokes the native solver once.
  const pending = useRef<Ready | null>(null);
  async function prepare(next: RouteRequest) {
    const key = JSON.stringify(next);
    if (state.body === key && state.result) return;
    const result = await request(key);
    pending.current = { body: key, result };
  }
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (pending.current?.body === body) {
      set(pending.current);
      pending.current = null;
      return;
    }
    const controller = new AbortController();
    set({ loading: true });
    request(body, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) set({ body, result });
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) set({ body, error: message(err) });
      });
    return () => controller.abort();
  }, [body, retry]);
  return {
    ...(state.body === body ? state : { loading: true }),
    prepare,
    retry: () => setRetry((x) => x + 1),
  };
}
export function useDialog(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return {
    ref,
    onCancel: (e: SyntheticEvent<HTMLDialogElement>) => {
      e.preventDefault();
      onClose();
    },
    onClick: (e: SyntheticEvent<HTMLDialogElement>) => {
      if (e.target === ref.current) onClose();
    },
  };
}
