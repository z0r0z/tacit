import Tacit.Spend

open Tacit.Spend

def vectorLine (line : String) : Except String String := do
  let ns ← (line.splitOn ",").mapM fun x =>
    match x.toNat? with
    | some n => pure n
    | none => throw s!"invalid natural number: {x}"
  match ns with
  | [a, b, c, d, e, f, g, mask] =>
    let i0 := limbsOf a
    let i1 := limbsOf b
    let o0 := limbsOf c
    let o1 := limbsOf d
    let dep := limbsOf e
    let ex := limbsOf f
    let fee := limbsOf g
    let delta := difference i0 i1 o0 o1 dep ex fee
    let cb := fun j => (mask / 2^j) % 2 == 1
    let c0 := carry (cb 0) (cb 1) (cb 2)
    let c1 := carry (cb 3) (cb 4) (cb 5)
    let c2 := carry (cb 6) (cb 7) (cb 8)
    let values := ([i0, i1, o0, o1, dep, ex, fee].flatMap
      fun x => [x.a, x.b, x.c, x.d]) ++
      [c0 % modulus, c1 % modulus, c2 % modulus,
       (delta.a - c0 * 65536) % modulus,
       (delta.b + c0 - c1 * 65536) % modulus,
       (delta.c + c1 - c2 * 65536) % modulus,
       (delta.d + c2) % modulus,
       if a + b + e == c + d + f + g then 1 else 0]
    pure <| String.intercalate "," (values.map toString)
  | _ => throw "expected seven u64 values and a nine-bit carry-cell mask"

def main (args : List String) : IO Unit := do
  let [path] := args | throw <| IO.userError "usage: spend_vectors.lean corpus.csv"
  let text ← IO.FS.readFile path
  for line in text.splitOn "\n" do
    if !line.isEmpty then
      match vectorLine line with
      | .ok result => IO.println result
      | .error err => throw <| IO.userError err
