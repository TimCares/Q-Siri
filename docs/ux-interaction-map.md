# Q-Siri voice/job UX interaction map

Hackathon demo playbook for session states, interruption recovery, long-job progress, risky-action confirmations, and failure copy. Voice is the primary interface; visual polish is deferred.

Sources: [CAR-1 plan](/CAR/issues/CAR-1#document-plan), [CAR-3 voice findings](/CAR/issues/CAR-3#document-findings), [CAR-4 runtime findings](/CAR/issues/CAR-4#document-findings). Phone–Mac gateway work on [CAR-6](/CAR/issues/CAR-6) does not block this document.

Out of this playbook’s implementation scope: Messages sending, Peekaboo/GUI automation, Hindsight personal data, live desktop control, purchases, and a UX hire.

---

## 0. How it should feel (product mental model)

Product promise: put AirPods in, start once, then **just talk**. No typing credentials into the phone each turn. The Mac quietly mints short-lived Live credentials; the phone only holds an ephemeral session.

What the user experiences:

1. **Start** (one explicit gesture today — not Hey Siri replacement) → brief Connecting → Listening.
2. Speak naturally. When the assistant talks, you can barge in; playback cuts; your new turn wins. Background Mac jobs keep running unless you explicitly cancel.
3. Ask for something long (“build a small site…”): hear “Queued…” once, then keep chatting. Progress/results only when verified.
4. Risky side effects: assistant enters **Awaiting confirmation**, reads back the exact action, waits for a clear yes/no.
5. Drops and route changes: honest Offline/failure copy, then resume talking; reconnect **checks job status by ID** instead of blindly retrying side effects.

**Prototype vs product session start:** today’s [CAR-3](/CAR/issues/CAR-3#document-findings) iPhone build still pastes a Mac-minted ephemeral token before Start. That is a **bootstrap constraint of the current client**, not the intended UX. Product Idle copy is “Ready when you are.” Token/helper language stays only in a developer footnote until the Mac gateway issues credentials automatically ([CAR-6](/CAR/issues/CAR-6)).

---

## 1. Session states

One primary state at a time. Show a short spoken or status-line label; keep pending jobs visible as a secondary strip when any exist.

| State | User meaning | What is happening | Spoken / status copy |
|---|---|---|---|
| **Idle** | Session not started | No mic stream, no Live socket | Product: “Ready when you are.” *(Prototype-only footnote: paste Mac-minted ephemeral token, then Start — not the product path.)* |
| **Connecting** | Starting up | Credential + Live setup + audio graph settle | “Connecting…” |
| **Listening** | Your turn | Mic uploading; model waiting for speech end | “Listening.” |
| **Speaking** | Assistant’s turn | Model audio playing | “Speaking.” (or omit spoken label during playback) |
| **Working** | Fast tool or job in flight | Mac gateway executing; conversation may continue | “Working on that.” + short job label |
| **Awaiting confirmation** | Needs an explicit yes | Risky or irreversible action staged, not executed | “Confirm before I continue.” |
| **Offline** | Cannot reach Mac or Live | Network/Mac down; durable job state preserved on Mac when possible | “I can’t reach your Mac right now.” / “Voice connection dropped.” |

Composite rule: **Listening** or **Speaking** can coexist with background jobs. Prefer the conversation state as primary (“Listening — site build still running”) rather than inventing a sixth primary state.

### State transitions (demo)

```text
Idle → Connecting → Listening ⇄ Speaking
                 ↘ Working (fast tool) → Listening/Speaking
                 ↘ Awaiting confirmation → (yes) Working / (no) Listening
Any live state → Offline (drop) → Idle or Connecting (restart session)
Stop / session limit → Idle
```

---

## 2. Interruption and reconnect recovery

### 2.1 Barge-in (user talks over assistant)

| Behavior | UX rule | Copy |
|---|---|---|
| Clear queued playback immediately | Playback stops; capture continues | No apology needed mid-barge-in |
| Treat as a new user turn | Do not finish the interrupted sentence aloud | — |
| Do **not** cancel Mac jobs on barge-in | Interrupting speech ≠ cancelling work | If needed later: “Want me to cancel the site build?” |

Grounded in [CAR-3](/CAR/issues/CAR-3#document-findings): server `interrupted` clears playback while the session stays live.

### 2.2 Audio route change (AirPods disconnect, speaker flip)

| Behavior | UX rule | Copy |
|---|---|---|
| Recover locally when capture/playback can continue | Prefer silent or one-line recovery over full stop | “Switched to phone speaker.” |
| If recovery fails | Stop with a clear reason; user restarts session | Product: “Audio route changed. Tap to restart.” Prototype may still need a new ephemeral credential. |
| Jobs on Mac | Leave running; do not assume cancel | On restart: “Your site build is still running.” |

### 2.3 Phone call / AVAudioSession interruption

| Behavior | UX rule | Copy |
|---|---|---|
| Session stops (current prototype) | Honest failure; no fake “still listening” | “Interrupted by another audio session. Restart when you’re free.” |
| After return | Manual Start; rehydrate job status from Mac | “Welcome back. Checking your pending jobs…” |

### 2.4 Screen lock

| Behavior | UX rule | Copy |
|---|---|---|
| Ongoing session may continue (CAR-3 lock evidence) | Do not force unlock for talk | Optional lock-screen mic indicator is enough |
| Do not start a new session from lock | Explicit Start remains required | — |

### 2.5 Network / Live drop / session expiry

| Cause | UX rule | Copy |
|---|---|---|
| Live WebSocket fail / `goAway` / 8‑minute prototype limit | Stop voice; preserve Mac job truth | “Session ended. Start again when you want to talk.” |
| Mac unreachable | Voice may still chat about non-Mac topics if Live is up; Mac tools go Offline | “I can’t reach your Mac, so I can’t run that yet.” |
| Reconnect after drop | **Fetch job status by ID** — never blindly resubmit the same command | “You’re back. Build job `job_…` is still running.” / “…finished.” / “…failed.” |

Replay protection (from [CAR-1](/CAR/issues/CAR-1#document-plan) / [CAR-4](/CAR/issues/CAR-4#document-findings)): retries use the same `requestKey` so duplicate submits return the same `jobId`.

---

## 3. Pending-job progress while conversation continues

Pattern: queue long work, acknowledge once, keep talking, report only verified progress/results.

### 3.1 Voice-facing job contract (product surface)

Align spoken UX with the [CAR-4](/CAR/issues/CAR-4#document-findings) contract:

| Op | Meaning for UX |
|---|---|
| `submit(requestKey, workSpec) → {jobId, status}` | Acknowledge only after durable accept; same key → same ID |
| `status(jobId)` | Source of truth after reconnect |
| `cancel(jobId)` | Explicit user command only |
| `events(jobId, afterSeq)` | Progress lines for occasional spoken updates |
| `quick` | Cheap answers that must not wait behind the queue |

### 3.2 Spoken lifecycle

| Moment | Say | Do not say |
|---|---|---|
| Job accepted | “Queued as job 12. I’ll keep talking while that runs.” | “Done” / invented artifact URLs |
| Mid-flight (on ask or meaningful milestone) | “Still building — about halfway.” | Continuous chatter every few seconds |
| User asks something else | Answer normally; keep job secondary | “I can’t talk until the build finishes.” |
| Success (verified) | “Finished. Preview is at …” | Success from memory or model guess |
| Failure (verified) | See §5 | Soften into false success |
| Cancel request | “Cancelling job 12…” then confirm terminal state | Assume cancel finished instantly |

### 3.3 UI strip (minimal, non-visual-polish)

While any job is non-terminal, show one line per job: short label · `jobId` · `queued|running|cancelling|done|failed`. Tapping/asking “what’s running?” reads that strip aloud.

---

## 4. Confirmation language before risky actions

Confirmations are a **state**, not a tone. Enter **Awaiting confirmation**, bind approval to the exact pending action, and do not execute until an explicit yes.

### 4.1 What requires confirmation (demo)

| Action class | Confirm? | Read-back must include |
|---|---|---|
| Read-only / weather / status | No | — |
| Queue a long Mac job (build site) | Soft confirm or clear acknowledge | Job intent + that it runs on the Mac |
| Send a message / irreversible side effect | **Hard confirm** (when that capability is in scope) | Who it is for, and what it should say. The voice writes the wording and does not read that draft back. |
| Create a note | **Hard confirm** | Title and text. One yes creates that note once. |
| Create a reminder | **Hard confirm** | Title, and the time when one was given. Do not invent a time. |
| Send email | **Hard confirm** | Who it is for, the subject, and the text. A named person is looked up like an iMessage. Several matches or nobody matching sends nothing. Do not say the message was received. |
| Cancel a running job | Soft confirm if job is long | Job label / ID |
| Purchases, live desktop control, Peekaboo | **Out of scope** — refuse | — |

### 4.2 Confirmation script

**Open:** “Before I do that: …”  
**Read-back:** exact target + exact payload + effect.  
**Ask:** “Should I go ahead?”  
**Accept tokens:** clear yes / “send it” / “do it” / “confirm”.  
**Reject tokens:** no / “cancel” / “don’t” / “stop”.  
**Ambiguous:** stay in Awaiting confirmation — “I didn’t catch a yes or no. Say confirm or cancel.”

### 4.3 Binding and retries

- Bind the yes to the **pending action ID**, not to “whatever I said last.”
- Changing the recipient/text invalidates the pending action; re-confirm.
- After yes, move to **Working**; retries must not create duplicates (same `requestKey` / action ID).
- Distinguish **submitted** vs **verified complete** in later copy (“Submitted to Messages” ≠ “Delivered”).

### 4.4 Example lines

- Soft job: “I’ll start a small site build on your Mac. OK to queue that?”
- Hard side effect (when enabled): “Send ‘Running late by 10’ to Alex Test? Say confirm to send.”
- Note: “Note titled Packing list: Passport and adapter. Should I add that?”
- Reminder: “Reminder to call the dentist at 4. Should I add that?” A reminder with no time is read back without a time.
- Email: “Email Luca Meier, subject Thursday: I can meet at four. Should I send that?” After Mail accepts it, say that. Do not say it was received.
- Refuse out-of-scope: “I can’t control the desktop or make purchases in this demo.”

---

## 5. Failure copy

Truthful, short, actionable. Prefer cause + next step. Never invent completion.

| Situation | Copy |
|---|---|
| Missing / invalid session credential (prototype) | “Couldn’t start the voice session. Retry from the Mac helper.” Product path: silent remint on Mac, phone never shows a paste field. |
| Mic permission denied | “Microphone permission denied. Enable it in Settings.” |
| Live setup / quota / model reject | “Voice service rejected the session. Check Live access and try again.” |
| Setup timeout | “Setup timed out. Check Live access and try again.” |
| Audio startup / route failure | “Audio didn’t start. Check AirPods or speaker, then restart.” |
| Playback / capture local fault | “Stopped locally — audio path failed. Restart when ready.” |
| Network / WebSocket fail | “Voice connection dropped. Restart when ready.” |
| Session time limit | “Session limit reached. Start again when you want to continue.” (Prototype may still remint an ephemeral credential.) |
| Mac offline / Tailscale down | “I can’t reach your Mac right now. Jobs already queued are preserved; new Mac actions will wait.” |
| Mac asleep / locked (GUI-dependent) | “Your Mac needs to be awake and unlocked for that.” |
| Job failed | “Job 12 failed: {short verified reason}. Want me to try again?” |
| Job cancel completed | “Cancelled job 12.” |
| Duplicate / conflicting submit | “That request is already job 12 — I won’t start a second one.” |
| Out-of-scope capability | “That’s outside this demo.” |
| Unknown | “Something went wrong on my side. Nothing was marked done.” |

### Principles

1. **Execution truth wins** — job records and tool results beat conversational memory.  
2. **No silent replay** — reconnects check status; they do not resend side effects.  
3. **Interrupt ≠ cancel.**  
4. **Offline is a state**, not a stalled Listening spinner.  
5. **Visual UI polish** (animation, typography, layout) is a later follow-up; this playbook is the interaction contract.

---

## 6. Demo rehearsal checklist

- [ ] Start → Listening → ten ordinary turns  
- [ ] Barge-in during Speaking; playback stops; job (if any) still running  
- [ ] Queue long job → ask an unrelated question → hear a truthful progress or result later  
- [ ] Enter Awaiting confirmation → reject once → confirm once → single execution  
- [ ] Drop Live or Mac path → Offline / failure copy → restart → same `jobId` status  
- [ ] AirPods → speaker recovery or clear restart copy  
- [ ] Lock screen mid-session (conversation continues when supported)

---

## Follow-ups (not this task)

- Visual UI polish for states and job strip  
- Wire confirmations to real Messages / automation only when those capabilities are authorized  
- Gateway reconnect UX once [CAR-6](/CAR/issues/CAR-6) proves authenticated reachability  
