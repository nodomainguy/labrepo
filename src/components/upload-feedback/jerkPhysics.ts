export interface ActiveWaveForPhysics {
  id: number;
  originX: number; // DOM viewport px
  originY: number; // DOM viewport px
  radiusPx: number;
  active: boolean;
}

interface JerkItem {
  el: HTMLElement;
  cx: number;
  cy: number;
  x: number;
  y: number;
  rx: number;
  ry: number;
  scale: number;
  vx: number;
  vy: number;
  vrx: number;
  vry: number;
  vScale: number;
  flash: number;
  hitWaves: Set<number>;
}

const STIFFNESS = 210;
const DAMPING = 16;
const WAVE_BAND_PX = 75;

export class JerkPhysicsController {
  private items: JerkItem[] = [];

  /**
   * Snapshot all [data-jerk] elements and their centers before a surge starts
   * to avoid layout thrashing during the 60fps loop.
   */
  public captureTargets(): void {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-jerk]'));
    const existing = new Map(this.items.map((item) => [item.el, item]));

    this.items = nodes
      .map((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return null;
        const prev = existing.get(el);
        if (prev) {
          prev.cx = rect.left + rect.width / 2;
          prev.cy = rect.top + rect.height / 2;
          return prev;
        }
        return {
          el,
          cx: rect.left + rect.width / 2,
          cy: rect.top + rect.height / 2,
          x: 0,
          y: 0,
          rx: 0,
          ry: 0,
          scale: 1,
          vx: 0,
          vy: 0,
          vrx: 0,
          vry: 0,
          vScale: 0,
          flash: 0,
          hitWaves: new Set<number>(),
        };
      })
      .filter((item): item is JerkItem => item !== null);
  }

  public step(dtSeconds: number, waves: ActiveWaveForPhysics[]): boolean {
    const dt = Math.min(dtSeconds, 0.032);
    let anyActive = false;

    for (const item of this.items) {
      // Check collisions with advancing wave fronts
      for (const wave of waves) {
        if (!wave.active || item.hitWaves.has(wave.id)) continue;

        const dxRaw = item.cx - wave.originX;
        const dyRaw = item.cy - wave.originY;
        const dist = Math.hypot(dxRaw, dyRaw);

        if (Math.abs(dist - wave.radiusPx) < WAVE_BAND_PX) {
          item.hitWaves.add(wave.id);
          const inv = dist > 0.001 ? 1 / dist : 0;
          const dx = dxRaw * inv;
          const dy = dyRaw * inv;

          item.vx += dx * 210;
          item.vy += dy * 210;
          item.vrx += -dy * 95;
          item.vry += dx * 95;
          item.vScale += 0.65;
          item.flash = 1.0;
        }
      }

      // Spring-damper integration
      const ax = -STIFFNESS * item.x - DAMPING * item.vx;
      const ay = -STIFFNESS * item.y - DAMPING * item.vy;
      const arx = -STIFFNESS * item.rx - DAMPING * item.vrx;
      const ary = -STIFFNESS * item.ry - DAMPING * item.vry;
      const aScale = -STIFFNESS * (item.scale - 1) - DAMPING * item.vScale;

      item.vx += ax * dt;
      item.vy += ay * dt;
      item.vrx += arx * dt;
      item.vry += ary * dt;
      item.vScale += aScale * dt;

      item.x += item.vx * dt;
      item.y += item.vy * dt;
      item.rx += item.vrx * dt;
      item.ry += item.vry * dt;
      item.scale += item.vScale * dt;
      item.flash *= Math.pow(0.06, dt);

      const settled =
        Math.abs(item.x) < 0.08 &&
        Math.abs(item.y) < 0.08 &&
        Math.abs(item.vx) < 0.5 &&
        Math.abs(item.vy) < 0.5 &&
        Math.abs(item.rx) < 0.08 &&
        Math.abs(item.ry) < 0.08 &&
        Math.abs(item.scale - 1) < 0.001 &&
        item.flash < 0.01;

      if (settled) {
        this.clearElementStyles(item.el);
        item.x = 0;
        item.y = 0;
        item.rx = 0;
        item.ry = 0;
        item.scale = 1;
        item.vx = 0;
        item.vy = 0;
        item.vrx = 0;
        item.vry = 0;
        item.vScale = 0;
        item.flash = 0;
      } else {
        anyActive = true;
        item.el.style.willChange = 'transform';
        item.el.style.transform = `perspective(900px) translate3d(${item.x.toFixed(2)}px, ${item.y.toFixed(2)}px, 0) rotateX(${item.rx.toFixed(2)}deg) rotateY(${item.ry.toFixed(2)}deg) scale(${item.scale.toFixed(4)})`;
        if (item.flash > 0.01) {
          item.el.style.boxShadow = `0 0 ${(20 * item.flash).toFixed(1)}px rgba(139, 92, 246, ${(0.38 * item.flash).toFixed(3)})`;
        } else {
          item.el.style.boxShadow = '';
        }
      }
    }

    return anyActive;
  }

  public resetAll(): void {
    for (const item of this.items) {
      this.clearElementStyles(item.el);
    }
    this.items = [];
  }

  private clearElementStyles(el: HTMLElement): void {
    el.style.transform = '';
    el.style.boxShadow = '';
    el.style.willChange = '';
  }
}
