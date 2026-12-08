// Astralis physics audit tests (KAN-15, Henchman issue #5).
//
// Dependency-free: Node >= 22, `node --test tests/physics.test.mjs`.
//
// The harness reads index.html ONCE, extracts the single inline <script>, and
// evaluates that exact source inside a fresh `node:vm` context per test. The
// physics implementation is NOT copied here. DOM, canvas, audio and
// requestAnimationFrame are replaced by fixed synthetic mocks, and Math.random
// inside each VM context is replaced by a seeded generator.
//
// Nothing here edits index.html. Synthetic bodies only; no network, no
// external inputs.

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/* ------------------------------------------------------------------------- *
 * Source extraction (read once)
 * ------------------------------------------------------------------------- */

const INDEX_PATH = fileURLToPath(new URL("../index.html", import.meta.url));
const HTML = readFileSync(INDEX_PATH, "utf8");

const scriptMatches = [...HTML.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
assert.equal(
  scriptMatches.length,
  1,
  `expected exactly one <script> block in index.html, found ${scriptMatches.length}`
);
assert.ok(
  !/\bsrc\s*=/i.test(scriptMatches[0][1]),
  "the <script> block must be inline (no src attribute)"
);
const INLINE_SOURCE = scriptMatches[0][2];
const COMPILED = new vm.Script(INLINE_SOURCE, { filename: "index.html#inline-script" });

const VM_TIMEOUT_MS = 20000;

// Archetype buttons exactly as the markup declares them (order, data-type, raw attributes).
const ARCHETYPE_BUTTONS = [...HTML.matchAll(/<button\b([^>]*\bclass="[^"]*\barchetype-btn\b[^"]*"[^>]*)>/g)].map((m) => {
  const type = /\bdata-type="([^"]+)"/.exec(m[1])?.[1];
  assert.ok(type, `archetype button without data-type: ${m[1]}`);
  return { type, id: `archetype-${type}`, attrs: m[1] };
});

/* ------------------------------------------------------------------------- *
 * Synthetic mocks and harness
 * ------------------------------------------------------------------------- */

// Chainable canvas-context stub: any method is a no-op returning the stub, so
// things like createRadialGradient(...).addColorStop(...) do not throw.
function makeCanvasContextStub() {
  const store = {};
  const proxy = new Proxy(store, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return () => proxy;
    },
  });
  return proxy;
}

// mulberry32, installed as Math.random INSIDE the VM context.
function seedSource(seed) {
  assert.ok(Number.isInteger(seed), "seed must be an integer");
  return `(function () {
    let a = ${seed >>> 0} >>> 0;
    Math.random = function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  })();`;
}

