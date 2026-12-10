# Round-four findings and resolved qualifications

Reviewed inputs: Tacit `f818d3562ad6d63bdcda027eb569a26e15e5c780`, Ziren
`6a9a8f27af5573394a4ee6965e16056d7e473a7d`, the pinned Plonky3/Postcard
sources and DKT26 PDF. These are findings about the stated models, arithmetic
and implementation boundaries. They do not establish a production funds-loss
trace or an accepted-proof attack.

## R4-1 — private-fold convention reconciled

The source's fixed stage rate follows the message layout: message and
evaluation cell counts scale together as interleaving width halves. The
actual row code keeps its row coefficient count and row domain. The earlier
calculator combined the per-row coefficient count with a flattened domain,
so it described a different rate. All 16 current source charges are now
proved to conservatively dominate direct row-code charges, including equal
list caps and compatible agreement thresholds. The private source minimum
remains about 115.685305905 raw bits.

This resolves the numerical convention dispute. The paper's interleaving
and fold-composition theorems and their full protocol application remain
external. A flattened batched DFT is not assumed to be a scalar RS code solely
from its array size. See `ROUND4_PRIVATE_GEOMETRY.md`.

## R4-2 — final mix uses 59 coefficients; source 58 is conservative here

The final row contains 59 coefficients. Source arithmetic supplies K58 and
then uses degree 57; the direct geometry uses K59 and degree 58. Their current
raw values are 119.519544740 and 119.544117173 bits respectively. Exact
rational comparison proves the source charges a larger error for these
inputs. Both floors are 119. This is a finite conservatism result, not a
monotonicity rule allowing a coefficient decrement on a changed schedule.

## R4-3 — the 112.010 figure has a real, narrow margin

The actual stage-two query has K545, n=1048576 and q23. Its calculated value
is 112.009569657274… raw bits. Exact integer-power certificates give the
112.0095–112.0096 enclosure, establish the 112 floor, and show all q<23 fail,
including the resolver's query/seed coupling K(q)=q+522.

Ceiling the agreement threshold, and one extra coordinate beyond that, remain
above 112. A hypothetical K546 at the same query count gives 111.979155363 and
fails 112. This is a sensitivity result; the independently derived source
count is 545 and no source off-by-one defect was found. Floating-point
execution agrees at this pin, but a universal IEEE/libm refinement theorem
is not supplied.

## R4-4 — all stripe caps must not be called enforced

At the reviewed Ziren pin, only zk has the total-stripe cap check. Core 544,
compress 64, wrap 24 and compact 544 remain assumed sizing caps. The new model
uses the sum of shifts of separately padded committed round areas. Moving
the shift outside the sum requires stripe alignment; flooring raw area sums
or padding after aggregation can count a different number of stripes.

Generic finite-registry and conditional batching theorems are ready. The
independent cap certificates have floors 116, 117, 120, 113, 114 for core,
compress, wrap, compact, zk. The actual shape registry, its completeness and
authentication bridge, and the promised native cap patch remain pending.
Zero actual shapes have been certified. Earlier “enforced caps” docstrings
and their generator have been corrected. See `ROUND4_STRIPES.md`.

## R4-5 — 109 spend bits include 20 grinding-credit bits

The real AIR probe and exact finite search reproduce the source report at
m25: query 109.142925434 bits, batching 109.251427130 bits, floor 109. The
geometry includes hiding-expanded K256, domain 16384, degree 255 and 636 batch
powers, with challenge-curve degree 635. Explicit higher-degree interpolation
witnesses certify the arithmetic used for the folding and batching envelopes.

Setting the query-grinding credit to zero gives 89.831263524 bits at m128,
with exact floor 89. The BCIKS20 source comparison gives 96.622865265,
floor 96; conjectured 128 remains a conjectured source cap. These reports use
the minimum across separately charged terms. They do not provide a complete
summed-error bound, a proof of adversarial grinding cost, or a quantum bit
claim. Upstream `f818d35` already acknowledges the credit and event-sum
qualifications; the new result supplies exact floors and geometry.
See `ROUND4_SPEND_SECURITY.md`.

## R4-6 — conditional continuation preservation, per-attempt replay

A successful call consuming a viable frontier either advances it to another
viable frontier or verifies the statement, provided every successful
intermediate output preserves the continuation policy. Arbitrary finite
interference preserves an existential completion under local record-key
binding. Actual eventual completion additionally requires successful valid
continuations to be included, with recoverable data and fixed execution
semantics. This is stronger than permissionless access or transaction
submission. It does not guarantee bounded time/gas or freedom from failed
raced transactions.

New begin calls can recreate consumed records, so replay refusal is per
recorded attempt. The reviewed `ZkStreamBase` exposes only the `Verified`
event; it does not emit `StateRecorded`. Public recovery from that event
belongs to a different generated runtime and cannot be attributed to this
framework without final-artifact correspondence. See `ROUND4_LIVENESS.md`.

## R4-7 — concrete codec progress retains two composition boundaries

The unsigned scanner and Montgomery primitives, complete wire-atom layout,
minimality, exact length and operational parser now have 49 checked theorems.
The parser produces its own payload atoms; accepted canonicality does not
assume equality to an encoding. The actual-source comparison passes 133,084
records, including 24 full canonical serialization containers.

The full parser still receives decoded metadata externally. Its raw payload
spans are not tied to metadata's grinding witnesses, and field validity is
not composed into `readLayout`. Thus model canonicality and the derived
accounting laws do not establish that its entire accepted language equals
Rust `read()` acceptance. These concrete remaining bridges are documented
in `ROUND4_CODEC.md`; complete block control flow and computational opening
authentication remain open as well.

## R4-8 — final artifacts and symbolic results are external gates

The runtime checker matches the current 13,338-byte fixture to its observed
Keccak pin and rejects malformed/mismatching inputs. A match does not
establish final release or deployed identity. The final pin commit has not
been named or supplied; the review bundle uses the latest reviewed snapshot
and keeps finality false.

The 15 specifications are mapped individually to Lean statements with exact
harness limits. Both harnesses compile, but the user-reported Halmos/Kontrol
runs have no supplied artifacts for review. Zero verified solver results or
contract-level runner discharges are claimed. See `ROUND4_SOURCE_STATUS.md`
and `ROUND4_SYMBOLIC.md`.

## Earlier results retained

Round-three currency-aware switching preserves separate physical ledgers and
mints replacement backing only for chain-plus-owed liabilities with zero
pending TAC. That repair and its exact-token/authentication hypotheses remain.
The historical height 26 result below 112 belongs to Ziren 7b8ba29 and is not
recast as a current-source finding. The historical conditional 114-bit Q6
batching premise remains uninstantiated by a current conservative floor 113.
No quantum or complete protocol security claim is added in this round.
