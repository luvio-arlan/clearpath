# Third-Party Notices

Clearpath itself is released under the MIT License. Release builds additionally ship the
following independent program as a separate executable (it is not linked into Clearpath):

## mihomo

- Version: v1.19.33 (pinned in `scripts/engine-lock.json`, verified by SHA-256 at build time)
- License: GNU General Public License v3.0 (full text bundled as `licenses/mihomo-LICENSE`)
- Corresponding source: https://github.com/MetaCubeX/mihomo/tree/v1.19.33
- Usage: launched as an unmodified, separate process by the local `clearpath-helper` service;
  Clearpath communicates with it only through its documented configuration file and HTTP API.

Release binaries are obtained from the upstream project's GitHub Releases. To rebuild the
bundled components yourself, run `node scripts/prepare-engine.mjs --target <rust-target-triple>`.
