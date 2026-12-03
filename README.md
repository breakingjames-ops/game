# Astralis

An interactive N-Body Orbital Gravity & Spacetime Sandbox running in a single self-contained HTML file.

## Features
- **Velocity Verlet Engine**: Stable planetary orbits with mechanical energy conservation.
- **Warped Spacetime Grid**: Dynamic 2D Einsteinian gravity well mesh.
- **Slingshot Trajectory Prediction**: Real-time forward numerical integration with orbital classification (`BOUND`, `ESCAPE`, `IMPACT`).
- **Collision Dynamics**: Momentum-conserving mergers or explosive debris fragmentation.
- **Presets**: Binary Star Dance, Solar System, Figure-8 Choreography, Black Hole Accretion, and Chaos Cluster.

## Running Locally
Open `index.html` in any modern web browser. No installation or external dependencies required.

## Project documentation

- [Architecture](ARCHITECTURE.md) explains the sandbox's components and constraints.
- [Original scaffolding brief](SOURCE.md) records the starting requirements.
- [Deployment reference](tasks/deploy-reference.yml) is an example workflow kept outside the active GitHub Actions directory.

## Project status
This baseline comes from the supplied source document; features and architecture constraints have not yet been independently verified. The proposed relativistic task is a future experiment, not a claim of scientific accuracy. The Pages workflow in `tasks/deploy-reference.yml` is a reference only; deployment is not enabled.

