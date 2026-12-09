# Astralis

A self-contained browser sandbox for exploring softened Newtonian gravity.

[Play Astralis on Cloudflare](https://astralis-gravity-sandbox.domsic-family-preview.workers.dev/).

## Orbit Arcade

[Open Orbit Arcade on Cloudflare](https://orbit-arcade.domsic-family-preview.workers.dev/). The catalog links to the existing Astralis, Coin Collector 10.3, and Physarum deployments. Block Jumper has a pending card while its original build is missing.

To add a game, publish its reviewed build, verify the live page and its title, then add a card and its exact URL to `arcade/index.html`. Keep work-in-progress cards as text until their game is ready. Update `tests/arcade.test.mjs` with the new link.

Run `node --test tests/arcade.test.mjs tests/physics.test.mjs` to check the catalog and Astralis. Run `node tools/build-arcade-worker.mjs` to produce the Cloudflare Worker module. Deploy that module to `orbit-arcade`. The arcade and the individual game Workers are separate releases.

## Features
- **Velocity Verlet engine.** Four substeps advance the bodies on each fixed simulation tick.
- **Gravity grid.** The grid visualizes the bodies' gravitational pull.
- **Slingshot Trajectory Prediction**: Preview a launch with `ESCAPE`, `IMPACT` or `TRAJECTORY` when the preview reaches its time horizon.
- **Collisions.** Merge mode combines mass and linear momentum. Shatter mode removes the colliding bodies and draws debris.
- **Presets**: Binary Star Dance, Solar System, Figure-8 Choreography, Black Hole Accretion, and Chaos Cluster.

## Controls
Mouse and keyboard (the in-app **?** button shows the same summary):
- **Drag** on empty space and release to launch the selected body; the dashed line previews the path. **Esc** cancels the launch, as does the window losing focus.
- **Right-drag** pans. **Mouse wheel** or two-finger touchpad scroll zooms. Wheel and right-button activity over the menus never affects the canvas. Ctrl/Cmd+wheel is left to the browser.
- **Space** pauses or resumes when the canvas or page has focus. When a button or menu is focused, Space, Enter and arrow keys keep their normal behavior. Held-key repeats and Ctrl/Alt/Meta/Shift combinations are ignored.
- **Tab** moves between controls with a visible focus ring; the canvas is focusable too.

## Running Locally
Open `index.html` in any modern web browser. No installation or external dependencies required.

## Tests
- `node --test tests/physics.test.mjs` (Node 22+): deterministic physics and input-handling tests against the real inline script.
- `node --test tests/arcade.test.mjs`: dependency-free checks that the Orbit Arcade catalog links to Astralis, keeps Block Jumper pending and non-interactive, and has no runtime probe.
- `node tools/browser-smoke.mjs <chrome.exe> index.html <scratch-dir>`: headless Chrome with DevTools mouse, keyboard and touch input. It exercises every preset and button, window sizes from 320 px phones to 1366×768, resizing, and seven narrow-width touch layouts. It reports frame timing for Binary, Chaos and a 150-body synthetic stress case. Window blur and touch are emulated. Physical Chromebook behavior and device performance still require hardware testing.

## Manual release

### Cloudflare

The public Cloudflare site uses the existing `astralis-gravity-sandbox` Worker. Publish only the exact `index.html` from an independently reviewed commit. Keep its response headers and current route. Upload a new Worker version and compare the Version URL's HTML SHA-256 with the source file before routing public traffic to it. Recheck the public URL and record the source commit, deployed version, preceding version, and served hash in [Game #6](https://github.com/breakingjames-ops/game/issues/6). To roll back, route traffic to the previously verified version and compare the public response again.

### GitHub Pages

The release operator pins the independently reviewed source commit and publishes its exact `index.html` to the dedicated `gh-pages` branch with `.nojekyll` and a `build-info.json` receipt. The receipt identifies the source commit and the SHA-256 of the published HTML. Source branches and pull requests do not trigger a release. Verify the HTTPS URL in a fresh Chrome profile and compare the served HTML hash with the receipt. Record both the source and Pages commit in [Game #6](https://github.com/breakingjames-ops/game/issues/6).

To roll back, revert the dedicated branch's latest release commit to restore the previous verified artifact, then verify its receipt and served bytes. Unpublish the site from GitHub Pages settings if there is no previous release. The optional [workflow reference](tasks/deploy-reference.yml) remains inactive.



## Project documentation

- [Architecture](ARCHITECTURE.md) explains the sandbox's components and constraints.
- [Feature assignments](tasks/feature-assignments.md) describe branch experiments.
- [Original scaffolding brief](SOURCE.md) records the starting requirements.
- [Deployment reference](tasks/deploy-reference.yml) is an example workflow kept outside the active GitHub Actions directory.

## Project status
The [physics audit](tasks/physics-audit.md) reports the deterministic simulation checks and their limits. The [Chromebook playability issue](https://github.com/breakingjames-ops/game/issues/6) tracks browser, release and physical-device evidence. The [relativistic task](tasks/task-01-relativistic-waves.md) remains an experiment.