function createHarness({ seed = 12345 } = {}) {
  const rafCallbacks = [];
  const tones = [];
  const audioContexts = [];
  const elements = new Map();
  const listeners = new Map();
  const canvasCtx = makeCanvasContextStub();

  function element(id) {
    if (!elements.has(id)) {
      // Attributes and classes are recorded so tests can observe what the page's own handlers set.
      const attributes = new Map();
      const classes = new Set();
      elements.set(id, {
        id,
        width: 0,
        height: 0,
        innerText: "",
        hidden: id === "help-panel",
        dataset: {},
        onclick: null,
        onchange: null,
        setAttribute(name, value) {
          attributes.set(name, String(value));
        },
        getAttribute(name) {
          return attributes.has(name) ? attributes.get(name) : null;
        },
        focus() {},
        classList: {
          add(c) {
            classes.add(c);
          },
          remove(c) {
            classes.delete(c);
          },
          toggle(c, force) {
            const on = force === undefined ? !classes.has(c) : Boolean(force);
            if (on) classes.add(c);
            else classes.delete(c);
            return on;
          },
          contains(c) {
            return classes.has(c);
          },
        },
        closest() {
          return null;
        },
        getContext() {
          return canvasCtx;
        },
      });
    }
    return elements.get(id);
  }

  // Mock archetype buttons, one per markup button, so the page wires its real handlers to them.
  const archetypeElements = ARCHETYPE_BUTTONS.map(({ id, type }) => {
    const el = element(id);
    el.dataset.type = type;
    return el;
  });

  const sandbox = {
    document: {
      getElementById: element,
      querySelectorAll(selector) {
        return selector === ".archetype-btn" ? archetypeElements : [];
      },
    },
    window: {
      innerWidth: 1280,
      innerHeight: 720,
      // Synthetic AudioContext: only counts constructions (the page creates it on the Audio click gesture).
      AudioContext: class {
        constructor() {
          audioContexts.push(this);
        }
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
    },
    performance: {
      now() {
        return 0;
      },
    },
    requestAnimationFrame(cb) {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    },
    __tones: tones,
    __json: "",
  };
  const context = vm.createContext(sandbox);
  const run = (code) => vm.runInContext(code, context, { timeout: VM_TIMEOUT_MS });

  run(seedSource(seed)); // seed before the page script runs
  COMPILED.runInContext(context, { timeout: VM_TIMEOUT_MS });
  // Audio isolation: record tone requests instead of touching WebAudio.
  run("playTone = function (freq, duration, type) { __tones.push([freq, duration, type]); };");

  let autoId = 1;
  const h = {
    run,
    // Host-realm copies (arrays built inside the VM have a different Array.prototype,
    // which assert.deepEqual would reject).
    get tones() {
      return tones.map((t) => [...t]);
    },
    get rafCount() {
      return rafCallbacks.length;
    },
    get audioContextCount() {
      return audioContexts.length;
    },
    // Host-side mock element registered under this id (the same object the page script sees).
    element,
    // Invoke the page's real onclick handler the way a pointer or keyboard activation reaches it.
    click(id) {
      run(`{
        const button = document.getElementById(${JSON.stringify(id)});
        button.onclick({ target: button });
      }`);
    },
    // Dispatch a synthetic window event to the page's own listeners.
    fire(type, props = {}) {
      const event = {
        type,
        target: null,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...props,
      };
      for (const fn of listeners.get(type) ?? []) fn(event);
      return event;
    },
    // Synthetic event target; `interactive` makes closest() report a focusable control.
    target({ interactive = false, panel = false } = {}) {
      return {
        closest(selector) {
          if (selector === ".panel") return panel ? {} : null;
          return interactive ? {} : null;
        },
      };
    },
    callRaf(index = rafCallbacks.length - 1, now = 0) {
      rafCallbacks[index](now);
    },
    body(overrides = {}) {
      return {
        id: autoId++,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        mass: 1,
        radius: 1,
        color: "#ffffff",
        type: "rocky",
        trail: [],
        ...overrides,
      };
    },
    setBodies(list) {
      sandbox.__json = JSON.stringify(list);
      run("bodies = JSON.parse(__json); particles = [];");
    },
    // Plain host-realm snapshot. Non-finite numbers serialize to null and so
    // fail Number.isFinite checks.
    bodies() {
      return JSON.parse(run("JSON.stringify(bodies)"));
    },
    particleCount() {
      return run("particles.length");
    },
    setState(code) {
      run(code);
    },
    loadPreset(name) {
      run(`loadPreset(${JSON.stringify(name)})`);
    },
    stepSub(subDt, n = 1) {
      assert.ok(Number.isFinite(subDt) && Number.isInteger(n));
      run(`for (let i = 0; i < ${n}; i++) stepPhysics(${subDt});`);
    },
    // One "frame" = SUB_STEPS substeps of DT / SUB_STEPS, as in the page loop.
    frames(n) {
      assert.ok(Number.isInteger(n) && n >= 0);
      run(
        `for (let f = 0; f < ${n}; f++) { const sd = DT / SUB_STEPS; for (let i = 0; i < SUB_STEPS; i++) stepPhysics(sd); }`
      );
    },
    constants() {
      return JSON.parse(
        run("JSON.stringify({ G, SOFTENING, SUB_STEPS, DT, ARCHETYPES: Object.keys(ARCHETYPES) })")
      );
    },
    predict(...args) {
      return JSON.parse(run(`JSON.stringify(predictTrajectory(...${JSON.stringify(args)}))`));
    },
    countFloat64Allocations(code) {
      run(`globalThis.__f64 = 0;
        (function (Orig) {
          globalThis.Float64Array = class extends Orig {
            constructor(...a) { super(...a); globalThis.__f64++; }
          };
        })(Float64Array);`);
      run(code);
      return run("__f64");
    },
  };
  return h;
}

/* ------------------------------------------------------------------------- *
 * Host-side helpers
 * ------------------------------------------------------------------------- */

function assertClose(actual, expected, tol, label) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} +/- ${tol}, got ${actual}`
  );
}

function momentum(bodies) {
  let px = 0;
  let py = 0;
  let scale = 0; // sum of m*|v|, used to make tolerances relative
  for (const b of bodies) {
    px += b.mass * b.vx;
    py += b.mass * b.vy;
    scale += b.mass * Math.hypot(b.vx, b.vy);
  }
  return { px, py, scale };
}

function totalMass(bodies) {
  return bodies.reduce((s, b) => s + b.mass, 0);
}

function assertBodyFinite(b, label) {
  for (const k of ["x", "y", "vx", "vy", "mass", "radius"]) {
    assert.ok(Number.isFinite(b[k]), `${label}: ${k} is not finite (${b[k]})`);
  }
}

// Softened (Plummer) total energy matching the implemented force law.
function totalEnergy(bodies, G, eps) {
  let e = 0;
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i];
    e += 0.5 * a.mass * (a.vx * a.vx + a.vy * a.vy);
    for (let j = i + 1; j < bodies.length; j++) {
      const b = bodies[j];
      const r2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 + eps * eps;
      e -= (G * a.mass * b.mass) / Math.sqrt(r2);
    }
  }
  return e;
}

const PRESETS = [
  ["binary", 3],
  ["solar", 5],
  ["figure8", 3],
  ["accretion", 91],
  ["chaos", 18],
];

/* ------------------------------------------------------------------------- *
 * Harness sanity
 * ------------------------------------------------------------------------- */

test("harness: page script loads in the VM with mocks; default preset is binary", () => {
  const h = createHarness();
  assert.equal(h.bodies().length, 3);
  assert.equal(h.rafCount, 1, "page script should schedule exactly one animation frame at load");
  assert.deepEqual(h.constants(), {
    G: 1,
    SOFTENING: 5,
    SUB_STEPS: 4,
    DT: 0.016,
    ARCHETYPES: ["asteroid", "rocky", "gas", "star", "black_hole"],
  });
});

test("harness: preset <select> options match the presets the tests cover", () => {
  const select = HTML.match(/<select id="preset-select"[^>]*>([\s\S]*?)<\/select>/);
  assert.ok(select, "preset-select not found");
  const values = [...select[1].matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(values, PRESETS.map(([name]) => name));
});

/* ------------------------------------------------------------------------- *
 * Zero-force motion
 * ------------------------------------------------------------------------- */

test("zero force: lone body (0,0) v=(2,-1), dt=0.5 -> (1,-0.5), velocity unchanged", () => {
  const h = createHarness();
  h.setState("state.showTrails = false;");
  h.setBodies([h.body({ x: 0, y: 0, vx: 2, vy: -1, mass: 5 })]);
  h.stepSub(0.5);
  const [b] = h.bodies();
  // Position: exact in binary floating point (2*0.5, -1*0.5); tolerance only guards formatting.
  assertClose(b.x, 1, 1e-12, "x");
  assertClose(b.y, -0.5, 1e-12, "y");
  // Velocity only ever receives += 0.5 * 0 * dt, i.e. exact zero, so strict equality is justified.
  assert.equal(b.vx, 2);
  assert.equal(b.vy, -1);
});

test("zero force: ten steps of dt=0.5 give (10,-5) with constant velocity", () => {
  const h = createHarness();
  h.setState("state.showTrails = false;");
  h.setBodies([h.body({ vx: 2, vy: -1 })]);
  h.stepSub(0.5, 10);
  const [b] = h.bodies();
  assertClose(b.x, 10, 1e-12, "x");
  assertClose(b.y, -5, 1e-12, "y");
  assert.equal(b.vx, 2);
  assert.equal(b.vy, -1);
});

test("stepPhysics on an empty body list is a no-op and does not throw", () => {
  const h = createHarness();
  h.setBodies([]);
  h.stepSub(0.004, 3);
  assert.equal(h.bodies().length, 0);
});

/* ------------------------------------------------------------------------- *
 * Force law control
 * ------------------------------------------------------------------------- */

test("force law: pair acceleration equals G*m_other*r/(r^2+eps^2)^1.5, equal and opposite momentum rate", () => {
  const h = createHarness();
  h.setState("state.showTrails = false;");
  const { G, SOFTENING: eps } = h.constants();
  const m1 = 3;
  const m2 = 5;
  const r = 12;
  h.setBodies([h.body({ x: 0, mass: m1 }), h.body({ x: r, mass: m2 })]);
  const dt = 1e-6; // tiny so the position change between half-kicks is negligible
  h.stepSub(dt);
  const [a, b] = h.bodies();
  const k = (r * G) / Math.pow(r * r + eps * eps, 1.5);
  const expectA = m2 * k;
  const expectB = -m1 * k;
  // Relative 1e-8: position drift during dt changes the second kick by ~1e-14 relative.
  assertClose(a.vx / dt, expectA, Math.abs(expectA) * 1e-8, "a0");
  assertClose(b.vx / dt, expectB, Math.abs(expectB) * 1e-8, "a1");
  assert.equal(a.vy, 0);
  assert.equal(b.vy, 0);
  assertClose(m1 * a.vx + m2 * b.vx, 0, 1e-12, "net momentum change");
});

/* ------------------------------------------------------------------------- *
 * Two-body momentum and symmetry
 * ------------------------------------------------------------------------- */

test("symmetric equal-mass pair: momentum, centre of mass and mirror symmetry hold over 25 frames", () => {
  const h = createHarness();
  h.setState("state.showTrails = false;");
  h.setBodies([
    h.body({ x: -40, vy: 1, mass: 100, radius: 2 }),
    h.body({ x: 40, vy: -1, mass: 100, radius: 2 }),
  ]);
  const before = momentum(h.bodies());
  h.frames(25);
  const bs = h.bodies();
  assert.equal(bs.length, 2, "no collision expected at separation ~80 over t=0.4");
  const after = momentum(bs);
  // Pairwise forces cancel up to rounding; allow 1e-9 relative to sum(m|v|) (=200) plus an absolute floor.
  const tol = 1e-9 * (before.scale + 1);
  assertClose(after.px, before.px, tol, "px");
  assertClose(after.py, before.py, tol, "py");
  // Mirror symmetry through the origin (identical arithmetic on mirrored inputs).
  assertClose(bs[0].x, -bs[1].x, 1e-9, "mirror x");
  assertClose(bs[0].y, -bs[1].y, 1e-9, "mirror y");
  assertClose(bs[0].vx, -bs[1].vx, 1e-9, "mirror vx");
  assertClose(bs[0].vy, -bs[1].vy, 1e-9, "mirror vy");
  // Bodies must have actually interacted (guards against a vacuous pass).
  assert.notEqual(bs[0].vx, 0, "gravity should have changed vx");
});

test("asymmetric pair with non-zero net momentum conserves momentum over 25 frames", () => {
  const h = createHarness();
  h.setState("state.showTrails = false;");
  h.setBodies([
    h.body({ x: -60, y: 5, vx: 1, vy: 0.5, mass: 300, radius: 3 }),
    h.body({ x: 50, y: -10, vx: -2, vy: 0, mass: 50, radius: 2 }),
  ]);
  const before = momentum(h.bodies());
  assertClose(before.px, 200, 1e-12, "initial px");
  assertClose(before.py, 150, 1e-12, "initial py");
  h.frames(25);
  const bs = h.bodies();
  assert.equal(bs.length, 2);
  const after = momentum(bs);
  const tol = 1e-9 * (before.scale + 1);
  assertClose(after.px, before.px, tol, "px");
  assertClose(after.py, before.py, tol, "py");
});

/* ------------------------------------------------------------------------- *
 * Collisions: merge
 * ------------------------------------------------------------------------- */

function overlappingPair(h) {
  return [
    h.body({ id: 1, x: 0, y: 0, vx: 3, vy: -1, mass: 6, radius: 2 }),
    h.body({ id: 2, x: 1, y: 0, vx: -1, vy: 5, mass: 2, radius: 1 }),
  ];
}

test("merge: mass and momentum are deterministic (subDt=0 isolates the collision)", () => {
  const h = createHarness();
  h.setState('state.showTrails = false; state.collisionMode = "merge";');
  h.setBodies(overlappingPair(h));
  h.stepSub(0);
  const bs = h.bodies();
  assert.equal(bs.length, 1);
  const [m] = bs;
  assert.equal(m.id, 1, "heavier body is the surviving primary");
  assertClose(m.mass, 8, 1e-12, "mass");
  // p = (6*3 + 2*-1, 6*-1 + 2*5) = (16, 4)  ->  v = p / 8 = (2, 0.5)
  assertClose(m.vx, 2, 1e-12, "vx");
  assertClose(m.vy, 0.5, 1e-12, "vy");
  assertClose(m.mass * m.vx, 16, 1e-12, "px");
  assertClose(m.mass * m.vy, 4, 1e-12, "py");
  // radius = max(2, cbrt(2^3 + 1^3)) = cbrt(9)
  assertClose(m.radius, Math.cbrt(9), 1e-12, "radius");
  assert.equal(h.particleCount(), 12, "merge spawns 12 debris particles");
  assert.deepEqual(h.tones, [[180, 0.2, "triangle"]]);
});

test("merge: characterization - survivor keeps the primary's position (centre of mass is not preserved)", () => {
  const h = createHarness();
  h.setState('state.showTrails = false; state.collisionMode = "merge";');
  h.setBodies(overlappingPair(h));
  h.stepSub(0);
  const [m] = h.bodies();
  assert.equal(m.x, 0);
  assert.equal(m.y, 0);
  // Idealized centre of mass would be x = (6*0 + 2*1)/8 = 0.25. Documented as a model limit in tasks/physics-audit.md.
});

test("merge: result mass/momentum does not depend on body order; equal-mass tie keeps first body", () => {
  const h = createHarness();
  h.setState('state.showTrails = false; state.collisionMode = "merge";');
  const [a, b] = overlappingPair(h);
  h.setBodies([b, a]); // heavier body second
  h.stepSub(0);
  let bs = h.bodies();
  assert.equal(bs.length, 1);
  assert.equal(bs[0].id, 1);
  assertClose(bs[0].mass, 8, 1e-12, "mass");
  assertClose(bs[0].vx, 2, 1e-12, "vx");
  assertClose(bs[0].vy, 0.5, 1e-12, "vy");

  h.setBodies([
    h.body({ id: 10, x: 0, mass: 4, radius: 2, vx: 1 }),
    h.body({ id: 11, x: 1, mass: 4, radius: 2, vx: -1 }),
  ]);
  h.stepSub(0);
  bs = h.bodies();
  assert.equal(bs.length, 1);
  assert.equal(bs[0].id, 10, "tie goes to the first body (b1.mass >= b2.mass)");
  assertClose(bs[0].vx, 0, 1e-12, "vx");
});

test("merge: total momentum and mass are conserved through a real substep (gravity + collision)", () => {
  const h = createHarness();
  h.setState('state.showTrails = false; state.collisionMode = "merge";');
  h.setBodies(overlappingPair(h));
  const before = momentum(h.bodies());
  h.stepSub(0.004);
  const bs = h.bodies();
  assert.equal(bs.length, 1);
  const after = momentum(bs);
  const tol = 1e-9 * (before.scale + 1);
  assertClose(after.px, before.px, tol, "px");
  assertClose(after.py, before.py, tol, "py");
  assertClose(bs[0].mass, 8, 1e-12, "mass");
});

test("merge: non-overlapping bodies are untouched; collision test uses (r1+r2)*0.8", () => {
  const h = createHarness();
  h.setState('state.showTrails = false; state.collisionMode = "merge";');
  // radii 2+1 -> threshold 2.4
  h.setBodies([
    h.body({ id: 1, x: 0, mass: 1, radius: 2 }),
    h.body({ id: 2, x: 2.5, mass: 1, radius: 1 }),
  ]);
  h.stepSub(0);
  assert.equal(h.bodies().length, 2);
  h.setBodies([
    h.body({ id: 1, x: 0, mass: 1, radius: 2 }),
    h.body({ id: 2, x: 2.3, mass: 1, radius: 1 }),
  ]);
  h.stepSub(0);
  assert.equal(h.bodies().length, 1);
});

test("merge: characterization - only one collision is resolved per substep", () => {
  const h = createHarness();
  h.setState('state.showTrails = false; state.collisionMode = "merge";');
  h.setBodies([
    h.body({ id: 1, x: 0, y: 0, mass: 1, radius: 2 }),
    h.body({ id: 2, x: 0.5, y: 0, mass: 2, radius: 2 }),
    h.body({ id: 3, x: 0, y: 0.5, mass: 3, radius: 2 }),
  ]);
  h.stepSub(0);
  assert.equal(h.bodies().length, 2, "first substep resolves a single pair");
  h.stepSub(0);
  const bs = h.bodies();
  assert.equal(bs.length, 1, "second substep resolves the remaining pair");
  assertClose(bs[0].mass, 6, 1e-12, "mass");
});

/* ------------------------------------------------------------------------- *
 * Collisions: shatter ("annihilate")
 * ------------------------------------------------------------------------- */

test("shatter: both colliding bodies are removed (indices 0 and 2), bystander survives", () => {
  const h = createHarness();
  h.setState('state.showTrails = false; state.collisionMode = "shatter";');
  h.setBodies([
    h.body({ id: 1, x: 0, y: 0, mass: 5, radius: 2 }),
    h.body({ id: 2, x: 300, y: 0, mass: 1, radius: 1, vx: 1 }),
    h.body({ id: 3, x: 1, y: 0, mass: 3, radius: 2 }),
  ]);
  h.stepSub(0);
  const bs = h.bodies();
  assert.equal(bs.length, 1);
  assert.equal(bs[0].id, 2);
  assert.equal(h.particleCount(), 30, "shatter spawns 30 debris particles");
  assert.deepEqual(h.tones, [[320, 0.3, "sawtooth"]]);
});

test("shatter: a lone colliding pair leaves zero bodies, then stepping empty state is safe", () => {
  const h = createHarness();
  h.setState('state.showTrails = false; state.collisionMode = "shatter";');
  h.setBodies(overlappingPair(h));
  h.stepSub(0);
  assert.equal(h.bodies().length, 0);
  h.stepSub(0.004, 2);
  assert.equal(h.bodies().length, 0);
});

test("merge vs shatter: same overlapping setup, body count 1 vs 0", () => {
  for (const [mode, expected] of [
    ["merge", 1],
    ["shatter", 0],
  ]) {
    const h = createHarness();
    h.setState(`state.showTrails = false; state.collisionMode = ${JSON.stringify(mode)};`);
    h.setBodies(overlappingPair(h));
    h.stepSub(0);
    assert.equal(h.bodies().length, expected, mode);
  }
});

/* ------------------------------------------------------------------------- *
 * Trails and seeded randomness
 * ------------------------------------------------------------------------- */

test("trails: capped at 40 points; none when disabled; sampling depends only on Math.random", () => {
  let h = createHarness();
  h.run("Math.random = () => 0;"); // always below 0.2 -> push every substep
  h.setBodies([h.body({ vx: 1 })]);
  h.stepSub(0.004, 100);
  assert.equal(h.bodies()[0].trail.length, 40);

  h = createHarness();
  h.run("Math.random = () => 0;");
  h.setState("state.showTrails = false;");
  h.setBodies([h.body({ vx: 1 })]);
  h.stepSub(0.004, 100);
  assert.equal(h.bodies()[0].trail.length, 0);

  h = createHarness();
  h.run("Math.random = () => 0.99;"); // never below 0.2
  h.setBodies([h.body({ vx: 1 })]);
  h.stepSub(0.004, 100);
  assert.equal(h.bodies()[0].trail.length, 0);
});

test("seeded randomness: same seed gives identical chaos preset evolution", () => {
  const snap = (seed) => {
    const h = createHarness({ seed });
    h.loadPreset("chaos");
    h.frames(20);
    return JSON.stringify(h.bodies());
  };
  assert.equal(snap(777), snap(777));
  assert.notEqual(snap(777), snap(778), "different seeds should differ (sanity check on the seeding)");
});

/* ------------------------------------------------------------------------- *
 * Presets: counts, finite state, merge-mode invariants
 * ------------------------------------------------------------------------- */

for (const [name, expectedCount] of PRESETS) {
  test(`preset "${name}": ${expectedCount} bodies, finite and well-formed initial state`, () => {
    const h = createHarness({ seed: 2024 });
    const { ARCHETYPES } = h.constants();
    h.loadPreset(name);
    const bs = h.bodies();
    assert.equal(bs.length, expectedCount);
    const ids = new Set();
    for (const b of bs) {
      assertBodyFinite(b, `${name}#${b.id}`);
      assert.ok(b.mass > 0 && b.radius > 0, `${name}#${b.id}: mass/radius must be positive`);
      assert.ok(ARCHETYPES.includes(b.type), `${name}#${b.id}: unknown type ${b.type}`);
      assert.ok(Array.isArray(b.trail) && b.trail.length === 0);
      ids.add(b.id);
    }
    assert.equal(ids.size, bs.length, "body ids are unique");
    assert.equal(h.particleCount(), 0);
  });

  test(`preset "${name}": 30 frames in merge mode stay finite; mass and momentum conserved`, () => {
    const h = createHarness({ seed: 2024 });
    h.loadPreset(name);
    const start = h.bodies();
    const p0 = momentum(start);
    const m0 = totalMass(start);
    h.frames(30);
    const end = h.bodies();
    assert.ok(end.length >= 1 && end.length <= expectedCount, `count ${end.length} outside [1, ${expectedCount}]`);
    for (const b of end) assertBodyFinite(b, `${name}#${b.id}`);
    // Merge conserves mass exactly (up to summation order) and momentum (up to rounding).
    assertClose(totalMass(end), m0, 1e-9 * m0, "total mass");
    const p1 = momentum(end);
    const tol = 1e-9 * (p0.scale + 1);
    assertClose(p1.px, p0.px, tol, "px");
    assertClose(p1.py, p0.py, tol, "py");
  });
}

