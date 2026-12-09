# A4 checked arithmetic table

Exact integer certificates are in `Tacit/SecurityBudget.lean`. The decimal values below are presentation only, regenerated independently with 100-digit Decimal arithmetic. They are not claimed to be machine-checked real logarithms. Source defaults use stacking-height logarithm 21.

## Query phases

| Phase | Exact rate | Queries | Raw bits, numerical | Checked target |
|---|---:|---:|---:|---:|
| core/0 | 1/2 | 270 | 112.060124805288 | 112 |
| core/1 | 1/16 | 64 | 113.766885034467 | 112 |
| core/2 | 1/128 | 35 | 114.716265253224 | 112 |
| compress/0 | 1/32 | 59 | 112.987212457452 | 112 |
| compress/1 | 1/512 | 29 | 113.536087479086 | 112 |
| compress/2 | 1/1024 | 26 | 114.790974981250 | 112 |
| compress/3 | 1/4096 | 21 | 113.715787484856 | 112 |
| q6/0 | 1/64 | 49 | 118.336837464663 | 117 |
| q6/1 | 1/128 | 41 | 119.516537470433 | 117 |
| q6/2 | 1/512 | 30 | 117.451124978365 | 117 |
| q6/3 | 1/1024 | 27 | 119.206012480529 | 117 |
| q6/4 | 1/2048 | 24 | 117.960899982692 | 117 |
| private/0 | 132154/8388608 | 47 | 113.228039137757 | 112 |
| private/1 | 8292/4194304 | 29 | 113.282273663000 | 112 |
| private/2 | 545/1048576 | 23 | 112.009569657274 | 112 |
| private/3 | 59/262144 | 21 | 114.948035466556 | 112 |

Every listed query count is also checked to be the least integer meeting its target. The Q6 target is 117 raw because its nominal 28-bit credit targets 145; the others target 112 raw.

## Folding phases

| Fold | Raw bits, numerical | Kernel-checked floor |
|---|---:|---:|
| core/0/1 | 135.943412430399 | 135 |
| core/0/2 | 136.943401423635 | 136 |
| core/0/3 | 137.943379410359 | 137 |
| core/1/1 | 119.490973040073 | 119 |
| core/1/2 | 120.490973038355 | 120 |
| core/1/3 | 121.490973034918 | 121 |
| core/1/4 | 122.490973028045 | 122 |
| core/1/5 | 123.490973014298 | 123 |
| core/1/6 | 124.490972986804 | 124 |
| core/2/1 | 117.991510283734 | 117 |
| core/2/2 | 118.991510282015 | 118 |
| core/2/3 | 119.991510278577 | 119 |
| core/2/4 | 120.991510271701 | 120 |
| core/2/5 | 121.991510257949 | 121 |
| core/2/6 | 122.991510230445 | 122 |
| compress/0/1 | 120.093790540142 | 120 |
| compress/0/2 | 121.093790538560 | 121 |
| compress/1/1 | 112.102794098015 | 112 |
| compress/1/2 | 113.102794097990 | 113 |
| compress/1/3 | 114.102794097940 | 114 |
| compress/1/4 | 115.102794097841 | 115 |
| compress/2/1 | 113.603175610439 | 113 |
| compress/2/2 | 114.603175610340 | 114 |
| compress/2/3 | 115.603175610141 | 115 |
| compress/2/4 | 116.603175609743 | 116 |
| compress/3/1 | 112.603471522217 | 112 |
| compress/3/2 | 113.603471522117 | 113 |
| compress/3/3 | 114.603471521918 | 114 |
| compress/3/4 | 115.603471521520 | 115 |
| q6/0/1 | 117.598156810842 | 117 |
| q6/0/2 | 118.598156810446 | 118 |
| q6/0/3 | 119.598156809652 | 119 |
| q6/1/1 | 118.100679534944 | 118 |
| q6/1/2 | 119.100679534149 | 119 |
| q6/1/3 | 120.100679532560 | 120 |
| q6/1/4 | 121.100679529382 | 121 |
| q6/2/1 | 117.102794097244 | 117 |
| q6/2/2 | 118.102794096448 | 118 |
| q6/2/3 | 119.102794094857 | 119 |
| q6/2/4 | 120.102794091674 | 120 |
| q6/3/1 | 118.603175607355 | 118 |
| q6/3/2 | 119.603175604171 | 119 |
| q6/3/3 | 120.603175597803 | 120 |
| q6/4/1 | 119.103371637128 | 119 |
| q6/4/2 | 120.103371630760 | 120 |
| q6/4/3 | 121.103371618022 | 121 |
| private/0/1 | 117.615908213211 | 117 |
| private/0/2 | 118.615908212811 | 118 |
| private/0/3 | 119.615908212012 | 119 |
| private/0/4 | 120.615908210412 | 120 |
| private/1/1 | 114.129041529527 | 114 |
| private/1/2 | 115.129041529426 | 115 |
| private/1/3 | 116.129041529225 | 116 |
| private/1/4 | 117.129041528822 | 117 |
| private/2/1 | 113.238527501386 | 113 |
| private/2/2 | 114.238527501280 | 114 |
| private/2/3 | 115.238527501068 | 115 |
| private/2/4 | 116.238527500644 | 116 |
| private/3/1 | 113.427443967928 | 113 |
| private/3/2 | 114.427443967745 | 114 |
| private/3/3 | 115.427443967378 | 115 |
| private/3/4 | 116.427443966644 | 116 |

## Final mix and grinding

The final mix uses degree 58, domain 2^18: numerical raw bits **116.390452461057**, certified floor **116**. The pinned cap is **14**, with exact effective credit about 13.999988907162; flooring the raw term and applying that arithmetic credit exceeds the 129.5-bit accounting target.

| Nominal grind | Accepted field elements | Effective log2 work, numerical |
|---:|---:|---:|
| 0 | 2130706433 | 0.000000000000 |
| 14 | 130049 | 13.999988907162 |
| 23 | 255 | 22.994331250590 |
| 27 | 16 | 26.988684687449 |
| 28 | 8 | 27.988684687449 |

## Mask-error census

| Interaction variables | Soundness units | Conservative bit count | Mask cells used of 16,384 |
|---:|---:|---:|---:|
| 1 | 486 | 145 | 7025 |
| 2 | 541 | 144 | 7595 |
| 3 | 601 | 144 | 8190 |
| 4 | 666 | 144 | 8810 |
| 5 | 736 | 144 | 9455 |
| 6 | 811 | 144 | 10125 |
| 7 | 891 | 144 | 10820 |
| 8 | 976 | 144 | 11540 |
| 9 | 1066 | 143 | 12285 |
| 10 | 1161 | 143 | 13055 |

The leaf-guessing component census is 13,893,632 (ceiling log₂ = 24). At 2^64 oracle queries the source formula returns 252 bits for one main stripe and 1,244 bits for three. These arithmetic outputs do not establish leaf entropy, simulation security or a quantum claim.
