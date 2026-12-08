------------------------------ MODULE TacitBlocksV2Timing ------------------------------
EXTENDS Naturals, Sequences

Min(a, b) == IF a < b THEN a ELSE b
Pow2(n) == IF n = 0 THEN 1 ELSE IF n = 1 THEN 2 ELSE IF n = 2 THEN 4 ELSE 8

CONSTANT
  \* @type: Int;
  ForceDelay,
  \* @type: Int;
  SkipAfter,
  \* @type: Int;
  ExodusAfter,
  \* @type: Int;
  MaxForced,
  \* @type: Int;
  TimeWindow

CInit == ForceDelay = 2 /\ SkipAfter = 2 /\ ExodusAfter = 8 /\ MaxForced = 2 /\ TimeWindow = 2

VARIABLES
  \* @type: Int;
  now,
  \* @type: Int;
  lastLanded,
  \* @type: Seq(Int);
  queuedAt,
  \* @type: Int;
  queueDone,
  \* @type: Int;
  lastSkipped,
  \* @type: Int;
  skipRun

vars == <<now, lastLanded, queuedAt, queueDone, lastSkipped, skipRun>>

Init ==
    /\ now = 0
    /\ lastLanded = 0
    /\ queuedAt = << >>
    /\ queueDone = 0
    /\ lastSkipped = 0
    /\ skipRun = 0

Advance == now' = now + 1 /\ UNCHANGED <<lastLanded, queuedAt, queueDone, lastSkipped, skipRun>>

Post ==
    /\ queuedAt' = Append(queuedAt, now)
    /\ UNCHANGED <<now, lastLanded, queueDone, lastSkipped, skipRun>>

Overdue(i, t) ==
    /\ i >= 1
    /\ i <= Len(queuedAt)
    /\ t >= queuedAt[i] + ForceDelay

NormalLand(t) ==
    /\ t >= lastLanded
    /\ t <= now
    /\ (queueDone = Len(queuedAt) \/ ~Overdue(queueDone + 1, t))
    /\ lastLanded' = t
    /\ UNCHANGED <<now, queuedAt, queueDone, lastSkipped, skipRun>>

SkipLand(k, t) ==
    /\ k >= 1
    /\ k <= MaxForced
    /\ queueDone + k <= Len(queuedAt)
    /\ t >= lastLanded + (SkipAfter * Pow2(skipRun))
    /\ t >= queuedAt[queueDone + 1] + ForceDelay + (SkipAfter * Pow2(skipRun))
    /\ Overdue(queueDone + k, t)
    /\ t >= lastLanded
    /\ t <= now
    /\ queueDone' = queueDone + k
    /\ lastLanded' = t
    /\ lastSkipped' = t
    /\ skipRun' = IF t - lastSkipped < ExodusAfter THEN Min(skipRun + 1, 3) ELSE 0
    /\ UNCHANGED <<now, queuedAt>>

Next == Advance \/ Post \/ (\E t \in 0..now : NormalLand(t)) \/ (\E k \in 1..MaxForced : \E u \in 0..now : SkipLand(k, u))

Safety ==
    /\ now >= lastLanded
    /\ queueDone <= Len(queuedAt)
    /\ skipRun <= 3
    /\ lastSkipped <= now

Spec == Init /\ [][Next]_vars

=============================================================================