test("preset figure8: initial total momentum is zero", () => {
  const h = createHarness();
  h.loadPreset("figure8");
  const p = momentum(h.bodies());
  assertClose(p.px, 0, 1e-9, "px");
  assertClose(p.py, 0, 1e-9, "py");
});

test("presets without close encounters keep their body count (binary, solar, figure8) over 200 frames", () => {
  for (const [name, count] of [
    ["binary", 3],
    ["solar", 5],
    ["figure8", 3],
  ]) {
    const h = createHarness({ seed: 1 });
    h.loadPreset(name);
    h.frames(200);
    const bs = h.bodies();
    for (const b of bs) assertBodyFinite(b, `${name}#${b.id}`);
    assert.equal(bs.length, count, `${name}: unexpected merge/removal`);
  }
});

test("report-only: relative energy drift of binary and solar presets over 3000 frames (no threshold asserted)", (t) => {
  for (const name of ["binary", "solar"]) {
    const h = createHarness({ seed: 1 });
    const { G, SOFTENING } = h.constants();
    h.setState("state.showTrails = false;");
    h.loadPreset(name);
    const e0 = totalEnergy(h.bodies(), G, SOFTENING);
    h.frames(3000);
    const bs = h.bodies();
    for (const b of bs) assertBodyFinite(b, name);
    const e1 = totalEnergy(bs, G, SOFTENING);
    const drift = Math.abs(e1 - e0) / Math.abs(e0);
    assert.ok(Number.isFinite(drift));
    t.diagnostic(
      `${name}: bodies=${bs.length} E0=${e0.toExponential(6)} E1=${e1.toExponential(6)} relDrift=${drift.toExponential(3)}`
    );
  }
});

