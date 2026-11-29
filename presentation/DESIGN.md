# Q-Siri presentation — Orbital Spectrum

Visual direction for the hackathon page in `presentation/index.html`. This is a dark, futuristic Apple / iOS / Siri surface: one saturated orb, neutral glass, and large San Francisco-stack type. The phone instrument on `main` stays a separate screen (void white `#FAFAFA`, brutalist black `#0F0F0F`, schematic red `#FF2A2A`). Do not restyle that app from this file.

Open `index.html` full screen. Keys `1`–`7` set the session state. Arrow up and down move between sections when focus is not on a button.

## Palette

| Token | Value | Use |
| --- | --- | --- |
| canvas | `#050507` | Page background |
| canvas-elevated | `#101014` | Pill and job-strip fill, 72–78% opacity over blur |
| label | `#F5F5F7` | Primary type |
| secondary | `#A1A1A6` | Body copy |
| tertiary | `#8E8E93` | Kickers, hints, idle |
| glass | `rgba(255,255,255,0.06)` | Card fill, top of the gradient |
| glass-strong | `rgba(255,255,255,0.10)` | Pressed and hover glass |
| stroke | `rgba(255,255,255,0.14)` | 1px card, pill, and strip borders |
| highlight | `rgba(255,255,255,0.28)` | 1px inset top edge on glass |
| cyan | `#64D2FF` | Listening, connecting, focus ring |
| blue | `#0A84FF` | Working ring |
| indigo | `#5E5CE6` | Orb wash only |
| purple | `#BF5AF2` | Speaking |
| pink | `#FF375F` | Orb spectrum only |
| amber | `#FF9F0A` | Awaiting confirmation |
| red | `#FF453A` | Offline |
| green | `#30D158` | Verified done on the job strip |

Orb spectrum, conic, in order: `#64D2FF` → `#0A84FF` → `#5E5CE6` → `#BF5AF2` → `#FF375F` → `#FF9F0A` → `#64D2FF`.

Blur the spectrum `26px`. Keep a sharper core inset `16%` with a white specular at `32% 28%`. The only saturated object on the page is the orb. Confirmation and offline change the ring color. They do not recolor the page.

## Type

Family: `-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Helvetica Neue", "Segoe UI", sans-serif`.

Mono, for job ids and key hints: `"SF Mono", ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace`.

| Role | Size | Weight | Tracking | Line height |
| --- | --- | --- | --- | --- |
| Hero | `clamp(72px, 10vw, 128px)` | 600 | `-0.055em` | 0.90 |
| Section title | `clamp(40px, 5vw, 68px)` | 600 | `-0.045em` | 0.98 |
| Spoken status | `clamp(28px, 3vw, 40px)` | 600 | `-0.04em` | 1.05 |
| Lede | `clamp(18px, 2vw, 22px)` | 400 | `-0.015em` | 1.40 |
| Card title | 22px | 600 | `-0.03em` | 1.20 |
| Body | 16–17px | 400 | 0 | 1.45 |
| Kicker | 12px | 650 | `0.16em`, uppercase | 1.20 |
| Pill / strip | 13px | 600 | `0.01em` | 1.20 |

Color: titles and spoken lines use label. Body uses secondary. Kickers use tertiary.

## Layout

- Copy column `860px`, left aligned. Hero and confirmation copy cap at `640px`.
- Section padding `108px min(46vw, 520px) 88px 64px`, leaving the right side for the orb. Under `860px`, padding is `132px 20px 108px` and the column is full width.
- Cards: radius `28px`, padding `24px`, gap `16px`, three columns collapsing to one.
- Pills, state buttons, and the job strip: radius `999px`, min height `40–44px`.
- Glass blur `22px` on cards, `18px` on the pill and job strip.
- The orb is fixed, `min(42vw, 460px)`, right of center. The job strip sits in that same right-hand lane, `28px` from the bottom, so it does not cover the copy.
- Under `860px` the orb is absolutely positioned over the opening only (`200px` wide, `108px` from the top) and scrolls away with that screen. The job strip moves under the top bar. The opening section’s top padding is `360px`, or `392px` while a job is visible.
- Sections snap to the viewport. Six sections, in this order.

## Screens

1. **Opening.** Kicker, “Just talk.”, one sentence, one hint. No second call to action. The orb is in Listening.
2. **Three moves.** Start once. Talk over it. Leave it running. Equal glass cards. Numbers `01`–`03` in mono.
3. **States.** A rail of the seven session states and a panel with the spoken line. `1`–`7` select them. “Play the session” walks Idle → Connecting → Listening → Speaking → Working → Listening (job still running) → Awaiting confirmation, then stops.
4. **Background job.** A four-line exchange. The spoken composite line is “Listening — site build still running.” The footnote says a reconnect reads job 12 and does not submit again.
5. **Confirmation.** The staged action is read back in full. “Say confirm” moves to Working, then to the local line “Submitted to Messages. That is not the same as delivered.” “Say cancel” returns to Listening with “Cancelled. Nothing was sent.” The page never sends a message.
6. **Close.** Phone holds the conversation. Mac holds the job. Offline tells the truth.

## State visuals

| State | Spoken line | Orb | Dot |
| --- | --- | --- | --- |
| Idle | Ready when you are. | Spectrum dimmed, spin `46s`, core still | `#8E8E93`, no glow |
| Connecting | Connecting… | Core opacity pulses `1.15s` | `#64D2FF` |
| Listening | Listening. | Core breathes `5.2s`, spin `18s` | `#64D2FF` |
| Speaking | Speaking. | Breathe `1.5s`, spin `9s` | `#BF5AF2` |
| Working | Working on that. | Blue ring `#0A84FF` pulses | `#0A84FF` |
| Awaiting confirmation | Confirm before I continue. | Spin paused, amber ring `#FF9F0A` | `#FF9F0A` |
| Offline | I can’t reach your Mac right now. | Grayscale, spin stopped, red ring `#FF453A` | `#FF453A` |

Listening with a non-terminal job replaces the spoken line with “Listening — site build still running.” The job strip stays visible. Idle clears the strip. Working shows it as `running`. Offline keeps the existing job visible and does not mark it failed.

Job strip statuses, if an engineer extends the page: `queued` `#8E8E93`, `running` `#64D2FF`, `cancelling` `#FF9F0A`, `done` `#30D158`, `failed` `#FF453A`.

## Motion

- Orb spin is linear and continuous, except confirmation (paused) and offline (stopped).
- `prefers-reduced-motion: reduce` removes spin, breathe, blink, ring pulse, and smooth scrolling. State changes remain instant.
- Focus ring: `2px` `#64D2FF`, offset `3px`.

## Copy boundaries

Use the status lines above verbatim. Do not say a job is finished unless a verified result is on screen. Do not say a message was delivered. Do not offer purchases, desktop control, or a Hey Siri replacement. The prototype’s pasted-token path is not part of this page. The product line for a session that has not started is “Ready when you are.”
