# Changelog

All notable changes to this project will be documented in this file.

## 1.0.0 - Unreleased

### Breaking Changes

- Require Node.js 22.12 or newer and build for the Node 22 runtime target.
- Treat existing DNS records and same-name Cloudflare tunnels as collisions instead of overwriting or reusing them.

### Added

- Add Vitest coverage for tunnel teardown, DNS ownership, Cloudflare helper behavior, and CLI lifecycle handling.
- Add documentation for explicit module cleanup expectations and owned-resource deletion behavior.

### Changed

- Harden tunnel teardown so `close()` cleans up owned Cloudflare resources even before `connect()` is called.
- Make `close()` idempotent for concurrent calls and retryable after cleanup failures.
- Wait for the `cloudflared` child process to exit after `SIGTERM`, with a `SIGKILL` fallback when it does not stop in time.
- Propagate the selected zone through DNS lookup, create, and delete paths.
- Use paginated Cloudflare SDK iteration for zones, DNS records, and tunnel collision checks.
- Tolerate missing Husky during package prepare.

### Fixed

- Stop treating `child.killed` as proof that `cloudflared` has exited.
- Stop throwing from child-process event handlers during unexpected cloudflared failures.
- Prevent teardown from deleting DNS records that were not created by this tunnel instance.
- Make Cloudflare tunnel deletion tolerate already-deleted or not-found tunnels.
- Increase the CLI async shutdown budget to 15 seconds so DNS and tunnel cleanup have time to finish.
- Make `tunnler init` exit nonzero on credential setup failure and only print success after credentials are written.
- Fix README spelling and cleanup wording.

## 0.0.3 - 2025-08-10

### Changed

- Exclude source map files from the published npm package.

## 0.0.2 - 2025-08-10

### Changed

- Correct package metadata and repository information for publishing.
- Clarify credential documentation.

## 0.0.1 - 2025-08-10

### Added

- Add the initial `tunnler` library for creating Cloudflare tunnels with DNS management.
- Add the `tunnler` CLI, including tunnel creation and interactive credential initialization.
- Add credential loading from the Tunnler credentials file, environment variables, and `.env` files.
- Add README, license, npm publish configuration, and build scripts.