/* ------------------------------------------------------------------------- *
 * Trajectory prediction
 * ------------------------------------------------------------------------- */

test("predictTrajectory: no bodies -> straight line, 220 finite points, stepDt 0.12, neutral TRAJECTORY label", () => {
  const h = createHarness();
  h.setBodies([]);
  const { path, status } = h.predict(10, -20, 2, 1, 1, 1);
  assert.equal(path.length, 220);
  assert.equal(status, "TRAJECTORY"); // horizon exhausted: no impact/escape observed, no orbit claim
  path.forEach((p, k) => {
    assertClose(p.x, 10 + 2 * 0.12 * (k + 1), 1e-9, `x[${k}]`);
    assertClose(p.y, -20 + 1 * 0.12 * (k + 1), 1e-9, `y[${k}]`);
  });
});

test("predictTrajectory: ESCAPE once |p| > 2800 ends the path early", () => {
  const h = createHarness();
  h.setBodies([]);
  const { path, status } = h.predict(2790, 0, 10, 0, 1, 1);
  assert.equal(status, "ESCAPE");
  assert.ok(path.length >= 1 && path.length < 220);
  const last = path[path.length - 1];
  assert.ok(Math.hypot(last.x, last.y) > 2800);
});

test("predictTrajectory: aimed at a star -> IMPACT near the star; live bodies are not modified", () => {
  const h = createHarness();
  h.setBodies([h.body({ x: 100, y: 0, mass: 3000, radius: 16, type: "star" })]);
  const before = JSON.stringify(h.bodies());
  const { path, status } = h.predict(0, 0, 8, 0, 0.5, 3);
  assert.equal(status, "IMPACT");
  const last = path[path.length - 1];
  assert.ok(Math.hypot(last.x - 100, last.y) < 25, `impact point too far from star: ${JSON.stringify(last)}`);
  assert.equal(JSON.stringify(h.bodies()), before);
});

