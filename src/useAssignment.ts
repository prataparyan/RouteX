import { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import {
  available,
  batchTrip,
  type Availability,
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
  const offset = useRef(0);
  const applyView = useCallback((data: PoolView) => {
    if (data.serverNow !== undefined) offset.current = data.serverNow - Date.now();
    setView((old) => {
      if (
        !old ||
        old.pool?.id !== data.pool?.id ||
        old.pool?.revision !== data.pool?.revision ||
        old.mine !== data.mine
      )
        return data;
      const sameMatch = JSON.stringify(old.match) === JSON.stringify(data.match);
      if (
        sameMatch &&
        old.inactive === data.inactive &&
        old.ready === data.ready &&
        JSON.stringify(old.dispatch) === JSON.stringify(data.dispatch)
      )
        return old;
      // Another rider receiving an offer must never reset active playback.
      return {
        ...data,
        pool: old.pool,
        match: sameMatch ? old.match : data.match,
        excluded: old.excluded,
        owned: old.owned,
      };
    });
  }, []);
  const [offline, setOffline] = useState('');
  const [stored, mark] = useState(true);
  const [dismissed, dismiss] = useState<string[]>(() => read(key + '-finished', [], true));
  const seq = useRef(0);
  const posting = useRef(false);
  const profile = profiles.find((p) => p.key === riderKey);
  const pool = view?.pool;
  const last = pool?.batches.find((b) => b.id === view?.mine);
  const job = last && (!complete(last) || !dismissed.includes(last.id)) ? last : undefined;
  const match = view?.match;
  const remaining = useMemo(
    () => match?.ids ?? (pool ? available(pool).filter((i) => !view?.excluded?.includes(i)) : []),
    [match, pool, view?.excluded],
  );
  const owned = useMemo(
    () => pool?.batches.filter((b) => view?.owned?.includes(b.id)) ?? [],
    [pool, view?.owned],
  );
  const offer = profile && !job ? match?.offer : undefined;
  const suggested = useMemo(
    () => (pool && profile && offer ? batchTrip(pool, offer.ids, profile) : undefined),
    [pool, profile, offer],
  );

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
      applyView(data);
      setOffline('');
    } catch (err) {
      if (ticket === seq.current) setOffline(message(err));
    }
  }, [riderKey, applyView]);
  const expiresAt = match?.ticket?.expiresAt;
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(refresh, Math.max(0, expiresAt - Date.now() - offset.current + 40));
    return () => clearTimeout(timer);
  }, [expiresAt, refresh]);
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
  // Switching profiles in this tab leaves checked-in riders online. Only
  // explicit check-ins can create availability. Closing the tab stops renewal.
  const rosterKey = key + '-roster';
  const checkedIn = useRef(new Set(read<string[]>(rosterKey, [], true)));
  function rememberOnline(id: string, online: boolean) {
    if (online) checkedIn.current.add(id);
    else checkedIn.current.delete(id);
    write(rosterKey, [...checkedIn.current], true);
  }
  useEffect(() => {
    async function pulse(id: string) {
      try {
        const response = await fetch('/api/availability', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-RouteX-Rider': id },
          body: JSON.stringify({ action: 'pulse' }),
        });
        if (response.ok && !(await response.json()).online) rememberOnline(id, false);
      } catch {
        /* A disconnected rider expires on the server. */
      }
    }
    const timer = setInterval(() => checkedIn.current.forEach((id) => void pulse(id)), 20000);
    return () => clearInterval(timer);
  }, []);
  async function post(command: Command | Availability, endpoint: string) {
    if (posting.current) throw Error('Please wait for your previous action.');
    seq.current++;
    posting.current = true;
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-RouteX-Rider': riderKey },
        body: JSON.stringify(command),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error ?? 'Unable to update the delivery pool.');
      if (command.action === 'online' || command.action === 'offline')
        rememberOnline(riderKey, command.action === 'online');
      applyView(data);
      setOffline('');
    } finally {
      posting.current = false;
      void refresh();
    }
  }
  const send = (command: Command) => post(command, '/api/pool');
  const availability = (command: Availability) => post(command, '/api/availability');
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
  async function save(rider: Rider) {
    await availability({ action: 'online', rider });
    const next = [
      ...read<Profile[]>(key + '-profiles', profiles).filter((p) => p.key !== riderKey),
      { ...rider, key: riderKey },
    ];
    setProfiles(next);
    mark(write(key + '-profiles', next) && write(key + '-selected', riderKey, true));
  }
  function another() {
    if (last && complete(last)) {
      const next = [...dismissed, last.id];
      dismiss(next);
      write(key + '-finished', next, true);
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
    owned,
    excluded: view?.excluded,
    match,
    ready: view?.ready ?? 0,
    inactive: !!view?.inactive,
    dispatch: view?.dispatch,
    offset: offset.current,
    deadline: {
      ticket: match?.ticket,
      offset: offset.current,
      warning: view?.dispatch?.warningSeconds ?? 10,
    },
    availability,
    another,
    send,
    refresh,
    offline,
    stored,
    loaded: !!view,
  };
}
