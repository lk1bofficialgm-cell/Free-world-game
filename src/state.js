// Persistent settings, car choice and best times (localStorage).

const KEY = 'naugatuck-drive';

export const DEFAULTS = {
  traffic: 1,
  time: 'noon',
  weather: 'clear',
  peds: 1,
  sound: 1,
  draw: 1,          // 0 near / 1 auto / 2 far
  steer: 'buttons', // touch steering: buttons | tilt
  carIndex: 0,
  paint: null,
  tune: { speed: 50, accel: 50, handling: 50 },
};

function load() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; }
  catch { return { ...DEFAULTS }; }
}

export const state = load();

export function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* private mode */ }
}

export function savePreset() {
  const { traffic, time, weather, peds, sound, draw, steer } = state;
  try { localStorage.setItem(KEY + '-preset', JSON.stringify({ traffic, time, weather, peds, sound, draw, steer })); } catch {}
}

export function loadPreset() {
  try {
    const p = JSON.parse(localStorage.getItem(KEY + '-preset') || 'null');
    if (p) { Object.assign(state, p); save(); return true; }
  } catch {}
  return false;
}

export function bestTime(trialId) {
  try { return JSON.parse(localStorage.getItem(`${KEY}-best-${trialId}`) || 'null'); }
  catch { return null; }
}

export function setBestTime(trialId, ms) {
  const prev = bestTime(trialId);
  if (prev == null || ms < prev) {
    try { localStorage.setItem(`${KEY}-best-${trialId}`, String(ms)); } catch {}
    return true;
  }
  return false;
}