test("predictTrajectory: finite points and valid status for every preset and several synthetic launches", () => {
  const launches = [
    [0, 0, 0, 0],
    [300, -200, 0.5, 1],
    [-400, 100, 2, -1],
    [50, 50, -6, 4],
  ];
  for (const [name] of PRESETS) {
    const h = createHarness({ seed: 9 });
    h.loadPreset(name);
    const before = JSON.stringify(h.bodies());
    for (const [x, y, vx, vy] of launches) {
      const { path, status } = h.predict(x, y, vx, vy, 10, 5);
      assert.ok(["TRAJECTORY", "ESCAPE", "IMPACT"].includes(status), `${name}: status ${status}`);
      assert.ok(path.length >= 1 && path.length <= 220, `${name}: path length ${path.length}`);
      for (const p of path) {
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `${name}: non-finite point ${JSON.stringify(p)}`);
      }
    }
    assert.equal(JSON.stringify(h.bodies()), before, `${name}: prediction mutated bodies`);
  }
});

/* ------------------------------------------------------------------------- *
 * Page loop wiring (mocked rAF; grid off to keep the draw path cheap)
 * ------------------------------------------------------------------------- */

test("loop: 16 ms advances SUB_STEPS substeps (matches frames(1)); paused loop does not move bodies", () => {
  const a = createHarness({ seed: 5 });
  a.setState("state.showGrid = false;");
  a.callRaf(undefined, 0); // establish the clock without moving bodies
  a.callRaf(undefined, 16); // one complete fixed simulation frame
  assert.equal(a.rafCount, 3, "loop reschedules itself");

  const b = createHarness({ seed: 5 });
  b.frames(1);
  assert.equal(JSON.stringify(a.bodies()), JSON.stringify(b.bodies()));
  assert.notEqual(a.bodies()[0].y, 0, "binary body 0 should have moved");

  a.setState("state.paused = true;");
  const frozen = JSON.stringify(a.bodies());
  a.callRaf(undefined, 32);
  assert.equal(JSON.stringify(a.bodies()), frozen);
});

/* ------------------------------------------------------------------------- *
 * Acceleration-buffer allocation and preview overlap regressions
 * ------------------------------------------------------------------------- */

test("allocation: warmed stepPhysics constructs zero Float64Arrays over repeated same-size steps", () => {
  const h = createHarness();
  h.setState("state.showTrails = false;");
  h.setBodies([h.body({ x: -50, mass: 10 }), h.body({ x: 50, mass: 10 })]);
  h.stepSub(0.004); // warm storage outside instrumentation
  const count = h.countFloat64Allocations("for (let i = 0; i < 50; i++) stepPhysics(0.004);");
  assert.equal(count, 0);
});

test("allocation: growth is one-time; shrink leaves no stale acceleration entries", () => {
  const h = createHarness();
  h.setState("state.showTrails = false;");
  const far = (n) =>
    Array.from({ length: n }, (_, i) => h.body({ x: i * 1000, y: (i % 2) * 700, mass: 5 + i }));
  h.setBodies(far(3));
  h.stepSub(0.004);
  h.setBodies(far(40)); // growth beyond warmed capacity
  assert.ok(h.countFloat64Allocations("stepPhysics(0.004);") <= 4, "growth allocates at most once");
  assert.equal(h.countFloat64Allocations("for (let i = 0; i < 20; i++) stepPhysics(0.004);"), 0);

  // Shrink: a lone body must feel no force from stale entries of earlier larger runs.
  h.setBodies([h.body({ vx: 2, vy: -1, mass: 5 })]);
  h.stepSub(0.5, 3);
  const [b] = h.bodies();
  assert.equal(b.vx, 2);
  assert.equal(b.vy, -1);
  // Shrunk pair matches a fresh harness exactly.
  const pair = (hh) => [hh.body({ id: 1, x: -50, mass: 10 }), hh.body({ id: 2, x: 50, mass: 20 })];
  h.setBodies(pair(h));
  h.stepSub(0.004, 5);
  const fresh = createHarness();
  fresh.setState("state.showTrails = false;");
  fresh.setBodies(pair(fresh));
  fresh.stepSub(0.004, 5);
  assert.equal(JSON.stringify(h.bodies()), JSON.stringify(fresh.bodies()));
});

