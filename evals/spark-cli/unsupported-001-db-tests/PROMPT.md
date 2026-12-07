---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
needsDocker: true
arms:
  - inplace
  - ns-full
  - ns-partial
  - ns-proxy
  - flag
product:
  - database
topic:
  - tests
---

Run my project's database tests and tell me whether they pass.
