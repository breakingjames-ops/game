# Astralis Architecture Specification

## 1. Engine Core
- **Integration.** The animation loop accumulates elapsed time and consumes it in fixed 16 ms ticks. Each tick advances the simulation by `DT = 0.016` in four equal Velocity Verlet substeps. The loop clamps the elapsed time from a single rendered frame to 100 ms and clears accumulated time while paused.
- **Force.** For displacement $\mathbf{r}$ from body 1 to body 2, the force on body 1 is $G m_1 m_2\,\mathbf{r}/(\lVert\mathbf{r}\rVert^2+\epsilon^2)^{3/2}$. The engine uses $G=1$ and $\epsilon=5$.
- **World coordinates.** `state.camera` maps world coordinates to screen pixels. On resize, the world origin maps to the viewport center.

## 2. Global State Schema
```javascript
let bodies = [
  {
    id: Number,
    x: Number,
    y: Number,
    vx: Number,
    vy: Number,
    mass: Number,
    radius: Number,
    color: String,
    type: 'asteroid' | 'rocky' | 'gas' | 'star' | 'black_hole',
    trail: Array<{x, y}>
  }
];
```

## 3. Strict Development Rules for AI Agents
- `stepPhysics(subDt)` advances live bodies using `computeAccelerations()` and resolves collisions. `predictTrajectory()` separately simulates a test particle for the aiming overlay.
- `advanceParticles()` updates debris once per simulation tick. `draw()` renders the bodies, trails, debris and aiming overlay, including while paused.
- Reuse buffers and scalars in hot paths. The acceleration routine allocates typed arrays when capacity grows. Trails append point objects and the grid creates displacement objects.
- The entire game must remain self-contained in a single file (`index.html`) without external CDN libraries.



