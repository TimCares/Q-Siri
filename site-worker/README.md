# Open request worker

One handoff. The gateway command is `open.request`, and its `text` is the user's words. Pinned oh-my-pi 19.2.1 writes into that job's folder through the Bun 1.4.5 launcher from the existing install at `QSIRI_OMP_ROOT`. This directory does not install or upgrade that package, and it does not copy `experiments/omp-runtime/`.

Each request gets `jobs/<job-id>/`. A page is one possible file in that folder. The job finishes when the worker finishes the user's words and any files it created are inside that folder. It does not require `index.html`. While the worker is running, stdout events from `--mode json` become one durable progress update: a short status line, plus a step or percent only when that event has one. `agent_end` and `agent_settled` do not finish the job. Cancelling the request aborts the worker, keeps that folder, and still refuses a write outside it. Generated files are not committed. macOS `sandbox-exec` is the write lock around the worker. oh-my-pi's own write tool is not that lock.

The confinement fixture uses a stand-in launcher so a non-page request and the refused writes can be checked without a model call. `node site-worker/live.mjs` is the run that launches the real install.
