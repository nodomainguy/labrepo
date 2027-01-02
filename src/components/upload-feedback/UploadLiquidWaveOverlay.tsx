import { useEffect, useRef } from 'react';
import { subscribeUploadFeedback } from './uploadFeedbackStore';
import { JerkPhysicsController, type ActiveWaveForPhysics } from './jerkPhysics';

const VERTEX_SHADER_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `
precision highp float;

varying vec2 v_uv;
uniform vec2 u_resolution;
uniform float u_time;
// Each wave: xy = origin in UV (0..1), z = radius (in height-normalized units), w = strength (0..1)
uniform vec4 u_waves[4];

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * noise(p);
    p = p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

// Iridescent colorful liquid palette (cyan -> violet -> magenta -> warm coral)
vec3 iridescent(float t) {
  vec3 a = vec3(0.45, 0.55, 0.85);
  vec3 b = vec3(0.45, 0.42, 0.45);
  vec3 c = vec3(1.0, 1.0, 1.0);
  vec3 d = vec3(0.00, 0.33, 0.67);
  return a + b * cos(6.28318 * (c * t + d));
}

void main() {
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  vec2 p = vec2(v_uv.x * aspect, v_uv.y);

  vec3 totalColor = vec3(0.0);
  float totalAlpha = 0.0;

  for (int i = 0; i < 4; i++) {
    vec4 w = u_waves[i];
    if (w.w <= 0.001) continue;

    vec2 origin = vec2(w.x * aspect, w.y);
    vec2 diff = p - origin;
    float dist = length(diff);

    // Organic fluid turbulence along the wave front
    float n = fbm(p * 3.2 + vec2(u_time * 0.9, -u_time * 0.7) + float(i) * 2.1);
    float warpedDist = dist + (n - 0.5) * 0.14;

    float thickness = 0.16;
    float delta = warpedDist - w.z;

    // Chromatic RGB dispersion across the wave crest
    float bandR = exp(-pow((delta - 0.018) / thickness, 2.0));
    float bandG = exp(-pow(delta / thickness, 2.0));
    float bandB = exp(-pow((delta + 0.018) / thickness, 2.0));

    // Specular glossy caustic highlight on the leading crest
    float crest = exp(-pow((delta + 0.025) / (thickness * 0.28), 2.0));
    float caustic = pow(max(0.0, fbm(p * 7.5 - diff * 2.0 + u_time * 1.4)), 2.2);

    vec3 baseCol = iridescent(n * 0.85 + float(i) * 0.22 + u_time * 0.35);
    vec3 prismCol = vec3(baseCol.r * bandR, baseCol.g * bandG, baseCol.b * bandB);
    vec3 specCol = vec3(1.0, 0.98, 1.0) * crest * (0.45 + 0.55 * caustic);

    float waveAlpha = max(bandG, max(bandR, bandB)) * 0.62 * w.w;
    totalColor += (prismCol * 0.95 + specCol * 0.75) * w.w;
    totalAlpha = max(totalAlpha, waveAlpha);
  }

  gl_FragColor = vec4(totalColor, clamp(totalAlpha, 0.0, 0.85));
}
`;

interface WaveSlot {
  id: number;
  domOx: number; // 0..1 (left -> right)
  domOy: number; // 0..1 (top -> bottom)
  startTime: number;
  duration: number;
}

const CORNERS: Array<{ domOx: number; domOy: number; delayMs: number }> = [
  { domOx: 0.0, domOy: 1.0, delayMs: 0 },   // bottom-left
  { domOx: 1.0, domOy: 0.0, delayMs: 60 },  // top-right
  { domOx: 0.0, domOy: 0.0, delayMs: 120 }, // top-left
  { domOx: 1.0, domOy: 1.0, delayMs: 180 }, // bottom-right
];

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function UploadLiquidWaveOverlay() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const gl = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: true,
    });
    if (!gl) return;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vs || !fs) return;

    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;

    gl.useProgram(program);

    const posBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );

    const posLoc = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const uResLoc = gl.getUniformLocation(program, 'u_resolution');
    const uTimeLoc = gl.getUniformLocation(program, 'u_time');
    const uWavesLoc =
      gl.getUniformLocation(program, 'u_waves') ??
      gl.getUniformLocation(program, 'u_waves[0]');

    const physics = new JerkPhysicsController();
    const waveUniformData = new Float32Array(16);
    let activeWaves: WaveSlot[] = [];
    let waveCounter = 1;
    let rafId: number | null = null;
    let lastFrameTime = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(window.innerHeight * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    resize();
    window.addEventListener('resize', resize);

    const renderFrame = (now: number) => {
      const dt = lastFrameTime ? (now - lastFrameTime) / 1000 : 0.016;
      lastFrameTime = now;

      const width = window.innerWidth;
      const height = Math.max(window.innerHeight, 1);
      const aspect = width / height;
      const maxRadiusGL = Math.hypot(aspect, 1) + 0.35;

      let anyWaveAlive = false;
      const physicsWaves: ActiveWaveForPhysics[] = [];
      waveUniformData.fill(0);

      for (let i = 0; i < 4; i++) {
        const w = activeWaves[i];
        if (!w) continue;

        const elapsed = now - w.startTime;
        if (elapsed < 0) {
          // Staggered wave not launched yet
          anyWaveAlive = true;
          continue;
        }

        const progress = elapsed / w.duration;
        if (progress <= 1.0) {
          anyWaveAlive = true;
          // Smooth ease-out expansion
          const eased = 1 - Math.pow(1 - progress, 2.2);
          const radiusGL = eased * maxRadiusGL;
          // Fade in quickly, fade out smoothly near the end
          const fadeIn = Math.min(progress / 0.08, 1);
          const fadeOut = progress > 0.72 ? Math.max(0, 1 - (progress - 0.72) / 0.28) : 1;
          const strength = fadeIn * fadeOut;

          // WebGL UV y is flipped relative to DOM viewport y
          waveUniformData[i * 4 + 0] = w.domOx;
          waveUniformData[i * 4 + 1] = 1.0 - w.domOy;
          waveUniformData[i * 4 + 2] = radiusGL;
          waveUniformData[i * 4 + 3] = strength;

          physicsWaves.push({
            id: w.id,
            originX: w.domOx * width,
            originY: w.domOy * height,
            radiusPx: radiusGL * height,
            active: true,
          });
        }
      }

      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      if (anyWaveAlive) {
        gl.uniform2f(uResLoc, canvas.width, canvas.height);
        gl.uniform1f(uTimeLoc, now * 0.001);
        gl.uniform4fv(uWavesLoc, waveUniformData);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }

      const physicsActive = physics.step(dt, physicsWaves);

      if (anyWaveAlive || physicsActive) {
        rafId = window.requestAnimationFrame(renderFrame);
      } else {
        // Zero idle overhead: stop loop and clear canvas
        rafId = null;
        lastFrameTime = 0;
        activeWaves = [];
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    };

    const launchSurge = () => {
      const now = performance.now();
      physics.captureTargets();
      activeWaves = CORNERS.map((c) => ({
        id: waveCounter++,
        domOx: c.domOx,
        domOy: c.domOy,
        startTime: now + c.delayMs,
        duration: 1150,
      }));

      if (rafId === null) {
        lastFrameTime = now;
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    const unsubscribe = subscribeUploadFeedback(launchSurge);

    return () => {
      unsubscribe();
      window.removeEventListener('resize', resize);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      physics.resetAll();
      gl.deleteBuffer(posBuffer);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 w-screen h-screen pointer-events-none"
      style={{ zIndex: 200 }}
    />
  );
}

export default UploadLiquidWaveOverlay;