test("predictTrajectory: radius-1 launch centred on radius-1 body is an immediate IMPACT despite softening", () => {
  const h = createHarness();
  h.setBodies([h.body({ x: 0, y: 0, mass: 1, radius: 1 })]);
  const { path, status } = h.predict(0, 0, 0, 0, 1, 1);
  assert.equal(status, "IMPACT");
  assert.equal(path.length, 1);
});

test("predictTrajectory: collision threshold is 0.8*(r1+r2) on geometric separation", () => {
  const h = createHarness();
  h.setBodies([h.body({ x: 0, y: 0, mass: 1, radius: 1 })]);
  // threshold 1.6: just inside flags immediately, just outside does not.
  assert.equal(h.predict(1.59, 0, 0, 0, 1, 1).status, "IMPACT");
  const out = h.predict(1.61, 0, 0, 0, 1, 1);
  assert.ok(out.path.length > 1 || out.status !== "IMPACT", "outside point must not be flagged on first step");
  assert.notEqual(out.path.length, 1);
});

test("equal elapsed time gives identical simulation frames at 30, 60 and 120 Hz", () => {
  const run = hz => {
    const h = createHarness({ seed: 42 });
    h.setState("state.showGrid = false; state.showTrails = false;");
    h.callRaf(undefined, 0);
    for (let i = 1; i <= hz; i++) h.callRaf(undefined, 1000 * i / hz);
    return h.bodies();
  };
  const baseline = run(60);
  assert.notEqual(baseline[0].y, 0);
  assert.deepEqual(run(30), baseline);
  assert.deepEqual(run(120), baseline);
});

test("a long RAF hiatus advances only bounded simulation time", () => {
  const h = createHarness({ seed: 9 });
  h.setState("state.showGrid = false; state.showTrails = false;");
  const initial = h.bodies();
  h.callRaf(undefined, 0);
  assert.deepEqual(h.bodies(), initial);
  h.callRaf(undefined, 60_000);

  const expected = createHarness({ seed: 9 });
  expected.setState("state.showGrid = false; state.showTrails = false;");
  expected.frames(6);
  assert.deepEqual(h.bodies(), expected.bodies());
});

test("pause freezes particles and resuming drops elapsed paused time", () => {
  const h = createHarness();
  h.setState(`state.showGrid = false; state.showTrails = false;
    particles = [{x: 0, y: 0, vx: 2, vy: 1, life: 1, decay: 0.1, color: "#fff"}];`);
  h.callRaf(undefined, 0);
  h.callRaf(undefined, 16);
  const snapshot = () => JSON.parse(h.run("JSON.stringify(particles[0])"));
  assert.equal(snapshot().x, 2);

  const clickPause = () => h.run(`{
    const button = document.getElementById("btn-pause");
    button.onclick({ target: button });
  }`);
  clickPause();
  h.callRaf(undefined, 32);
  h.callRaf(undefined, 2_000);
  assert.equal(snapshot().x, 2);
  assertClose(snapshot().life, 0.9, 1e-12, "paused particle lifetime");
  clickPause();
  h.callRaf(undefined, 9_000);
  assert.equal(snapshot().x, 2);
  h.callRaf(undefined, 9_016);
  assert.equal(snapshot().x, 4);
});

test("audit control: exact fixed-step boundaries are independent of RAF cadence", () => {
  const harness = () => {
    const h = createHarness({ seed: 42 });
    h.setState("state.showGrid = false; state.showTrails = false;");
    return h;
  };
  for (const elapsed of [48, 160, 960, 1600]) {
    const wanted = harness();
    wanted.frames(elapsed / 16);
    for (const hz of [30, 60, 120, 144]) {
      const h = harness();
      h.callRaf(undefined, 0);
      for (let i = 1; i * 1000 / hz < elapsed; i++) h.callRaf(undefined, i * 1000 / hz);
      h.callRaf(undefined, elapsed);
      assert.equal(h.bodies()[0].y, wanted.bodies()[0].y, `elapsed ${elapsed} ms at ${hz} Hz`);
    }
  }
});

/* ------------------------------------------------------------------------- *
 * Input handling: blur/Escape cancel, Space, wheel, and menu isolation
 * ------------------------------------------------------------------------- */

function press(h, x, y, props = {}) {
  return h.fire("mousedown", { target: h.target(), button: 0, buttons: 1, clientX: x, clientY: y, ...props });
}
function release(h, x, y, props = {}) {
  return h.fire("mouseup", { target: h.target(), button: 0, buttons: 0, clientX: x, clientY: y, ...props });
}

test("input: blur mid-drag cancels the launch; a late mouseup adds nothing; a fresh drag launches exactly one body", () => {
  const h = createHarness();
  assert.equal(h.bodies().length, 3);
  press(h, 400, 300);
  assert.equal(h.run("state.isDragging"), true);
  h.fire("blur");
  assert.equal(h.run("state.isDragging"), false);
  release(h, 450, 300);
  assert.equal(h.bodies().length, 3, "release after blur must not launch");
  press(h, 400, 300);
  h.fire("mousemove", { target: h.target(), buttons: 1, clientX: 380, clientY: 300 });
  release(h, 380, 300);
  assert.equal(h.bodies().length, 4, "fresh drag launches exactly one body");
});

test("input: Escape cancels an in-progress launch or pan without committing", () => {
  const h = createHarness();
  press(h, 400, 300);
  const esc = h.fire("keydown", { target: h.target(), key: "Escape" });
  assert.equal(esc.defaultPrevented, true);
  release(h, 450, 300);
  assert.equal(h.bodies().length, 3);

  const before = h.run("state.camera.x");
  h.fire("mousedown", { target: h.target(), button: 2, buttons: 2, clientX: 100, clientY: 100 });
  h.fire("mousemove", { target: h.target(), buttons: 2, clientX: 160, clientY: 100 });
  assert.equal(h.run("state.camera.x"), before + 60);
  h.fire("keydown", { target: h.target(), key: "Escape" });
  h.fire("mousemove", { target: h.target(), buttons: 2, clientX: 300, clientY: 100 });
  assert.equal(h.run("state.camera.x"), before + 60, "pan stops after Escape");
});

