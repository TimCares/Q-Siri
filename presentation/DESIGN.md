# Q-Siri presentation — Orbital Glass, Pass 3

Visual direction for `presentation/index.html`. This is the approved phone palette, not a second theme. Ground is void white. Structure is brutalist black. Schematic red is only for thin lines, arcs, and active readouts. There is no dark canvas, no spectrum orb, no glass, no blur, and no drop shadow.

Open `index.html` full screen. Keys `1`–`7` set the session state. Arrow up and down move between sections when focus is not on a button. `?state=listening&job=1` opens a state directly for review. `state` is one of `idle`, `connecting`, `listening`, `speaking`, `working`, `confirm`, `offline`.

This file describes the presentation only. It does not change the iPhone app or the Mac gateway.

## Palette

| Token | Value | Use |
| --- | --- | --- |
| void | `#FAFAFA` | Page ground, white masses, inverted type on black |
| ink | `#0F0F0F` | Heavy arcs, black masses, type on white, exposed grid |
| red | `#FF2A2A` | Thin arcs, radial lines, 1px rules, degree readouts, the live job status |

No other hues. The grid is ink at 14% opacity, not a gray pigment. Do not add cyan, blue, indigo, purple, pink, amber, or green. Do not recolor a state with a glow.

## Type

Family: `-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Helvetica Neue", Helvetica, Arial, sans-serif`.

Mono, for job ids, key hints, and angles: `"SF Mono", ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace`.

| Role | Size | Weight | Tracking | Case |
| --- | --- | --- | --- | --- |
| Hero | `clamp(64px, 9vw, 120px)` | 700 | `-0.06em` | lowercase |
| Section title | `clamp(36px, 4.6vw, 64px)` | 700 | `-0.05em` | lowercase |
| Spoken status | `clamp(28px, 3vw, 40px)` | 650 | `-0.04em` | verbatim |
| Lede | `clamp(18px, 2vw, 22px)` | 450 | `-0.02em` | sentence |
| Card title | 22px | 650 | `-0.03em` | lowercase |
| Body | 16–17px | 400 | 0 | sentence |
| Kicker | 12px | 650 | `0.14em` | lowercase |
| Angle | 28px | 500 | `-0.04em` | mono, red |
| Job id | 13px | 500 | 0 | mono |

Type is `#0F0F0F` on `#FAFAFA`, or `#FAFAFA` on `#0F0F0F`. Spoken lines stay verbatim. They are not lowercased.

## Geometry

The drawing is the page. It is fixed, about `118vmin`, centered in the right half, and it stays up while the sections scroll. It is not one orb and not three circles.

- Exposed grid: 48px ink rules across the ground.
- Two square frames and the center cross, 1px ink.
- Heavy black arcs on two centers (`500,500` and `548,452` in a 1000 view), incomplete, with white cuts engraved in the black stroke.
- A horizontal beam and a vertical truss crossing the rings at hard right angles.
- A 24px black center square. Not a luminous circle.
- Fine red radials from the main center. Tick marks every 15°.
- Red degree labels `0°` and `90°` on the drawing. The live module shows the state angle.

Copy sits on solid plates so the arcs can run behind the column without crossing the words. Plates lock to the grid with a 1px red top and left rule.

## Widgets

Flat. Radius 0. No shadow. No blur. No pill.

- Separation is black against white, plus `1px solid #FF2A2A`.
- Odd cards and the state panel are `#0F0F0F` with `#FAFAFA` type. Even cards are `#FAFAFA` with `#0F0F0F` type.
- Press and the selected state invert immediately: white becomes black, black becomes white. No transition.
- Structural headers are lowercase. Job id `job 12` and the angle are monospace.
- Focus ring: `2px solid #FF2A2A`, offset `3px`.

## Screens

1. **Opening.** Kicker, “just talk.”, one sentence, one hint. Geometry is in Listening.
2. **Three moves.** Start once. Talk over it. Leave it running. Three blocks, indexes `01`–`03` in red mono.
3. **States.** Seven session states and the spoken line. `1`–`7` select them. “play the session” walks Idle → Connecting → Listening → Speaking → Working → Listening, with the job still running, → Awaiting confirmation, then stops.
4. **Background job.** The four-line exchange. The composite spoken line is “Listening — site build still running.” A reconnect reads job 12 and does not submit again.
5. **Confirmation.** The staged action is read back in full. “say confirm” moves through Working to “Submitted to Messages. That is not the same as delivered.” “say cancel” returns to Listening with “Cancelled. Nothing was sent.” The page never sends a message.
6. **Close.** Phone holds the conversation. Mac holds the job. Offline tells the truth.

Under 860px the blocks stack to one column. The drawing stays full-bleed behind the plates. Section dots hide. The angle module sits under the top rule. The job rail spans the bottom.

## State visuals

| State | Key | Spoken line | Angle | Geometry |
| --- | --- | --- | --- | --- |
| Idle | 1 | Ready when you are. | `0.00°` | Red radials rotate in 28s. One red dash traces the outer arc in 16s. Black arcs hold at 0°. |
| Connecting | 2 | Connecting… | `11.25°` | Black arcs snap to 7° and lock. The outer dash steps. |
| Listening | 3 | Listening. | `22.50°` | A second set of red radials appears. Arcs snap to 18° and −8° and lock. Traces speed up. |
| Speaking | 4 | Speaking. | `45.00°` | Two extra radial sets. Arcs snap to −16° and 27° and lock. |
| Working | 5 | Working on that. | `67.50°` | All radial sets. Arcs snap to 34° and −24° and lock. Fastest traces. |
| Awaiting confirmation | 6 | Confirm before I continue. | `90.00°` | Rotation and arc travel stop. The structure holds at 0°. A red dash traces the confirmation block. |
| Offline | 7 | I can’t reach your Mac right now. | `—.—°` | Motion stops. One broken red segment and a fault tick stay. No other hue. No glow. |

Listening with a non-terminal job replaces the spoken line with “Listening — site build still running.” The job rail stays visible. Idle clears the rail. Working shows the job as `running`. Offline keeps the existing job and does not mark it failed.

The lock is a 0.32s overshoot (`cubic-bezier(0.18, 1.35, 0.32, 1)`), then it holds. Confirmation and Offline cut to the held pose with no travel.

Job rail, on the black bar: `queued` and `done` are `#FAFAFA`. `running`, `cancelling`, and `failed` are `#FF2A2A`.

## Motion

- Idle is already moving. Red lines trace the arcs for the whole time the page is open.
- Listening, Speaking, and Working multiply the red lines and slam the black arcs into a new lock.
- Confirmation is still, except the red trace around the staged action.
- Offline does not spin, breathe, fade, or glow.
- `prefers-reduced-motion: reduce` removes rotation, tracing, the snap, and smooth scrolling. Multiplied lines and the locked angle remain, and they change instantly. State changes stay.

## Copy boundaries

Use the spoken lines above verbatim. Do not say a job is finished unless a verified result is on screen. Do not say a message was delivered. Do not offer purchases, desktop control, or a Hey Siri replacement. The prototype’s pasted-token path is not on this page. The product line before the session starts is “Ready when you are.”
