export const km = (n: number) => (n / 1000).toFixed(2) + ' km';
export const money = (n: number) => '₹' + n.toFixed(2);
const pad = (n: number) => String(n).padStart(2, '0');
export const eta = (minutes: number) => {
  const t = Math.round(minutes);
  return (
    pad(Math.floor(t / 60) % 24) +
    ':' +
    pad(t % 60) +
    (t >= 1440 ? ' +' + Math.floor(t / 1440) + 'd' : '')
  );
};
export function duration(seconds: number) {
  const s = Math.round(seconds);
  return (
    (s >= 3600 ? Math.floor(s / 3600) + 'h ' : '') +
    (Math.floor(s / 60) % 60) +
    'm ' +
    pad(s % 60) +
    's'
  );
}

export function clock(seconds: number) {
  const t = Math.max(0, Math.floor(seconds));
  return [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60].map(pad).join(':');
}
export function arrivalClock(startMinutes: number, elapsed: number) {
  const time = startMinutes * 60 + elapsed;
  return clock(time % 86400) + (time >= 86400 ? ' +' + Math.floor(time / 86400) + 'd' : '');
}
