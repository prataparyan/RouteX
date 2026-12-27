import { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import {
  available,
  batchTrip,
  signature,
  suggestions,
  type Rider,
  type PoolView,
  type Command,
} from './matching.ts';
import { complete } from './manifest.ts';
import { message } from './utils.ts';

export interface Profile extends Rider {
  key: string;
}
function read<T>(key: string, defaultValue: T, session = false): T {
  try {
    return (
      JSON.parse((session ? sessionStorage : localStorage).getItem(key) ?? 'null') ?? defaultValue
    );
  } catch {
    return defaultValue;
  }
}
function write(key: string, value: unknown, session = false) {
  try {
    (session ? sessionStorage : localStorage).setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
export function useAssignment(key: string) {
  const [profiles, setProfiles] = useState<Profile[]>(() => read(key + '-profiles', []));
  const [riderKey, select] = useState<string>(
    () => read(key + '-selected', '', true) || crypto.randomUUID(),
  );
  const [partner, switchRole] = useState(() => read(key + '-partner', false, true));
  const [view, setView] = useState<PoolView>();
  const [offline, setOffline] = useState('');
  const [stored, mark] = useState(true);
  const [dismissed, dismiss] = useState<string[]>(() => read(key + '-finished', [], true));
  const [skip, skipOffers] = useState<Record<string, string[]>>(() =>
    read(key + '-skip', {}, true),
  );
  const seq = useRef(0);
  const posting = useRef(false);
  const profile = profiles.find((p) => p.key === riderKey);
  const pool = view?.pool;
  const last = pool?.batches.find((b) => b.id === view?.mine);
  const job = last && (!complete(last) || !dismissed.includes(last.id)) ? last : undefined;
  const skipId = pool?.id + '-' + riderKey;
  const matches = useMemo(
    () => (pool && profile && !job ? suggestions(pool, profile.vehicle.availableKg!) : []),
    [pool, profile, job],
  );
  const offer = matches.find((o) => !skip[skipId]?.includes(signature(o.ids)));
  const suggested = useMemo(
    () => (pool && profile && offer ? batchTrip(pool, offer.ids, profile) : undefined),
    [pool, profile, offer],
  );
  const remaining = useMemo(() => (pool ? available(pool) : []), [pool]);
  const refresh = useCallback(async () => {
    if (posting.current) return;
    const ticket = ++seq.current;
    try {
      const response = await fetch('/api/pool', {
        headers: { 'X-RouteX-Rider': riderKey },
        cache: 'no-store',
      });
      if (!response.ok) throw Error('Pool offline. Check the RouteX server.');
      const data: PoolView = await response.json();
      if (ticket !== seq.current) return;
      setView((old) =>
        old &&
        old.pool?.id === data.pool?.id &&
        old.pool?.revision === data.pool?.revision &&
        old.mine === data.mine
          ? old
          : data,
      );
      setOffline('');
    } catch (err) {
      if (ticket === seq.current) setOffline(message(err));
    }
  }, [riderKey]);
  useEffect(() => {
    refresh();
    const id = window.setInterval(() => {
      if (!document.hidden) refresh();
    }, 2500);
    window.addEventListener('focus', refresh);
    const sync = (e: StorageEvent) => {
      if (e.key === key + '-profiles') setProfiles(read(key + '-profiles', []));
    };
    window.addEventListener('storage', sync);
    return () => {
      seq.current++;
      clearInterval(id);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('storage', sync);
    };
  }, [refresh, key]);
  async function send(command: Command) {
    if (posting.current) throw Error('Please wait for your previous action.');
    seq.current++;
    posting.current = true;
    try {
      const response = await fetch('/api/pool', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-RouteX-Rider': riderKey },
        body: JSON.stringify(command),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error ?? 'Unable to update the delivery pool.');
      setView(data);
      setOffline('');
    } finally {
      posting.current = false;
      void refresh();
    }
  }
  function role(next: boolean) {
    switchRole(next);
    write(key + '-partner', next, true);
    void refresh();
  }
  function choose(id: string) {
    if (id !== riderKey) {
      seq.current++;
      select(id);
      setView(undefined);
      write(key + '-selected', id, true);
    }
  }
  function save(rider: Rider) {
    const next = [
      ...read<Profile[]>(key + '-profiles', profiles).filter((p) => p.key !== riderKey),
      { ...rider, key: riderKey },
    ];
    setProfiles(next);
    mark(write(key + '-profiles', next) && write(key + '-selected', riderKey, true));
    clear();
  }
  function updateSkip(list: string[]) {
    const next = { ...skip, [skipId]: list };
    skipOffers(next);
    write(key + '-skip', next, true);
  }
  function clear() {
    updateSkip([]);
  }
  function reject() {
    if (offer) updateSkip([...(skip[skipId] ?? []), signature(offer.ids)]);
  }
  function another() {
    if (last && complete(last)) {
      const next = [...dismissed, last.id];
      dismiss(next);
      write(key + '-finished', next, true);
      clear();
    }
  }
  return {
    partner,
    role,
    job,
    pool,
    profile,
    profiles,
    choose,
    save,
    offer,
    suggested,
    remaining,
    canRetry: matches.length > 0,
    another,
    clear,
    reject,
    send,
    refresh,
    offline,
    stored,
    loaded: !!view,
  };
}
