# Stuck TAC pricing and policy

This implements option C for the browser provider. Turn off unconditional TAC
acceptance, then enter separate haircut percentages for long histories and
shielded-pool exits. A blank field declines that class. Clean TAC uses the
ordinary fee. The percentages are operator inputs based on expected net Bitcoin
resale value, including sale costs and slippage.

The existing lineage quote advertises the higher enabled haircut and adds it to
the ordinary fee. This preserves the existing ad and quote formats and lets
older clients request a lineage quote. It can overprice a lock in the cheaper
class. An updated client tries clean funds first, then uses the existing lineage
fallback when necessary. Older clients may need an updated page to route long
histories to that fallback. A shared quote can also be issued for a class the
provider disabled. The provider only learns the actual inputs once there is a
lock, so a holder may need to refund a declined lock.

Before accepting, the provider reads the lock's TAC inputs and compares the
actual TAC-for-TAC quote spread with the strictest applicable floor. A mixed
lock is priced against its full value because private input amounts are
unavailable and the history carries into the provider output. The lock and take
add two transfers to traced inputs, so the check leaves room for both. An
unread result is retryable. Unsupported histories and disabled classes are
declined. The existing unrestricted setting remains available.

## Example inventory after 100 bridges

Assume 100 bridges of 1,000 TAC each, starting with 100,000 private TAC on
Ethereum, an ordinary fee of 1%, and immediate recycling of clean notes.
Eighty bridges are clean, 15 have long histories and five are shielded-pool
exits. Assume net recovery of 80% for long histories and 65% for exits, with
other transaction costs excluded. The class floors are therefore 20% and 35%.
The shared lineage quote uses 35% on all 20 stuck bridges.

| After 100 bridges | Unrestricted, ordinary fee | Screening with haircut floors |
| --- | ---: | ---: |
| Private TAC paid out | 99,000 | 92,000 |
| Clean TAC recycled | 80,000 | 80,000 |
| Private TAC available on Ethereum | 81,000 | 88,000 |
| Stuck TAC held on Bitcoin, face value | 20,000 | 20,000 |
| Combined inventory at assumed recovery values | 96,250 | 103,250 |

The pricing rule limits expected losses at the configured recovery estimates.
Ethereum capacity still falls until the provider sells or swaps stuck inventory.
Actual recovery depends on buyer demand, fees and settlement timing. A trace
verdict is a screening signal. Reflection lag and merged ancestry can still
affect whether the provider's output can return. Very high fees can cause the
existing quoter or wallet route to decline a trade.

Tests exercise the browser provider settings, note selection, the existing
lineage quote round trip, and class floors for mixed and unread inputs. No
mainnet, signet, fork settlement, or live resale was tested. There are no
contract, proof, key custody, deployment, or dependency changes.
