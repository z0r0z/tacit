------------------------------ MODULE TacitBlocksV2Timing ------------------------------
EXTENDS Naturals, Sequences

CONSTANT ForceDelay, SkipAfter, ExodusAfter, MaxForced, TimeWindow

VARIABLES now, lastLanded, queuedAt, queueDone, lastSkipped, skipRun

vars == <<now, lastLanded, queuedAt, queueDone, lastSkipped, skipRun>>

Init ==
    /\ now = 0
    /\ lastLanded = 0
    /\ queuedAt = << >>
    /\ queueDone = 0
    /\ lastSkipped = 0
    /\ skipRun = 0

Advance == now' = now + 1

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
    /\ t >= lastLanded + (SkipAfter * (2 ^ skipRun))
    /\ t >= queuedAt[queueDone + 1] + ForceDelay + (SkipAfter * (2 ^ skipRun))
    /\ Overdue(queueDone + k, t)
    /\ t >= lastLanded
    /\ t <= now
    /\ queueDone' = queueDone + k
    /\ lastLanded' = t
    /\ lastSkipped' = t
    /\ skipRun' = IF t - lastSkipped < ExodusAfter THEN Min(skipRun + 1, 3) ELSE 0
    /\ UNCHANGED <<now, queuedAt>>

Next == Advance \/ Post \/ \E t \in 0..now : NormalLand(t) \/ \E k \in 1..MaxForced : \E t \in 0..now : SkipLand(k, t)

Safety ==
    /\ now >= lastLanded
    /\ queueDone <= Len(queuedAt)
    /\ skipRun <= 3
    /\ lastSkipped <= now

Spec == Init /\ [][Next]_vars

=============================================================================
