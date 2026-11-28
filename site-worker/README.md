# Open request worker

One handoff. The gateway command is `open.request`, and its `text` is the user's words. Pinned oh-my-pi 19.2.1 writes the proof page through the Bun 1.4.5 launcher from the existing install at `QSIRI_OMP_ROOT`. This directory does not install or upgrade that package, and it does not copy `experiments/omp-runtime/`.

Generated files stay in `jobs/sites/<job-id>/` and are not committed. macOS `sandbox-exec` is the write lock around the worker. oh-my-pi's own write tool is not that lock.

The confinement fixture uses a stand-in launcher so the refused writes can be checked without a model call. `node site-worker/live.mjs` is the run that launches the real install.
