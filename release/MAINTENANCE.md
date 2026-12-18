# Preview maintenance

Support requests should include the Studio version, browser version, image geometry and a minimal synthetic reproducer. Keep firmware, serial numbers, original images and confidential file listings out of public issues.

Maintenance prioritizes data-loss defects, image compatibility and browser regressions. Repeat the C oracle checks, malformed-image tests, and both browser smoke tests for changes to the WASM engine or persistence paths. Freeze and record dependency, WASM and archive hashes with every candidate.

BOOTSEL and USBFILE Live RO remain experimental until per-device hardware qualification passes. Keep physical writes unavailable. Evidence from Mock or a device model belongs in a separate qualification entry. Review licensing and approvals before adding a device protocol or a new dependency to a public artifact.

The project workflow builds and uploads candidate artifacts. Publishing the repository, deploying Pages and creating a tagged release each require approval from the maintainer.