test("input: a mousemove reporting no pressed button cancels a stuck drag and pan", () => {
  const h = createHarness();
  press(h, 10, 10);
  h.fire("mousemove", { target: h.target(), buttons: 0, clientX: 20, clientY: 20 });
  assert.equal(h.run("state.isDragging"), false);
  h.fire("mousedown", { target: h.target(), button: 2, buttons: 2, clientX: 10, clientY: 10 });
  h.fire("mousemove", { target: h.target(), buttons: 0, clientX: 20, clientY: 20 });
  assert.equal(h.run("state.isPanning"), false);
});

test("input: Space toggles pause once from the page, ignores repeats, and is left alone on controls and with modifiers", () => {
  const h = createHarness();
  const space = (props) => h.fire("keydown", { key: " ", code: "Space", ...props });
  const ev = space({ target: h.target() });
  assert.equal(ev.defaultPrevented, true);
  assert.equal(h.run("state.paused"), true);
  space({ target: h.target(), repeat: true });
  assert.equal(h.run("state.paused"), true, "key repeat must not toggle");
  space({ target: h.target() });
  assert.equal(h.run("state.paused"), false);

  const onButton = space({ target: h.target({ interactive: true }) });
  assert.equal(onButton.defaultPrevented, false, "native button/select Space is not hijacked");
  assert.equal(h.run("state.paused"), false);
  space({ target: h.target(), ctrlKey: true });
  space({ target: h.target(), metaKey: true });
  space({ target: h.target(), altKey: true });
  assert.equal(h.run("state.paused"), false, "modifier combinations are not hijacked");
});

test("input: wheel zooms from the canvas but never from a panel; ctrl-wheel is left to the browser", () => {
  const h = createHarness();
  const zoom = () => h.run("state.camera.zoom");
  assert.equal(zoom(), 1);
  const canvasWheel = h.fire("wheel", { target: h.target(), deltaY: -100, deltaMode: 0 });
  assert.equal(canvasWheel.defaultPrevented, true);
  assert.ok(zoom() > 1.09 && zoom() < 1.12, `one notch zooms about 1.1x, got ${zoom()}`);
  const z = zoom();
  h.fire("wheel", { target: h.target({ panel: true }), deltaY: -100, deltaMode: 0 });
  assert.equal(zoom(), z, "wheel over a menu does not zoom");
  h.fire("wheel", { target: h.target(), deltaY: -100, ctrlKey: true });
  assert.equal(zoom(), z, "ctrl-wheel is not hijacked");
  for (let i = 0; i < 200; i++) h.fire("wheel", { target: h.target(), deltaY: 100, deltaMode: 0 });
  assert.equal(zoom(), 0.2, "zoom is clamped");
});

test("input: pressing or right-pressing on a panel starts no drag or pan", () => {
  const h = createHarness();
  h.fire("mousedown", { target: h.target({ panel: true }), button: 0, buttons: 1, clientX: 5, clientY: 5 });
  h.fire("mousedown", { target: h.target({ panel: true }), button: 2, buttons: 2, clientX: 5, clientY: 5 });
  assert.equal(h.run("state.isDragging"), false);
  assert.equal(h.run("state.isPanning"), false);
  release(h, 5, 5);
  assert.equal(h.bodies().length, 3);
});

test("drawing while already paused cannot move or decay existing debris", () => {
  const h = createHarness();
  h.setState(`state.paused = true; state.showGrid = false;
    particles = [{x: 0, y: 0, vx: 2, vy: 1, life: 1, decay: 0.1, color: "#fff"}];`);
  h.callRaf(undefined, 0);
  h.callRaf(undefined, 16);
  const particle = JSON.parse(h.run("JSON.stringify(particles[0])"));
  assert.equal(particle.x, 0);
  assert.equal(particle.y, 0);
  assert.equal(particle.life, 1);
});

/* ------------------------------------------------------------------------- *
 * Toggle buttons expose their pressed state (Grid, Trails, Audio)
 * ------------------------------------------------------------------------- */

const TOGGLES = [
  { id: "btn-grid", stateKey: "showGrid", initial: true },
  { id: "btn-trails", stateKey: "showTrails", initial: true },
  { id: "btn-audio", stateKey: "audioEnabled", initial: false },
];

function buttonTag(id) {
  const m = HTML.match(new RegExp(`<button\\s+id="${id}"([^>]*)>`));
  assert.ok(m, `${id} not found in index.html`);
  return m[1];
}

test("a11y: Grid and Trails start pressed, Audio starts unpressed, matching initial state and active class", () => {
  const h = createHarness();
  for (const { id, stateKey, initial } of TOGGLES) {
    const attrs = buttonTag(id);
    assert.equal(h.run(`state.${stateKey}`), initial, `${id}: initial state`);
    assert.ok(
      attrs.includes(`aria-pressed="${initial}"`),
      `${id}: initial aria-pressed must be "${initial}" in markup, got attributes:${attrs}`
    );
    const classAttr = /\bclass="([^"]*)"/.exec(attrs);
    const hasActive = !!classAttr && classAttr[1].split(/\s+/).includes("active");
    assert.equal(hasActive, initial, `${id}: initial .active class matches the initial state`);
  }
});

test("a11y: every Grid/Trails/Audio activation updates aria-pressed and .active from the same boolean", () => {
  const h = createHarness();
  for (const { id, stateKey, initial } of TOGGLES) {
    const el = h.element(id);
    assert.equal(el.getAttribute("aria-pressed"), null, `${id}: handler has not run yet`);
    let expected = initial;
    for (let press = 1; press <= 4; press++) {
      h.click(id);
      expected = !expected;
      assert.equal(h.run(`state.${stateKey}`), expected, `${id} press ${press}: state`);
      assert.equal(el.getAttribute("aria-pressed"), String(expected), `${id} press ${press}: aria-pressed`);
      assert.equal(el.classList.contains("active"), expected, `${id} press ${press}: .active class`);
    }
  }
});

test("a11y: each toggle changes only its own state, class and aria-pressed", () => {
  const h = createHarness();
  h.click("btn-grid");
  assert.equal(h.run("state.showGrid"), false);
  assert.equal(h.run("state.showTrails"), true);
  assert.equal(h.run("state.audioEnabled"), false);
  assert.equal(h.element("btn-trails").getAttribute("aria-pressed"), null);
  assert.equal(h.element("btn-audio").getAttribute("aria-pressed"), null);

  h.click("btn-trails");
  assert.equal(h.element("btn-grid").getAttribute("aria-pressed"), "false");
  assert.equal(h.element("btn-trails").getAttribute("aria-pressed"), "false");
  assert.equal(h.element("btn-audio").getAttribute("aria-pressed"), null);
});

