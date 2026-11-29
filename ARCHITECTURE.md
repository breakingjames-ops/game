# Astralis Architecture Specification

## 1. Engine Core
- **Integration.** Each running animation frame advances `DT = 0.016` simulation units in four equal Velocity Verlet substeps.
- **Force.** For displacement $\mathbf{r}$ from body 1 to body 2, the force on body 1 is $G m_1 m_2\,\mathbf{r}/(\lVert\mathbf{r}\rVert^2+\epsilon^2)^{3/2}$. The engine uses $G=1$ and $\epsilon=5$.
- **World coordinates.** The camera in `state.camera` maps world coordinates to screen pixels. On resize, the world origin maps to the viewport center.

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
- `stepPhysics(subDt)` advances live bodies using `computeAccelerations()` and collision resolution. `predictTrajectory()` separately simulates a test particle for the aiming overlay.
- `draw()` renders the bodies, trails, particles and aiming overlay.
- The performance target is zero allocations per physics or rendering step. The current acceleration routine constructs typed arrays each call, trails append point objects, and the grid creates displacement objects. Reuse buffers or scalars when changing those paths.
- The entire game must remain self-contained in a single file (`index.html`) without external CDN libraries.



