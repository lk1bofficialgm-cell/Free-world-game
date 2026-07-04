// Input: keyboard (WASD/arrows, Space, C, M, R, Esc/P) and touch controls
// with a tilt-steering option. Device is auto-detected; both always work.

export const isTouchDevice = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;

export class Controls {
  constructor() {
    this.keys = new Set();
    this.touch = { gas: 0, brake: 0, left: 0, right: 0, hand: 0 };
    this.tilt = 0;
    this.tiltMode = false;
    this.onAction = () => {};

    addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      const map = {
        KeyC: 'camera', KeyM: 'map', KeyR: 'reset',
        Escape: 'pause', KeyP: 'pause',
      };
      if (map[e.code]) this.onAction(map[e.code]);
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());

    // touch buttons
    const bind = (id, prop) => {
      const el = document.getElementById(id);
      if (!el) return;
      const on = (e) => { e.preventDefault(); this.touch[prop] = 1; el.classList.add('pressed'); };
      const off = (e) => { e.preventDefault(); this.touch[prop] = 0; el.classList.remove('pressed'); };
      el.addEventListener('touchstart', on, { passive: false });
      el.addEventListener('touchend', off, { passive: false });
      el.addEventListener('touchcancel', off, { passive: false });
      el.addEventListener('pointerdown', on);
      el.addEventListener('pointerup', off);
      el.addEventListener('pointerleave', off);
    };
    bind('t-gas', 'gas');
    bind('t-brake', 'brake');
    bind('t-steer-l', 'left');
    bind('t-steer-r', 'right');
    bind('t-hand', 'hand');

    addEventListener('deviceorientation', (e) => {
      // steering by tilting the phone (gamma when portrait, beta when landscape)
      const landscape = Math.abs(window.orientation ?? 0) === 90 ||
        screen.orientation?.type?.startsWith('landscape');
      let v = landscape ? (e.beta ?? 0) : (e.gamma ?? 0);
      if ((window.orientation ?? 0) === -90) v = -v;
      this.tilt = Math.max(-1, Math.min(1, v / 22));
    });
  }

  async enableTilt() {
    if (typeof DeviceOrientationEvent !== 'undefined' &&
        DeviceOrientationEvent.requestPermission) {
      try {
        const r = await DeviceOrientationEvent.requestPermission();
        if (r !== 'granted') return false;
      } catch { return false; }
    }
    this.tiltMode = true;
    return true;
  }

  read() {
    const k = this.keys;
    let steer = 0, throttle = 0, brake = 0;
    if (k.has('KeyA') || k.has('ArrowLeft')) steer -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) steer += 1;
    if (k.has('KeyW') || k.has('ArrowUp')) throttle = 1;
    if (k.has('KeyS') || k.has('ArrowDown')) brake = 1;
    const handbrake = k.has('Space') || this.touch.hand > 0;

    throttle = Math.max(throttle, this.touch.gas);
    brake = Math.max(brake, this.touch.brake);
    if (this.tiltMode) steer += this.tilt;
    else steer += this.touch.right - this.touch.left;

    return {
      steer: Math.max(-1, Math.min(1, steer)),
      throttle, brake, handbrake,
    };
  }
}
