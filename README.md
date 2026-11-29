# Astralis

A self-contained browser sandbox for exploring softened Newtonian gravity.

## Features
- Four Velocity Verlet substeps advance the bodies each animation frame. The grid visualizes their gravitational pull.
- The slingshot previews a test particle against the bodies' current positions and labels it `BOUND ORBIT`, `ESCAPE` or `IMPACT`.
- Merge mode combines mass and linear momentum. Shatter mode removes the colliding bodies and draws debris particles.
- Five presets are available in the selector, from Binary Star Dance to Chaos Cluster.

## Running Locally
Open [index.html](index.html) in a browser. Drag with the left mouse button to aim and release to launch the selected body. Drag with the right button to pan and use the wheel to zoom.

## Working on the simulation

Start with the [engine architecture](ARCHITECTURE.md). The [feature assignments](tasks/feature-assignments.md) describe branch experiments. The [relativistic wave proposal](tasks/task-01-relativistic-waves.md) describes future work. [SOURCE.md](SOURCE.md) preserves the original input, including a historical copy of the app. Edit the running simulation in [index.html](index.html).

The [Pages workflow reference](tasks/deploy-reference.yml) is stored outside the active workflows directory. The default branch has no deployment workflow.

