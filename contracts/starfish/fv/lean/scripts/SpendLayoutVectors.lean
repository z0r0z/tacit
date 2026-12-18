import Tacit.SpendAir

/-- Enumerates every cell of the bounded, public preprocessing table. -/
def main : IO Unit := do
  for i in List.range 128 do
    let q := Tacit.SpendAir.layout i
    let values := [q.owner,q.inputLeaf,q.path,q.root,q.nf,q.outputLeaf,q.slot1,
      q.weightLo,q.weightHi,q.carry,q.sign,q.notFirst,q.nk,q.salt]
    IO.println (String.intercalate "," (toString i :: values.map toString))
