# Historical local smoke memory sample (pre-tightened container sizing)

These observations were captured before the MongoDB cache and demo image/build limits were tightened. Treat the table below as a historical point-in-time sample, not as a capacity estimate for current demo deployments. Current default container limits are listed in `DEPLOY.md`; 2 GB VMs build serially and use the demo backend image without Chromium.

Measured with Docker `stats --no-stream` after a successful local `icpdemo` smoke run on the developer's ARM64 Mac, with one login, ten temporary organization creations, SSRF checks, an HTTPS public echo POST, an SSE connection, and Mongo backup/restore dry run. Values are point-in-time, rounded, and not a VM benchmark.

| Service | Memory in use | Container limit | Percent |
| --- | ---: | ---: | ---: |
| backend | 100.80 MiB | 544 MiB | 18.53% |
| caddy | 18.95 MiB | 96 MiB | 19.74% |
| frontend | 8.80 MiB | 80 MiB | 11.00% |
| mongodb | 122.50 MiB | 256 MiB | 47.87% |
| stage-runner | 25.38 MiB | 512 MiB | 4.96% |
| **Total observed** | **276.43 MiB** | **1,488 MiB** | — |

The smoke run used an authenticated single-node replica set and demonstrated the stage-runner isolation health check. The measured total does not include host operating-system memory, Docker daemon overhead, or build-time peaks. A real Ubuntu VM still needs a measurement under representative use.