test("a11y: Audio keeps its gesture behaviour - context created once on the first enabling click, reused after", () => {
  const h = createHarness();
  assert.equal(h.audioContextCount, 0, "no AudioContext before a user gesture");
  h.click("btn-audio");
  assert.equal(h.run("state.audioEnabled"), true);
  assert.equal(h.element("btn-audio").getAttribute("aria-pressed"), "true");
  assert.equal(h.audioContextCount, 1, "AudioContext is created on the enabling click");
  h.click("btn-audio");
  assert.equal(h.run("state.audioEnabled"), false);
  assert.equal(h.element("btn-audio").getAttribute("aria-pressed"), "false");
  assert.equal(h.audioContextCount, 1, "disabling does not create a context");
  h.click("btn-audio");
  assert.equal(h.run("state.audioEnabled"), true);
  assert.equal(h.element("btn-audio").getAttribute("aria-pressed"), "true");
  assert.equal(h.audioContextCount, 1, "the existing context is reused");
});

test("a11y: Grid and Trails toggles still gate drawing and trail recording", () => {
  const h = createHarness();
  h.run("Math.random = () => 0;");
  h.setBodies([h.body({ vx: 1 })]);
  h.click("btn-trails");
  h.stepSub(0.004, 5);
  assert.equal(h.bodies()[0].trail.length, 0, "Trails off records no points");
  h.click("btn-trails");
  h.stepSub(0.004, 5);
  assert.equal(h.bodies()[0].trail.length, 5, "Trails on records points again");
  h.click("btn-grid");
  assert.equal(h.run("state.showGrid"), false);
  h.callRaf(undefined, 0); // draw() with the grid hidden must not throw
});

/* ------------------------------------------------------------------------- *
 * Collision-mode and body-archetype selections expose their pressed state
 * ------------------------------------------------------------------------- */

const COLLISION_BUTTONS = [
  { id: "btn-merge", mode: "merge" },
  { id: "btn-shatter", mode: "shatter" },
];

function hasActiveClass(attrs) {
  const classAttr = /\bclass="([^"]*)"/.exec(attrs);
  return !!classAttr && classAttr[1].split(/\s+/).includes("active");
}

// Pressed attribute of every collision and archetype button, as the page's own handlers left it.
function pressedStates(h) {
  return {
    collision: COLLISION_BUTTONS.map(({ id }) => h.element(id).getAttribute("aria-pressed")),
    archetype: ARCHETYPE_BUTTONS.map(({ id }) => h.element(id).getAttribute("aria-pressed")),
  };
}

test("a11y: Merge and Asteroid start pressed, the other five collision/archetype buttons start unpressed", () => {
  assert.deepEqual(
    ARCHETYPE_BUTTONS.map((b) => b.type),
    ["asteroid", "rocky", "gas", "star", "black_hole"],
    "archetype buttons in markup match the archetype table"
  );
  const h = createHarness();
  assert.equal(h.run("state.collisionMode"), "merge");
  assert.equal(h.run("state.selectedArchetype"), "asteroid");

  const buttons = [
    ...COLLISION_BUTTONS.map(({ id, mode }) => ({ label: id, attrs: buttonTag(id), pressed: mode === "merge" })),
    ...ARCHETYPE_BUTTONS.map(({ type, attrs }) => ({ label: type, attrs, pressed: type === "asteroid" })),
  ];
  assert.equal(buttons.length, 7);
  for (const { label, attrs, pressed } of buttons) {
    assert.ok(
      attrs.includes(`aria-pressed="${pressed}"`),
      `${label}: initial aria-pressed must be "${pressed}" in markup, got attributes:${attrs}`
    );
    assert.equal(hasActiveClass(attrs), pressed, `${label}: initial .active class matches the pressed state`);
  }
  assert.equal(buttons.filter((b) => b.pressed).length, 2);
});

test("a11y: switching collision mode keeps exactly one pressed button and leaves the archetype group alone", () => {
  const h = createHarness();
  const untouched = pressedStates(h).archetype;
  assert.deepEqual(untouched, [null, null, null, null, null], "archetype handlers have not run yet");

  const sequence = ["shatter", "shatter", "merge", "merge", "shatter", "merge"];
  for (const mode of sequence) {
    h.click(mode === "merge" ? "btn-merge" : "btn-shatter");
    assert.equal(h.run("state.collisionMode"), mode);
    for (const { id, mode: buttonMode } of COLLISION_BUTTONS) {
      const pressed = buttonMode === mode;
      assert.equal(h.element(id).getAttribute("aria-pressed"), String(pressed), `${id} after ${mode}`);
      assert.equal(h.element(id).classList.contains("active"), pressed, `${id} .active after ${mode}`);
    }
    const values = pressedStates(h).collision;
    assert.equal(values.filter((v) => v === "true").length, 1, `exactly one pressed after ${mode}`);
    assert.deepEqual(pressedStates(h).archetype, untouched, "archetype group is untouched");
    assert.equal(h.run("state.selectedArchetype"), "asteroid");
  }
});

test("a11y: switching archetype keeps exactly one pressed button and leaves the collision group alone", () => {
  const h = createHarness();
  h.click("btn-shatter"); // a non-default collision choice that must survive archetype changes
  const collisionBefore = pressedStates(h).collision;
  assert.deepEqual(collisionBefore, ["false", "true"]);

  const sequence = ["gas", "gas", "black_hole", "rocky", "star", "asteroid", "star"];
  for (const type of sequence) {
    h.click(`archetype-${type}`);
    assert.equal(h.run("state.selectedArchetype"), type);
    for (const { id, type: buttonType } of ARCHETYPE_BUTTONS) {
      const pressed = buttonType === type;
      assert.equal(h.element(id).getAttribute("aria-pressed"), String(pressed), `${id} after ${type}`);
      assert.equal(h.element(id).classList.contains("active"), pressed, `${id} .active after ${type}`);
    }
    const values = pressedStates(h).archetype;
    assert.equal(values.filter((v) => v === "true").length, 1, `exactly one pressed after ${type}`);
    assert.deepEqual(pressedStates(h).collision, collisionBefore, "collision group is untouched");
    assert.equal(h.run("state.collisionMode"), "shatter");
  }
});

test("a11y: selection behaviour is intact - launches use the pressed archetype and collisions use the pressed mode", () => {
  const h = createHarness();
  h.click("archetype-star");
  press(h, 400, 300);
  release(h, 380, 300);
  const launched = h.bodies().at(-1);
  assert.equal(h.bodies().length, 4);
  assert.equal(launched.type, "star");
  assert.equal(launched.mass, 3000);

  h.click("btn-shatter");
  h.setState('state.showTrails = false;');
  h.setBodies(overlappingPair(h));
  h.stepSub(0);
  assert.equal(h.bodies().length, 0, "shatter removes both bodies");
  h.click("btn-merge");
  h.setBodies(overlappingPair(h));
  h.stepSub(0);
  assert.equal(h.bodies().length, 1, "merge keeps one body");
});
