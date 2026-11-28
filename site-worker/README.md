# Site worker

One entry point for a small static site. The gateway command is `site.build`. Generated files stay in `jobs/sites/<job-id>/` and are not committed.

The worker is pinned to oh-my-pi `19.2.1`, the same version as the [CAR-4](https://github.com/TimCares/Q-Siri/tree/car-4/runtime-experiment/experiments/omp-runtime) experiment. It does not launch that package, upgrade it, or start its subagents. The pinned CLI is a Bun program, and its built-in write helper accepts absolute paths, so the files here are written by a `sandbox-exec` child instead.

From the repository root:

```sh
node --test site-worker/fixture.mjs
node --test mac-gateway/test-site-job.mjs
```

The fixture writes `site-worker/evidence/confinement.json`. That record lists the refused locations by label. It does not contain a home-directory path.
